import {phrase} from '../core/i18n.js';
import {COMPUTE_TABS} from '../components/compute.js';
import {S} from '../core/store.js';
import {compute} from '../services/compute.js';
import {aiSearch} from '../services/compute-ai-search.js';
import {loadComputeWarehouses,cancelComputeWarehouses} from './compute-warehouses.js';
import {openOverlay} from '../overlays/layer.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';

const TABS=new Set(COMPUTE_TABS.map(([id])=>id));
let currentRead=null,auxSearchTimer;
const defaults=()=>({status:'idle',error:null,tab:'serverless',data:{serverless:[]},page:{index:1,size:20,previous:false,next:false,open:false},openActions:null,aux:{query:'',owned:false,emptyOnly:false,types:[]}});
const selectedTab=()=>TABS.has(S.ui.params?.tab)?S.ui.params.tab:'serverless';
const active=controller=>controller===currentRead&&S.ui.route==='compute';

export function computeState(){return S.ui.compute||=defaults();}
export function cancelCompute(){clearTimeout(auxSearchTimer);auxSearchTimer=null;currentRead?.abort();currentRead=null;cancelComputeWarehouses();}
export async function loadCompute(){
 const state=computeState();cancelCompute();
 state.tab=S.ui.params.warehouse?'sql-warehouses':selectedTab();state.error=null;state.openActions=null;
 if(state.tab==='sql-warehouses')return loadComputeWarehouses({enter:true});
 if(state.tab==='ai-search'){const controller=currentRead=new AbortController();state.status='loading';render();try{const items=await aiSearch.list({...state.aux,signal:controller.signal});if(!active(controller))return;state.data={endpoints:items,truncated:items.truncated===true};state.status='success';}catch(error){if(controller.signal.aborted||!active(controller))return;state.status='error';state.aux.error=error.message;}if(active(controller)){render();if(state.status==='success'&&S.ui.params.create==='1'){S.ui.params={...S.ui.params,create:''};history.replaceState(null,'',location.hash.replace(/([?&])create=1&?/,'$1').replace(/[?&]$/,''));void import('./compute-ai-search.js').then(m=>m.AI.computeAuxCreateEndpoint(document.activeElement||document.body));}}return;}
 const controller=currentRead=new AbortController();state.status='loading';render();
 try{
  const result=await compute.listServerless({page:state.page.index,size:state.page.size,signal:controller.signal});
  if(!active(controller))return;
  state.data={serverless:result.items};state.page={index:result.page,size:result.size,previous:result.previous,next:result.next,open:false};state.status=result.items.length?'success':'empty';
 }catch(error){
  if(controller.signal.aborted||!active(controller))return;
  state.status='error';state.error=error?.message||phrase('Unable to load local serverless compute.');state.data={serverless:[]};
 }
 if(active(controller))render();
}

export const CPA={
 computeTab(el){const tab=el.dataset.value;if(!TABS.has(tab))return;location.hash='#/compute?tab='+encodeURIComponent(tab);},
 computePage(el){const state=computeState(),direction=el.dataset.value;if(direction==='previous'&&state.page.previous)state.page.index--;if(direction==='next'&&state.page.next)state.page.index++;return loadCompute();},
 computeRetry:loadCompute,
 computeAuxOwned(){const u=computeState();u.aux.owned=!u.aux.owned;return loadCompute();},
 computeAuxEmpty(){const u=computeState();u.aux.emptyOnly=!u.aux.emptyOnly;return loadCompute();},
 computeAuxAskGenie(el){openOverlay('genie',el);render();},
 computeAuxRetry:loadCompute,
 computeLearnMore(){toast(phrase('Compute help is not available in Datacube.'));}
};
export const CPI={computeAuxSearch(el){computeState().aux.query=el.value;currentRead?.abort();clearTimeout(auxSearchTimer);auxSearchTimer=setTimeout(()=>{auxSearchTimer=null;if(S.ui.route==='compute'&&computeState().tab==='ai-search')loadCompute();},180);}};
