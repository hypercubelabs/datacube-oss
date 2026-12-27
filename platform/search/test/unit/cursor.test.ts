// Shared signed cursor (search and results): tampering, links, policy version and validity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import { signCursor, verifyCursor, signKeysetCursor, verifyKeysetCursor } from '../../src/index.ts';

const key = randomBytes(32);
const binding = { t: 'tenant-a', w: 'ws', s: 'ana', d: null, p: 'pv1', f: 'sha256:aa', o: 'title:asc' };
const NOW = 1_000_000;
const detail = (reason: string) => (error: unknown) => error instanceof Refusal && error.status === 400 && error.details.length === 1 && error.details[0]!.field === 'cursor' && error.details[0]!.reason === reason;

test('legitimate cursor returns signed offset', () => {
  assert.equal(verifyCursor(key, 'search-cursor', signCursor(key, 'search-cursor', binding, 7, NOW + 1000), binding, NOW, { staleKeys: ['p'] }), 7);
});

test('adulterated, other key, malformed or too big is invalid', () => {
  const cursor = signCursor(key, 'search-cursor', binding, 1, NOW + 1000);
  const [payload, signature] = cursor.split('.') as [string, string];
  const forged = Buffer.from(JSON.stringify({ ...binding, v: 1, n: 99, e: NOW + 1000 })).toString('base64url');
  for (const bad of [`${forged}.${signature}`, `${payload}.${signature.replace(/^./, ch => (ch === 'A' ? 'B' : 'A'))}`, 'lixo', 'a.b.c', '', `${payload}.`, 'x'.repeat(3000)]) {
    assert.throws(() => verifyCursor(key, 'search-cursor', bad, binding, NOW), detail('invalid'), bad.slice(0, 20));
  }
  assert.throws(() => verifyCursor(randomBytes(32), 'search-cursor', cursor, binding, NOW), detail('invalid'));
});

test('different connections (subject, filter, order, tenant) and different keyset are invalid', () => {
  const cursor = signCursor(key, 'search-cursor', binding, 1, NOW + 1000);
  for (const other of [{ ...binding, s: 'bob' }, { ...binding, f: 'sha256:bb' }, { ...binding, o: 'title:desc' }, { ...binding, t: 'tenant-b' }, { ...binding, d: 'svc' }]) {
    assert.throws(() => verifyCursor(key, 'search-cursor', cursor, other, NOW, { staleKeys: ['p'] }), detail('invalid'));
  }
  // Search cursor never serves for another query that has more (or less) links.
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, { ...binding, r: 'res-1' }, NOW), detail('invalid'));
  const { o: _order, ...fewer } = binding;
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, fewer, NOW), detail('invalid'));
});

test('different policy or expired deadline is expired; invalid link has priority over expired', () => {
  const cursor = signCursor(key, 'search-cursor', binding, 1, NOW + 1000);
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, { ...binding, p: 'pv2' }, NOW, { staleKeys: ['p'] }), detail('expired'));
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, binding, NOW + 1000, { staleKeys: ['p'] }), detail('expired'));
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, { ...binding, p: 'pv2', s: 'bob' }, NOW, { staleKeys: ['p'] }), detail('invalid'));
  // Without staleKeys, the different policy is invalid (exact comparison).
  assert.throws(() => verifyCursor(key, 'search-cursor', cursor, { ...binding, p: 'pv2' }, NOW), detail('invalid'));
});

test('subkey by purpose: the search cursor is not valid in the catalog and the result cursor is not valid in the search, even with the same links', () => {
  const searchCursor = signCursor(key, 'search-cursor', binding, 3, NOW + 1000);
  const resultCursor = signCursor(key, 'result-cursor', binding, 3, NOW + 1000);
  assert.notEqual(searchCursor, resultCursor);
  assert.equal(verifyCursor(key, 'search-cursor', searchCursor, binding, NOW), 3);
  assert.equal(verifyCursor(key, 'result-cursor', resultCursor, binding, NOW), 3);
  assert.throws(() => verifyCursor(key, 'result-cursor', searchCursor, binding, NOW), detail('invalid'));
  assert.throws(() => verifyCursor(key, 'search-cursor', resultCursor, binding, NOW), detail('invalid'));
  // The subkey is not the secret of the installation: signing with the raw secret is not valid for any purpose.
  const [payload] = searchCursor.split('.') as [string, string];
  const raw = `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`;
  for (const purpose of ['search-cursor', 'result-cursor', 'object-cursor'] as const) assert.throws(() => verifyCursor(key, purpose, raw, binding, NOW), detail('invalid'));
});

test('the object cursor (read per page of storage) is not valid as search cursor or result, and the inverse', () => {
  const object = signCursor(key, 'object-cursor', binding, 9, NOW + 1000);
  assert.equal(verifyCursor(key, 'object-cursor', object, binding, NOW), 9);
  for (const other of ['search-cursor', 'result-cursor'] as const) {
    assert.throws(() => verifyCursor(key, other, object, binding, NOW), detail('invalid'), `objeto lido como ${other}`);
    assert.throws(() => verifyCursor(key, 'object-cursor', signCursor(key, other, binding, 9, NOW + 1000), binding, NOW), detail('invalid'), `${other} lido como objeto`);
  }
});

test('the cursor of ontology has its own purpose: it is not worth as any of the other three, and none of them is worth as a cursor of ontology.', () => {
  const ontology = signCursor(key, 'ontology-cursor', binding, 5, NOW + 1000);
  assert.equal(verifyCursor(key, 'ontology-cursor', ontology, binding, NOW), 5);
  for (const other of ['search-cursor', 'result-cursor', 'object-cursor'] as const) {
    assert.throws(() => verifyCursor(key, other, ontology, binding, NOW), detail('invalid'), `ontologia lido como ${other}`);
    assert.throws(() => verifyCursor(key, 'ontology-cursor', signCursor(key, other, binding, 5, NOW + 1000), binding, NOW), detail('invalid'), `${other} lido como ontologia`);
  }
  // Adulter PRIMEIRO signature character (the latter load fill bits from base64url and do not always change bytes).
  const [payload, signature] = ontology.split('.') as [string, string];
  const flipped = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  assert.throws(() => verifyCursor(key, 'ontology-cursor', `${payload}.${flipped}`, binding, NOW), detail('invalid'));
});


test('keyset cursor: typed position, compact scope and Unicode names at the public limit',()=>{
 const compact={f:'workspace-mixed',q:'sha256:'+ 'a'.repeat(64),p:'sha256:'+ 'b'.repeat(64)},position=['😀'.repeat(256),'experiment','e'.repeat(128)] as const;
 const cursor=signKeysetCursor(key,'workspace-cursor',compact,position,NOW+1000);assert.ok(cursor.length<=2048);assert.deepEqual(verifyKeysetCursor(key,'workspace-cursor',cursor,compact,NOW),position);
 assert.throws(()=>verifyKeysetCursor(key,'workspace-cursor',cursor,{...compact,q:'other'},NOW),detail('invalid'));
 assert.throws(()=>verifyKeysetCursor(key,'workspace-cursor',cursor,{...compact,p:'next'},NOW,{staleKeys:['p']}),detail('expired'));
});
test('keyset cursor: refused changed signature, invalid position and incompatible numeric envelope',()=>{
 const compact={f:'workspace-mixed',q:'scope',p:'policy'},position=['Alpha','asset','id'] as const,cursor=signKeysetCursor(key,'workspace-cursor',compact,position,NOW+1000);
 const [payload,signature]=cursor.split('.');assert.throws(()=>verifyKeysetCursor(key,'workspace-cursor',`${payload}.${signature!.replace(/^./,c=>c==='A'?'B':'A')}`,compact,NOW),detail('invalid'));
 for(const [a,n] of [[JSON.stringify(['Alpha','asset']),0],[JSON.stringify(['Alpha','asset','id','extra']),0],[JSON.stringify(position),1],['null',0]] as const){
  const malformed=signCursor(key,'workspace-cursor',{...compact,k:'workspace-keyset-v1',a},n,NOW+1000);assert.throws(()=>verifyKeysetCursor(key,'workspace-cursor',malformed,compact,NOW),detail('invalid'));
 }
});
