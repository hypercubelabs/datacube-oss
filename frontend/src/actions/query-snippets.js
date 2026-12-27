import {S,uid} from '../core/store.js';
import {querySnippets,snippetScope} from '../services/query-snippets.js';
import {render,renderOverlay} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {esc,focus} from '../core/utils.js';
import {mountEditor,disposeResourceEditors} from '../ui/code-editor.js';
import {querySnippetForm} from '../components/query-snippet-form.js';
import {toast} from '../ui/toast.js';
import {openItemShare} from './permissions.js';
import {loadPeople} from '../services/people.js';
import {t} from '../core/i18n.js';

let request,detailRequest;
export const snippetState=()=>S.ui.sqlSnippets||={status:'idle',items:[],error:null,showDeleted:false,form:null,draftId:null,cursors:[null],page:0};
function discardDraft(){const u=snippetState();if(u.draftId)disposeResourceEditors(u.draftId);u.draftId=null;u.form=null;}
export function cancelQuerySnippets(){request?.abort();detailRequest?.abort();request=null;detailRequest=null;discardDraft();const u=snippetState();u.items=[];u.status='idle';u.cursors=[null];u.page=0;u.nextCursor=null;}
export async function loadQuerySnippets(){
 request?.abort();const controller=request=new AbortController(),u=snippetState(),scope=snippetScope();
 const current=()=>request===controller&&S.ui.route==='query-snippets'&&scope===snippetScope();
 u.showDeleted=S.ui.params.deleted==='1';u.status='loading';u.error=null;u.items=[];render();
 try{const page=await querySnippets.list({includeDeleted:u.showDeleted,cursor:u.cursors[u.page],signal:controller.signal});await loadPeople(controller.signal);if(!current())return;u.items=page.items;u.nextCursor=page.nextCursor;u.status='ready';}
 catch(error){if(controller.signal.aborted||!current())return;u.status='error';u.error=error.message;u.items=[];}
 if(current())render();
}
export function closeQuerySnippetOverlay(options={}){if(snippetState().form?.busy||S.ui.overlay?.busy)return;const opener=closeOverlay();discardDraft();renderOverlay();if(options.restoreFocus!==false)focus(opener);}
function openForm(el,record){
 if(S.ui.route!=='query-snippets')return;
 if(record?.canEdit===false||record?.deletedAt)throw new Error(t('snippets.readOnly'));
 discardDraft();const u=snippetState();u.draftId='snippet-draft-'+uid();u.form=record?{id:record.id,revision:record.revision,trigger:record.trigger,description:record.description,code:record.code}:{trigger:'',description:'',code:''};
 openOverlay('snippetForm',el);renderOverlay();focus('[data-focus="snippet-trigger"]');
}
export function hydrateQuerySnippetForm(){
 const u=snippetState();if(S.ui.overlay?.type!=='snippetForm'||!u.form||!u.draftId)return;
 const draftId=u.draftId,form=u.form,key=draftId+':primary',host=document.querySelector(`[data-editor-key="${CSS.escape(key)}"]`);
 if(host)mountEditor(host,{key,value:form.code,language:'SQL',editorOptions:{fontSize:12,lineHeight:20,lineNumbers:'on',quickSuggestions:false,readOnly:!!form.busy},onChange:value=>{if(u.draftId===draftId&&u.form===form&&!form.busy)form.code=value;},onSave:()=>{if(u.draftId===draftId)submitForm();}}).catch(error=>{if(u.draftId===draftId)toast(error.message,true);});
}
async function submitForm(){
 const u=snippetState(),form=u.form,scope=snippetScope();if(S.ui.route!=='query-snippets'||S.ui.overlay?.type!=='snippetForm'||!form||form.busy)return;
 form.busy=true;form.error=null;renderOverlay();
 try{const fields={trigger:form.trigger,description:form.description,code:form.code};if(form.id)await querySnippets.update(form.id,fields,{revision:form.revision});else await querySnippets.create(fields);if(u.form!==form||scope!==snippetScope())return;form.busy=false;closeQuerySnippetOverlay();toast(t(form.id?'snippets.saved':'snippets.created'));u.cursors=[null];u.page=0;await loadQuerySnippets();}
 catch(error){if(u.form!==form||scope!==snippetScope())return;form.busy=false;form.error=error.message;renderOverlay();}
}
export function snippetOverlay(o){
 if(o.type==='snippetForm')return querySnippetForm(snippetState());
 if(o.type!=='snippetDelete')return '';
 return `<div class="modal-wrap query-snippet-modal-wrap" data-modal-root><section class="query-snippet-dialog qs-confirm" role="alertdialog" aria-modal="true" aria-labelledby="snippet-delete-title"><header><h2 id="snippet-delete-title">${t('snippets.delete')}</h2><button class="query-snippet-close" type="button" data-a="snippetCancel" aria-label="${t('snippets.close')}"${o.busy?' disabled':''}>×</button></header><form data-submit="snippetDeleteConfirm"><div class="query-snippet-form-body"><p>${t('snippets.deleteConfirm')}</p>${o.error?`<p class="query-snippet-form-error" role="alert">${esc(o.error)}</p>`:''}</div><footer><button class="btn" type="button" data-a="snippetCancel"${o.busy?' disabled':''}>${t('snippets.no')}</button><button class="btn danger" type="submit"${o.busy?' disabled':''}>${t('snippets.yes')}</button></footer></form></section></div>`;
}
async function currentRow(el,work){detailRequest?.abort();const controller=detailRequest=new AbortController(),list=request,scope=snippetScope(),current=()=>detailRequest===controller&&!controller.signal.aborted&&list===request&&scope===snippetScope()&&S.ui.route==='query-snippets';try{const row=await querySnippets.get(el.dataset.id,controller.signal);if(current())return await work(row);}catch(error){if(current())toast(error.message,true);}}
export const SN={
 snippetCreate(el){openForm(el);},
 snippetEdit(el){return currentRow(el,row=>openForm(el,row));},
 snippetCancel:closeQuerySnippetOverlay,
 snippetShare(el){return currentRow(el,row=>openItemShare({kind:'query_snippet',id:row.id,name:row.trigger,link:'#/query-snippets'},el));},
 snippetDelete(el){return currentRow(el,row=>{if(!row.canDelete||row.deletedAt)throw new Error(t('snippets.readOnly'));openOverlay('snippetDelete',el);Object.assign(S.ui.overlay,{id:row.id,revision:row.revision});renderOverlay();});},
 async snippetRestore(el){return currentRow(el,async row=>{if(snippetState().restoring)return;const scope=snippetScope();snippetState().restoring=true;try{await querySnippets.restore(row.id,{revision:row.revision});if(scope===snippetScope()&&S.ui.route==='query-snippets'){toast(t('snippets.restored'));await loadQuerySnippets();}}catch(error){if(scope===snippetScope())toast(error.message,true);}finally{snippetState().restoring=false;}});},
 snippetPage(el){const u=snippetState();if(u.status!=='ready')return;if(el.dataset.direction==='next'&&u.nextCursor){u.cursors[++u.page]=u.nextCursor;}else if(el.dataset.direction==='previous'&&u.page>0)u.page--;else return;return loadQuerySnippets();},
 snippetToggleDeleted(el){location.hash='#/query-snippets'+(el.checked?'?deleted=1':'');},
 snippetRetry:loadQuerySnippets,
};
export const SNI={snippetTrigger(el){if(snippetState().form&&!snippetState().form.busy)snippetState().form.trigger=el.value;},snippetDescription(el){if(snippetState().form&&!snippetState().form.busy)snippetState().form.description=el.value;}};
export const SNS={snippetForm:submitForm,async snippetDeleteConfirm(){const o=S.ui.overlay,scope=snippetScope();if(o?.type!=='snippetDelete'||o.busy)return;o.busy=true;renderOverlay();try{await querySnippets.remove(o.id,{revision:o.revision});if(S.ui.overlay!==o||scope!==snippetScope())return;o.busy=false;closeQuerySnippetOverlay();toast(t('snippets.deleted'));snippetState().page=0;snippetState().cursors=[null];await loadQuerySnippets();}catch(error){if(S.ui.overlay===o&&scope===snippetScope()){o.busy=false;o.error=error.message;renderOverlay();}}}};
window.addEventListener('datacube-session-expired',()=>{cancelQuerySnippets();if(S.ui.route==='query-snippets'){closeOverlay();render();}});
