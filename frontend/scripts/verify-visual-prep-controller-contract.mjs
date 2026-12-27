import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
// Critical controller integrity/privacy only. Real services use isolated synthetic memory.
const memory=new Map();let liveListeners=null,quota=false;globalThis.localStorage={getItem:key=>memory.get(key)??null,setItem:(key,value)=>{if(quota)throw Error('Quota');memory.set(key,String(value));}};
globalThis.window={addEventListener(){},dispatchEvent:event=>liveListeners?.get(event.type)?.(event)};globalThis.CustomEvent=class{constructor(type){this.type=type;}};
globalThis.fetch=()=>{throw Error('Network forbidden');};
const {store,STORAGE_KEY}=await import('../src/core/store.js');
const {visualDataPrep}=await import('../src/services/visual-data-prep.js');
const {validateVisualDocument}=await import('../src/services/visual-prep-engine.js');
const source=await readFile(new URL('../src/actions/visual-data-prep.js',import.meta.url),'utf8');
const graph={nodes:[{id:'source',type:'source',name:'Source',config:{sample:'local-sample'},position:{x:0,y:0}}],edges:[]};
const writers=new Set(['create','persistDraft','clearDraft','save','rename','favorite','remove','restore']);
const service=Object.fromEntries(Object.entries(visualDataPrep).map(([key,fn])=>[key,(...args)=>fn.apply(visualDataPrep,writers.has(key)?structuredClone(args):args)]));
let sequence=0;
async function controller(id){
 const S={ui:{route:'visual-data-prep',params:{id}}},listeners=new Map(),keys=[],renders=[];
 const context=vm.createContext({console,structuredClone,AbortController,URLSearchParams,setTimeout,clearTimeout,location:{hash:'#/visual-data-prep?id='+id},window:{addEventListener:(name,fn)=>listeners.set(name,fn)},document:{addEventListener:(name,fn)=>{if(name==='keydown')keys.push(fn);},querySelector:()=>null}});
 const deps={'../core/store.js':{S,store,uid:()=>String(++sequence)},'../services/visual-data-prep.js':{visualDataPrep:service},'../services/visual-prep-engine.js':{validateVisualDocument:doc=>validateVisualDocument(structuredClone(doc))},'../shell/render.js':{render:()=>renders.push(structuredClone(S.ui.visualPrep))},'../core/utils.js':{focus(){}},'../ui/toast.js':{toast(){}},'../services/profile-local.js':{profileLocal:{session:()=>({status:'active'})}}};
 const module=new vm.SourceTextModule(source,{context});await module.link(async name=>{assert.ok(deps[name],name);const values=deps[name],dependency=new vm.SyntheticModule(Object.keys(values),function(){for(const [key,value]of Object.entries(values))this.setExport(key,value);},{context});await dependency.link(()=>{});return dependency;});await module.evaluate();
 liveListeners=listeners;await module.namespace.loadVisualPrep({enter:true});return {api:module.namespace,S,listeners,keys,renders};
}
function make(name){const row=visualDataPrep.create({name});visualDataPrep.save(row.id,{expectedRevision:1,document:graph,expectedDraft:visualDataPrep.readDraft(row.id).signature});return row.id;}
const id=make('Controller draft');let {api,S,listeners}=await controller(id),u=S.ui.visualPrep;
api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'Pending cancelled'});assert.equal(u.nodeConfigDirty,true);assert.ok(visualDataPrep.readDraft(id).value);
api.VPA.vpConfigCancel();assert.equal(u.nodeConfigDirty,false);assert.equal(u.nodeDraft.name,'Source');assert.equal(visualDataPrep.readDraft(id).value,null,'Cancel of clean file clears pending durable config');
await api.loadVisualPrep({enter:true});assert.equal(u.document.nodes[0].name,'Source');assert.equal(u.nodeConfigDirty,false);
api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'Pending quota'});await api.loadVisualPrep({enter:true});assert.equal(u.dirty,false,'pending-only recovery does not dirty the saved graph');assert.equal(u.nodeConfigDirty,true);const quotaBytes=memory.get(STORAGE_KEY);quota=true;api.VPA.vpConfigCancel();quota=false;assert.equal(u.nodeConfigDirty,true);assert.equal(u.nodeDraft.name,'Pending quota');assert.equal(memory.get(STORAGE_KEY),quotaBytes);api.VPA.vpConfigCancel();
api.VPA.vpAddNode({dataset:{value:'limit'}});api.VPA.vpUndo();assert.equal(visualDataPrep.readDraft(id).value.document.nodes.length,1,'Undo durably removes the selected newly added node');api.VPA.vpSave();
api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'Local retained draft'});api.VPA.vpApplyNode();
const resource=visualDataPrep.getCurrent(id);visualDataPrep.rename(id,{expectedRevision:resource.revision,name:'Remote name'});listeners.get('local:state')();assert.equal(u.conflict,true);
api.VPA.vpReload();assert.equal(u.dialog.kind,'reload');api.VPA.vpDialogClose();assert.equal(u.document.nodes[0].name,'Local retained draft','Keep preserves draft');
api.VPA.vpReload();await api.VPA.vpDialogSave();assert.equal(u.conflict,false,'confirmed Reload adopts fresh saved revision');assert.equal(u.document.nodes[0].name,'Source');assert.equal(visualDataPrep.readDraft(id).value,null);
// A held draft cannot borrow a newer token after another tab changes only the draft.
api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'Held local'});api.cancelVisualPrep();
const old=visualDataPrep.readDraft(id),other=structuredClone(old.value);other.nodeDraft.name='Other tab';visualDataPrep.persistDraft(id,{value:other,baseline:visualDataPrep.getCurrent(id).revision,expectedDraft:old.signature});
await api.loadVisualPrep({enter:true});const remoteBytes=memory.get(STORAGE_KEY);try{api.VPA.vpSave();}catch{}assert.equal(memory.get(STORAGE_KEY),remoteBytes,'recovering held memory cannot renew its token and overwrite newer draft');
// Revocation is read fresh without a delivered storage event and redacts owned memory.
const privateId=make('Private controller');({api,S}=await controller(privateId));u=S.ui.visualPrep;api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'private-draft-sentinel'});
const next=JSON.parse(memory.get(STORAGE_KEY));next.resources.find(row=>row.id===privateId).private=true;memory.set(STORAGE_KEY,JSON.stringify(next));const revoked=memory.get(STORAGE_KEY);
try{api.VPA.vpSave();}catch{}assert.equal(memory.get(STORAGE_KEY),revoked);assert.equal(u.document,null);assert.equal(u.resource,null);assert.equal(u.nodeDraft,null);assert.equal(u.selected,null);assert.equal(u.nodeInput,'');assert.equal(u.nodeConfigDirty,false);assert.ok(!JSON.stringify(u).includes('private-draft-sentinel'));
for(const action of ['cancel','rename','trash']){
 const target=make('Private '+action);({api,S}=await controller(target));u=S.ui.visualPrep;
 if(action==='cancel'){api.VPA.vpSelectNode({dataset:{id:'source'}});api.VPI.vpNodeField({dataset:{field:'name'},value:'private-'+action+'-sentinel'});}else api.VPA[action==='rename'?'vpRename':'vpTrash']({dataset:{id:target}});
 const denied=JSON.parse(memory.get(STORAGE_KEY));denied.resources.find(row=>row.id===target).private=true;memory.set(STORAGE_KEY,JSON.stringify(denied));const bytes=memory.get(STORAGE_KEY);
 if(action==='cancel')api.VPA.vpConfigCancel();else await api.VPA.vpDialogSave();
 assert.equal(memory.get(STORAGE_KEY),bytes);assert.equal(u.resource,null,action+' fresh write refusal redacts resource');assert.equal(u.document,null);assert.equal(u.nodeDraft,null);assert.equal(u.dialog,null);assert.ok(!JSON.stringify(u).includes('private-'+action+'-sentinel'));
}
console.log('VDP controller integrity passed: Cancel durability, Keep/confirmed fresh Reload, retained-token conflict and no-event private redaction.');
