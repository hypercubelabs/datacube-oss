// Internal dispatcher doors for Functions (DAT-120), without HTTP route. Run and attempt come from dispatcher, never from the public body.
//   - sink: confers identity, spec digest, run and live attempt and envelope within budget; guard the exit by attempt.
//   - publisher: no commit, the policy still needs to allow `execute` (repeal goes here too) and the digest saved must be what the commit has validated.
import { Refusal, digest } from '@datacube/contracts-ts';
import type { ExecutionSpec } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { executionIdentity } from '@datacube/runs';
import type { CommitPublisher, RunsService } from '@datacube/runs';
import { envelope,argumentsParameter } from './model.ts';
import {executionColumns,resolveFunctionArguments,runOwnerIdentity} from './service.ts';
import type { OntologyService } from '@datacube/ontology';
import type { ExecutionRow, StoredOutput } from './service.ts';

export interface FunctionScope { tenantId: string; workspaceId: string; runId: string; attemptId: string }
export class FunctionResultRejected extends Error {}
async function find(s: TenantSession, workspaceId: string, runId: string): Promise<ExecutionRow | null> {
  return (await s.query<ExecutionRow>(`SELECT ${executionColumns} FROM ontologia.function_executions WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`, [s.tenantId, workspaceId, runId])).rows[0] ?? null;
}

/** The worker receives only current readings. No property is persisted in the spec. */
export function createFunctionParameters(options:{db:Database;subject:string;ontology:OntologyService;policy:DecideOptions}){
 return async(scope:FunctionScope,spec:ExecutionSpec)=>options.db.withTenant(scope.tenantId,async s=>{
  const e=await find(s,scope.workspaceId,scope.runId);
  if(!e||!e.parameters||!e.arguments||e.spec_digest!==digest(spec))throw new Refusal(404,'not_found');
  const i=await executionIdentity(s,spec.principal,{refreshPrincipal:true});
  if(!i||e.subject_id!==i.principal.subjectId||!await mayExecute(s,i,e,options.policy,'fn-prepare'))throw new Refusal(403,'policy_revoked');
  const value=await resolveFunctionArguments(options.ontology,s,i,e.parameters,e.arguments,{requestId:'fn-prepare'});
  const objects = new Set<string>();
  const count = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.objectId === 'string') objects.add(o.objectId);
    for (const child of Object.values(o)) count(child);
  };
  count(JSON.parse(value));
  await s.query("UPDATE ontologia.function_executions SET document=jsonb_set(document,'{usage,objectsRead}',to_jsonb($4::int)) WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3", [s.tenantId, scope.workspaceId, e.execution_id, objects.size]);
  if(Buffer.byteLength(value)>spec.budget.inputBytes)throw new Refusal(429,'quota_exceeded');
  await s.query('UPDATE ontologia.function_executions SET preparations=preparations||jsonb_build_object($4::text,$5::text) WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3',[s.tenantId,scope.workspaceId,e.execution_id,scope.attemptId,digest(value)]);
  return {[argumentsParameter]:{type:'string' as const,value}};
 },{subject:options.subject});
}
async function mayExecute(s: TenantSession, i: ResolvedIdentity, e: ExecutionRow, policy: DecideOptions, requestId: string): Promise<boolean> {
  // Draft testing requires writing; call, execute. Same rule of admission, decided again.
  const operation = e.mode === 'test' ? 'write' : 'execute';
  const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'function', id: e.function_id, version: '1' }, operation, purpose: i.principal.purpose }, { requestId }, policy);
  return decision.allow;
}

export function createFunctionResultSink(options: { db: Database; subject: string; runs: RunsService; now?: () => Date }) {
  return { async accept(scope: FunctionScope, spec: ExecutionSpec, value: unknown): Promise<void> {
    await options.db.withTenant(scope.tenantId, async s => {
      const found = await find(s, scope.workspaceId, scope.runId);
      if (!found) return;
      const i = await executionIdentity(s, spec.principal, { refreshPrincipal: true });
      if (!i || spec.ref.tenantId !== scope.tenantId || spec.ref.workspaceId !== scope.workspaceId || spec.principal.workspaceId !== scope.workspaceId || found.subject_id !== i.principal.subjectId || found.spec_digest !== digest(spec)) throw new FunctionResultRejected();
      const r = await options.runs.getRun(s, runOwnerIdentity(i), scope.runId, { requestId: 'fn-sink-run' });
      const a = await options.runs.getAttempt(s, runOwnerIdentity(i), scope.runId, scope.attemptId, { requestId: 'fn-sink-attempt' });
      if (!r.ok || !a.ok || r.value.state !== 'running' || r.value.activeAttemptId !== scope.attemptId || r.value.specDigest !== found.spec_digest || a.value.state !== 'running' || Date.parse(a.value.lease.expiresAt) <= (options.now?.() ?? new Date()).getTime()) throw new FunctionResultRejected();
      let payload;
      try { payload = envelope(value, spec.budget.outputBytes); } catch { throw new FunctionResultRejected(); }
      const stored: StoredOutput = { runId: scope.runId, fencingToken: a.value.lease.fencingToken, digest: digest(payload), payload };
      const existing = found.outputs[scope.attemptId];
      if (existing) {
        if (existing.digest !== stored.digest || existing.fencingToken !== stored.fencingToken) throw new FunctionResultRejected();
        return;
      }
      await s.query("UPDATE ontologia.function_executions SET outputs = outputs || jsonb_build_object($4::text, $5::jsonb) WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3", [s.tenantId, scope.workspaceId, found.execution_id, scope.attemptId, JSON.stringify(stored)]);
    }, { subject: options.subject });
  } };
}

/** Checks the exit saved by sink in the commit transaction. The receipt connects the output to the winning attempt. */
export function createFunctionPublisher(base: CommitPublisher, policy: DecideOptions, ontology:OntologyService): CommitPublisher {
  return { ...base, async publish(s, input) {
    const published = await base.publish(s, input);
    const found = await find(s, input.run.workspace_id, input.run.run_id);
    if (!found) return published;
    const i = await executionIdentity(s, input.run.spec.principal, { refreshPrincipal: true });
    if (!i || !found.parameters || !found.arguments || found.subject_id !== i.principal.subjectId || found.spec_digest !== digest(input.run.spec) || !await mayExecute(s, i, found, policy, input.requestId)) throw new Refusal(403, 'policy_revoked');
    const current=await resolveFunctionArguments(ontology,s,i,found.parameters,found.arguments,{requestId:input.requestId});
    if(found.preparations[input.attempt.attempt_id]!==digest(current))throw new Refusal(403,'policy_revoked');
    const out = found.outputs[input.attempt.attempt_id];
    if (!out || out.runId !== input.run.run_id || out.digest !== input.commit.validatedOutputDigest || out.fencingToken !== input.commit.fencingToken) throw new Refusal(403, 'forbidden');
    return { ...published, outputChecksums: [out.digest] };
  } };
}
