import { randomUUID } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Alert, AlertConditionResult, AlertConditionTest, AlertHistory, AlertHistoryPage, AlertPage, AlertPreviewRequest, AlertRequest, AlertUpdate, AlertVersion, AlertVersionPage, InputContract, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { findMemberships, workspaceAdminIdentity, workspacePrincipalEmail } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { alertQueryPrefix, loadQuery } from '@datacube/queries';
import type { QueriesService } from '@datacube/queries';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions, PermissionTarget } from '@datacube/policy';
import { collectPage, decodeCursor, executionIdentity } from '@datacube/runs';
import type { RunsService, Outcome, SubmitResult } from '@datacube/runs';
import { aggregate, evaluate, validateCondition } from './condition.ts';
import type { ResultRows } from './condition.ts';
import { checkSchedule, createdDue, firstDue, nextDue } from './schedule.ts';
import { alertNotificationEvent, checkTemplate, RESULT_ROWS_LIMIT, usesResult } from './template.ts';
import type { ResultValues } from './template.ts';
import { indexUpsert } from '@datacube/search';

interface Context { requestId: string }
/** Recorded definition: SQL is not here, it is only in the internal query pointed out by `query` (fixed version). Run is in own columns. */
type Spec = Omit<AlertRequest, 'sql' | 'context' | 'parameterSchema' | 'runAs'> & { query: Alert['query'] };
/** Prefix of internal alert queries: the server saves them; they have not seen file, Draft, Recents or search result. */
export { alertQueryPrefix, nextDue };
/** Run all budget of the alert editor, same as the SQL editor. */
const previewBudget = { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 };
/** Limit of lines read to aggregate (Sum, Count, Average...): one hundred thousand pages. */
const MAX_RESULT_PAGES = 100;
/** Refusal of query admission -> history code. Compute stopped or no vacancy is dependency, not SQL error. */
export function admissionError(code: string): NonNullable<AlertHistory['errorCode']> {
  if (code === 'query_in_trash' || code === 'table_not_found') return code;
  if (['forbidden', 'not_found', 'policy_revoked'].includes(code)) return 'access_denied';
  if (['invalid_transition', 'quota_exceeded', 'dependency_unavailable'].includes(code)) return 'dependency_unavailable';
  return 'query_failed';
}
type DeliveryError = 'not_found' | 'quota_exceeded' | 'dependency_unavailable';
type DestinationResult = { destinationId: string; deliveryId: string | null; errorCode: DeliveryError | null };
type UserResult = { subjectId: string; deliveryId: string | null; errorCode: DeliveryError | null };
/** The evaluation and the event that the notification shows (the upload rereads the result of her run for the QUERY_RESULT_* variables). */
export interface AlertDelivery { alertId: string; evaluationId: string; event: 'triggered' | 'ok' }
/**
 * * Owner port of notifications: workspace destinations (check that the person can use the destination and queue the shipment) and, for people
 * (R2A, ALR-10), e-mail by SMTP of a e-mail destination released to whom he sends, the same channel as the users of quality monitors.
 */
export interface AlertNotifier {
  check(session: TenantSession, identity: ResolvedIdentity, destinationId: string, ctx: Context): Promise<void>;
  enqueue(session: TenantSession, identity: ResolvedIdentity, destinationId: string, delivery: AlertDelivery, key: string, ctx: Context): Promise<string>;
  /** Refuses (422 with motive) when there is no e-mail (SMTP) destination that the person can use. */
  checkMail(session: TenantSession, identity: ResolvedIdentity, ctx: Context): Promise<void>;
  mail(session: TenantSession, identity: ResolvedIdentity, to: string[], delivery: AlertDelivery, key: string, ctx: Context): Promise<string>;
}
export interface AlertsOptions {
  policy: DecideOptions;
  queries: QueriesService;
  runs: RunsService;
  catalog: CatalogService;
  notifier?: AlertNotifier;
  now?: () => Date;
}
/** Who chose Run as (DAT-321): re-checked for each evaluation. */
interface RunAsAuthor { subjectId: string; subjectKind: Principal['subjectKind']; purpose: string }
interface RunAs { id: string | null; kind: 'human' | 'service' | null; author: RunAsAuthor | null }
const authorOf = (identity: ResolvedIdentity): RunAsAuthor => ({ subjectId: identity.principal.subjectId, subjectKind: identity.principal.subjectKind, purpose: identity.principal.purpose });
/** Changing what runs or how the result is evaluated with Run as of another identity requires authorization to assign it. */
const execution = (spec: Spec) => digest({
  query: spec.query,
  condition: spec.condition,
  emptyResultState: spec.emptyResultState ?? 'error',
  parameters: spec.parameters,
  warehouseId: spec.warehouseId ?? null,
});
interface Row {
  tenant_id: string; workspace_id: string; automation_id: string;
  owner_subject_id: string; owner_kind: Principal['subjectKind']; owner_purpose: string;
  spec: Spec; state: Alert['state']; status: Alert['status']; revision: number;
  next_at: Date; previous_digest: string | null; created_at: Date; updated_at: Date;
  run_as_subject_id: string | null; run_as_kind: Principal['subjectKind'] | null; run_as_author: RunAsAuthor | null; evaluated?: boolean;
}
interface HistoryRow {
  evaluation_id: string; automation_id: string; scheduled_at: Date; started_at: Date;
  finished_at: Date | null; run_id: string | null; status: AlertHistory['status'];
  error_code: AlertHistory['errorCode']; notification_at: Date | null;
  notification_event: 'triggered' | 'ok' | null; notification_destinations: DestinationResult[]; notification_users?: UserResult[];
}
interface VersionRow { version_no: number; spec: Spec; run_as_subject_id: string | null; saved_by: string; saved_at: Date }
type QueryInfo = { sql: string; parameterSchema: InputContract | null };
const NO_PARAMETERS = 'sem_parametros';
const ref = (row: Row, kind = 'automation', id = row.automation_id) => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, kind, id, version: '1' });
const isLegacy = (spec: Spec) => !spec.query.id.startsWith(alertQueryPrefix);
const schemaOf = (parameters: InputContract | null | undefined): InputContract | null => parameters && !parameters.schema.columns.every(c => c.name === NO_PARAMETERS) ? parameters : null;
const dto = (row: Row, q: QueryInfo): Alert => { const { parentId: _parent, ...spec } = row.spec; return assertValid<Alert>('Alert', {
  ...spec, sql: q.sql, parameterSchema: q.parameterSchema, ref: { ...ref(row), version: String(row.revision) }, kind: 'alert', ownerSubjectId: row.owner_subject_id,
  state: row.state, status: row.status, revision: row.revision, nextEvaluationAt: row.next_at.toISOString(), createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(), legacy: isLegacy(row.spec), runAs: row.run_as_subject_id ?? row.owner_subject_id, runAsKind: row.run_as_kind ?? row.owner_kind,
  ...(row.evaluated === undefined ? {} : { evaluated: row.evaluated }),
}); };
const historyDto = (row: Row, h: HistoryRow): AlertHistory => assertValid('AlertHistory', {
  id: h.evaluation_id, alertId: h.automation_id, scheduledAt: h.scheduled_at.toISOString(), finishedAt: h.finished_at?.toISOString() ?? null,
  run: h.run_id ? ref(row, 'run', h.run_id) : null, status: h.status, errorCode: h.error_code,
  notification: h.notification_at ? { channel: 'product', recordedAt: h.notification_at.toISOString(), event: h.notification_event ?? 'triggered', destinations: h.notification_destinations ?? [], users: h.notification_users ?? [] } : null,
});
function limitOf(limit = 20): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return limit;
}
async function load(session: TenantSession, workspace: string, id: string, lock = false): Promise<Row | undefined> {
  return (await session.query<Row>(`SELECT * FROM acoes.automations WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspace, id])).rows[0];
}
/** Metadata port for policy by item; the caller applies the authorization before exposing the result. */
export async function alertPermissionTarget(session: TenantSession, workspace: string, id: string): Promise<PermissionTarget | null> {
  const row = await load(session, workspace, id);
  if (!row || (await session.query("SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='automation' AND resource_id=$3", [session.tenantId,workspace,id])).rows.length) return null;
  return { ownerSubjectId: row.owner_subject_id, ownerKind: row.owner_kind, resourceKind: 'automation', revision: String(row.revision), columns: [] };
}
/** Owner public door for search: no current reading, tombstone or missing alert returns null. */
export async function searchAlert(session: TenantSession, identity: ResolvedIdentity, id: string, context: Context, policy: DecideOptions) {
  const row = await load(session, identity.principal.workspaceId, id);
  if (!row || !await decideAndAudit(session, identity, { resource: ref(row), operation: 'read', purpose: identity.principal.purpose }, context, policy).then(r => r.decision.allow)) return null;
  return { ownerSubjectId: row.owner_subject_id, updatedAt: row.updated_at ?? row.created_at, title: row.spec.name };
}
const STATUSES = ['not_run', 'unknown', 'ok', 'triggered', 'error'] as const;
export type AlertListQuery = { limit?: number; cursor?: string; type?: 'alert' | 'legacy'; owner?: 'me'; modifiedSince?: string; status?: string; parentId?: string };
export type AlertHistoryQuery = { limit?: number; cursor?: string; status?: AlertHistory['status']; from?: string; to?: string };

export function createAlertsService(options: AlertsOptions) {
  const now = options.now ?? (() => new Date());
  async function permitted(session: TenantSession, identity: ResolvedIdentity, row: Row, operation: string, ctx: Context): Promise<boolean> {
    if (await options.catalog.getAsset(session,identity,row.automation_id,ctx) instanceof Denied) return false;
    if (row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind && !identity.delegate) return true;
    return (await decideAndAudit(session,identity,{resource:{...ref(row),kind:'alert'},operation,purpose:identity.principal.purpose},ctx,options.policy)).decision.allow || (await decideAndAudit(session,identity,{resource:ref(row),operation,purpose:identity.principal.purpose},ctx,options.policy)).decision.allow;
  }
  /** `trash`: the person can read the query, but it is in the Recycle Bin; the alert continues to exist and fails with query_in_trash until the restoration (DAT-55). */
  async function readableOrTrash(session: TenantSession, identity: ResolvedIdentity, spec: Spec, ctx: Context): Promise<boolean | 'trash'> {
    if (spec.query.tenantId !== session.tenantId || spec.query.workspaceId !== identity.principal.workspaceId) return false;
    // SQL of the alert itself (internal consultation): who can see the alert sees SQL, as in the reference; there is no permission to consult the part.
    // Legacy alert, fixed on a saved query, continues to require reading of this consultation.
    const internal = !isLegacy(spec);
    const query = internal ? await loadQuery(session, identity.principal.workspaceId, spec.query.id, Number(spec.query.version)) : await options.queries.get(session, identity, spec.query.id, spec.query.version, ctx);
    if (!query) return false;
    // The policy treats deleted item as nonexistent; the alert does not disappear so (it has already been authorized to be created).
    if (query instanceof Denied) return await options.queries.inTrash(session, identity.principal.workspaceId, spec.query.id) ? 'trash' : false;
    if (query.state !== 'published') return false;
    let dropped = false;
    for (const dataset of query.datasets) {
      const access = await options.catalog.datasetAccess(session, identity, dataset.id, ctx);
      // Deleted table (DROP TABLE): the alert continues to exist and the evaluation fails with table_not_found (the query execution returns the reason).
      if (access instanceof Denied) { if (access.refusal.code !== 'table_not_found') return false; dropped = true; }
    }
    return dropped ? 'trash' : true;
  }
  const readable = async (session: TenantSession, identity: ResolvedIdentity, spec: Spec, ctx: Context): Promise<boolean> => (await readableOrTrash(session, identity, spec, ctx)) !== false;
  /** SQL and parameters exit from the query of the fixed version (the insider of the alert, or the save of legacy alerts): one source only. */
  async function queryInfo(session: TenantSession, workspace: string, spec: Spec): Promise<QueryInfo> {
    const found = await loadQuery(session, workspace, spec.query.id, Number(spec.query.version));
    return { sql: found?.sql_text ?? '', parameterSchema: schemaOf(found?.parameters) };
  }
  const withSql = async (session: TenantSession, row: Row): Promise<Alert> => dto(row, await queryInfo(session, row.workspace_id, row.spec));
  /** Save SQL in an internal query (version 1) and return the fixed reference. Same id, same SQL and same parameters reuse the saved. */
  async function internalQuery(session: TenantSession, identity: ResolvedIdentity, queryId: string, sql: string, context: AlertRequest['context'], parameters: InputContract | null, defaults: AlertRequest['parameters'], ctx: Context): Promise<Spec['query'] | Denied> {
    const found = await loadQuery(session, identity.principal.workspaceId, queryId, 1);
    const pinned = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'query' as const, id: queryId, version: '1' };
    if (found) return found.sql_text === sql && found.created_by === identity.principal.subjectId && digest(schemaOf(found.parameters)) === digest(parameters) ? pinned : hidden();
    const saved = await options.queries.save(session, identity, { queryId, sql, dialect: 'duckdb', parameters, datasets: [], ...(parameters && Object.keys(defaults).length ? { parameterDefaults: defaults } : {}), ...(context ? { context } : {}) }, `alert-sql:${queryId}`, { ...ctx, internal: true });
    if (saved instanceof Denied) return saved;
    return { ...pinned, id: saved.ref.id, version: saved.ref.version };
  }
  /** Who performs the evaluation: Run as chosen (owner, other person or service account), with members and revalidated groups. */
  async function executor(session: TenantSession, row: Row, at: Date): Promise<{ principal: Principal; identity: ResolvedIdentity | null; owner: boolean }> {
    const subjectId = row.run_as_subject_id ?? row.owner_subject_id, subjectKind = row.run_as_kind ?? row.owner_kind;
    const principal: Principal = { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId, subjectKind, groups: [], purpose: row.owner_purpose, sessionExpiresAt: new Date(at.getTime() + (row.spec.budget.timeoutSeconds + 120) * 1000).toISOString() };
    return { principal, identity: await executionIdentity(session, principal, { refreshPrincipal: true }), owner: subjectId === row.owner_subject_id && subjectKind === row.owner_kind };
  }
  /** The owner needs to read the alert and data; another Run as identity (already authorized when chosen) needs to read the data. */
  async function canEvaluate(session: TenantSession, identity: ResolvedIdentity | null, owner: boolean, row: Row, ctx: Context): Promise<boolean> {
    if (!identity) return false;
    try {
      // An assignment made by another identity remains valid only as long as the author can assign it.
      // Previous alerts with Run explicit need confirmation before rerunning.
      const author = row.run_as_author;
      if (author) {
        const subjectId = row.run_as_subject_id ?? row.owner_subject_id;
        const assigner = await executionIdentity(session, { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId: author.subjectId, subjectKind: author.subjectKind, groups: [], purpose: author.purpose, sessionExpiresAt: new Date(now().getTime() + 300_000).toISOString() }, { refreshPrincipal: true });
        if (!assigner || !await canAssignRunAs(session, assigner, subjectId, ctx)) return false;
      } else if (!owner || row.run_as_subject_id !== null) return false;
      return (!owner || await permitted(session, identity, row, 'read', ctx)) && await readable(session, identity, row.spec, ctx);
    }
    catch (error) { if (!(error instanceof Refusal)) throw error; return false; }
  }
  /** Run as: the person himself; another person only for workspace administrator; service account with "use" granted (as in Jobs). */
  async function canAssignRunAs(session: TenantSession, identity: ResolvedIdentity, subjectId: string, ctx: Context): Promise<'human' | 'service' | null> {
    if (identity.delegate || identity.principal.delegatedSubjectId) return null;
    const target = (await findMemberships(session, subjectId, identity.principal.workspaceId)).find(m => m.state === 'active');
    if (!target) return null;
    if (target.subjectKind === 'human') return subjectId === identity.principal.subjectId && identity.principal.subjectKind === 'human' || identity.principal.subjectKind === 'human' && !!await workspaceAdminIdentity(session, identity, identity.principal.workspaceId) ? 'human' : null;
    const { decision } = await decideAndAudit(session, identity, { resource: { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'service_principal', id: subjectId, version: String(target.revision) }, operation: 'use', purpose: identity.principal.purpose }, ctx, options.policy);
    return decision.allow && decision.rowFilterDigest === null ? 'service' : null;
  }
  async function authorizeRunAs(session: TenantSession, identity: ResolvedIdentity, row: Row, subjectId: string, ctx: Context): Promise<RunAs | Denied> {
    const isOwner = subjectId === row.owner_subject_id;
    if (isOwner && row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind
      && !identity.delegate && !identity.principal.delegatedSubjectId) return { id: null, kind: null, author: null };
    const kind = await canAssignRunAs(session, identity, subjectId, ctx);
    if (!kind || isOwner && kind !== row.owner_kind) return hidden();
    const author = authorOf(identity);
    return isOwner ? { id: null, kind: null, author } : { id: subjectId, kind, author };
  }
  /** Checks what does not fit in schema: condition, schedule, local budget limit, frequency, destinations and compute that the person can use. */
  async function checkSpec(session: TenantSession, identity: ResolvedIdentity, spec: Spec, ctx: Context): Promise<void> {
    validateCondition(spec.condition);
    checkSchedule(spec.schedule);
    if (spec.budget.timeoutSeconds > 600 || spec.budget.egressHosts.length > 0 || spec.schedule.startAt !== undefined && Date.parse(spec.schedule.startAt) > now().getTime() + 31536000000) throw new Refusal(422, 'capability_unsupported');
    const n = spec.notification;
    if (n && (n.frequency === 'at_most') !== (n.retriggerSeconds !== undefined)) throw new Refusal(400, 'invalid_schema', [{ field: 'notification.retriggerSeconds', reason: 'invalid' }]);
    checkTemplate(n?.template);
    for (const destination of n?.destinations ?? []) {
      if (!options.notifier) throw new Refusal(503, 'dependency_unavailable', [{ field: 'notification.destinations', reason: 'unsupported' }], { message: 'Notification destinations are not configured in this installation.' });
      await options.notifier.check(session, identity, destination, ctx);
    }
    // Notify people (ALR-10): Workspace active people, warned by e-mail; without SMTP released to the savers, the refusal says the reason.
    if (n?.users?.length) {
      if (!options.notifier) throw new Refusal(503, 'dependency_unavailable', [{ field: 'notification.users', reason: 'unsupported' }], { message: 'Email notifications are not configured in this installation.' });
      for (const user of n.users) if (!(await findMemberships(session, user, identity.principal.workspaceId)).some(m => m.state === 'active' && m.subjectKind === 'human')) throw new Refusal(404, 'not_found', [{ field: 'notification.users', reason: 'invalid' }]);
      await options.notifier.checkMail(session, identity, ctx);
    }
    // Result tabs (ALR-15): unique ids.
    if (spec.resultTabs && new Set(spec.resultTabs.map(tab => tab.id)).size !== spec.resultTabs.length) throw new Refusal(400, 'invalid_schema', [{ field: 'resultTabs', reason: 'conflict' }]);
    if (spec.warehouseId) await checkWarehouse(session, identity, spec.warehouseId, ctx);
  }
  /** Connect: the chosen computer exists and the person can execute on it (as in Jobs); without access, 404. */
  async function checkWarehouse(session: TenantSession, identity: ResolvedIdentity, warehouseId: string, ctx: Context): Promise<void> {
    const pool = await options.runs.getComputePool(session, identity, warehouseId, ctx);
    if (!pool.ok) throw pool.refusal;
    const { decision } = await decideAndAudit(session, identity, { resource: pool.value.pool.ref, operation: 'execute', purpose: identity.principal.purpose }, ctx, options.policy);
    if (!decision.allow || decision.rowFilterDigest !== null) throw new Refusal(404, 'not_found', [{ field: 'warehouseId', reason: 'invalid' }]);
  }
  /** Sends the alert query as Run as; returns the run or reason for refusal. */
  async function submitQuery(session: TenantSession, row: Row, identity: ResolvedIdentity, key: string, ctx: Context): Promise<{ runId: string } | { error: NonNullable<AlertHistory['errorCode']> }> {
    if (await options.queries.inTrash(session, row.workspace_id, row.spec.query.id)) return { error: 'query_in_trash' };
    try {
      // Each evaluation executes SQL again: the cache copy inherits the validity of the source result and could win before the collection on the next tick
      // (the denied reading turned access_denied with run in succeeded). The computer chosen in Connect is worth as in Jobs.
      const outcome: Outcome<SubmitResult> = await options.queries.run(session, identity, { query: row.spec.query, parameters: row.spec.parameters, budget: row.spec.budget, use_cached_result: false }, key, { ...ctx, ...(row.spec.warehouseId ? { computePoolId: row.spec.warehouseId } : {}) });
      return outcome.ok ? { runId: outcome.value.run.ref.id } : { error: admissionError(outcome.refusal.code) };
    } catch (cause) { if (!(cause instanceof Refusal)) throw cause; return { error: 'dependency_unavailable' }; }
  }
  /** Maximum time of an evaluation: the consultation and a queue break. */
  const expired = (row: Row, pending: HistoryRow, at: Date): boolean => at.getTime() - pending.started_at.getTime() > (row.spec.budget.timeoutSeconds + 120) * 1000;
  /**
   * * The result is stuck to the sending policy version, and any workspace permission that changes in the middle of the exchange. Tick has already checked that
   * Run follows them with access, so the same evaluation executes the query again under current policy; Whoever lost access is refused this admission.
   */
  async function resubmit(session: TenantSession, row: Row, pending: HistoryRow, identity: ResolvedIdentity, at: Date, ctx: Context): Promise<void> {
    const outcome = expired(row, pending, at) ? { error: 'dependency_unavailable' as const } : await submitQuery(session, row, identity, `alert-${pending.evaluation_id}-${pending.run_id}`, ctx);
    if ('error' in outcome) await finish(session, row, pending, 'error', outcome.error, identity.principal, ctx);
    else await session.query("UPDATE acoes.alert_history SET run_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND evaluation_id=$4 AND status='pending'", [session.tenantId, row.workspace_id, row.automation_id, pending.evaluation_id, outcome.runId]);
  }
  /** Admit an evaluation (scheduled or Run now) and save the history line; without run, the line already exits as error with the reason. */
  async function admit(session: TenantSession, row: Row, identity: ResolvedIdentity | null, access: boolean, scheduledAt: Date, at: Date, ctx: Context): Promise<HistoryRow> {
    const id = randomUUID();
    const outcome = identity && access ? await submitQuery(session, row, identity, `alert-${id}`, ctx) : { error: 'access_denied' as const };
    const runId = 'runId' in outcome ? outcome.runId : null, error = 'error' in outcome ? outcome.error : null;
    const inserted = (await session.query<HistoryRow>(`INSERT INTO acoes.alert_history (tenant_id,workspace_id,automation_id,evaluation_id,scheduled_at,started_at,finished_at,run_id,status,error_code)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [session.tenantId, row.workspace_id, row.automation_id, id, scheduledAt, at, runId ? null : at, runId, runId ? 'pending' : 'error', error])).rows[0]!;
    if (!runId) {
      await session.query("UPDATE acoes.automations SET status='error' WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3", [session.tenantId, row.workspace_id, row.automation_id]);
      row.status = 'error';
    }
    return inserted;
  }
  async function audit(session: TenantSession, row: Row, principal: Principal, operation: string, ctx: Context) {
    await record(session, { principal, operation: `alerts.${operation}`, resource: { kind: 'automation', id: row.automation_id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload: { revision: row.revision, state: row.state, status: row.status } });
  }
  /** Read the result lines: only the first page of a line when everything is First row; with aggregation, up to a hundred pages of a thousand. */
  async function resultRows(session: TenantSession, identity: ResolvedIdentity, runId: string, condition: Spec['condition'], ctx: Context, minRows = 1): Promise<ResultRows | Denied> {
    const first = (condition.aggregation ?? 'first') === 'first' && (!condition.threshold || (condition.threshold.aggregation ?? 'first') === 'first') && minRows <= 1;
    const rows: ResultRows['rows'] = [];
    let cursor: string | undefined, schema: ResultRows['schema'] | undefined;
    for (let page = 0; page < (first ? 1 : MAX_RESULT_PAGES); page++) {
      const result = await options.catalog.readResult(session, identity, runId, { limit: first ? 1 : 1000, ...(cursor ? { cursor } : {}) }, ctx);
      if (result instanceof Denied) return result;
      schema = result.schema; rows.push(...result.rows);
      cursor = result.page.nextCursor ?? undefined;
      if (!cursor || first) return { schema, rows };
    }
    throw new Refusal(422, 'capability_unsupported', [{ field: 'result', reason: 'unsupported' }]);
  }
  /** Send to each alert destination by the notification owner queue, such as the alert owner; each destination has a save point. */
  const deliveryError = (error: Refusal): DeliveryError => error.status === 429 ? 'quota_exceeded' : [401, 403, 404].includes(error.status) ? 'not_found' : 'dependency_unavailable';
  /** One point of rescue by sending: the refusal of a destination does not undo the evaluation or other shipments. */
  async function attempt(session: TenantSession, send: () => Promise<string>): Promise<{ deliveryId: string | null; errorCode: DeliveryError | null }> {
    await session.query('SAVEPOINT alert_delivery');
    try {
      const deliveryId = await send();
      await session.query('RELEASE SAVEPOINT alert_delivery');
      return { deliveryId, errorCode: null };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      await session.query('ROLLBACK TO SAVEPOINT alert_delivery');
      return { deliveryId: null, errorCode: deliveryError(error) };
    }
  }
  /**
   * * Sends to each alert destination by the notices owner queue, such as the alert owner, and a e-mail to Notify (ALR-10), each by the
   * e-mail of the registry (person who left workspace or without e-mail becomes like not_found).
   */
  async function deliver(session: TenantSession, row: Row, evaluationId: string, event: 'triggered' | 'ok', at: Date, ctx: Context): Promise<{ destinations: DestinationResult[]; users: UserResult[] }> {
    const destinations = row.spec.notification?.destinations ?? [], users = row.spec.notification?.users ?? [];
    if (!destinations.length && !users.length) return { destinations: [], users: [] };
    const owner = await executionIdentity(session, { tenantId: row.tenant_id, workspaceId: row.workspace_id, subjectId: row.owner_subject_id, subjectKind: row.owner_kind, groups: [], purpose: row.owner_purpose, sessionExpiresAt: new Date(at.getTime() + 300_000).toISOString() }, { refreshPrincipal: true });
    const delivery: AlertDelivery = { alertId: row.automation_id, evaluationId, event };
    const unavailable = { deliveryId: null, errorCode: owner ? 'dependency_unavailable' as const : 'not_found' as const };
    const out: DestinationResult[] = [];
    for (const destinationId of destinations) {
      const notifier = options.notifier;
      out.push({ destinationId, ...(!notifier || !owner ? unavailable : await attempt(session, () => notifier.enqueue(session, owner, destinationId, delivery, `alert-${evaluationId}-${digest(destinationId).slice(7, 39)}`, ctx))) });
    }
    const people: UserResult[] = [], emails: string[] = [];
    for (const subjectId of users) {
      const email = await workspacePrincipalEmail(session, row.workspace_id, subjectId);
      if (email) emails.push(email); else people.push({ subjectId, deliveryId: null, errorCode: 'not_found' });
    }
    if (emails.length) {
      const notifier = options.notifier;
      const sent = !notifier || !owner ? unavailable : await attempt(session, () => notifier.mail(session, owner, [...new Set(emails)], delivery, `alert-mail-${evaluationId}`, ctx));
      people.unshift(...users.filter(id => !people.some(p => p.subjectId === id)).map(subjectId => ({ subjectId, ...sent })));
    }
    return { destinations: out, users: users.map(id => people.find(p => p.subjectId === id)!) };
  }
  async function finish(session: TenantSession, row: Row, h: HistoryRow, status: 'ok' | 'triggered' | 'error', error: AlertHistory['errorCode'], principal: Principal, ctx: Context, valueDigest?: string | null) {
    const at = now();
    // Frequency: Once notifys when entering Triggered and not again until back to OK (error in the middle does not reopen); Always notify all Triggered evaluation;
    // At most every notifies when entering and again only after the break. "When status returns to ok" warns Triggered to OK turn.
    const n = row.spec.notification ?? { frequency: 'once' as const };
    const previous = status !== 'error' ? (await session.query<{ status: string }>(`SELECT status FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3
      AND evaluation_id<>$4 AND status IN ('ok','triggered') ORDER BY finished_at DESC NULLS LAST, scheduled_at DESC LIMIT 1`, [session.tenantId, row.workspace_id, row.automation_id, h.evaluation_id])).rows[0]?.status : undefined;
    let event: 'triggered' | 'ok' | null = null;
    if (status === 'triggered') {
      if (previous !== 'triggered' || n.frequency === 'always') event = 'triggered';
      else if (n.frequency === 'at_most') {
        const last = (await session.query<{ at: Date | null }>(`SELECT max(notification_at) AS at FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND notification_event='triggered'`, [session.tenantId, row.workspace_id, row.automation_id])).rows[0]?.at;
        if (!last || at.getTime() - last.getTime() >= (n.retriggerSeconds ?? 0) * 1000) event = 'triggered';
      }
    } else if (status === 'ok' && n.notifyOnOk && previous === 'triggered') event = 'ok';
    row.status = status;
    // The new state is saved before upload: the queue reads the alert to mount the message.
    await session.query(`UPDATE acoes.automations SET status=$4, previous_digest=COALESCE($5,previous_digest) WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3`,
      [session.tenantId, row.workspace_id, row.automation_id, status, valueDigest ?? null]);
    const sent = event ? await deliver(session, row, h.evaluation_id, event, at, ctx) : { destinations: [], users: [] };
    await session.query(`UPDATE acoes.alert_history SET status=$4, finished_at=$5, error_code=$6, notification_at=$7, notification_event=$8, notification_destinations=$9::jsonb, notification_users=$10::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND evaluation_id=$3 AND status='pending'`,
      [session.tenantId, row.workspace_id, h.evaluation_id, status, at, error, event ? at : null, event, JSON.stringify(sent.destinations), JSON.stringify(sent.users)]);
    await audit(session, row, principal, 'evaluated', ctx);
  }
  const index = (session: TenantSession, row: Row, at: Date) => indexUpsert(session, { workspaceId: row.workspace_id, kind: 'alert', id: row.automation_id, version: String(row.revision), title: row.spec.name, snippet: 'alert', ownerSubjectId: row.owner_subject_id, updatedAt: at, sourceRevision: row.revision, authorization: { revalidateCheck: 'alert' } });
  async function saveVersion(session: TenantSession, row: Row, savedBy: string, at: Date): Promise<void> {
    await session.query(`INSERT INTO acoes.alert_versions (tenant_id,workspace_id,automation_id,version_no,spec,run_as_subject_id,saved_by,saved_at)
      SELECT $1::text,$2::text,$3::text,COALESCE(max(version_no),0)+1,$4::jsonb,$5::text,$6::text,$7::timestamptz FROM acoes.alert_versions WHERE tenant_id=$1::text AND workspace_id=$2::text AND automation_id=$3::text`,
    [session.tenantId, row.workspace_id, row.automation_id, JSON.stringify(row.spec), row.run_as_subject_id, savedBy, at]);
  }
  /** Creates the alert (SQL itself) after conferences: record, index, register in Workspace and save version 1. */
  async function insert(session: TenantSession, identity: ResolvedIdentity, automationId: string, spec: Spec, runAs: string | undefined, ctx: Context): Promise<Alert | Denied> {
    // Table that the person does not reach is 404, as in any consultation.
    if (await readableOrTrash(session, identity, spec, ctx) !== true) return hidden();
    await checkSpec(session, identity, spec, ctx);
    let runAsKind: 'human' | 'service' | null = null;
    if (runAs !== undefined && runAs !== identity.principal.subjectId) { runAsKind = await canAssignRunAs(session, identity, runAs, ctx); if (!runAsKind) return hidden(); }
    const at = now();
    const row = (await session.query<Row>(`INSERT INTO acoes.automations
      (tenant_id, workspace_id, automation_id, kind, owner_subject_id, owner_kind, owner_purpose, spec, state, next_at, created_at, updated_at, run_as_subject_id, run_as_kind, run_as_author)
      VALUES ($1,$2,$3,'alert',$4,$5,$6,$7::jsonb,'enabled',$8,$9,$9,$10,$11,$12::jsonb) RETURNING *`,
    [session.tenantId, identity.principal.workspaceId, automationId, identity.principal.subjectId, identity.principal.subjectKind, identity.principal.purpose, JSON.stringify(spec), createdDue(spec.schedule, at), at, runAsKind ? runAs : null, runAsKind, runAsKind ? JSON.stringify(authorOf(identity)) : null])).rows[0]!;
    await index(session, row, row.created_at);
    await options.catalog.registerWorkspaceContent(session,identity,{id:row.automation_id,kind:'alert',name:spec.name,...(spec.parentId ? {parentId:spec.parentId}:{})},ctx);
    await saveVersion(session, row, identity.principal.subjectId, at);
    await audit(session, row, identity.principal, 'created', ctx);
    return withSql(session, row);
  }
  /** Reading with writing: the person needs to see the alert (or not 404) and can edit it (or 403). */
  async function writable(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<Row | Denied> {
    const row = await load(session, identity.principal.workspaceId, id, true);
    if (!row || !await permitted(session,identity,row,'read',ctx) || !await readable(session, identity, row.spec, ctx)) return hidden();
    if (!await permitted(session,identity,row,'write',ctx)) return new Denied(403, 'forbidden');
    return row;
  }
  /** Saves the new definition as revision and version; changed agenda recalculates the next active alert assessment. */
  async function replace(session: TenantSession, identity: ResolvedIdentity, row: Row, spec: Spec, runAs: RunAs, ctx: Context, operation: string): Promise<Alert> {
    const at = now();
    const scheduleChanged = digest(spec.schedule) !== digest(row.spec.schedule);
    row.spec = spec; row.revision++; row.updated_at = at; row.run_as_subject_id = runAs.id; row.run_as_kind = runAs.kind; row.run_as_author = runAs.author;
    if (scheduleChanged && row.state === 'enabled') row.next_at = firstDue(spec.schedule, at);
    await session.query('UPDATE acoes.automations SET spec=$4::jsonb, revision=$5, updated_at=$6, next_at=$7, run_as_subject_id=$8, run_as_kind=$9, run_as_author=$10::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3',
      [session.tenantId, row.workspace_id, row.automation_id, JSON.stringify(spec), row.revision, at, row.next_at, runAs.id, runAs.kind, row.run_as_author ? JSON.stringify(row.run_as_author) : null]);
    await saveVersion(session, row, identity.principal.subjectId, at);
    await index(session, row, at);
    await audit(session, row, identity.principal, operation, ctx);
    return withSql(session, row);
  }
  return {
    async create(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<Alert | Denied> {
      if (!isValid('AlertRequest', body)) throw new Refusal(400, 'invalid_schema');
      const request = body as AlertRequest;
      validateCondition(request.condition);
      checkSchedule(request.schedule);
      const operation = `alerts.create.${identity.principal.workspaceId}`;
      const sum = digest(request);
      const receipt = await beginIdempotent<Alert>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) return receipt.replay;
      // SQL is from the alert (as in the reference): it goes to his internal query, never for a user query.
      const automationId = randomUUID();
      const { sql, context: sqlContext, parameterSchema, runAs, ...rest } = request;
      const query = await internalQuery(session, identity, `${alertQueryPrefix}${automationId}`, sql, sqlContext, parameterSchema ?? null, rest.parameters, ctx);
      if (query instanceof Denied) return query;
      const result = await insert(session, identity, automationId, { ...rest, query }, runAs, ctx);
      if (result instanceof Denied) return result;
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    async get(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<Alert | Denied> {
      const row = await load(session, identity.principal.workspaceId, id);
      if (!row || !await permitted(session,identity,row,'read',ctx) || !await readable(session, identity, row.spec, ctx)) return hidden();
      row.evaluated = (await session.query('SELECT 1 FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 LIMIT 1', [session.tenantId, row.workspace_id, id])).rows.length > 0;
      return withSql(session, row);
    },
    /** Editor's comment (ALR-17): Anyone who reads the alert comments; who can manage (owner or `grant`) deletes someone else's comment. */
    async commentReadable(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<boolean> {
      const row = await load(session, identity.principal.workspaceId, id);
      return !!row && await permitted(session, identity, row, 'read', ctx) && await readable(session, identity, row.spec, ctx);
    },
    async commentManage(session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<boolean> {
      const row = await load(session, identity.principal.workspaceId, id);
      return !!row && await permitted(session, identity, row, 'grant', ctx);
    },
    /** List with screen filters: tab (alert/legacy), Owned by me, Modified since and Status (not_run and unknown are both "no status"). */
    async list(session: TenantSession, identity: ResolvedIdentity, query: AlertListQuery, ctx: Context): Promise<AlertPage> {
      const statuses = query.status ? query.status.split(',') : null;
      if (statuses && !statuses.every(s => (STATUSES as readonly string[]).includes(s))) throw new Refusal(400, 'invalid_schema', [{ field: 'status', reason: 'invalid' }]);
      if (query.modifiedSince !== undefined && !Number.isFinite(Date.parse(query.modifiedSince))) throw new Refusal(400, 'invalid_schema', [{ field: 'modifiedSince', reason: 'invalid' }]);
      // Location (ALR-03): the alerts of the folder and subfolders, by the Workspace owner; the folder that the person does not read gives an empty list.
      const inFolder = query.parentId === undefined ? null : await options.catalog.workspaceContentUnder(session, identity, query.parentId, 'alert', ctx);
      if (inFolder !== null && !inFolder.length || query.parentId !== undefined && inFolder === null) return assertValid('AlertPage', { items: [], nextCursor: null });
      const page = await collectPage<Row>(limitOf(query.limit), query.cursor ? decodeCursor(query.cursor) : null,
        async (after, size) => (await session.query<Row>(`SELECT a.*, EXISTS (SELECT 1 FROM acoes.alert_history h WHERE h.tenant_id=a.tenant_id AND h.workspace_id=a.workspace_id AND h.automation_id=a.automation_id) AS evaluated
          FROM acoes.automations a WHERE a.tenant_id=$1 AND a.workspace_id=$2
          AND ($3::timestamptz IS NULL OR (a.created_at,a.automation_id)<($3,$4))
          AND ($6::text IS NULL OR (($6='legacy') = NOT (a.spec->'query'->>'id' LIKE $7)))
          AND ($8::text IS NULL OR a.owner_subject_id=$8)
          AND ($9::timestamptz IS NULL OR a.updated_at>=$9)
          AND ($10::text[] IS NULL OR a.status=ANY($10) OR a.status IS NULL AND (('not_run'=ANY($10) AND NOT EXISTS (SELECT 1 FROM acoes.alert_history h WHERE h.tenant_id=a.tenant_id AND h.workspace_id=a.workspace_id AND h.automation_id=a.automation_id))
            OR ('unknown'=ANY($10) AND EXISTS (SELECT 1 FROM acoes.alert_history h WHERE h.tenant_id=a.tenant_id AND h.workspace_id=a.workspace_id AND h.automation_id=a.automation_id))))
          AND ($11::text[] IS NULL OR a.automation_id=ANY($11))
          ORDER BY a.created_at DESC,a.automation_id DESC LIMIT $5`,
        [session.tenantId, identity.principal.workspaceId, after?.createdAt ?? null, after?.id ?? null, size, query.type ?? null, `${alertQueryPrefix}%`,
          query.owner === 'me' ? identity.principal.subjectId : null, query.modifiedSince ?? null, statuses, inFolder])).rows,
        row => ({ createdAt: row.created_at, id: row.automation_id }), async row => await permitted(session,identity,row,'read',ctx) && await readable(session, identity, row.spec, ctx));
      const items: Alert[] = [];
      for (const row of page.accepted) items.push(await withSql(session, row));
      return assertValid('AlertPage', { items, nextCursor: page.next });
    },
    async history(session: TenantSession, identity: ResolvedIdentity, id: string, query: AlertHistoryQuery, ctx: Context): Promise<AlertHistoryPage | Denied> {
      const row = await load(session, identity.principal.workspaceId, id);
      if (!row || !await permitted(session,identity,row,'read',ctx) || !await readable(session, identity, row.spec, ctx)) return hidden();
      for (const field of ['from', 'to'] as const) if (query[field] !== undefined && !Number.isFinite(Date.parse(query[field]!))) throw new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
      const page = await collectPage<HistoryRow>(limitOf(query.limit), query.cursor ? decodeCursor(query.cursor) : null,
        async (after, size) => (await session.query<HistoryRow>(`SELECT * FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3
          AND ($4::timestamptz IS NULL OR (scheduled_at,evaluation_id)<($4,$5)) AND ($7::text IS NULL OR status=$7) AND ($8::timestamptz IS NULL OR scheduled_at>=$8) AND ($9::timestamptz IS NULL OR scheduled_at<=$9)
          ORDER BY scheduled_at DESC,evaluation_id DESC LIMIT $6`,
        [session.tenantId, row.workspace_id, id, after?.createdAt ?? null, after?.id ?? null, size, query.status ?? null, query.from ?? null, query.to ?? null])).rows,
        h => ({ createdAt: h.scheduled_at, id: h.evaluation_id }), async () => true);
      return assertValid('AlertHistoryPage', { items: page.accepted.map(h => historyDto(row, h)), nextCursor: page.next });
    },
    async setState(session: TenantSession, identity: ResolvedIdentity, id: string, state: Alert['state'], expected: number, key: string, ctx: Context): Promise<Alert | Denied> {
      const row = await writable(session, identity, id, ctx);
      if (row instanceof Denied) return row;
      const operation = `alerts.${state}.${row.workspace_id}`;
      const sum = digest({ id, state, expected });
      const receipt = await beginIdempotent<Alert>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) return receipt.replay;
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      row.state = state;
      row.revision++;
      if (state === 'enabled') row.next_at = nextDue(row.spec.schedule, now());
      await session.query('UPDATE acoes.automations SET state=$4, revision=$5, next_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, id, state, row.revision, row.next_at]);
      await index(session, row, now());
      const result = await withSql(session, row);
      await audit(session, row, identity.principal, state, ctx);
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    /**
     * * Alert Editing (PATCH): Only fields sent change. New SQL goes for a new internal alert query (the previous one gets the old version,
     * for Version history); legacy alerts saved query exchange. Run as, destinations and compute are checked as in creation.
     */
    async update(session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: Context): Promise<Alert | Denied> {
      if (!isValid('AlertUpdate', body)) throw new Refusal(400, 'invalid_schema');
      const request = body as AlertUpdate;
      const row = await writable(session, identity, id, ctx);
      if (row instanceof Denied) return row;
      const operation = `alerts.update.${row.workspace_id}`;
      const sum = digest({ id, expected, request });
      const receipt = await beginIdempotent<Alert>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) return receipt.replay;
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const legacy = isLegacy(row.spec);
      if (legacy ? request.sql !== undefined || request.context !== undefined || request.parameterSchema !== undefined : request.query !== undefined) throw new Refusal(400, 'invalid_schema', [{ field: legacy ? 'sql' : 'query', reason: 'invalid' }]);
      const { sql, context: sqlContext, parameterSchema, runAs, warehouseId, query: savedQuery, ...fields } = request;
      const spec: Spec = { ...row.spec, ...fields };
      if (warehouseId === null) delete spec.warehouseId; else if (warehouseId !== undefined) spec.warehouseId = warehouseId;
      if (savedQuery) {
        if (savedQuery.id.startsWith(alertQueryPrefix) || savedQuery.tenantId !== session.tenantId || savedQuery.workspaceId !== row.workspace_id) return hidden();
        spec.query = savedQuery;
      }
      let queryDraft: { sql: string; schema: InputContract | null } | undefined;
      if (!legacy && (sql !== undefined || sqlContext !== undefined || parameterSchema !== undefined)) {
        const current = await loadQuery(session, row.workspace_id, row.spec.query.id, Number(row.spec.query.version));
        const nextSql = sql ?? current?.sql_text ?? '', nextSchema = parameterSchema === undefined ? schemaOf(current?.parameters) : parameterSchema;
        if (nextSql !== current?.sql_text || digest(nextSchema) !== digest(schemaOf(current?.parameters)) || sqlContext !== undefined) {
          queryDraft = { sql: nextSql, schema: nextSchema };
        }
      }
      const currentRunAs = row.run_as_subject_id ?? row.owner_subject_id;
      let next: RunAs = { id: row.run_as_subject_id, kind: row.run_as_kind, author: row.run_as_author };
      const needsRunAsConfirmation = row.run_as_subject_id !== null && !row.run_as_author;
      if (runAs !== undefined || queryDraft || execution(spec) !== execution(row.spec)) {
        const authorized = await authorizeRunAs(session, identity, row, runAs ?? currentRunAs, ctx);
        if (authorized instanceof Denied) return authorized;
        if (needsRunAsConfirmation && runAs === undefined) {
          throw new Refusal(409, 'invalid_transition', [{ field: 'runAs', reason: 'required' }], { message: 'Confirm Run as before changing the alert definition.' });
        }
        next = authorized;
      }
      if (!queryDraft && await readableOrTrash(session, identity, spec, ctx) !== true) return hidden();
      await checkSpec(session, identity, spec, ctx);
      if (queryDraft) {
        const n = Number((await session.query<{ n: string }>('SELECT count(*) AS n FROM acoes.alert_versions WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, id])).rows[0]!.n) + 1;
        const query = await internalQuery(session, identity, `${alertQueryPrefix}${id}.${n}`, queryDraft.sql, sqlContext, queryDraft.schema, spec.parameters, ctx);
        if (query instanceof Denied) return query;
        spec.query = query;
        // After the recording, a refusal must undo the transaction along with the internal consultation.
        if (await readableOrTrash(session, identity, spec, ctx) !== true) throw hidden().refusal;
      }
      const result = await replace(session, identity, row, spec, next, ctx, 'updated');
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    /** Version history: the saved versions, from the youngest to the oldest, with SQL of each query. */
    async versions(session: TenantSession, identity: ResolvedIdentity, id: string, query: { limit?: number; cursor?: string }, ctx: Context): Promise<AlertVersionPage | Denied> {
      const row = await load(session, identity.principal.workspaceId, id);
      if (!row || !await permitted(session,identity,row,'read',ctx) || !await readable(session, identity, row.spec, ctx)) return hidden();
      const limit = query.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      const before = query.cursor === undefined ? null : /^[1-9][0-9]{0,8}$/.test(query.cursor) ? Number(query.cursor) : (() => { throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]); })();
      const rows = (await session.query<VersionRow>(`SELECT version_no, spec, run_as_subject_id, saved_by, saved_at FROM acoes.alert_versions WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3
        AND ($4::integer IS NULL OR version_no<$4) ORDER BY version_no DESC LIMIT $5`, [session.tenantId, row.workspace_id, id, before, limit + 1])).rows;
      const items: AlertVersion[] = [];
      for (const v of rows.slice(0, limit)) {
        const { parentId: _parent, budget: _budget, ...spec } = v.spec, q = await queryInfo(session, row.workspace_id, v.spec);
        items.push(assertValid<AlertVersion>('AlertVersion', { version: v.version_no, alertId: id, ...spec, sql: q.sql, parameterSchema: q.parameterSchema, runAs: v.run_as_subject_id ?? row.owner_subject_id, savedBy: v.saved_by, savedAt: v.saved_at.toISOString() }));
      }
      return assertValid('AlertVersionPage', { items, nextCursor: rows.length > limit ? String(rows[limit - 1]!.version_no) : null });
    },
    /** Restore: The definition of the specified version becomes a new version (nothing is rewritten); Run as of the version is rechecked. */
    async restore(session: TenantSession, identity: ResolvedIdentity, id: string, version: number, expected: number, key: string, ctx: Context): Promise<Alert | Denied> {
      const row = await writable(session, identity, id, ctx);
      if (row instanceof Denied) return row;
      const operation = `alerts.restore.${row.workspace_id}`;
      const sum = digest({ id, version, expected });
      const receipt = await beginIdempotent<Alert>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) return receipt.replay;
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const found = (await session.query<VersionRow>('SELECT version_no, spec, run_as_subject_id, saved_by, saved_at FROM acoes.alert_versions WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND version_no=$4', [session.tenantId, row.workspace_id, id, version])).rows[0];
      if (!found) return hidden();
      const spec: Spec = { ...found.spec, name: row.spec.name, ...(row.spec.parentId ? { parentId: row.spec.parentId } : {}) };
      if (await readableOrTrash(session, identity, spec, ctx) !== true) return hidden();
      await checkSpec(session, identity, spec, ctx);
      const next = await authorizeRunAs(session, identity, row, found.run_as_subject_id ?? row.owner_subject_id, ctx);
      if (next instanceof Denied) return next;
      const result = await replace(session, identity, row, spec, next, ctx, 'restored');
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    /** Run all of the editor before the alert exists: SQL goes to an internal query of the person (id by content) and runs as POST /v1/queries. */
    async preview(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<Outcome<SubmitResult>> {
      if (!isValid('AlertPreviewRequest', body)) throw new Refusal(400, 'invalid_schema');
      const request = body as AlertPreviewRequest;
      const parameters = request.parameterSchema ?? null;
      const queryId = `${alertQueryPrefix}preview-${digest({ subject: identity.principal.subjectId, sql: request.sql, context: request.context ?? null, ...(parameters ? { parameters } : {}) }).slice(7, 55)}`;
      const query = await internalQuery(session, identity, queryId, request.sql, request.context, parameters, {}, ctx);
      if (query instanceof Denied) return { ok: false, refusal: query.refusal };
      if (request.warehouseId) await checkWarehouse(session, identity, request.warehouseId, ctx);
      return options.queries.run(session, identity, { query, parameters: request.parameters ?? {}, budget: previewBudget }, assertIdempotencyKey(key), { ...ctx, ...(request.warehouseId ? { computePoolId: request.warehouseId } : {}) });
    },
    /** Test condition: evaluates the condition about the result of a run that the person reads (the Run all), by the same evaluator of the schedule; nothing is recorded. */
    async testCondition(session: TenantSession, identity: ResolvedIdentity, body: unknown, ctx: Context): Promise<AlertConditionResult | Denied> {
      if (!isValid('AlertConditionTest', body)) throw new Refusal(400, 'invalid_schema');
      const request = body as AlertConditionTest;
      validateCondition(request.condition);
      const run = await options.runs.getRun(session, identity, request.run, ctx);
      if (!run.ok) return hidden();
      if (run.value.state !== 'succeeded') throw new Refusal(409, 'invalid_transition', [{ field: 'run', reason: 'conflict' }]);
      let rows: ResultRows | Denied;
      try { rows = await resultRows(session, identity, request.run, request.condition, ctx); }
      catch (error) { if (error instanceof Refusal && error.status === 422) return assertValid('AlertConditionResult', { status: 'error', value: null, threshold: null, rows: 0, errorCode: 'invalid_result' }); throw error; }
      if (rows instanceof Denied) return hidden();
      try {
        const result = evaluate(request.condition, rows, null, request.emptyResultState ?? 'error');
        return assertValid('AlertConditionResult', { status: result.status, value: result.value, threshold: result.threshold, rows: rows.rows.length, errorCode: null });
      } catch (error) {
        if (!(error instanceof Refusal) || error.status !== 422) throw error;
        return assertValid('AlertConditionResult', { status: 'error', value: null, threshold: null, rows: rows.rows.length, errorCode: 'invalid_result' });
      }
    },
    /**
     * * Message of an alert notification (notice owner port, R2A ALR-14): the evaluation event and, with Customize template, the completed model. The
     * QUERY_RESULT_* variables come from the result of the evaluation run, read as who asks (who has queued the sending): the value evaluated with the
     * aggregation of the condition, columns and the first hundred lines. Result that is no longer read (lost or revoked access) leaves these variables empty.
     */
    async notificationEvent(session: TenantSession, identity: ResolvedIdentity, id: string, evaluationId: string, event: 'triggered' | 'ok', link: string, ctx: Context): Promise<ReturnType<typeof alertNotificationEvent> | null> {
      const alert = await this.get(session, identity, id, ctx);
      if (alert instanceof Denied) return null;
      const h = (await session.query<HistoryRow>('SELECT * FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND evaluation_id=$4', [session.tenantId, identity.principal.workspaceId, id, evaluationId])).rows[0];
      if (!h || h.status !== 'pending' && h.status !== event) return null;
      let result: ResultValues | null = null;
      if (h.run_id && usesResult(alert.notification?.template)) {
        try {
          const rows = await resultRows(session, identity, h.run_id, alert.condition, ctx, RESULT_ROWS_LIMIT);
          if (!(rows instanceof Denied)) result = { value: rows.rows.length ? aggregate(rows, alert.condition.column, alert.condition.aggregation ?? 'first') : null, columns: rows.schema.columns.map(c => c.name), rows: rows.rows.slice(0, RESULT_ROWS_LIMIT) };
        } catch (error) { if (!(error instanceof Refusal)) throw error; }
      }
      return alertNotificationEvent(alert, link, { event, result });
    },
    /** Run now: evaluates already, how Run as, along the same path as the agenda; the schedule does not change. With evaluation in progress returns the same. */
    async evaluateNow(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, ctx: Context): Promise<AlertHistory | Denied> {
      const row = await writable(session, identity, id, ctx);
      if (row instanceof Denied) return row;
      const operation = `alerts.evaluate.${row.workspace_id}`;
      const sum = digest({ id, expected });
      const receipt = await beginIdempotent<AlertHistory>(session, identity.principal.subjectId, operation, assertIdempotencyKey(key), sum);
      if (receipt.replay) return receipt.replay;
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const pending = (await session.query<HistoryRow>("SELECT * FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND status='pending'", [session.tenantId, row.workspace_id, id])).rows[0];
      let evaluation = pending;
      if (!evaluation) {
        const at = now();
        const { identity: runner, owner } = await executor(session, row, at);
        const access = await canEvaluate(session, runner, owner, row, ctx);
        evaluation = await admit(session, row, runner, access, at, at, ctx);
        await audit(session, row, identity.principal, evaluation.run_id ? 'submitted' : 'evaluated', ctx);
      }
      const result = historyDto(row, evaluation);
      await finishIdempotent(session, identity.principal.subjectId, operation, key, sum, result);
      return result;
    },
    /** Recycle Bin alert is not evaluated or record historical; restored, returns in the next step. A serial and limited step. The lock of the definition covers admission, collection and pause; two instances do not duplicate the evaluation. */
    async tick(session: TenantSession, ctx: Context): Promise<number> {
      const at = now();
      const { rows } = await session.query<Row>(`SELECT a.* FROM acoes.automations a WHERE a.tenant_id=$1 AND
        ((a.state='enabled' AND a.next_at<=$2 AND NOT EXISTS (SELECT 1 FROM fundacao.assets f WHERE f.tenant_id=a.tenant_id AND f.workspace_id=a.workspace_id AND f.asset_id=a.automation_id AND f.deleted_at IS NOT NULL)) OR EXISTS (SELECT 1 FROM acoes.alert_history h WHERE h.tenant_id=a.tenant_id AND h.workspace_id=a.workspace_id AND h.automation_id=a.automation_id AND h.status='pending'))
        ORDER BY a.next_at,a.automation_id LIMIT 10 FOR UPDATE OF a SKIP LOCKED`, [session.tenantId, at]);
      for (const row of rows) {
        const { principal, identity, owner } = await executor(session, row, at);
        const pending = (await session.query<HistoryRow>("SELECT * FROM acoes.alert_history WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND status='pending'", [session.tenantId, row.workspace_id, row.automation_id])).rows[0];
        const access = await canEvaluate(session, identity, owner, row, ctx);
        if (pending) {
          if (!identity || !access) { await finish(session, row, pending, 'error', 'access_denied', identity?.principal ?? principal, ctx); continue; }
          try {
            const outcome = await options.runs.getRun(session, identity, pending.run_id!, ctx);
            if (!outcome.ok) { await finish(session, row, pending, 'error', 'access_denied', identity.principal, ctx); continue; }
            const run = outcome.value;
            if (run.state === 'succeeded') {
              const result = await resultRows(session, identity, pending.run_id!, row.spec.condition, ctx);
              if (result instanceof Denied && result.refusal.code === 'policy_revoked') { await resubmit(session, row, pending, identity, at, ctx); continue; }
              if (result instanceof Denied) { await finish(session, row, pending, 'error', 'access_denied', identity.principal, ctx); continue; }
              const condition = evaluate(row.spec.condition, result, row.previous_digest, row.spec.emptyResultState ?? 'error');
              await finish(session, row, pending, condition.status, null, identity.principal, ctx, condition.valueDigest);
            } else if (run.state === 'failed' && run.failure?.code === 'policy_revoked') {
              await resubmit(session, row, pending, identity, at, ctx);
            } else if (['failed', 'canceled', 'expired'].includes(run.state)) {
              await finish(session, row, pending, 'error', 'query_failed', identity.principal, ctx);
            } else if (run.state !== 'cancel_requested' && expired(row, pending, at)) {
              // Continue to follow the run to terminal: does not open an overlap execution after queue timeout.
              await options.runs.cancel(session, identity, pending.run_id!, { reason: 'timeout', expectedRevision: run.revision }, { ...ctx, key: `alert-cancel-${pending.evaluation_id}`, ifMatch: run.revision });
            }
          } catch (error) {
            if (!(error instanceof Refusal)) throw error;
            await finish(session, row, pending, 'error', error.status === 422 ? 'invalid_result' : 'dependency_unavailable', identity.principal, ctx);
          }
          continue;
        }
        if (row.state !== 'enabled' || row.next_at > at) continue;
        const evaluation = await admit(session, row, identity, access, row.next_at, at, ctx);
        await session.query('UPDATE acoes.automations SET next_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3', [session.tenantId, row.workspace_id, row.automation_id, nextDue(row.spec.schedule, at)]);
        await audit(session, row, identity?.principal ?? principal, evaluation.run_id ? 'submitted' : 'evaluated', ctx);
      }
      return rows.length;
    },
  };
}
export type AlertsService = ReturnType<typeof createAlertsService>;

/** Synchronization of the name after the authorized mutation of the tree in the same transaction. */
export async function syncWorkspaceAlertName(s:TenantSession,ws:string,id:string,name:string) {
 await s.query("UPDATE acoes.automations SET spec=jsonb_set(spec,'{name}',to_jsonb($4::text)),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3",[s.tenantId,ws,id,name]);
}
