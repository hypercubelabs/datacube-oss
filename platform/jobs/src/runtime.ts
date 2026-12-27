import { resolveTaskTarget } from './task-executors.ts';
import { NO_POLICY, record } from '@datacube/audit';
import type { CatalogService } from '@datacube/catalog';
import type { NotebooksService } from '@datacube/notebooks';
import { Denied } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest, JobGitSource, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { PipelinesService } from '@datacube/pipelines';
import type { DecideOptions } from '@datacube/policy';
import { decide, isItemAdmin } from '@datacube/policy';
import type { QueriesService } from '@datacube/queries';
import { executionIdentity } from '@datacube/runs';
import type { RequestContext, RunsService } from '@datacube/runs';
import type { JobRow } from './store.ts';

export interface JobNotifications {
  check(s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context):Promise<void>;
  enqueue(s:TenantSession,i:ResolvedIdentity,destinationId:string,jobId:string,runId:string,event:string,key:string,ctx:Context):Promise<{id:string}>;
  /** R2A (SQL-05): e-mails from the job by SMTP from a e-mail destination that the person can use. checkMail refuses (422, with motive) when there is none. */
  checkMail?(s:TenantSession,i:ResolvedIdentity,ctx:Context):Promise<void>;
  mail?(s:TenantSession,i:ResolvedIdentity,to:string[],jobId:string,runId:string,event:string,key:string,ctx:Context):Promise<{id:string}>;
}
/** Volumes owner port for the file arrival trigger (composed of API). */
export interface JobVolumes { arrival(s:TenantSession,i:ResolvedIdentity,url:string):Promise<{newest:Date|null}> }
/**
 * * Git folder port (composed of API) for the notebook task with code in the provider (DAT-248, JOB-07; the reference product "Git provider"):
 * search for the repository file in the fixed commit (or fix the reference commit once per execution) with the Git credentials of
 * those who run and return the ephemeral notebook version that guards this code. The commit returns to all execution tasks using the same.
 */
export interface JobGitCheckout {
  notebook(s:TenantSession,i:ResolvedIdentity,input:{jobId:string;runId:string;taskId:string;source:JobGitSource;path:string;commit:string|null},c:Context):Promise<{ref:ResourceRef;commit:string}>;
}
export interface JobsOptions { git?:JobGitCheckout; volumes?:JobVolumes; catalog?:CatalogService; notebooks?:NotebooksService; notifications?:JobNotifications; policy: DecideOptions; queries: QueriesService; pipelines: PipelinesService; runs: RunsService; now?: () => Date }
export type Runtime = JobsOptions & { now: () => Date };
export type Context = RequestContext;
/** Only the audit is allocated; it is never used to authorize an execution. */
export function jobActor(session: TenantSession, job: JobRow, now: Date): ResolvedIdentity {
  return { principal: { tenantId: session.tenantId, workspaceId: job.workspace_id, subjectId: job.owner_subject_id, subjectKind: job.owner_kind,
    purpose: job.purpose, groups: [], sessionExpiresAt: now.toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: '0'.repeat(64), expiresAt: 0 } };
}
export const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
export function revision(actual: number, expected: number): void {
  if (actual !== expected) throw new Refusal(409, 'revision_conflict');
}
export async function audit(session: TenantSession, identity: ResolvedIdentity, id: string, operation: string, ctx: Context, payload: object, allowed = true): Promise<void> {
  await record(session, { principal: identity.principal, operation, resource: { kind: 'job', id }, decision: allowed ? 'allowed' : 'denied', policyVersion: NO_POLICY, requestId: ctx.requestId, payload });
}
/** Jobs is private to the owner. Targets remain subject to the policies of their services. */
export function owns(identity: ResolvedIdentity, row: JobRow | null): boolean {
  return !!row && !identity.delegate && row.workspace_id === identity.principal.workspaceId && row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind;
}
/** Same policy of shared permissions; no implicit concession on the data of tasks. */
export async function jobAccess(s:TenantSession,i:ResolvedIdentity,row:JobRow|null,operation:string,policy?:DecideOptions):Promise<boolean>{
  if(!row||i.delegate||i.principal.tenantId!==s.tenantId||row.workspace_id!==i.principal.workspaceId)return false;
  if(owns(i,row)||await isItemAdmin(s,i,'job'))return true;
  if(!policy)return false;
  const d=await decide(s,i,{resource:{tenantId:s.tenantId,workspaceId:row.workspace_id,kind:'job',id:row.job_id,version:String(row.revision)},operation,purpose:i.principal.purpose},policy);
  return d.allow&&d.rowFilterDigest===null;
}
export function scoped(session: TenantSession, identity: ResolvedIdentity, target: ResourceRef): void {
  if (target.tenantId !== session.tenantId || target.workspaceId !== identity.principal.workspaceId) throw new Refusal(404, 'not_found');
}
export async function validateTargets(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, body: JobCreateRequest, ctx: Context): Promise<Refusal | null> {
  if (new Set(body.tasks.map(task => task.id)).size !== body.tasks.length) throw invalid('tasks.id');
  for (const task of body.tasks) {
    // Code in Git (JOB-07): the provider is only consulted at the beginning of each execution, as in the reference.
    if (task.kind === 'notebook' && task.notebook.source === 'GIT') continue;
    try {
      const target = await resolveTaskTarget(rt, session, identity, task, ctx);
      // The choice of the warehouse is on admission. Explicit UDFs and runtimes keep the pin.
      const followsWarehouse = body.compute?.kind === 'pool' && task.kind === 'query' &&
        target.runtime?.name === 'duckdb' && target.runtime.version === '1';
      if (!task.runtime && target.runtime && !followsWarehouse) task.runtime = target.runtime;
    }
    catch(error) {
      if (!(error instanceof Refusal)) throw error;
      // It does not exist and cannot read they respond equally; the phrase names only the task, which is in the request itself.
      if (error.status === 404 && !error.extras?.message) return new Refusal(404, error.code, error.details, { ...error.extras, message: `The task "${task.id}" uses an item that does not exist or that you cannot read.` });
      return error;
    }
  }
  return null;
}
/** No persisted tokens: the owner comes from the line created by the session; grupos/membership are reread at each advance. */
export async function ownerIdentity(rt: Runtime, session: TenantSession, row: JobRow): Promise<ResolvedIdentity | null> {
  return executionIdentity(session, { tenantId: session.tenantId, workspaceId: row.workspace_id, subjectId: row.owner_subject_id,
    subjectKind: row.owner_kind, purpose: row.purpose, groups: [], sessionExpiresAt: new Date(rt.now().getTime() + 300_000).toISOString() }, { refreshPrincipal: true });
}
