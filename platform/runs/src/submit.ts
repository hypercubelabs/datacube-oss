// Admission: POST /v1/runs (client) and POST /v1/internal/engines/{id}/submit (service). The two paths mount
// ExecutionSpec on the server by the same code and end on a run `queued`. Fixed and short order, in a tenant transaction:
//   admission lock -> scope -> idempotence -> politics (execute) -> artifacts and motor -> budget -> pool and limits
//   (429) -> secrets -> spec -> run, events, receipt of idempotence and audit.
import type { TenantSession } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import type { ResolvedIdentity } from '@datacube/identity';
import { catalogExecutionPolicyVersion } from '@datacube/policy';
import { digest, uid,Refusal } from '@datacube/contracts-ts';
import type { ExecutionRequest, ExecutionSpec, ResourceRef, Run, SecretRef } from '@datacube/contracts-ts';
import { authorize } from './access.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { lockTenant, replayOrConflict, storeReceipt } from './idempotency.ts';
import { resolveTables } from './outputs.ts';
import { checkQueryRequest } from './query.ts';
import { parseSqlQuery, profiles } from './profiles.ts';
import { getRuntimeVersion } from './runtimes.ts';
import { findEngineByRuntimeDigest, getArtifact, getArtifactByDigest, getComputePool, listReadyPools, dormantPool, previewWarehouseEngine } from './registry.ts';
import { buildExecutionSpec, checkBudget, checkParameters, estimateJobBytes, sameSpec } from './spec.ts';
import { emit, loadRun, runColumns, runRef, toRun, transitionRun } from './store.ts';
import type { RunRow } from './store.ts';
import type { PoolRecord } from './registry.ts';
import { validateComputeSize } from './compute-limits.ts';
import { installerManagedSql, reservePoolId } from './compact-pools.ts';

export interface SubmitContext extends RequestContext {
  /** Internal port of Functions (and external volume file operations); never derived from HTTP. */
  definitionOwner?: 'functions' | 'external-volumes' | 'clean-rooms' | 'foreign-catalogs';
  /**
   * *DAT-264 (CAT-26): definitionOwner only external-volumes. The built-in Object storage function uses the external location credentials on behalf of those who
   * have READ VOLUME or WRITE VOLUME: who authorizes the definition and the secret is volume (the service checked the access and closes the door in the
   * exact resource), never a rule of use of the secret given to the person, which would open the secret to any function of it. The pool remains the person
   * (USE in the computer pool), as in every execution, and is revalidated when delivering the lease.
   */
  platformGrant?: (resource: ResourceRef, operation: string) => Promise<boolean>;
  /** Idempotency-Key Header. */
  key: string;
  /** Internal selection of coordinators; admission confers pool, engine and permission. */
  computePoolId?:string;
  /** Queries without fixed runtime can follow the selected warehouse channel. */
  followWarehouseChannel?: boolean;
  /** Private execution artifact recompiled by the server. Never comes from HTTP route:
   * the original reference is still the one that gets the authorization and enters
   * the run history. */
  compiledDefinitionDigest?: string;
}

export interface SubmitResult {
  run: Run;
  /** Repeated response of a key already used with the same payload (nothing new has been created). */
  replay: boolean;
}

interface AdmitOptions {
  /** `run.submit` (client) or `engine.submit` (internal): separate idempotency scopes. */
  operation: 'run.submit' | 'engine.submit';
  /** Engine requested by internal route; on customer's way the engine leaves runtime. */
  engineId?: string;
  /** Spec sent by the service: needs to be what the server would mount. */
  expectSpec?: ExecutionSpec;
  /** Engine revision in If-Match (internal route). */
  engineRevision?: number;
}

const sameScope = (ref: ResourceRef, identity: ResolvedIdentity): boolean => ref.tenantId === identity.principal.tenantId && ref.workspaceId === identity.principal.workspaceId;

/** Cliente: ExecutionRequest -> Run `queued` (202). */
export function submitRun(deps: Deps, session: TenantSession, identity: ResolvedIdentity, request: ExecutionRequest, ctx: SubmitContext): Promise<Outcome<SubmitResult>> {
  return admit(deps, session, identity, request, ctx, { operation: 'run.submit' });
}

/**
 * * Service: ExecutionSpec -> Run `queued`. Spec is not trusted: the server locates the definition by digest, goes back to the spec
 * of the same request and requires equality (less ref and retention, which are from the server). Main different from the solved = 403.
 */
export async function submitSpec(deps: Deps, session: TenantSession, identity: ResolvedIdentity, engineId: string, spec: ExecutionSpec, ctx: SubmitContext, engineRevision?: number): Promise<Outcome<SubmitResult>> {
  const { principal } = identity;
  if (!sameScope(spec.ref, identity) || !sameScope(spec.runtime, identity) || digest(spec.principal) !== digest(principal)) {
    await record(session, {
      principal, operation: 'engine.submit', resource: { kind: 'engine', id: engineId }, decision: 'denied', policyVersion: NO_POLICY, requestId: ctx.requestId,
      payload: { reason: 'spec_scope_or_principal' },
    });
    return refuse(403, 'forbidden');
  }
  const found = await getArtifactByDigest(session, principal.workspaceId, spec.definitionDigest);
  if (!found) return refuse(404, 'not_found');
  const definition: ResourceRef = { tenantId: session.tenantId, workspaceId: principal.workspaceId, kind: found.kind, id: found.id, version: found.version };
  const request: ExecutionRequest = { definition, runtime: spec.runtime, inputs: spec.inputs, parameters: spec.parameters, budget: spec.budget };
  return admit(deps, session, identity, request, ctx, { operation: 'engine.submit', engineId, expectSpec: spec, ...(engineRevision !== undefined ? { engineRevision } : {}) });
}

async function admit(deps: Deps, session: TenantSession, identity: ResolvedIdentity, request: ExecutionRequest, ctx: SubmitContext, options: AdmitOptions): Promise<Outcome<SubmitResult>> {
  const { principal } = identity;
  const now = deps.now();
  const workspaceId = principal.workspaceId;
  if (request.definition.id.startsWith('ofn-') && ctx.definitionOwner !== 'functions') return refuse(404, 'not_found');
  // Clean Room (DAT-248): the `cleanroom-*` definition is from the approved notebook; the clean room (EXECUTE CLEAN ROOM TASK, previously checked by the service) is not a rule of policy on the artifact. The pool is still the person's.
  // Foreign catalog (DAT-248, CON-05): the `fcat-*` definition is the database function with the catalog connection credential; the catalogue (SELECT in the foreign table, previously conferred by the service), is not a rule of use of the secret given to the person.
  const platformOwned = ctx.definitionOwner === 'external-volumes' || ctx.definitionOwner === 'clean-rooms' || ctx.definitionOwner === 'foreign-catalogs';
  if (request.definition.id.startsWith('extvol-') !== (ctx.definitionOwner === 'external-volumes') || request.definition.id.startsWith('cleanroom-') !== (ctx.definitionOwner === 'clean-rooms') || request.definition.id.startsWith('fcat-') !== (ctx.definitionOwner === 'foreign-catalogs') || platformOwned && !ctx.platformGrant) return refuse(404, 'not_found');
  // Who authorizes: the rule of appeal, or (only on the external door volume) the volume, by the service door.
  const allow = (resource: ResourceRef, operation: string) => platformOwned && resource.kind !== 'compute_pool' ? ctx.platformGrant!(resource, operation) : authorize(deps, session, identity, resource, operation, ctx);
  // Serializes the tenant's admissions: counting of limits and idempotence without race.
  await lockTenant(session, 'admission');

  // 1. Scope: All reference is from the main tenant and workspace (which the server has assembled), never from the body.
  const refs = [request.definition, request.runtime];
  if (refs.some(ref => !sameScope(ref, identity))||request.inputs.some(input=>input.resource.tenantId!==principal.tenantId||input.resource.workspaceId!==principal.workspaceId&&input.resource.kind!=='dataset')) {
    await record(session, {
      principal, operation: options.operation, resource: { kind: request.definition.kind, id: request.definition.id }, decision: 'denied', policyVersion: NO_POLICY,
      requestId: ctx.requestId, payload: { reason: 'cross_scope' },
    });
    return refuse(403, 'forbidden');
  }

  // 2. Idepotence: the same key with the same payload returns the run already created; with another payload, 409.
  const payloadDigest = digest(options.expectSpec
    ? { engine: options.engineId, spec: stripServerOwned(options.expectSpec) }
    // The recompiled artifact is server status, not client payload:
    // repeat the same key never duplicates (or turns 409) just because the metric
    // changed. Replay revalidates the original artifact before returning receipt.
    : ctx.computePoolId ? { request, computePoolId: ctx.computePoolId }
      : request);
  const previous = await replayOrConflict(session, principal.subjectId, options.operation, ctx.key, payloadDigest, now);
  if (previous) {
    const { row, attempts } = await loadRun(session, workspaceId, String(previous.receipt.runId));
    // Repetition is not a shortcut to authorization. A result created before
    // a revocation, withdrawal or new publication of a metric cannot be
    // observable again just because the idempotence key is still valid.
    const artifact = await getArtifactByDigest(session, workspaceId, row.spec.definitionDigest);
    const replayQuery = artifact?.kind === 'query' ? parseSqlQuery(artifact.content) : null;
    if (replayQuery?.metricDependencies?.length) {
      if (!deps.metricDependencyGuard || !await deps.metricDependencyGuard(session, identity, replayQuery.metricDependencies, ctx)) {
        return refuse(404, 'not_found');
      }
    }
    const pool = await getComputePool(session,workspaceId,row.pool_id,now);
    if (!pool || !await allow(pool.pool.ref,'read')) return refuse(404,'not_found');
    if (!await allow(pool.pool.ref,'execute')) return refuse(403,'forbidden');
    return accept({ run: toRun(session.tenantId, row, attempts), replay: true });
  }

  // 3. Policy: to execute this definition. Audited (allowed or denied); denied, 403 without revealing whether the definition exists.
  if (!(await allow(request.definition, 'execute'))) return refuse(403, 'forbidden');

  // 4. Published definition and runtime; the engine leaves the digest of runtime.
  const definition = await getArtifact(session, workspaceId, request.definition.kind, request.definition.id, request.definition.version);
  if (!definition || definition.manifest.state !== 'published') return refuse(404, 'not_found');
  let executableDefinition = definition;
  if (ctx.compiledDefinitionDigest !== undefined) {
    const compiled = await getArtifactByDigest(session, workspaceId, ctx.compiledDefinitionDigest);
    if (!compiled || compiled.kind !== 'query' || compiled.manifest.state !== 'published') return refuse(404, 'not_found');
    executableDefinition = compiled;
  }
  if (request.runtime.kind !== 'runtime') return refuse(422, 'capability_unsupported', [{ field: 'body.runtime', reason: 'unsupported' }]);
  // Only resolves the channel under the admission lock after replay. The key to
  // an old query still returns the original run after channel change.
  if (ctx.followWarehouseChannel !== undefined && ctx.computePoolId && executableDefinition.kind === 'query') {
    const selected = (await session.query<{ revision: number }>(`SELECT revision FROM fundacao.compute_pools
      WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND engine_id=$4 AND deleted_at IS NULL`,
    [session.tenantId, workspaceId, ctx.computePoolId, previewWarehouseEngine])).rows[0];
    if (selected) {
      const ref = { tenantId: session.tenantId, workspaceId, kind: 'compute_pool', id: ctx.computePoolId, version: String(selected.revision) };
      if (!await allow(ref, 'read') || !await allow(ref, 'execute')) return refuse(404, 'not_found');
      if (!ctx.followWarehouseChannel && (request.runtime.id !== previewWarehouseEngine || request.runtime.version !== '1'))
        return refuse(422, 'capability_unsupported', [{ field: 'body.runtime', reason: 'conflict' }]);
      const installed = await getRuntimeVersion(session, workspaceId, { name: previewWarehouseEngine, version: '1' });
      if (installed?.language !== 'sql' || installed.engineId !== previewWarehouseEngine)
        return refuse(422, 'capability_unsupported', [{ field: 'body.runtime', reason: 'unsupported' }]);
      request = { ...request, runtime: { ...request.runtime, id: previewWarehouseEngine, version: '1' } };
    }
  }
  const runtime = await getArtifact(session, workspaceId, 'runtime', request.runtime.id, request.runtime.version);
  if (!runtime || runtime.manifest.state !== 'published') return refuse(404, 'not_found');
  const engineRecord = await findEngineByRuntimeDigest(session, workspaceId, runtime.manifest.digest, options.engineId);
  if (!engineRecord) return refuse(422, 'capability_unsupported', [{ field: 'body.runtime', reason: 'unsupported' }]);
  if (options.engineRevision !== undefined && options.engineRevision !== engineRecord.revision) return refuse(409, 'revision_conflict');
  const { engine } = engineRecord;
  const computeInput=(entry:PoolRecord)=>({engineId:engine.ref.id,name:entry.pool.name??entry.pool.ref.id,
    profile:{memoryBytes:entry.pool.budget.memoryBytes,cpuMillis:entry.pool.budget.cpuMillis,timeoutSeconds:entry.pool.budget.timeoutSeconds},
    maxConcurrentRuns:entry.pool.maxConcurrentRuns,maxQueuedRuns:entry.pool.maxQueuedRuns,autoStopMinutes:entry.pool.autoStopMinutes??0});
  const profile = profiles[engine.dialect];
  const parsed = profile?.definitionKinds.includes(executableDefinition.kind) ? profile.parse(executableDefinition.content) : null;
  if (!profile || !parsed) return refuse(422, 'capability_unsupported', [{ field: 'body.definition', reason: 'unsupported' }]);
  if (parsed.runtime) {
    const fixed = await getRuntimeVersion(session, workspaceId, parsed.runtime);
    if (!fixed || fixed.digest !== runtime.manifest.digest || parsed.runtime.name !== request.runtime.id || parsed.runtime.version !== request.runtime.version) return refuse(422, 'capability_unsupported', [{ field: 'body.runtime', reason: 'conflict' }]);
  }
  if (parsed.language === 'sql' && parsed.metricDependencies?.length) {
    if (!deps.metricDependencyGuard || !await deps.metricDependencyGuard(session, identity, parsed.metricDependencies, ctx)) return refuse(404, 'not_found');
  }
  // Input and output tables: the engine needs to declare reading and writing; the Main needs to be able to read each entry and write each output;
  // the output exists and its current snapshot is the basis of the commit. Everything turns ExecutionSpec.inputs/outputs: the commit only publishes what is there.
  // SQL query: Every entry needs to be between the datasets she declares and the parameters need to marry her contract.
  if (parsed.language === 'sql') {
    const refused = checkQueryRequest(parsed, request);
    if (refused) return refused;
  }
  const tables = await resolveTables(deps, session, identity, engine, request, parsed.outputs, ctx);
  if (!tables.ok) return tables;

  // 5. Pool and limits. Engine pools in `ready`; no ready = dependency unavailable (503, retenable).
  const ready = (await listReadyPools(session, workspaceId, engine.ref.id, now,true)).filter(p=>!ctx.computePoolId||p.pool.ref.id===ctx.computePoolId);
  const pools = [];
  for (const candidate of ready) if (await allow(candidate.pool.ref,'read')
    && await allow(candidate.pool.ref,'execute')) {
    // Implicit selection does not agree to a legacy profile incompatible with the current host.
    if(dormantPool(candidate.pool)&&!ctx.computePoolId){
      try{await validateComputeSize(deps,session,workspaceId,candidate.pool.ref.id,computeInput(candidate),engine.dialect,false);}
      catch(error){if(error instanceof Refusal&&error.status===422)continue;throw error;}
    }
    pools.push(candidate);
  }
  if (pools.length === 0) {
    const all = (await session.query<{pool_id:string;revision:number}>('SELECT pool_id,revision FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND engine_id=$3 AND deleted_at IS NULL',[session.tenantId,workspaceId,engine.ref.id])).rows;
    for (const p of all.filter(p=>!ctx.computePoolId||p.pool_id===ctx.computePoolId)) {
      const ref = {tenantId:session.tenantId,workspaceId,kind:'compute_pool',id:p.pool_id,version:String(p.revision)};
      if (await allow(ref,'read')) {
        if (!await allow(ref,'execute')) continue;
        return refuse(409,'invalid_transition',[{field:'computePool.state',reason:'denied'}]);
      }
    }
    return refuse(404,'not_found');
  }
  // Budget against pool limit less slack than the request fits: the first pool with vacancy decides the limit.
  const { rows: backlog } = await session.query<{ pool_id: string; n: number }>(
    "SELECT pool_id, count(*)::int AS n FROM fundacao.runs WHERE tenant_id = $1 AND workspace_id = $2 AND state IN ('accepted', 'queued') GROUP BY pool_id", [session.tenantId, workspaceId]);
  const queuedBy = new Map(backlog.map(row => [row.pool_id, row.n]));
  const { rows: pending } = await session.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM fundacao.runs WHERE tenant_id = $1 AND state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested')", [session.tenantId]);
  // `sandbox` wheel without network: no output host is accepted (422), whatever the pool limit.
  const allowsEgress = engine.isolation !== 'sandbox';
  const withRoom = pools.find(entry => (queuedBy.get(entry.pool.ref.id) ?? 0) < entry.pool.maxQueuedRuns);
  const chosen = withRoom ?? pools[0]!;
  checkBudget(request.budget, deps.config, chosen.pool.budget, allowsEgress, profile.minMemoryBytes, profile.maxMemoryBytes);
  checkParameters(request);
  if (pending[0]!.n >= deps.config.tenantMaxPendingRuns || !withRoom) return refuse(429, 'quota_exceeded', [{ field: 'body', reason: 'denied' }]);

  // 6. Secrets that the definition states: they must exist (not revoked), be able to be deciphered (back with the key of the installation) and
  // the subject needs to be able to use them. Without catalog or without key the definition is refused here, never in execution.
  const secrets: SecretRef[] = parsed.secrets;
  const secretSizes: Array<{ id: string; bytes: number }> = [];
  for (const ref of secrets) {
    const found = deps.secrets ? await deps.secrets.lookup(session, workspaceId, ref) : null;
    if (!found) return refuse(422, 'capability_unsupported', [{ field: 'body.definition', reason: 'unsupported' }]);
    secretSizes.push({ id: ref.id, bytes: found.bytes });
    const resource: ResourceRef = { tenantId: session.tenantId, workspaceId, kind: 'secret', id: ref.id, version: ref.revision };
    if (!(await allow(resource, 'use'))) return refuse(403, 'forbidden');
  }

  // 6b. The whole job (source, parameters, secrets) needs to fit in the worker's input. Too big definition never runs (422);
  // parameters that burst the total are from the request (429). Everything before creating the run.
  const withoutParameters = estimateJobBytes({ source: parsed.source, entrypoint: parsed.entrypoint, parameters: {}, secrets: secretSizes });
  if (withoutParameters > deps.config.maxJobBytes) return refuse(422, 'capability_unsupported', [{ field: 'body.definition', reason: 'unsupported' }]);
  if (estimateJobBytes({ source: parsed.source, entrypoint: parsed.entrypoint, parameters: request.parameters, secrets: secretSizes }) > deps.config.maxJobBytes) return refuse(429, 'quota_exceeded', [{ field: 'body.parameters', reason: 'denied' }]);

  // 7. Spec mounted here. The service that sent a different spec than the server mounts is refused.
  const policyVersion = await catalogExecutionPolicyVersion(session,identity,[...request.inputs.map(i=>i.resource),...tables.value.map(o=>o.resource)],deps.policy.versionKey);
  const built = buildExecutionSpec({
    tenantId: session.tenantId, workspaceId, request, definitionDigest: executableDefinition.manifest.digest, runtimeDigest: runtime.manifest.digest,
    engineCapability: engine.dialect, principal, policyVersion, secrets, outputs: tables.value, idempotencyKey: ctx.key, now, config: deps.config,
  });
  if (options.expectSpec && !sameSpec(options.expectSpec, built.spec)) return refuse(400, 'invalid_schema', [{ field: 'body', reason: 'conflict' }]);

  // Heat only after validating all order. Can use is sufficient; does not require management.
  // Pool draining through the auto stop (it has been idle and the process has not yet come out) also wakes up: idleness has ended this request.
  // Without this, a request that arrived at the time of the auto stop received 409 invalid_transition (alerta scheduled, SQL editor, job).
  if(dormantPool(chosen.pool)){
    try { await validateComputeSize(deps,session,workspaceId,chosen.pool.ref.id,computeInput(chosen),engine.dialect,true); }
    catch(error){
      if(error instanceof Refusal){
        // DAT-153: the quota is reserve, not use. Pools of other already idle engines (no runs, no minimum process) start draining now.
        // Never play pool with running in progress or with minimal process. DAT-366: if their place is enough, run gets in line and pool stays in `starting` until
        // the dispatcher removes idle executors (seconds). Refusing here would undo the drainage along with the transaction, and 429 would repeat itself forever.
        if(error.status!==429)return {ok:false,refusal:error};
        await drainIdlePools(session,workspaceId,chosen.pool.ref.id);
        try{await validateComputeSize(deps,session,workspaceId,chosen.pool.ref.id,computeInput(chosen),engine.dialect,true,true);}
        catch(full){if(full instanceof Refusal)return {ok:false,refusal:full};throw full;}
      }else throw error;
    }
    await session.query("UPDATE fundacao.compute_pools SET state='starting',started_at=$4,stopped_reason=NULL,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND (state='stopped' OR state='draining' AND stopped_reason='auto_stop')",[session.tenantId,workspaceId,chosen.pool.ref.id,now]);
    await record(session,{principal,operation:'compute_pool.auto_start',resource:chosen.pool.ref,decision:'allowed',policyVersion,requestId:ctx.requestId,payload:{state:'starting'}});
  }

  // 8. Run: `accepted` and, in the same transaction, `queued`. No attempt or lease until a worker withdraws.
  const runId = uid();
  const traceId = ctx.traceId ?? uid();
  const { rows } = await session.query<RunRow>(
    `INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id, state, engine_id, pool_id, subject_id, spec, spec_digest, request_id, trace_id, created_at, updated_at,definition_ref)
     VALUES ($1, $2, $3, 'accepted', $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $11,$12::jsonb) RETURNING ${runColumns}`,
    [session.tenantId, workspaceId, runId, engine.ref.id, chosen.pool.ref.id, principal.subjectId, JSON.stringify(built.spec), built.specDigest, ctx.requestId, traceId, now,JSON.stringify({...definition.manifest.ref,kind:definition.manifest.kind})]);
  await emit(session, rows[0]!, ctx.requestId);
  const queued = await transitionRun(session, now, rows[0]!, 'queued', ctx.requestId, { queuedAt: now });
  await storeReceipt(session, principal.subjectId, options.operation, ctx.key, payloadDigest, { runId, result: runRef(session.tenantId, queued) }, now, deps.config.idempotencyHours);
  await record(session, {
    principal, operation: options.operation, resource: { kind: 'run', id: runId }, decision: 'allowed', policyVersion, requestId: ctx.requestId, traceId,
    payload: { runId, specDigest: built.specDigest, engineId: engine.ref.id, poolId: chosen.pool.ref.id, secrets: secrets.length, inputs: request.inputs.length, outputs: tables.value.length },
  });
  return accept({ run: toRun(session.tenantId, queued, []), replay: false });
}

function stripServerOwned(spec: ExecutionSpec): Omit<ExecutionSpec, 'ref' | 'retention'> {
  const { ref: _ref, retention: _retention, ...rest } = spec;
  return rest;
}

/** Maintenance of separate capacity from the writings of those who prepare a
 * run. The caller can reverse his savepoint and confirm only drainage before responding to refusal. */
export async function requestCapacity(deps:Deps,session:TenantSession,identity:ResolvedIdentity,runtime:ResourceRef,ctx:RequestContext):Promise<void>{
  if(runtime.kind!=='runtime'||!sameScope(runtime,identity))return;
  await lockTenant(session,'admission');await lockTenant(session,'claim');
  const ws=identity.principal.workspaceId,artifact=await getArtifact(session,ws,'runtime',runtime.id,runtime.version);
  if(!artifact||artifact.manifest.state!=='published')return;
  const found=await findEngineByRuntimeDigest(session,ws,artifact.manifest.digest);if(!found)return;
  for(const candidate of await listReadyPools(session,ws,found.engine.ref.id,deps.now(),true)){
    if(candidate.pool.state!=='stopped'||!await authorize(deps,session,identity,candidate.pool.ref,'read',ctx)||!await authorize(deps,session,identity,candidate.pool.ref,'execute',ctx))continue;
    const p=candidate.pool,input={engineId:found.engine.ref.id,name:p.name??p.ref.id,profile:p.budget,maxConcurrentRuns:p.maxConcurrentRuns,maxQueuedRuns:p.maxQueuedRuns,autoStopMinutes:p.autoStopMinutes??0};
    try{await validateComputeSize(deps,session,ws,p.ref.id,input,found.engine.dialect,true);}
    catch(error){if(!(error instanceof Refusal))throw error;if(error.status===422)continue;if(error.status===429){await drainIdlePools(session,ws,p.ref.id);await record(session,{principal:identity.principal,operation:'compute_pool.capacity_requested',resource:p.ref,decision:'allowed',policyVersion:NO_POLICY,requestId:ctx.requestId,payload:{state:'draining_idle'}});} }
    return;
  }
}
export async function drainIdlePools(session:TenantSession,workspaceId:string,poolId:string):Promise<number>{
  const {rowCount}=await session.query(`UPDATE fundacao.compute_pools p SET state='draining',stopped_reason='auto_stop',revision=revision+1
    WHERE p.tenant_id=$1 AND p.state='ready' AND p.deleted_at IS NULL AND (coalesce(p.min_processes,0)=0 OR (p.pool_id='${reservePoolId}' AND ${installerManagedSql})) AND NOT(p.workspace_id=$2 AND p.pool_id=$3)
      AND NOT EXISTS(SELECT 1 FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id AND r.state NOT IN ('succeeded','failed','canceled','expired'))`,[session.tenantId,workspaceId,poolId]);
  return rowCount??0;
}
