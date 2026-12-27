import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {aiSearch} from '../services/compute-ai-search.js';
import {computeState,loadCompute} from './compute.js';
import {aiSearchEndpointForm} from '../components/compute-ai-search-form.js';
import {aiSearchTypeMenu} from '../components/compute-ai-search-types.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {render,renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
let read;
const current=()=>S.ui.aiEndpointForm;
export function cancelAiSearch(){read?.abort();read=null;S.ui.aiEndpointForm=null;}
export function closeAiSearchOverlay(options={}){const o=S.ui.overlay;if(o?.aiParent){S.ui.overlay=o.aiParent;renderOverlay();focus('[data-focus="compute-ai-name"]');return;}if(current()?.saving)return;read?.abort();const opener=closeOverlay();S.ui.aiEndpointForm=null;computeState().aux.typesOpen=false;render();if(options.restoreFocus!==false)focus(opener);}
export function aiSearchOverlay(o){return o.type==='computeAiTypes'?aiSearchTypeMenu({selected:computeState().aux.types}).replace('class="compute-ai-type-menu"','class="popover compute-ai-type-menu"'):aiSearchEndpointForm(current()||{});}
function createForm(el,draft,id){S.ui.aiEndpointForm={id,draft:{name:'',type:'STANDARD',targetQps:'',...draft},advanced:false,error:null,saving:false};openOverlay('computeAiForm',el);renderOverlay();focus('[data-focus="compute-ai-name"]');}
export const AI={
 computeAuxTypes(el){if(S.ui.overlay?.type==='computeAiTypes')return closeAiSearchOverlay();computeState().aux.typesOpen=true;openOverlay('computeAiTypes',el);render();focus('.compute-ai-type-option');},
 computeAiTypeToggle(el,event){event?.preventDefault();const value=el.dataset.value;if(!['STANDARD','STORAGE_OPTIMIZED'].includes(value))return;const u=computeState();u.aux.types=u.aux.types.includes(value)?u.aux.types.filter(v=>v!==value):[...u.aux.types,value];void loadCompute().then(()=>{if(S.ui.overlay?.type==='computeAiTypes')focus('[data-focus="compute-ai-type-'+value+'"]');});},
 computeAuxCreateEndpoint(el){createForm(el);},
 async computeAuxOpenEndpoint(el){read?.abort();const controller=read=new AbortController(),hash=location.hash;try{const row=await aiSearch.get(el.dataset.id,{signal:controller.signal});if(controller.signal.aborted||read!==controller||location.hash!==hash)return;createForm(el,{name:row.name,type:row.endpointType||'UNSUPPORTED',targetQps:row.targetQps??''},row.id);Object.assign(current(),{canEdit:row.canEdit,etag:row.etag,indexes:row.indexes});if(!row.canEdit)current().error=phrase('Only the owner or a workspace admin can change this endpoint.');renderOverlay();if(!row.canEdit)focus('[data-a="computeAiClose"]');}catch(error){if(controller.signal.aborted||read!==controller||location.hash!==hash)return;toast(error.message,true);}},
 computeAiClose:closeAiSearchOverlay,
 computeAiDeleteAsk(){const u=current();if(!u||u.saving||!u.id||u.canEdit===false)return;u.confirmDelete=true;u.error=null;renderOverlay();focus('[data-focus="compute-ai-delete-confirm"]');},
 computeAiDeleteCancel(){const u=current();if(!u||u.saving)return;u.confirmDelete=false;renderOverlay();focus('[data-focus="compute-ai-delete"]');},
 computeAiAdvanced(){const u=current();if(!u||u.saving)return;u.advanced=!u.advanced;renderOverlay();focus('[data-focus="compute-ai-form-advanced"]');},
 computeAiAskGenie(el){const parent=S.ui.overlay;openOverlay('genie',el);S.ui.overlay.aiParent=parent;renderOverlay();focus('#genie-query');},
 async computeAiDelete(){const u=current();if(!u||u.saving||!u.id||u.canEdit===false)return;u.error=null;u.saving=true;renderOverlay();try{await aiSearch.remove(u.id,{etag:u.etag});if(current()!==u)return;u.saving=false;const opener=closeOverlay();S.ui.aiEndpointForm=null;toast(phrase('Endpoint deleted'));await loadCompute();focus(opener);}catch(error){if(current()!==u)return;u.saving=false;u.confirmDelete=false;u.error=error.message;renderOverlay();focus('[data-focus="compute-ai-delete"]');}},
};
export const AII={computeAiField(el){const u=current();if(!u||u.saving||u.canEdit===false)return;const field=el.dataset.field;if(!['name','type','targetQps'].includes(field))return;if(field==='type'&&el.value!=='STANDARD')return;if(field==='targetQps')return;u.draft[field]=el.value;u.error=null;if(field==='type'){renderOverlay();focus('[data-focus="compute-ai-form-type-'+el.value+'"]');return;}
 const name=u.draft.name||'',invalid=!!name&&!/^[a-z0-9_.-]+$/.test(name);const counter=document.querySelector('[data-ai-name-count]'),error=document.querySelector('[data-ai-name-error]'),input=document.querySelector('[data-focus="compute-ai-name"]'),confirm=document.querySelector('[data-ai-confirm]');if(counter)counter.textContent=name.length+'/50 characters';if(error)error.hidden=!invalid;input?.setAttribute('aria-invalid',String(invalid||name.length>50));if(confirm)confirm.disabled=!name||invalid||name.length>50||u.canEdit===false;document.querySelector('.compute-ai-form-error')?.remove();}};
export const AIS={async computeAiCreate(){const u=current();if(!u||u.saving||u.canEdit===false)return;u.error=null;u.saving=true;renderOverlay();try{await aiSearch.save(u.draft,{id:u.id,etag:u.etag});if(current()!==u)return;u.saving=false;const opener=closeOverlay();S.ui.aiEndpointForm=null;toast(u.id?phrase('Endpoint saved'):phrase('Endpoint created'));await loadCompute();focus(opener);}catch(error){if(current()!==u)return;u.saving=false;u.error=error.message;renderOverlay();focus('[data-focus="compute-ai-name"]');}}};
document.addEventListener('keydown',event=>{if(S.ui.overlay?.type!=='computeAiTypes')return;const options=[...document.querySelectorAll('.compute-ai-type-option')];if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const i=options.indexOf(document.activeElement);options[event.key==='Home'?0:event.key==='End'?options.length-1:(i+(event.key==='ArrowDown'?1:-1)+options.length)%options.length]?.focus();}else if(['Enter',' '].includes(event.key)&&event.target.matches('.compute-ai-type-option')){event.preventDefault();AI.computeAiTypeToggle(event.target);}},true);
