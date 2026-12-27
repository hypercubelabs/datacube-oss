import {clearActionDraft,loadLocation} from './action-rules-author.js';
import {activeBranch} from '../services/ontology-branches-api.js';
import {ACTION_LIFECYCLE as dt} from '../core/action-definition-lifecycle-strings.js';
// Actions screen on the real API: definitions, the approval queue, my proposals, decisions and invocations.
import {openResourceMenu} from './resource-lifecycle-menu.js';
import {openConfirm} from './dx-dialog.js';
import {PROPOSAL_LIFECYCLE as pt} from '../core/proposal-lifecycle-strings.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {S} from '../core/store.js';
import {setUrlParams} from '../services/url-state.js';
import {DX} from '../data/dx-lumina.js';
import {actionsApi,allActionPages} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {realState} from '../services/dx-real.js';
import {sessionInfo} from '../core/session-info.js';
import {ensureTypes} from './ontology.js';
import {setRealDefinitions,setRealDefinitionsStatus} from '../services/dx-real.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {refusalText,invocationText} from '../services/actions-reasons.js';
import {proposalError} from '../services/action-rules.js';
import {openRulesAction} from './action-rules-propose.js';
import {APR} from '../core/approvals-strings.js';
import {phrase, t} from '../core/i18n.js';
import {loadPeople} from '../services/people.js';
import {objectTitles} from '../services/action-labels.js';
import {approvalsHref} from '../core/route-redirects.js';

let controller,expiryTimer,lifecycleIntent=0;
// Action Log: Title of each object changed and on the other side of each link, read in its concrete type (in an Action on interface, types
// vary). Deleted object or that the person does not read stays by type and key. Up to 100 readings per Log page.
const changeTitles=(items,known,signal)=>objectTitles(items.flatMap(e=>(e.changes||[]).flatMap(c=>[c.kind!=='deleteObject'?c.objectId:'',c.targetId||''])),known,signal);
const route=()=>S.ui.route==='actions';
const describe=proposalError;
export const actionsState=()=>{if(!S.ui.actionsQ?.real)S.ui.actionsQ={real:true,query:'',lists:{},detail:null,busy:null,note:null};return S.ui.actionsQ;};
export const me=()=>sessionInfo.get().subjectId;
export function cancelActions(){controller?.abort();clearTimeout(expiryTimer);}
const LISTS={
 types:args=>actionsApi.definitions(args),
 archivedTypes:args=>actionsApi.definitions({...args,archived:true}),
 archived:args=>actionsApi.proposals({...args,archived:true}),
 mine:args=>actionsApi.proposals({...args,mine:true}),
};
async function loadList(name,signal){
 const u=actionsState();u.lists[name]={status:'loading',items:u.lists[name]?.items||[]};render();
 try{const items=await allActionPages(LISTS[name],signal);if(signal.aborted||!route())return;
  u.lists[name]={status:'ready',items,nextCursor:null};}
 catch(error){if(signal.aborted||!route())return;u.lists[name]={status:'error',items:[],error:describe(error)};}
 render();
}
async function loadDetail(id,signal){
 const u=actionsState();u.detail={status:'loading',id};render();
 try{
  const proposal=await actionsApi.proposal(id,signal);
  // who may do what is derived from the same lists the server filters: aprovable now, mine, and the decisions on this proposal
  const [pending,mine,approvals]=await Promise.all([allActionPages(args=>actionsApi.proposals({...args,state:'pending'}),signal),allActionPages(args=>actionsApi.proposals({...args,mine:true}),signal),allActionPages(args=>actionsApi.approvals(args),signal)]);
  const before={},records=[];
  // Before values are read under this reader's current property permissions. Never substitute a newer revision.
  for(const ref of proposal.readSet){const record=await ontologyApi.object(ref.id,signal);records.push(record);if(record.revision===ref.revision)before[ref.id]=record.properties;}
  const stale=records.some(r=>r.revision!==proposal.readSet.find(o=>o.id===r.id)?.revision);
  if(signal.aborted||!route())return;
  const loaded={status:'ready',id,proposal,before,records,stale,canApprove:!stale&&pending.some(p=>p.id===id),isMine:mine.some(p=>p.id===id),approvals:approvals.filter(a=>a.proposal===id),invocation:null};
  // The execution comes from the server (GET /v1/action-invocations?proposal=), not only what this session applied: approve already applies.
  let applied=u.invoked?.[id]?.id,execution=null;
  if(loaded.approvals.some(a=>a.state==='approved'))try{execution=(await actionsApi.executions({proposal:id,limit:1,signal})).items[0]||null;applied||=execution?.id;}catch{/* Without the list, the receipt is for the next reading */}
  if(applied){try{loaded.invocation=await actionsApi.invocation(applied,signal);}catch{if(u.invoked)delete u.invoked[id];}}
  // Applied, the new revision of objects is that of the application itself: the proposal did not get old, and the "before" is the value that the server recorded when applying.
  if(loaded.invocation){loaded.stale=false;for(const c of execution?.changes||[])if(c.beforeRecorded&&c.property)(before[c.objectId]||={})[c.property]=c.before;}
  if(signal.aborted||!route())return;
  u.detail=loaded;
  // the page redraws when the approval runs out, so the button never outlives it
  clearTimeout(expiryTimer);const times=[proposal.expiresAt,...approvals.filter(a=>a.proposal===id&&a.state==='approved').map(a=>a.expiresAt)].map(Date.parse).filter(at=>at>Date.now());
  if(times.length)expiryTimer=setTimeout(()=>{if(route())loadDetail(id,controller.signal);},Math.min(Math.min(...times)-Date.now()+500,2147000000));
 }catch(error){if(signal.aborted||!route())return;if(u.invoked)delete u.invoked[id];u.detail={status:'error',id,error:error.status===404?phrase('This proposal was not found or is not available to you.'):describe(error)};}
 render();
}
// The approved Actions screens read the definitions from the real document.
async function loadDefinitions(signal){
 setRealDefinitionsStatus('loading');render();
 try{const items=await allActionPages(args=>actionsApi.definitions(args),signal);if(signal.aborted)return;setRealDefinitions(items);}
 catch(error){if(signal.aborted)return;setRealDefinitions([]);setRealDefinitionsStatus('error',describe(error));}
}
export async function loadActionsPage(){
 void import('./ontology-branches.js').then(m=>m.ensureBranches());
 lifecycleIntent++;controller?.abort();controller=new AbortController();const signal=controller.signal,p=S.ui.params||{},u=actionsState();u.note=null;
 // Names of those who proposed and decided (the same directory of the Approvals box); the screen does not wait for them.
 loadPeople(signal).then(()=>{if(!signal.aborted&&route())render();}).catch(()=>{});
 // The detail pages need the definitions only; the types load beside them and never hold the page back.
 const detail=!!(p.a||p.p);
 try{await Promise.all([detail?Promise.resolve(ensureTypes(signal)).catch(()=>false):ensureTypes(signal),loadDefinitions(signal)]);}finally{if(!signal.aborted&&route())render();}
 if(signal.aborted||!route())return undefined;
 if(p.p)return loadDetail(p.p,signal);
 u.detail=null;
 // Action tab at address (?tab=log, rules...): reload back in the same tab; without ?tab= the address goes to say the open tab.
 if(p.a){if(p.tab)DX.action.editorTab=p.tab;else if(DX.action.editorTab&&DX.action.editorTab!=='overview')setUrlParams('actions',{tab:DX.action.editorTab});}
 if(p.a){u.receipts=null;if(p.archived==='true'){u.archivedDefinition={status:'loading'};render();try{const item=await actionsApi.archivedDefinition(p.a,signal);if(signal.aborted||!route())return;u.archivedDefinition={status:'ready',item};}catch(e){if(!signal.aborted&&route())u.archivedDefinition={status:'error',error:describe(e)};}}else{u.archivedDefinition=null;if(realState.definitions.some(d=>d.id===p.a))loadLocation(p.a);}render();return undefined;}
 const tab=['mine','archived','archivedTypes'].includes(p.tab)?p.tab:'types';
 if(tab==='types'){render();return undefined;}
 return loadList(tab,signal);
}
// Approving applies on the same call (as in the Approvals box and Foundry). If the application is refused, approval stays and "Apply action" tries again.
async function decide(decision){
 const u=actionsState(),d=u.detail;if(!d?.proposal||u.busy)return;u.busy=decision;u.note=null;render();
 let decided=false;
 try{await actionsApi.decide(d.proposal,decision);decided=true;}
 catch(error){u.note={ok:false,text:refusalText(error,decision)||proposalError(error)};}
 u.busy=null;await loadDetail(d.id,controller.signal);
 if(!decided||!route()||u.detail?.id!==d.id)return;
 const applied=decision==='approve'&&!!u.detail.invocation;
 u.note={ok:decision==='reject'||applied,text:decision==='reject'?phrase('Rejected.'):applied?APR.application.applyDone:t('actions.approvedNotApplied')};
 toast(u.note.text,!u.note.ok);render();
}
async function invoke(){
 const u=actionsState(),d=u.detail;if(!d?.proposal||u.busy)return;
 const approval=d.approvals.find(a=>a.state==='approved');if(!approval)return;
 u.busy='invoke';u.note=null;render();
 try{
  let invocation=await actionsApi.invoke(d.proposal,approval);d.invocation=invocation;(u.invoked||={})[d.id]=invocation;render();
  for(let n=0;n<30&&['accepted','validating'].includes(invocation.state);n++){await new Promise(resolve=>setTimeout(resolve,1000));if(!route()||u.detail?.id!==d.id){u.busy=null;return;}invocation=await actionsApi.invocation(invocation.id);d.invocation=invocation;u.invoked[d.id]=invocation;render();}
  u.note={ok:invocation.state==='committed',text:invocationText(invocation.state)};
 }catch(error){u.note={ok:false,text:refusalText(error,'invoke it')||proposalError(error)};if(error.status===404||error.status===403){if(u.invoked)delete u.invoked[d.id];u.detail={status:'error',id:d.id,error:phrase('This proposal was not found or is not available to you.')};}}
 u.busy=null;render();
}
const lifecycleMessage=e=>e?.status===403?pt.permission:e?.details?.some(d=>d.field==='effects')?pt.effects:e?.details?.some(d=>d.field==='proposal')?pt.active:e?.status===409?pt.changed:describe(e);
const proposalAt=el=>{const u=actionsState(),id=el.dataset.id||S.ui.params?.p;return S.ui.params?.p?(u.detail?.proposal?.id===id?u.detail.proposal:null):u.lists[S.ui.params?.tab||'mine']?.items?.find(p=>p.id===id);};
const definitionAt=el=>{const u=actionsState(),id=el.dataset.id||S.ui.params?.a;if(S.ui.params?.a)return S.ui.params.a!==id?null:S.ui.params.archived==='true'?(u.archivedDefinition?.item?.id===id?u.archivedDefinition.item:null):realState.definitions.find(d=>d.id===id);return S.ui.params?.tab==='archivedTypes'?u.lists.archivedTypes?.items?.find(d=>d.id===id):realState.definitions.find(d=>d.id===id);};
const definitionLifecycleError=e=>e?.status===403?dt.permission:e?.details?.some(d=>d.field==='dependents')?dt.dependents:e?.details?.some(d=>d.field==='proposals')?dt.proposals:e?.details?.some(d=>d.field==='effects')?dt.effects:e?.status===409?dt.changed:[401,404].includes(e?.status)?dt.unavailable:describe(e);
export const AQA={
 aqArchivedDefinitions(){location.hash='#/actions?tab=archivedTypes';},
 aqDefinitionMenu(el){const d=definitionAt(el);if(d?.canArchive&&!activeBranch())openResourceMenu(el,()=>AQA.aqDefinitionLifecycle(el),d.archived?lt.restore:lt.delete);},
 async aqDefinitionLifecycle(el){if(activeBranch())return;const u=actionsState(),view=location.hash,generation=controller,intent=++lifecycleIntent;let d=definitionAt(el);if(!d?.canArchive||u.busy)return;const archived=!d.archived;
  try{d=archived?await actionsApi.definition(d.id):await actionsApi.archivedDefinition(d.id);}catch(e){toast(definitionLifecycleError(e),true);return;}
  if(!route()||location.hash!==view||controller!==generation||intent!==lifecycleIntent||activeBranch())return;if(d.archived===archived){toast(dt.changed,true);return;}
  openConfirm({title:archived?dt.deleteTitle:dt.restoreTitle,text:archived?dt.deleteText(d.id):dt.restoreText(d.id),label:archived?lt.delete:lt.restore,danger:archived,async run(){if(!route()||location.hash!==view||controller!==generation||intent!==lifecycleIntent||activeBranch())return;u.busy='definition-lifecycle';render();try{await actionsApi.definitionLifecycle(d,archived);if(archived)clearActionDraft(d.id);toast(archived?dt.deleted:dt.restored);if(route()&&location.hash===view){if(S.ui.params?.a)location.hash=archived?'#/actions?tab=archivedTypes':'#/actions';else await loadActionsPage();}}catch(e){return definitionLifecycleError(e);}finally{u.busy=null;if(route())render();}}});
 },
 aqProposalMenu(el){const p=proposalAt(el);if(p?.canArchive)openResourceMenu(el,()=>AQA.aqProposalLifecycle(el),p.archived?lt.restore:lt.delete);},
 async aqProposalLifecycle(el){const u=actionsState(),view=location.hash,generation=controller,intent=++lifecycleIntent;let p=proposalAt(el);if(!p?.canArchive||u.busy)return;const archived=!p.archived;
  try{p=await actionsApi.proposal(p.id);}catch(e){toast(lifecycleMessage(e),true);return;}
  if(!route()||view!==location.hash||generation!==controller||intent!==lifecycleIntent)return;
  if(p.archived===archived){toast(pt.changed,true);return;}
  openConfirm({title:archived?pt.deleteTitle:pt.restoreTitle,text:archived?pt.deleteText(p.id):pt.restoreText(p.id),label:archived?lt.delete:lt.restore,danger:archived,async run(){if(!route()||view!==location.hash||generation!==controller||intent!==lifecycleIntent)return;u.busy='lifecycle';render();try{await actionsApi.proposalLifecycle(p,archived);toast(archived?pt.deleted:pt.restored);if(route()&&view===location.hash){if(S.ui.params?.p)location.hash='#/actions?tab='+(archived?'archived':'mine');else await loadActionsPage();}}catch(e){return lifecycleMessage(e);}finally{u.busy=null;if(route())render();}}});
 },
 // Action type log: the applied executions from the server (GET /v1/action-invocations?action=), newer first, 50 per page.
 async aqReceipts(el){
  const u=actionsState(),actionId=el.dataset.id,signal=controller?.signal,more=el.dataset.more==='true'&&u.receipts?.actionId===actionId;
  if(u.receipts?.status==='loading'&&u.receipts.actionId===actionId)return;
  const previous=more?u.receipts.items:[],cursor=more?u.receipts.nextCursor:undefined,known=more?u.receipts.titles||{}:{};
  u.receipts={status:'loading',actionId,items:previous,nextCursor:null,titles:known};render();
  try{
   const page=await actionsApi.executions({action:actionId,cursor,limit:50,signal}),titles=await changeTitles(page.items,known,signal);
   if(signal?.aborted||!route()||S.ui.params?.a!==actionId)return;
   u.receipts={status:'ready',actionId,items:[...previous,...page.items],nextCursor:page.nextCursor,titles};
  }catch(error){if(signal?.aborted||!route()||S.ui.params?.a!==actionId)return;u.receipts={status:'error',actionId,items:previous,nextCursor:cursor??null,titles:known,error:describe(error)};}
  render();
 },
 aqUse(el){const d=realState.definitions.find(d=>d.id===el.dataset.id);if(d)return openRulesAction(d);},
 aqRetry(){return loadActionsPage();},
 // To approve and Approvals are shortcuts from the Single Approvals Box (E6-06), with each filter.
 aqTab(el){const tab=el.dataset.value;location.hash=approvalsHref(tab)||'#/actions'+(tab==='types'?'':'?tab='+tab);},
 aqApprove(){return decide('approve');},
 aqReject(){return decide('reject');},
 aqInvoke(){return invoke();},
 async aqResend(el){
  const u=actionsState(),d=u.detail;if(!d?.invocation||u.busy)return;u.busy='resend';render();
  try{await actionsApi.resendEffect(el.dataset.id);const invocation=await actionsApi.invocation(d.invocation.id);d.invocation=invocation;(u.invoked||={})[d.id]=invocation;u.note={ok:true,text:phrase('The notification was queued again.')};}
  catch(error){u.note={ok:false,text:error.status===409?phrase('This notification is already being sent.'):error.message||phrase('The notification could not be sent again.')};}
  u.busy=null;render();
 },
 aqReload(){return loadActionsPage();},
};
export const AQI={aqSearch(el){actionsState().query=el.value;render();}};
// Reload the published definitions after one was created or edited, so the list and the editor show the server's version.
export async function reloadDefinitions(){
 const items=await allActionPages(args=>actionsApi.definitions(args));setRealDefinitions(items);render();
}
