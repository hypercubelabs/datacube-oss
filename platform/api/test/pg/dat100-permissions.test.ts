import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { adminOperations } from '../../../installation/src/first-admin.ts';
import { A,WS } from './dat100-world.ts';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('notebook: Can View, ETag, idempotent receipt and protected owner; no management refusal', async () => {
  const doc = await w.notebook(), url = `/v1/permissions/notebook/${doc.ref.id}`;
  const before = await w.call('GET', url);
  assert.equal(before.statusCode, 200, before.body);
  const grant = { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'view' }] };
  const headers = { 'if-match': String(before.headers.etag), 'idempotency-key': 'grant-notebook-view' };
  const result = await w.call('PUT', url, grant, 'ana', headers);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal((await w.call('GET', `/v1/notebooks/${doc.ref.id}`, undefined, 'bob')).statusCode, 200);
  assert.deepEqual((await w.call('PUT', url, grant, 'ana', headers)).json(), result.json());
  assert.equal((await w.call('PUT', url, grant, 'ana', { 'if-match': String(before.headers.etag) })).statusCode, 409);
  assert.equal((await w.call('PUT', url, { changes: [{ principal: { kind: 'human', id: 'ana' }, level: 'view' }] }, 'ana', { 'if-match': String(result.headers.etag) })).statusCode, 403);
  const denied = await w.call('PUT', url, { changes: [{ principal: { kind: 'human', id: 'admin' }, level: 'manage' }] }, 'bob', { 'if-match': String(result.headers.etag) });
  assert.equal(denied.statusCode, 403, denied.body);
  assert.equal((await w.call('GET', url, undefined, 'admin')).statusCode, 404);
});

test('S9-b: admin manages notebooks and partial Home rule receives effective level without increasing access',async()=>{
 const doc=await w.notebook('S9-b'),url=`/v1/permissions/notebook/${doc.ref.id}`;
 await w.app.withTenant(A,async s=>{
  await publishPolicy(s,adminContext(A,WS),{policyId:'installation-admin-notebook',workspaceId:WS,subject:{kind:'group',id:'admin'},resource:{kind:'notebook'},operations:adminOperations('notebook')});
 });
 const current=await w.call('GET',url,undefined,'admin');assert.equal(current.statusCode,200,current.body);
 const grants=current.json().grants;
 assert.equal(grants.find((g:any)=>g.policyId==='installation-admin-notebook').level,'manage');
 const inherited=grants.find((g:any)=>g.policyId.startsWith('ws-home-')&&g.inheritedFrom?.id===w.home);
 assert.ok(inherited);assert.equal(inherited.level,'view');assert.deepEqual([...inherited.operations].sort(),['read','write']);
 // The level is guaranteed by operations; read/write does not imply execution or grant.
 const changed=await w.call('PUT',url,{changes:[{principal:{kind:'human',id:'bob'},level:'view'}]},'admin',{'if-match':String(current.headers.etag)});
 assert.equal(changed.statusCode,200,changed.body);
 const denied=await w.call('PUT',url,{changes:[{principal:{kind:'human',id:'admin'},level:'manage'}]},'bob',{'if-match':String(changed.headers.etag)});
 assert.equal(denied.statusCode,403,denied.body);
});
