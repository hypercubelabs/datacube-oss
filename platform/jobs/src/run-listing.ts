import type { WorkflowRun } from '@datacube/contracts-ts';
import { assertValid } from '@datacube/contracts-ts';
import { searchWorkspacePrincipals } from '@datacube/identity';
import { listingArgs, listingWhere } from '@datacube/runs';
import type { RunListingSource } from '@datacube/runs';
import type { Runtime } from './runtime.ts';
import { audit, jobAccess } from './runtime.ts';
import { loadJob, runColumns, runView } from './store.ts';
import type { RunRow } from './store.ts';

export function jobRunListing(rt: Runtime): RunListingSource {
  const source: RunListingSource = {
    kind:'job-run',
    async scan(s,i,after,window,limit,c) {
      const rows=(await s.query<{run_id:string;created_at:Date}>(`SELECT run_id,created_at FROM jobs.job_runs WHERE ${listingWhere('run_id','job-run')}`,listingArgs(s,i,after,window,limit))).rows;
      return rows.map(r=>({position:{at:r.created_at.toISOString(),id:r.run_id,kind:source.kind},read:()=>source.get(s,i,r.run_id,c)}));
    },
    async get(s,i,id,c) {
      const row=(await s.query<RunRow>(`SELECT ${runColumns} FROM jobs.job_runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3`,[s.tenantId,i.principal.workspaceId,id])).rows[0];
      if(!row)return null;
      const job=await loadJob(s,i.principal.workspaceId,row.job_id);
      if(!job||job.tombstoned_at||!await jobAccess(s,i,job,'read',rt.policy)){await audit(s,i,row.job_id,'job.run.read',c,{runId:id},false);return null;}
      const run=runView(s,row);
      const directory=await searchWorkspacePrincipals(s,i.principal.workspaceId,run.runAs!);
      await audit(s,i,row.job_id,'job.run.read',c,{runId:id});
      return assertValid<WorkflowRun>('WorkflowRun',{
        ref:run.ref,type:'job',name:row.definition.name,jobId:row.job_id,state:run.state,
        runAs:run.runAs??null,runAsName:directory.items.find(p=>p.id===run.runAs)?.displayName??null,
        trigger:run.trigger==='cron'||run.trigger==='periodic'?'scheduled':run.trigger,createdAt:run.createdAt,startedAt:run.startedAt??null,finishedAt:run.finishedAt,
        errorCode:run.failureCode,parameters:run.parameters??{},revision:job.revision,repairCount:run.repairCount??0,
        attemptIds:[],activeAttemptId:null,tasks:run.tasks,canCancel:['running','queued'].includes(run.state)&&await jobAccess(s,i,job,'execute',rt.policy),
      });
    },
  };
  return source;
}
