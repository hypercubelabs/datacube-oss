import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {queryTags} from '../services/query-tags.js';
import {queryTagsForm} from '../components/query-tags-form.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {renderOverlay,render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';

const current=()=>S.ui.overlay?.type==='queryTags'?S.ui.overlay:null;
export function openQueryTags(el,resourceId,opener){const data=queryTags.get(resourceId);openOverlay('queryTags',el);Object.assign(S.ui.overlay,{resourceId,...data,tagInput:''});if(opener)S.ui.overlay.opener=opener;renderOverlay();focus('[data-focus="query-tags-input"]');}
export function closeQueryTags(options={}){const opener=closeOverlay();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
export const queryTagsOverlay=o=>o.type==='queryTags'?queryTagsForm(o):'';
function addPending(o){
 const value=o.tagInput.trim();if(!value)return;
 if(value.length>128||/[\u0000-\u001f\u007f]/u.test(value))throw new Error(phrase('Enter a tag up to 128 characters without control characters.'));
 if(o.tags.some(tag=>tag.toLowerCase()===value.toLowerCase()))throw new Error(phrase('This tag is already selected.'));
 if(o.tags.length>=50)throw new Error(phrase('The local limit is 50 tags.'));
 o.tags.push(value);o.tagInput='';o.error=null;
}
export const QT={
 queryTagsClose:closeQueryTags,
 queryTagAdd(){const o=current();if(!o||!o.canEdit)return;try{addPending(o);}catch(error){o.error=error.message;}renderOverlay();focus('[data-focus="query-tags-input"]');},
 queryTagRemove(el){const o=current(),index=Number(el.dataset.index);if(!o||!o.canEdit||!Number.isInteger(index)||index<0||index>=o.tags.length)return;o.tags.splice(index,1);o.error=null;renderOverlay();focus('[data-focus="query-tags-input"]');}
};
export const QTI={queryTagInput(el){const o=current();if(o)o.tagInput=el.value;}};
export const QTS={queryTagsSave(){const o=current();if(!o||!o.canEdit)return;try{addPending(o);queryTags.set(o.resourceId,o.tags,{revision:o.revision});closeQueryTags();render();toast(phrase('Query tags saved'));}catch(error){o.error=error.message;renderOverlay();}}};
window.addEventListener('local:state',()=>{const o=current();if(!o)return;try{o.canEdit=queryTags.get(o.resourceId).canEdit;renderOverlay();}catch{closeQueryTags({restoreFocus:false});render();toast(phrase('Query tags are no longer available.'),true);}});
