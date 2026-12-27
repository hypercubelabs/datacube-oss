// Session privacy and integrity: closing and loss of reading does not leave reusable content.
import test from 'node:test';
import assert from 'node:assert/strict';
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash:'#/editor'});
let bytes=null,network=0;
globalThis.localStorage={getItem:()=>bytes,setItem:(_key,value)=>{bytes=value;}};
globalThis.fetch=()=>{network++;throw Error('Cleanup does not call the net');};
const {store}=await import('../src/core/store.js');
const {authoring}=await import('../src/services/authoring.js');
function open(id,type='Query'){
 store.update(data=>{data.resources.push({id,type,name:id,folder:'Home',content:'conteúdo fictício privado',language:type==='Query'?'SQL':'Python',primaryCellId:'primary',cells:type==='Notebook'?[{id:'second',language:'Python',content:'segunda célula'}]:[],parameters:[]});});
 const session=authoring.open(id);session.run=new AbortController();session.outputs={primary:{text:'saída fictícia'}};session.variables={privateValue:'fictício'};session.runtimeVariables=new Map([['private','fictício']]);return session;
}
function cleaned(session,signal){assert.ok(signal.aborted);assert.equal(session.resource.content,undefined);assert.equal(session.resource.type,'Unavailable');assert.deepEqual(session.outputs,{});assert.deepEqual(session.variables,{});assert.equal(session.runtimeVariables.size,0);assert.equal(session.savedSignature,'');assert.equal(session.sourceSignature,'');assert.equal(session.draftSignature,'');assert.equal(session.run,null);}
test('close and evict cancel work and clean dados/sigilos from session without deleting source',()=>{
 for(const operation of ['close','evict']){const id='cleanup-'+operation,session=open(id),signal=session.run.signal;authoring[operation](id);cleaned(session,signal);assert.equal(authoring.get(id),undefined);assert.equal(store.get().resources.find(row=>row.id===id).content,'conteúdo fictício privado');assert.equal(JSON.parse(bytes).resources,undefined);}
 assert.equal(network,0);
});
test('revocation clears session and invalidates intention to delete cell without deleting draft',()=>{
 const id='cleanup-revoked',session=open(id,'Notebook'),signal=session.run.signal,intent=authoring.prepareCellDelete(id,'second');
 store.update(data=>{data.resources.find(row=>row.id===id).hidden=true;data.authoringDrafts||={};data.authoringDrafts[id]={content:'rascunho preservado'};});
 const before=bytes;assert.equal(authoring.get(id),undefined);cleaned(session,signal);assert.equal(bytes,before);assert.deepEqual(store.get().authoringDrafts[id],{content:'rascunho preservado'});assert.throws(()=>authoring.commitCellDelete(intent),/Review the current cell/);assert.throws(()=>authoring.open(id),/unavailable/);assert.equal(network,0);
});
