import assert from 'node:assert/strict';

let bytes=JSON.stringify({version:1,preferences:{sqlEditorActiveId:'query-pref',authoringTabs:[{id:'query-old'},{id:'query-new'}]},resources:[
 {id:'folder',type:'Folder',folder:'Home'},
 {id:'query-old',type:'Query',folder:'folder',updatedAt:'2026-01-01T00:00:00.000Z',content:'never read'},
 {id:'query-new',type:'Query',folder:'Home',updatedAt:'2026-02-01T00:00:00.000Z',permissions:[{principal:'Local user',permission:'CAN_VIEW'}],content:'never read'},
 {id:'query-pref',type:'Query',folder:'Home',updatedAt:'2026-01-02T00:00:00.000Z'},
 {id:'query-private',type:'Query',folder:'Home',private:true,updatedAt:'2026-03-01T00:00:00.000Z'},
 {id:'query-child',type:'Query',folder:'folder',updatedAt:'2026-04-01T00:00:00.000Z'}
],authoringTabs:[{id:'query-old'},{id:'query-new'}],recents:[{id:'query-new'}]});
let writes=0,network=0;
globalThis.localStorage={getItem:()=>bytes,setItem:()=>{writes++;throw new Error('Unexpected write');}};
globalThis.CustomEvent=class CustomEvent{};
const listeners=new Map();
globalThis.window={addEventListener(type,callback){listeners.set(type,callback);},dispatchEvent(){}};
globalThis.fetch=()=>{network++;throw new Error('Network forbidden');};
const {store}=await import('../src/core/store.js');
const {STORAGE_KEY}=await import('../src/core/store.js');
const {sqlEditorEntry}=await import('../src/services/sql-editor-entry.js');
const stable=(input,expected)=>{const before=bytes,count=writes;assert.deepEqual(sqlEditorEntry.select(input),expected);assert.equal(bytes,before);assert.equal(writes,count);};
const reload=value=>{bytes=JSON.stringify(value);listeners.get('storage')({key:STORAGE_KEY});};
stable({id:'query-old'},{id:'query-old',status:'ready'});
stable({id:'query-private'},{id:null,status:'unavailable'});
stable({id:'missing'},{id:null,status:'unavailable'});
stable({activeId:'query-old'},{id:'query-old',status:'ready'});
stable({},{id:'query-pref',status:'ready'});
reload({version:1,preferences:{authoringTabs:[{id:'query-old'},{id:'query-new'}]},resources:[
 {id:'query-old',type:'Query',folder:'Home',updatedAt:'2026-01-01T00:00:00.000Z'},
 {id:'query-new',type:'Query',folder:'Home',updatedAt:'2026-02-01T00:00:00.000Z'},
 {id:'trash-folder',type:'Folder',folder:'Home',deletedAt:'2026-02-02T00:00:00.000Z'},
 {id:'trash-child',type:'Query',folder:'trash-folder',updatedAt:'not-a-date'}
],recents:[{id:'query-old'}]});
stable({},{id:'query-new',status:'ready'});
reload({version:1,preferences:{},resources:[
 {id:'private-folder',type:'Folder',folder:'Home',visibility:' RESTRICTED '},
 {id:'query-child',type:'Query',folder:'private-folder',updatedAt:'2026-04-01T00:00:00.000Z'}
],authoringTabs:[],recents:[]});
stable({id:'query-child'},{id:null,status:'unavailable'});
stable({},{id:null,status:'empty'});
reload({version:1,resources:[{id:'duplicate',type:'Query',folder:'Home'},{id:'duplicate',type:'Query',folder:'Home'}]});
stable({},{id:null,status:'unavailable'});
reload({version:1,resources:[{id:'Workspace',type:'Folder',folder:null},{id:'unrelated-legacy',type:'File'},{id:'query',type:'Query',folder:'folder-drafts'}]});
stable({id:'query'},{id:'query',status:'ready'});
reload({version:1,resources:[{id:'Workspace',type:'Folder',folder:null,private:true},{id:'query',type:'Query',folder:'Home'}]});
stable({id:'query'},{id:null,status:'unavailable'});
assert.equal(network,0);
console.log('SQL editor entry contract passed: priority, inherited privacy, ambiguous data refusal, and zero write/network.');
