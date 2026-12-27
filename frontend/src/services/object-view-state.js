import {request,mutate,change,pagePath,segment,fetchFile} from '../real/api.js';
import {ontologyApi} from './ontology-api.js';
import {OBJECT_VIEW as t} from '../core/object-view-strings.js';
import {actionsApi} from './actions-api.js';
import {objectTitles} from './action-labels.js';
import {t as tr} from '../core/i18n.js';
import {serverRefusal} from './server-refusal.js';

export const objectViewApi={
  // DAT-248 (ONT-17): kind 'panel' is the panel view (Map and Workshop); without it, the full view of the object page.
  async get(type,signal,kind='full'){return (await request(`/v1/object-types/${segment(type)}/view-layout${kind==='panel'?'?view=panel':''}`,{signal})).body;},
  async publish(type,body,revision,kind='full'){return (await mutate(`/v1/object-types/${segment(type)}/view-layout/versions${kind==='panel'?'?view=panel':''}`,body,{etag:`"${revision}"`})).body;},
  async comments(id,{state,cursor,signal}={}){const path=pagePath(`/v1/objects/${segment(id)}/comment-threads`,cursor,50);return (await request(path+(state&&state!=='all'?'&state='+encodeURIComponent(state):''),{signal})).body;},
  async comment(id,{thread,comment,text,operation='create'},signal){
    const base=`/v1/objects/${segment(id)}/comment-threads`,url=thread?`${base}/${segment(thread)}`:base;
    const path=operation==='reply'?url+'/comments':operation==='edit'||operation==='delete'?url+'/comments/'+segment(comment):operation==='resolve'||operation==='reopen'?url+':'+operation:url;
    return (await change(path,{method:operation==='edit'?'PATCH':operation==='delete'?'DELETE':'POST',...(text!==undefined?{body:{text}}:{}),signal})).body;
  },
};
export const viewError=e=>[403,404].includes(e?.status)?t.noAccess:[409,412].includes(e?.status)?t.changed:e?.status===503&&e.serverMessage?serverRefusal(e.serverMessage):t.failed;
let active=null;
const uiLayout=layout=>({tabs:layout.tabs.map(tab=>({...tab,widgets:tab.widgets.map(widget=>({...widget,w:widget.width===6?'half':'full'}))}))});
export const objectView=type=>active&&(!type||active.type.id===type)?active:null;
export function clearObjectView(){if(active)for(const entry of active.media.values())if(entry.url)URL.revokeObjectURL(entry.url);active=null;}
export function beginObjectView(type,record,signal,kind='full'){
  clearObjectView();active={type,record,signal,kind,status:'loading',data:null,draft:null,error:'',saving:false,media:new Map(),comments:{status:'idle',items:[],counts:null,nextCursor:null,filter:'open',text:'',error:'',busy:false},links:{status:'idle',items:[],nextCursor:null,error:'',objects:new Map()},history:{status:'idle',items:[],nextCursor:null,error:'',titles:{}}};return active;
}
export async function loadObjectLayout(){
  const view=active;if(!view||view.signal?.aborted)return;
  view.status='loading';view.error='';
  try{const data=await objectViewApi.get(view.type.id,view.signal,view.kind);if(active!==view||view.signal?.aborted)return;
    if(!data?.layout?.tabs?.length||!Number.isInteger(data.revision))throw Error();view.data=data;view.status='ready';
  }catch(e){if(active===view&&!view.signal?.aborted){view.status='error';view.data=null;view.error=viewError(e);}}
}
export function savedObjectLayout(type){const view=objectView(type);return view?.draft||view?.data&&uiLayout(view.data.layout)||null;}
// DAT-248 (OBJ-01): "Restore default" returns to the default view that the server sends along with the layout (standard), never a copy of the screen.
export function standardViewLayout(){const view=active;return view?.data?.standard?.tabs?.length?uiLayout(view.data.standard):null;}
export function startViewDraft(){const view=active;if(!view?.data?.canEdit||view.status!=='ready')return false;view.draft=uiLayout(view.data.layout);view.error='';return true;}
export function discardViewDraft(){if(active){active.draft=null;active.error='';}}
export function changeViewDraft(type,fn){const view=objectView(type);if(!view?.draft||!view.data.canEdit||view.saving)throw Error(t.readonly);const next=structuredClone(view.draft);fn(next);view.draft=next;}
export const layoutBody=(layout,typeVersion)=>({typeVersion,tabs:layout.tabs.map(tab=>({id:tab.id,name:tab.name,widgets:tab.widgets.map(w=>({id:w.id,kind:w.kind,width:w.w==='half'?6:12,...(w.title?{title:w.title}:{}),...(w.binding?{binding:w.binding}:{})}))}))});
export async function publishViewDraft(){
  const view=active;if(!view?.draft||view.saving)return false;view.saving=true;view.error='';
  try{const data=await objectViewApi.publish(view.type.id,layoutBody(view.draft,view.type.ref),view.data.revision,view.kind);if(active!==view)return false;view.data=data;view.draft=null;return true;}
  catch(e){if(active===view)view.error=e?.status===400?t.invalidLayout:viewError(e);return false;}finally{view.saving=false;}
}
export async function loadObjectComments({more=false,filter}={}){
  const view=active;if(!view||view.signal?.aborted)return;const c=view.comments;
  if(filter)c.filter=filter;
  if(more&&(c.status==='loading'||!c.nextCursor))return;
  const generation=c.generation=(c.generation||0)+1;
  c.status='loading';c.error='';if(!more){c.items=[];c.counts=null;c.nextCursor=null;c.canModerate=false;}
  try{const page=await objectViewApi.comments(view.record.id,{state:c.filter,cursor:more?c.nextCursor:undefined,signal:view.signal});if(active!==view||view.signal?.aborted||c.generation!==generation)return;
    if(!Array.isArray(page?.items))throw Error();c.items=more?[...c.items,...page.items]:page.items;c.counts=page.counts;c.nextCursor=page.nextCursor;c.canModerate=more?c.canModerate||page.canModerate===true:page.canModerate===true;c.status='ready';
  }catch(e){if(active===view&&!view.signal?.aborted&&c.generation===generation){c.items=[];c.counts=null;c.nextCursor=null;c.status='error';c.error=[403,404].includes(e?.status)?t.noAccess:t.commentFailed;}}
}
export async function changeObjectComment(options){
  const view=active;if(!view||view.comments.busy||view.signal?.aborted)return t.noAccess;
  if(options.text!==undefined&&(!options.text.trim()||options.text.length>2000))return t.textRequired;
  view.comments.busy=true;
  try{await objectViewApi.comment(view.record.id,options,view.signal);if(active!==view)return t.noAccess;view.comments.text='';await loadObjectComments();}
  catch(e){if(active===view){view.comments.items=[];view.comments.counts=null;view.comments.nextCursor=null;view.comments.status='error';view.comments.error=[403,404].includes(e?.status)?t.noAccess:t.commentFailed;}return view.comments.error||t.noAccess;}
  finally{view.comments.busy=false;}
}
/** `early`: the first page of links when the caller already asked for it. */
export async function loadObjectLinks({more=false,early=null}={}){
  const view=active;if(!view||view.signal?.aborted)return;const state=view.links;if(more&&!state.nextCursor)return;
  state.status='loading';state.error='';if(!more){state.items=[];state.objects.clear();state.nextCursor=null;}
  try{const page=await(early||ontologyApi.relations(view.record.id,{cursor:more?state.nextCursor:undefined,signal:view.signal}));if(active!==view||view.signal?.aborted)return;
    state.items=more?[...state.items,...page.items]:page.items;state.nextCursor=page.nextCursor;
    // A visible relation is not permission to expose every field of its other endpoint.
    const waiting=[...new Set(page.items.map(relation=>(relation.source.id===view.record.id?relation.target:relation.source).id))].filter(id=>!state.objects.has(id));
    // One at a time, a page of 50 took seconds (DAT-364).
    const read=async()=>{for(let id=waiting.shift();id;id=waiting.shift()){let record=null;try{record=await ontologyApi.object(id,view.signal);}catch{/* no permission for this one */}if(active!==view||view.signal?.aborted)return;state.objects.set(id,record);}};
    await Promise.all(Array.from({length:8},read));if(active!==view||view.signal?.aborted)return;
    state.status='ready';
  }catch(e){if(active===view&&!view.signal?.aborted){state.items=[];state.objects.clear();state.nextCursor=null;state.status='error';state.error=[403,404].includes(e?.status)?t.noAccess:t.linksFailed;}}
}
const imageTypes=new Set(['image/png','image/jpeg','image/gif','image/webp']);
const signature=(bytes,type)=>type==='image/png'?bytes.slice(0,8).join(',')==='137,80,78,71,13,10,26,10':type==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:type==='image/gif'?String.fromCharCode(...bytes.slice(0,6)).match(/^GIF8[79]a$/):type==='image/webp'?String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP':false;
export async function loadObjectImage(property){
  const view=active,value=view?.record.properties[property];if(!view||!value?.volume||!value.path||!value.digest||view.signal?.aborted)return;
  const old=view.media.get(property);if(old?.status==='loading')return;if(old?.url)URL.revokeObjectURL(old.url);
  const entry={status:'loading',url:null,error:''};view.media.set(property,entry);
  try{if(value.contentType&&!imageTypes.has(value.contentType))throw Error();
    const result=await fetchFile(`/v1/volumes/${segment(value.volume.id)}/files?path=${encodeURIComponent(value.path)}`,{signal:view.signal});
    if(result.blob.size>16*1024*1024||!imageTypes.has(result.blob.type)||value.contentType&&result.blob.type!==value.contentType)throw Error();
    const bytes=new Uint8Array(await result.blob.arrayBuffer());if(!signature(bytes,result.blob.type))throw Error();
    const hex=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
    if(value.digest!==hex&&value.digest!=='sha256:'+hex)throw Error();
    if(active!==view||view.signal?.aborted)return;entry.url=URL.createObjectURL(result.blob);entry.status='ready';
  }catch{if(active===view&&!view.signal?.aborted){entry.status='error';entry.error=t.mediaUnavailable;}}
}
// Read the action history from GET /v1/action-invocations?object= on the server.
// Each change includes its proposer, approver, timestamp and previous and new values.
export async function loadObjectHistory({more=false}={}){
  const view=active;if(!view||view.signal?.aborted)return;const h=view.history;
  if(h.status==='loading'||more&&!h.nextCursor)return;
  const generation=h.generation=(h.generation||0)+1,cursor=more?h.nextCursor:undefined;
  h.status='loading';h.error='';if(!more){h.items=[];h.nextCursor=null;}
  try{const page=await actionsApi.executions({object:view.record.id,cursor,limit:20,signal:view.signal});if(active!==view||view.signal?.aborted||h.generation!==generation)return;
    // Title of the other object of each bond created or undone (the open object already has its own).
    const id=view.record.id,titles=await objectTitles(page.items.flatMap(e=>e.changes.filter(c=>c.targetId&&(c.objectId===id||c.targetId===id)).map(c=>c.objectId===id?c.targetId:c.objectId)),more?h.titles:{},view.signal);
    if(active!==view||view.signal?.aborted||h.generation!==generation)return;
    h.items=more?[...h.items,...page.items]:page.items;h.titles=titles;h.nextCursor=page.nextCursor;h.status='ready';
  }catch(e){if(active===view&&!view.signal?.aborted&&h.generation===generation){h.status='error';h.error=[403,404].includes(e?.status)?t.noAccess:tr('objectHistory.failed');}}
}
