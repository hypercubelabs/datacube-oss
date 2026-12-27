import {request,segment} from '../real/api.js';
import {EVALUATIONS as T} from '../core/evaluation-strings.js';
async function call(path,options){
  try{return await request(path,options);}catch(error){
    if(error?.status)throw error;
    const unknown=new Error(T.uncertain);unknown.uncertain=true;throw unknown;
  }
}
const keys=new Map();
export const clearEvaluationRequests=()=>keys.clear();
const quote=revision=>`"${revision}"`;
const row=result=>{
  if(!result.body?.ref?.id||!Number.isInteger(result.body.revision))throw new Error(T.responseError);
  return {...result.body,etag:result.etag||quote(result.body.revision)};
};
const page=result=>{
  if(!Array.isArray(result.body?.items))throw new Error(T.responseError);
  return result.body;
};
async function change(path,body,etag,signal,method='POST') {
  const fingerprint=JSON.stringify([path,method,body,etag]);
  if(!keys.has(fingerprint))keys.set(fingerprint,crypto.randomUUID());
  const done=await call(path,{method,body,etag,key:keys.get(fingerprint),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(150000)]):AbortSignal.timeout(150000),timeout:150000});
  keys.delete(fingerprint);return row(done);
}
export const evaluationsApi={
  async list(kind,id,signal,cursor){return page(await request(`/v1/evaluation-suites?targetKind=${encodeURIComponent(kind)}&targetId=${encodeURIComponent(id)}&limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{signal}));},
  async get(id,signal){return row(await request(`/v1/evaluation-suites/${segment(id)}`,{signal}));},
  create(body,signal){return change('/v1/evaluation-suites',body,undefined,signal);},
  save(suite,body,signal){return change(`/v1/evaluation-suites/${segment(suite.ref.id)}`,body,suite.etag||quote(suite.revision),signal,'PUT');},
  start(suite,version,caseIds,signal){return change(`/v1/evaluation-suites/${segment(suite.ref.id)}/runs`,{version,...caseIds?{caseIds}:{}},suite.etag||quote(suite.revision),signal);},
  async runs(suiteId,signal,cursor){return page(await request(`/v1/evaluation-suites/${segment(suiteId)}/runs?limit=100${cursor?'&cursor='+encodeURIComponent(cursor):''}`,{signal}));},
  async run(id,signal){return row(await request(`/v1/evaluation-runs/${segment(id)}`,{signal}));},
  execute(run,caseId,signal){return change(`/v1/evaluation-runs/${segment(run.ref.id)}/cases/${segment(caseId)}/execute`,{},run.etag||quote(run.revision),signal);},
  cancel(run,signal){return change(`/v1/evaluation-runs/${segment(run.ref.id)}/cancel`,{},run.etag||quote(run.revision),signal);},
};
