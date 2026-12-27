import {phrase} from '../core/i18n.js';
import {VISUAL_PREP_TEXT as VP_TEXT} from '../core/visual-prep-strings.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {request,change,segment,pagePath,fetchFile} from '../real/api.js';
import {runsApi,FINAL_STATES} from './runs-api.js';
import {sessionInfo} from '../core/session-info.js';
const cache=new Map(),drafts=new Map();
const path=id=>`/v1/visual-preparations/${segment(id)}`;
// DAT-281 (VDP-05): The star is the person's favorite on the server (GET /v1/favorites?kind=visual_preparation; PUT/DELETE /v1/favorites/pipeline/{id}).
const favorites=new Set();
const row=value=>({...value,type:'Visual data prep',folder:value.folder?.id||'',folderName:value.location?.split('/').filter(Boolean).at(-1)||'—',owned:value.owner===sessionInfo.get().subjectId,isManaged:true,canFavorite:true,favorite:favorites.has(value.id),canEdit:value.canEdit===true,canRun:value.canRun===true,history:value.history??[],receipts:[]});
async function loadFavorites(signal){const ids=new Set();let cursor=null;for(let n=0;n<10;n++){const {body}=await request(pagePath('/v1/favorites',cursor,100)+'&kind=visual_preparation',{signal});if(!body||!Array.isArray(body.items))throw Error(phrase('The server returned an incompatible favorites page.'));for(const item of body.items)if(item?.resource?.kind==='pipeline')ids.add(item.resource.id);cursor=typeof body.nextCursor==='string'?body.nextCursor:null;if(!cursor)break;}favorites.clear();for(const id of ids)favorites.add(id);}
function remember(value){const result=row(value);cache.set(result.id,result);return structuredClone(result);}
async function waitForCapacity(signal){
 signal?.throwIfAborted();
 await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(new DOMException('Cancelled','AbortError'));};const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},1000);signal?.addEventListener('abort',abort,{once:true});});
}
async function submitPreparation(id,revision,signal){
 for(let attempt=0;;attempt++){
  signal?.throwIfAborted();
  // Stop needs to receive the accepted ID to cancel. Do not interrupt the
  // reply of an already sent submission; capacity waiting remains cancelled.
  try{return await change(path(id)+'/runs',{body:{},etag:`"${revision}"`});}
  catch(error){
   if(error.status!==429||!error.details?.some(d=>d.field==='compute.capacity')||attempt>=14){
    if(error.status===429&&error.details?.some(d=>d.field==='compute.capacity'))error.message=VP_TEXT.capacity;
    throw error;
   }
   await waitForCapacity(signal);
  }
 }
}
async function settled(run,signal){
 let current=run,cancelSent=false;const deadline=Date.now()+180000;
 while(!FINAL_STATES.includes(current.state)){
  if(signal?.aborted&&signal.reason!=='user')signal.throwIfAborted();
  if(signal?.aborted&&!cancelSent){
   // A concurrent transition can change the review between GET and cancel.
   for(let attempt=0;;attempt++){
    const latest=await runsApi.get(current.ref.id);current=latest.run;
    if(FINAL_STATES.includes(current.state))break;
    try{current=(await runsApi.cancel(current,latest.etag)).run;break;}
    catch(error){if(error.status===409&&attempt<2)continue;throw Error(VP_TEXT.cancelUnknown);}
   }
   cancelSent=true;
  }
  if(FINAL_STATES.includes(current.state))break;
  if(Date.now()>deadline)throw Error(VP_TEXT.stillRunning);
  // Abort only the local wait; cancellation is a request to the server.
  await new Promise(resolve=>{const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,1000);if(!signal?.aborted)signal?.addEventListener('abort',done,{once:true});});
  current=(await runsApi.get(current.ref.id)).run;
 }
 if(!['succeeded','canceled'].includes(current.state))throw Error(VP_TEXT.runFailed);return current;
}
export const visualDataPrepApi={
 async remove(id,{expectedRevision}={}){try{await change(path(id),{method:'DELETE',etag:`"${expectedRevision}"`});cache.delete(id);drafts.delete(id);}catch(error){if(error.status===409&&error.details?.some(d=>d.field==='runs'))error.message=lt.activeRuns;throw error;}},
 async favorite(id,{favorite}={}){await request(`/v1/favorites/pipeline/${segment(id)}`,{method:favorite?'PUT':'DELETE'});if(favorite)favorites.add(id);else favorites.delete(id);const cached=cache.get(id);if(cached)cached.favorite=favorite;},
 async list({trash=false,signal}={}){if(trash)return {items:[],canCreate:false};await loadFavorites(signal);const items=[];let cursor,canCreate=false;do{const page=(await request('/v1/visual-preparations'+(cursor?'?cursor='+segment(cursor):''),{signal})).body;items.push(...page.items.map(remember));canCreate=page.canCreate===true;cursor=page.nextCursor;}while(cursor);return {items,canCreate};},
 async history(id,{signal,archived=false,cursor}={}){const q=new URLSearchParams();if(archived)q.set('archived','true');if(cursor)q.set('cursor',cursor);const history=(await request(path(id)+'/runs'+(q.size?'?'+q:''),{signal})).body;return {items:history.items.map(v=>({at:v.at,status:v.run.state,revision:v.version,runId:v.run.ref.id,archived:v.archived===true,historyRevision:v.historyRevision||1,canArchive:v.canArchive===true})),nextCursor:history.nextCursor??null};},
 cacheHistory(id,items,nextCursor){const cached=cache.get(id);if(cached){cached.receipts=structuredClone(items);cached.historyNextCursor=nextCursor;}},
 async historyLifecycle(id,receipt,archived){return (await change(path(id)+'/runs/'+segment(receipt.runId)+'/lifecycle',{body:{archived},etag:`"${receipt.historyRevision}"`})).body;},
 async get(id,{signal}={}){const found=remember((await request(path(id),{signal})).body),history=await this.history(id,{signal});found.receipts=history.items;found.historyNextCursor=history.nextCursor;cache.set(id,found);return structuredClone(found);},
 getCurrent(id){const found=cache.get(id);if(!found)throw Error(phrase('Reload this preparation before continuing.'));return structuredClone(found);},
 asset(id){return this.getCurrent(id);},visit(){},
 // document: the initial document (catalog opens the table as Source; without it, the preparation begins empty).
 // DAT-281 (VDP-01): Import file › Visual data prep reads .designer.ipynb on the server and creates the preparation; Export downloads the saved version.
 async importFile({fileName,content}={}){return remember((await change('/v1/visual-preparations:import',{body:{fileName,content}})).body);},
 exportFile(id,{signal}={}){return fetchFile(path(id)+'/export',{signal});},
 async create({name,document={nodes:[],edges:[]},folderId}={}){return remember((await change('/v1/visual-preparations',{body:{name,document,...(folderId&&folderId!=='Home'?{parentId:folderId}:{})}})).body);},
 async save(id,{expectedRevision,document,expectedDraft}={}){const value=await change(path(id),{method:'PUT',etag:`"${expectedRevision}"`,body:{name:this.getCurrent(id).name,document}});if(this.readDraft(id).signature===expectedDraft)drafts.delete(id);return remember(value.body);},
 async rename(id,{expectedRevision,name}={}){return remember((await change(path(id),{method:'PUT',etag:`"${expectedRevision}"`,body:{name,document:this.getCurrent(id).document}})).body);},
 readDraft(id){const d=drafts.get(id);return d?structuredClone(d):{signature:'absent:0',value:null};},
 persistDraft(id,{value,baseline,expectedDraft}={}){const prior=this.readDraft(id);if(prior.signature!==expectedDraft)throw Error(phrase('The draft changed. Reload before continuing.'));const result={signature:crypto.randomUUID(),value:structuredClone(value),baseline};drafts.set(id,result);return structuredClone(result);},
 clearDraft(id){drafts.delete(id);return {signature:'absent:0'};},
 dismissBanner(){return true;},
 async preview(id,{document,nodeId,signal}={}){signal?.throwIfAborted();const target=nodeId||document.nodes.at(-1)?.id;if(!target)throw Error(phrase('Add a source before Preview.'));const result=(await change(path(id)+'/preview',{body:{document,nodeId:target}})).body;const finished=await settled(result,signal);if(finished.state==='canceled'||signal?.aborted)throw Error(finished.state==='canceled'?VP_TEXT.cancelConfirmed:VP_TEXT.completedBeforeCancel);let cursor=null,columns=[],rows=[],schema=[];do{const page=await runsApi.result(result.ref.id,cursor,signal);schema=page.schema.columns;columns=schema.map(v=>v.name);rows.push(...page.rows.map(r=>Object.fromEntries(columns.map((c,k)=>[c,r[k]?.value??null]))));cursor=page.nextCursor;}while(cursor&&rows.length<100);return {nodes:[{id:target,columns,rows,rowCount:rows.length,schema}]};},
 async run(id,{expectedRevision,signal}={}){let accepted;try{accepted=await submitPreparation(id,expectedRevision,signal);}catch(error){if(signal?.aborted&&signal.reason==='user'&&(error===signal.reason||error?.name==='AbortError'))throw Error(VP_TEXT.stoppedBeforeRun);if(error.status===409&&error.details?.some(v=>v.field==='output.destination'&&v.reason==='expired')){error.message=VP_TEXT.destinationUnavailable;error.outputUnavailable=true;}if(error.details?.some(v=>v.field==='output.schema'||v.field==='input.schema'))error.message=VP_TEXT.unsupportedOutput;throw error;}const finished=await settled(accepted.body,signal);await this.get(id);return {...this.getCurrent(id),run:finished};},
};
window.addEventListener('datacube-session-expired',()=>{cache.clear();drafts.clear();favorites.clear();});
