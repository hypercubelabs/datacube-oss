import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {privateScope,missing,ref,terminal} from './evaluations-types.ts';
import type {RunRow,CaseRow,CaseBody} from './evaluations-types.ts';

export async function runRow(s:TenantSession,i:ResolvedIdentity,id:string,lock=false){
  const r=(await s.query<RunRow>(`SELECT * FROM tess.evaluation_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4 ${lock?'FOR UPDATE':''}`,
    [...privateScope(s,i),id])).rows[0];
  if(!r)throw missing();return r;
}
export async function caseRows(s:TenantSession,i:ResolvedIdentity,id:string){
  return (await s.query<CaseRow>('SELECT * FROM tess.evaluation_case_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4 ORDER BY case_id',
    [...privateScope(s,i),id])).rows;
}
export async function writeCase(s:TenantSession,i:ResolvedIdentity,id:string,body:CaseBody,deadline:number|null=null){
  await s.query('UPDATE tess.evaluation_case_runs SET state=$6,body=$7,deadline_at=$8,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4 AND case_id=$5',
    [...privateScope(s,i),id,body.result.caseId,body.result.state,JSON.stringify(body),deadline===null?null:new Date(deadline)]);
}
export async function bumpRun(s:TenantSession,i:ResolvedIdentity,r:RunRow){
  const cases=await caseRows(s,i,r.evaluation_run_id);
  const state=r.state==='cancelled'?'cancelled':cases.every(c=>terminal(c.state))?'completed':'running';
  await s.query('UPDATE tess.evaluation_runs SET revision=revision+1,state=$5,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4',
    [...privateScope(s,i),r.evaluation_run_id,state]);
}
export async function interruptExpired(s:TenantSession,i:ResolvedIdentity,r:RunRow){
  let changed=false;
  for(const c of await caseRows(s,i,r.evaluation_run_id)){
    if(c.state==='running'&&c.deadline_at&&c.deadline_at.getTime()<=Date.now()){
      c.body.result={...c.body.result,state:'interrupted',output:null,score:null,error:'interrupted'};
      await writeCase(s,i,r.evaluation_run_id,c.body);changed=true;
    }
  }
  if(changed){await bumpRun(s,i,r);return runRow(s,i,r.evaluation_run_id);}
  return r;
}
export const metadata=(s:TenantSession,i:ResolvedIdentity,r:RunRow)=>({
  ref:ref(s,i,'evaluation-run',r.evaluation_run_id,r.revision),suite:ref(s,i,'evaluation',r.evaluation_id,r.suite_revision),
  target:r.target,revision:r.revision,state:r.state,caseIds:r.case_ids,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),
});
