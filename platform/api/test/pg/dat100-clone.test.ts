import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w:Dat100World;
before(async()=>{w=await dat100World();});after(async()=>w?.close());
test('notebook clone with and without outputs, receipt, conflict and refusal; folder on two levels',async()=>{
 const original=await w.notebook('Original');
 // Snapshot of outputs already visible in the owner document, fixture without running computer.
 const output={cellId:'py',run:{tenantId:A,workspaceId:WS,kind:'run',id:'r-output',version:'1'},attemptId:'a1',kind:'text',text:'resultado visível',truncated:false};
 await w.db.admin.query(`UPDATE transformacao.notebook_versions SET document=jsonb_set(document,'{outputs}',$4) WHERE tenant_id=$1 AND workspace_id=$2 AND notebook_id=$3`,[A,WS,original.ref.id,JSON.stringify([output])]);
 for(const includeOutputs of [true,false]){
  const body={name:`Cópia ${includeOutputs}`,parentId:w.home,includeOutputs},url=`/v1/assets/${original.ref.id}/clone`,headers={'idempotency-key':`clone-${includeOutputs}`};
  const cloned=await w.call('POST',url,body,'ana',headers);assert.equal(cloned.statusCode,201,cloned.body);
  assert.deepEqual((await w.call('POST',url,body,'ana',headers)).json(),cloned.json());
  const doc=(await w.call('GET',`/v1/notebooks/${cloned.json().ref.id}`)).json();
  assert.deepEqual(doc.cells,original.cells);assert.deepEqual(doc.outputs??[],includeOutputs?[output]:[]);
  assert.equal((await w.call('POST',url,body)).statusCode,409);
  assert.equal((await w.call('POST',url,{...body,name:'Sem leitura'},'bob')).statusCode,404);
 }
 const home=(await w.call('GET','/v1/workspace')).json().home.ref;
 const root=(await w.call('POST','/v1/folders',{name:'Raiz clone',parent:home})).json();
 const child=(await w.call('POST','/v1/folders',{name:'Nível 2',parent:root.ref})).json();
 assert.equal((await w.call('POST','/v1/notebooks',{name:'Filho',parentId:child.ref.id,language:'python',cells:[]})).statusCode,201);
 const tree=await w.call('POST',`/v1/assets/${root.ref.id}/clone`,{name:'Árvore copiada',parentId:w.home});assert.equal(tree.statusCode,201,tree.body);
 const level2=(await w.call('GET',`/v1/folders/${tree.json().ref.id}/items`)).json().items[0];
 assert.equal(level2.name,'Nível 2');assert.equal((await w.call('GET',`/v1/folders/${level2.ref.id}/items`)).json().items[0].name,'Filho');
});
