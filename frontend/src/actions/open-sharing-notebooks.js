import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {t} from '../core/i18n.js';
import {openSharingApi as api} from '../services/open-sharing-api.js';
import {workspaceApi,displayName} from '../services/workspace-api.js';
import {resourceId} from '../services/notebooks-bodies.js';

const text=key=>t('openSharing.'+key);
const validAlias=value=>/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value);
const defaultAlias=name=>(name.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^_+|_+$/g,'').slice(0,63)||'notebook');
export function createSharingNotebookActions(state){
 let controller;
 const current=(dialog,key)=>state()[key]===dialog&&S.ui.route==='catalog'&&Boolean(S.ui.params?.sharing);
 const browser=()=>state().notebookPicker||state().notebookView?.destination;
 async function openFolder(dialog,folder,path){
  const mine=dialog.loadEpoch=(dialog.loadEpoch||0)+1;
  dialog.loading=true;dialog.error=null;dialog.selected=null;dialog.folder=folder;dialog.path=path;render();
  try{const items=await workspaceApi.list(folder.id,controller?.signal);if(browser()!==dialog||dialog.loadEpoch!==mine)return;dialog.items=items.filter(row=>row.kind==='folder'||dialog.mode==='source'&&row.kind==='notebook');}
  catch(error){if(error.name!=='AbortError'&&browser()===dialog&&dialog.loadEpoch===mine)dialog.error=error.message;}
  finally{if(browser()===dialog&&dialog.loadEpoch===mine){dialog.loading=false;render();}}
 }
 async function startBrowser(dialog){
  dialog.loading=true;render();
  try{const roots=await workspaceApi.roots(controller?.signal);if(browser()!==dialog)return;dialog.roots=[roots.root,roots.home,roots.shared].filter(Boolean).map(row=>({...row,label:displayName(row)}));
   const home=dialog.roots.find(row=>row.role==='home')||dialog.roots[0];if(home)await openFolder(dialog,home,[home]);
  }catch(error){if(browser()===dialog&&error.name!=='AbortError'){dialog.error=error.message;dialog.loading=false;render();}}
 }
 async function loadMembers(w){
  const page=await api.notebooks(w.share.id);if(state().wizard!==w)return;
  if(page.revision!==w.share.revision)throw new Error(text('changedShare'));
  w.notebooks=page.items;w.notebooksLoaded=true;
 }
 const actions={
  async sharingNotebookReload(){const s=state(),w=s.wizard;if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();try{await loadMembers(w);}catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();}}},
  async sharingNotebookAdd(){
   const s=state(),w=s.wizard;if(!w?.share||s.busy||!w.notebooksLoaded)return;
   controller?.abort();controller=new AbortController();
   const dialog={mode:'source',roots:[],path:[],items:[],folder:null,selected:null,alias:'',loading:true,saving:false,error:null};s.notebookPicker=dialog;render();
   await startBrowser(dialog);if(current(dialog,'notebookPicker'))focus('[data-a="sharingNotebookClose"]');
  },
  sharingNotebookClose(){const s=state();if(s.notebookPicker?.saving||s.notebookView?.saving)return;controller?.abort();s.notebookPicker=null;s.notebookView=null;render();focus('[data-a="sharingNotebookAdd"], [data-a="sharingPreviewNotebook"]');},
  async sharingNotebookFolder(el){const dialog=browser();if(!dialog||dialog.loading||dialog.saving||state().notebookView?.saving)return;const row=[...dialog.roots,...dialog.items].find(v=>v.id===el.dataset.id&&v.kind==='folder');if(row)await openFolder(dialog,row,dialog.roots.includes(row)?[row]:[...dialog.path,row]);},
  async sharingNotebookBreadcrumb(el){const dialog=browser(),index=Number(el.dataset.index);if(!dialog||dialog.loading||dialog.saving||state().notebookView?.saving||!Number.isInteger(index)||index<0||index>=dialog.path.length)return;const path=dialog.path.slice(0,index+1);await openFolder(dialog,path.at(-1),path);},
  async sharingNotebookSelect(el){
   const s=state(),dialog=s.notebookPicker;if(!dialog||dialog.loading||dialog.saving)return;
   const row=dialog.items.find(v=>v.id===el.dataset.id&&v.kind==='notebook');if(!row)return;dialog.loading=true;dialog.selected=null;dialog.alias='';dialog.error=null;render();
   try{const doc=await api.notebook(row.id,controller?.signal);if(!current(dialog,'notebookPicker'))return;if(doc.version?.state!=='published')throw new Error(text('notebookNotPublished'));dialog.selected={id:row.id,name:row.name,version:doc.version.ref.version};dialog.alias=defaultAlias(row.name);}
   catch(error){if(current(dialog,'notebookPicker')&&error.name!=='AbortError')dialog.error=error.message;}
   finally{if(current(dialog,'notebookPicker')){dialog.loading=false;render();focus('[data-in="sharingNotebookAlias"]');}}
  },
  async sharingNotebookAttach(){
   const s=state(),w=s.wizard,dialog=s.notebookPicker;if(!w||!dialog?.selected||dialog.loading||dialog.saving||!validAlias(dialog.alias))return;
   dialog.saving=true;dialog.error=null;render();
   try{const result=await api.attachNotebook(w.share.id,{notebookId:dialog.selected.id,version:dialog.selected.version,alias:dialog.alias},w.share.revision);if(!current(dialog,'notebookPicker')||s.wizard!==w)return;
    w.share={...w.share,revision:result.revision};w.notebooks=[...w.notebooks,result.item];s.notebookPicker=null;render();focus('[data-a="sharingNotebookAdd"]');
   }catch(error){if(current(dialog,'notebookPicker'))dialog.error=error.message;}
   finally{if(current(dialog,'notebookPicker')){dialog.saving=false;render();}}
  },
  async sharingNotebookRemove(el){
   const s=state(),w=s.wizard;if(!w?.share||s.busy)return;s.busy=true;s.error=null;render();
   try{const result=await api.removeNotebook(w.share.id,el.dataset.alias,w.share.revision);if(s.wizard!==w)return;w.share={...w.share,revision:result.revision};w.notebooks=w.notebooks.map(v=>v.alias===el.dataset.alias?{...v,active:false}:v);}
   catch(error){if(s.wizard===w)s.error=error.message;}finally{if(s.wizard===w){s.busy=false;render();focus('[data-a="sharingNotebookAdd"]');}}
  },
  async sharingPreviewNotebook(el){
   const s=state();controller?.abort();controller=new AbortController();
   const view={target:{publisherWorkspaceId:el.dataset.publisher,shareId:el.dataset.share,alias:el.dataset.alias},loading:true,error:null,document:null,saving:false,destination:null,name:''};s.notebookView=view;render();
   try{const doc=await api.previewNotebook(view.target,controller.signal);if(current(view,'notebookView'))view.document=doc;}
   catch(error){if(current(view,'notebookView')&&error.name!=='AbortError')view.error=error.message;}
   finally{if(current(view,'notebookView')){view.loading=false;render();focus('[data-a="sharingNotebookClose"]');}}
  },
  async sharingNotebookClone(){
   const view=state().notebookView;if(!view?.document||view.saving)return;view.name=view.document.alias;view.error=null;
   view.destination={mode:'destination',roots:[],path:[],items:[],folder:null,selected:null,loading:true,error:null};render();await startBrowser(view.destination);
   if(current(view,'notebookView'))focus('[data-in="sharingNotebookCloneName"]');
  },
  sharingNotebookCloneCancel(){const view=state().notebookView;if(view&&!view.saving){view.destination=null;view.error=null;render();focus('[data-a="sharingNotebookClone"]');}},
  async sharingNotebookCloneSave(){
   const view=state().notebookView,destination=view?.destination;if(!view?.document||view.saving||!view.name.trim()||!destination?.folder||destination.loading)return;view.saving=true;view.error=null;render();
   try{const doc=await api.cloneNotebook(view.target,{name:view.name.trim(),parentId:destination.folder.id});if(!current(view,'notebookView'))return;view.cloned={id:doc.ref.id,name:doc.asset.name};view.destination=null;}
   catch(error){if(current(view,'notebookView'))view.error=error.message;}
   finally{if(current(view,'notebookView')){view.saving=false;render();if(view.cloned)focus('[data-a="sharingNotebookReveal"]');}}
  },
  sharingNotebookReveal(){const view=state().notebookView;if(view?.cloned&&!view.saving){state().notebookView=null;location.hash='#/editor?id='+encodeURIComponent(resourceId(view.cloned.id));}},
 };
 const inputs={
  sharingNotebookAlias(el){const dialog=state().notebookPicker;if(dialog&&!dialog.saving){dialog.alias=el.value;const button=document.querySelector('[data-a="sharingNotebookAttach"]');if(button)button.disabled=dialog.loading||!dialog.selected||!validAlias(dialog.alias);}},
  sharingNotebookCloneName(el){const view=state().notebookView;if(view&&!view.saving){view.name=el.value;const button=document.querySelector('[data-a="sharingNotebookCloneSave"]');if(button)button.disabled=!view.name.trim()||!view.destination?.folder||view.destination.loading;}},
 };
 return {actions,inputs,loadMembers,cancel:()=>controller?.abort()};
}
