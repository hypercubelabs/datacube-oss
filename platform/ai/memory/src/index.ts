import { promptStamp } from '@datacube/ai-prompts';
import { memoryInstructions } from '@datacube/ai-prompts/memory';
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { InvokeInput, ModelRouter, WithScope } from '@datacube/ai-router';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Memory, MemoryForgetReceipt, MemoryHistory, MemoryPage, MemoryRecallRequest, MemoryRequest, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import { currentPolicyVersion, decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { createMemoryDecider } from './decider.ts';
import type { MemoryChoice } from './decider.ts';
import { assertSafe, extractorMessages } from './secrets.ts';
export { createMemoryDecider, isLiveState, similarity } from './decider.ts';
export type { MemoryDecider, MemoryChoice } from './decider.ts';
export { assertSafe, containsSecret, extractorMessages } from './secrets.ts';
export interface MemoryContext {
    requestId: string;
    tokenScopes?: ReadonlyArray<{ family: string; access: 'read' | 'write' }>;
}
const canRead = (ctx: MemoryContext, family: string): boolean =>
    ctx.tokenScopes === undefined || ctx.tokenScopes.some(scope => scope.family === family);
export interface MemoryOptions {
    policy: DecideOptions;
    ontology?: Pick<OntologyService, 'getObject'>;
    catalog?: Pick<CatalogService, 'getAsset'>;
    /** Tess port for conversa/comentary fonts. Absent = refusal, never trust the client id. */
    originAccess?: (session: TenantSession, identity: ResolvedIdentity, source: ResourceRef, context: MemoryContext) => Promise<boolean>;
    decider?: 'local_rules' | 'jev' | 'openai';
    maxPersonal?: number;
    maxShared?: number;
    minimumConfidence?: number;
}
export interface MemoryListRequest {
    scope?: Memory['scope'];
    state?: Memory['state'];
    binding?: string;
    limit?: number;
}
interface Row {
    memory_id: string;
    revision: number;
    scope: Memory['scope'];
    owner_subject_id: string;
    binding: ResourceRef | null;
    text: string;
    reason: string;
    kind: Memory['kind'];
    confidence: number;
    origins: ResourceRef[];
    source_kind: Memory['sourceKind'];
    state: 'active' | 'pending' | 'superseded';
    approval_id: string | null;
    policy_version: string;
    created_at: Date;
    updated_at: Date;
    last_used_at: Date | null;
    use_count: number;
}
type Meta = Pick<Row, 'memory_id' | 'revision' | 'scope' | 'owner_subject_id' | 'binding' | 'origins' | 'source_kind' | 'state'>;
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const conflict = () => new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
const isAdmin = (identity: ResolvedIdentity): boolean => identity.principal.groups.some(group => ['owner', 'owners', 'admin', 'admins'].includes(group));
const human = (identity: ResolvedIdentity): boolean => identity.principal.subjectKind === 'human' && identity.delegate === null;
const refOf = (s: TenantSession, w: string, id: string, revision: number, kind = 'memory'): ResourceRef => ({ tenantId: s.tenantId, workspaceId: w, kind, id, version: `r${revision}` });
const metadata = 'm.memory_id, m.revision, m.scope, m.owner_subject_id, m.binding, m.origins, m.source_kind, m.state';
const live = `NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=m.tenant_id AND l.workspace_id=m.workspace_id AND l.resource_kind='memory' AND l.resource_id=m.memory_id)`;
export function createMemoryService(options: MemoryOptions) {
    const decider = createMemoryDecider(options.decider);
    const maxPersonal = options.maxPersonal ?? 60, maxShared = options.maxShared ?? 200;
    const minimumConfidence = options.minimumConfidence ?? 0.9;
    if (![maxPersonal, maxShared].every(value => Number.isSafeInteger(value) && value > 0 && value <= 1000)
        || !Number.isFinite(minimumConfidence) || minimumConfidence < 0 || minimumConfidence > 1)
        throw new RangeError('invalid memory limits');
    const version = (s: TenantSession, i: ResolvedIdentity) => currentPolicyVersion(s, i.principal.workspaceId, options.policy.versionKey);
    const lock = (s: TenantSession, i: ResolvedIdentity) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`memory\n${s.tenantId}\n${i.principal.workspaceId}`]);
    function scoped(s: TenantSession, i: ResolvedIdentity, ref: ResourceRef): boolean {
        return ref.tenantId === s.tenantId && ref.tenantId === i.principal.tenantId && ref.workspaceId === i.principal.workspaceId;
    }
    async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, context: MemoryContext, allowed = true, payload: unknown = {}) {
        await record(s, { principal: i.principal, operation: `memory.${operation}`, resource: { kind: 'memory', id }, decision: allowed ? 'allowed' : 'denied', policyVersion: await version(s, i), requestId: context.requestId, payload });
    }
    async function policyRead(s: TenantSession, i: ResolvedIdentity, ref: ResourceRef, operation: string, context: MemoryContext): Promise<boolean> {
        const { decision } = await decideAndAudit(s, i, { resource: ref, operation, purpose: i.principal.purpose }, context, options.policy);
        // Without linha/coluna filter port for design, a filtered rule is not interpreted as full reading.
        return decision.allow && decision.rowFilterDigest === null;
    }
    async function resourceAccess(s: TenantSession, i: ResolvedIdentity, ref: ResourceRef, context: MemoryContext): Promise<boolean> {
        if (!scoped(s, i, ref))
            return false;
        if (context.tokenScopes !== undefined) {
            // Direct references use the API family of the owner. Conversation and other indirect origins do not prove the scope of the text.
            const family = ref.kind === 'object' ? 'ontologia' : ['dataset', 'project'].includes(ref.kind) ? 'dados' : null;
            if (family === null || !canRead(context, family))
                return false;
        }
        const gone = await s.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [s.tenantId, i.principal.workspaceId, ref.kind, ref.id]);
        if (gone.rows.length)
            return false;
        if (ref.kind === 'subject')
            return ref.id === i.principal.subjectId;
        if (ref.kind === 'workspace')
            return ref.id === i.principal.workspaceId;
        if (ref.kind === 'object') {
            if (!options.ontology)
                return false;
            const object = await options.ontology.getObject(s, i, ref.id, context);
            return !(object instanceof Denied) && !['tombstone', 'inconsistent'].includes(object.state);
        }
        if (ref.kind === 'project')
            return policyRead(s, i, ref, 'read', context);
        if (ref.kind === 'dataset') {
            if (!options.catalog)
                return false;
            return !(await options.catalog.getAsset(s, i, ref.id, context) instanceof Denied);
        }
        return options.originAccess ? options.originAccess(s, i, ref, context) : false;
    }
    async function allowed(s: TenantSession, i: ResolvedIdentity, row: Meta, context: MemoryContext, pending = false): Promise<boolean> {
        if (i.principal.tenantId !== s.tenantId || Date.parse(i.principal.sessionExpiresAt) <= Date.now())
            return false;
        if (row.scope === 'personal' && row.owner_subject_id !== i.principal.subjectId)
            return false;
        if (!canRead(context, 'tess') || (context.tokenScopes !== undefined && (row.source_kind !== 'manual' || row.origins.length === 0)))
            return false;
        if (pending && row.state !== 'active' && row.owner_subject_id !== i.principal.subjectId && !isAdmin(i)) {
            const approved = await s.query("SELECT 1 FROM tess.memory_approvals WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND revision=$4 AND decision='approve'", [s.tenantId, i.principal.workspaceId, row.memory_id, row.revision]);
            if (!approved.rows.length)
                return false;
        }
        if (i.delegate && !await policyRead(s, i, refOf(s, i.principal.workspaceId, row.memory_id, row.revision), 'read', context))
            return false;
        if (row.binding && !await resourceAccess(s, i, row.binding, context))
            return false;
        for (const origin of row.origins)
            if (!await resourceAccess(s, i, origin, context))
                return false;
        return true;
    }
    async function load(s: TenantSession, i: ResolvedIdentity, id: string, revision?: number): Promise<Row | null> {
        const result = await s.query<Row>(`SELECT m.* FROM tess.memories m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.memory_id=$3 AND ${live} ${revision ? 'AND m.revision=$4' : ''} ORDER BY m.revision DESC LIMIT 1`, [s.tenantId, i.principal.workspaceId, id, ...(revision ? [revision] : [])]);
        return result.rows[0] ?? null;
    }
    async function view(s: TenantSession, i: ResolvedIdentity, row: Row): Promise<Memory> {
        const ref = refOf(s, i.principal.workspaceId, row.memory_id, row.revision);
        const contentDigest = digest({ text: row.text, reason: row.reason, origins: row.origins });
        const previous = await s.query<{
            revision: number;
        }>('SELECT revision FROM tess.memories WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND revision<$4 ORDER BY revision', [s.tenantId, i.principal.workspaceId, row.memory_id, row.revision]);
        return assertValid<Memory>('Memory', { ref, scope: row.scope, ownerSubjectId: row.owner_subject_id, binding: row.binding, text: row.text, reason: row.reason, kind: row.kind, confidence: row.confidence,
            sources: [{ resource: ref, snapshot: { resource: ref, snapshotId: `revision-${row.revision}`, digest: contentDigest }, citationId: `memory-${row.memory_id}-r${row.revision}`.slice(0, 128), locator: `/v1/memories/${row.memory_id}/history`, policyVersion: await version(s, i), kind: 'memory', contentDigest }],
            origins: row.origins, sourceKind: row.source_kind, state: row.state, previousVersions: previous.rows.map(v => refOf(s, i.principal.workspaceId, row.memory_id, v.revision)),
            createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), lastUsedAt: row.last_used_at?.toISOString() ?? null, useCount: row.use_count,
            policyVersion: await version(s, i), ...(row.approval_id ? { approval: refOf(s, i.principal.workspaceId, row.approval_id, 1, 'memory-approval') } : {}) });
    }
    async function get(s: TenantSession, i: ResolvedIdentity, id: string, context: MemoryContext, revision?: number): Promise<Memory | Denied> {
        let row = await load(s, i, id, revision);
        // The reader continues to open the review used in the recall while the autor/admin reviews a new proposal.
        if (row && revision === undefined && row.state !== 'active' && row.owner_subject_id !== i.principal.subjectId && !isAdmin(i)) {
            row = (await s.query<Row>(`SELECT m.* FROM tess.memories m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.memory_id=$3 AND m.state='active' AND ${live}`, [s.tenantId, i.principal.workspaceId, id])).rows[0] ?? null;
        }
        if (!row || !await allowed(s, i, row, context, true)) {
            await audit(s, i, 'read', id, context, false);
            return hidden();
        }
        await audit(s, i, 'read', id, context);
        return view(s, i, row);
    }
    async function remember(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, context: MemoryContext, extractedChoice?: MemoryChoice): Promise<Memory | Denied> {
        if (!isValid('MemoryRequest', request))
            throw invalid('body');
        const body = request as MemoryRequest;
        assertSafe(body);
        if (body.sourceKind === 'conversation' && !body.sources.some(source => source.kind === 'conversation'))
            throw invalid('sourceKind');
        if (body.sourceKind === 'comment' && !body.sources.some(source => source.kind === 'comment'))
            throw invalid('sourceKind');
        if (!body.text.trim() || !body.reason.trim() || body.sources.length > 20)
            throw invalid('content');
        if (body.scope === 'object' || body.scope === 'project') {
            if (!body.binding || body.binding.kind !== body.scope || !scoped(s, i, body.binding))
                throw invalid('binding');
        }
        else if (body.binding !== null)
            throw invalid('binding');
        if (body.target && (!scoped(s, i, body.target) || body.target.kind !== 'memory' || !/^r[1-9]\d*$/.test(body.target.version)))
            throw invalid('target');
        await lock(s, i);
        const gate: Meta = { memory_id: body.target?.id ?? 'new', revision: 1, scope: body.scope, owner_subject_id: i.principal.subjectId, binding: body.binding, origins: body.sources, source_kind: body.sourceKind ?? 'manual', state: 'pending' };
        if (!await allowed(s, i, gate, context)) {
            await audit(s, i, 'remember', gate.memory_id, context, false);
            return hidden();
        }
        if (i.delegate && !await policyRead(s, i, refOf(s, i.principal.workspaceId, gate.memory_id, 1), 'write', context))
            return hidden();
        const payloadDigest = digest({ workspace: i.principal.workspaceId, body });
        // The receipt contains only the ID and revision. Forgetting also removes the text from idempotency replays.
        const prior = await beginIdempotent<{
            id: string;
            revision: number;
        }>(s, i.principal.subjectId, 'memory.remember', key, payloadDigest);
        if (prior.replay)
            return get(s, i, prior.replay.id, context, prior.replay.revision);
        const candidates = await s.query<Row>(`SELECT DISTINCT ON (memory_id) m.* FROM tess.memories m WHERE tenant_id=$1 AND workspace_id=$2 AND owner_subject_id=$3 AND scope=$4 AND binding IS NOT DISTINCT FROM $5::jsonb AND ${live} ORDER BY memory_id, revision DESC LIMIT 1000`, [s.tenantId, i.principal.workspaceId, i.principal.subjectId, body.scope, body.binding === null ? null : JSON.stringify(body.binding)]);
        const visible: Memory[] = [];
        for (const row of candidates.rows)
            if (await allowed(s, i, row, context, true))
                visible.push(await view(s, i, row));
        const localChoice = decider.decide(body, visible);
        const choice = extractedChoice ? { ...extractedChoice, target: localChoice.target, liveState: localChoice.liveState, store: extractedChoice.store && !localChoice.liveState } : localChoice;
        if (!choice.store)
            throw new Refusal(400, 'invalid_schema', [{ field: 'content', reason: 'denied' }]);
        let current = choice.target ? await load(s, i, choice.target) : null;
        if (body.target && !current)
            return hidden();
        if (current && (!await allowed(s, i, current, context, true) || current.owner_subject_id !== i.principal.subjectId
            || current.scope !== body.scope || digest(current.binding) !== digest(body.binding)))
            return hidden();
        if (body.target && current && body.target.version !== `r${current.revision}`)
            throw conflict();
        if (current && current.revision >= 1000)
            throw new Refusal(429, 'quota_exceeded');
        if (!current) {
            const count = await s.query<{
                n: number;
            }>(`SELECT count(DISTINCT memory_id)::int AS n FROM tess.memories WHERE tenant_id=$1 AND workspace_id=$2 AND ${body.scope === 'personal' ? "scope='personal' AND owner_subject_id=$3" : "scope<>'personal'"}`, [s.tenantId, i.principal.workspaceId, ...(body.scope === 'personal' ? [i.principal.subjectId] : [])]);
            if (count.rows[0]!.n >= (body.scope === 'personal' ? maxPersonal : maxShared))
                throw new Refusal(429, 'quota_exceeded');
        }
        const id = current?.memory_id ?? randomUUID(), revision = (current?.revision ?? 0) + 1;
        const state = body.scope === 'personal' && human(i) && choice.confirmed && choice.confidence >= minimumConfidence ? 'active' : 'pending';
        // Shared proposal preserves active revision. Only Approve to replace.
        await s.query(`UPDATE tess.memories SET state='superseded', updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND (state='pending' OR ($4='active' AND state='active'))`, [s.tenantId, i.principal.workspaceId, id, state]);
        await s.query(`INSERT INTO tess.memories (tenant_id,workspace_id,memory_id,revision,scope,owner_subject_id,binding,text,reason,kind,confidence,origins,source_kind,state,policy_version)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`, [s.tenantId, i.principal.workspaceId, id, revision, choice.scope, i.principal.subjectId, body.binding === null ? null : JSON.stringify(body.binding), body.text.trim(), body.reason.trim(), choice.kind, choice.confidence, JSON.stringify(body.sources), body.sourceKind ?? 'manual', state, await version(s, i)]);
        await finishIdempotent(s, i.principal.subjectId, 'memory.remember', key, payloadDigest, { id, revision });
        await audit(s, i, 'remember', id, context, true, { revision, state, decider: choice.decider });
        return view(s, i, (await load(s, i, id, revision))!);
    }
    async function page(s: TenantSession, i: ResolvedIdentity, input: MemoryListRequest, context: MemoryContext, query?: string): Promise<MemoryPage> {
        const limit = input.limit ?? 20;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (input.scope && !['personal', 'project', 'workspace', 'object'].includes(input.scope))
            || (input.state && !['active', 'pending', 'superseded'].includes(input.state)) || (input.binding && !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input.binding)))
            throw invalid('query');
        const values: unknown[] = [s.tenantId, i.principal.workspaceId, i.principal.subjectId];
        const bind = (value: unknown) => { values.push(value); return `$${values.length}`; };
        const filters = [`m.tenant_id=$1`, `m.workspace_id=$2`, `(m.scope<>'personal' OR m.owner_subject_id=$3)`, live];
        if (input.scope)
            filters.push(`m.scope=${bind(input.scope)}`);
        if (input.binding)
            filters.push(`m.binding->>'id'=${bind(input.binding)}`);
        if (query !== undefined)
            filters.push(`m.state='active'`, `m.search @@ plainto_tsquery('portuguese', ${bind(query)})`);
        else if (input.state)
            filters.push(`m.state=${bind(input.state)}`);
        else if (!isAdmin(i))
            filters.push(`(m.state='active' OR m.owner_subject_id=$3)`);
        // No item text denied exits the database. Authorization only uses metadata first.
        const rankSql = query === undefined ? '0' : `ts_rank(m.search, plainto_tsquery('portuguese', $${values.length}))`;
        const candidates = await s.query<Meta>(`SELECT * FROM (SELECT DISTINCT ON (m.memory_id) ${metadata}, ${rankSql} AS rank FROM tess.memories m WHERE ${filters.join(' AND ')} ORDER BY m.memory_id,m.revision DESC) t ORDER BY rank DESC, memory_id LIMIT 2001`, values);
        const items: Memory[] = [];
        let more = false;
        for (const candidate of candidates.rows.slice(0, 2000)) {
            if (!await allowed(s, i, candidate, context, true))
                continue;
            if (items.length === limit) {
                more = true;
                break;
            }
            const row = (await load(s, i, candidate.memory_id, candidate.revision))!;
            if (query !== undefined) {
                await s.query('UPDATE tess.memories SET use_count=least(use_count::bigint+1,2147483647)::int,last_used_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND revision=$4', [s.tenantId, i.principal.workspaceId, row.memory_id, row.revision]);
                row.use_count = Math.min(row.use_count + 1, 2147483647);
                row.last_used_at = new Date();
            }
            items.push(await view(s, i, row));
        }
        const policyVersion = await version(s, i);
        await audit(s, i, query === undefined ? 'list' : 'recall', 'collection', context, true, { ids: items.map(item => item.ref.id) });
        // Limited reading, without total or cursor revealing the prohibited set. `partial` declares the cut.
        return assertValid<MemoryPage>('MemoryPage', { items, page: { nextCursor: null, filterDigest: digest(input), order: 'memory_id:asc', expiresAt: new Date(Date.now() + 30000).toISOString(), limit, partial: more }, policyVersion });
    }
    async function recall(s: TenantSession, i: ResolvedIdentity, request: unknown, context: MemoryContext): Promise<MemoryPage> {
        if (!isValid('MemoryRecallRequest', request))
            throw invalid('body');
        const body = request as MemoryRecallRequest;
        assertSafe(body.query);
        if (body.binding && (!scoped(s, i, body.binding) || body.binding.kind !== body.scope))
            throw invalid('binding');
        if (['personal', 'workspace'].includes(body.scope) && body.binding !== null)
            throw invalid('binding');
        return page(s, i, { scope: body.scope, ...(body.binding ? { binding: body.binding.id } : {}), limit: body.limit }, context, body.query);
    }
    async function history(s: TenantSession, i: ResolvedIdentity, id: string, context: MemoryContext): Promise<MemoryHistory | Denied> {
        const current = await get(s, i, id, context);
        if (current instanceof Denied)
            return current;
        const rows = await s.query<Row>('SELECT * FROM tess.memories WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 ORDER BY revision', [s.tenantId, i.principal.workspaceId, id]);
        const items: Memory[] = [];
        for (const row of rows.rows)
            if (await allowed(s, i, row, context, true))
                items.push(await view(s, i, row));
        const decisions = await s.query<{
            approval_id: string;
            revision: number;
            decision: 'approve' | 'reject';
            subject_id: string;
            decided_at: Date;
        }>('SELECT * FROM tess.memory_approvals WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 ORDER BY revision', [s.tenantId, i.principal.workspaceId, id]);
        await audit(s, i, 'history', id, context);
        return assertValid<MemoryHistory>('MemoryHistory', { items, decisions: decisions.rows.filter(row => items.some(item => item.ref.version === `r${row.revision}`)).map(row => ({ ref: refOf(s, i.principal.workspaceId, row.approval_id, 1, 'memory-approval'), memory: refOf(s, i.principal.workspaceId, id, row.revision), decision: row.decision, subjectId: row.subject_id, decidedAt: row.decided_at.toISOString() })), policyVersion: await version(s, i) });
    }
    /** Who decides: person in own session; personal memory only the owner, the others only admin. Single source of the rule (the decision and the approval box use this). */
    const mayDecide = (i: ResolvedIdentity, scope: Memory['scope'], owner: string): boolean => human(i) && (scope === 'personal' ? owner === i.principal.subjectId : isAdmin(i));
    async function decide(s: TenantSession, i: ResolvedIdentity, id: string, decision: 'approve' | 'reject', expected: number, key: string, context: MemoryContext, reason?: string): Promise<Memory | Denied> {
        await lock(s, i);
        const row = await load(s, i, id);
        if (!row || !await allowed(s, i, row, context, true))
            return hidden();
        if (!mayDecide(i, row.scope, row.owner_subject_id)) {
            await audit(s, i, decision, id, context, false);
            return new Denied(403, 'forbidden');
        }
        const payloadDigest = digest({ workspace: i.principal.workspaceId, id, decision, expected });
        const prior = await beginIdempotent<{
            revision: number;
        }>(s, i.principal.subjectId, `memory.${decision}`, key, payloadDigest);
        if (prior.replay)
            return get(s, i, id, context, prior.replay.revision);
        if (row.revision !== expected)
            throw conflict();
        if (row.state !== 'pending')
            throw new Refusal(409, 'invalid_transition');
        assertSafe({ text: row.text, reason: row.reason, origins: row.origins });
        const approval = randomUUID();
        await s.query(`INSERT INTO tess.memory_approvals (tenant_id,workspace_id,approval_id,memory_id,revision,decision,subject_id,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [s.tenantId, i.principal.workspaceId, approval, id, row.revision, decision, i.principal.subjectId, reason ?? null]);
        if (decision === 'approve')
            await s.query("UPDATE tess.memories SET state='superseded',updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND state='active'", [s.tenantId, i.principal.workspaceId, id]);
        await s.query('UPDATE tess.memories SET state=$5,approval_id=$6,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND memory_id=$3 AND revision=$4', [s.tenantId, i.principal.workspaceId, id, row.revision, decision === 'approve' ? 'active' : 'superseded', approval]);
        await finishIdempotent(s, i.principal.subjectId, `memory.${decision}`, key, payloadDigest, { revision: row.revision });
        await audit(s, i, decision, id, context, true, { revision: row.revision, approval, ...(reason ? { reason } : {}) });
        return view(s, i, (await load(s, i, id, row.revision))!);
    }
    async function forget(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, expected: number, key: string, context: MemoryContext): Promise<MemoryForgetReceipt | Denied> {
        if (!isValid('DeletionCommand', request))
            throw invalid('body');
        const body = request as {
            resources: ResourceRef[];
            reason: 'user_request' | 'retention' | 'administrative';
        };
        if (body.resources.length !== 1 || body.resources[0]!.kind !== 'memory' || body.resources[0]!.id !== id || !scoped(s, i, body.resources[0]!))
            throw invalid('resources');
        await lock(s, i);
        const payloadDigest = digest({ workspace: i.principal.workspaceId, id, body, expected });
        const prior = await beginIdempotent<MemoryForgetReceipt>(s, i.principal.subjectId, 'memory.forget', key, payloadDigest);
        // Receipt contains neither text nor history; only the same subject receives the replay.
        if (prior.replay)
            return prior.replay;
        const row = await load(s, i, id);
        // Forgetting only returns receipt, without content: owner (personal) or human admin (shared) do not depend on access to origens/vingle.
        const sessionValid = i.principal.tenantId === s.tenantId && Date.parse(i.principal.sessionExpiresAt) > Date.now();
        const mayForget = !!row && sessionValid && human(i) && (row.scope === 'personal' ? row.owner_subject_id === i.principal.subjectId : isAdmin(i));
        if (!row || (!mayForget && !await allowed(s, i, row, context, true)))
            return hidden();
        if (!mayForget) {
            await audit(s, i, 'forget', id, context, false);
            return new Denied(403, 'forbidden');
        }
        if (row.revision !== expected || body.resources[0]!.version !== `r${expected}`)
            throw conflict();
        const inserted = await s.query<{
            ledger_id: string;
            recorded_at: Date;
        }>("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'memory',$3,$4) RETURNING ledger_id,recorded_at", [s.tenantId, i.principal.workspaceId, id, body.reason]);
        const tombstone = inserted.rows[0]!;
        const result = assertValid<MemoryForgetReceipt>('MemoryForgetReceipt', { memory: refOf(s, i.principal.workspaceId, id, row.revision), ledgerId: tombstone.ledger_id, state: 'deleted', forgottenAt: tombstone.recorded_at.toISOString() });
        await finishIdempotent(s, i.principal.subjectId, 'memory.forget', key, payloadDigest, result);
        await audit(s, i, 'forget', id, context, true, { ledgerId: tombstone.ledger_id });
        return result;
    }
    /** Port for Tess background work. No transaction opened during inference. Tess provides a
     * fixa/regras policy from the extractor ( cheaper allowed); there is never a remote decision maker. */
    async function extract(auth: WithScope, router: Pick<ModelRouter, 'invoke'>, invocation: Omit<InvokeInput, 'messages' | 'mode' | 'memoryIds' | 'sources' | 'hasContext'>, template: MemoryRequest, messages: readonly {
        role: string;
        content: string;
    }[], key: string, context: MemoryContext): Promise<Memory | Denied | null> {
        // The extraction generates text from conversation and does not record proof of origin for a reader with token.
        if (context.tokenScopes !== undefined)
            return null;
        if (!isValid('MemoryRequest', template))
            throw invalid('body');
        assertSafe(template);
        if (['object', 'project'].includes(template.scope) ? template.binding?.kind !== template.scope : template.binding !== null)
            throw invalid('binding');
        const safe = extractorMessages(messages);
        if (!safe.length)
            return null;
        const conversation = safe.map(message => message.content).join('\n');
        if (conversation.length > 100000)
            throw invalid('messages');
        const choice = decider.decide({ ...template, text: conversation, explicitRequest: /\b(lembre|lembrar)\b/iu.test(conversation) }, []);
        if (!choice.store)
            return null;
        // Authorship and scope come from authenticated conversation, not from the model's response.
        const guarded: WithScope = fn => auth(async (scope) => {
            for (const ref of [invocation.agent, invocation.conversation, invocation.promptTemplate])
                if (!scoped(scope.session, scope.identity, ref))
                    throw new Refusal(403, 'forbidden');
            const gate: Meta = { memory_id: 'extractor', revision: 1, scope: template.scope, owner_subject_id: scope.identity.principal.subjectId, binding: template.binding, origins: template.sources, source_kind: template.sourceKind ?? 'manual', state: 'pending' };
            if (!await allowed(scope.session, scope.identity, gate, context))
                throw new Refusal(403, 'forbidden');
            return fn(scope);
        });
        await guarded(async () => undefined);
        const response = await router.invoke(guarded, { ...invocation, promptProvenance: [promptStamp('memory.extract',memoryInstructions)], mode: 'ask', hasContext: true, sources: [], memoryIds: [], maxOutputTokens: Math.min(invocation.maxOutputTokens, 256),
            messages: [{ role: 'system', content: memoryInstructions }, ...safe] }, context);
        if (response.state !== 'answer')
            throw invalid('extractor');
        assertSafe(response.answer);
        const text = response.answer.trim();
        if (!text || [...text].length > 300)
            throw invalid('extractor');
        return guarded(({ session, identity }) => remember(session, identity, { ...template, text, kind: choice.kind, explicitRequest: choice.confirmed }, key, context, choice));
    }
    /** Approval box: what this person can decide (pending) or what has already been decided and she can see. No item text that normal reading would deny. */
    async function approvals(s: TenantSession, i: ResolvedIdentity, state: 'pending' | 'approved' | 'rejected', context: MemoryContext): Promise<{ items: Memory[]; partial: boolean; decisions: Record<string, { subjectId: string; decidedAt: string; reason: string | null }> }> {
        const listed = await page(s, i, { state: state === 'pending' ? 'pending' : state === 'approved' ? 'active' : 'superseded', limit: 100 }, context);
        if (state === 'pending')
            return { items: listed.items.filter(item => mayDecide(i, item.scope, item.ownerSubjectId)), partial: listed.page.partial, decisions: {} };
        const decided = listed.items.filter(item => item.approval);
        const found = decided.length ? await s.query<{ approval_id: string; decision: 'approve' | 'reject'; subject_id: string; decided_at: Date; reason: string | null }>('SELECT approval_id, decision, subject_id, decided_at, reason FROM tess.memory_approvals WHERE tenant_id=$1 AND workspace_id=$2 AND approval_id = ANY($3::text[])', [s.tenantId, i.principal.workspaceId, decided.map(item => item.approval!.id)]) : { rows: [] };
        const wanted = state === 'approved' ? 'approve' : 'reject';
        const byApproval = new Map(found.rows.map(row => [row.approval_id, row.decision]));
        const kept = decided.filter(item => byApproval.get(item.approval!.id) === wanted);
        const rows = new Map(found.rows.map(row => [row.approval_id, row]));
        return { items: kept, partial: listed.page.partial, decisions: Object.fromEntries(kept.map(item => { const row = rows.get(item.approval!.id)!; return [item.ref.id, { subjectId: row.subject_id, decidedAt: row.decided_at.toISOString(), reason: row.reason }]; })) };
    }
    /** Stable block from the start of conversation. Tess records these ids in ModelInvocation.memoryIds. */
    async function profile(s: TenantSession, i: ResolvedIdentity, context: MemoryContext): Promise<Memory[]> {
        const personal = await page(s, i, { scope: 'personal', state: 'active', limit: Math.min(10, maxPersonal) }, context);
        const workspace = await page(s, i, { scope: 'workspace', state: 'active', limit: Math.min(10, maxShared) }, context);
        return [...personal.items, ...workspace.items];
    }
    return { remember: (s: TenantSession, i: ResolvedIdentity, r: unknown, k: string, c: MemoryContext) => remember(s, i, r, k, c), recall, get, history, profile, extract, list: (s: TenantSession, i: ResolvedIdentity, input: MemoryListRequest, c: MemoryContext) => page(s, i, input, c),
        approve: (s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, c: MemoryContext, reason?: string) => decide(s, i, id, 'approve', expected, key, c, reason),
        reject: (s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, c: MemoryContext, reason?: string) => decide(s, i, id, 'reject', expected, key, c, reason), approvals, forget };
}
export type MemoryService = ReturnType<typeof createMemoryService>;
