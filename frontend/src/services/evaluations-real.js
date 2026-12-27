import {evaluationsApi as api,clearEvaluationRequests} from './evaluations-api.js';
import {logicApi} from './logic-api.js';
import {studioApi} from './studio-api.js';
import {ontologyApi} from './ontology-api.js';
import {sessionInfo} from '../core/session-info.js';
import {EVALUATIONS as T} from '../core/evaluation-strings.js';
import {render} from '../shell/render.js';

export const evaluationState={};
const key=()=>{const s=sessionInfo.get();return [s.tenantId,s.workspaceId,s.subjectId,location.hash].join('|');};
export function clearEvaluations(){
  evaluationState.controller?.abort();clearEvaluationRequests();
  const generation=(evaluationState.generation||0)+1;
  Object.assign(evaluationState,{context:null,generation,controller:null,status:'idle',target:null,label:'',
    suites:[],suite:null,draft:null,versions:[],version:'',history:[],run:null,baseline:null,baselineId:'',suiteCursor:null,runCursor:null,typeCursor:null,
    editing:'',error:'',note:'',busy:'',executing:false,stopAfter:false,types:[],objects:[],typeTitles:{},picker:{type:'',q:'',loading:false,error:'',sequence:0}});
}
clearEvaluations();
function rotate(){evaluationState.controller?.abort();clearEvaluationRequests();evaluationState.generation++;evaluationState.controller=new AbortController();}
export function ensureEvaluations(kind,id,label){
  if(evaluationState.context!==key()||evaluationState.target?.kind!==kind||evaluationState.target?.id!==id){
    clearEvaluations();evaluationState.context=key();evaluationState.target={kind,id};evaluationState.label=label;rotate();
  }
}
const token=()=>({context:evaluationState.context,generation:evaluationState.generation,signal:evaluationState.controller.signal});
const valid=t=>t.context===key()&&t.context===evaluationState.context&&t.generation===evaluationState.generation&&!t.signal.aborted;
const fail=(error,t)=>{
  if(!valid(t))return;
  evaluationState.run=null;evaluationState.baseline=null;evaluationState.objects=[];
  if([401,403,404].includes(error?.status)){
    const {context,target,label}=evaluationState;clearEvaluations();Object.assign(evaluationState,{context,target,label,status:'error'});rotate();
  }
  evaluationState.error=error?.status===409?T.conflict:error?.uncertain||error?.name==='TimeoutError'||error?.name==='AbortError'?T.uncertain:error?.message||T.loadError;
  queueMicrotask(render);
};
export const evaluationDefinition=()=>evaluationState.versions.find(v=>'v'+v.version===evaluationState.version)?.definition;
export const evaluationDirty=()=>JSON.stringify(evaluationState.draft)!==JSON.stringify(evaluationState.suite?.definition);
export async function loadEvaluations(){
  const st=evaluationState;rotate();const t=token();st.status='loading';st.error='';st.run=null;st.baseline=null;st.objects=[];st.types=[];st.typeTitles={};
  try{
    const [suites,versions]=await Promise.all([api.list(st.target.kind,st.target.id,t.signal),
      st.target.kind==='logic'?logicApi.versions(st.target.id,t.signal):studioApi.versions(st.target.id,t.signal)]);
    if(!valid(t))return;
    st.suites=suites.items;st.suiteCursor=suites.nextCursor;st.versions=(Array.isArray(versions)?versions:versions.items).sort((a,b)=>b.version-a.version);
    st.version=st.version&&st.versions.some(v=>'v'+v.version===st.version)?st.version:st.versions[0]?'v'+st.versions[0].version:'';
    st.status='ready';
    if(st.suites.length)await selectEvaluationSuite(st.suite?.ref.id||st.suites[0].ref.id);
    else{st.suite=null;st.draft=null;st.history=[];}
  }catch(error){fail(error,t);if(valid(t))st.status='error';}
}
export async function selectEvaluationSuite(id){
  const st=evaluationState;if(!st.controller||st.context!==key())return;rotate();const t=token();st.busy=T.loading;st.run=null;st.baseline=null;st.baselineId='';st.history=[];st.suite=null;st.draft=null;st.editing='';st.error='';
  try{
    const [suite,history]=await Promise.all([api.get(id,t.signal),api.runs(id,t.signal)]);
    if(!valid(t))return;
    st.suite=suite;st.draft=structuredClone(suite.definition);st.history=history.items;st.runCursor=history.nextCursor;
  }catch(error){fail(error,t);}finally{if(valid(t)){st.busy='';render();}}
}
export async function evaluationOperation(fn){
  const st=evaluationState;if(st.busy||!st.controller||st.context!==key())return;
  const t=token();st.busy=T.waiting;st.error='';st.note='';render();
  try{await fn(t,st);}catch(error){fail(error,t);}finally{if(valid(t)){st.busy='';render();}}
}
export const acceptEvaluation=valid;
export async function createEvaluationSuite(t,st){
  const suite=await api.create({name:T.newSuiteName(st.label),target:st.target,cases:[]},t.signal);
  if(!valid(t))return;
  st.suites=[suite,...st.suites];st.suite=suite;st.draft=structuredClone(suite.definition);st.history=[];st.run=null;st.baseline=null;
}
export function evaluationCaseError(c){
  if(!c.name.trim())return T.required;
  if(c.evaluator.kind==='contains'&&!c.evaluator.expected)return T.emptyContains;
  const d=evaluationDefinition();if(!d)return T.noVersions;
  if(c.input.kind!==evaluationState.target.kind)return T.inputMismatch;
  if(c.input.kind==='studio'){
    if(!c.input.prompt.trim())return T.required;
    if(c.input.variables.some(v=>!d.variables.some(p=>p.name===v.name)))return T.inputMismatch;
    return null;
  }
  const declared=new Map(d.inputs.map(p=>[p.id,p]));
  if(Object.keys(c.input.inputs).some(id=>!declared.has(id)))return T.inputMismatch;
  for(const p of d.inputs){const value=c.input.inputs[p.id];
    if(!value){if(p.required)return T.required;continue;}
    if(p.kind==='text'?(typeof value.text!=='string'||!value.text.trim()):!value.objectId)return T.required;
  }
  return null;
}
export async function saveEvaluationSuite(t,st){
  if(!st.draft?.name.trim())throw new Error(T.nameRequired);
  for(const c of st.draft.cases){const error=evaluationCaseError(c);if(error)throw new Error(error);}
  const saved=await api.save(st.suite,st.draft,t.signal);
  if(!valid(t))return;
  st.suite=saved;st.draft=structuredClone(saved.definition);st.suites=st.suites.map(s=>s.ref.id===saved.ref.id?saved:s);st.note=T.saved;
}
export function addEvaluationCase(){
  const st=evaluationState;if(st.busy||!st.draft)return;
  if(st.draft.cases.length>=5){st.error=T.maxCases;return;}
  const id='case-'+crypto.randomUUID();
  const input=st.target.kind==='logic'?{kind:'logic',inputs:{}}:{kind:'studio',prompt:'',variables:[]};
  st.draft.cases.push({id,name:'',input,evaluator:{kind:'contains',expected:''}});st.editing=id;
}
export function changeEvaluationVersion(value){
  const st=evaluationState;if(st.busy)return;
  rotate();st.version=value;st.objects=[];st.types=[];st.typeTitles={};st.picker={type:'',q:'',loading:false,error:'',sequence:0};st.run=null;st.baseline=null;
}
export async function openEvaluationRun(id){
  await evaluationOperation(async(t,st)=>{st.run=null;st.baseline=null;const run=await api.run(id,t.signal);if(valid(t))st.run=run;});
}
async function finishSequence(t,st){
  for(const selected of st.run.caseIds){
    if(!valid(t)||st.stopAfter)break;
    const result=st.run.cases.find(c=>c.caseId===selected);
    if(result?.state!=='pending')continue;
    st.executing=true;render();
    const run=await api.execute(st.run,selected,t.signal);
    if(!valid(t))return;st.run=run;render();
  }
  if(!valid(t))return;
  st.executing=false;
  if(st.stopAfter&&st.run.cases.some(c=>c.state==='pending')){
    const cancelled=await api.cancel(st.run,t.signal);if(!valid(t))return;st.run=cancelled;
  }
  if(!valid(t))return;
  const history=await api.runs(st.suite.ref.id,t.signal);if(valid(t)){st.history=history.items;st.runCursor=history.nextCursor;}
}
export async function runEvaluation(caseId,resume=false){
  await evaluationOperation(async(t,st)=>{
    if(!st.suite||!st.version)throw new Error(T.noVersions);
    if(evaluationDirty())throw new Error(T.unsaved);
    st.stopAfter=false;st.baseline=null;
    if(resume){const latest=await api.run(st.run.ref.id,t.signal);if(!valid(t))return;st.run=latest;}
    else{
      const chosen=caseId?st.draft.cases.filter(c=>c.id===caseId):st.draft.cases;
      if(!chosen.length)throw new Error(T.noCases);
      for(const c of chosen){const error=evaluationCaseError(c);if(error)throw new Error(error);}
      const run=await api.start(st.suite,st.version,caseId?[caseId]:undefined,t.signal);
      if(!valid(t))return;st.run=run;
    }
    if(st.run.cases.some(c=>c.state==='running'))throw new Error(T.waiting);
    try{await finishSequence(t,st);}finally{if(valid(t))st.executing=false;}
  });
}
export async function compareEvaluationRuns(){
  await evaluationOperation(async(t,st)=>{
    if(!st.run||!st.baselineId||st.baselineId===st.run.ref.id)throw new Error(T.sameBaseline);
    const id=st.run.ref.id;st.run=null;st.baseline=null;
    const [current,baseline]=await Promise.all([api.run(id,t.signal),api.run(st.baselineId,t.signal)]);
    if(!valid(t))return;st.run=current;
    if(current.fingerprint!==baseline.fingerprint)throw new Error(T.incompatible);
    st.baseline=baseline;
  });
}
export async function findEvaluationObjects(){
  const st=evaluationState,t=token(),sequence=++st.picker.sequence;st.picker.loading=true;st.picker.error='';st.objects=[];render();
  const type=st.picker.type,q=st.picker.q;
  try{
    if(!st.types.length){const types=await ontologyApi.types({signal:t.signal});if(!valid(t)||st.picker.sequence!==sequence)return;st.types=types.items;st.typeCursor=types.nextCursor;}
    if(type){const [page,detail]=await Promise.all([ontologyApi.objects({type,q,signal:t.signal}),ontologyApi.type(type,{signal:t.signal})]);
      if(!valid(t)||st.picker.sequence!==sequence||st.picker.type!==type||st.picker.q!==q)return;
      st.objects=page.items;st.typeTitles[type]=detail.titleProperty||detail.versions?.items?.[0]?.titleProperty||'';
    }
  }catch(error){if(st.picker.sequence===sequence){fail(error,t);if(valid(t))st.picker.error=error?.message||T.loadError;}}
  finally{if(valid(t)&&st.picker.sequence===sequence){st.picker.loading=false;render();}}
}
const append=(current,items,id)=>[...current,...items.filter(item=>!current.some(old=>id(old)===id(item)))];
export async function moreEvaluationSuites(t,st){
  if(!st.suiteCursor)return;const page=await api.list(st.target.kind,st.target.id,t.signal,st.suiteCursor);
  if(valid(t)){st.suites=append(st.suites,page.items,s=>s.ref.id);st.suiteCursor=page.nextCursor;}
}
export async function moreEvaluationHistory(t,st){
  if(!st.runCursor)return;const page=await api.runs(st.suite.ref.id,t.signal,st.runCursor);
  if(valid(t)){st.history=append(st.history,page.items,s=>s.ref.id);st.runCursor=page.nextCursor;}
}
export async function moreEvaluationTypes(t,st){
  if(!st.typeCursor)return;const page=await ontologyApi.types({signal:t.signal,cursor:st.typeCursor});
  if(valid(t)){st.types=append(st.types,page.items,s=>s.id);st.typeCursor=page.nextCursor;}
}
export async function cancelEvaluationRun(){
  await evaluationOperation(async(t,st)=>{if(!st.run)return;const run=await api.cancel(st.run,t.signal);if(valid(t))st.run=run;});
}
if(typeof window!=='undefined'){
  window.addEventListener('hashchange',()=>{if(evaluationState.context!==key())clearEvaluations();});
  window.addEventListener('pagehide',clearEvaluations);
  window.addEventListener('datacube-session-expired',()=>{const {target,label}=evaluationState;clearEvaluations();Object.assign(evaluationState,{context:key(),target,label,status:'error',error:T.sessionExpired});rotate();queueMicrotask(render);});
}
