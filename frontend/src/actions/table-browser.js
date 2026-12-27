import {catalogApi,TABLE_NAME} from '../services/catalog-api.js';
import {activityApi,describeItem} from '../services/activity-api.js';
import {searchApi} from '../services/search-api.js';
import {resolveTableChoice,tablePathParts} from '../services/table-selection.js';
import {sessionInfo} from '../core/session-info.js';
import {volumesApi} from '../services/volumes-api.js';
import {t} from '../core/i18n.js';
import {createAssetFacets} from './asset-facets.js';

const validPath=(path,length)=>path.length===length&&path.every(part=>TABLE_NAME.test(part));
function choice(kind,name,path,id){
 const parts=String(path||'').split('.').filter(Boolean);
 const names=String(name||'').split('.');
 const depth={catalog:1,schema:2,table:3,volume:3}[kind];
 if(!parts.length&&names.length===depth)parts.push(...names);
 else if(parts.length===depth-1&&names.length===1)parts.push(name);
 const assetId=(kind==='volume'?/^vol-[a-f0-9-]{36}$/i:/^[a-f0-9-]{36}$/i).test(id||'')?id:'';
 return depth&&validPath(parts,depth)?{kind,name:parts.at(-1),path:parts.join('.'),assetId}:null;
}
// Catalog Explorer independent state; each request replaces and cancels the previous one.
export function createTableBrowser({signal,isActive,paint,onConfirm,onClose,asset='table'}){
 let request,timer,serial=0,disposed=false;
 const b={asset,view:'forYou',path:[],query:'',groups:[],loading:false,selected:null,error:'',cursor:''};
 const active=()=>!disposed&&!signal.aborted&&isActive();
 const begin=()=>{clearTimeout(timer);request?.abort();request=new AbortController();b.loading=true;b.error='';return {id:++serial,signal:request.signal};};
 const current=job=>active()&&job.id===serial&&!job.signal.aborted;
 const draw=()=>{if(active())paint();};
 const fail=(job,error)=>{if(current(job)){b.error=error?.tableChanged?t(asset==='volume'?'tableBrowser.volumeChanged':'tableBrowser.changed'):t('tableBrowser.failed');b.loading=false;draw();}};
 const dedupe=rows=>[...new Map(rows.filter(Boolean).map(row=>[row.path,row])).values()];
 async function resolve(row,signal){
  if(asset==='table')return resolveTableChoice(row.path,signal);
  if(!row.assetId)return null;
  try{
   const volume=await volumesApi.get(row.assetId,signal);
   if(volume.fullName!==row.path||volume.external||volume.workspaceId!==sessionInfo.get().workspaceId)return null;
   return {volumeId:volume.volumeId,catalog:volume.catalog,schema:volume.schema,volume:volume.name,volumePath:volume.fullName};
  }catch(error){if(error?.status===404)return null;throw error;}
 }
 b.filters=createAssetFacets({signal,isActive:active,paint:draw,onChange:()=>void load()});
 async function load(append=false){
  if(!active())return;
  const cursor=append?b.cursor:'',job=begin();
  if(!append){b.groups=[];b.selected=null;b.cursor='';}draw();
  try{
   let groups,nextCursor='';
   if(b.query.trim()||b.filters.active()){
    const page=await searchApi.page({query:b.query,kinds:[asset,'schema','catalog'],...b.filters.values,location:!b.query.trim()?b.path.join('.'):'',limit:100,cursor,signal:job.signal,labels:false});
    const rows=dedupe(page.items.filter(row=>row.workspaceId===sessionInfo.get().workspaceId).map(row=>{const kind=row.kindName==='dataset'?'table':row.kindName;return choice(kind,row.name,row.path,row.resourceId);})).filter(row=>row.kind===asset||row.path!==b.path.join('.'));
    groups=[{title:'',items:append?dedupe([...(b.groups[0]?.items||[]),...rows]):rows}];nextCursor=page.nextCursor||'';
   }else if(b.view==='forYou'){
    const [favorites,recents]=await Promise.all([activityApi.favorites(job.signal),activityApi.recents(job.signal)]);
    const map=rows=>dedupe(rows.filter(row=>[asset,'catalog','schema'].includes(row.kind)&&(!row.resource?.workspaceId||row.resource.workspaceId===sessionInfo.get().workspaceId)).map(row=>{const {name,path}=describeItem(row);return choice(row.kind,name,path,row.resource?.id);}));
    groups=[{title:t('tableBrowser.favorites'),items:map(favorites)},{title:t('tableBrowser.recent'),items:map(recents)}];
   }else{
    const [catalog,schema]=b.path;
    const page=await catalogApi.assetPage({path:b.path,cursor,signal:job.signal,asset}),rows=page.items;
    const workspace=sessionInfo.get().workspaceId;
    const filtered=rows.filter(row=>!catalog?(!row.storageWorkspaceId||row.storageWorkspaceId===workspace):!schema||
     (asset==='volume'?row.workspaceId===workspace&&!row.external:row.datasetRef?.workspaceId===workspace));
    const items=filtered.map(row=>choice(!catalog?'catalog':!schema?'schema':asset,row.name,b.path.join('.'),row.volumeId??row.datasetId));
    groups=[{title:'',items:dedupe([...(append?b.groups[0]?.items||[]:[]),...items])}];nextCursor=page.nextCursor;
   }
   if(!current(job))return;
   b.groups=groups;b.cursor=nextCursor;b.loading=false;draw();
  }catch(error){fail(job,error);}
 }
 b.dispose=()=>{b.filters.dispose();disposed=true;++serial;clearTimeout(timer);request?.abort();signal.removeEventListener('abort',b.dispose);};
 signal.addEventListener('abort',b.dispose,{once:true});
 b.close=()=>{if(active()){b.dispose();onClose();}};
 b.load=load;
 b.search=value=>{if(!active()||b.query===value)return;b.query=value;b.selected=null;b.groups=[];const job=begin();draw();timer=setTimeout(()=>{if(current(job))void load();},250);};
 b.navigate=path=>{if(!active()||path.length>2||!path.every(part=>TABLE_NAME.test(part)))return;b.path=path;b.query='';b.view='all';void load();};
 b.setView=view=>{if(!active()||!['all','forYou'].includes(view))return;b.view=view;b.path=[];b.query='';void load();};
 b.pick=async index=>{
  if(!active()||b.loading)return;
  const row=b.groups.flatMap(group=>group.items)[Number(index)];if(!row)return;
  if(row.kind!==asset){b.navigate(row.path.split('.'));return;}
  const job=begin();b.selected=null;draw();
  try{
   const selected=await resolve(row,job.signal);
   if(!current(job))return;
   // The index can observe an old generation. Require new selection after replacement.
   const selectedId=selected?.volumeId??selected?.datasetId;
   if(!selectedId||row.assetId&&selectedId!==row.assetId)throw Object.assign(Error('changed'),{tableChanged:true});
   b.selected={path:row.path,assetId:selectedId};b.loading=false;draw();
  }catch(error){fail(job,error);}
 };
 b.confirm=async()=>{
  if(!active()||b.loading||!b.selected||!tablePathParts(b.selected.path))return;
  const selected=b.selected,job=begin();draw();
  try{
   const fresh=await resolve(selected,job.signal);
   if(!current(job))return;
   if(!fresh||(fresh.volumeId??fresh.datasetId)!==selected.assetId){b.selected=null;throw Object.assign(Error('changed'),{tableChanged:true});}
   onConfirm(fresh);b.close();
  }catch(error){fail(job,error);}
 };
 return b;
}
