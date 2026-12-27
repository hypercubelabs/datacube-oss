// SQL queries saved and versioned (DAT-39): POST /v1/queries:save, POST /v1/queries/{id}/versions, GET /v1/queries (list, DAT-55), GET /v1/queries/{id} and POST /v1/queries (turn a run).
// Each operation runs on the tenant transaction, with Main solved on the server; policy decision, effect and track stay in the same transaction.
//
// Whoever saves needs LER power each dataset that the query declares (target prohibited and nonexistent responds the same 404). Save publishes executable text as
// `query` artifact by the Foundation's registration (registerArtifact: the body digest is that of the manifest), and that's what run reference is. Run DOES NOT happen here:
// the request becomes a ExecutionRequest and passes through the admission of the execution record (`execute` policy, entries between declared, contract parameters,
// budget, pool and limits), which mounts the ExecutionSpec on the server. The server (dispatcher) reads each entry with the Main policy and the delivery to the engine already
// filtered by row and column: DuckDB only sees what the user can read.
import { recordVerbose, workspaceOption } from '../../settings/src/service.ts';
import type { TenantSession } from '@datacube/db';
import { record } from '@datacube/audit';
import { Denied, assertIdempotencyKey, assetTrashInfo, beginIdempotent, finishIdempotent, hidden, homeFolderOf, isNamespaceUseRefusal, lockWorkspace, registerQueryFile } from '@datacube/catalog';
import { touchAsset } from '@datacube/catalog';
import type { AssetListQuery, CatalogService } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { Budget, ExecutionRequest, PolicyDecision, QueryRequest, QueryVersionPage, ResourceRef, SavedQuery, SavedQueryPage, SavedQueryListItem, RuntimeSelection } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { findRuntime, getRuntimeVersion, getArtifact, isSyncedQuery, pageLimit, parseSqlQuery, registerArtifact } from '@datacube/runs';
import type { Outcome, RunsService, SubmitResult } from '@datacube/runs';
import { createHash, createHmac } from 'node:crypto';
import { signCursor, verifyCursor } from '@datacube/search';
import { findTableReferences, rewriteReferences } from './sqlnames.ts';
import { isSystemTable } from './system-tables.ts';
import { federatedTarget } from './federated.ts';
import type { FederatedQueries } from './federated.ts';
import { pythonUdfRuntime, revalidateDependencies, validateFunctionCalls } from './sqlfunctions.ts';
import type { FunctionLookup } from './sqlfunctions.ts';
import { parameterizeSql } from './sqlparameters.ts';
import { authorizeCacheSources, cacheFingerprint, deterministicSql, findCacheCandidate, pruneQueryCache, registerCacheCandidate } from './cache.ts';
import { compileMetricDraft, compileMetricSql } from './metric-compiler.ts';
import { validateMetricDependencies } from './metric-guard.ts';
import { assertMetricDraftCapacity, getMetricDraft, metricDraftDependency, metricDraftId, metricDraftQueryId } from './metric-draft.ts';
import type { MetricDraftPermit } from './metric-draft.ts';
import { privateHostedQueryPrefix, editorStatementPrefix, metricDraftQueryPrefix, noParameters, isInternalQuery, isPrivateQuery, datasetRefOf, artifactContent, artifactManifest, loadQuery, normalizeRequest, parseVersion, queryColumns, queryDialect, queryRef, toSavedQuery, validDefaults } from './model.ts';
import type { NormalizedQuery, QueryRow } from './model.ts';

export interface QueriesContext {
  /** Capacity issued only by Metric views service, stuck to transaction/identity. It never comes from HTTP. */
  metricDraft?: MetricDraftPermit;
  /** Selection fixed by Jobs owner, never mapped from HTTP. */
  runtime?: RuntimeSelection;
  computePoolId?:string;
  /** Internal query of the server (catalog sample): only it can use the reserved prefix and it does not become Workspace file. It never comes from a public query route. */
  internal?: boolean;
  /** SQL Editor Excerpt (SQL-04): Save query and version from where it came out, recorded with internal query. Only the service itself passes it. */
  origin?: { queryId: string; version: number };
  requestId: string;
  traceId?: string;
}

export interface QueriesServiceOptions {
  runs: RunsService;
  catalog: CatalogService;
  policy: DecideOptions;
  /** `runtime` artifact Id of the duckdb engine (version 1) that the installation registered. `duckdb` standard. */
  runtimeId?: string;
  /** Federated query (DAT-248, CON-05): Foreign table quoted in SQL goes to the database worker through this port; without it, foreign table is 404 as any name without access. */
  federated?: FederatedQueries;
  now?: () => Date;
}

export interface QueriesService {
  /** Internal port for SP ad hoc SQL. Do not grant create of Query or accept identity of the hosted code. */
  runHostedSql(s:TenantSession,i:ResolvedIdentity,input:{sql:string;context?:{catalog?:string;schema?:string};poolId:string;budget:Budget},key:string,ctx:QueriesContext):Promise<Outcome<SubmitResult & {definition:ResourceRef}>>;
  runMetricDraft(session: TenantSession, identity: ResolvedIdentity, permit: MetricDraftPermit, idempotencyKey: string, context: QueriesContext, options?: {computePoolId?: string}): Promise<Outcome<SubmitResult>>;
  runtimeFor(session:TenantSession, identity:ResolvedIdentity, id:string, version:string, context:QueriesContext):Promise<RuntimeSelection>;
  /** POST /v1/queries:save: creates the query with version 1. */
  save(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: QueriesContext): Promise<SavedQuery | Denied>;
  /** POST /v1/queries/{id}/versions: the next version; `expectedRevision` is the number of the current version that the client read (If-Match). */
  saveVersion(session: TenantSession, identity: ResolvedIdentity, queryId: string, request: unknown, expectedRevision: number, idempotencyKey: string, context: QueriesContext): Promise<SavedQuery | Denied>;
  /** GET /v1/queries/{id}: current version, or requested (`version` is the text number). ETag is `revision`. */
  get(session: TenantSession, identity: ResolvedIdentity, queryId: string, version: string | null, context: QueriesContext): Promise<SavedQuery | Denied>;
  /** GET /v1/queries: the current version of each workspace query that a person can read (`read` policy, audited), the latest first. */
  list(session: TenantSession, identity: ResolvedIdentity, query: AssetListQuery, context: QueriesContext): Promise<SavedQueryPage>;
  /** GET /v1/queries/{id}/versions (DAT-93): query history, from the youngest to the oldest, mirroring the notebook. Require read, like GET per id. */
  listVersions(session: TenantSession, identity: ResolvedIdentity, queryId: string, query: { cursor?: string; limit?: number }, context: QueriesContext): Promise<QueryVersionPage | Denied>;
  /** POST /v1/queries/{id}/versions/{version}/restore (DAT-93): new version with the content of the specified version (nothing is rewritten); If-Match = current version, 409 has changed. */
  restoreVersion(session: TenantSession, identity: ResolvedIdentity, queryId: string, version: string, expectedRevision: number, idempotencyKey: string, context: QueriesContext): Promise<SavedQuery | Denied>;
  setTags(session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: QueriesContext): ReturnType<CatalogService['setAssetTags']>;
  /** Is the query in Recycle Bin (back to restore)? Without authorization: only for alerts and jobs, which already had access when they were created, fail with query_in_trash. */
  inTrash(session: TenantSession, workspaceId: string, queryId: string): Promise<boolean>;
  /**
   * * Why does the query not open for this person, when he may know: 'trash' (in Recycle Bin) or 'gone' (excluded for good). Only the owner and those who deleted it
   * know, the same rule of execution (409 query_in_trash); for the others, and for consultation that exists, null. Used by the dashboard widget to tell you the right reason.
   */
  removedFor(session: TenantSession, workspaceId: string, queryId: string, subjectId: string): Promise<'trash' | 'gone' | null>;
  /** POST /v1/queries: QueryRequest turns a run of the duckdb engine; returns the Outcome of the admission (the route launches the refusal only after the track commit). */
  run(session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: QueriesContext): Promise<Outcome<SubmitResult>>;
  /**
   * * SQL Editor (SQL-04, Query History) Excerpt: the query saves, in the version from which the excerpt came out, to whom it rotated the excerpt and still reads the
   * query; null for another query, for another person, for an old piece without recorded origin or without reading the query.
   */
  statementOrigin(session: TenantSession, identity: ResolvedIdentity, statementQueryId: string, context: QueriesContext): Promise<ResourceRef | null>;
}

interface Runtime extends QueriesServiceOptions {
  now: () => Date;
}

async function authorize(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, queryId: string, operation: string, context: QueriesContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  const resource: ResourceRef = queryRef(session.tenantId, identity.principal.workspaceId, queryId, 'current');
  const { decision } = await decideAndAudit(
    session, identity, { resource, operation, purpose: identity.principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId }, { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : onDeny();
}

/**
 * * Create query without the `create` rule of type: the person (without delegation) creates his/hers, as in the reference, where every user saves queries in the folder itself.
 * It is valid for those who have Home and can write in it (the new consultation goes to Home Drafts) and for the internal sample of Catalog, from the same person. Read
 * the tables continues asking SELECT, USE CATALOG and USE SCHEMA. Returns the written decision in Home (audited) or Null.
 */
async function ownQueryCreation(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, context: QueriesContext): Promise<PolicyDecision | null> {
  const { principal } = identity;
  if (identity.delegate || principal.subjectKind !== 'human') return null;
  const home = await homeFolderOf(session, principal.workspaceId, principal.subjectId);
  if (!home) return null;
  const { decision } = await decideAndAudit(
    session, identity, { resource: { tenantId: session.tenantId, workspaceId: principal.workspaceId, kind: 'folder', id: home, version: 'current' }, operation: 'write', purpose: principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId }, { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : null;
}

/** Each declared dataset needs to be read by the author (current `read` policy, audited); prohibited and nonexistent respond equal. */
async function declaredDatasetsReadable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: NormalizedQuery, context: QueriesContext): Promise<Denied | null> {
  for (const dataset of query.datasets) {
    // Save only checks that the table is visible: ABAC policy conflict appears when running, as in the reference.
    const access = await rt.catalog.datasetAccess(session, identity, dataset.id, {...context,datasetWorkspaceId:dataset.workspaceId,metadataOnly:true});
    if (access instanceof Denied) return hidden();
    // With SELECT and without USE CATALOG or USE SCHEMA: the 403 that says the privilege that is missing.
    const use = await rt.catalog.datasetNamespaceUse(session, identity, dataset.id, {...context,datasetWorkspaceId:dataset.workspaceId});
    if (use) return use;
  }
  return null;
}

/**
 * * Solves the tables cited by NOME (catalog.schema.tabela, schema.tabela or table related to context, workspace.default pattern): each name passes through dataset reading policy
 * (columns and line filter are valid in execution as today); name without access and nonexistent name respond the same 404. The solved datasets enter the declared query and the
 * executable text changes the name by the internal identifier. Internal identifier between quotes that is already a declared dataset passes as it is.
 */
const functionLookup = (rt: Runtime, session: TenantSession, identity: ResolvedIdentity, context: QueriesContext): FunctionLookup => name => rt.catalog.functionForCall(session, identity, name, context);
async function resolveNames(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, query: NormalizedQuery, context: QueriesContext): Promise<{ query: NormalizedQuery } | Denied> {
  // Catalog functions (c.s.fn()): when saving only gives existence and EXECUTE; the exchange for expression is execution, with which it executes.
  const checked = await validateFunctionCalls(query.execSql ?? query.sql, functionLookup(rt, session, identity, context), { catalog: query.context.catalog ?? 'workspace' });
  if (checked !== (query.execSql ?? query.sql)) query = { ...query, execSql: checked };
  const declared = new Set(query.datasets.map(dataset => dataset.id));
  const found = new Map<string, string>();
  const references=new Map(query.datasets.map(dataset=>[dataset.id,dataset]));
  const replacements: Array<{ start: number; end: number; datasetId: string }> = [];
  const source = query.execSql ?? query.sql;
  for (const reference of findTableReferences(source)) {
    if (reference.quotedSingle && declared.has(reference.parts[0]!)) continue;
    // system.ai.gateway_usage is not dataset: the dispatcher solves it in the execution, with whom it executes (administrator only).
    if (isSystemTable(reference.parts)) continue;
    const parts = reference.parts;
    if (parts.length > 3) return hidden();
    const name = { catalog: parts.length === 3 ? parts[0]! : (query.context.catalog ?? 'workspace'), schema: parts.length >= 2 ? parts[parts.length - 2]! : (query.context.schema ?? 'default'), table: parts[parts.length - 1]! };
    const key = `${name.catalog}.${name.schema}.${name.table}`;
    // Foreign table: is not dataset or snapshot; save only checks the reading policy of it, and execution goes through the federated door.
    if (rt.federated && await rt.federated.lookup(session, identity, name, context)) {
      const denied = await rt.federated.access(session, identity, name, context);
      if (denied) return isNamespaceUseRefusal(denied) ? denied : hidden();
      continue;
    }
    let datasetId = found.get(key);
    if (datasetId === undefined) {
      const table = await rt.catalog.tableAccess(session, identity, name, {...context,metadataOnly:true});
      // Lack of USE CATALOG/USE SCHEMA (with SELECT) rises as it is; the rest continues 404.
      if (table instanceof Denied) return isNamespaceUseRefusal(table) ? table : hidden();
      datasetId = table.datasetId;
      const ref={...table.access.snapshot.resource,version:'current'};
      const previous=references.get(datasetId);
      if(previous&&(previous.tenantId!==ref.tenantId||previous.workspaceId!==ref.workspaceId))throw new Refusal(422,'capability_unsupported',[{field:'body.datasets',reason:'unsupported'}]);
      references.set(datasetId,ref);
      found.set(key, datasetId);
    }
    replacements.push({ start: reference.start, end: reference.end, datasetId });
  }
  if (replacements.length === 0) return { query };
  const datasets = [...query.datasets];
  for (const datasetId of new Set(replacements.map(item => item.datasetId))) if (!declared.has(datasetId)) datasets.push(references.get(datasetId)!);
  return { query: { ...query, datasets, execSql: rewriteReferences(source, replacements) } };
}

async function insertVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, requested: NormalizedQuery, versionNo: number, policyVersion: string, context: QueriesContext, preserveLegacyContext = false): Promise<SavedQuery | Denied> {
  const draft = getMetricDraft(session, identity, context.metricDraft);
  if (context.metricDraft !== undefined && (!draft || context.internal !== true)) throw new Refusal(403, 'forbidden');
  let draftSql: Awaited<ReturnType<typeof compileMetricDraft>> | null = null;
  try { if (draft) draftSql = await compileMetricDraft(session, identity, rt.catalog, draft.definition, context, draft.parameters, draft.groupBy); }
  catch (error) { if (error instanceof Refusal && error.status === 404) return hidden(); throw error; }
  if (draft && draftSql) {
    if (requested.queryId !== metricDraftQueryId(draft, draftSql) || versionNo !== 1) throw new Refusal(403, 'forbidden');
    // This port ignores SQL, datasets and application parameters: only the authorized definition generates the query.
    requested = {...requested, sql: draftSql.sql, execSql: draftSql.sql, datasets: draftSql.datasets, parameters: noParameters(),
      parameterDefaults: {}, parameterLabels: {}, visualizations: [], context: {}, metricDependencies: [metricDraftDependency(draft, draftSql.requiredColumns)]};
  }
  // No catalog chosen, it is worth the "Default catalog for the workspace" of Settings › Workspace admin › Advanced (DAT-272); the save save version what was worth.
  if (requested.context.catalog === undefined) requested = { ...requested, context: { ...requested.context, catalog: await workspaceOption(session, identity.principal.workspaceId, 'defaultCatalog') } };
  if (requested.context.schema === undefined) requested = {...requested, context: {...requested.context, schema: 'default'}};
  const explicit = await declaredDatasetsReadable(rt, session, identity, requested, context);
  if (explicit) return explicit;
  const parameterized = { ...requested, execSql: parameterizeSql(requested.sql, requested.parameters.schema.columns.map(column => column.name)).sql };
  let metric: Awaited<ReturnType<typeof compileMetricSql>> = undefined;
  try { if (!draft) metric = await compileMetricSql(session, identity, rt.catalog, rt.policy, parameterized.execSql, { ...context, ...requested.context }); }
  catch (error) {
    // Refuse policy returns as value: the route launches after confirming the
    // transaction, preserving the audit of the denial produced by the compiler.
    if (error instanceof Refusal && error.status === 404) return hidden();
    throw error;
  }
  const semantic = metric ? { ...parameterized, execSql: metric.sql, datasets: metric.datasets, metricDependencies: metric.dependencies } : parameterized;
  const resolved = draft ? {query: semantic} : await resolveNames(rt, session, identity, semantic, context);
  if (resolved instanceof Denied) return resolved;
  const query = resolved.query;
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const content = artifactContent(query);
  if(draft)await assertMetricDraftCapacity(session,identity,Buffer.byteLength(content)+Buffer.byteLength(query.sql));
  const { manifest, digest: artifactDigest } = artifactManifest(queryRef(session.tenantId, workspaceId, query.queryId, versionNo), versionNo, content, query.metricDependencies?.map(item => ({ resource: item.resource, digest: item.digest })));
  await registerArtifact(session, { actor: principal, requestId: context.requestId }, { manifest, content });
  const { rows } = await session.query<Parameters<typeof toSavedQuery>[2]>(
    `INSERT INTO transformacao.queries (tenant_id, workspace_id, query_id, version_no, sql_text, dialect, parameters, parameter_defaults, datasets, state, artifact_digest, created_by, created_at, parameter_labels, visualizations, origin_query_id, origin_version_no, sql_context)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, 'published', $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16, $17::jsonb) RETURNING ${queryColumns}`,
    [session.tenantId, workspaceId, query.queryId, versionNo, query.sql, 'duckdb', JSON.stringify(query.parameters), JSON.stringify(query.parameterDefaults), JSON.stringify(query.datasets), artifactDigest, principal.subjectId, rt.now(), JSON.stringify(query.parameterLabels??{}), JSON.stringify(query.visualizations??[]),
      context.internal && context.origin ? context.origin.queryId : null, context.internal && context.origin ? context.origin.version : null,
      preserveLegacyContext ? null : JSON.stringify(query.context)],
  );
  if (versionNo === 1 && !context.internal) await registerQueryFile(session, workspaceId, { queryId: query.queryId, ownerSubjectId: principal.subjectId, parentId: null, createdAt: rows[0]!.created_at }, { principal, requestId: context.requestId });
  if (versionNo > 1 && !context.internal) await touchAsset(session, workspaceId, query.queryId, rows[0]!.created_at);
  await record(session, {
    principal, operation: versionNo === 1 ? 'queries.save' : 'queries.version', resource: { kind: 'query', id: query.queryId, version: String(versionNo) }, decision: 'allowed', policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { version: versionNo, datasets: query.datasets.length, artifact: artifactDigest, parameters: query.parameters.schema.columns.length },
  });
  return toSavedQuery(session.tenantId, workspaceId, rows[0]!);
}

/**
 * * A Metric View is resolved at the time of execution, such as MEASURE() in
 * the reference product SQL. The ephemeral artifact is immutable and addressed by version
 * publicada/digest; thus the run remains auditable, but saving SQL does not
 * set a definition that was then republished. Admission keeps the reference of
 * the Query saved for authorization/historical; the compiled digest is only reliable
 * internal context to assemble the ExecutionSpec.
 */
async function latestMetricDefinition(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, saved: QueryRow, context: QueriesContext): Promise<{ digest: string; datasets: ResourceRef[] } | Denied | undefined> {
  if (saved.query_id.startsWith(metricDraftQueryPrefix)) return undefined;
  const original = await getArtifact(session, identity.principal.workspaceId, 'query', saved.query_id, String(saved.version_no));
  const dependency = original?.manifest.dependencies.find(item => item.resource.kind === 'metric_view');
  // Creating a metric with a homonymous name does not transform an ordinary
  // query that was already linked to a dataset into a semantic query.
  if (!dependency) return undefined;
  const metadata = (await session.query<{ name: string }>('SELECT name FROM transformacao.metric_views WHERE tenant_id=$1 AND workspace_id=$2 AND metric_id=$3', [session.tenantId, identity.principal.workspaceId, dependency.resource.id])).rows[0];
  const parts = metadata?.name.split('.');
  const sqlContext = parts?.length === 3 ? { catalog: parts[0]!, schema: parts[1]! } : {};
  const parameterized = parameterizeSql(saved.sql_text, saved.parameters.schema.columns.map(column => column.name)).sql;
  let metric: Awaited<ReturnType<typeof compileMetricSql>>;
  try { metric = await compileMetricSql(session, identity, rt.catalog, rt.policy, parameterized, { ...context, ...sqlContext }); }
  catch (error) {
    if (error instanceof Refusal && error.status === 404) return hidden();
    throw error;
  }
  if (!metric) return undefined;
  const query: NormalizedQuery = {
    queryId: saved.query_id, sql: saved.sql_text, context: {}, execSql: metric.sql,
    parameters: saved.parameters, parameterDefaults: saved.parameter_defaults ?? {}, datasets: metric.datasets, metricDependencies: metric.dependencies,
  };
  const content = artifactContent(query);
  // The key includes the entire executable body and scope. Equal dependencies with
  // different SQL/par parameters/datasets can never dispute the same id.
  const compiledId = `sample-metric-${digest({ tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, content }).slice(7, 31)}`;
  // The artifact is shared by competing executions. Serializing the first
  // materialization prevents the duplicate SELECT ausente/INSERT race
  // that aborts the PostgreSQL transaction before we can reread the record.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`metric-runtime\n${session.tenantId}\n${identity.principal.workspaceId}\n${compiledId}`]);
  const definition = queryRef(session.tenantId, identity.principal.workspaceId, compiledId, 1);
  const existing = await getArtifact(session, identity.principal.workspaceId, 'query', definition.id, definition.version);
  if (existing && existing.content !== content) throw new Refusal(409, 'revision_conflict', [{ field: 'body.query', reason: 'conflict' }]);
  const published = artifactManifest(definition, saved.version_no, content, metric.dependencies.map(item => ({ resource: item.resource, digest: item.digest })));
  if (!existing) {
    try {
      await registerArtifact(session, { actor: identity.principal, requestId: context.requestId }, { manifest: published.manifest, content });
    } catch (error) {
      // Two competing admissions can materialize the same digest; both use
      // exactly the same body, and the second only relays the immutable.
      if (!(error instanceof Refusal) || error.status !== 409) throw error;
      const raced = await getArtifact(session, identity.principal.workspaceId, 'query', definition.id, definition.version);
      if (!raced || raced.content !== content) throw error;
    }
  }
  return { digest: published.digest, datasets: metric.datasets };
}

/**
 * * Recycle Bin Query (DAT-55): the content remains here, but nobody reads, versions or executes until it restores. Every reading and recording responds 404, as for any deleted
 * item (the policy also treats it as nonexistent). Only EXECUTION tells the reason, 409 query_in_trash, and only to the owner and to whom it has been deleted; permanently deleted (ledger):
 * 404 for everyone. Alerts and jobs ask `inTrash` and fail with the same code until restoration. Internal query has no file.
 */
async function trashRefusal(session: TenantSession, workspaceId: string, queryId: string, reveal: string | null = null): Promise<Denied | null> {
  if (isInternalQuery(queryId)) return null;
  const info = await assetTrashInfo(session, workspaceId, queryId);
  if (info.state === 'none') return null;
  return info.state === 'trash' && reveal !== null && (info.ownerSubjectId === reveal || info.deletedBy === reveal) ? new Denied(409, 'query_in_trash') : hidden();
}

const lock = (session: TenantSession, workspaceId: string, queryId: string) => session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`query\n${session.tenantId}\n${workspaceId}\n${queryId}`]);

export function createQueriesService(options: QueriesServiceOptions): QueriesService {
  const rt: Runtime = { ...options, now: options.now ?? options.policy.now ?? (() => new Date()) };
  const runtimeId = options.runtimeId ?? 'duckdb';
  const versionsKey = createHmac('sha256', options.policy.versionKey).update('datacube/query-version-cursors/v1').digest();
  const selectedRuntime = async (session:TenantSession, identity:ResolvedIdentity, sql:string, context:QueriesContext):Promise<RuntimeSelection> => {
    const udfRuntime = await pythonUdfRuntime(sql, functionLookup(rt,session,identity,context));
    const binding = udfRuntime ? findRuntime(udfRuntime)?.engines.sql : null;
    if (udfRuntime && !binding) throw new Refusal(422,'capability_unsupported');
    const required = {name:binding?.runtimeId ?? runtimeId,version:udfRuntime ? findRuntime(udfRuntime)!.version : '1'};
    const selection = context.runtime ?? required;
    if (udfRuntime && digest(selection) !== digest(required)) throw new Refusal(422,'capability_unsupported',[{field:'runtime',reason:'conflict'}]);
    const legacyDefault = selection.name === runtimeId && selection.version === '1';
    if (!legacyDefault && (await getRuntimeVersion(session,identity.principal.workspaceId,selection))?.language !== 'sql') throw new Refusal(422,'capability_unsupported');
    return selection;
  };
  /** Internal consultation of the excerpt: the id joins person, query, version, context and text; the same excerpt reuses the recorded. */
  async function statementQuery(session: TenantSession, identity: ResolvedIdentity, saved: QueryRow, sql: string, sqlContext: { catalog?: string; schema?: string }, context: QueriesContext): Promise<ResourceRef | Denied> {
    const workspaceId = identity.principal.workspaceId;
    sqlContext = {catalog: sqlContext.catalog ?? await workspaceOption(session, workspaceId, 'defaultCatalog'), schema: sqlContext.schema ?? 'default'};
    const queryId = `${editorStatementPrefix}${digest({ subject: identity.principal.subjectId, query: saved.query_id, version: saved.version_no, context: sqlContext, sql }).slice(7, 55)}`;
    const ref = queryRef(session.tenantId, workspaceId, queryId, 1);
    const found = await loadQuery(session, workspaceId, queryId, 1);
    if (found) return found.created_by === identity.principal.subjectId && found.sql_text === sql ? ref : hidden();
    const created = await service.save(session, identity, {
      queryId, sql, dialect: queryDialect, parameters: saved.parameters, ...(saved.parameter_defaults && Object.keys(saved.parameter_defaults).length ? { parameterDefaults: saved.parameter_defaults } : {}),
      datasets: saved.datasets, context: sqlContext,
    }, `editor-statement:${queryId}`, { ...context, internal: true, origin: { queryId: saved.query_id, version: saved.version_no } });
    return created instanceof Denied ? created : created.ref;
  }
  async function saveVersionWithContext(args: Parameters<QueriesService['saveVersion']>, preserveLegacyContext = false): Promise<SavedQuery | Denied> {
    const [session, identity, queryId, request, expectedRevision, idempotencyKey, context] = args;
    if (queryId.startsWith(metricDraftQueryPrefix)) return hidden();
    const { principal } = identity;
    const workspaceId = principal.workspaceId;
    await lockWorkspace(session, workspaceId);
    const query = normalizeRequest(request, session.tenantId, workspaceId);
    if (query.queryId !== queryId || isInternalQuery(queryId) !== (context.internal === true)) throw new Refusal(400, 'invalid_schema', [{ field: 'body.queryId', reason: 'invalid' }]);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
    const key = assertIdempotencyKey(idempotencyKey);
    if (!(await loadQuery(session, workspaceId, queryId))) return hidden();
    const trashed = await trashRefusal(session, workspaceId, queryId);
    if (trashed) return trashed;
    const decision = await authorize(rt, session, identity, queryId, 'write', context);
    if (decision instanceof Denied) return decision;
    // Absence saves the open version; {} asks for current patterns. The expected version is immutable also in replay.
    if (!preserveLegacyContext && (request as {context?: unknown}).context === undefined) {
      const previous = await loadQuery(session, workspaceId, queryId, expectedRevision);
      if (previous?.sql_context) {
        const readable = await authorize(rt, session, identity, queryId, 'read', context);
        if (readable instanceof Denied) return readable;
        query.context = {...previous.sql_context};
      }
    }
    const legacyDigest = digest({workspaceId, queryId, expectedRevision, query});
    const payloadDigest = preserveLegacyContext ? digest({workspaceId, queryId, expectedRevision, query, legacyContext: true}) : legacyDigest;
    let started;
    try { started = await beginIdempotent<SavedQuery>(session, principal.subjectId, 'queries.version', key, payloadDigest); }
    catch (error) {
      // Receipts prior to the column had no context. Only this old result can use the previous hash.
      if (!preserveLegacyContext || !(error instanceof Refusal) || error.code !== 'idempotency_conflict') throw error;
      const old = await beginIdempotent<SavedQuery>(session, principal.subjectId, 'queries.version', key, legacyDigest);
      if (!old.replay || old.replay.context !== undefined) throw error;
      started = old;
    }
    if (started.replay) return started.replay;
    await lock(session, workspaceId, queryId);
    const current = await loadQuery(session, workspaceId, queryId);
    if (!current) return hidden();
    if (current.version_no !== expectedRevision) throw new Refusal(409, 'revision_conflict', [{field: 'if-match', reason: 'conflict'}]);
    const created = await insertVersion(rt, session, identity, query, current.version_no + 1, decision.policyVersion, context, preserveLegacyContext);
    if (created instanceof Denied) return created;
    await finishIdempotent(session, principal.subjectId, 'queries.version', key, payloadDigest, created);
    return created;
  }
  const service: QueriesService = {
    async runMetricDraft(session, identity, permit, idempotencyKey, context, options = {}) {
      const draft = getMetricDraft(session, identity, permit);
      if (!draft) return {ok: false, refusal: new Refusal(404, 'not_found')};
      let compiled: Awaited<ReturnType<typeof compileMetricDraft>>;
      try { compiled = await compileMetricDraft(session, identity, rt.catalog, draft.definition, context, draft.parameters, draft.groupBy); }
      catch (error) { if (error instanceof Refusal && error.status === 404) return {ok: false, refusal: error}; throw error; }
      const queryId = metricDraftQueryId(draft, compiled);
      const saved = await service.save(session, identity, {queryId, sql: compiled.sql, dialect: queryDialect, parameters: null, datasets: compiled.datasets},
        'metric-preview-save:' + queryId, {...context, internal: true, metricDraft: permit});
      if (saved instanceof Denied) return {ok: false, refusal: saved.refusal};
      return service.run(session, identity, {query: saved.ref, parameters: {}, use_cached_result: false, ...options,
        budget: {cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 60, inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0}},
        'metric-preview:' + digest(assertIdempotencyKey(idempotencyKey)).slice(7), context);
    },
    async runtimeFor(session,identity,id,version,context) {
      const found = await service.get(session,identity,id,version,context);
      if (found instanceof Denied) throw found.refusal;
      const row = await loadQuery(session,identity.principal.workspaceId,id,parseVersion(version)!);
      if (!row) throw new Refusal(404,'not_found');
      return selectedRuntime(session,identity,row.sql_text,context);
    },
    async save(session, identity, request, idempotencyKey, context) {
      const { principal } = identity;
      const workspaceId = principal.workspaceId;
      await lockWorkspace(session, workspaceId);
      const query = normalizeRequest(request, session.tenantId, workspaceId);
      // The reserved prefix is internal consultations: the public does not use it and the internal always uses it.
      if (isInternalQuery(query.queryId) !== (context.internal === true)) throw new Refusal(400, 'invalid_schema', [{ field: 'body.queryId', reason: 'invalid' }]);
      const draft = getMetricDraft(session, identity, context.metricDraft);
      if ((context.metricDraft !== undefined || query.queryId.startsWith(metricDraftQueryPrefix))
        && (!draft || context.internal !== true || !query.queryId.startsWith(metricDraftQueryPrefix))) throw new Refusal(403, 'forbidden');
      if (draft) {
        let compiled: Awaited<ReturnType<typeof compileMetricDraft>>;
        try { compiled = await compileMetricDraft(session, identity, rt.catalog, draft.definition, context, draft.parameters, draft.groupBy); }
        catch (error) { if (error instanceof Refusal && error.status === 404) return hidden(); throw error; }
        if (query.queryId !== metricDraftQueryId(draft, compiled)) throw new Refusal(403, 'forbidden');
      }
      const key = assertIdempotencyKey(idempotencyKey);
      let decision = draft?.decision ?? await authorize(rt, session, identity, query.queryId, 'create', context, () => new Denied(403, 'forbidden'));
      const own = draft?.decision ?? (decision instanceof Denied ? await ownQueryCreation(rt, session, identity, context) : null);
      if (decision instanceof Denied) {
        if (!own) return decision;
        decision = own;
      }
      const payloadDigest = digest({ workspaceId, query });
      const started = await beginIdempotent<SavedQuery>(session, principal.subjectId, 'queries.save', key, payloadDigest);
      if (started.replay) return started.replay;
      await lock(session, workspaceId, query.queryId);
      if (await loadQuery(session, workspaceId, query.queryId)) throw new Refusal(409, 'revision_conflict', [{ field: 'body.queryId', reason: 'conflict' }]);
      const created = await insertVersion(rt, session, identity, query, 1, decision.policyVersion, context);
      if (created instanceof Denied) return created;
      // Created without the rule of type: the person receives the query owner rule (read, edit, run) like the new notebook.
      if (own) await publishPolicy(session, { actor: principal, requestId: context.requestId }, { policyId: `owner-query-${createHash('sha256').update(`${workspaceId}\n${query.queryId}`).digest('hex').slice(0, 40)}`, workspaceId, subject: { kind: principal.subjectKind, id: principal.subjectId }, resource: { kind: 'query', id: query.queryId }, operations: draft ? ['read', 'execute'] : ['read', 'write', 'execute'] });
      await finishIdempotent(session, principal.subjectId, 'queries.save', key, payloadDigest, created);
      return created;
    },

    async saveVersion(...args) {
      return saveVersionWithContext(args);
    },

    async get(session, identity, queryId, version, context) {
      const workspaceId = identity.principal.workspaceId;
      const versionNo = version === null ? undefined : parseVersion(version);
      if (versionNo === null) return hidden();
      const row = await loadQuery(session, workspaceId, queryId, versionNo);
      if (!row) return hidden();
      if (isPrivateQuery(queryId) && (identity.delegate || row.created_by !== identity.principal.subjectId)) return hidden();
      if (queryId.startsWith(metricDraftQueryPrefix)) {
        const artifact = await getArtifact(session, workspaceId, 'query', queryId, String(row.version_no));
        const parsed = parseSqlQuery(artifact?.content ?? null);
        if (!parsed?.metricDependencies?.some(dependency => dependency.mode === 'draft')
          || !await validateMetricDependencies(session, identity, parsed.metricDependencies, rt.policy, context)) return hidden();
      }
      const trashed = await trashRefusal(session, workspaceId, queryId);
      if (trashed) return trashed;
      const decision = await authorize(rt, session, identity, queryId, 'read', context);
      if (decision instanceof Denied) return decision;
      return toSavedQuery(session.tenantId, workspaceId, row);
    },

    async list(session, identity, query, context) {
      const workspaceId = identity.principal.workspaceId;
      const limit = pageLimit(query.limit);
      const page = await rt.catalog.listAssetMetadata(session, identity, 'query', { ...query, limit }, context);
      const items: SavedQueryListItem[] = [];
      // The name comes from the Workspace file (fundacao.assets, the unique source): the list and the dashboard and job selectors show the name, not the identifier.
      for (const { id, name, ...metadata } of page.items) {
        if (isInternalQuery(id)) continue;
        const row = await loadQuery(session, workspaceId, id);
        if (row && !((await authorize(rt, session, identity, id, 'read', context)) instanceof Denied)) items.push({ ...toSavedQuery(session.tenantId, workspaceId, row), name, ...metadata });
      }
      return assertValid<SavedQueryPage>('SavedQueryPage', { items, nextCursor: page.nextCursor });
    },

    async listVersions(session, identity, queryId, query, context) {
      const workspaceId = identity.principal.workspaceId;
      const first = await service.get(session, identity, queryId, null, context);
      if (first instanceof Denied) return first;
      const limit = query.limit ?? 20;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
      const binding = { t: session.tenantId, w: workspaceId, s: identity.principal.subjectId, d: identity.principal.delegatedSubjectId ?? null, purpose: identity.principal.purpose, p: '0', f: `query-versions:${queryId}:${first.revision}`, l: String(limit) };
      const offset = query.cursor ? verifyCursor(versionsKey, 'workspace-cursor', query.cursor, binding, rt.now().getTime()) : 0;
      const { rows } = await session.query<{ version_no: number }>('SELECT version_no FROM transformacao.queries WHERE tenant_id=$1 AND workspace_id=$2 AND query_id=$3 ORDER BY version_no DESC LIMIT $4 OFFSET $5', [session.tenantId, workspaceId, queryId, limit + 1, offset]);
      const items: SavedQuery[] = [];
      for (const row of rows.slice(0, limit)) items.push(toSavedQuery(session.tenantId, workspaceId, (await loadQuery(session, workspaceId, queryId, row.version_no))!));
      return assertValid<QueryVersionPage>('QueryVersionPage', { items, nextCursor: rows.length > limit ? signCursor(versionsKey, 'workspace-cursor', binding, offset + limit, rt.now().getTime() + 600000) : null });
    },

    async restoreVersion(session, identity, queryId, version, expectedRevision, idempotencyKey, context) {
      const old = await service.get(session, identity, queryId, version, context);
      if (old instanceof Denied) return old;
      const request = { queryId, sql: old.sql, dialect: old.dialect, parameters: old.parameters, ...(old.parameterDefaults ? { parameterDefaults: old.parameterDefaults } : {}), ...(old.parameterLabels?{parameterLabels:old.parameterLabels}:{}), ...(old.visualizations?{visualizations:old.visualizations}:{}), datasets: old.datasets, context: old.context ?? {} };
      return saveVersionWithContext([session, identity, queryId, request, expectedRevision, idempotencyKey, context], old.context === undefined);
    },

    async setTags(session, identity, id, body, expected, key, ctx) {
      if (isInternalQuery(id) || !await loadQuery(session, identity.principal.workspaceId, id)) return hidden();
      if (await trashRefusal(session, identity.principal.workspaceId, id)) return hidden();
      return rt.catalog.setAssetTags(session, identity, id, 'query', body, expected, key, ctx);
    },

    async statementOrigin(session, identity, statementQueryId, context) {
      if (!statementQueryId.startsWith(editorStatementPrefix) || identity.delegate) return null;
      const row = await loadQuery(session, identity.principal.workspaceId, statementQueryId, 1);
      if (!row?.origin_query_id || !row.origin_version_no || row.created_by !== identity.principal.subjectId) return null;
      const origin = await service.get(session, identity, row.origin_query_id, String(row.origin_version_no), context);
      return origin instanceof Denied ? null : origin.ref;
    },

    async inTrash(session, workspaceId, queryId) {
      return !isInternalQuery(queryId) && (await assetTrashInfo(session, workspaceId, queryId)).state === 'trash';
    },

    async removedFor(session, workspaceId, queryId, subjectId) {
      if (isInternalQuery(queryId)) return null;
      const info = await assetTrashInfo(session, workspaceId, queryId);
      return info.state !== 'none' && (info.ownerSubjectId === subjectId || info.deletedBy === subjectId) ? info.state : null;
    },

    async runHostedSql(session,identity,input,key,context){
      const p=identity.principal,ws=p.workspaceId;
      if(p.subjectKind!=='service'||identity.delegate||p.delegatedSubjectId||!input.sql.trim()||input.sql.length>16384)throw new Refusal(403,'forbidden');
      const access=await rt.runs.connectionPool(session,identity,input.poolId,context);
      if(!access.ok)return access;
      if(access.value.pool.ref.id!==input.poolId)throw new Refusal(404,'not_found');
      const queryId=privateHostedQueryPrefix+createHash('sha256').update(JSON.stringify([p.subjectId,ws,assertIdempotencyKey(key)])).digest('hex').slice(0,40);
      const query=normalizeRequest({queryId,sql:input.sql,dialect:'duckdb',datasets:[],parameters:null,context:input.context??{}},session.tenantId,ws);
      const receipt=await beginIdempotent<ResourceRef>(session,p.subjectId,'queries.hosted',key,digest(input));
      let reference=receipt.replay;
      if(!reference){
        // The authorisation of the warehouse allows this private definition, not the generic creation of consultations.
        const {decision}=await decideAndAudit(session,identity,{resource:access.value.pool.ref,operation:'execute',purpose:p.purpose},context,rt.policy);
        if(!decision.allow||decision.rowFilterDigest!==null)return {ok:false,refusal:new Refusal(403,'forbidden')};
        const saved=await insertVersion(rt,session,identity,query,1,decision.policyVersion,{...context,internal:true});
        if(saved instanceof Denied)return {ok:false,refusal:saved.refusal};
        reference=saved.ref;
        await publishPolicy(session,{actor:p,requestId:context.requestId},{policyId:'owner-hosted-sql-'+createHash('sha256').update(ws+'\n'+queryId).digest('hex').slice(0,40),workspaceId:ws,subject:{kind:'service',id:p.subjectId},resource:{kind:'query',id:queryId},operations:['read','execute']});
        await finishIdempotent(session,p.subjectId,'queries.hosted',key,digest(input),reference);
      }
      const admitted=await service.run(session,identity,{query:reference,parameters:{},budget:input.budget,use_cached_result:false},key,{...context,computePoolId:input.poolId});
      return admitted.ok?{ok:true,value:{...admitted.value,definition:reference}}:admitted;
    },
    async run(session, identity, request, idempotencyKey, context) {
      if (!isValid('QueryRequest', request)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      const body = request as QueryRequest;
      if (body.query.kind !== 'query') throw new Refusal(400, 'invalid_schema', [{ field: 'body.query', reason: 'invalid' }]);
      const { workspaceId } = identity.principal;
      // Dumpster query doesn't execute; the motive only goes to the owner and for those who deleted it, the others get 404.
      const trashed = await trashRefusal(session, workspaceId, body.query.id, identity.principal.subjectId);
      if (trashed) return { ok: false, refusal: trashed.refusal };
      const versionNo = parseVersion(body.query.version);
      const saved = versionNo === null ? null : await loadQuery(session, workspaceId, body.query.id, versionNo);
      if (!saved) return { ok: false, refusal: new Refusal(404, 'not_found') };
      if (isPrivateQuery(body.query.id) && (identity.delegate || saved.created_by !== identity.principal.subjectId)) return { ok: false, refusal: new Refusal(404, 'not_found') };
      // Synced table query gives run the input limit of sync (platform/runs/src/synced-input.ts): only the owner, by the internal path of the server, never by the public API.
      if (isSyncedQuery(body.query.id) && (context.internal !== true || identity.delegate || saved.created_by !== identity.principal.subjectId)) return { ok: false, refusal: new Refusal(404, 'not_found') };
      let previewArtifact: Awaited<ReturnType<typeof getArtifact>> | undefined;
      if (body.query.id.startsWith(metricDraftQueryPrefix)) {
        previewArtifact = await getArtifact(session, workspaceId, 'query', saved.query_id, String(saved.version_no));
        const parsed = parseSqlQuery(previewArtifact?.content ?? null);
        const dependency = parsed?.metricDependencies?.length === 1 && parsed.metricDependencies[0]?.mode === 'draft' ? parsed.metricDependencies[0] : null;
        if (!parsed?.datasetRefs || !dependency || body.query.id !== metricDraftId({tenantId: session.tenantId, workspaceId,
          subjectId: identity.principal.subjectId, metricId: dependency.resource.id, revision: dependency.revision, definition: dependency.definition},
          {sql: parsed.source, datasets: parsed.datasetRefs}) || !await validateMetricDependencies(session, identity, [dependency], rt.policy, context)) {
          return {ok: false, refusal: new Refusal(404, 'not_found')};
        }
      }
      if (body.query.id.startsWith(metricDraftQueryPrefix) && body.statement !== undefined) return {ok: false, refusal: new Refusal(422, 'capability_unsupported', [{field: 'body.statement', reason: 'unsupported'}])};
      // Run selected and Run all states (SQL Editor): runs a snippet of the text of this version, with the editor's catalog and schema. The excerpt becomes an
      // internal query of the person (declared datasets, parameters and patterns) and follows the usual path: admission, policy of each table and Runs.
      if (body.statement !== undefined) {
        const { statement, ...whole } = body;
        // Checking the excerpt reveals the text of the query: only those who read and execute the saved query arrive at this conference.
        const readable = await authorize(rt, session, identity, body.query.id, 'read', context);
        if (readable instanceof Denied) return { ok: false, refusal: readable.refusal };
        const runnable = await authorize(rt, session, identity, body.query.id, 'execute', context, () => new Denied(403, 'forbidden'));
        if (runnable instanceof Denied) return { ok: false, refusal: runnable.refusal };
        const sql = statement.sql.trim();
        if (!sql || !saved.sql_text.includes(sql)) return { ok: false, refusal: new Refusal(400, 'invalid_schema', [{ field: 'body.statement.sql', reason: 'invalid' }]) };
        if (sql === saved.sql_text.trim()) return service.run(session, identity, whole, idempotencyKey, context);
        const internal = await statementQuery(session, identity, saved, sql, statement.context ?? saved.sql_context ?? {}, context);
        if (internal instanceof Denied) return { ok: false, refusal: internal.refusal };
        return service.run(session, identity, { ...whole, query: internal }, idempotencyKey, context);
      }
      // New query, still no SQL: saves but does not execute.
      if (saved.sql_text.trim() === '') return { ok: false, refusal: new Refusal(400, 'invalid_schema', [{ field: 'body.query', reason: 'invalid' }], { message: 'This query has no SQL yet. Write the SQL, save it and run again.' }) };
      if (!validDefaults(saved.parameters, saved.parameter_defaults ?? {})) return { ok: false, refusal: new Refusal(400, 'invalid_schema', [{ field: 'body.parameters', reason: 'invalid' }]) };
      const artifact = previewArtifact ?? await getArtifact(session, workspaceId, 'query', saved.query_id, String(saved.version_no));
      let savedSql = ''; try { savedSql = (JSON.parse(artifact?.content ?? '{}') as { sql?: string }).sql ?? ''; } catch { savedSql = ''; }
      const stale = await revalidateDependencies(savedSql, functionLookup(rt, session, identity, context));
      if (stale) return { ok: false, refusal: stale };
      // Foreign catalog (DAT-248, CON-05): foreign table in the text = run `federated-query` in the database worker, with pushdown; DuckDB does not participate.
      if (rt.federated) {
        let foreign;
        try { foreign = await federatedTarget(rt.federated, session, identity, saved.sql_text, saved.sql_context ?? {}, context); }
        catch (error) { if (error instanceof Refusal) return { ok: false, refusal: error }; throw error; }
        if (foreign) return rt.federated.run(session, identity, { sql: saved.sql_text, table: foreign, query: body.query }, idempotencyKey, context);
      }
      // UDF Python (DAT-110): The query runs on the SQL engine of the runtime where UDF was recorded (DuckDB with numpy and pandas); without UDF Python, the usual duckdb.
      let selected: RuntimeSelection;
      try { selected = await selectedRuntime(session, identity, savedSql, context); }
      catch (error) { if (error instanceof Refusal) return {ok:false, refusal:error}; throw error; }
      const parameters = { ...(saved.parameter_defaults ?? {}), ...body.parameters };
      // MEASURE() consults the last publication at the time of the run, not the
      // one that existed when SQL was saved. The corresponding immutable artifact
      // is generated above and reused for the same publication.
      const latest = await latestMetricDefinition(rt, session, identity, saved, context);
      if (latest instanceof Denied) return { ok: false, refusal: latest.refusal };
      const declaredDatasets = latest?.datasets ?? saved.datasets;
      // USE CATALOG and USE SCHEMA are worth every run: revoking one of them also takes access from the already saved query.
      for (const dataset of declaredDatasets) {
        const use = await rt.catalog.datasetNamespaceUse(session, identity, dataset.id, {...context,datasetWorkspaceId:dataset.workspaceId});
        if (use) return { ok: false, refusal: use.refusal };
      }
      // Without `inputs`: the current snapshot of each dataset declared in the saved query, by the reading policy of those who execute (name without access = 404).
      let inputs = body.inputs;
      if (inputs === undefined) {
        inputs = [];
        for (const dataset of declaredDatasets) {
          const access = await rt.catalog.datasetAccess(session, identity, dataset.id, {...context,datasetWorkspaceId:dataset.workspaceId});
          if (access instanceof Denied) return { ok: false, refusal: access.refusal };
          inputs.push(access.snapshot);
        }
      }
      // The engine is from the server, not the client: the duckdb runtime that the installation registered. Image, command and limits come from the dispatcher profile.
      const execution: ExecutionRequest = {
        definition: body.query, runtime: { tenantId: session.tenantId, workspaceId, kind: 'runtime', id: selected.name, version: selected.version },
        inputs, parameters, budget: body.budget,
      };
      const key = assertIdempotencyKey(idempotencyKey);
      // SQL warehouse chosen in SQL Editor (SQL-18): admission filters the engine pools by it and confers reading and execution of the person;
      // the internal selection of a coordinator (gateway, Jobs) is not exchanged by the body.
      const pool = context.computePoolId === undefined && body.computePoolId !== undefined ? { computePoolId: body.computePoolId } : {};
      // The admission of Runs remains the mandatory door. Only after it there is
      // canonical spec (snapshots, runtime, budget and effective identity) to cache.
      const admitted = await rt.runs.submit(session, identity, execution, { key, ...context, ...pool,
        followWarehouseChannel: context.runtime === undefined && selected.name === runtimeId && selected.version === '1',
        ...(latest ? { compiledDefinitionDigest: latest.digest } : {}) });
      if (!admitted.ok) return admitted;
      if (admitted.value.replay) {
        // Idempotent receiver does not renew the authorization of a cached result.
        // A revocation/expiration should also be valid in repeating the same key.
        if (admitted.value.run.from_result_cache) {
          const readable = await rt.catalog.readResult(session, identity, admitted.value.run.ref.id, { limit: 1 }, context);
          if (readable instanceof Denied) return { ok: false, refusal: readable.refusal };
        }
        return admitted;
      }
      // Detailed Audit (Verbose Audit Logs): the command executed, only the text digest.
      await recordVerbose(session, { principal: identity.principal, operation: 'queries.command.run', resource: { kind: 'query', id: body.query.id, version: body.query.version }, decision: 'allowed', policyVersion: 'none', requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { runId: admitted.value.run.ref.id, commandDigest: digest(savedSql) } });
      // MEASURE() solves the current publication and revalidates semantic dependencies in
      // commit and reading; the cache does not yet know these dependencies, so
      // semantic query always executes (conservative bypass, as restricted governance).
      if (latest || body.query.id.startsWith(metricDraftQueryPrefix) || body.use_cached_result === false || !deterministicSql(saved.sql_text)) return admitted;
      const submitted = await rt.runs.getSubmittedSpec(session, identity, admitted.value.run.ref.id);
      const access = await authorizeCacheSources(rt.catalog, session, identity, submitted.spec, context);
      if (access instanceof Denied) return admitted;
      const now = rt.now();
      const fingerprint = await cacheFingerprint(session, identity, body.query, submitted.spec, access);
      await pruneQueryCache(session, workspaceId, now);
      const cached = await findCacheCandidate(session, workspaceId, fingerprint, now);
      if (cached) {
        const outcome = await rt.runs.completeCachedQuery(session, identity, admitted.value.run.ref.id, submitted.revision,
          { runId: cached.originRunId, expiresAt: cached.expiresAt }, async (newRun, spec) => {
            const clone = await rt.catalog.cloneDerivedResult(session, identity, {
              sourceResultId: cached.runId, newRun, sources: spec.inputs, policyVersion: spec.policyVersion,
              maxBytes: spec.budget.outputBytes,
            }, { requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}) });
            return !(clone instanceof Denied);
          }, { key, ...context });
        return outcome;
      }
      // Pending candidate does not change execution; publisher only activates it after recording
      // the result in Catalog and revalidates the policy on commit.
      await registerCacheCandidate(session, workspaceId, fingerprint, body.query, admitted.value.run.ref.id, now);
      return admitted;
    },
  };
  return service;
}
