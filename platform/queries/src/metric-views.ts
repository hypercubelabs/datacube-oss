// Lifecycle of semantic definitions; published versions are immutable.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { Denied, assertIdempotencyKey, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { record } from '@datacube/audit';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { MetricView, MetricViewDefinition, MetricViewPage, MetricViewRequest, MetricViewPreviewRequest, ResourceRef } from '@datacube/contracts-ts';
import type { Outcome, SubmitResult } from '@datacube/runs';
import type { QueriesService } from './service.ts';
import { issueMetricDraft } from './metric-draft.ts';
import { indexRemoveMany, indexUpsert, signCursor, verifyCursor } from '@datacube/search';
import { tokenize } from './sqlnames.ts';
import {metricRankTokens} from './metric-rank.ts';
import {validateMetricLod} from './metric-lod.ts';
import {validateMetricWindows} from './metric-window.ts';
import {metricPercentileEnd} from './metric-percentile.ts';
import {validateMetricParameters} from './metric-parameters.ts';
import { metricViewYaml, parseMetricViewYaml } from './metric-yaml.ts';
import { metricDefinitionReadable } from './metric-readability.ts';

export type { MetricView, MetricViewDefinition, MetricViewPage, MetricViewRequest };
export interface MetricViewsContext { requestId: string; traceId?: string }
export interface MetricViewsOptions { policy: DecideOptions; catalog: CatalogService; queries?: QueriesService; now?: () => Date }
export interface MetricViewsService {
  preview(s: TenantSession, i: ResolvedIdentity, b: unknown, expected: number | null, k: string, c: MetricViewsContext): Promise<Outcome<SubmitResult>>;
  create(s: TenantSession, i: ResolvedIdentity, b: unknown, k: string, c: MetricViewsContext): Promise<MetricView | Denied>;
  list(s: TenantSession, i: ResolvedIdentity, q: { limit?: number; cursor?: string; trashed?: boolean }, c: MetricViewsContext): Promise<MetricViewPage>;
  get(s: TenantSession, i: ResolvedIdentity, id: string, version: string | null, c: MetricViewsContext): Promise<MetricView | Denied>;
  edit(s: TenantSession, i: ResolvedIdentity, id: string, b: unknown, expected: number, k: string, c: MetricViewsContext): Promise<MetricView | Denied>;
  publish(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, k: string, c: MetricViewsContext): Promise<MetricView | Denied>;
  remove(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, k: string, c: MetricViewsContext): Promise<MetricView | Denied>;
  restore(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, k: string, c: MetricViewsContext): Promise<MetricView | Denied>;
}
type Row = { metric_id: string; name: string; definition: MetricViewDefinition; yaml: string | null; comment: string | null; revision: number; published_version: number | null; state: MetricView['state']; owner_subject_id: string; created_at: Date; updated_at: Date };
const columns = 'metric_id,name,definition,yaml,comment,revision,published_version,state,owner_subject_id,created_at,updated_at';
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ref = (tenantId: string, workspaceId: string, id: string, version = 'current'): ResourceRef => ({ tenantId, workspaceId, kind: 'metric_view', id, version });
const bad = (field: string, message?: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], message ? { errorClass: 'parse', message } : undefined);
const conflict = () => new Denied(409, 'revision_conflict');
const nameTaken = (name: string, then = 'Choose another name.') => new Denied(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }], { errorClass: 'catalog', message: `Another metric view is already named ${name}. ${then}` });
const tokenName = (t: ReturnType<typeof tokenize>[number]) => t.type === 'word' ? t.value.toLowerCase() : t.value;

// The standard application: the definition that the engine consults and, when it came from the editor, the YAML as it was written (DAT-248, R6A).
type Parsed = { metricId: string; name: string; definition: MetricViewDefinition; yaml: string | null; comment: string | null };
function body(value: unknown): Parsed {
  let parsed: MetricViewRequest;
  try { parsed = assertValid<MetricViewRequest>('MetricViewRequest', value as MetricViewRequest); }
  catch { throw bad('body'); }
  if ((parsed.definition === undefined) === (parsed.yaml === undefined)) throw bad('body.yaml', 'Send the metric view as yaml or as definition (one of them).');
  const fromYaml = parsed.yaml === undefined ? null : parseMetricViewYaml(parsed.yaml);
  const definition = fromYaml ? fromYaml.definition : parsed.definition!;
  validateMetricParameters(definition);
  validateMetricLod(definition);
  validateMetricWindows(definition);
  const names = [...definition.dimensions, ...definition.measures].map(e => e.name.toLowerCase());
  const joins = definition.joins ?? [];
  for(const expr of [...definition.dimensions.map(field=>field.expr),...(definition.filter?[definition.filter]:[]),...joins.map(join=>join.on)])if(metricRankTokens(tokenize(expr)).size)throw new Refusal(422,'capability_unsupported',[{field:'body.definition',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'Ranking windows are only supported in measures.'});
  if (new Set(names).size !== names.length || new Set(joins.map(j => j.name.toLowerCase())).size !== joins.length || joins.some(j => j.name.toLowerCase() === 'source')) throw bad('body.definition', 'Field, measure and join names must be unique, and no join can be named source.');
  const previousMeasures = new Set<string>();
  for (const measure of definition.measures) {
    const tokens = tokenize(measure.expr);metricRankTokens(tokens);
    const aggregated = tokens.some((token, at) =>
      token.type === 'word' && ['SUM', 'COUNT', 'MIN', 'MAX', 'AVG', 'MEDIAN', 'STDDEV', 'COUNT_IF', 'PERCENTILE'].includes(token.value.toUpperCase()) && tokens[at + 1]?.value === '('
      || (token.type === 'word' || token.type === 'id') && tokens[at - 1]?.value !== '.' && tokens[at + 1]?.value !== '.' && previousMeasures.has(tokenName(token)));
    // MEASURE(x) can only quote stated measure before, as the naked name.
    tokens.forEach((token, at) => {
      if(token.type==='word'&&token.value.toUpperCase()==='PERCENTILE'&&tokens[at+1]?.value==='(')metricPercentileEnd(tokens,at);
      if (token.type === 'word' && token.value.toUpperCase() === 'COUNT_IF' && tokens[at+1]?.value === '(' && tokens[at+2]?.type === 'word' && tokens[at+2]?.value.toUpperCase() === 'DISTINCT') throw new Refusal(422,'capability_unsupported',[{field:'body.definition.measures',reason:'unsupported'}],{errorClass:'unsupported_statement',message:'COUNT_IF(DISTINCT ...) is not supported by this engine.'});

      if (token.type === 'word' && token.value.toUpperCase() === 'MEASURE' && tokens[at + 1]?.value === '(' && tokens[at - 1]?.value !== '.') {
        const target = tokens[at + 2];
        if (!target || (target.type !== 'word' && target.type !== 'id') || tokens[at + 3]?.value !== ')' || !previousMeasures.has(tokenName(target))) throw bad('body.definition.measures', `MEASURE() in measure "${measure.name}" can only refer to a measure declared before it.`);
      }
    });
    if (!aggregated) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.definition.measures', reason: 'unsupported' }], { errorClass: 'unsupported_statement', message: `Measure "${measure.name}" must aggregate (SUM, COUNT, MIN, MAX, AVG, MEDIAN, STDDEV, COUNT_IF or PERCENTILE) or combine measures declared before it.` });
    previousMeasures.add(measure.name.toLowerCase());
  }
  return { metricId: parsed.metricId, name: parsed.name, definition, yaml: fromYaml ? parsed.yaml! : null, comment: fromYaml?.comment ?? null };
}
function toValue(tenant: string, workspace: string, row: Row, version?: number): MetricView {
  // What was born without YAML (POST with definition, or before R6A) shows the YAML generated from the definition.
  return { ref: ref(tenant, workspace, row.metric_id, version === undefined ? 'current' : String(version)), name: row.name, definition: row.definition, yaml: row.yaml ?? metricViewYaml(row.definition, row.comment), comment: row.comment, revision: row.revision, publishedVersion: row.published_version, state: row.state, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}
// The refusal to read the sources comes with the same reason for "does not exist" and "without reading" (nothing reveals which of the two).
const unreadable = () => new Denied(404, 'not_found', [], { errorClass: 'catalog', message: 'The source table, a joined table or a column used in an expression does not exist or you cannot read it.' });
async function permitted(o: MetricViewsOptions, s: TenantSession, i: ResolvedIdentity, value: string, operation: string, c: MetricViewsContext): Promise<boolean> {
  const { decision } = await decideAndAudit(s, i, { resource: ref(s.tenantId, i.principal.workspaceId, value), operation, purpose: i.principal.purpose }, c, o.policy);
  return decision.allow;
}

// Check also metadata: an expression never reveals the name of a column whose
// reading has been deleted. The compiler does the executable syntax validation.

async function readable(o: MetricViewsOptions, s: TenantSession, i: ResolvedIdentity, d: MetricViewDefinition, c: MetricViewsContext): Promise<boolean> {
  const aliases = new Map<string, Set<string>>();
  for (const source of [{ name: 'source', source: d.source }, ...(d.joins ?? [])]) {
    const parts = source.source.split('.');
    if (parts.length !== 3 || parts.some(p => !p)) return false;
    const found = await o.catalog.tableAccess(s, i, { catalog: parts[0]!, schema: parts[1]!, table: parts[2]! }, { ...c });
    if (found instanceof Denied) return false;
    // datasetAccess includes data policy and not just metadata grant.
    const visible = found.access.decision.allowedColumns;
    aliases.set(source.name.toLowerCase(), new Set(visible));
  }
  return metricDefinitionReadable(d, aliases);
}
async function load(s: TenantSession, workspace: string, id: string): Promise<Row | null> {
  return (await s.query<Row>(`SELECT ${columns} FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3`, [s.tenantId, workspace, id])).rows[0] ?? null;
}
async function lock(s: TenantSession, workspace: string): Promise<void> {
  // A namespace lock serializes CREATE by name and CAS between distinct keys.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`metric-views\n${s.tenantId}\n${workspace}`]);
}

// DAT-248 (GOV-01): the search finds the metric view by name. The guard index only name and owner; the revalidation port (searchMetricView) checks, at the time
// of search, the rule of the metric view and the reading of the source tables, such as GET. The withdrawal exits the index.
const indexEntry = (workspaceId: string, row: Row, at: Date) => ({ workspaceId, kind: 'metric_view', id: row.metric_id, version: String(row.revision), title: row.name, snippet: 'metric view', ownerSubjectId: row.owner_subject_id, updatedAt: at, sourceRevision: row.revision });
async function indexMetricView(s: TenantSession, workspaceId: string, row: Row, at: Date): Promise<void> {
  if (row.state === 'retired') await indexRemoveMany(s, { workspaceId, kind: 'metric_view', ids: [row.metric_id] });
  else await indexUpsert(s, indexEntry(workspaceId, row, at));
}
/** Search revalidation port: what the GET would show (reading rule and tables of legible origin), or null. */
export async function searchMetricView(s: TenantSession, i: ResolvedIdentity, id: string, c: MetricViewsContext, options: Pick<MetricViewsOptions, 'policy' | 'catalog'>): Promise<{ name: string; ownerSubjectId: string } | null> {
  if (!identifier.test(id)) return null;
  const row = await load(s, i.principal.workspaceId, id);
  if (!row || row.state === 'retired' || !await permitted(options, s, i, id, 'read', c) || !await readable(options, s, i, row.definition, c)) return null;
  return { name: row.name, ownerSubjectId: row.owner_subject_id };
}
/** Owner permission metadata; the Foundation applies the policy and isolation of workspace. */
export async function metricViewPermissionTarget(s: TenantSession, ws: string, id: string) {
  const row = await load(s, ws, id);
  if (!row || row.state === 'retired') return null;
  const member = (await s.query<{subject_kind: 'human' | 'service'}>('SELECT subject_kind FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3', [s.tenantId, ws, row.owner_subject_id])).rows[0];
  return {ownerSubjectId: row.owner_subject_id, ownerKind: member?.subject_kind ?? 'human' as const, resourceKind: 'metric_view', revision: String(row.revision), columns: [] as string[]};
}
/** Index reconstruction: the live metric views of workspace. */
export async function rebuildSearchIndex(s: TenantSession, workspaceId: string): Promise<number> {
  const rows = (await s.query<Row>(`SELECT ${columns} FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND state<>'retired'`, [s.tenantId, workspaceId])).rows;
  for (const row of rows) await indexUpsert(s, indexEntry(workspaceId, row, row.updated_at));
  return rows.length;
}

export function createMetricViewsService(options: MetricViewsOptions): MetricViewsService {
  const now = options.now ?? (() => new Date());
  // authorize returns true or refusal: lack of rule is 404 mute; unreadable source is 404 with generic (unreadable) motive.
  async function write(s: TenantSession, i: ResolvedIdentity, operation: string, key: string, payload: unknown, c: MetricViewsContext, authorize: () => Promise<true | Denied>, produce: () => Promise<MetricView | Denied>): Promise<MetricView | Denied> {
    key = assertIdempotencyKey(key);
    await lock(s, i.principal.workspaceId);
    const allowed = await authorize();
    if (allowed !== true) return allowed;
    const hash = digest({ workspaceId: i.principal.workspaceId, payload });
    const started = await beginIdempotent<MetricView>(s, i.principal.subjectId, operation, key, hash);
    if (started.replay) {
      // Repeat does not relive information whose source was revoked after receipt.
      return await readable(options, s, i, started.replay.definition, c) ? started.replay : hidden();
    }
    const value = await produce();
    if (value instanceof Denied) return value;
    const saved = await load(s, i.principal.workspaceId, value.ref.id);
    if (saved) await indexMetricView(s, i.principal.workspaceId, saved, now());
    await finishIdempotent(s, i.principal.subjectId, operation, key, hash, value);
    await record(s, { principal: i.principal, operation, resource: { kind: 'metric_view', id: value.ref.id, version: value.ref.version }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, options.policy.versionKey), requestId: c.requestId, payload: { revision: value.revision, state: value.state } });
    return value;
  }
  async function canManage(s: TenantSession, i: ResolvedIdentity, id: string, c: MetricViewsContext): Promise<boolean> {
    const row = await load(s, i.principal.workspaceId, id);
    return row !== null && row.owner_subject_id === i.principal.subjectId && await permitted(options, s, i, id, 'write', c) && await readable(options, s, i, row.definition, c);
  }
  async function sameName(s: TenantSession, workspace: string, name: string, except: string): Promise<boolean> {
    return (await s.query('SELECT 1 FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3 AND metric_id<>$4 AND state<>$5', [s.tenantId, workspace, name, except, 'retired'])).rowCount !== 0;
  }
  const manage = async (s: TenantSession, i: ResolvedIdentity, id: string, c: MetricViewsContext): Promise<true | Denied> => await canManage(s, i, id, c) ? true : hidden();
  return {
    async preview(s, i, value, expected, key, c) {
      if (!options.queries) throw new Refusal(503, 'dependency_unavailable');
      let request: MetricViewPreviewRequest;
      try { request = assertValid<MetricViewPreviewRequest>('MetricViewPreviewRequest', value as MetricViewPreviewRequest); }
      catch { throw bad('body'); }
      assertIdempotencyKey(key);
      if (i.delegate || i.principal.delegatedSubjectId) return {ok: false, refusal: hidden().refusal};
      await lock(s, i.principal.workspaceId);
      const current = await load(s, i.principal.workspaceId, request.metricId);
      if (current) {
        if (!await canManage(s, i, request.metricId, c)) return {ok: false, refusal: hidden().refusal};
        if (expected === null) throw new Refusal(400, 'invalid_schema', [{field: 'if-match', reason: 'required'}]);
        if (expected !== current.revision) return {ok: false, refusal: conflict().refusal};
      } else if (expected !== null || !await permitted(options, s, i, request.metricId, 'create', c)) return {ok: false, refusal: hidden().refusal};
      const parsed = body({metricId: request.metricId, name: current?.name ?? 'preview', yaml: request.yaml});
      if (!await readable(options, s, i, parsed.definition, c)) return {ok: false, refusal: unreadable().refusal};
      // The actual decision of create/MANAGE is the authorization of private consultation; it does not extend the public permission of Queries.
      const {decision} = await decideAndAudit(s, i, {resource: ref(s.tenantId, i.principal.workspaceId, request.metricId),
        operation: current ? 'write' : 'create', purpose: i.principal.purpose}, c, options.policy);
      if (!decision.allow) return {ok: false, refusal: hidden().refusal};
      const permit = issueMetricDraft({session: s, identity: i, metricId: request.metricId, revision: current?.revision ?? null,
        definition: parsed.definition, parameters:request.parameters??{}, ...(request.groupBy===undefined?{}:{groupBy:request.groupBy}), decision});
      return options.queries.runMetricDraft(s, i, permit, key, c, request.computePoolId ? {computePoolId: request.computePoolId} : {});
    },
    async create(s, i, value, key, c) {
      const request = body(value);
      return write(s, i, 'metric-views.create', key, value, c,
        async () => !await permitted(options, s, i, request.metricId, 'create', c) ? hidden() : await readable(options, s, i, request.definition, c) ? true : unreadable(),
        async () => {
          if (await load(s, i.principal.workspaceId, request.metricId)) return conflict();
          if (await sameName(s, i.principal.workspaceId, request.name, request.metricId)) return nameTaken(request.name);
          const row = (await s.query<Row>(`INSERT INTO transformacao.metric_views (tenant_id,workspace_id,metric_id,name,definition,yaml,comment,revision,state,owner_subject_id,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,1,'draft',$8,$9,$9) RETURNING ${columns}`, [s.tenantId, i.principal.workspaceId, request.metricId, request.name, JSON.stringify(request.definition), request.yaml, request.comment, i.principal.subjectId, now()])).rows[0]!;
          return toValue(s.tenantId, i.principal.workspaceId, row);
        });
    },
    async list(s, i, q, c) {
      const limit = q.limit ?? 20;
      const trashed = q.trashed === true;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw bad('limit');
      // The position is only exposed if there is one more OBJETO authorized; there is no total. The trash is only that of the owner.
      const binding = { t: s.tenantId, w: i.principal.workspaceId, u: i.principal.subjectId, d: i.principal.delegatedSubjectId ?? null, p: i.principal.purpose, policy: await currentPolicyVersion(s, i.principal.workspaceId, options.policy.versionKey), resource: trashed ? 'metric-views-trash' : 'metric-views' };
      const key = options.policy.versionKey;
      const offset = q.cursor ? verifyCursor(key, 'workspace-cursor', q.cursor, binding, now().getTime(), { staleKeys: ['policy'] }) : 0;
      const items: MetricView[] = [];
      let scanned = 0, visible = 0, next: number | null = null;
      const filter = trashed ? `state='retired' AND owner_subject_id=$4` : `state<>'retired'`;
      for (;;) {
        const batch = (await s.query<Row>(`SELECT ${columns} FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND ${filter} ORDER BY metric_id COLLATE "C" LIMIT 100 OFFSET $3`, trashed ? [s.tenantId, i.principal.workspaceId, scanned, i.principal.subjectId] : [s.tenantId, i.principal.workspaceId, scanned])).rows;
        if (!batch.length) break;
        for (const row of batch) {
          scanned++;
          if (!await permitted(options, s, i, row.metric_id, trashed ? 'write' : 'read', c) || !await readable(options, s, i, row.definition, c)) continue;
          if (visible++ < offset) continue;
          if (items.length === limit) { next = offset + items.length; break; }
          items.push(toValue(s.tenantId, i.principal.workspaceId, row));
        }
        if (next !== null || batch.length < 100) break;
        if (scanned >= 10000) throw new Refusal(429, 'quota_exceeded');
      }
      return { items, nextCursor: next === null ? null : signCursor(key, 'workspace-cursor', binding, next, now().getTime() + 300000) };
    },
    async get(s, i, value, version, c) {
      if (!identifier.test(value)) return hidden();
      const row = await load(s, i.principal.workspaceId, value);
      if (!row) return hidden();
      // In the dumpster, only the owner who can bring it back sees it (for Restore); for others there is no.
      if (row.state === 'retired') return version === null && await canManage(s, i, value, c) ? toValue(s.tenantId, i.principal.workspaceId, row) : hidden();
      if (!await permitted(options, s, i, value, 'read', c)) return hidden();
      if (version !== null) {
        if (!/^[1-9][0-9]{0,8}$/.test(version)) return hidden();
        const old = (await s.query<{ definition: MetricViewDefinition; yaml: string | null }>('SELECT definition,yaml FROM transformacao.metric_view_versions WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3 AND version_no=$4', [s.tenantId, i.principal.workspaceId, value, Number(version)])).rows[0];
        if (!old || !await readable(options, s, i, old.definition, c)) return hidden();
        return toValue(s.tenantId, i.principal.workspaceId, { ...row, definition: old.definition, yaml: old.yaml, published_version: Number(version), state: 'published' }, Number(version));
      }
      return await readable(options, s, i, row.definition, c) ? toValue(s.tenantId, i.principal.workspaceId, row) : hidden();
    },
    async edit(s, i, id, value, expected, key, c) {
      const request = body(value);
      if (request.metricId !== id || !Number.isSafeInteger(expected) || expected < 1) throw bad('if-match');
      return write(s, i, 'metric-views.edit', key, { request: value, expected }, c,
        async () => !await canManage(s, i, id, c) ? hidden() : await readable(options, s, i, request.definition, c) ? true : unreadable(),
        async () => {
          const row = await load(s, i.principal.workspaceId, id);
          if (!row || row.state === 'retired') return hidden();
          if (row.revision !== expected) return conflict();
          if (await sameName(s, i.principal.workspaceId, request.name, id)) return nameTaken(request.name);
          const updated = (await s.query<Row>(`UPDATE transformacao.metric_views SET name=$4,definition=$5,yaml=$6,comment=$7,revision=revision+1,updated_at=$8 WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3 AND revision=$9 RETURNING ${columns}`, [s.tenantId, i.principal.workspaceId, id, request.name, JSON.stringify(request.definition), request.yaml, request.comment, now(), expected])).rows[0];
          return updated ? toValue(s.tenantId, i.principal.workspaceId, updated) : conflict();
        });
    },
    async publish(s, i, id, expected, key, c) {
      return write(s, i, 'metric-views.publish', key, { id, expected }, c,
        () => manage(s, i, id, c),
        async () => {
          const row = await load(s, i.principal.workspaceId, id);
          if (!row || row.state === 'retired') return hidden();
          if (row.revision !== expected) return conflict();
          const no = (row.published_version ?? 0) + 1;
          await s.query('INSERT INTO transformacao.metric_view_versions (tenant_id,workspace_id,metric_id,version_no,definition,yaml,published_by,published_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [s.tenantId, i.principal.workspaceId, id, no, JSON.stringify(row.definition), row.yaml, i.principal.subjectId, now()]);
          const updated = (await s.query<Row>(`UPDATE transformacao.metric_views SET published_version=$4,state='published',revision=revision+1,updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3 AND revision=$6 RETURNING ${columns}`, [s.tenantId, i.principal.workspaceId, id, no, now(), expected])).rows[0]!;
          return toValue(s.tenantId, i.principal.workspaceId, updated);
        });
    },
    async remove(s, i, id, expected, key, c) {
      return write(s, i, 'metric-views.remove', key, { id, expected }, c,
        () => manage(s, i, id, c),
        async () => {
          const row = await load(s, i.principal.workspaceId, id);
          if (!row || row.state === 'retired') return hidden();
          if (row.revision !== expected) return conflict();
          const updated = (await s.query<Row>(`UPDATE transformacao.metric_views SET state='retired',revision=revision+1,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3 AND revision=$5 RETURNING ${columns}`, [s.tenantId, i.principal.workspaceId, id, now(), expected])).rows[0]!;
          return toValue(s.tenantId, i.principal.workspaceId, updated);
        });
    },
    // DAT-248 (R6A): exits the trash with the same name and returns to the state of before (published if already had version; otherwise draft).
    async restore(s, i, id, expected, key, c) {
      return write(s, i, 'metric-views.restore', key, { id, expected }, c,
        () => manage(s, i, id, c),
        async () => {
          const row = await load(s, i.principal.workspaceId, id);
          if (!row) return hidden();
          if (row.state !== 'retired') return new Denied(409, 'invalid_transition');
          if (row.revision !== expected) return conflict();
          if (await sameName(s, i.principal.workspaceId, row.name, id)) return nameTaken(row.name, 'Rename or move it to Trash before restoring this one.');
          const updated = (await s.query<Row>(`UPDATE transformacao.metric_views SET state=CASE WHEN published_version IS NULL THEN 'draft' ELSE 'published' END,revision=revision+1,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3 AND revision=$5 RETURNING ${columns}`, [s.tenantId, i.principal.workspaceId, id, now(), expected])).rows[0]!;
          return toValue(s.tenantId, i.principal.workspaceId, updated);
        });
    },
  };
}
