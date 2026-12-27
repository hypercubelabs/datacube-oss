import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

// Current store, authorization, preferences, format and controller. DOM/model adapters
// isolate the transaction bondary; they do not certify rendered Monaco behavior.
const seed={version:1,preferences:{theme:'light',editorSettings:{sqlKeywordCase:'Uppercase'}},resources:[{id:'folder',type:'Folder',folder:'Home'},{id:'q',type:'Query',name:'QA formatter',folder:'folder',language:'SQL',primaryCellId:'primary',content:'select a,b from t',cells:[],parameters:[],opaque:{keep:true}}],authoringDrafts:{},opaque:{keep:true}};
let bytes=JSON.stringify(seed),writes=0,network=0,quota=false;
const bus=new Map();globalThis.CustomEvent=class{constructor(type,init={}){this.type=type;this.detail=init.detail;}};
globalThis.window={addEventListener(type,fn){if(!bus.has(type))bus.set(type,new Set());bus.get(type).add(fn);},removeEventListener:(type,fn)=>bus.get(type)?.delete(fn),dispatchEvent(event){for(const fn of [...(bus.get(event.type)||[])])fn(event);return true;}};
globalThis.localStorage={getItem:()=>bytes,setItem:(_,value)=>{if(quota)throw Error('Quota');bytes=String(value);writes++;}};
globalThis.fetch=()=>{network++;throw Error('Network forbidden');};
const {store,S,uid}=await import('../src/core/store.js'),{EU}=await import('../src/core/editor-state.js');
const {authoring}=await import('../src/services/authoring.js'),{editorPreferences}=await import('../src/services/editor-preferences.js');
const {workspaceAccess,workspacePreferencesEditable}=await import('../src/services/workspace-access.js');
const {resources}=await import('../src/services/resources.js'),{sqlFormatter,mapSqlOffset}=await import('../src/services/sql-formatter.js');
let model,applied=0,legacy=0,hook=null,prefsHook=null,messages=[],cellDisposals=[];
const document={querySelector:()=>null,querySelectorAll:()=>[],documentElement:{dataset:{}}};
const no=()=>{};
const snapshot=()=>model?.available?{...model}:null;
const codeEditor={mountEditor:no,editorFor:()=>({trigger:()=>legacy++,focus:no}),selectedText:no,querySource:no,focusEditor:no,setLanguage:no,disposeCellEditor:(id,cell)=>cellDisposals.push([id,cell]),disposeResourceEditors:()=>{if(model)model.available=false;},insertEditorText:no,synchronizeResourceModels:(id,cells)=>{if(id==='q'&&model){model.value=cells[0].content;model.version++;}},sqlEditorSnapshot:snapshot,applySqlFormat:(key,before,result)=>{if(!model?.available||model.version!==before.version||model.value!==before.value)return false;applied++;model.value=result.text;model.version++;authoring.patchCell('q','primary',{content:result.text});return true;}};
const preferences={get(...args){prefsHook?.();return editorPreferences.get(...args);},set(...args){prefsHook?.();return editorPreferences.set(...args);}};
const dependencies={
 '../services/workspace-access.js':{workspaceAccess,workspacePreferencesEditable},'./visual-data-prep.js':{createVisualPrep:no},'./alerts.js':{createAlert:no},'../services/notebook-collab.js':{shareGrants:{},notebookComments:{},notebookSchedules:{}},'../components/notebook-collab.js':{readScheduleForm:no,scheduleDefaults:no,shareDraftDefaults:no,shareSuggestions:no,shareSuggestList:no},'./query-tags.js':{openQueryTags:no},
 '../core/store.js':{store,S,uid},'../core/editor-state.js':{EU},'../services/resources.js':{resources},'../services/authoring.js':{authoring},
 '../services/sql-editor-entry.js':{sqlEditorEntry:{}},'../services/query-options.js':{queryOptions:{}},'../services/sql-statements.js':{sqlStatements:no},'../services/query-export.js':{queryExport:no},
 '../services/editor-preferences.js':{editorPreferences:preferences},'../services/sql-formatter.js':{sqlFormatter:{format(...args){const result=sqlFormatter.format(...args);hook?.();return result;}},mapSqlOffset},
 '../services/sql.js':{executeSQL:()=>{throw Error('Run forbidden');}},'../services/notebook.js':{executeCell:()=>{throw Error('Run forbidden');}},'../services/parameters.js':{bindParameters:no},
 '../ui/code-editor.js':codeEditor,'../shell/render.js':{render:no,renderOverlay:no},'../overlays/layer.js':{openOverlay:type=>{S.ui.overlay={type};},closeOverlay:()=>{const overlay=S.ui.overlay;if(overlay?.kind==='deleteCell')authoring.cancelCellDelete(overlay.intent);S.ui.overlay=null;}},
 '../ui/toast.js':{toast:(message,error)=>messages.push({message,error})},'../core/utils.js':{focus:no,esc:String},'../overlays/editor.js':{paletteItems:no},'../pages/editor.js':{markdownPreview:no}
};
const context=vm.createContext({window,document,CSS:{escape:String},location:{hash:'',origin:'http://127.0.0.1:8781'},console,structuredClone,setTimeout,clearTimeout,queueMicrotask,CustomEvent,AbortController,performance,DOMException,FormData:class extends Map{constructor(){super();}}});
const subject=new vm.SourceTextModule(await fs.readFile(new URL('../src/actions/editor.js',import.meta.url),'utf8'),{context});
await subject.link(async name=>{assert.ok(dependencies[name],name);const values=dependencies[name];return new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value]of Object.entries(values))this.setExport(key,value);},{context});});await subject.evaluate();
const {E,EI,ES,editorKeydown}=subject.namespace;
const external=change=>{const data=JSON.parse(bytes);change(data);bytes=JSON.stringify(data);};
const reset=()=>{authoring.evict('q');quota=false;bytes=JSON.stringify(seed);store.refresh();writes=0;applied=0;legacy=0;hook=null;prefsHook=null;messages=[];cellDisposals=[];Object.assign(EU,{activeId:'q',focusedId:'q',splitId:null,tabs:['q']});Object.assign(S.ui,{route:'editor',overlay:null});authoring.open('q');model={available:true,value:seed.resources[1].content,version:1};};
const command=()=>E.editorCommand({dataset:{value:'format'}});
reset();const saved=bytes;await command();assert.equal(applied,1);assert.equal(authoring.get('q').dirty,true);assert.equal(bytes,saved,'Format must not save/run synchronously');assert.equal(writes,0);assert.deepEqual(authoring.get('q').outputs,{});authoring.persistDraft('q');authoring.evict('q');assert.equal(authoring.open('q').resource.content,model.value);assert.deepEqual(JSON.parse(bytes).opaque,{keep:true});assert.deepEqual(JSON.parse(bytes).resources[1].opaque,{keep:true});
for(const mutation of ['source','draft','preferences','private','readonly','route','focus','model']){
 reset();const original=model.value;let after;
 hook=()=>{if(mutation==='source')external(data=>data.resources[1].content='select remote from t');if(mutation==='draft')external(data=>data.authoringDrafts.q={content:'select remote_draft from t'});if(mutation==='preferences')external(data=>data.preferences.editorSettings.sqlKeywordCase='Lowercase');if(mutation==='private')external(data=>data.resources[0].permissions={private:true});if(mutation==='readonly')external(data=>data.resources[0].readOnly=true);if(mutation==='route')S.ui.route='workspace';if(mutation==='focus')EU.focusedId=EU.activeId='another';if(mutation==='model')model.version++;after=bytes;};
 await command();assert.equal(applied,0,mutation+' must refuse edits');assert.equal(bytes,after,mutation+' must preserve current storage');assert.ok(messages.some(message=>message.error),mutation+' must surface refusal');if(mutation==='private'){assert.equal(authoring.get('q'),undefined);assert.equal(model.available,false,'Private revocation during compute must dispose the mounted model');assert.equal(EU.tabs.includes('q'),false);}else if(!['source','draft'].includes(mutation))assert.equal(model.value,original);assert.equal(writes,0);
}
reset();model.value='select changed_unmounted';await command();assert.equal(applied,0);assert.equal(writes,0);
reset();external(data=>data.resources[1].language='Python');authoring.get('q');await command();assert.equal(legacy,1,'Non-SQL Format retains Monaco command');assert.equal(applied,0);
const notebook=()=>{reset();authoring.evict('q');external(data=>Object.assign(data.resources[1],{type:'Notebook',language:'Python',content:'print(454)'}));authoring.open('q');model.value='print(454)';};
for(const denial of ['readonly','conflict','private-second-read']){
 notebook();let after=bytes;const originalCells=authoring.cells;if(denial==='readonly')external(data=>data.resources[0].readOnly=true);if(denial==='conflict'){authoring.patchCell('q','primary',{content:'print(455)'});model.value='print(455)';external(data=>data.resources[1].content='print(456)');}if(denial==='private-second-read')authoring.cells=function(...args){external(data=>data.resources[0].permissions={private:true});after=bytes;return originalCells.apply(this,args);};else after=bytes;
 try{await assert.doesNotReject(command,'Non-SQL '+denial+' must be safely refused');}finally{authoring.cells=originalCells;}assert.equal(bytes,after);assert.equal(legacy,0,'Non-SQL '+denial+' must not dispatch Monaco formatting');assert.equal(applied,0);assert.equal(writes,0);assert.ok(messages.some(message=>message.error));if(denial==='private-second-read')assert.equal(model.available,false);
}
reset();let prevented=false;assert.equal(editorKeydown({key:'F',ctrlKey:true,shiftKey:true,preventDefault(){prevented=true;}}),true);assert.equal(prevented,true);assert.equal(applied,1,'Shortcut dispatches the same guarded formatter');
for(const shortcut of [false,true]){reset();external(data=>data.resources[0].readOnly=true);const before=bytes;if(shortcut){editorKeydown({key:'F',ctrlKey:true,shiftKey:true,preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));}else await assert.doesNotReject(command,'Initial readonly Format must return a safe refusal');assert.equal(applied,0);assert.equal(bytes,before);assert.equal(writes,0);assert.ok(messages.some(message=>message.error),'Readonly Format refusal must be visible');}
reset();S.ui.overlay={type:'editorMenu',menu:'edit',resourceId:'q'};external(data=>data.resources[0].permissions={private:true});const privateBytes=bytes;await command();assert.equal(bytes,privateBytes);assert.equal(authoring.get('q'),undefined);assert.equal(model.available,false,'An initial silent privacy read must dispose the mounted model');assert.equal(EU.tabs.includes('q'),false);assert.equal(EU.activeId,null);assert.equal(S.ui.overlay,null);
for(const kind of ['toggle','select','number']){
 reset();S.ui.overlay={type:'editorDialog',kind:'settings',resourceId:'q'};prefsHook=()=>{prefsHook=null;external(data=>data.private=true);};
 if(kind==='toggle')E.editorSettingToggle({dataset:{key:'wordWrap'}});else if(kind==='select')EI.editorSettingSelect({dataset:{key:'sqlKeywordCase'},value:'Lowercase'});else EI.editorSettingNumber({dataset:{key:'sqlPrintWidth'},value:'80'},{type:'change'});
 assert.equal(writes,0);assert.equal(authoring.get('q'),undefined);assert.equal(S.ui.overlay,null,'Fresh privacy notification closes revoked overlay');assert.equal(applied,0);
}
reset();EI.editorSettingSelect({dataset:{key:'sqlKeywordCase'},value:'Lowercase'});assert.equal(writes,0,'A stale settings control after close must not mutate preferences');assert.equal(S.ui.overlay,null);
// Cut must leave the shared local clipboard and cell untouched until the actual
// Notebook deletion commits. The dialog itself is rendered in separate UI QA.
notebook();EU.clipboard={id:'sentinel',content:'synthetic clipboard'};const clip=structuredClone(EU.clipboard),cutBytes=bytes;
await E.editorCommand({dataset:{value:'cutCell'}});assert.equal(S.ui.overlay?.kind,'deleteCell');assert.equal(bytes,cutBytes);assert.deepEqual(EU.clipboard,clip);assert.equal(writes,0);
authoring.cancelCellDelete(S.ui.overlay.intent);S.ui.overlay=null;assert.deepEqual(EU.clipboard,clip);assert.deepEqual(cellDisposals,[]);assert.equal(authoring.cells('q')[0].content,'print(454)');
await E.editorCommand({dataset:{value:'cutCell'}});await ES.editorForm({});assert.equal(EU.clipboard.content,'print(454)');assert.equal(authoring.cells('q')[0].content,'');assert.equal(S.ui.overlay,null);assert.deepEqual(cellDisposals,[['q','primary']]);
notebook();EU.clipboard=clip;editorPreferences.set('commandDeleteConfirmation',false);const count=writes;await E.editorCommand({dataset:{value:'cutCell'}});assert.equal(S.ui.overlay,null);assert.equal(EU.clipboard.content,'print(454)');assert.equal(authoring.cells('q')[0].content,'');assert.equal(writes,count+1);
for(const denial of ['quota','readonly','private','private-distant']){notebook();EU.clipboard=structuredClone(clip);await E.editorCommand({dataset:{value:'cutCell'}});assert.equal(S.ui.overlay?.kind,'deleteCell');if(denial==='quota')quota=true;else external(data=>{if(denial==='private')data.resources[0].permissions={private:true};else if(denial==='private-distant')data.resources.push({id:'Workspace',type:'Folder',name:'Workspace',folder:null,permissions:{private:true}});else data.resources[0].readOnly=true;});const before=bytes,original=model.value;await ES.editorForm({});quota=false;assert.equal(bytes,before);assert.equal(writes,0);assert.deepEqual(cellDisposals,[]);if(denial.startsWith('private')){assert.equal(authoring.get('q'),undefined);assert.equal(model.available,false);assert.equal(S.ui.overlay,null);assert.equal(EU.clipboard,null);}else{assert.deepEqual(EU.clipboard,clip);assert.equal(model.value,original);assert.equal(authoring.cells('q')[0].content,'print(454)');}}
notebook();EU.clipboard=structuredClone(clip);prefsHook=()=>{prefsHook=null;external(data=>data.private=true);};await E.editorCommand({dataset:{value:'cutCell'}});assert.equal(writes,0);assert.equal(S.ui.overlay,null);assert.equal(model.available,false);assert.equal(EU.clipboard,null);
assert.equal(network,0);
console.log('SQL formatter/editor real controller/service transaction contract passed: formatter recovery/refusals, settings revocation and deferred Cut clipboard publication. DOM/model adapters; no browser focus or Monaco proof.');
