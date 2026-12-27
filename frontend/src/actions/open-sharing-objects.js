// Volumes and models registered within a share (CAT-07): selection by catalog and schema at the same step as notebooks;
// local recipient side lists the volume entries (file download) and model versions (delete download).
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {openSharingApi as api} from '../services/open-sharing-api.js';
import {catalogApi} from '../services/catalog-api.js';
import {volumesApi} from '../services/volumes-api.js';
import {listSchemaModels} from '../services/schema-models-api.js';
import {modelRequest} from '../services/models-api.js';

const text=key=>t('openSharing.'+key);
const validAlias=value=>/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value);
const defaultAlias=name=>(String(name).normalize('NFKD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^_+|_+$/g,'').slice(0,63)||'shared');
const basename=path=>path.split('/').pop()||path;
function saveBlob(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
export function createSharingObjectActions(state){
 let controller;
 const live=()=>S.ui.route==='catalog'&&Boolean(S.ui.params?.sharing);
 const current=(dialog,key)=>state()[key]===dialog&&live();
 const fresh=()=>{controller?.abort();controller=new AbortController();return controller.signal;};
 async function loadMembers(w){
  const [volumes,models]=await Promise.all([api.volumes(w.share.id),api.models(w.share.id)]);if(state().wizard!==w)return;
  if(volumes.revision!==w.share.revision||models.revision!==w.share.revision)throw new Error(text('changedShare'));
  w.volumes=volumes.items;w.models=models.items;w.objectsLoaded=true;
 }
 async function loadItems(dialog){
  const mine=dialog.loadEpoch=(dialog.loadEpoch||0)+1;dialog.loading=true;dialog.error=null;dialog.items=[];dialog.selected=null;dialog.versions=[];render();
  try{
   const rows=dialog.kind==='volume'?await volumesApi.list(dialog.catalog,dialog.schema,controller?.signal):await listSchemaModels(dialog.catalog+'.'+dialog.schema);
   if(!current(dialog,'objectPicker')||dialog.loadEpoch!==mine)return;
   dialog.items=dialog.kind==='volume'?rows.filter(row=>row.volumeId).map(row=>({id:row.volumeId,name:row.name})):rows.filter(row=>!row.deletedAt).map(row=>({id:row.ref.id,name:row.name,versionCount:row.versionCount}));
  }catch(error){if(error.name!=='AbortError'&&current(dialog,'objectPicker')&&dialog.loadEpoch===mine)dialog.error=error.message;}
  finally{if(current(dialog,'objectPicker')&&dialog.loadEpoch===mine){dialog.loading=false;render();}}
 }
 const syncAttach=dialog=>{const button=document.querySelector('[data-a="sharingObjectAttach"]');if(button)button.disabled=dialog.loading||dialog.saving||!dialog.selected||!validAlias(dialog.alias)||dialog.kind==='model'&&dialog.chosen!==null&&!dialog.chosen.size;};
 async function openVolumePath(view,path){
  const mine=view.loadEpoch=(view.loadEpoch||0)+1;view.loading=true;view.error=null;view.path=path;view.items=[];view.cursor=null;render();
  try{const page=await api.volumeEntries(view.target,path,undefined,controller?.signal);if(!current(view,'volumeView')||view.loadEpoch!==mine)return;view.items=page.items;view.cursor=page.nextCursor;}
  catch(error){if(error.name!=='AbortError'&&current(view,'volumeView')&&view.loadEpoch===mine)view.error=error.message;}
  finally{if(current(view,'volumeView')&&view.loadEpoch===mine){view.loading=false;render();}}
 }
 const actions={
  async sharingObjectReload(){const s=state(),w=s.wizard;if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();try{await loadMembers(w);}catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();}}},
  async sharingObjectAdd(el){
   const s=state(),w=s.wizard,kind=el.dataset.kind==='model'?'model':'volume';if(!w?.share||s.busy||!w.objectsLoaded)return;
   fresh();
   const dialog={kind,catalog:'',schema:'',schemas:[],items:[],selected:null,versions:[],chosen:null,alias:'',loading:false,saving:false,error:null};s.objectPicker=dialog;render();focus('[data-in="sharingObjectCatalog"]');
  },
  sharingObjectClose(){const s=state();if(s.objectPicker?.saving)return;controller?.abort();s.objectPicker=null;s.volumeView=null;s.modelView=null;render();focus('[data-a="sharingObjectAdd"], [data-a="sharingOpenVolume"], [data-a="sharingOpenModel"]');},
  async sharingObjectSelect(el){
   const s=state(),dialog=s.objectPicker;if(!dialog||dialog.loading||dialog.saving)return;
   const row=dialog.items.find(v=>v.id===el.dataset.id);if(!row)return;
   dialog.selected=row;dialog.alias=defaultAlias(row.name);dialog.versions=[];dialog.chosen=null;dialog.error=null;
   if(dialog.kind==='model'){
    dialog.loading=true;render();
    try{const page=(await modelRequest('/v1/registered-models/'+encodeURIComponent(row.id)+'/versions?limit=100',{signal:controller?.signal})).body;if(!current(dialog,'objectPicker')||dialog.selected!==row)return;dialog.versions=page.items.filter(v=>v.state==='registered').map(v=>v.number);}
    catch(error){if(current(dialog,'objectPicker')&&error.name!=='AbortError')dialog.error=error.message;}
    finally{if(current(dialog,'objectPicker')){dialog.loading=false;render();focus('[data-in="sharingObjectAlias"]');}}
   }else{render();focus('[data-in="sharingObjectAlias"]');}
  },
  async sharingObjectAttach(){
   const s=state(),w=s.wizard,dialog=s.objectPicker;if(!w||!dialog?.selected||dialog.loading||dialog.saving||!validAlias(dialog.alias)||dialog.kind==='model'&&dialog.chosen!==null&&!dialog.chosen.size)return;
   dialog.saving=true;dialog.error=null;render();
   try{
    const result=dialog.kind==='volume'?await api.attachVolume(w.share.id,{volumeId:dialog.selected.id,alias:dialog.alias},w.share.revision)
     :await api.attachModel(w.share.id,{modelId:dialog.selected.id,alias:dialog.alias,...(dialog.chosen?{versions:[...dialog.chosen].sort((a,b)=>a-b)}:{})},w.share.revision);
    if(!current(dialog,'objectPicker')||s.wizard!==w)return;
    w.share={...w.share,revision:result.revision};
    const list=dialog.kind==='volume'?'volumes':'models';w[list]=[...w[list].filter(v=>v.alias!==result.item.alias),result.item];
    s.objectPicker=null;render();focus('[data-a="sharingObjectAdd"][data-kind="'+dialog.kind+'"]');
   }catch(error){if(current(dialog,'objectPicker'))dialog.error=error.message;}
   finally{if(current(dialog,'objectPicker')){dialog.saving=false;render();}}
  },
  async sharingObjectRemove(el){
   const s=state(),w=s.wizard,kind=el.dataset.kind==='model'?'model':'volume';if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();
   try{const result=kind==='volume'?await api.removeVolume(w.share.id,el.dataset.alias,w.share.revision):await api.removeModel(w.share.id,el.dataset.alias,w.share.revision);if(s.wizard!==w)return;
    w.share={...w.share,revision:result.revision};const list=kind==='volume'?'volumes':'models';w[list]=w[list].map(v=>v.alias===el.dataset.alias?{...v,active:false}:v);}
   catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();focus('[data-a="sharingObjectAdd"][data-kind="'+kind+'"]');}}
  },
  sharingObjectVersions(el){const dialog=state().objectPicker;if(!dialog||dialog.saving)return;dialog.chosen=el.dataset.value==='all'?null:new Set();render();},
  async sharingOpenVolume(el){
   const s=state();fresh();
   const view={target:{publisherWorkspaceId:el.dataset.publisher,shareId:el.dataset.share,alias:el.dataset.alias},volumeType:el.dataset.type||'MANAGED',path:'',items:[],cursor:null,loading:false,error:null,downloading:null};s.volumeView=view;s.modelView=null;
   if(view.volumeType==='EXTERNAL'){render();focus('[data-a="sharingObjectClose"]');return;}
   await openVolumePath(view,'');if(current(view,'volumeView'))focus('[data-a="sharingObjectClose"]');
  },
  async sharingVolumeFolder(el){const view=state().volumeView;if(!view||view.loading||view.downloading)return;await openVolumePath(view,el.dataset.path||'');},
  async sharingVolumeMore(){
   const view=state().volumeView;if(!view||view.loading||!view.cursor)return;const mine=view.loadEpoch;view.loading=true;render();
   try{const page=await api.volumeEntries(view.target,view.path,view.cursor,controller?.signal);if(!current(view,'volumeView')||view.loadEpoch!==mine)return;view.items=[...view.items,...page.items];view.cursor=page.nextCursor;}
   catch(error){if(error.name!=='AbortError'&&current(view,'volumeView'))view.error=error.message;}
   finally{if(current(view,'volumeView')&&view.loadEpoch===mine){view.loading=false;render();}}
  },
  async sharingVolumeDownload(el){
   const view=state().volumeView,path=el.dataset.path;if(!view||view.downloading||!path)return;view.downloading=path;view.error=null;render();
   try{const file=await api.volumeFile(view.target,path,controller?.signal);if(!current(view,'volumeView'))return;saveBlob(file.blob,basename(path));}
   catch(error){if(error.name!=='AbortError'&&current(view,'volumeView'))view.error=error.message;}
   finally{if(current(view,'volumeView')){view.downloading=null;render();}}
  },
  async sharingOpenModel(el){
   const s=state();fresh();
   const view={target:{publisherWorkspaceId:el.dataset.publisher,shareId:el.dataset.share,alias:el.dataset.alias},loading:true,error:null,model:null,downloading:null};s.modelView=view;s.volumeView=null;render();
   try{const model=await api.sharedModel(view.target,controller.signal);if(current(view,'modelView'))view.model=model;}
   catch(error){if(current(view,'modelView')&&error.name!=='AbortError')view.error=error.message;}
   finally{if(current(view,'modelView')){view.loading=false;render();focus('[data-a="sharingObjectClose"]');}}
  },
  async sharingModelDownload(el){
   const view=state().modelView,version=Number(el.dataset.version);if(!view?.model||view.downloading||!Number.isInteger(version))return;view.downloading=version;view.error=null;render();
   try{const file=await api.modelArtifact(view.target,version,controller?.signal);if(!current(view,'modelView'))return;saveBlob(file.blob,view.model.name+'-v'+version+'.json');}
   catch(error){if(error.name!=='AbortError'&&current(view,'modelView'))view.error=error.message;}
   finally{if(current(view,'modelView')){view.downloading=null;render();}}
  },
 };
 const inputs={
  async sharingObjectCatalog(el){
   const dialog=state().objectPicker;if(!dialog||dialog.saving)return;dialog.catalog=el.value;dialog.schema='';dialog.schemas=[];dialog.items=[];dialog.selected=null;dialog.versions=[];dialog.error=null;
   if(!dialog.catalog){render();return;}dialog.loading=true;render();
   try{const rows=await catalogApi.listSchemas(dialog.catalog,controller?.signal);if(!current(dialog,'objectPicker')||dialog.catalog!==el.value)return;dialog.schemas=rows;}
   catch(error){if(error.name!=='AbortError'&&current(dialog,'objectPicker'))dialog.error=error.message;}
   finally{if(current(dialog,'objectPicker')){dialog.loading=false;render();}}
  },
  async sharingObjectSchema(el){const dialog=state().objectPicker;if(!dialog||dialog.saving)return;dialog.schema=el.value;if(!dialog.schema){dialog.items=[];dialog.selected=null;render();return;}await loadItems(dialog);},
  sharingObjectAlias(el){const dialog=state().objectPicker;if(dialog&&!dialog.saving){dialog.alias=el.value;syncAttach(dialog);}},
  sharingObjectVersion(el){const dialog=state().objectPicker,number=Number(el.dataset.version);if(!dialog||dialog.saving||dialog.chosen===null)return;if(el.checked)dialog.chosen.add(number);else dialog.chosen.delete(number);syncAttach(dialog);},
 };
 return {actions,inputs,loadMembers,cancel:()=>controller?.abort()};
}
