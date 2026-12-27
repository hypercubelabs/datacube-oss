import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {Denied, unwrap} from '../../src/index.ts';
import {A, B, buildWorld, ctx, human, refusalOf} from './world.ts';
import type {World} from './world.ts';

let w: World;
before(async () => {
  w = await buildWorld();
  for (const kind of ['value-type', 'shared-property'] as const) await w.rule(A, {policyId: `creator-${kind}`, subject: {kind:'human', id:'creator'}, resource: {kind}, operations:['create']});
});
after(async () => { await w?.close(); });
const creator = () => human('creator');
const value = {id:'price', name:'Price', column:{name:'price', type:'decimal', nullable:false, precision:38, scale:2}, constraints:{minimum:'0'}};

test('registration: owner, isolation, idempotence, CAS and immutable versions', async () => {
  const create = (body: unknown, key: string) => w.run(A, s => w.ontology.saveRegistry(s, creator(), 'value-type', body, null, null, key, ctx));
  assert.ok(await w.run(A, s => w.ontology.saveRegistry(s, human('outsider'), 'value-type', value, null, null, 'denied', ctx)) instanceof Denied);
  const first = unwrap(await create(value, 'create'));
  assert.equal(first.ref.version, 'v1');
  assert.deepEqual(unwrap(await create(value, 'create')), first);
  assert.equal((await refusalOf(create({...value, name:'Other'}, 'create'))).status, 409);
  assert.deepEqual((await w.run(A, s => w.ontology.listRegistry(s, human('outsider'), 'value-type', {}, ctx))).items, []);
  assert.ok(await w.run(A, s => w.ontology.getRegistry(s, human('outsider'), 'value-type', 'price', ctx)) instanceof Denied);
  assert.ok(await w.run(B, s => w.ontology.getRegistry(s, human('creator', B), 'value-type', 'price', ctx)) instanceof Denied);
  assert.equal((await w.run(A, s => w.ontology.listRegistry(s, creator(), 'value-type', {}, ctx))).items.length, 1);
  const next = {...value, name:'Price updated'};
  const version = (key:string) => w.run(A, s => w.ontology.saveRegistry(s, creator(), 'value-type', next, 1, 'price', key, ctx));
  const v2 = unwrap(await version('v2'));
  assert.equal(v2.revision, 2);
  assert.deepEqual(unwrap(await version('v2')), v2);
  assert.equal((await refusalOf(version('stale'))).status, 409);
  assert.deepEqual(unwrap(await w.run(A, s => w.ontology.getRegistry(s, creator(), 'value-type', 'price', ctx, 'v1'))), first);
  assert.equal(unwrap(await w.run(A, s => w.ontology.getRegistry(s, creator(), 'value-type', 'price', ctx))).revision, 2);
  const row = (await w.testDb.admin.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='ontologia.rich_property_versions'::regclass")).rows[0];
  assert.deepEqual(row, {relrowsecurity:true, relforcerowsecurity:true});
  assert.deepEqual((await w.run(B, s => s.query('SELECT property_id FROM ontologia.rich_property_versions WHERE property_id=$1', ['price']))).rows, []);
});

test('shared property: reference fixed and read authorized', async () => {
  const ref = unwrap(await w.run(A, s => w.ontology.getRegistry(s, creator(), 'value-type', 'price', ctx, 'v1'))).ref;
  const body = {id:'price-shared', displayName:'Price', column:value.column, constraints:{}, valueType:ref};
  const shared = unwrap(await w.run(A, s => w.ontology.saveRegistry(s, creator(), 'shared-property', body, null, null, 'shared', ctx)));
  assert.equal(shared.ref.version, 'v1');
  assert.deepEqual((await w.run(A, s => w.ontology.listRegistry(s, creator(), 'shared-property', {}, ctx))).items.map(item => item.id), ['price-shared']);
  assert.ok(await w.run(A, s => w.ontology.getRegistry(s, human('outsider'), 'shared-property', 'price-shared', ctx)) instanceof Denied);
  const foreign = {...body, id:'bad-shared', valueType:{...ref, tenantId:B}};
  assert.equal((await refusalOf(w.run(A, s => w.ontology.saveRegistry(s, creator(), 'shared-property', foreign, null, null, 'foreign', ctx)))).status, 400);
});
