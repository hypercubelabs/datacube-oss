import test from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,WS} from './dat100-world.ts';

test('HTTP category: dependent and non-admin refused; deletion204 without body preserves file',async()=>{
 const w=await dat100World();try{
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
  const created=await w.call('POST','/v1/marking-categories',{name:'Disposable HTTP category'},'admin');assert.equal(created.statusCode,201,created.body);const id=created.json().id;
  const url=`/v1/marking-categories/${id}`;
  assert.equal((await w.call('DELETE',url,undefined,'ana')).statusCode,403);
  const marking=await w.call('POST','/v1/markings',{categoryId:id,name:'Dependency'},'admin');assert.equal(marking.statusCode,201,marking.body);
  assert.equal((await w.call('DELETE',url,undefined,'admin')).statusCode,409);
  assert.equal((await w.call('DELETE',`/v1/markings/${marking.json().id}`,undefined,'admin')).statusCode,204);
  const removed=await w.call('DELETE',url,undefined,'admin');assert.equal(removed.statusCode,204,removed.body);assert.equal(removed.body,'');
  const listed=await w.call('GET','/v1/markings',undefined,'admin');assert.equal(listed.json().items.some((v:{id:string})=>v.id===id),false);
 }finally{await w.close();}
});
