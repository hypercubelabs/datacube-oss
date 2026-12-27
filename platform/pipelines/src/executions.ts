import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import { isValid, digest, uid } from '@datacube/contracts-ts';
import type { PipelineAdvanceRequest, PipelineExecution, PipelineStartRequest, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { accept, refuse, executionIdentity } from '@datacube/runs';
import type { Outcome } from '@datacube/runs';
import { invalid, resolveInputs, topological } from './dag.ts';
import { audit, executable, pipelineAccess, pipelineOwnerIdentity } from './runtime.ts';
import type { Context, Runtime } from './runtime.ts';
import { executionColumns, executionView, loadExecution, loadVersion, versionNumber } from './store.ts';
import type { ExecutionRow, StepLink, VersionRow } from './store.ts';
import { requireRevision } from './versions.ts';

/** An advance schedule at most one step. Competing calls use FOR UPDATE of the invocation.
 * Reconciliar/retomar never invents success: only CommitReceipt of the Foundation solves bindings.
 */
async function progress(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, execution: ExecutionRow, version: VersionRow, retryFailed: boolean, ctx: Context): Promise<Outcome<void>> {
  if(execution.stop_requested)return refuse(409,'invalid_transition');
  ctx={...ctx,computePoolId:execution.compute_pool_id??undefined};
  const latest = new Map<string, StepLink>();
  for (const link of execution.steps) latest.set(link.stepId, link);
  const outputs = new Map<string, SnapshotRef[]>();
  const completed = new Set<string>();
  for (const step of topological(version.definition.steps)) {
    const link = latest.get(step.id);
    if (link) {
      // Run authorization is reassessed even in resumption; estado/recibo only comes from the Foundation.
      const found = await rt.runs.getRun(session, identity, link.run.id, ctx);
      if (!found.ok) return found;
      const run = found.value;
      if (run.state === 'succeeded') {
        if (!run.receipt || run.receipt.runId !== run.ref.id || run.receipt.outputs.length !== 1) return refuse(409, 'invalid_transition');
        if (link.receiptId !== null && link.receiptId !== run.receipt.id) return refuse(409, 'invalid_transition');
        link.receiptId = run.receipt.id;
        outputs.set(step.id, run.receipt.outputs);
        completed.add(step.id);
        continue;
      }
      if (!['failed', 'canceled', 'expired'].includes(run.state)) {
        execution.state = 'running';
        return accept(undefined);
      }
      if (!retryFailed) {
        execution.state = 'failed'; execution.failure_code=run.failure?.code??null;
        return accept(undefined);
      }
    }
    if (!step.dependsOn.every(id => completed.has(id))) return refuse(409, 'invalid_transition');
    if (execution.steps.length >= 1000) return refuse(429, 'quota_exceeded');
    const submission = (link?.submission ?? 0) + 1;
    const inputs = resolveInputs(step, outputs);
    // F1 revalidates politics, snapshots, artifacts, runtime, budget, exit and base of CAS.
    const submitted = await rt.runs.submit(session, identity, {
      definition: step.definition, runtime: step.runtime ?? version.definition.runtime,
      inputs, parameters: execution.request.parameters, budget: execution.request.budget,
    }, { ...ctx, key: `pipeline-${digest({ id: execution.execution_id, step: step.id, submission }).slice(7)}` });
    if (!submitted.ok) return submitted;
    execution.steps.push({ stepId: step.id, run: submitted.value.run.ref, receiptId: null, submission });
    execution.state = 'running';
    return accept(undefined);
  }
  execution.state = 'succeeded';
  return accept(undefined);
}

export async function start(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, pipelineId: string, value: unknown, expected: number, key: string, ctx: Context): Promise<Outcome<PipelineExecution>> {
  if (!isValid('PipelineStartRequest', value)) throw invalid('body');
  const body = value as PipelineStartRequest;
  const number = versionNumber(body.version);
  if (number === null) return refuse(404, 'not_found');
  const ws = identity.principal.workspaceId;
  const decision = await pipelineAccess(rt, session, identity, pipelineId, 'execute', ctx);
  if (!decision.ok) return decision;
  const payload = digest({ ws, pipelineId, body, expected, ...(ctx.computePoolId?{computePoolId:ctx.computePoolId}:{}) });
  const operation = 'pipeline.start';
  const replay = await beginIdempotent<PipelineExecution>(session, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return accept(replay.replay);
  const version = await loadVersion(session, ws, pipelineId, number);
  if (!version) return refuse(404, 'not_found');
  requireRevision(version.revision, expected);
  if (version.state !== 'published') return refuse(409, 'invalid_transition');
  const executor=await pipelineOwnerIdentity(rt,session,identity,pipelineId);
  if(!executor)return refuse(404,'not_found');
  const ready = await executable(rt, session, executor, version.definition, ctx);
  if (!ready.ok) return ready;
  if(!ctx.computePoolId)await rt.runs.requireServerless(session,executor,'automated',ctx);
  const asset=await rt.catalog.getAsset(session,identity,pipelineId,ctx);
  if(asset instanceof Denied)return {ok:false,refusal:asset.refusal};
  const row: ExecutionRow = { execution_id: uid(), pipeline_id: pipelineId, version_no: number, subject_id: identity.principal.subjectId, run_as:executor.principal, compute_pool_id:ctx.computePoolId??null, stop_requested:false, request: body, steps: [], state: 'running', revision: 1, created_at: rt.now() };
  const advanced = await progress(rt, session, executor, row, version, false, ctx);
  if (!advanced.ok) return advanced;
  await session.query(`INSERT INTO transformacao.pipeline_executions
    (tenant_id, workspace_id, execution_id, pipeline_id, version_no, subject_id, request, steps, state, created_at,run_as,compute_pool_id,launch_trigger,failure_code,display_name)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [session.tenantId, ws, row.execution_id, pipelineId, number, row.subject_id, JSON.stringify(body), JSON.stringify(row.steps), row.state, row.created_at,JSON.stringify(row.run_as),row.compute_pool_id,ctx.launchTrigger??null,row.failure_code??null,asset.name]);
  const result = executionView(session, ws, row, version);
  await audit(rt, session, identity, pipelineId, operation, decision.value.policyVersion, ctx, { executionId: row.execution_id, version: number });
  await finishIdempotent(session, identity.principal.subjectId, operation, key, payload, result);
  return accept(result);
}

export async function advance(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, value: unknown, expected: number, key: string, ctx: Context): Promise<Outcome<PipelineExecution>> {
  if (!isValid('PipelineAdvanceRequest', value)) throw invalid('body');
  const body = value as PipelineAdvanceRequest;
  const ws = identity.principal.workspaceId;
  // Fixed order: idempotency before the execution line (avoids deadlock between replays).
  const payload = digest({ ws, id, body, expected });
  const operation = 'pipeline.advance';
  // Read before replay to revalidate author and policy, without giving old response to revoked subject.
  const initial = await loadExecution(session, ws, id);
  if (!initial) return refuse(404, 'not_found');
  const decision = await pipelineAccess(rt, session, identity, initial.pipeline_id, 'execute', ctx);
  if (!decision.ok) return decision;
  const replay = await beginIdempotent<PipelineExecution>(session, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return accept(replay.replay);
  const row = await loadExecution(session, ws, id, true);
  if (!row) return refuse(404, 'not_found');
  if(row.stop_requested)return refuse(409,'invalid_transition');
  requireRevision(row.revision, expected);
  const version = await loadVersion(session, ws, row.pipeline_id, row.version_no);
  if (!version || version.state !== 'published') return refuse(404, 'not_found');
  // Revalidate the definition and all fixed snapshots before scheduling a new step.
  const executor=row.run_as?await executionIdentity(session,{...row.run_as,sessionExpiresAt:new Date(rt.now().getTime()+300000).toISOString()},{refreshPrincipal:true}):null;
  if(!executor)return refuse(404,'not_found');
  const ready = await executable(rt, session, executor, version.definition, ctx);
  if (!ready.ok) return ready;
  const advanced = await progress(rt, session, executor, row, version, body.retryFailed, ctx);
  if (!advanced.ok) return advanced;
  const { rows } = await session.query<ExecutionRow>(`UPDATE transformacao.pipeline_executions SET steps = $4, state = $5, revision = revision + 1, failure_code=$6
    WHERE tenant_id = $1 AND workspace_id = $2 AND execution_id = $3 RETURNING ${executionColumns}`, [session.tenantId, ws, id, JSON.stringify(row.steps), row.state,row.failure_code??null]);
  const result = executionView(session, ws, rows[0]!, version);
  await audit(rt, session, identity, row.pipeline_id, operation, decision.value.policyVersion, ctx, { executionId: id, state: result.state, links: result.steps.length });
  await finishIdempotent(session, identity.principal.subjectId, operation, key, payload, result);
  return accept(result);
}

export async function readExecution(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context): Promise<Outcome<PipelineExecution>> {
  const ws = identity.principal.workspaceId;
  const row = await loadExecution(session, ws, id);
  if (!row) return refuse(404, 'not_found');
  const decision = await pipelineAccess(rt, session, identity, row.pipeline_id, 'read', ctx);
  if (!decision.ok) return decision;
  const version = await loadVersion(session, ws, row.pipeline_id, row.version_no);
  return version ? accept(executionView(session, ws, row, version)) : refuse(404, 'not_found');
}
