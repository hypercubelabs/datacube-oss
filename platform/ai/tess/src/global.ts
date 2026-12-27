import { legacyDefaultInstructions, previousDefaultInstructions, defaultInstructions } from '@datacube/ai-prompts/global';
export { legacyDefaultInstructions } from '@datacube/ai-prompts/global';
import { randomUUID } from 'node:crypto';
import { beginIdempotent, createFilesService, Denied, finishIdempotent, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { Conversation, ConversationCancelReceipt, ConversationForgetReceipt, ConversationSummary, ResourceRef, TessAgentSpec } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { bad, checked, conflict, safeText } from './protocol.ts';
import { emit } from './durable.ts';
import { readUpTo } from './conversation-messages.ts';
import { hidden, inScope, refOf } from './store.ts';
import type { Context, Scope, Store } from './store.ts';

/** Standard agent of Global Tess (DAT-48/51): registered once per workspace, with all DAT-44 tools. */
export const defaultAgentId = 'tess';
/** Text of the first version of the default agent (without find_tables/run_sql): old installations that still have it intact are updated. */
export const defaultAgentSpec = (): TessAgentSpec => ({
  id: defaultAgentId,
  instructions: defaultInstructions,
  modelPolicy: 'default',
  tools: [{ name: 'object', maxCalls: 4 }, { name: 'relation', maxCalls: 4 }, { name: 'saved_query', maxCalls: 4 }, { name: 'dataset', maxCalls: 4 }, { name: 'policy_search', maxCalls: 4 }, { name: 'semantic_search', maxCalls: 4 }, { name: 'memory_recall', maxCalls: 4 }, { name: 'find_tables', maxCalls: 4 }, { name: 'run_sql', maxCalls: 4 }, { name: 'propose_action', maxCalls: 1 }],
  maxSteps: 16, maxOutputTokens: 2048, classification: 'internal', policyDocuments: [], memoryExtraction: true,
});
export const efforts = ['auto', 'low', 'high'] as const;
type Page = { items: ConversationSummary[]; nextCursor: string | null };
const epoch = '1970-01-01T00:00:00.000Z';
const lineOf = (text: string, max: number): string => safeText(text).replace(/\s+/g, ' ').trim().slice(0, max);
/** Short title of the conversation: the model; without it, the abstract; without summary, the question. Pure text of a line, up to 60 characters (cut in word). */
export const titleFrom = (title: string | undefined, summary: string | undefined, prompt: string): string => {
  const line = lineOf(title || summary || prompt, 300);
  if (!line) return 'Conversa';
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60), space = cut.lastIndexOf(' ');
  return (space > 30 ? cut.slice(0, space) : cut).replace(/[s,;:.-]+$/, '') + '…';
};
export const summaryFrom = (summary: string | undefined, prompt: string): string => (summary ? lineOf(summary, 500) : lineOf(prompt, 200)) || 'Conversa';

export const instructionsFile = '.assistant_instructions.md', instructionsLimit = 20000;
/** Final states of the recorded step; any other (in progress, approval, queue or compute) is pending and closes as `failed`. */
const terminalStepStates: ReadonlySet<string> = new Set(['done', 'failed', 'stopped']);
export interface GlobalPorts { catalog?: CatalogService; discard?: (s: TenantSession, i: ResolvedIdentity, previewId: string) => Promise<void> }
/**
 * * Closes, in conversation, the response of an invocation that stopped expecting approval: the text turns the motive and the pending step turns
 * `failed`. The speech becomes "interrupted": without citation and without sources in the message (no orphan quote in the following question history); the cards of the steps save what
 * was read. It touches the messages (new content review). No invocation message, does nothing.
 */
export async function closePartial(store: Store, s: TenantSession, i: ResolvedIdentity, conversationId: string, invocationId: string, text: string, output = 'Not run'): Promise<void> {
  const current = await store.conversation(s, i, conversationId, true);
  const mine = (m: Conversation['messages'][number]): boolean => m.role === 'assistant' && m.invocation?.id === invocationId;
  if (!current.messages.some(mine)) return;
  const revision = current.revision + 1, contentRevision = (current.contentRevision ?? 0) + 1;
  const next = assertValid<Conversation>('Conversation', { ...current, revision, contentRevision, ref: { ...current.ref, version: `r${revision}` }, updatedAt: new Date().toISOString(),
    messages: current.messages.map(m => mine(m) ? { ...m, content: text, citationIds: [], sources: [], steps: (m.steps ?? []).map(step => !terminalStepStates.has(step.state) && step.toolName !== 'propose_action' ? { ...step, state: 'failed' as const, output } : step) } : m) });
  await store.saveConversation(s, i, next, revision);
}
export interface ActiveRow { invocation_id: string; conversation_id: string; state: string; attempt: number; checkpoint: { pendingPreview?: string | null } | null }
/**
 * * Request for cancellation of an invocation (the line must be locked by caller). No worker holding (row, approval, uncertain effect) the final
 * state leaves on time; with worker, `cancel_requested` and who executes closes. Effect already confirmed is never undone.
 */
export async function cancelInvocationRow(store: Store, discard: GlobalPorts['discard'], s: TenantSession, i: ResolvedIdentity, row: ActiveRow): Promise<'cancelled' | 'cancel_requested' | 'noop'> {
  const ws = i.principal.workspaceId;
  if (row.state === 'cancel_requested') return 'cancel_requested';
  if (row.state === 'running') {
    const changed = await s.query("UPDATE tess.agent_invocations SET state='cancel_requested',version=version+1 WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 AND state='running'", [s.tenantId, ws, row.invocation_id]);
    if (changed.rowCount !== 1) return 'noop';
    await emit(s, ws, row.invocation_id, row.attempt, 'cancel_requested');
    return 'cancel_requested';
  }
  const closed = await s.query("UPDATE tess.agent_invocations SET state='cancelled',checkpoint=NULL,lease_owner=NULL,lease_until=NULL,finished_at=clock_timestamp(),version=version+1 WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 AND state=$4", [s.tenantId, ws, row.invocation_id, row.state]);
  if (closed.rowCount !== 1) return 'noop';
  if (row.checkpoint?.pendingPreview) await discard?.(s, i, row.checkpoint.pendingPreview);
  await closePartial(store, s, i, row.conversation_id, row.invocation_id, 'Stopped before the step ran. Nothing was run.', 'Stopped by you; nothing ran.');
  await emit(s, ws, row.invocation_id, row.attempt, 'cancelled');
  return 'cancelled';
}
export function createGlobal(store: Store, ports: GlobalPorts, verify: (scope: Scope, c: Conversation) => Promise<void>, ctx: Context) {
  async function write(s: TenantSession, i: ResolvedIdentity, current: Conversation, change: Partial<Conversation>): Promise<Conversation> {
    const revision = current.revision + 1;
    const next = assertValid<Conversation>('Conversation', { ...current, ...change, revision, ref: { ...current.ref, version: `r${revision}` } });
    await store.saveConversation(s, i, next, revision);
    return next;
  }
  const expect = (c: Conversation, expected: number): void => { if (c.revision !== expected) throw conflict(); };

  /**
   * * Standard workspace agent. Reading (GET) does not ask the person for `create`: the record is from installation, idempotent and
   * system identity. Forgotten Id (ledger) does not return: the agent is reregistered with the next free id. ACL read is always valid.
   */
  async function defaultAgent(scope: Scope): Promise<{ agent: ResourceRef; effort: Array<'auto' | 'low' | 'high'>; approvalMode: 'ask' | 'auto' }> {
    const { session: s, identity: i } = scope;
    let chosen: string | null = null;
    for (let n = 1; n <= 50 && !chosen; n++) {
      const id = n === 1 ? defaultAgentId : `${defaultAgentId}-${n}`;
      const gone = await s.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [s.tenantId, i.principal.workspaceId, 'agent', id]);
      if (gone.rows.length) continue;
      const have = await s.query('SELECT 1 FROM tess.agents WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 LIMIT 1', [s.tenantId, i.principal.workspaceId, id]);
      if (!have.rows.length) await store.registerInstallation(s, i.principal.workspaceId, { ...defaultAgentSpec(), id }, 'users');
      else {
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}/${i.principal.workspaceId}/agent/${id}`]);
        const spec={...defaultAgentSpec(),id},previous={...spec,tools:spec.tools.filter(t=>t.name!=='semantic_search')};
        const head=(await s.query<{body:{spec:TessAgentSpec}}>('SELECT body FROM tess.agents WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 ORDER BY revision DESC LIMIT 1',[s.tenantId,i.principal.workspaceId,id])).rows[0];
        const safeUpgrade=head&&digest(head.body.spec)===digest(previous);
        await store.registerInstallation(s,i.principal.workspaceId,spec,'users',safeUpgrade?[legacyDefaultInstructions,previousDefaultInstructions,spec.instructions]:[legacyDefaultInstructions,previousDefaultInstructions]);
      }
      chosen = id;
    }
    if (!chosen) throw conflict();
    const found = await store.agent(s, i, chosen);
    return { agent: found.ref, effort: [...efforts], approvalMode: await store.approvalDefault(s, i) };
  }

  async function list(scope: Scope, query: { limit?: number; cursor?: string; q?: string }): Promise<Page> {
    const { session: s, identity: i } = scope;
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw bad('limit');
    const q = query.q?.trim() || null;
    if (q !== null && q.length > 256) throw bad('q');
    let offset = 0;
    if (query.cursor !== undefined) {
      try {
        const c = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')) as { o?: unknown; q?: unknown };
        if (!Number.isSafeInteger(c.o) || (c.o as number) < 0 || (c.q ?? null) !== q) throw new Error('cursor');
        offset = c.o as number;
      } catch { throw bad('cursor'); }
    }
    await store.allow(s, i, refOf(s, i, 'conversation', 'collection'), 'read');
    const rows = await s.query<{ body: Conversation; running: boolean; first_at: Date | null }>(
      `SELECT c.body, (SELECT min(a.created_at) FROM tess.agent_invocations a WHERE a.tenant_id=c.tenant_id AND a.workspace_id=c.workspace_id AND a.conversation_id=c.conversation_id) AS first_at, EXISTS(SELECT 1 FROM tess.agent_invocations a WHERE a.tenant_id=c.tenant_id AND a.workspace_id=c.workspace_id AND a.conversation_id=c.conversation_id AND a.state IN ('queued','running','cancel_requested')) AS running
       FROM tess.conversations c
       WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.subject_id=$3 AND c.body->>'state'='active'
         AND c.body->'agent'->>'id' ~ '^tess(-[0-9]+)?$'
         AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=c.tenant_id AND l.workspace_id=c.workspace_id AND l.resource_kind='conversation' AND l.resource_id=c.conversation_id)
         AND ($4::text IS NULL OR position(lower($4) in lower(CASE WHEN $7 THEN 'Conversa' ELSE coalesce(c.body->>'title','') END))>0)
       ORDER BY coalesce((c.body->>'pinned')='true',false) DESC, coalesce(c.body->>'updatedAt','') DESC, c.conversation_id
       LIMIT $5 OFFSET $6`, [s.tenantId, i.principal.workspaceId, i.principal.subjectId, q, limit + 1, offset, ctx.tokenScopes !== undefined]);
    const items: ConversationSummary[] = [];
    for (const { body, running, first_at } of rows.rows.slice(0, limit)) {
      if (ctx.tokenScopes !== undefined) {
        try { await store.allow(s, i, body.ref, 'read'); }
        catch (error) { if (error instanceof Refusal && error.status === 404) continue; throw error; }
      }
      const created = body.createdAt ?? first_at?.toISOString() ?? epoch;
      items.push(assertValid<ConversationSummary>('ConversationSummary', {
        ref: body.ref, title: ctx.tokenScopes === undefined ? body.title ?? 'Conversa' : 'Conversa',
        summary: ctx.tokenScopes === undefined ? body.summary ?? null : null, pinned: body.pinned === true, running,
        createdAt: created, updatedAt: body.updatedAt ?? created,
      }));
    }
    const nextCursor = rows.rows.length > limit ? Buffer.from(JSON.stringify({ o: offset + limit, q }), 'utf8').toString('base64url') : null;
    return { items, nextCursor };
  }

  async function patch(scope: Scope, id: string, request: unknown, expected: number): Promise<Conversation> {
    const { session: s, identity: i } = scope;
    const body = checked<{ title?: string; pinned?: boolean; approvalMode?: 'ask' | 'auto' }>('ConversationPatch', request);
    if (body.title !== undefined && safeText(body.title) !== body.title) throw bad('title');
    const current = await store.conversation(s, i, id, true);
    expect(current, expected);
    const change: Partial<Conversation> = {};
    if (body.title !== undefined) { change.title = body.title.trim(); change.titleSource = 'user'; change.updatedAt = new Date().toISOString(); }
    if (body.pinned !== undefined) change.pinned = body.pinned;
    if (body.approvalMode !== undefined) change.approvalMode = body.approvalMode;
    if (body.title !== undefined && !change.title) throw bad('title');
    const next = await write(s, i, current, change);
    await store.audit(s, i, 'conversation.patch', next.ref, { fields: Object.keys(body) });
    return next;
  }

  async function forget(scope: Scope, id: string, request: unknown, expected: number, key: string): Promise<ConversationForgetReceipt> {
    const { session: s, identity: i } = scope;
    const body = checked<{ resources: ResourceRef[]; reason: 'user_request' | 'retention' | 'administrative' }>('DeletionCommand', request);
    const target = body.resources[0];
    if (body.resources.length !== 1 || !target || target.kind !== 'conversation' || target.id !== id) throw bad('resources');
    inScope(s, i, target);
    const operation = 'tess.conversation.forget', d = digest({ workspace: i.principal.workspaceId, id, body, expected });
    const prior = await beginIdempotent<ConversationForgetReceipt>(s, i.principal.subjectId, operation, key, d);
    if (prior.replay) return prior.replay;
    // Only the owner forgets his own conversation; the one of another responds as nonexistent.
    const current = await store.conversation(s, i, id, true);
    expect(current, expected);
    if (target.version !== `r${expected}`) throw conflict();
    const inserted = await s.query<{ ledger_id: string; recorded_at: Date }>("INSERT INTO fundacao.deletion_ledger (tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES ($1,$2,'conversation',$3,$4) RETURNING ledger_id,recorded_at", [s.tenantId, i.principal.workspaceId, id, body.reason]);
    const row = inserted.rows[0]!;
    const receipt = assertValid<ConversationForgetReceipt>('ConversationForgetReceipt', { conversation: current.ref, ledgerId: row.ledger_id, state: 'deleted', forgottenAt: row.recorded_at.toISOString() });
    await finishIdempotent(s, i.principal.subjectId, operation, key, d, receipt);
    await store.audit(s, i, 'conversation.forget', current.ref, { ledgerId: row.ledger_id });
    return receipt;
  }

  async function fork(scope: Scope, id: string, request: unknown, expected: number, key: string): Promise<Conversation> {
    const { session: s, identity: i } = scope;
    const body = checked<{ messageId: string }>('ConversationForkRequest', request);
    const operation = 'tess.conversation.fork', d = digest({ workspace: i.principal.workspaceId, id, body, expected });
    const prior = await beginIdempotent<Conversation>(s, i.principal.subjectId, operation, key, d);
    if (prior.replay) return store.conversation(s, i, prior.replay.ref.id);
    const source = await store.conversation(s, i, id);
    expect(source, expected);
    // The copy takes the entire conversation to the chosen message (not only the recent window that the reading returns).
    const upTo = await readUpTo({ s, ws: i.principal.workspaceId, id }, body.messageId);
    if (!upTo || (ctx.tokenScopes !== undefined && upTo.some(message => message.role !== 'user'))) throw hidden();
    // The sources quoted by the copied messages must remain visible to the person.
    const copied = { ...source, messages: upTo };
    await verify(scope, copied);
    await store.allow(s, i, refOf(s, i, 'conversation', 'collection'), 'create');
    const newId = randomUUID(), now = new Date().toISOString();
    const value = assertValid<Conversation>('Conversation', {
      ref: refOf(s, i, 'conversation', newId), agent: source.agent, subjectId: i.principal.subjectId, instructionVersion: source.instructionVersion, state: 'active', revision: 1,
      title: ctx.tokenScopes === undefined ? `${source.title ?? 'Conversa'} (bifurcação)`.slice(0, 300) : 'Conversa', titleSource: 'user', summary: ctx.tokenScopes === undefined ? source.summary ?? undefined : undefined, pinned: false, approvalMode: source.approvalMode ?? 'ask', createdAt: now, updatedAt: now,
      // The receipt of the invocation belongs to the conversation of origin; the copy guards the contents and sources without pointing to it.
      messages: copied.messages.map(m => ({ ...m, invocation: null, ...(m.steps ? { steps: m.steps.map(step => !terminalStepStates.has(step.state) && step.toolName !== 'propose_action' ? { ...step, state: 'failed' as const, output: 'Not run' } : step) } : {}) })),
    });
    await store.insertConversation(s, i, value);
    await store.audit(s, i, 'conversation.fork', value.ref, { from: source.ref, messageId: body.messageId });
    const stored = await store.conversation(s, i, newId);
    await finishIdempotent(s, i.principal.subjectId, operation, key, d, stored);
    return stored;
  }

  /** Prompt version and model of calls that produced the answer (tess.invocations), by the list recorded in the agent's call. */
  async function answeredBy(s: Scope['session'], workspace: string, invocationId: string | undefined): Promise<{ invocation?: string; prompts?: Array<{ id: string; version: number; digest: string }>; models?: string[] }> {
    if (!invocationId) return {};
    const body = (await s.query<{ body: { modelInvocations?: Array<{ id: string }> } }>('SELECT body FROM tess.agent_invocations WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 ORDER BY attempt DESC LIMIT 1', [s.tenantId, workspace, invocationId])).rows[0]?.body;
    const ids = (body?.modelInvocations ?? []).map(m => m.id).filter(id => typeof id === 'string').slice(0, 16);
    if (!ids.length) return { invocation: invocationId };
    const rows = (await s.query<{ model: { id?: string; version?: string }; prompt_provenance: Array<{ id: string; version: number; digest: string }> }>('SELECT model, prompt_provenance FROM tess.invocations WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id = ANY($3::text[])', [s.tenantId, workspace, ids])).rows;
    const prompts = new Map<string, { id: string; version: number; digest: string }>();
    for (const row of rows) for (const p of row.prompt_provenance ?? []) prompts.set(`${p.id}:${p.version}:${p.digest}`, { id: p.id, version: p.version, digest: p.digest });
    return { invocation: invocationId, prompts: [...prompts.values()].slice(0, 16), models: [...new Set(rows.map(r => `${r.model?.id ?? ''}${r.model?.version ? '@' + r.model.version : ''}`).filter(Boolean))].slice(0, 8) };
  }

  async function feedback(scope: Scope, id: string, messageId: string, request: unknown, expected: number, key: string): Promise<Conversation> {
    const { session: s, identity: i } = scope;
    const body = checked<{ rating: 'good' | 'bad' | null }>('MessageFeedbackRequest', request);
    const operation = 'tess.conversation.feedback', d = digest({ workspace: i.principal.workspaceId, id, messageId, body, expected });
    const prior = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, d);
    if (prior.replay) return store.conversation(s, i, prior.replay.id);
    const current = await store.conversation(s, i, id, true);
    expect(current, expected);
    const message = current.messages.find(m => m.id === messageId);
    if (!message || message.role !== 'assistant') throw hidden();
    const next = await write(s, i, current, { messages: current.messages.map(m => m.id === messageId ? { ...m, feedback: body.rating } : m) });
    // Feedback cycle (DAT-178 T6): the note gets what it answered, only ids and versions (the prompt version and the template of each call), never text of the conversation.
    const ws = i.principal.workspaceId;
    if (body.rating === null) await s.query('DELETE FROM tess.message_feedback WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND message_id=$4', [s.tenantId, ws, id, messageId]);
    else {
      const answered = await answeredBy(s, ws, message.invocation?.id);
      await s.query(`INSERT INTO tess.message_feedback(tenant_id,workspace_id,conversation_id,message_id,rating,rated_by,invocation_id,prompts,models) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (tenant_id,workspace_id,conversation_id,message_id) DO UPDATE SET rating=EXCLUDED.rating,rated_by=EXCLUDED.rated_by,invocation_id=EXCLUDED.invocation_id,prompts=EXCLUDED.prompts,models=EXCLUDED.models,rated_at=clock_timestamp()`,
      [s.tenantId, ws, id, messageId, body.rating, i.principal.subjectId, answered.invocation ?? null, JSON.stringify(answered.prompts ?? []), JSON.stringify(answered.models ?? [])]);
    }
    await store.audit(s, i, 'conversation.feedback', next.ref, { messageId, rating: body.rating });
    await finishIdempotent(s, i.principal.subjectId, operation, key, d, { id });
    return next;
  }

  async function cancel(scope: Scope, id: string, request: unknown, expected: number, key: string): Promise<ConversationCancelReceipt> {
    const { session: s, identity: i } = scope;
    checked('ConversationCancelRequest', request);
    const operation = 'tess.conversation.cancel', d = digest({ workspace: i.principal.workspaceId, id, expected });
    const prior = await beginIdempotent<ConversationCancelReceipt>(s, i.principal.subjectId, operation, key, d);
    if (prior.replay) return prior.replay;
    const current = await store.conversation(s, i, id, true);
    expect(current, expected);
    // DAT-173: the same way of cancellation by invocation. Queue, pending approval and uncertain effect saw `cancelled` at the time;
    // running in progress turns `cancel_requested` and the worker aborts the model and calls in flight before recording `cancelled`.
    const active = await s.query<ActiveRow>(
      "SELECT invocation_id, conversation_id, state, attempt, checkpoint FROM tess.agent_invocations WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND state IN ('queued','running','awaiting_approval','cancel_requested','effect_uncertain') ORDER BY queued_at FOR UPDATE",
      [s.tenantId, i.principal.workspaceId, id]);
    const first = active.rows[0];
    for (const row of active.rows) await cancelInvocationRow(store, ports.discard, s, i, row);
    // The version of the receipt is that of the invocation record itself (`r1`), the same as the invocation answer loads.
    const invocation = first ? refOf(s, i, 'agent-invocation', first.invocation_id, 1) : null;
    const receipt = assertValid<ConversationCancelReceipt>('ConversationCancelReceipt', { conversation: current.ref, invocation, state: invocation ? 'cancelled' : 'idle' });
    await store.audit(s, i, 'conversation.cancel', current.ref, { cancelled: invocation?.id ?? null });
    await finishIdempotent(s, i.principal.subjectId, operation, key, d, receipt);
    return receipt;
  }

  /**
   * *Instruction files (data without authority): `/Users/<pessoa>/.assistant_instructions.md` and `/Workspace/.assistant_instructions.md`
   * (type Workspace File). Direct search by path without scanning folders; the person's ACL is valid in each folder and file.
   * Absence or lack of access is not an error. Not more than 20,000 characters per file.
   */
  async function instructions(scope: Scope): Promise<Array<{ label: string; text: string }>> {
    const { session: s, identity: i } = scope;
    if (!ports.catalog) return [];
    const catalog = ports.catalog, files = createFilesService(catalog);
    const access = (error: unknown): boolean => error instanceof Refusal && [401, 403, 404].includes(error.status);
    let tree;
    try { tree = unwrap(await catalog.workspaceTree(s, i, ctx)); } catch (error) { if (access(error)) return []; throw error; }
    const found: Array<{ label: string; text: string }> = [];
    const paths: Array<[string, string]> = [];
    if (tree.home) paths.push(['pessoa', `/Users/${tree.home.name}/${instructionsFile}`]);
    paths.push(["workspace", `/${instructionsFile}`]); // The root of Workspace is the screen's "/Workspace"
    for (const [label, path] of paths) {
      try {
        const entry = await catalog.resolveWorkspacePath(s, i, path, ctx);
        if (entry instanceof Denied) continue;
        const resolved = unwrap(entry);
        if (resolved.kind !== 'file') continue;
        const file = unwrap(await files.get(s, i, resolved.ref.id, ctx));
        const text = safeText(file.content.slice(0, instructionsLimit), true);
        if (text.trim()) found.push({ label, text });
      } catch (error) { if (!access(error)) throw error; }
    }
    return found;
  }
  return { defaultAgent, list, patch, forget, fork, feedback, cancel, instructions };
}
export type Global = ReturnType<typeof createGlobal>;
