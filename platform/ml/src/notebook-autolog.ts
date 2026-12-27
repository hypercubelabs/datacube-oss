import {randomUUID} from 'node:crypto';
import {digest} from '@datacube/contracts-ts';
import type {NotebookAutologRecord,ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {ExperimentsService} from './experiments.ts';
import {locks} from './model-namespace.ts';
import {mustTracking} from './tracking-common.ts';

export async function recordNotebookTraining(tracking:ExperimentsService,s:TenantSession,i:ResolvedIdentity,source:{
 notebook:ResourceRef;execution:ResourceRef;cellId:string;observedAt:string;training:NotebookAutologRecord[];
},requestId:string){
 const ctx={requestId};
 const ws=i.principal.workspaceId;
 await locks(s,i);
 const existing=(await s.query<{experiment_id:string}>(`SELECT experiment_id FROM tess.experiments
  WHERE tenant_id=$1 AND workspace_id=$2 AND owner_subject_id=$3 AND autolog_notebook_id=$4 AND deleted_at IS NULL`,
  [s.tenantId,ws,i.principal.subjectId,source.notebook.id])).rows[0];
 let experiment;
 if(existing)experiment=mustTracking(await tracking.getExperiment(s,i,existing.experiment_id,ctx));
 else {
  const notebook=digest(source.notebook.id).slice(7,19);
  const suffix=randomUUID().slice(0,8);
  experiment=mustTracking(await tracking.create(s,i,{name:'Notebook Autologging '+notebook+' '+suffix},'autolog-notebook-'+suffix,ctx));
  await s.query('UPDATE tess.experiments SET autolog_notebook_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND experiment_id=$3',
   [s.tenantId,ws,experiment.ref.id,source.notebook.id]);
 }
 for(const [step,entry] of source.training.entries()){
  const key='autolog-fit-'+digest({run:source.execution.id,step}).slice(7);
  const run=mustTracking(await tracking.createRun(s,i,experiment.ref.id,{
   name:entry.estimator,execution:source.execution,startedAt:source.observedAt,
  },key,ctx));
  const metrics=[{key:'fit_millis',value:entry.fitMillis,step:0,observedAt:source.observedAt}];
  if(entry.trainingScore!==undefined)metrics.push({key:'training_score',value:entry.trainingScore,step:0,observedAt:source.observedAt});
  mustTracking(await tracking.log(s,i,run.ref.id,{
   params:[
    {key:'estimator',value:entry.estimator},{key:'fit_intercept',value:String(entry.fitIntercept)},
    {key:'rows',value:String(entry.rows)},{key:'features',value:String(entry.features)},
    {key:'notebook_cell',value:source.cellId},
   ],metrics,tags:[{key:'source',value:'notebook-autologging'}],
  },1,key,ctx));
  mustTracking(await tracking.runCommand(s,i,run.ref.id,{op:'finish',state:'FINISHED'},2,key,ctx));
 }
}
