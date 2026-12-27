// Temporary query results (ResultPage, dados.results) with pagination and SQL authorization.
//
// The policy (PolicyDecision of the snapshot dataset) is applied in the query itself, as in the search:
//  - COLUNAS: only allowed ones are designed; filter and order only accept visible column (no column and column
//    nonexistent responds equal, 400) and no forbidden column appears in schema, lines or filters.
//  - LINHAS: the policy line filter (registered RowFilter) is applied before the filter and order of the order, in the
//    same instruction; prohibited line does not enter into filter, sorting, pagination or the decision of "there are more pages".
//  - CONTAGEM: there is no total. `nextCursor` only appears if there are more AUTORIZADAS lines.
// The cursor is the search (single signature, search/cursor.ts), stuck to tenant, workspace, subject (and delegate), policy
// version, filter, order, snapshot, result and validity. Changed the policy, the cursor issued before ceases to hold.
// Known limit (F1): the lines are in jsonb and each page runs through the result; in production, large lines go
// to the storage of objects by reference (semantics.md) and this reading becomes over the object.
import { randomUUID } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, PolicyDecision, ResourceRef, ResultPage, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import { invalidCursor, signCursor, verifyCursor } from '@datacube/search';
import type { CursorBinding } from '@datacube/search';
import type { ResolvedIdentity } from '@datacube/identity';
import { catalogExecutionPolicyVersion } from '@datacube/policy';
import { loadAsset } from './assets.ts';
import { Denied, hidden } from './outcome.ts';
import { resultAccess } from './protocols.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { isFilterable, loadRowFilter } from './rowfilter.ts';
import type { FilterableType } from './rowfilter.ts';
import { assertLogicalSchema } from './schema.ts';
import { invalid, isCivilDate, isUtcTimestamp, validated } from './util.ts';
import { datasetAccess } from './access.ts';
import { datasetHeadDetail } from './datasets.ts';
import { dataPolicyGuard,emptyDataPolicyDigest } from './data-policy-guard.ts';
import type { DataPolicyGuard } from './data-policy-guard.ts';
import { isMetricDependency, validateMetricDependencies } from '@datacube/queries/metric-guard';
import type { MetricDependency } from '@datacube/queries/metric-guard';

export { isCivilDate, isUtcTimestamp } from './util.ts';

export const defaultResultLimit = 100;
export const maxResultLimit = 1000;
export const maxResultRows = 100_000;
export const maxFilters = 4;
export const naturalOrder = '$natural:asc';
const defaultByteLimit = 10 * 1024 * 1024;
const maxByteLimit = 104_857_600;
const defaultTtlSeconds = 900;

// ---recording--

export interface StoreResultInput {
  /** The run that produced the result (ResourceRef of the session scope). */
  run: unknown;
  /** The snapshot (known from the catalog) from which the result derives; the policy read is that of his dataset. */
  snapshot: unknown;
  schema: unknown;
  /** Typed lines, in the natural order; width, types and nullibility need to marry schema. */
  rows: unknown;
  byteLimit?: number;
  ttlSeconds?: number;
}

function assertRows(rows: unknown, schema: LogicalSchema): TypedValue[][] {
  if (!Array.isArray(rows) || rows.length > maxResultRows) throw invalid('rows');
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== schema.columns.length) throw invalid('rows');
    row.forEach((cell: unknown, index) => {
      const column = schema.columns[index]!;
      if (!isValid('TypedValue', cell)) throw invalid('rows');
      const type = (cell as TypedValue).type;
      // `null` only in an annulable column; the rest need to have the type of column.
      if (type === 'null' ? !column.nullable : type !== column.type) throw invalid('rows');
      // Value that PostgreSQL does not convert would break filter and order of all readers of this result: refuse to write.
      const value = (cell as { value: unknown }).value;
      if (type === 'date' && !isCivilDate(value as string)) throw invalid('rows');
      if (type === 'timestamp' && !isUtcTimestamp(value as string)) throw invalid('rows');
      if (type === 'integer' && (value as string).length > 40) throw invalid('rows');
      // NUL does not fit in the jsonb of PostgreSQL (22P05, which would rise as raw database error): clean refusal in recording.
      if ((type === 'string' || type === 'geometry') && (value as string).includes('\u0000')) throw invalid('rows');
    });
  }
  return rows as TypedValue[][];
}

/** Saves a temporary result. Recorders need to be able to read the snapshot dataset. */
export async function storeResult(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: StoreResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const run = validated<ResourceRef>('ResourceRef', input.run, 'run');
  const snapshot = validated<SnapshotRef>('SnapshotRef', input.snapshot, 'snapshot');
  for (const ref of [run, snapshot.resource]) if (ref.tenantId !== session.tenantId || ref.workspaceId !== workspaceId) throw invalid('run');
  const schema = assertLogicalSchema(input.schema);
  const rows = assertRows(input.rows, schema);
  const byteLimit = input.byteLimit ?? defaultByteLimit;
  const ttl = input.ttlSeconds ?? defaultTtlSeconds;
  if (!Number.isInteger(byteLimit) || byteLimit < 1 || byteLimit > maxByteLimit) throw invalid('byteLimit');
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 86_400) throw invalid('ttlSeconds');
  const serialized = JSON.stringify(rows);
  if (Buffer.byteLength(serialized) > byteLimit) throw invalid('rows');
  // Deleted asset (tombstone or ledger) does not receive new result: it responds as nonexistent before politics.
  const asset = await loadAsset(session, workspaceId, snapshot.resource.id);
  if (!asset || asset.kind !== 'dataset') return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', snapshot.resource.id), 'read', context);
  if (decision instanceof Denied) return decision;
  const known = await session.query('SELECT 1 FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND snapshot_id = $4 AND snapshot_digest = $5', [session.tenantId, workspaceId, snapshot.resource.id, snapshot.snapshotId, snapshot.digest]);
  if (known.rowCount === 0) return hidden();
  const resultId = randomUUID();
  const now = rt.now();
  const expiresAt = new Date(now.getTime() + ttl * 1000);
  await session.query(
    `INSERT INTO dados.results (tenant_id, workspace_id, result_id, run, dataset_id, snapshot, snapshot_id, schema_def, row_data, row_count, policy_version, byte_limit, created_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [session.tenantId, workspaceId, resultId, JSON.stringify(run), snapshot.resource.id, JSON.stringify(snapshot), snapshot.snapshotId, JSON.stringify(schema), serialized, rows.length, decision.policyVersion, byteLimit, principal.subjectId, now, expiresAt],
  );
  await record(session, { principal, operation: 'catalog.result.store', resource: { kind: 'result', id: resultId }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { dataset: snapshot.resource.id, snapshotId: snapshot.snapshotId, rows: rows.length, columns: schema.columns.length } });
  return { resultId, expiresAt: expiresAt.toISOString() };
}

/** Access that was worth at an input of a derivative result at the time of the commit; reading requires at least the same. */
export interface DerivedSourceAccess {
  governanceDigest?:string;
  dataset: string;
  resource?:ResourceRef;
  snapshotId: string;
  digest: string;
  allowedColumns: string[];
  rowFilterDigest: string | null;
}

export interface StoreDerivedResultInput {
  /** Result id: Run that produced it (the client reads `GET /v1/results/{id do run}`). */
  resultId: string;
  /** The run (ResourceRef of the session scope). */
  run: unknown;
  /** Run input snapshots (known catalog datesets). The main session needs to be able to read each one. */
  sources: unknown;
  schema: unknown;
  rows: unknown;
  /** Version of ExecutionSpec policy. If policy has changed since admission, the result is NOT saved (403 policy_revoked). */
  policyVersion: string;
  byteLimit?: number;
  ttlSeconds?: number;
}

export interface CloneDerivedResultInput {
  sourceResultId: string;
  newRun: ResourceRef;
  sources: SnapshotRef[];
  policyVersion: string;
  maxBytes: number;
}

/**
 * * Internal copy of a derivative result. Queries only provides references already admitted;
 * this port rereads the origin and policies in place before copying `row_data` in the database
 * itself. The copy is private to the same subject, with original validity (no renewal).
 */
export async function cloneDerivedResult(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: CloneDerivedResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (input.newRun.tenantId !== session.tenantId || input.newRun.workspaceId !== workspaceId || input.newRun.kind !== 'run' || !Number.isInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > maxByteLimit) throw invalid('cache');
  const now = rt.now();
  // Same lock on sample reading: a policy/binding change cannot be intermediated
  // between the revalidation of sources and the private copy.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${session.tenantId}\nmetastore`]);
  for (const sourceWorkspace of new Set(input.sources.map(source => source.resource.workspaceId))) {
    await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`policies\n${session.tenantId}\n${sourceWorkspace}`]);
  }
  const row = (await session.query<ResultRow & { row_data: unknown; row_count: number; dataset_id: string; bytes: number }>(
    `SELECT run,snapshot,dataset_id,schema_def,row_data,row_count,policy_version,byte_limit,expires_at,source_access,created_by,from_result_cache,cache_origin_statement_id,
            octet_length(row_data::text) AS bytes
       FROM dados.results WHERE tenant_id=$1 AND workspace_id=$2 AND result_id=$3`,
    [session.tenantId, workspaceId, input.sourceResultId],
  )).rows[0];
  if (!row || row.created_by !== principal.subjectId || row.expires_at.getTime() - now.getTime() < 30_000 || !row.source_access || row.run.id !== input.sourceResultId || row.from_result_cache || row.cache_origin_statement_id !== null) return hidden();
  // The public reading of origin is the final authority for owner, sources and politics.
  // We don't re-use your lines, we only use the same authorization before the SQL copy.
  const readable = await readResult(rt, session, identity, input.sourceResultId, { limit: 1 }, context);
  if (readable instanceof Denied) return readable;
  if (row.bytes > input.maxBytes) return new Denied(403, 'forbidden');
  if (row.source_access.length !== input.sources.length) return hidden();
  const expected = new Map(input.sources.map(source => [`${source.resource.workspaceId}\n${source.resource.id}`, source]));
  if (expected.size !== input.sources.length) return hidden();
  for (const source of row.source_access) {
    const resource = source.resource;
    if (!resource) return hidden();
    const requested = expected.get(`${resource.workspaceId}\n${resource.id}`);
    if (!requested || requested.snapshotId !== source.snapshotId || requested.digest !== source.digest) return hidden();
    const sourceContext = { ...context, datasetWorkspaceId: resource.workspaceId };
    const access = await datasetAccess(rt, session, identity, resource.id, sourceContext);
    if (access instanceof Denied || access.snapshot.snapshotId !== source.snapshotId || access.snapshot.digest !== source.digest) return hidden();
    if (digest([...access.decision.allowedColumns].sort()) !== digest([...source.allowedColumns].sort())
      || access.decision.rowFilterDigest !== source.rowFilterDigest
      || (access.governance?.digest ?? emptyDataPolicyDigest) !== (source.governanceDigest ?? emptyDataPolicyDigest)) return new Denied(403, 'policy_revoked');
  }
  const current = await catalogExecutionPolicyVersion(session, identity, input.sources.map(source => source.resource), rt.policy.versionKey);
  if (current !== input.policyVersion || row.policy_version !== input.policyVersion) return new Denied(403, 'policy_revoked');
  await session.query(
    `INSERT INTO dados.results (tenant_id,workspace_id,result_id,run,dataset_id,snapshot,snapshot_id,schema_def,row_data,row_count,policy_version,byte_limit,created_by,created_at,expires_at,source_access,from_result_cache,cache_origin_statement_id)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15,$16::jsonb,true,$17)`,
    [session.tenantId, workspaceId, input.newRun.id, JSON.stringify(input.newRun), row.dataset_id, JSON.stringify(row.snapshot), row.snapshot.snapshotId, JSON.stringify(row.schema_def), JSON.stringify(row.row_data), row.row_count, row.policy_version, Math.min(row.byte_limit, input.maxBytes), principal.subjectId, now, row.expires_at, JSON.stringify(row.source_access), input.sourceResultId],
  );
  await record(session, { principal, operation: 'catalog.result.clone_cache', resource: { kind: 'result', id: input.newRun.id }, decision: 'allowed', policyVersion: current, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { originResultId: input.sourceResultId, bytes: row.bytes, sources: row.source_access.length } });
  return { resultId: input.newRun.id, expiresAt: row.expires_at.toISOString() };
}

/**
 * * Saves the result of a query that read one or more snapshots (DAT-39). The one recording is the run commit, with the ExecutionSpec Main: each entry goes through
 * the `read` ATUAL policy (audited decision), and the version of the policy needs to be that of the spec (the rule count only grows, then "equal" proves that nothing has
 * changed since admission, including during reading the entries). What each entry allowed (columns and line filter) is recorded in `source_access`: reading only serves
 * the result to whom it was requested and until each entry is accessed less.
 */
export async function storeDerivedResult(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, input: StoreDerivedResultInput, context: CatalogContext): Promise<{ resultId: string; expiresAt: string } | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const run = validated<ResourceRef>('ResourceRef', input.run, 'run');
  if (run.tenantId !== session.tenantId || run.workspaceId !== workspaceId) throw invalid('run');
  if (!Array.isArray(input.sources) || input.sources.length > 1000) throw invalid('sources');
  const sources = input.sources.map(source => validated<SnapshotRef>('SnapshotRef', source, 'sources'));
  for (const source of sources) if (source.resource.tenantId !== session.tenantId||source.resource.kind!=='dataset') throw invalid('sources');
  if(new Set(sources.map(s=>s.resource.id)).size!==sources.length)throw invalid('sources');
  const policyVersion=await catalogExecutionPolicyVersion(session,identity,sources.map(s=>s.resource),rt.policy.versionKey);
  if(policyVersion!==input.policyVersion)return new Denied(403,'policy_revoked');
  const schema = assertLogicalSchema(input.schema);
  const rows = assertRows(input.rows, schema);
  const byteLimit = input.byteLimit ?? defaultByteLimit;
  const ttl = input.ttlSeconds ?? defaultTtlSeconds;
  if (!Number.isInteger(byteLimit) || byteLimit < 1 || byteLimit > maxByteLimit) throw invalid('byteLimit');
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 86_400) throw invalid('ttlSeconds');
  const serialized = JSON.stringify(rows);
  if (Buffer.byteLength(serialized) > byteLimit) throw invalid('rows');
  const access: DerivedSourceAccess[] = [];
  for (const source of sources) {
    const datasetId = source.resource.id;
    const sourceWorkspace=source.resource.workspaceId;
    const sourceContext={...context,datasetWorkspaceId:sourceWorkspace};
    const asset = await loadAsset(session, sourceWorkspace, datasetId);
    if (!asset || asset.kind !== 'dataset') return hidden();
    const decision = await authorize(rt, session, identity, resourceRef(session, sourceWorkspace, 'dataset', datasetId), 'read', sourceContext);
    if (decision instanceof Denied) return decision;
    const known = await session.query('SELECT 1 FROM dados.datasets WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3 AND snapshot_id = $4 AND snapshot_digest = $5', [session.tenantId, sourceWorkspace, datasetId, source.snapshotId, source.digest]);
    if (known.rowCount === 0) return hidden();
    const authorized=await datasetAccess(rt,session,identity,datasetId,sourceContext);if(authorized instanceof Denied)return authorized;
    access.push({ dataset: datasetId,resource:source.resource, snapshotId: source.snapshotId, digest: source.digest, allowedColumns: [...decision.allowedColumns].sort(), rowFilterDigest: decision.rowFilterDigest,governanceDigest:authorized.governance?.digest??emptyDataPolicyDigest });
  }
  if(await catalogExecutionPolicyVersion(session,identity,sources.map(s=>s.resource),rt.policy.versionKey)!==policyVersion)return new Denied(403,'policy_revoked');
  const now = rt.now();
  const expiresAt = new Date(now.getTime() + ttl * 1000);
  // Query without table (SELECT 1): without input, the snapshot is synthetic (the result itself) and there is no input policy to revalidate.
  const anchor: SnapshotRef | undefined = sources[0] ?? { resource: run, snapshotId: input.resultId, digest: digest(rows) } as SnapshotRef;
  await session.query(
    `INSERT INTO dados.results (tenant_id, workspace_id, result_id, run, dataset_id, snapshot, snapshot_id, schema_def, row_data, row_count, policy_version, byte_limit, created_by, created_at, expires_at, source_access)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [session.tenantId, workspaceId, input.resultId, JSON.stringify(run), sources[0]?.resource.id ?? input.resultId, JSON.stringify(anchor), anchor.snapshotId, JSON.stringify(schema), serialized, rows.length, input.policyVersion, byteLimit, principal.subjectId, now, expiresAt, JSON.stringify(access)],
  );
  await record(session, { principal, operation: 'catalog.result.store', resource: { kind: 'result', id: input.resultId }, decision: 'allowed', policyVersion: input.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { datasets: access.length, rows: rows.length, columns: schema.columns.length } });
  return { resultId: input.resultId, expiresAt: expiresAt.toISOString() };
}

/**
 * Read the committed row counts for query runs from dados.results.row_count in one query.
 * Include only derived results whose ID matches the run ID and whose created_by matches the caller.
 * Omit other users' runs, failed or canceled runs without results and deleted results. The caller shows no measurement.
 */
export async function ownQueryRowCounts(session: TenantSession, workspaceId: string, subjectId: string, runIds: readonly string[]): Promise<Map<string, number>> {
  if (runIds.length === 0) return new Map();
  const { rows } = await session.query<{ result_id: string; row_count: number }>(
    `SELECT result_id, row_count FROM dados.results
      WHERE tenant_id=$1 AND workspace_id=$2 AND result_id=ANY($3::text[]) AND created_by=$4
        AND source_access IS NOT NULL AND run->>'kind'='run' AND run->>'id'=result_id`,
    [session.tenantId, workspaceId, [...new Set(runIds)], subjectId]);
  return new Map(rows.map(row => [row.result_id, row.row_count]));
}

/** Deletes the lost results from the session tenant (maintenance; reading already ignores the expired). */
export async function purgeExpiredResults(rt: Runtime, session: TenantSession): Promise<number> {
  const result = await session.query('DELETE FROM dados.results WHERE tenant_id = $1 AND expires_at <= $2', [session.tenantId, rt.now()]);
  return result.rowCount ?? 0;
}

// --- reading: filter and order of request ---

const operators = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
type Operator = keyof typeof operators;

const postgresType: Record<FilterableType, string> = { string: 'text', integer: 'numeric', decimal: 'numeric', boolean: 'boolean', date: 'date', timestamp: 'timestamptz' };

/** SQL expression of the typed value of a cell. The index is an integer of ours (never user text). */
const valueSql = (index: number, type: FilterableType): string => (type === 'string' ? `((cells -> ${index} ->> 'value') COLLATE "C")` : `((cells -> ${index} ->> 'value')::${postgresType[type]})`);

/** Application text -> parameter comparable to column type; null if not a valid value of that type. */
function parameterOf(type: FilterableType, text: string): string | null {
  switch (type) {
    case 'string': return text.includes('\u0000') ? null : text;
    case 'integer': return /^-?(0|[1-9][0-9]*)$/.test(text) && text.length <= 40 ? text : null;
    case 'decimal': return /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text) && text.length <= 128 ? text : null;
    case 'boolean': return text === 'true' || text === 'false' ? text : null;
    case 'date': return isCivilDate(text) ? text : null;
    case 'timestamp': return isUtcTimestamp(text) ? text : null;
  }
}

interface Predicate {
  column: string;
  operator: Operator;
  value: string;
}

interface OrderBy {
  column: string;
  direction: 'asc' | 'desc';
}

/** Parse `column~operator~value`. The first tilde ends the column identifier. Everything after the second belongs to the value. */
function parsePredicate(text: string): Predicate {
  const first = text.indexOf('~');
  const second = first < 0 ? -1 : text.indexOf('~', first + 1);
  if (first < 1 || second < 0) throw invalid('filter');
  const operator = text.slice(first + 1, second);
  if (!Object.hasOwn(operators, operator)) throw invalid('filter');
  return { column: text.slice(0, first), operator: operator as Operator, value: text.slice(second + 1) };
}

/** `coluna:asc` or `coluna:desc`, divided into the LAST `:` (the identifier may contain `:`). */
function parseOrder(text: string): OrderBy {
  const cut = text.lastIndexOf(':');
  const direction = text.slice(cut + 1);
  if (cut < 1 || (direction !== 'asc' && direction !== 'desc')) throw invalid('order');
  return { column: text.slice(0, cut), direction };
}

export interface ReadResultQuery {
  cursor?: string;
  limit?: number;
  order?: string;
  filter?: string[];
}

interface ResultRow {
  run: ResourceRef;
  snapshot: SnapshotRef;
  schema_def: LogicalSchema;
  policy_version: string;
  byte_limit: number;
  expires_at: Date;
  /** Only in the result derived from a query: access of each entry in commit. null in the result of a dataset only. */
  source_access: DerivedSourceAccess[] | null;
  created_by: string;
  from_result_cache: boolean;
  cache_origin_statement_id: string | null;
}

/** The immutable definition of the consultation is in the artifact pointed out by run. */
async function metricDependenciesOfRun(session: TenantSession, workspaceId: string, run: ResourceRef): Promise<MetricDependency[] | null> {
  if (run.kind !== 'run' || run.workspaceId !== workspaceId || run.tenantId !== session.tenantId) return null;
  const row = (await session.query<{ kind: string | null; content: string | null }>(
    `SELECT artifact.kind,artifact.content
       FROM fundacao.runs current_run
       LEFT JOIN fundacao.artifacts artifact
         ON artifact.tenant_id=current_run.tenant_id
        AND artifact.workspace_id=current_run.workspace_id
        AND artifact.manifest->>'digest'=current_run.spec->>'definitionDigest'
      WHERE current_run.tenant_id=$1 AND current_run.workspace_id=$2 AND current_run.run_id=$3`,
    [session.tenantId, workspaceId, run.id],
  )).rows[0];
  // Artifacts prior to DAT-91 do not have the key and follow the existing
  // policy. A present but malformed key is refused without opening data.
  if (!row || row.kind !== 'query' || row.content === null) return [];
  let value: unknown;
  try { value = JSON.parse(row.content); } catch { return null; }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const dependencies = (value as { metricDependencies?: unknown }).metricDependencies;
  if (dependencies === undefined) return [];
  if (!Array.isArray(dependencies)) return null;
  const valid = dependencies.every(isMetricDependency);
  return valid ? dependencies as MetricDependency[] : null;
}

/**
 * * GET /v1/results/{id}. Denied, expired and nonexistent respond 404; result produced under another version of
 * the policy is 403 `policy_revoked` (reexecuted). No visible column is 403. Unregistered line filter is 403.
 */
export async function readResult(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, resultId: string, query: ReadResultQuery, context: CatalogContext): Promise<ResultPage | Denied> {
  return readAuthorizedResult(rt,session,identity,resultId,query,context,false);
}

/** DAT-74: token issued only after strict reading, attached to the identity and envelope of all sources.
 * Rereading tolerates irrelevant global change, but never changing snapshot, column or filter.
 * Not exposed by HTTP; the sample is fixed (20 lines, natural order, no client cursor).
 */
export async function readAssistantSample(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,resultId:string,token:string|null,context:CatalogContext):Promise<{page:ResultPage;authorizationToken:string}|Denied>{
 const {principal}=identity;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
 await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${principal.workspaceId}`]);
 const row=(await session.query<ResultRow & {dataset_id:string}>('SELECT run,snapshot,schema_def,policy_version,byte_limit,expires_at,source_access,created_by,dataset_id FROM dados.results WHERE tenant_id=$1 AND workspace_id=$2 AND result_id=$3',[session.tenantId,principal.workspaceId,resultId])).rows[0];
 if(!row||row.expires_at.getTime()<=rt.now().getTime()||row.source_access!==null&&row.created_by!==principal.subjectId)return hidden();
 const sources=row.source_access??[{dataset:row.dataset_id,resource:row.snapshot.resource,snapshotId:row.snapshot.snapshotId,digest:row.snapshot.digest}];
 if(!sources.length)return hidden();
 const envelope=[];
 for(const source of sources){
  const access=await datasetAccess(rt,session,identity,source.dataset,{...context,datasetWorkspaceId:source.resource?.workspaceId??principal.workspaceId});if(access instanceof Denied)return hidden();
  if(access.snapshot.snapshotId!==source.snapshotId||access.snapshot.digest!==source.digest)return hidden();
  if('allowedColumns' in source&&(digest([...access.decision.allowedColumns].sort())!==digest([...source.allowedColumns].sort())||access.decision.rowFilterDigest!==source.rowFilterDigest||(source.governanceDigest??emptyDataPolicyDigest)!==(access.governance?.digest??emptyDataPolicyDigest)))return hidden();
  envelope.push({dataset:source.dataset,snapshot:access.snapshot,columns:[...access.decision.allowedColumns].sort(),filter:access.decision.rowFilterDigest,governance:access.governance?.digest??emptyDataPolicyDigest});
 }
 const binding={u:'assistant-sample',t:session.tenantId,w:principal.workspaceId,s:principal.subjectId,d:identity.delegate?.subjectId??null,r:resultId,k:digest(row.snapshot),a:digest(envelope)};
 if(token!==null){try{if(verifyCursor(rt.cursorKey,'result-cursor',token,binding,rt.now().getTime())!==0)return hidden();}catch{return hidden();}}
 const page=await readAuthorizedResult(rt,session,identity,resultId,{limit:20},context,token!==null);
 if(page instanceof Denied)return page;
 return {page,authorizationToken:token??signCursor(rt.cursorKey,'result-cursor',binding,0,row.expires_at.getTime())};
}

async function readAuthorizedResult(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,resultId:string,query:ReadResultQuery,context:CatalogContext,envelopeVerified:boolean):Promise<ResultPage|Denied>{
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const limit = query.limit ?? defaultResultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxResultLimit) throw invalid('limit');
  const filters = query.filter ?? [];
  if (filters.length > maxFilters) throw invalid('filter');
  const now = rt.now();

  const { rows } = await session.query<ResultRow & { dataset_id: string }>(
    'SELECT run, snapshot, dataset_id, schema_def, policy_version, byte_limit, expires_at, source_access, created_by, from_result_cache, cache_origin_statement_id FROM dados.results WHERE tenant_id = $1 AND workspace_id = $2 AND result_id = $3',
    [session.tenantId, workspaceId, resultId],
  );
  const row = rows[0];
  if (!row || row.expires_at.getTime() <= now.getTime()) return hidden();
  // Clean Room run result: only by the route of the room (run succeeded, executable, within validity); the generic route treats it as nonexistent.
  if ((await session.query<{ owned: boolean }>('SELECT dados.clean_room_result_owned($1) AS owned', [resultId])).rows[0]?.owned) return hidden();
  const metricDependencies = await metricDependenciesOfRun(session, workspaceId, row.run);
  if (metricDependencies === null || metricDependencies.length > 0 && !await validateMetricDependencies(session, identity, metricDependencies, rt.policy, context)) return hidden();
  const columns = row.schema_def.columns;
  let decision: PolicyDecision;
  let visible: Array<{ column: LogicalColumn; index: number }>;
  let governance:DataPolicyGuard|undefined;
  if (row.source_access !== null) {
    // Result DERIVADO (SQL query on one or more entries): only those who requested the run read it (another subject responds as nonexistent), and each
    // entry must continue allowing at least what allowed in the commit (even line filter, at least the same columns). Calculated column has no own policy:
    // what the query could see has already been filtered by the server before the engine, so all columns of the result come out.
    if (row.created_by !== principal.subjectId) return hidden();
    let first: PolicyDecision | null = null;
    for (const source of row.source_access) {
      const sourceWorkspace=source.resource?.workspaceId??workspaceId;
      const sourceContext={...context,datasetWorkspaceId:sourceWorkspace};
      const asset = await loadAsset(session, sourceWorkspace, source.dataset);
      if (!asset || asset.kind !== 'dataset') return hidden();
      const current = await authorize(rt, session, identity, resourceRef(session, sourceWorkspace, 'dataset', source.dataset), 'read', sourceContext);
      if (current instanceof Denied) return current;
      const stillAllowed = new Set(current.allowedColumns);
      if (current.rowFilterDigest !== source.rowFilterDigest || source.allowedColumns.some(name => !stillAllowed.has(name))) return new Denied(403, 'policy_revoked');
      const access=await datasetAccess(rt,session,identity,source.dataset,sourceContext);if(access instanceof Denied)return access;
      if((source.governanceDigest??emptyDataPolicyDigest)!==(access.governance?.digest??emptyDataPolicyDigest))return new Denied(403,'policy_revoked');
      first ??= current;
    }
    if (first === null && row.source_access.length > 0) return hidden();
    first ??= { allow: true, policyVersion: '', evaluatedAt: now.toISOString(), expiresAt: row.expires_at.toISOString(), rowFilterDigest: null, allowedColumns: columns.map(c => c.name), purpose: 'query', obligations: [], reason: 'allowed' };
    decision = {...first,policyVersion:await catalogExecutionPolicyVersion(session,identity,row.source_access.map(source=>source.resource??resourceRef(session,workspaceId,'dataset',source.dataset)),rt.policy.versionKey)};
    visible = columns.map((column, index) => ({ column, index }));
  } else {
    // Deleted dataset (tombstone or ledger) is no longer used for data, nor for recorded results.
    const asset = await loadAsset(session, workspaceId, row.dataset_id);
    if (!asset || asset.kind !== 'dataset') return hidden();
    const plain = await authorize(rt, session, identity, resourceRef(session, workspaceId, 'dataset', row.dataset_id), 'read', context);
    if (plain instanceof Denied) return plain;
    decision = plain;
    // Visible columns = those of the result that policy allows (preserved index). Permission without columns = nothing to show.
    const allowed = new Set(decision.allowedColumns);
    visible = columns.map((column, index) => ({ column, index })).filter(entry => allowed.has(entry.column.name));
    if (visible.length === 0) return new Denied(403, 'forbidden');
    try{governance=await dataPolicyGuard({policy:rt.policy,functions:rt.sqlFunctions},session,identity,row.dataset_id,row.schema_def);}
    catch(error){if(error instanceof Refusal&&[400,403,422].includes(error.status))return new Denied(403,'forbidden',[],error.extras);throw error;}
    if(governance.restricted){
      const head=await datasetHeadDetail(session,workspaceId,row.dataset_id);
      if(!head||row.snapshot.snapshotId!==head.snapshot.snapshotId||row.snapshot.digest!==head.snapshot.digest||columns.length!==head.schema.columns.length||head.schema.columns.some(c=>!columns.some(old=>old.name===c.name&&old.type===c.type&&old.precision===c.precision&&old.scale===c.scale&&old.timezone===c.timezone)))return new Denied(403,'forbidden');
    }
    visible=visible.map(entry=>governance!.maskedColumns.has(entry.column.name)?{...entry,column:{...entry.column,nullable:true}}:entry);
  }

  // Policy line filter (applied first of all; derivative result does not have: server has already filtered the entries). Undefined digest, or non-home coluna/tipo: closed failure.
  let rowFilter: { index: number; type: FilterableType; negate: boolean; values: string[] } | null = null;
  if (row.source_access === null && decision.rowFilterDigest !== null) {
    const definition = await loadRowFilter(session, workspaceId, decision.rowFilterDigest);
    const index = definition ? columns.findIndex(column => column.name === definition.column) : -1;
    const column = columns[index];
    if (!definition || !column || !isFilterable(column.type) || definition.values.some(value => value.type !== column.type)) return new Denied(403, 'forbidden');
    rowFilter = { index, type: column.type, negate: definition.operator === 'not_in', values: definition.values.map(value => String(value.value)) };
  }

  // Filter and order of request: only visible and filterable columns; prohibited and nonexistent respond equal.
  const lookup = (name: string): { index: number; type: FilterableType } => {
    const entry = visible.find(candidate => candidate.column.name === name);
    if (!entry || !isFilterable(entry.column.type)) throw invalid('filter');
    return { index: entry.index, type: entry.column.type };
  };
  const predicates = filters.map(parsePredicate).map(predicate => {
    const target = lookup(predicate.column);
    const value = parameterOf(target.type, predicate.value);
    if (value === null) throw invalid('filter');
    return { ...predicate, ...target, value };
  });
  const orderBy = query.order === undefined ? null : parseOrder(query.order);
  const orderTarget = orderBy ? (() => { try { return lookup(orderBy.column); } catch { throw invalid('order'); } })() : null;
  const orderText = orderBy ? `${orderBy.column}:${orderBy.direction}` : naturalOrder;
  const filterDigest = digest({ filters: predicates.map(({ column, operator, value }) => ({ column, operator, value })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) });

  // Access to the result (vector ResultAccess): scope, version of the result policy and validity. The cursor filtro/ordem
  // are already stuck in the signature below, so here the page is the reading itself.
  const verdict = resultAccess({
    ...(row.source_access?{authorizedSourceSnapshots:row.source_access.filter(source=>source.resource!==undefined).map(source=>({resource:source.resource!,snapshotId:source.snapshotId,digest:source.digest}))}:{}),
    result: { run: row.run, snapshot: row.snapshot, policyVersion: row.policy_version, expiresAt: row.expires_at.toISOString(), page: { filterDigest, order: orderText } },
    principal,
    currentPolicy: decision.policyVersion,
    now: now.toISOString(),
    filterDigest,
    order: orderText,
  });
  if (verdict.code === 'forbidden') return new Denied(403, 'forbidden');
  if (verdict.code === 'expired_or_revoked' && !envelopeVerified) return new Denied(403, 'policy_revoked'); // expiration already checked; only the authenticated enveloped door tolerates the global version.
  if (verdict.code === 'cursor_binding') throw invalidCursor('invalid');

  const binding: CursorBinding = {
    u: 'result',
    t: session.tenantId,
    w: workspaceId,
    s: principal.subjectId,
    d: identity.delegate?.subjectId ?? null,
    p: decision.policyVersion,
    f: filterDigest,
    o: orderText,
    k: `${row.snapshot.snapshotId}@${row.snapshot.digest}`,
    r: resultId,
  };
  const offset = query.cursor === undefined ? 0 : verifyCursor(rt.cursorKey, 'result-cursor', query.cursor, binding, now.getTime(), { staleKeys: ['p'] });

  // A single instruction: lines -> policy line filter -> order filter -> projection of visible columns.
  const params: unknown[] = [session.tenantId, workspaceId, resultId];
  const bind = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const policyWhere = rowFilter
    ? (rowFilter.negate ? `NOT (${valueSql(rowFilter.index, rowFilter.type)} = ANY(${bind(rowFilter.values)}::${postgresType[rowFilter.type]}[]))` : `${valueSql(rowFilter.index, rowFilter.type)} = ANY(${bind(rowFilter.values)}::${postgresType[rowFilter.type]}[])`)
    : 'TRUE';
  const requestWhere = predicates.map(predicate => `${valueSql(predicate.index, predicate.type)} ${operators[predicate.operator]} ${bind(predicate.value)}::${postgresType[predicate.type]}`).join(' AND ') || 'TRUE';
  const orderSql = orderBy && orderTarget ? `${valueSql(orderTarget.index, orderTarget.type)} ${orderBy.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, n ASC` : 'n ASC';
  const projection = `jsonb_build_array(${visible.map(entry => `cells -> ${entry.index}`).join(', ')})`;
  const secured=governance?.sql(bind)??{predicate:'TRUE',cells:'cells'};
  const page = await session.query<{ shown: TypedValue[] }>(
    `WITH src AS (
       SELECT t.n, t.cells
         FROM dados.results r CROSS JOIN LATERAL jsonb_array_elements(r.row_data) WITH ORDINALITY AS t(cells, n)
        WHERE r.tenant_id = $1 AND r.workspace_id = $2 AND r.result_id = $3),
     filtered AS (SELECT n,cells FROM src WHERE (${policyWhere}) AND (${secured.predicate})),
     authorized AS (SELECT n,${secured.cells} AS cells FROM filtered)
     SELECT ${projection} AS shown FROM authorized WHERE ${requestWhere} ORDER BY ${orderSql} LIMIT ${bind(limit + 1)} OFFSET ${bind(offset)}`,
    params,
  );
  const shown = page.rows.slice(0, limit).map(entry => entry.shown);
  const expiresAt = new Date(Math.min(now.getTime() + rt.cursorTtlSeconds * 1000, row.expires_at.getTime()));
  const nextCursor = page.rows.length > limit ? signCursor(rt.cursorKey, 'result-cursor', binding, offset + limit, expiresAt.getTime()) : null;
  const result = assertValid<ResultPage>('ResultPage', {
    run: row.run,
    schema: { columns: visible.map(entry => entry.column), schemaVersion: row.schema_def.schemaVersion },
    rows: shown,
    page: { nextCursor, filterDigest, order: orderText, expiresAt: expiresAt.toISOString(), limit, partial: false },
    policyVersion: decision.policyVersion,
    snapshot: row.snapshot,
    expiresAt: row.expires_at.toISOString(),
    byteLimit: row.byte_limit,
    from_result_cache: row.from_result_cache,
    cache_origin_statement_id: row.cache_origin_statement_id ?? row.run.id,
  });
  // Track in the same transaction: only the filter digest and how many lines have left (never values).
  await record(session, { principal, operation: 'catalog.result.read', resource: { kind: 'result', id: resultId }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { filterDigest, order: orderText, returned: shown.length, offset, limit, columns: visible.length } });
  return result;
}
