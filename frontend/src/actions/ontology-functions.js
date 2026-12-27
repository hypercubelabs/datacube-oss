import {phrase} from '../core/i18n.js';
import {openResourceMenu} from './resource-lifecycle-menu.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
import {S} from '../core/store.js';
import {friendlyError} from '../real/friendly.js';
import {sessionInfo} from '../core/session-info.js';
import {functionsState as F,functionApi as api,freshFunctionDraft,functionHref as href,markFunctionDirty,functionTypeLabel} from '../services/ontology-functions.js';
import {ontologyApi} from '../services/ontology-api.js';
import {realState} from '../services/dx-real.js';
import {loadPeople} from '../services/people.js';
import {openForm,openConfirm} from './dx-dialog.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
const message=e=>e?.details?.some(d=>d.field==='usedBy')?lt.functionUsed:e?.details?.some(d=>d.field==='executions')?lt.functionRunning:e?.status===400&&e.code==='invalid_schema'?phrase('The function was not saved. Check the resource imports, names and types, then try again.'):friendlyError(e);
const active=()=>S.ui.route==='ontology';
let pollController,loadEpoch=0,deleteIntent=0,sessionKey='';
const edits=new Map();
const remember=()=>{if(F.fn&&F.draft&&F.dirty)edits.set(F.fn.id,{revision:F.draftRevision,draft:structuredClone(F.draft)});};
export function cancelFunctions(){deleteIntent++;remember();pollController?.abort();loadEpoch++;}
async function runtimes(signal){
 const rows=await api.runtimes(signal);
 return rows.filter(r=>r.name==='node-22'||r.name==='python-3.12-data').map(r=>({...r,label:r.name+'@'+r.version}));
}
export async function loadFunctions(signal){
 const principal=sessionInfo.get(),nextSession=JSON.stringify([principal.tenantId,principal.workspaceId,principal.subjectId]);
 if(sessionKey&&nextSession!==sessionKey){edits.clear();Object.assign(F,{items:[],summaries:{},fn:null,id:null,draft:null,draftRevision:null,dirty:false,canEdit:false,preview:null,args:{},objects:{}});}
 sessionKey=nextSession;
 remember();pollController?.abort();const epoch=++loadEpoch,p=S.ui.params||{},id=p.view==='function'?p.f:null;
 const same=F.id===id,oldDraft=same&&F.dirty?F.draft:null;
 Object.assign(F,{status:'loading',error:'',conflicted:false,id,...(!same?{fn:null,draft:null,dirty:false,preview:null,args:{},objects:{},versions:[],insights:null}:{} )});
 if(active())render();
 try{
  const [page,available]=await Promise.all([api.list(signal),runtimes(signal)]);await loadPeople(signal);
  if(signal.aborted||epoch!==loadEpoch)return;
  F.items=page.items;F.runtimes=available;
  if(id){
   const [fn,versions,insights]=await Promise.all([api.get(id,signal),api.versions(id,signal),api.insights(id,signal)]);
   let draft=null,canEdit=false;
   try{draft=await api.draft(id,signal);canEdit=true;}catch(e){if(e.status!==403)throw e;}
   if(signal.aborted||epoch!==loadEpoch)return;
   const pending=canEdit?(oldDraft?{revision:F.draftRevision,draft:oldDraft}:edits.get(id)):null;
   if(!canEdit)edits.delete(id);
   Object.assign(F,{fn,versions,insights,canEdit,draft:pending?.draft||draft?.draft||null,draftRevision:pending?.revision??draft?.revision??fn.revision,dirty:!!pending});
   if(pending&&pending.revision!==fn.revision){F.conflicted=true;F.error=phrase('The function changed while you were editing. Your changes are kept in this tab. Refresh after copying them, then review the newer draft.');}
   if(!F.draft&&canEdit&&p.tab==='editor'){
    F.draft=freshFunctionDraft(fn.language,fn.apiName,F.runtimes.find(r=>r.language===fn.language)?.label||'');F.dirty=true;
    const published=versions.find(v=>v.version===fn.latestVersion);
    if(published){F.draft={runtime:published.runtime,entrypoint:published.entrypoint,parameters:published.parameters,output:published.output,configuration:published.configuration||{timeoutSeconds:30,memoryMiB:256},source:fn.language==='python'?'# Paste the original source to create an editable draft.\n':phrase('// Paste the original source to create an editable draft.\n')};F.error=phrase('This function was published before saved drafts were available. Paste its original source to create the first editable draft. Published versions remain available.');}
   }
   await loadArgumentObjects(signal);
  }else{
   // Isolated summaries: a version without permission does not become an invented signature.
   await Promise.all(F.items.map(async f=>{
    try{const [versions,insights]=await Promise.all([api.versions(f.id,signal),api.insights(f.id,signal)]);if(epoch===loadEpoch)F.summaries[f.id]={versions,insights};}
    catch{if(epoch===loadEpoch)delete F.summaries[f.id];}
   }));
  }
  if(signal.aborted||epoch!==loadEpoch)return;F.status='ready';
  if(id&&F.preview?.state==='running')pollPreview(F.preview.id,id);
 }catch(e){if(signal.aborted||epoch!==loadEpoch)return;F.status='error';F.error=message(e);if([401,403,404].includes(e.status)){F.fn=null;F.draft=null;F.canEdit=false;F.dirty=false;edits.delete(id);}}
 if(active())render();
}
async function loadObjectType(type,signal,more=false){
 const previous=F.objects[type];
 try{const page=await ontologyApi.objects({type,limit:100,cursor:more?previous?.nextCursor:undefined,signal});if(signal?.aborted)return;F.objects[type]={...page,items:more?[...(previous?.items||[]),...page.items]:page.items};}
 catch(e){if(!signal?.aborted)F.objects[type]={items:previous?.items||[],error:message(e)};}
}
async function loadArgumentObjects(signal){
 await Promise.all([...new Set((F.draft?.parameters||[]).filter(p=>p.objectType).map(p=>p.objectType))].map(type=>loadObjectType(type,signal)));
}
const refresh=()=>loadFunctions(new AbortController().signal);
async function busy(work){if(F.busy||F.conflicted)return;F.busy=true;F.error='';render();try{await work();}catch(e){F.error=message(e);if(e.status===409||e.status===412){F.conflicted=true;F.error+=phrase(' Your draft is kept. Copy your changes before refreshing; then review the current revision.');}}finally{F.busy=false;if(active())render();}}
async function save(){
 if(!F.fn||!F.draft)throw new Error(phrase('No editable draft.'));
 const id=F.id,source=structuredClone(F.draft),revision=F.draftRevision;
 const result=await api.save(id,source,revision);
 edits.delete(id);
 if(F.id!==id)return;
 F.fn.revision=result.revision;
 F.draftRevision=result.revision;
 if(JSON.stringify(F.draft)===JSON.stringify(source))F.dirty=false;
 toast(phrase('Draft saved'));
}
async function confirmDelete(id){
 if(F.busy)return;const epoch=loadEpoch,intent=++deleteIntent,view=location.hash;let fn;
 try{fn=await api.get(id);}catch(e){if(active()&&epoch===loadEpoch&&intent===deleteIntent&&location.hash===view)toast(message(e),true);return;}
 if(!active()||epoch!==loadEpoch||intent!==deleteIntent||location.hash!==view)return;
 openConfirm({title:lt.functionTitle,text:lt.functionConfirm(fn.displayName),label:lt.delete,async run(){try{await api.lifecycle(id,'deleted',fn.revision);edits.delete(id);toast(lt.functionDeleted);if(active()&&location.hash===view){if(F.id===id){F.dirty=false;location.hash='#/ontology?view=functions';}else await refresh();}}catch(e){return message(e);}}});
}
function create(){
 if(!F.runtimes.length){F.error=phrase('No Functions runtime is available in this installation.');render();return;}
 const choices=language=>F.runtimes.filter(r=>r.language===language).map(r=>[r.label,r.label]);
 openForm({title:phrase('New function'),label:phrase('Create'),vals:{displayName:'',apiName:'',description:'',language:'typescript',runtime:choices('typescript')[0]?.[0]||''},
  fields:v=>[{key:'displayName',label:phrase('Name'),req:true},{key:'apiName',label:phrase('API name'),req:true,hint:phrase('Start with a lowercase letter; use letters and numbers.')},{key:'description',label:phrase('Description'),type:'textarea'},{key:'language',label:phrase('Language'),type:'select',options:[['typescript','TypeScript'],['python',phrase('Python')]]},{key:'runtime',label:phrase('Runtime'),type:'select',req:true,options:choices(v.language),hint:v.language==='python'?phrase('Includes numpy and pandas.'):'Node.js 22'}],
  onChange(v,key){if(key==='language')v.runtime=choices(v.language)[0]?.[0]||'';},
  async run(v){
   if(!/^[a-z][A-Za-z0-9]{0,62}$/.test(v.apiName))return phrase('Enter a valid API name.');
   if(!v.displayName.trim()||v.displayName.trim().length>256)return phrase('Enter a name of 1 to 256 characters.');
   if(!choices(v.language).some(r=>r[0]===v.runtime))return phrase('Select an available runtime for this language.');
   const fn=await api.create({apiName:v.apiName,displayName:v.displayName.trim(),...(v.description.trim()?{description:v.description.trim()}:{}),language:v.language});
   try{await api.save(fn.id,freshFunctionDraft(v.language,v.apiName,v.runtime),fn.revision);}catch(e){toast(phrase('Function created; the initial draft could not be saved. Open the editor to save it.'),true);}
   location.hash=href(fn.id,'editor');
  }});
}
function addParameter(){
 const types=realState.types;
 openForm({title:phrase('Add input / resource import'),label:phrase('Add'),vals:{name:'',type:'object',objectType:types[0]?.id||'',links:'',description:''},
  fields:v=>[{key:'name',label:phrase('Input name'),req:true},{key:'type',label:phrase('Type'),type:'select',options:['object','objectList','string','integer','double','decimal','boolean','date','timestamp']},...(['object','objectList'].includes(v.type)?[{key:'objectType',label:phrase('Object type'),type:'select',req:true,options:types.map(t=>[t.id,t.displayName])},{key:'links',label:phrase('Read links (comma separated)'),hint:phrase('Available: ')+(types.find(t=>t.id===v.objectType)?.relations.map(r=>r.name).join(', ')||'none')}]:[]),{key:'description',label:phrase('Description')}],
  run(v){
   if(!/^[a-z][A-Za-z0-9]{0,62}$/.test(v.name)||F.draft.parameters.some(p=>p.name===v.name))return phrase('Use a unique API name for this input.');
   if(F.draft.parameters.length>=20)return phrase('A function accepts at most 20 inputs.');
   const p={name:v.name,type:v.type,...(v.description?{description:v.description}:{})};
   if(['object','objectList'].includes(v.type)){
    const type=types.find(t=>t.id===v.objectType);if(!type)return phrase('Choose a readable object type.');
    p.objectType=v.objectType;p.links=[...new Set(v.links.split(',').map(s=>s.trim()).filter(Boolean))];
    if(p.links.length>10||p.links.some(name=>!type.relations.some(r=>r.name===name)))return phrase('Select only links declared by this object type (at most 10).');
   }
   F.draft.parameters.push(p);markFunctionDirty();loadArgumentObjects().then(()=>render());
  }});
}
function argumentsOf(){
 const args={};for(const p of F.draft.parameters){const value=F.args[p.name];
  if(value===undefined||value===''||p.type==='objectList'&&!Array.isArray(value))throw new Error(phrase('Choose a value for ')+p.name+'.');
  if(p.type==='object')args[p.name]={type:'object',objectId:value};
  else if(p.type==='objectList')args[p.name]={type:'objectList',objectIds:value};
  else args[p.name]={type:p.type,value:p.type==='boolean'?value==='true':String(value)};
 }return args;
}
async function run(){
 const id=F.id;const result=await api.execute(id,structuredClone(F.draft),argumentsOf(),F.draftRevision);
 if(F.id!==id)return;F.preview=result;render();
 pollPreview(result.id,id);
}
function pollPreview(executionId,id){
 pollController?.abort();pollController=new AbortController();const signal=pollController.signal;
 const poll=async()=>{
  try{
   if(signal.aborted||F.id!==id)return;
   const result=await api.execution(executionId,signal);if(signal.aborted||F.id!==id)return;F.preview=result;render();
   if(result.state==='running'){setTimeout(poll,1000);return;}
   F.insights=await api.insights(id,signal);if(active()&&!signal.aborted)render();
  }catch(e){if(!signal.aborted&&F.id===id){F.error=message(e);render();}}
 };
 setTimeout(poll,700);
}
function publish(){
 if(F.conflicted)return;
 const id=F.id,revision=F.draftRevision,latest=F.versions.find(v=>v.version===F.fn.latestVersion),d=structuredClone(F.draft);
 const signature=v=>(v?.parameters||[]).map(p=>p.name+': '+functionTypeLabel(p)).join(', ')||phrase('No inputs');
 const note=phrase`Inputs: ${signature(latest)} → ${signature(d)}. Output: ${latest?functionTypeLabel(latest.output):phrase('Not published')} → ${functionTypeLabel(d.output)}. ${F.insights?.usedByCount||0} consumers use the previous version. They remain pinned to that version until explicitly updated.`;
 const parts=(F.fn.latestVersion||'1.0.0').split('.').map(Number);if(F.fn.latestVersion)parts[1]++,parts[2]=0;
 openForm({title:phrase('Publish version'),label:phrase('Publish version'),note,vals:{version:parts.join('.')},fields:[{key:'version',label:phrase('Version'),req:true,hint:phrase('Semantic version, for example 1.0.0.')}],async run(v){
  if(!/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(v.version))return phrase('Enter a valid semantic version.');
  await api.publish(id,d,v.version,revision);edits.delete(id);toast(phrase`Version ${v.version} published`);if(F.id===id){F.dirty=false;location.hash=href(id,'versions');}
 }});
}
export const OFA={
 ofUseInAction(){location.hash='#/actions?draft=1';toast(phrase('Add a rule and choose "Calculate with Function" to use this Function.'));},
 // DAT-266 (ONT-18): Workshop lists the modules; the one chosen opens in the editor with the Function widget dialog for this version.
 ofUseInWorkshop(el){if(!el.dataset.version)return;location.hash=`#/workshop?fn=${encodeURIComponent(F.id)}&fv=${encodeURIComponent(el.dataset.version)}`;},
 ofNew:create,ofRefresh(){if(F.dirty){openConfirm({title:phrase('Reload draft?'),text:phrase('Reload discards the unsaved changes in this tab.'),label:phrase('Reload'),run(){edits.delete(F.id);F.dirty=false;refresh();}});return;}return refresh();},
 ofParameterAdd:addParameter,ofParameterRemove(el){F.draft.parameters.splice(Number(el.dataset.index),1);markFunctionDirty();render();},
 ofSave:()=>busy(save),ofRun:()=>busy(run),ofPublish:publish,
 ofMoreObjects:async el=>{await loadObjectType(el.dataset.type,undefined,true);render();},
 ofRowMenu(el){openResourceMenu(el,()=>confirmDelete(el.dataset.id));},
 ofDeleteRow(el){return confirmDelete(el.dataset.id);},
 ofLifecycle(el){const status=el.dataset.status,id=F.id,revision=F.fn.revision;if(status==='deleted')return confirmDelete(id);
  openConfirm({title:status==='deleted'?phrase('Delete function?'):phrase('Deprecate function?'),text:status==='deleted'?phrase('Only functions without consumers can be deleted. Published records and audit history are retained.'):phrase('Existing consumers remain pinned to their selected versions. No new version can be published.'),label:status==='deleted'?phrase('Delete'):phrase('Deprecate'),danger:true,async run(){await api.lifecycle(id,status,revision);F.dirty=false;edits.delete(id);if(status==='deleted')location.hash='#/ontology?view=functions';else await refresh();}});
 },
};
export const OFI={
 ofVersion(el){location.hash=href(F.id,S.ui.params.tab||'overview')+'&version='+encodeURIComponent(el.value);},
 ofSearch(el){F.q=el.value;render();},
 ofDraftField(el){F.draft[el.dataset.key]=el.value;markFunctionDirty();},
 ofConfiguration(el){F.draft.configuration??={timeoutSeconds:30,memoryMiB:256};F.draft.configuration[el.dataset.key]=Number(el.value);markFunctionDirty();},
 ofOutput(el){F.draft.output={type:el.value,...(el.value==='list'?{itemType:'string'}:{}),...(['object','objectList'].includes(el.value)?{objectType:realState.types[0]?.id||''}:{})};markFunctionDirty();render();},
 ofOutputItem(el){F.draft.output.itemType=el.value;markFunctionDirty();},ofOutputType(el){F.draft.output.objectType=el.value;markFunctionDirty();},
 ofArgument(el){F.args[el.dataset.name]=el.multiple?Array.from(el.selectedOptions,o=>o.value):el.value;},
};
window.addEventListener('beforeunload',e=>{if(F.dirty||edits.size){e.preventDefault();e.returnValue='';}});
