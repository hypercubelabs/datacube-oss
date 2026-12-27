// Administrative registration of published engines, pools and artifacts (installation and future console; no HTTP route).
// Each script reads in the same transaction. Reading through the routes goes through the policy in read.ts.
import { publishPolicy } from '@datacube/policy';
import { reconcileComputePools } from './compute-lifecycle.ts';
import { createHash } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import { assertValid, canonical, isValid, Refusal } from '@datacube/contracts-ts';
import type { RuntimeSelection } from '@datacube/contracts-ts';
import { bindDefinitionRuntime } from './runtimes.ts';
import type { ArtifactManifest, Budget, ComputePool, EngineAdapter, Principal } from '@datacube/contracts-ts';

export interface AdminContext {
  actor: Principal;
  requestId: string;
  /** Who is the register owner: only it publishes artifacts with reserved prefix id (`reservedArtifactPrefixes`). */
  owner?: string;
}

/** Artefact id prefixes reserved to an owner. `ingest-` is the definition that file ingestion publishes: no one else records an id like this. */
export const reservedArtifactPrefixes: Readonly<Record<string, string>> = { 'ingest-': 'ingestion', 'quality-metrics-': 'quality', 'lakebase-cdf-': 'lakebase', 'ofn-': 'functions', 'forecast-': 'forecasting', 'portable-model-': 'registered-models', 'cleanroom-': 'clean-rooms' };

const audit = (session: TenantSession, ctx: AdminContext, operation: string, resource: { kind: string; id: string }, payload: unknown) =>
  record(session, { principal: ctx.actor, operation, resource, decision: 'allowed', policyVersion: NO_POLICY, requestId: ctx.requestId, payload });

// --- engines ---

/** Descriptor of the adapter (adapters/engines/<motor>/adapter.json): the EngineAdapter without the reference, which the server mounts. */
export type EngineDescriptor = Omit<EngineAdapter, 'ref'> & { id: string };

export interface EngineRecord {
  engine: EngineAdapter;
  state: 'enabled' | 'disabled';
  revision: number;
}

/** Registers the engine (or updates the capabilities, up the review). Reregistering with equal capabilities does not change anything. */
export async function registerEngine(session: TenantSession, ctx: AdminContext, workspaceId: string, descriptor: EngineDescriptor): Promise<EngineRecord> {
  const { id, ...capabilities } = descriptor;
  const existing = await getEngine(session, workspaceId, id);
  const ref = { tenantId: session.tenantId, workspaceId, kind: 'engine', id, version: String(existing ? existing.revision : 1) };
  const engine = assertValid<EngineAdapter>('EngineAdapter', { ref, ...capabilities });
  if (existing) {
    const withoutRef = (value: EngineAdapter) => { const { ref: _ref, ...rest } = value; return canonical(rest); };
    const unchanged = withoutRef(existing.engine) === withoutRef(engine);
    if (unchanged) return existing;
    const next = assertValid<EngineAdapter>('EngineAdapter', { ...engine, ref: { ...ref, version: String(existing.revision + 1) } });
    await session.query('UPDATE fundacao.engines SET capabilities = $4::jsonb, revision = revision + 1 WHERE tenant_id = $1 AND workspace_id = $2 AND engine_id = $3', [session.tenantId, workspaceId, id, JSON.stringify(next)]);
    await audit(session, ctx, 'engine.register', { kind: 'engine', id }, { revision: existing.revision + 1 });
    return { engine: next, state: existing.state, revision: existing.revision + 1 };
  }
  await session.query('INSERT INTO fundacao.engines (tenant_id, workspace_id, engine_id, capabilities) VALUES ($1, $2, $3, $4::jsonb)', [session.tenantId, workspaceId, id, JSON.stringify(engine)]);
  await audit(session, ctx, 'engine.register', { kind: 'engine', id }, { revision: 1 });
  return { engine, state: 'enabled', revision: 1 };
}

export async function getEngine(session: TenantSession, workspaceId: string, engineId: string): Promise<EngineRecord | null> {
  const { rows } = await session.query<{ capabilities: EngineAdapter; state: 'enabled' | 'disabled'; revision: number }>(
    'SELECT capabilities, state, revision FROM fundacao.engines WHERE tenant_id = $1 AND workspace_id = $2 AND engine_id = $3', [session.tenantId, workspaceId, engineId]);
  const row = rows[0];
  return row ? { engine: assertValid<EngineAdapter>('EngineAdapter', row.capabilities), state: row.state, revision: row.revision } : null;
}

export async function setEngineState(session: TenantSession, ctx: AdminContext, workspaceId: string, engineId: string, state: 'enabled' | 'disabled'): Promise<void> {
  const { rowCount } = await session.query('UPDATE fundacao.engines SET state = $4, revision = revision + 1 WHERE tenant_id = $1 AND workspace_id = $2 AND engine_id = $3', [session.tenantId, workspaceId, engineId, state]);
  if (rowCount !== 1) throw new Refusal(404, 'not_found');
  await audit(session, ctx, 'engine.state', { kind: 'engine', id: engineId }, { state });
}

// --- pools ---

export interface PoolInput {
  poolId: string;
  engineId: string;
  state: ComputePool['state'];
  maxConcurrentRuns: number;
  maxQueuedRuns: number;
  /** Budget limit for run in this pool. */
  budget: Budget;
}

export interface PoolRecord {
  pool: ComputePool;
  revision: number;
}

export interface PoolRow {
  min_processes:number;
  runtime_required:boolean;
  name: string | null;
  created_by: string | null;
  created_by_kind: 'human' | 'service' | null;
  /** DAT-279 (CMP-09): owner after "Assign new owner"; null = who created it. */
  owner_subject_id: string | null;
  owner_kind: 'human' | 'service' | null;
  /** DAT-279 (CMP-08): Form tags and Channel (Advanced options). */
  tags: { key: string; value: string }[];
  channel: 'CHANNEL_NAME_CURRENT' | 'CHANNEL_NAME_PREVIEW';
  auto_stop_minutes: number;
  started_at: Date | null;
  stopped_reason: 'manual' | 'auto_stop' | null;
  deleted_at: Date | null;
  pool_id: string;
  engine_id: string;
  state: ComputePool['state'];
  max_concurrent_runs: number;
  max_queued_runs: number;
  budget: Budget;
  revision: number;
}

export const poolColumns = 'pool_id, engine_id, state, max_concurrent_runs, max_queued_runs, budget, revision, name, created_by, created_by_kind, auto_stop_minutes, started_at, stopped_reason, deleted_at, min_processes, runtime_required, owner_subject_id, owner_kind, tags, channel';
export const previewWarehouseEngine = 'duckdb-preview';
export const warehouseChannel = (engineId: string): PoolRow['channel'] =>
  engineId === previewWarehouseEngine ? 'CHANNEL_NAME_PREVIEW' : 'CHANNEL_NAME_CURRENT';
/** Owner of the pool: the owner of the owner exchange, or who created (with the proven type). */
export const poolOwner = (row: Pick<PoolRow, 'owner_subject_id' | 'owner_kind' | 'created_by' | 'created_by_kind'>): { kind: 'human' | 'service'; id: string } | null =>
  row.owner_subject_id && row.owner_kind ? { kind: row.owner_kind, id: row.owner_subject_id } : row.created_by && row.created_by_kind ? { kind: row.created_by_kind, id: row.created_by } : null;

// DAT-251: The name that the person sees in the pools of the installer that no one has renamed. Stays on the server for Catalog, Computer, SQL Editor,
// jobs and CLI say the same; the identifier (`compact-*`) remains the API.
const installerPoolNames: Readonly<Record<string, string>> = {
  'compact-duckdb': 'Serverless Starter Warehouse',
  'compact-duckdb-data': 'Serverless Warehouse with Python UDFs',
  'compact-python': 'Serverless Python 3.12',
  'compact-python-data': 'Serverless Python 3.12 (data v1)',
  'compact-python-data-v2': 'Serverless Python 3.12 (data v2)',
  'compact-python-ml': 'Serverless Python 3.12 (ML)',
  'compact-node-22': 'Serverless Node.js 22',
};
export const poolDisplayName = (row: Pick<PoolRow, 'name' | 'pool_id' | 'created_by'>): string =>
  // An old size adjustment recorded the identifier as a name: it also counts as unrenamed.
  row.name && row.name !== row.pool_id ? row.name : (row.created_by === 'installation-cli' ? installerPoolNames[row.pool_id] : undefined) ?? row.pool_id;

export function toPool(tenantId: string, workspaceId: string, row: PoolRow): PoolRecord {
  return {
    revision: row.revision,
    pool: assertValid<ComputePool>('ComputePool', {
      ref: { tenantId, workspaceId, kind: 'compute_pool', id: row.pool_id, version: String(row.revision) },
      engine: { tenantId, workspaceId, kind: 'engine', id: row.engine_id, version: '1' },
      state: row.state, name: poolDisplayName(row), createdBy: row.created_by, owner: poolOwner(row), tags: row.tags ?? [], channel: warehouseChannel(row.engine_id), revision: row.revision,
      autoStopMinutes: row.auto_stop_minutes, startedAt: row.started_at?.toISOString() ?? null, stoppedReason: row.stopped_reason,
      profile: {memoryBytes:row.budget.memoryBytes,cpuMillis:row.budget.cpuMillis,timeoutSeconds:row.budget.timeoutSeconds},
      maxConcurrentRuns: row.max_concurrent_runs,
      minProcesses:row.min_processes,
      maxQueuedRuns: row.max_queued_runs,
      budget: row.budget,
      fairness: 'tenant_weighted',
    }),
  };
}

// Pools that the installer creates: stop alone (1 minute idle) and do not store process, so as not to reserve the compact capacity stopped.
// DAT-110: The pools of the catalog runtimes enter here; with min_processes 1 and without stopping they occupied the capacity and the compact-duckdb did not climb.
// DAT-366: external seats and connectors also; compact-database added to the compact-duckdb reserve took the 512 MiB and no pipeline started.
export const compactPoolIds = ['compact-python', 'compact-duckdb', 'compact-python-data', 'compact-duckdb-data', 'compact-node-22', 'compact-python-data-v2', 'compact-python-ml', 'compact-database', 'compact-custom'] as const;
const compactPoolIdsSql = compactPoolIds.map(id => `'${id}'`).join(',');

export async function registerComputePool(session: TenantSession, ctx: AdminContext, workspaceId: string, input: PoolInput): Promise<PoolRecord> {
  const { rows } = await session.query<PoolRow>(
    `INSERT INTO fundacao.compute_pools (tenant_id, workspace_id, pool_id, engine_id, state, max_concurrent_runs, max_queued_runs, budget, created_by, created_by_kind, started_at,auto_stop_minutes,min_processes)
     VALUES ($1, $2, $3::text, $4, $5, $6, $7, $8::jsonb, $9::text, $10::text, CASE WHEN $5='ready' THEN clock_timestamp() END,
       CASE WHEN $9::text='installation-cli' AND $10::text='service' AND $3::text IN (${compactPoolIdsSql}) THEN 1 ELSE 0 END,
       CASE WHEN $9::text='installation-cli' AND $3::text IN (${compactPoolIdsSql}) THEN 0 ELSE 1 END) RETURNING ${poolColumns}`,
    [session.tenantId, workspaceId, input.poolId, input.engineId, input.state, input.maxConcurrentRuns, input.maxQueuedRuns, JSON.stringify(assertValid<Budget>('Budget', input.budget)),ctx.actor.subjectId,ctx.actor.subjectKind]);
  await publishPolicy(session,ctx,{policyId:`owner-read-pool-${createHash('sha256').update(input.poolId).digest('hex').slice(0,32)}`,workspaceId,subject:{kind:ctx.actor.subjectKind,id:ctx.actor.subjectId},resource:{kind:'compute_pool',id:input.poolId},operations:['read']});
  await audit(session, ctx, 'compute_pool.register', { kind: 'compute_pool', id: input.poolId }, { engineId: input.engineId, maxConcurrentRuns: input.maxConcurrentRuns, maxQueuedRuns: input.maxQueuedRuns });
  return toPool(session.tenantId, workspaceId, rows[0]!);
}

export async function updateComputePool(session: TenantSession, ctx: AdminContext, workspaceId: string, poolId: string, patch: Partial<Pick<PoolInput, 'state' | 'maxConcurrentRuns' | 'maxQueuedRuns' | 'budget'>>): Promise<PoolRecord> {
  const { rows } = await session.query<PoolRow>(
    `UPDATE fundacao.compute_pools
        SET state = coalesce($4::text, state), max_concurrent_runs = coalesce($5::int, max_concurrent_runs), max_queued_runs = coalesce($6::int, max_queued_runs),
            budget = coalesce($7::jsonb, budget), revision = revision + 1
      WHERE tenant_id = $1 AND workspace_id = $2 AND pool_id = $3 RETURNING ${poolColumns}`,
    [session.tenantId, workspaceId, poolId, patch.state ?? null, patch.maxConcurrentRuns ?? null, patch.maxQueuedRuns ?? null, patch.budget ? JSON.stringify(assertValid<Budget>('Budget', patch.budget)) : null]);
  if (!rows[0]) throw new Refusal(404, 'not_found');
  await audit(session, ctx, 'compute_pool.update', { kind: 'compute_pool', id: poolId }, patch);
  return toPool(session.tenantId, workspaceId, rows[0]);
}

export async function getComputePool(session: TenantSession, workspaceId: string, poolId: string, now = new Date()): Promise<PoolRecord | null> {
  await reconcileComputePools(session,workspaceId,now);
  const { rows } = await session.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id = $1 AND workspace_id = $2 AND pool_id = $3 AND deleted_at IS NULL`, [session.tenantId, workspaceId, poolId]);
  return rows[0] ? toPool(session.tenantId, workspaceId, rows[0]) : null;
}

/** Pool that admission wakes up: stopped, or draining by auto stop (the idle process has not yet been removed). */
export const dormantPool = (pool: ComputePool): boolean => pool.state === 'stopped' || pool.state === 'draining' && pool.stoppedReason === 'auto_stop';
export async function listReadyPools(session: TenantSession, workspaceId: string, engineId: string, now = new Date(),includeDormant=false): Promise<PoolRecord[]> {
  await reconcileComputePools(session,workspaceId,now);
  // Sleep: stopped, or draining through the auto stop (soozy, no run). Manual Draining (Stop) is never a candidate.
  const { rows } = await session.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id = $1 AND workspace_id = $2 AND engine_id = $3 AND (state = 'ready' OR $4 AND (state IN ('starting','stopped') OR state = 'draining' AND stopped_reason = 'auto_stop')) AND deleted_at IS NULL ORDER BY CASE state WHEN 'ready' THEN 0 WHEN 'starting' THEN 1 WHEN 'stopped' THEN 2 ELSE 3 END,pool_id`, [session.tenantId, workspaceId, engineId,includeDormant]);
  return rows.map(row => toPool(session.tenantId, workspaceId, row));
}

// --- artifacts ---

export interface ArtifactRecord {
  manifest: ArtifactManifest;
  kind: ArtifactManifest['kind'];
  content: string | null;
}

/** SHA-256 of the UTF-8 bytes of the body, in the format of the contract digests. */
export const contentDigest = (content: string): string => `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;

/**
 * * Registers a published (immutable) artifact. With body, the manifesto digest needs to be that of the body: what runs is what
 * was published. The signature of the manifesto is NOT verified here (publication and subscription chain are of another task).
 */
export async function registerArtifact(session: TenantSession, ctx: AdminContext, input: { manifest: ArtifactManifest; content?: string }): Promise<ArtifactRecord> {
  const manifest = assertValid<ArtifactManifest>('ArtifactManifest', input.manifest);
  if (manifest.ref.tenantId !== session.tenantId) throw new RangeError('artifact of another tenant');
  if (manifest.state !== 'published') throw new RangeError('only published artifact is executable');
  const reserved = Object.entries(reservedArtifactPrefixes).find(([prefix]) => manifest.ref.id.startsWith(prefix));
  if (reserved && ctx.owner !== reserved[1]) throw new RangeError('artifact id reserved to another owner');
  if (input.content !== undefined && contentDigest(input.content) !== manifest.digest) throw new RangeError('Digest of the different body manifest');
  // The key to the table is (artefact, version), without the type: an id already used by another artifact (of any kind) collides. Clean refusal (409) instead of the duplicated key raw error.
  const taken = await session.query('SELECT 1 FROM fundacao.artifacts WHERE tenant_id = $1 AND workspace_id = $2 AND artifact_id = $3 AND version = $4', [session.tenantId, manifest.ref.workspaceId, manifest.ref.id, manifest.ref.version]);
  if ((taken.rowCount ?? 0) > 0) throw new Refusal(409, 'revision_conflict', [{ field: 'artifact.id', reason: 'conflict' }]);
  await session.query(
    'INSERT INTO fundacao.artifacts (tenant_id, workspace_id, artifact_id, version, kind, manifest, content) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)',
    [session.tenantId, manifest.ref.workspaceId, manifest.ref.id, manifest.ref.version, manifest.kind, JSON.stringify(manifest), input.content ?? null]);
  if (input.content && ['notebook', 'pipeline', 'query', 'action', 'function', 'file'].includes(manifest.kind)) {
    let body: { runtime?: unknown } | null = null;
    try { body = JSON.parse(input.content); } catch { /* other artifact formats remain valid */ }
    if (body && typeof body === 'object' && body.runtime !== undefined) {
      if (!isValid('RuntimeSelection', body.runtime)) throw new Refusal(400, 'invalid_schema');
      await bindDefinitionRuntime(session, { ...manifest.ref, kind: manifest.kind }, body.runtime as RuntimeSelection);
    }
  }
  await audit(session, { ...ctx, actor: { ...ctx.actor, workspaceId: manifest.ref.workspaceId } }, 'artifact.register', { kind: manifest.kind, id: manifest.ref.id }, { version: manifest.ref.version, digest: manifest.digest });
  return { manifest, kind: manifest.kind, content: input.content ?? null };
}

interface ArtifactRow {
  kind: ArtifactManifest['kind'];
  manifest: ArtifactManifest;
  content: string | null;
}

// Previous revisions remain recorded for receipts and installations that still use the previous image.
// 3 = Slice 6 libraries (Snowflake and BigQuery); 2 = SQL Server and Oracle; 1 = PostgreSQL and MySQL.
export const databaseRuntimeVersion='3';
export const databaseRuntimePreviousVersions=['2','1'] as const;
export async function lockDatabaseRuntime(session:TenantSession,workspaceId:string,shared=false){
 const key='database-runtime:'+session.tenantId+':'+workspaceId;
 await session.query(shared?'SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))':'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);
}
export async function databaseRuntimeRef(session:TenantSession,workspaceId:string){
 await lockDatabaseRuntime(session,workspaceId,true);
 const id='database-python',kind='runtime';
 // The installed revision whose digest is the registered engine; without any, the 1 (installation prior to the digest verification).
 const engine=await getEngine(session,workspaceId,id);
 for(const version of [databaseRuntimeVersion,...databaseRuntimePreviousVersions]){
  const installed=await getArtifact(session,workspaceId,kind,id,version);
  if(installed&&engine?.engine.runtimeDigest===installed.manifest.digest)return {tenantId:session.tenantId,workspaceId,kind,id,version};
 }
 return {tenantId:session.tenantId,workspaceId,kind,id,version:'1'};
}

export async function getArtifact(session: TenantSession, workspaceId: string, kind: string, id: string, version: string): Promise<ArtifactRecord | null> {
  const { rows } = await session.query<ArtifactRow>('SELECT kind, manifest, content FROM fundacao.artifacts WHERE tenant_id = $1 AND workspace_id = $2 AND artifact_id = $3 AND version = $4 AND kind = $5', [session.tenantId, workspaceId, id, version, kind]);
  return rows[0] ?? null;
}

/** UDF port scale immutable SQL for ABAC. Never performs Python/SQL body query as expression. */
export async function resolveSqlPolicyFunction(session:TenantSession,workspaceId:string,rawName:string,version?:string){
  // catalog.schema.fn resolves by the catalog name link (DAT-102); the artifact id (legated) continues to be valid, unless function deleted.
  let name=rawName;const parts=rawName.toLowerCase().split('.');
  if(parts.length===3){
    const linked=(await session.query<{artifact_id:string}>('SELECT artifact_id FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND function_name=$5 AND deleted_at IS NULL',[session.tenantId,workspaceId,...parts])).rows[0];
    if(linked)name=linked.artifact_id;
  }
  if((await session.query('SELECT 1 FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND deleted_at IS NOT NULL',[session.tenantId,workspaceId,name])).rowCount)return null;
  const row=(await session.query<ArtifactRow>(`SELECT kind,manifest,content FROM fundacao.artifacts a WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND kind='function'
    AND ($4::text IS NULL OR version=$4) AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger d WHERE d.tenant_id=a.tenant_id AND d.workspace_id=a.workspace_id AND d.resource_kind='function' AND d.resource_id=a.artifact_id)
    ORDER BY created_at DESC,version DESC LIMIT 1`,[session.tenantId,workspaceId,name,version??null])).rows[0];
  if(!row?.content||row.manifest.state!=='published')return null;
  let value:unknown;try{value=JSON.parse(row.content);}catch{return null;}
  const body=value as {language?:unknown;expression?:unknown;parameters?:unknown;returnType?:unknown};
  if(!body||body.language!=='sql'||typeof body.expression!=='string'||!Array.isArray(body.parameters)||body.parameters.length>20||!body.parameters.every(p=>typeof p==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(p))||new Set(body.parameters).size!==body.parameters.length||typeof body.returnType!=='string'||!['boolean','string','integer','decimal','double','date','timestamp'].includes(body.returnType))return null;
  if(contentDigest(row.content)!==row.manifest.digest)return null;
  return {ref:row.manifest.ref,expression:body.expression,parameters:body.parameters as string[],returnType:body.returnType,digest:row.manifest.digest};
}

/** Search for the manifest digest (address by content): that's how the dispatcher finds the code that ExecutionSpec records. */
export async function getArtifactByDigest(session: TenantSession, workspaceId: string, digest: string): Promise<(ArtifactRecord & { id: string; version: string }) | null> {
  const { rows } = await session.query<ArtifactRow & { artifact_id: string; version: string }>(
    "SELECT artifact_id, version, kind, manifest, content FROM fundacao.artifacts WHERE tenant_id = $1 AND workspace_id = $2 AND manifest ->> 'digest' = $3 ORDER BY created_at, artifact_id, version LIMIT 1", [session.tenantId, workspaceId, digest]);
  const row = rows[0];
  return row ? { ...row, id: row.artifact_id } : null;
}

export async function findEngineByRuntimeDigest(session: TenantSession, workspaceId: string, runtimeDigest: string, engineId?: string): Promise<EngineRecord | null> {
  const { rows } = await session.query<{ capabilities: EngineAdapter; state: 'enabled' | 'disabled'; revision: number }>(
    `SELECT capabilities, state, revision FROM fundacao.engines
      WHERE tenant_id = $1 AND workspace_id = $2 AND state = 'enabled' AND capabilities ->> 'runtimeDigest' = $3 AND ($4::text IS NULL OR engine_id = $4)
      ORDER BY engine_id LIMIT 1`, [session.tenantId, workspaceId, runtimeDigest, engineId ?? null]);
  const row = rows[0];
  return row ? { engine: assertValid<EngineAdapter>('EngineAdapter', row.capabilities), state: row.state, revision: row.revision } : null;
}
