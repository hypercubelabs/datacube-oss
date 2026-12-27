import {S} from '../core/store.js';
import {localProjects} from '../services/local-projects.js';
import {render} from '../shell/render.js';
import {focus,focusKey} from '../core/utils.js';

const sessions=new Map(),timers=new Map(),copy=value=>structuredClone(value);
const active=()=>['lakebase','apps'].includes(S.ui.route),key=u=>u.kind+':'+(u.id||'new');
let request,writing=0,refreshing=0;
export const localProjectsState=()=>S.ui.localProjects||={status:'idle'};
function paint(){if(active())render();}
function read(fn){refreshing++;try{return fn();}finally{refreshing--;}}
function write(fn,u){writing++;try{return fn();}catch(error){if(u?.draft)try{fresh(u);}catch{}throw error;}finally{writing--;}}
function clearTimer(u){clearTimeout(timers.get(key(u)));timers.delete(key(u));}
function redact(u){
 clearTimer(u);if(u.draft)for(const name of Object.keys(u.draft))delete u.draft[name];
 if(u.resource)for(const name of Object.keys(u.resource))delete u.resource[name];
 if(u.list)u.list.length=0;
 Object.assign(u,{status:'error',resource:null,draft:null,list:[],dialog:null,dialogOpener:null,error:'This local definition is unavailable. Existing local data and stored drafts were preserved.',notice:null,draftError:null,dirty:false,needsPersist:false,conflict:false,signature:'',baseline:null,canEdit:false,busy:false});
 sessions.delete(key(u));if(S.ui.localProjects===u)request?.abort();paint();
}
const configOf=resource=>({...copy(resource.config),name:resource.name});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function adopt(u,resource){Object.assign(u,{resource,draft:configOf(resource),baseline:resource.revision,canEdit:resource.canEdit||resource.canRestore,dirty:false,needsPersist:false,conflict:false,error:null,draftError:null,status:'ready'});}
function observe(u,resource,stored,{force=false}={}){
 u.canEdit=resource?!!(resource.canEdit||resource.canRestore):stored.canEdit===true;
 const changed=!!resource&&resource.revision!==u.baseline||stored.signature!==u.signature;
 if(!force&&u.draft&&changed&&(u.dirty||u.needsPersist||u.busy)){u.conflict=true;if(resource)u.resource={...resource,canEdit:false};u.notice='The saved definition or stored draft changed. Both drafts were preserved.';return;}
 if(force||!u.draft||changed){
  if(resource)adopt(u,resource);else Object.assign(u,{resource:null,draft:copy(localProjects.defaults(u.kind)),baseline:null,dirty:true,needsPersist:false,conflict:false,error:null,draftError:null,status:'ready'});
  if(stored.value&&!resource?.deletedAt){u.draft=copy(stored.value);u.baseline=stored.baseline;u.dirty=u.isNew||!same(u.draft,configOf(resource));u.conflict=!!resource&&stored.baseline!==resource.revision;u.notice='Recovered local definition draft.';}
  u.signature=stored.signature;
 }
 if(resource)u.resource={...resource,canEdit:resource.canEdit&&!u.conflict};
}
function fresh(u){if(!u?.draft)return;return read(()=>{try{const resource=u.id?localProjects.getCurrent(u.kind,u.id,{trash:u.trash}):null,stored=localProjects.readDraft(u.kind,u.id||null,{trash:u.trash});observe(u,resource,stored);u.status='ready';return u.resource;}catch(error){redact(u);throw error;}});}
function observedDraft(u){return read(()=>{try{return localProjects.readDraft(u.kind,u.id||null,{trash:u.trash});}catch(error){redact(u);throw error;}});}
function assertEdit(u){if(!u?.draft||u.busy)throw Error('Open a local definition first.');fresh(u);if(u.trash||u.resource?.deletedAt||u.conflict||!u.canEdit)throw Error('This definition changed or is read-only. Your draft is preserved.');}
function persist(u){
 clearTimer(u);if(!u?.draft)return false;
 try{fresh(u);if(!u.needsPersist)return true;if(u.conflict)throw Error('Resolve the stored draft conflict first.');if(!u.canEdit||u.trash)throw Error('This local definition is read-only.');
  const unchanged=!u.isNew&&!u.dirty;
  const saved=write(()=>unchanged?localProjects.clearDraft(u.kind,u.id,{expectedRevision:u.baseline,expectedDraft:u.signature}):localProjects.persistDraft(u.kind,u.id||null,{value:u.draft,baseline:u.baseline,expectedDraft:u.signature}),u);
  if(unchanged?saved.value!==null:saved.baseline!==u.baseline||!same(saved.value,u.draft)){u.conflict=true;if(u.resource)u.resource.canEdit=false;throw Error('The stored draft changed after autosave. Both drafts were preserved.');}
  u.signature=saved.signature;u.needsPersist=false;u.draftError=null;return true;
 }catch(error){if(u.draft){u.draftError=error.message;u.notice='Draft remains in memory: '+error.message;}return false;}
}
export function flushLocalProjectDrafts(){for(const u of sessions.values())persist(u);}
export function cancelLocalProjects(){request?.abort();request=null;flushLocalProjectDrafts();}
function list(kind,trash){const rows=read(()=>localProjects.list(kind,{trash})),context=read(()=>localProjects.readDraft(kind,null));return {kind,id:'',isNew:false,showTrash:trash,trash,list:rows,status:'list',canEdit:context.canEdit===true,error:null};}
function routeState(){
 const kind=S.ui.route,p=S.ui.params||{};if(!['lakebase','apps'].includes(kind))throw Error('Unsupported local definition route.');
 if(p.new!==undefined&&p.new!=='1'||p.trash!==undefined&&p.trash!=='1'||p.id!==undefined&&(typeof p.id!=='string'||!p.id)||p.new==='1'&&(p.id!==undefined||p.trash==='1'))throw Error('This local definition route is unavailable.');
 return {kind,id:p.id||'',isNew:p.new==='1',trash:p.trash==='1'};
}
export async function loadLocalProjects({ignoreDraft=false}={}){
 cancelLocalProjects();const ctl=request=new AbortController();let route;
 try{route=routeState();}catch{S.ui.localProjects={kind:S.ui.route,status:'error',error:'This local definition route is unavailable.',list:[]};paint();return;}
 if(!route.id&&!route.isNew){S.ui.localProjects={...route,status:'loading',list:[]};paint();try{const loaded=list(route.kind,route.trash);if(request===ctl&&!ctl.signal.aborted)S.ui.localProjects=loaded;}catch{redact(S.ui.localProjects);}if(request===ctl)paint();return;}
 const k=key(route);let u=sessions.get(k);if(!u||ignoreDraft){u={...route,status:'loading',signature:'null:0',baseline:null,dirty:false,needsPersist:false,conflict:false,busy:false,canEdit:false};sessions.set(k,u);}u.trash=route.trash;S.ui.localProjects=u;u.status='loading';u.error=null;paint();
 try{const pending=read(()=>u.id?localProjects.getCurrent(u.kind,u.id,{trash:u.trash}):null),resource=await Promise.resolve(pending);if(request!==ctl||ctl.signal.aborted||!active())return;const stored=read(()=>localProjects.readDraft(u.kind,u.id||null,{trash:u.trash}));observe(u,resource,stored,{force:!u.draft||ignoreDraft});fresh(u);u.status='ready';}catch{if(request!==ctl||ctl.signal.aborted)return;redact(u);}if(request===ctl){paint();if(u.status==='ready'&&u.isNew&&u.kind==='lakebase'&&!u.dialog)focus(u.canEdit&&!u.conflict?'[data-focus="lp-name"]':'.local-project-modal [data-a="lpCancelNew"]');}
}
function syncButtons(u){document.querySelectorAll?.('[data-a="lpSave"]').forEach(el=>el.disabled=!u.dirty||!u.canEdit||u.conflict||u.busy||u.trash);}
function mark(u){u.dirty=u.isNew||!same(u.draft,configOf(u.resource));u.needsPersist=true;u.error=null;u.notice=null;clearTimer(u);timers.set(key(u),setTimeout(()=>{persist(u);paint();},300));syncButtons(u);}
function handle(fn){const u=localProjectsState();try{const result=fn(u);if(result?.then)return result.catch(error=>{if(u.draft){u.error=error.message;if(u.dialog)u.dialog.error=error.message;}paint();throw error;});return result;}catch(error){if(u.draft){u.error=error.message;if(u.dialog)u.dialog.error=error.message;}paint();}}
function openDialog(u,type,{expectedDraft=u.signature,expectedRevision=u.resource?.revision??null}={}){u.error=null;u.dialogOpener=focusKey(document.activeElement);u.dialog={type,expectedDraft,expectedRevision};paint();focus('[data-a="lpCloseDialog"]');}
function closeDialog(u){const opener=u.dialogOpener;u.dialog=null;u.dialogOpener=null;paint();focus(opener);}
function afterCommit(u){try{return read(()=>{const resource=localProjects.getCurrent(u.kind,u.id,{trash:u.trash}),stored=localProjects.readDraft(u.kind,u.id,{trash:u.trash});observe(u,resource,stored,{force:true});fresh(u);});}catch(error){redact(u);throw error;}}
function save(u){
 assertEdit(u);const oldKey=key(u),result=write(()=>u.isNew?localProjects.create(u.kind,u.draft,{expectedDraft:u.signature}):localProjects.save(u.kind,u.id,{value:u.draft,expectedRevision:u.baseline,expectedDraft:u.signature}),u);
 clearTimer(u);u.id=result.id;u.isNew=false;u.trash=false;try{afterCommit(u);}catch(error){sessions.delete(oldKey);throw error;}sessions.delete(oldKey);sessions.set(key(u),u);u.dialog=null;u.notice=u.dirty?'Definition saved locally; a concurrent draft was recovered.':'Definition saved locally.';const href='#/'+u.kind+'?id='+encodeURIComponent(u.id);if(location.hash!==href)location.hash=href;else paint();
}
function lifecycle(u,method){assertEdit(u);if(u.isNew||u.dirty||u.conflict)throw Error('Save the current definition before simulating.');write(()=>localProjects[method](u.kind,u.id,{expectedRevision:u.baseline,expectedDraft:u.signature}),u);clearTimer(u);afterCommit(u);u.notice=u.dirty?'Local receipt recorded; a concurrent draft was recovered.':'Local simulation receipt recorded. No native resource or compute was created.';paint();}
function setField(u,field,value){assertEdit(u);const allowed=u.kind==='lakebase'?['name','usagePolicy','postgresVersion']:['name','description','template','framework','authorizationReviewed'];if(!allowed.includes(field))throw Error('Unsupported local field.');if(u.id&&field==='name'&&u.kind==='apps'||u.id&&field==='postgresVersion')throw Error('This field is immutable after creation.');if(u.draft[field]===value)return;u.draft[field]=value;mark(u);}
export const LPA={
 lpRetry:()=>loadLocalProjects(),lpSave:()=>handle(save),lpSimulate:()=>handle(u=>lifecycle(u,'simulate')),lpStop:()=>handle(u=>lifecycle(u,'stop')),
 lpField:el=>handle(u=>setField(u,el.dataset.field,el.type==='checkbox'?el.checked:el.value)),
 lpResources:el=>handle(u=>{assertEdit(u);if(u.kind!=='apps')throw Error('Resources belong to the local App definition.');u.draft.resourceLabels=el.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);mark(u);}),
 lpTags:el=>handle(u=>{assertEdit(u);if(u.kind!=='lakebase')throw Error('Tags belong to the local Datacube Database definition.');const old=new Map((u.draft.tags||[]).map(tag=>[tag.key,tag]));u.draft.tags=el.value.split(/\r?\n/).filter(value=>value.trim()).map(value=>{const i=value.indexOf('='),key=(i<0?value:value.slice(0,i)).trim();return {...old.get(key),key,value:i<0?'':value.slice(i+1)};});mark(u);}),
 lpEditTags:()=>handle(u=>{assertEdit(u);u.tagsEditor=true;paint();focus('[data-focus="lp-tags"]');}),lpCloseTags:()=>{const u=localProjectsState();u.tagsEditor=false;paint();focus('[data-a="lpEditTags"]');},
 lpRemoveTag:el=>handle(u=>{assertEdit(u);const index=Number(el.dataset.index);if(u.kind!=='lakebase'||!Number.isInteger(index)||index<0||index>=u.draft.tags.length)throw Error('Choose a local tag.');u.draft.tags.splice(index,1);mark(u);paint();}),
 lpNext:()=>handle(u=>{assertEdit(u);if(u.kind!=='apps')return;if(u.draft.step===1&&(!u.draft.template?.trim()||!u.draft.framework?.trim()))throw Error('Choose a local template and framework.');if(u.draft.step===3&&!u.draft.authorizationReviewed)throw Error('Review the local authorization statement first.');if(u.draft.step>=4)return;u.draft.step++;mark(u);paint();focus('[data-focus="'+(['lp-template','lp-resources','lp-auth','lp-name'][u.draft.step-1])+'"]');}),
 lpBack:()=>handle(u=>{assertEdit(u);if(u.kind!=='apps'||u.draft.step<=1)return;u.draft.step--;mark(u);paint();focus('[data-focus="'+(['lp-template','lp-resources','lp-auth','lp-name'][u.draft.step-1])+'"]');}),
 lpCancelNew:()=>handle(u=>{if(!u.isNew)return;fresh(u);persist(u);location.hash='#/'+u.kind;}),
 lpCopyRef:()=>handle(async u=>{fresh(u);if(!u.resource)throw Error('Open a saved local definition.');await navigator.clipboard.writeText(u.resource.id);u.notice='Local reference copied.';paint();}),
 lpReload:()=>handle(u=>{fresh(u);if(u.trash)throw Error('Restore this definition before discarding a draft.');const observed=observedDraft(u);openDialog(u,'reload',{expectedDraft:observed.signature});}),
 lpTrash:()=>handle(u=>{fresh(u);if(u.isNew||u.dirty||u.conflict||u.trash||!u.canEdit)throw Error('Save or reload a writable definition first.');openDialog(u,'trash');}),
 lpRestore:()=>handle(u=>{fresh(u);if(!u.trash||!u.resource?.canRestore)throw Error('Open a restorable local definition.');openDialog(u,'restore');}),
 lpCloseDialog:()=>closeDialog(localProjectsState()),
 lpConfirm:()=>handle(async u=>{
  const d=u.dialog;if(!d)throw Error('Open a confirmation first.');clearTimer(u);fresh(u);const stored=observedDraft(u);
  if(stored.signature!==d.expectedDraft||(u.resource?.revision??null)!==d.expectedRevision)throw Error('The definition or stored draft changed. Reopen the confirmation.');
  if(d.type==='reload'){if(!u.canEdit||u.trash)throw Error('This local definition is read-only. Your draft is preserved.');write(()=>localProjects.clearDraft(u.kind,u.id||null,{expectedDraft:d.expectedDraft,expectedRevision:d.expectedRevision}),u);u.needsPersist=false;await loadLocalProjects({ignoreDraft:true});return;}
  if(u.isNew||u.dirty||u.conflict||!u.canEdit)throw Error('The definition changed. Save or reload before confirming.');
  const result=write(()=>d.type==='restore'?localProjects.restore(u.kind,u.id,{expectedRevision:d.expectedRevision,expectedDraft:d.expectedDraft}):localProjects.remove(u.kind,u.id,{expectedRevision:d.expectedRevision,expectedDraft:d.expectedDraft}),u);u.dialog=null;u.needsPersist=false;u.dirty=false;u.trash=!!result.deletedAt;afterCommit(u);location.hash='#/'+u.kind+'?id='+encodeURIComponent(u.id)+(u.trash?'&trash=1':'');
 })
};
export const LPI={lpField:LPA.lpField,lpResources:LPA.lpResources,lpTags:LPA.lpTags};
window.addEventListener('local:state',()=>{if(writing||refreshing)return;for(const u of sessions.values())if(u.draft)try{fresh(u);}catch{}const state=S.ui.localProjects;if(active()&&state?.status==='list')try{Object.assign(state,list(state.kind,state.showTrash));}catch{redact(state);}paint();});
window.addEventListener('pagehide',flushLocalProjectDrafts);
document.addEventListener('keydown',event=>{if(!active())return;const u=localProjectsState();if(event.key==='Escape'&&u.dialog){event.preventDefault();LPA.lpCloseDialog();return;}if(event.key==='Escape'&&u.status==='ready'&&u.isNew&&u.kind==='lakebase'){event.preventDefault();LPA.lpCancelNew();return;}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'&&u.draft){event.preventDefault();if(!u.dialog)LPA.lpSave();}});

