// Loads the editor packaged only when the code screen is open.
import {phrase} from '../core/i18n.js';
import {functionsState as F,markFunctionDirty} from '../services/ontology-functions.js';
let current=null,epoch=0;
export function preserveFunctionEditor(){return current?.host.isConnected?{...current,focused:current.view.hasFocus}:null;}
export function hydrateFunctionEditor(saved){
 const host=document.querySelector('[data-function-editor]'),turn=++epoch;
 if(!host?.dataset.functionEditor||!F.canEdit){current?.view.destroy();current=null;return;}
 const key=host.dataset.functionEditor;
 if(saved?.key===key&&saved.view.state.doc.toString()===(F.draft?.source||'')){host.replaceWith(saved.host);current=saved;if(saved.focused)saved.view.focus();return;}
 current?.view.destroy();current=null;
 import('./function-editor-runtime.js').then(({createFunctionEditor})=>{
  if(turn!==epoch||!host.isConnected||!F.canEdit||F.id!==key)return;
  const view=createFunctionEditor({host,source:F.draft?.source||'',language:F.fn.language,onChange:source=>{if(F.id===key&&F.draft){F.draft.source=source;markFunctionDirty();}}});current={key,host,view};
 }).catch(error=>{if(host.isConnected)host.textContent=phrase('The code editor could not load: ')+error.message;});
}
