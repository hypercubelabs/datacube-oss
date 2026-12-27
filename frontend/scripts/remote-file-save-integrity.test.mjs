// Data integrity: Real editor save, file service and draft, with controlled transport.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash:'#/editor'});
// Presentation Timers should not keep the Node process open after assertions.
const timeout=globalThis.setTimeout,interval=globalThis.setInterval;
globalThis.setTimeout=(...args)=>timeout(...args).unref();globalThis.setInterval=(...args)=>interval(...args).unref();
const {store,S}=await import('../src/core/store.js');
const {EU}=await import('../src/core/editor-state.js');
const {resources}=await import('../src/services/resources.js');
const {authoring}=await import('../src/services/authoring.js');
const {filesApi}=await import('../src/services/files-api.js');
const {E}=await import('../src/actions/editor.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function prepare(type){
 const id='file-'+type;
 authoring.evict(id);
 store.update(data=>{data.resources=[{id,type,name:type==='File'?'proof.py':'proof.md',folder:'Home',primaryCellId:'primary',language:type==='File'?'Python':'Markdown',content:'saved',cells:[],parameters:[],remote:{fileId:type,etag:'"r1"',revision:1}}];data.authoringDrafts={};});
 S.ui.route='editor';S.ui.overlay=null;EU.activeId=id;EU.focusedId=id;EU.splitId=null;EU.tabs=[id];
 authoring.open(id);authoring.patchCell(id,'primary',{content:'submitted'});authoring.persistDraft(id);
 return id;
}
const response=content=>({doc:{content,revision:2,sizeBytes:content.length},etag:'"r2"'});
for(const type of ['File','Markdown']){
 test(type+': Save confirma os bytes e não cria conflito',async()=>{
  const id=prepare(type),calls=[];
  filesApi.save=async(...args)=>{calls.push(args);return response(args[1]);};
  E.editorSave();await tick();
  const session=authoring.get(id);
  assert.deepEqual(calls,[[type,'submitted','"r1"']]);
  assert.equal(resources.get(id).content,'submitted');assert.equal(resources.get(id).remote.etag,'"r2"');
  assert.equal(session.dirty,false);assert.equal(session.conflict,false);assert.equal(store.get().authoringDrafts[id],undefined);
 });
 test(type+': edição durante PUT conserva rascunho novo e confirma só o enviado',async()=>{
  const id=prepare(type);let finish;
  filesApi.save=()=>new Promise(resolve=>{finish=resolve;});
  E.editorSave();assert.equal(typeof finish,'function');
  authoring.patchCell(id,'primary',{content:'newer draft'});authoring.persistDraft(id);
  finish(response('submitted'));await tick();
  assert.equal(resources.get(id).content,'submitted');assert.equal(resources.get(id).remote.etag,'"r2"');
  const session=authoring.get(id);assert.equal(session.resource.content,'newer draft');assert.equal(session.dirty,true);assert.equal(session.conflict,false);
  authoring.evict(id);assert.equal(authoring.open(id).resource.content,'newer draft');assert.equal(authoring.get(id).conflict,false);
 });
 test(type+': 412 conserva fonte, rascunho e ETag lida',async()=>{
  const id=prepare(type);
  filesApi.save=async()=>{throw Object.assign(Error('changed'),{status:412,code:'precondition_failed'});};
  E.editorSave();await tick();
  assert.equal(resources.get(id).content,'saved');assert.equal(resources.get(id).remote.etag,'"r1"');
  assert.equal(authoring.get(id).resource.content,'submitted');assert.equal(authoring.get(id).dirty,true);
  authoring.evict(id);assert.equal(authoring.open(id).resource.content,'submitted');
 });
}

const {workspaceApi}=await import('../src/services/workspace-api.js');
const {initializeAuth}=await import('../src/real/auth.js');
async function metadataPatch(type,{stale=false}={}){
 const id=prepare('File'),kind=type==='Notebook'?'notebook':'file';authoring.evict(id);
 store.update(data=>Object.assign(data.resources[0],{type,remote:{[kind==='file'?'fileId':'notebookId']:'asset',etag:stale?'"0"':'"1"',version:'v1',parent:'old',...(kind==='file'?{revision:1}:{})}}));
 authoring.open(id);authoring.patchCell(id,'primary',{content:'held'});authoring.persistDraft(id);
 globalThis.fetch=async()=>Response.json({authenticated:false,setupRequired:false,recoveryRequired:false,csrfToken:'a'.repeat(32)});await initializeAuth();
 const before={id:'asset',kind,revision:1},after={ref:{tenantId:'t',workspaceId:'w',kind,id:'asset',version:'r2'},kind,name:'renamed',revision:2,parent:{id:'new'}};
 globalThis.fetch=async(path,options)=>{assert.equal(path,'/v1/assets/asset');assert.equal(options.headers['If-Match'],'"1"');return Response.json(after);};
 await workspaceApi.move(before,{ref:after.parent});return id;
}
for(const type of ['File','Notebook']){
 test(type+': Move atualiza só metadados da revisão confirmada e conserva o texto em edição',async()=>{
  const id=await metadataPatch(type),row=resources.get(id),session=authoring.get(id);
  assert.equal(row.remote.etag,'"2"');assert.equal(row.remote.parent,'new');assert.equal(row.name,'renamed');assert.equal(row.remote.version,'v1');
  assert.equal(row.content,'saved');assert.equal(session.resource.content,'held');assert.equal(session.dirty,true);assert.equal(session.conflict,false);
 });
 test(type+': Move não empresta revisão nova para cópia desatualizada',async()=>{
  const id=await metadataPatch(type,{stale:true});assert.equal(resources.get(id).remote.etag,'"0"');
  assert.equal(resources.get(id).content,'saved');assert.equal(authoring.get(id).resource.content,'held');assert.equal(authoring.get(id).dirty,true);
 });
}

const {restoreVersion}=await import('../src/actions/versions.js');
const {notebookComments}=await import('../src/services/notebook-collab.js');
const {collabApi}=await import('../src/services/collab-api.js');
function prepareHistory(){
 const id=prepare('Markdown');
 EU.versions={id,items:[{file:true,key:'1',version:1}]};
 filesApi.version=async()=>({revision:1,content:'original'});
 return id;
}
test('Restore with 412 keeps the draft, source and revision read',async()=>{
 const id=prepareHistory();
 filesApi.save=async()=>{throw Object.assign(Error('changed'),{status:412});};
 await assert.rejects(restoreVersion(authoring.get(id),'1'),{status:412});
 assert.equal(resources.get(id).content,'saved');
 assert.equal(resources.get(id).remote.etag,'"r1"');
 authoring.evict(id);assert.equal(authoring.open(id).resource.content,'submitted');
});
test('Restore only confirms the text sent if the person edits during the recording',async()=>{
 const id=prepareHistory();let finish;
 filesApi.save=(...args)=>{assert.deepEqual(args,['Markdown','original','"r1"']);return new Promise(resolve=>{finish=resolve;});};
 const pending=restoreVersion(authoring.get(id),'1');
 await tick();
 authoring.patchCell(id,'primary',{content:'outra edição'});authoring.persistDraft(id);
 finish(response('original'));await pending;
 assert.equal(resources.get(id).content,'original');
 assert.equal(resources.get(id).remote.etag,'"r2"');
 assert.equal(authoring.get(id).dirty,true);
 authoring.evict(id);assert.equal(authoring.open(id).resource.content,'outra edição');
});
test('Typing during query interrupts restore before PUT',async()=>{
 const id=prepareHistory();let writes=0;
 filesApi.save=async()=>{writes++;};
 const pending=restoreVersion(authoring.get(id),'1');
 authoring.patchCell(id,'primary',{content:'novo'});
 await assert.rejects(pending);assert.equal(writes,0);
 assert.equal(authoring.get(id).resource.content,'novo');
});
test('An issue does not resolve comments from another version and draft does not receive comments',async()=>{
 const id=prepareHistory(),anchor=notebookComments.anchorFor(id,'primary',null);
 assert.equal(anchor.version,1);
 collabApi.threads=async()=>[{id:'t',kind:'file',anchor:{...anchor,version:0,quote:'antigo',endOffset:6},resolved:false,serverState:'open'}];
 let writes=0;collabApi.setResolved=collabApi.create=async()=>{writes++;};
 await notebookComments.refresh(id);
 await assert.rejects(notebookComments.add(id,{text:'revisar',anchor}));
 assert.equal(writes,0);assert.equal(notebookComments.list(id)[0].place.state,'none');
});
test('The unselected shortcut fixes the revision before recording and does not display the draft in another file',async()=>{
 const {openCommentComposer}=await import('../src/actions/collab.js');
 const {commentsBody}=await import('../src/components/notebook-collab.js');
 const id=prepareHistory();
 openCommentComposer(id,{cell:'primary',draft:'texto restrito a este arquivo'});
 assert.equal(EU.commentAnchor.version,1);
 assert.match(commentsBody(id),/texto restrito/);
 assert.doesNotMatch(commentsBody('file-B'),/texto restrito/);
 filesApi.save=async()=>response('submitted');await E.editorSave();
 assert.equal(resources.get(id).remote.revision,2);
 assert.equal(authoring.get(id).dirty,false);
 await assert.rejects(notebookComments.add(id,{text:EU.commentDraft,anchor:EU.commentAnchor}));
});
test('A reading in progress does not erase the comment that has just been sent',async()=>{
 const id=prepareHistory();filesApi.save=async()=>response('submitted');await E.editorSave();
 const anchor=notebookComments.anchorFor(id,'primary',null);
 let done;collabApi.threads=()=>new Promise(resolve=>{done=resolve;});
 collabApi.create=async()=>({id:'novo',kind:'file',anchor,resolved:false});
 const pending=notebookComments.refresh(id);
 await notebookComments.add(id,{text:'Conferido',anchor});
 done([]);await pending;
 assert.ok(notebookComments.list(id).some(t=>t.id==='novo'));
});
test('Save on close waits for the answer and keeps the tab open if the recording fails',async()=>{
 const {ES}=await import('../src/actions/editor.js');
 const id=prepareHistory();let reject;
 filesApi.save=()=>new Promise((_,fail)=>{reject=fail;});
 S.ui.overlay={type:'editorDialog',kind:'unsaved',resourceId:id,closeIds:[id]};
 const pending=ES.editorForm();
 assert.ok(EU.tabs.includes(id));
 reject(Object.assign(Error('changed'),{status:412}));await pending;
 assert.ok(EU.tabs.includes(id));assert.ok(S.ui.overlay.error);
 assert.equal(authoring.get(id).resource.content,'submitted');
});
