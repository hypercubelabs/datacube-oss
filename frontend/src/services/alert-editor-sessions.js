// Volatile state of the Alerts editor. SQL continues to belong to the Alerts API;
// each session keeps its review, form, result and save queue.
export const newAlertEditors = scope => ({scope, sessions:new Map(), order:[], primaryId:null, splitId:null, activeId:null, recentId:null, vertical:false});
export function attachAlertEditor(workspace,id,session){
 const found=workspace.sessions.get(id);if(found)return found;
 Object.assign(session,{editorId:id,editorWorkspace:workspace,closed:false,saveTimer:null,saveChain:Promise.resolve()});
 workspace.sessions.set(id,session);workspace.order.push(id);return session;
}
export const liveAlertEditor = (workspace,session,scope) => !!session&&!session.closed&&workspace?.scope===scope&&workspace.sessions.get(session.editorId)===session;
export const visibleAlertEditors = workspace => [workspace.primaryId,workspace.splitId].filter((id,index,ids)=>id&&ids.indexOf(id)===index).map(id=>workspace.sessions.get(id)).filter(session=>session&&!session.closed);
export function focusAlertEditor(workspace,id){
 const session=workspace.sessions.get(id);if(!session||session.closed)return null;
 if(workspace.activeId!==id){workspace.recentId=workspace.activeId;workspace.activeId=id;}
 if(id!==workspace.primaryId&&id!==workspace.splitId){
  if(workspace.splitId&&workspace.recentId===workspace.splitId)workspace.splitId=id;else workspace.primaryId=id;
 }
 return session;
}
export function splitAlertEditor(workspace,id,vertical=false){
 if(!workspace.sessions.has(id)||id===workspace.primaryId)return null;
 workspace.splitId=id;workspace.vertical=!!vertical;return focusAlertEditor(workspace,id);
}
// Capture the session at the time of the event. A focus change never changes the callback
// target that was waiting for the queue; a closed session does not start another writing.
export function saveAlertEditor(session,write){
 clearTimeout(session.saveTimer);session.saveTimer=null;
 session.saveChain=(session.saveChain||Promise.resolve()).then(()=>session.closed?undefined:write(session),()=>session.closed?undefined:write(session));
 return session.saveChain;
}
export function scheduleAlertEditorSave(session,write,delay=600){
 clearTimeout(session.saveTimer);session.saveTimer=setTimeout(()=>{void saveAlertEditor(session,write);},delay);
}
export function removeAlertEditor(workspace,id){
 const session=workspace.sessions.get(id);if(!session)return null;
 session.closed=true;clearTimeout(session.saveTimer);session.controller?.abort();workspace.sessions.delete(id);workspace.order=workspace.order.filter(value=>value!==id);
 if(workspace.primaryId===id){workspace.primaryId=workspace.splitId||workspace.order[0]||null;workspace.splitId=null;}
 else if(workspace.splitId===id)workspace.splitId=null;
 if(workspace.activeId===id)workspace.activeId=workspace.primaryId;
 if(workspace.recentId===id)workspace.recentId=null;
 return session;
}
