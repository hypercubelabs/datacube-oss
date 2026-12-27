import { Denied } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { ExecutionSpec, NotebookAutologRecord, ResourceRef } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import { executionIdentity } from '@datacube/runs';
import type { CommitPublisher, RunsService } from '@datacube/runs';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspaceOption } from '../../settings/src/service.ts';
import { envelope, refOf } from './model.ts';
import type { ExecutionRow, NotebooksService } from './service.ts';

export interface NotebookScope { tenantId: string; workspaceId: string; runId: string; attemptId: string }
export class NotebookResultRejected extends Error {}
async function find(s: TenantSession, workspaceId: string, runId: string): Promise<ExecutionRow | null> {
  return (await s.query<ExecutionRow>('SELECT notebook_id,execution_id,subject_id,revision,document,plan FROM transformacao.notebook_executions WHERE tenant_id=$1 AND workspace_id=$2 AND plan @> $3::jsonb', [s.tenantId, workspaceId, JSON.stringify([{ runId }])])).rows[0] ?? null;
}
/** Internal door, no HTTP route, run and attempt come from the dispatcher, never from the public body. */
export function createNotebookResultSink(options: { db: Database; subject: string; runs: RunsService; service: NotebooksService; now?: () => Date }) {
  return { async accept(scope: NotebookScope, spec: ExecutionSpec, value: unknown): Promise<void> {
    await options.db.withTenant(scope.tenantId, async s => {
      const found = await find(s, scope.workspaceId, scope.runId);
      if (!found) return;
      const p = found.plan.find(p => p.runId === scope.runId)!;
      if (p.language !== 'python') return; // SQL is published exclusively by the owner Queries.
      const i = await executionIdentity(s, spec.principal, { refreshPrincipal: true });
      if (!i || spec.ref.tenantId !== scope.tenantId || spec.ref.workspaceId !== scope.workspaceId || spec.principal.workspaceId !== scope.workspaceId || found.subject_id !== i.principal.subjectId || p.definitionDigest !== spec.definitionDigest || p.specDigest !== digest(spec)) throw new NotebookResultRejected();
      if (await options.service.loadExecution(s, i, found.notebook_id, found.execution_id, { requestId: `nb-sink-${scope.attemptId}` }) instanceof Denied) throw new NotebookResultRejected();
      const r = await options.runs.getRun(s, i, scope.runId, { requestId: 'nb-sink-run' });
      const a = await options.runs.getAttempt(s, i, scope.runId, scope.attemptId, { requestId: 'nb-sink-attempt' });
      if (!r.ok || !a.ok || r.value.state !== 'running' || r.value.activeAttemptId !== scope.attemptId || r.value.specDigest !== p.specDigest || a.value.state !== 'running' || Date.parse(a.value.lease.expiresAt) <= (options.now?.() ?? new Date()).getTime()) throw new NotebookResultRejected();
      let payload;
      try { payload = envelope(value, { figures: true,autolog:p.autolog }); } catch { throw new NotebookResultRejected(); }
      const hash = digest(payload);
      const existing = (await s.query<{ result_digest: string; fencing_token: string }>('SELECT result_digest,fencing_token FROM transformacao.notebook_outputs WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND cell_id=$4 AND attempt_id=$5', [s.tenantId, scope.workspaceId, found.execution_id, p.cellId, scope.attemptId])).rows[0];
      if (existing) {
        if (existing.result_digest !== hash || Number(existing.fencing_token) !== a.value.lease.fencingToken) throw new NotebookResultRejected();
        return;
      }
      await s.query('INSERT INTO transformacao.notebook_outputs (tenant_id,workspace_id,execution_id,cell_id,run_id,attempt_id,fencing_token,result_digest,payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)', [s.tenantId, scope.workspaceId, found.execution_id, p.cellId, scope.runId, scope.attemptId, a.value.lease.fencingToken, hash, JSON.stringify(payload)]);
    }, { subject: options.subject });
  } };
}
/** Checks the digest stored in the sink within the commit transaction. The receipt links the output to the winning attempt. */
type Autolog = (s:TenantSession,i:ResolvedIdentity,source:{notebook:ResourceRef;execution:ResourceRef;cellId:string;observedAt:string;training:NotebookAutologRecord[]},requestId:string)=>Promise<void>;
export function createNotebookPublisher(base: CommitPublisher, service: () => NotebooksService): CommitPublisher {
  return { ...base, async publish(s, input) {
    const published = await base.publish(s, input);
    const found = await find(s, input.run.workspace_id, input.run.run_id);
    if (!found) return published;
    const p = found.plan.find(p => p.runId === input.run.run_id)!;
    if (p.language !== 'python') return published;
    const i = await executionIdentity(s, input.run.spec.principal, { refreshPrincipal: true });
    if (!i || found.subject_id !== i.principal.subjectId || p.specDigest !== digest(input.run.spec) || await service().loadExecution(s, i, found.notebook_id, found.execution_id, { requestId: input.requestId }) instanceof Denied) throw new Refusal(403, 'policy_revoked');
    const out = (await s.query<{ result_digest: string; fencing_token: string; training:NotebookAutologRecord[]|null }>("SELECT result_digest,fencing_token,payload->'training' AS training FROM transformacao.notebook_outputs WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND cell_id=$4 AND run_id=$5 AND attempt_id=$6", [s.tenantId, input.run.workspace_id, found.execution_id, p.cellId, input.run.run_id, input.attempt.attempt_id])).rows[0];
    if (!out || out.result_digest !== input.commit.validatedOutputDigest || Number(out.fencing_token) !== input.commit.fencingToken) throw new Refusal(403, 'forbidden');
    if(p.autolog&&out.training?.length&&await workspaceOption(s,input.run.workspace_id,'mlAutologging'))
      await s.query('UPDATE transformacao.notebook_outputs SET autolog_pending=true WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND cell_id=$4 AND attempt_id=$5',
       [s.tenantId,input.run.workspace_id,found.execution_id,p.cellId,input.attempt.attempt_id]);
    return { ...published, outputChecksums: [out.result_digest] };
  } };
}

export async function drainNotebookAutolog(s:TenantSession,service:NotebooksService,autolog:Autolog,requestId:string){
 const lock=await s.query<{acquired:boolean}>('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['notebook-autolog:'+s.tenantId]);
 if(!lock.rows[0]?.acquired)return;
 const pending=await s.query<{workspace_id:string;execution_id:string;cell_id:string;attempt_id:string;run_id:string;subject_id:string;notebook_id:string;document:ExecutionRow['document'];training:NotebookAutologRecord[]|null;spec:ExecutionSpec}>(`
  SELECT o.workspace_id,o.execution_id,o.cell_id,o.attempt_id,o.run_id,e.subject_id,e.notebook_id,e.document,o.payload->'training' AS training,r.spec
  FROM transformacao.notebook_outputs o
  JOIN transformacao.notebook_executions e USING(tenant_id,workspace_id,execution_id)
  JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id)
  WHERE o.tenant_id=$1 AND o.autolog_pending AND r.state='succeeded'
   AND r.receipt->>'attemptId'=o.attempt_id
  ORDER BY o.workspace_id,o.execution_id,o.cell_id,o.attempt_id LIMIT 16`,[s.tenantId]);
 for(const row of pending.rows){
  const i=await executionIdentity(s,row.spec.principal,{refreshPrincipal:true});
  if(i&&i.principal.subjectId===row.subject_id&&row.training?.length&&await workspaceOption(s,row.workspace_id,'mlAutologging')
   &&!(await service.loadExecution(s,i,row.notebook_id,row.execution_id,{requestId}) instanceof Denied)){
   await s.query('SAVEPOINT notebook_autolog');
   try{
    await autolog(s,i,{notebook:row.document.notebook,execution:refOf(s.tenantId,row.workspace_id,'run',row.run_id,'current'),
     cellId:row.cell_id,observedAt:row.document.createdAt,training:row.training},requestId);
   }catch(error){
    if(!(error instanceof Refusal)||error.status===503||error.status===429)throw error;
    await s.query('ROLLBACK TO SAVEPOINT notebook_autolog');
   }
   await s.query('RELEASE SAVEPOINT notebook_autolog');
  }
  await s.query('UPDATE transformacao.notebook_outputs SET autolog_pending=false WHERE tenant_id=$1 AND workspace_id=$2 AND execution_id=$3 AND cell_id=$4 AND attempt_id=$5',
   [s.tenantId,row.workspace_id,row.execution_id,row.cell_id,row.attempt_id]);
 }
}
