import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {moveRow,dropTarget,movable,workspaceState} from './workspace.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';

// Drag and drop between folders of the Workspace. The server decides: this only picks the item and the folder,
// then asks for the move (PATCH parent). Internal drag state is authoritative; external payloads never move anything.
let drag=null,hover=null;
const element=event=>event.target instanceof Element?event.target:null;
const active=()=>drag&&S.ui.route==='workspace';
function clearHover(){if(hover)delete hover.dataset.resourceDropState;hover=null;}
function clear(){clearHover();drag=null;}
const target=event=>element(event)?.closest('[data-resource-drop]');
// Same rule as the move itself, evaluated without side effects, to show valid / invalid targets while dragging.
function acceptable(destinationId){
 const u=workspaceState(),row=u.rows.get(drag.id),destination=dropTarget(destinationId);
 if(!row||!destination||row.parent===destination.id||row.id===destination.id)return false;
 for(let parent=u.rows.get(destination.parent);parent;parent=u.rows.get(parent.parent))if(parent.id===row.id)return false;
 return true;
}
document.addEventListener('dragstart',event=>{
 if(S.ui.route!=='workspace')return;
 const row=element(event)?.closest('[data-resource-drag]');if(!row)return;
 clear();const id=row.dataset.resourceDrag;
 if(!movable(id)||!event.dataTransfer){event.preventDefault();return;}
 drag={id};event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-workspace-resources',JSON.stringify([id]));
});
function dragOver(event){
 if(!active()){if(drag)clear();return;}
 const destination=target(event);clearHover();if(!destination)return;
 hover=destination;
 if(acceptable(destination.dataset.resourceDrop)){hover.dataset.resourceDropState='valid';event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='move';}
 else{hover.dataset.resourceDropState='invalid';if(event.dataTransfer)event.dataTransfer.dropEffect='none';}
}
document.addEventListener('dragenter',dragOver);
document.addEventListener('dragover',dragOver);
document.addEventListener('dragleave',event=>{if(hover&&!hover.contains(event.relatedTarget))clearHover();});
document.addEventListener('drop',async event=>{
 if(!active()){if(drag)clear();return;}
 const destination=target(event);if(!destination){clear();return;}
 event.preventDefault();const id=drag.id,destinationId=destination.dataset.resourceDrop;clear();
 try{const moved=await moveRow(id,destinationId);if(moved){toast(phrase`${moved.name} moved. Changes saved.`,false,{placement:'side',title:phrase('Move complete')});render();}}
 catch(error){toast(error.message,true,{placement:'side',title:phrase('Unable to move')});}
});
document.addEventListener('dragend',clear);
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&drag)clear();});
window.addEventListener('hashchange',clear);
window.addEventListener('blur',clear);
