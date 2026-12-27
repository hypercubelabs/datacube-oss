// Datacube Database CDF (DAT-248, CMP-05): the "Datacube Database CDF" tab of the branch Overview. Lists the feeds of this project and branch with the state of
// each table, Start (dialog) and Disable (confirmation). The server decides everything; this file asks, shows and refreshes every few
// seconds while a feed is STARTING, SNAPSHOTTING or STREAMING. Leaving the tab, the branch or Datacube Database stops the timer and the reads.
import {S} from '../core/store.js';
import {focus} from '../core/utils.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {toast} from '../ui/toast.js';
import {t} from '../core/i18n.js';
import {lbState,branchOf} from '../pages/lakebase.js';
import {DEFAULT_BRANCH} from '../services/lakebase.js';
import {lakebaseCdfApi,cdfDraftError,CDF_ACTIVE,CDF_POLL_MS} from '../services/lakebase-cdf.js';

const here=()=>S.ui.route==='lakebase';
let poll=null,read=null,catalogRead=null;
const text=error=>error?.serverMessage||error?.message||t('lakebase.cdf.error.load');
const overlay=type=>S.ui.overlay?.type===type?S.ui.overlay:null;
const stop=()=>{read?.abort();read=null;catalogRead?.abort();catalogRead=null;clearTimeout(poll);poll=null;};
/** The tab is gone (other tab, branch, project or page): no timer, no hanging read, and no state for a late answer to write into. */
export function cancelCdf(){stop();const u=S.ui.lakebase;if(u)u.cdf=null;}
const visible=ui=>here()&&lbState().cdf===ui&&lbState().branchTab==='cdf';
const schedule=ui=>{
 clearTimeout(poll);poll=null;
 if(visible(ui)&&ui.status==='ready'&&ui.items.some(x=>CDF_ACTIVE.includes(x.state)))poll=setTimeout(()=>{if(visible(ui))void refresh(ui,true);},CDF_POLL_MS);
};
async function refresh(ui,quiet=false){
 read?.abort();const ctrl=read=new AbortController(),mine=()=>!ctrl.signal.aborted&&visible(ui);
 if(!quiet){ui.status='loading';render();}
 try{
  const page=await lakebaseCdfApi.list(ui.projectId,ui.branch,ctrl.signal);if(!mine())return;
  const tables={};
  await Promise.all(page.items.map(async feed=>{
   try{tables[feed.id]={status:'ready',items:(await lakebaseCdfApi.tables(feed,ctrl.signal)).items,error:null};}
   catch(error){if(!ctrl.signal.aborted)tables[feed.id]={status:'error',items:ui.tables[feed.id]?.items||[],error:text(error)};}
  }));
  if(!mine())return;
  Object.assign(ui,{items:page.items,tables,status:'ready',error:null});
 }catch(error){
  if(!mine())return;
  if(error?.status===403)ui.forbidden=true;
  if(quiet)ui.error=text(error);else Object.assign(ui,{status:'error',error:text(error)});
 }
 if(read===ctrl)read=null;
 render();schedule(ui);
}
/** The tab opened (or the page came back with it open): same project and branch keeps what is on screen while the list reloads. */
export function loadCdf(){
 const u=lbState(),project=u.project,path=u.path;
 if(!project||project.id!==path.projectId||path.area!=='branch'||path.section!=='overview'||u.branchTab!=='cdf')return;
 const branch=branchOf(u,project,path.branchId||DEFAULT_BRANCH)?.name||path.branchId;if(!branch)return;
 const key=`${project.id}/${branch}`;
 if(u.cdf?.key===key){void refresh(u.cdf,true);return;}
 stop();
 const ui=u.cdf={key,projectId:project.id,branch,status:'loading',items:[],tables:{},error:null,forbidden:false};
 void refresh(ui);
}
const ui=()=>lbState().cdf;
const open=(type,el,extra)=>{openOverlay(type,el);Object.assign(S.ui.overlay,{error:null,busy:false,...extra});renderOverlay();queueMicrotask(()=>focus('[data-focus="lb-first"]'));};
const close=()=>{const opener=closeOverlay();renderOverlay();if(opener)focus(opener);};
const failed=(o,error)=>{o.error=text(error);o.busy=false;renderOverlay();focus('.lb-error-text');};

export const CDFA={
 async lbCdfStart(el){
  const cdf=ui(),u=lbState();if(!cdf||!u.project?.access.canManage||cdf.forbidden)return;
  open('lbCdfStart',el,{key:crypto.randomUUID(),values:{sourceSchema:'public',targetCatalog:'',targetSchema:''},catalogs:[],schemas:[],status:'loading'});
  const o=S.ui.overlay;catalogRead?.abort();const ctrl=catalogRead=new AbortController();
  try{o.catalogs=await lakebaseCdfApi.catalogs(ctrl.signal);}catch(error){if(ctrl.signal.aborted)return;o.catalogs=[];}
  if(overlay('lbCdfStart')!==o)return;
  o.status='ready';renderOverlay();focus('[data-focus="lb-first"]');
 },
 lbCdfDisableAsk(el){
  const cdf=ui();if(!cdf||cdf.forbidden||!lbState().project?.access.canManage)return;
  const feed=cdf.items.find(x=>x.id===el.dataset.id);if(!feed||feed.state==='DISABLED')return;
  open('lbCdfDisable',el,{id:feed.id,key:crypto.randomUUID()});
 },
 lbCdfReload(){const cdf=ui();if(cdf)void refresh(cdf);},
 lbCdfShowDisabled(){const cdf=ui();if(!cdf)return;cdf.showDisabled=!cdf.showDisabled;render();focus('[data-a="lbCdfShowDisabled"]');}
};
export const CDFI={
 /** Typing keeps the text without redrawing (the caret stays); picking a catalog loads its schemas. */
 lbCdfField(el){
  const o=overlay('lbCdfStart');if(!o||o.busy)return;
  o.error=null;o.values[el.name]=el.value;
  if(el.name!=='targetCatalog')return;
  o.values.targetSchema='';o.schemas=[];
  catalogRead?.abort();
  if(!el.value){renderOverlay();focus('select[name=targetCatalog]');return;}
  const ctrl=catalogRead=new AbortController();
  lakebaseCdfApi.schemas(el.value,ctrl.signal).then(list=>{if(!ctrl.signal.aborted&&overlay('lbCdfStart')===o){o.schemas=list;renderOverlay();focus('select[name=targetSchema]');}})
   .catch(error=>{if(!ctrl.signal.aborted&&overlay('lbCdfStart')===o){o.error=text(error);renderOverlay();}});
 }
};
export const CDFS={
 async lbCdfStartSubmit(){
  const o=overlay('lbCdfStart'),cdf=ui();if(!o||o.busy||!cdf)return;
  const bad=cdfDraftError(o.values);if(bad){o.error=bad;renderOverlay();focus('.lb-error-text');return;}
  o.busy=true;o.error=null;renderOverlay();
  try{
   const feed=await lakebaseCdfApi.start({projectId:cdf.projectId,branch:cdf.branch,...o.values},o.key);
   if(overlay('lbCdfStart')!==o)return;
   close();toast(t('lakebase.cdf.started'),false,{placement:'side'});
   if(lbState().cdf===cdf){cdf.items=[feed,...cdf.items.filter(x=>x.id!==feed.id)];cdf.tables[feed.id]={status:'loading',items:[],error:null};cdf.status='ready';render();void refresh(cdf,true);}
  }catch(error){
   if(error?.status===403)cdf.forbidden=true;
   if(overlay('lbCdfStart')===o)failed(o,error);
  }
 },
 async lbCdfDisableSubmit(){
  const o=overlay('lbCdfDisable'),cdf=ui();if(!o||o.busy||!cdf)return;
  const feed=cdf.items.find(x=>x.id===o.id);if(!feed)return;
  o.busy=true;o.error=null;renderOverlay();
  try{
   const next=await lakebaseCdfApi.disable(feed,o.key);
   if(overlay('lbCdfDisable')!==o)return;
   close();toast(t('lakebase.cdf.disabled'),false,{placement:'side'});
   if(lbState().cdf===cdf){cdf.items=cdf.items.map(x=>x.id===next.id?next:x);render();schedule(cdf);void refresh(cdf,true);}
  }catch(error){
   if(error?.status===403)cdf.forbidden=true;
   if(overlay('lbCdfDisable')===o){failed(o,error);if(error?.status===409||error?.status===412)void refresh(cdf,true);}
  }
 }
};
