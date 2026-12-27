// Object Explorer (DAT-248, front EXP): explorations and lists saved on the server, personal folders, sharing by permission
// service (kind `exploration`) and Search around a set, with disposable PostgreSQL and test IdP. Real common users: no one is
// administrator; ana and bia read the types by group `analistas`, dani reads only Order and Delivery, caio reads no type.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { unwrap } from '@datacube/catalog';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { A, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
const ctx = { requestId: 'req-object-explorations' };
const deliveryColumns = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
const everyColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name))), 'priority', ...deliveryColumns];

const identityOf = (subject: string, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});

before(async () => {
  w = await buildWorld();
  const seed = { actor: installer(A), requestId: 'seed-object-explorations' };
  await w.app.withTenant(A, async s => {
    for (const [subject, groups] of [['modeler', ['modelers']], ['ana', ['analistas']], ['bia', ['analistas']], ['caio', []], ['dani', ['parcial']]] as const) {
      await grantMembership(s, seed, { workspaceId: WS1, subjectId: subject, subjectKind: 'human', groups: [...groups] });
    }
    const rule = (policyId: string, subject: { kind: 'service' | 'group'; id: string }, resource: { kind: string; id?: string }, operations: string[], allowedColumns: string[] = []) =>
      publishPolicy(s, seed, { policyId, workspaceId: WS1, subject, resource, operations, allowedColumns });
    await rule('admins-datasets', { kind: 'group', id: 'admins' }, { kind: 'dataset' }, ['create', 'read', 'write', 'delete'], everyColumn);
    await rule('worker-datasets', { kind: 'service', id: 'svc-worker' }, { kind: 'dataset' }, ['read', 'write'], everyColumn);
    await rule('modelers-datasets', { kind: 'group', id: 'modelers' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('modelers-types', { kind: 'group', id: 'modelers' }, { kind: 'object-type' }, ['create', 'read', 'write'], everyColumn);
    await rule('analistas-datasets', { kind: 'group', id: 'analistas' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('analistas-types', { kind: 'group', id: 'analistas' }, { kind: 'object-type' }, ['read'], everyColumn);
    await rule('parcial-datasets', { kind: 'group', id: 'parcial' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('parcial-order', { kind: 'group', id: 'parcial' }, { kind: 'object-type', id: 'order' }, ['read'], everyColumn);
    await rule('parcial-delivery', { kind: 'group', id: 'parcial' }, { kind: 'object-type', id: 'delivery' }, ['read'], everyColumn);
  });
  const admin = identityOf('carol', ['admins']);
  const worker = identityOf('svc-worker', [], 'service');
  const ids = {} as Record<FixtureDataset, string>;
  const rows = fixtureRows();
  for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
    ids[name] = (unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, admin, { parent: null, kind: 'dataset', name: fixtureDatasets[name], classification: 'internal' }, `k-${name}`, ctx))) as { ref: { id: string } }).ref.id;
    const receipt = unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, worker, {
      commit: { dataset: { tenantId: A, workspaceId: WS1, kind: 'dataset', id: ids[name], version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: `run-${name}`, attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `commit-${name}`, validatedOutputDigest: digestRow('2') },
      schema: fixtureSchemas[name],
      format: 'iceberg',
      physicalBinding: { tenantId: A, workspaceId: WS1, kind: 'iceberg-binding', id: `binding-${name}`, version: 'v1' },
    }, ctx)));
    w.reader.seed({ tenantId: A, workspaceId: WS1 }, ids[name], 's1', rows[name]);
    await w.app.withTenant(A, s => emitSnapshotCommitted(s, { workspaceId: WS1, receipt, requestId: `commit-${name}` }));
  }
  const modeler = identityOf('modeler', ['modelers']);
  const types = fixtureTypes({ tenantId: A, workspaceId: WS1 }, ids);
  for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) unwrap(await w.app.withTenant(A, s => w.ontology.createType(s, modeler, types[key], `type-${key}`, ctx)));
  const summary = await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-projection' }));
  assert.deepEqual(summary.failed, []);
});
after(async () => { assert.deepEqual(w.unexpected, []); await w.close(); });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, who: string, options: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const response = await w.fastify.inject({
    method,
    url,
    headers: { authorization: `Bearer ${await w.token({ sub: who })}`, ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
  let body: any;
  try { body = JSON.parse(response.body); } catch { body = undefined; }
  return { status: response.statusCode, body, raw: response.body, headers: response.headers as Record<string, any> };
}
let counter = 0;
const key = (name: string) => `${name}-${++counter}`;
const write = (method: 'POST' | 'PUT' | 'DELETE', url: string, who: string, body?: unknown, revision?: number, idempotency = key('k')) =>
  call(method, url, who, { ...(body === undefined ? {} : { body }), headers: { 'idempotency-key': idempotency, ...(revision === undefined ? {} : { 'if-match': `"${revision}"` }) } });
const state = { q: '', mode: 'results', filters: [{ id: 'f1', prop: 'status', op: 'is', value: 'delayed' }], charts: [{ prop: 'region', metric: 'count' }], base: null };
const exploration = (extra: Record<string, unknown> = {}) => ({ kind: 'exploration', name: '  Pedidos atrasados ', typeId: 'order', folderId: null, state, objectIds: [], ...extra });
const listOf = (objectIds: string[], extra: Record<string, unknown> = {}) => ({ kind: 'list', name: 'Atrasados BR', typeId: 'order', folderId: null, state: { ...state, filters: [], charts: [] }, objectIds, ...extra });
const ids = async (who: string) => { const r = await call('GET', '/v1/object-explorations', who); assert.equal(r.status, 200, r.raw); assert.ok(isValid('ObjectExplorationPage', r.body), r.raw); return r.body.items.map((item: any) => item.id); };
const human = (id: string, level: string | null) => ({ principal: { kind: 'human', id }, level });
async function share(who: string, id: string, changes: unknown[]): Promise<Reply> {
  const current = await call('GET', `/v1/permissions/exploration/${id}`, who);
  return call('PUT', `/v1/permissions/exploration/${id}`, who, { body: { changes }, headers: { 'if-match': current.status === 200 ? current.headers.etag : '"' + '0'.repeat(64) + '"', 'idempotency-key': key('share') } });
}
const orderRef = { tenantId: A, workspaceId: WS1, kind: 'object-type', id: 'order', version: 'current' };

test('exploration saves: owner creates, reads, changes with If-Match and erases; others do not see; idempotence and validation', async () => {
  assert.equal((await call('POST', '/v1/object-explorations', 'ana', { body: exploration() })).status, 400); // without Idempotency-Key
  const createKey = key('create');
  const created = await write('POST', '/v1/object-explorations', 'ana', exploration(), undefined, createKey);
  assert.equal(created.status, 201, created.raw);
  assert.ok(isValid('ObjectExploration', created.body), created.raw);
  assert.equal(created.headers.etag, '"1"');
  assert.equal(created.headers.location, `/v1/object-explorations/${created.body.id}`);
  assert.deepEqual([created.body.name, created.body.owned, created.body.access, created.body.ownerSubjectId, created.body.revision], ['Pedidos atrasados', true, 'manage', 'ana', 1]);
  assert.deepEqual(created.body.state, state);
  const replay = await write('POST', '/v1/object-explorations', 'ana', exploration(), undefined, createKey);
  assert.deepEqual([replay.status, replay.body.id], [201, created.body.id]);
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', exploration({ name: 'Outra' }), undefined, createKey)).status, 409);
  const path = `/v1/object-explorations/${created.body.id}`;
  assert.deepEqual((await call('GET', path, 'ana')).body, created.body);
  assert.ok((await ids('ana')).includes(created.body.id));
  // No one sees: neither who reads the type (a.k.a.), nor who does not read (a.k.a.)
  for (const who of ['bia', 'caio']) {
    assert.equal((await call('GET', path, who)).status, 404);
    assert.deepEqual(await ids(who), []);
    assert.equal((await write('PUT', path, who, exploration(), 1)).status, 404);
    assert.equal((await write('DELETE', path, who, undefined, 1)).status, 404);
  }
  // Anyone who doesn't read the guy doesn't save exploitation from him.
  assert.equal((await write('POST', '/v1/object-explorations', 'caio', exploration())).status, 404);
  // Validation: Exploration without objects, list only with objects of the type, filters and graphics within the contract.
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', exploration({ objectIds: ['order:PED-1001'] }))).status, 400);
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', listOf(['customer:C-001']))).status, 400);
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', exploration({ state: { ...state, charts: [{ prop: 'region', metric: 'avg' }] } }))).status, 400);
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', exploration({ name: '   ' }))).status, 400);
  // Change: mandatory If-Match, old revision refused, fixed type and species.
  assert.equal((await write('PUT', path, 'ana', exploration({ name: 'Renomeada' }))).status, 400);
  const renamed = await write('PUT', path, 'ana', exploration({ name: 'Renomeada' }), 1);
  assert.equal(renamed.status, 200, renamed.raw);
  assert.deepEqual([renamed.body.name, renamed.body.revision, renamed.headers.etag], ['Renomeada', 2, '"2"']);
  assert.equal((await write('PUT', path, 'ana', exploration({ name: 'Velha' }), 1)).status, 409);
  assert.equal((await write('PUT', path, 'ana', exploration({ typeId: 'delivery' }), 2)).status, 400);
  assert.equal((await write('PUT', path, 'ana', listOf([]), 2)).status, 400);
  // Exclusion: right revision; then disappear.
  assert.equal((await write('DELETE', path, 'ana', undefined, 1)).status, 409);
  const deleteKey = key('delete');
  assert.equal((await write('DELETE', path, 'ana', undefined, 2, deleteKey)).status, 204);
  assert.equal((await write('DELETE', path, 'ana', undefined, 2, deleteKey)).status, 204); // idempotent repetition
  assert.equal((await call('GET', path, 'ana')).status, 404);
  assert.ok(!(await ids('ana')).includes(created.body.id));
});

test('list saved and share by permissions tab: Can view read, Can edit changes, Can manage deletes; without reading the type nothing appears', async () => {
  const created = await write('POST', '/v1/object-explorations', 'ana', listOf(['order:PED-1002', 'order:PED-1004']));
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual(created.body.objectIds, ['order:PED-1002', 'order:PED-1004']);
  const id = created.body.id, path = `/v1/object-explorations/${id}`;
  // The permission tab: the owner is Owner; who is neither owner nor has Can manage neither reads nor changes.
  const perms = await call('GET', `/v1/permissions/exploration/${id}`, 'ana');
  assert.equal(perms.status, 200, perms.raw);
  assert.ok(isValid('ItemPermissions', perms.body), perms.raw);
  assert.deepEqual([perms.body.kind, perms.body.ownerSubjectId], ['exploration', 'ana']);
  assert.ok([403, 404].includes((await share('bia', id, [human('bia', 'manage')])).status));
  // Can view for bia; Can edit for caio, which does not read the type of object and so continues not to see.
  const viewed = await share('ana', id, [human('bia', 'view'), human('caio', 'edit')]);
  assert.equal(viewed.status, 200, viewed.raw);
  const seen = await call('GET', path, 'bia');
  assert.equal(seen.status, 200, seen.raw);
  assert.deepEqual([seen.body.owned, seen.body.access, seen.body.objectIds.length], [false, 'view', 2]);
  assert.ok((await ids('bia')).includes(id));
  assert.equal((await call('GET', path, 'caio')).status, 404);
  assert.deepEqual(await ids('caio'), []);
  assert.equal((await write('PUT', path, 'bia', listOf(['order:PED-1002']), 1)).status, 403);
  assert.equal((await write('DELETE', path, 'bia', undefined, 1)).status, 403);
  // Can edit: changes objects and name; does not delete; does not put it in a folder (the folder is from the owner).
  assert.equal((await share('ana', id, [human('bia', 'edit')])).status, 200);
  const edited = await write('PUT', path, 'bia', listOf(['order:PED-1002', 'order:PED-1004', 'order:PED-1006'], { name: 'Atrasados BR e AR' }), 1);
  assert.equal(edited.status, 200, edited.raw);
  assert.deepEqual([edited.body.access, edited.body.revision, edited.body.objectIds.length], ['edit', 2, 3]);
  assert.equal((await write('DELETE', path, 'bia', undefined, 2)).status, 403);
  const folder = await write('POST', '/v1/object-exploration-folders', 'ana', { name: 'Empréstimos' });
  assert.equal(folder.status, 201, folder.raw);
  assert.equal((await write('PUT', path, 'bia', listOf(['order:PED-1002'], { folderId: folder.body.id }), 2)).status, 400);
  // The saver owner in her folder; for bia the list remains at the root.
  const filed = await write('PUT', path, 'ana', listOf(['order:PED-1002'], { folderId: folder.body.id }), 2);
  assert.equal(filed.status, 200, filed.raw);
  assert.equal(filed.body.folderId, folder.body.id);
  assert.equal((await call('GET', path, 'bia')).body.folderId, null);
  // Can manage: bia erases. Remove hides again (tested before deleting with another list).
  const other = await write('POST', '/v1/object-explorations', 'ana', listOf(['order:PED-1008'], { name: 'Chile' }));
  assert.equal((await share('ana', other.body.id, [human('bia', 'view')])).status, 200);
  assert.ok((await ids('bia')).includes(other.body.id));
  assert.equal((await share('ana', other.body.id, [human('bia', null)])).status, 200);
  assert.equal((await call('GET', `/v1/object-explorations/${other.body.id}`, 'bia')).status, 404);
  assert.equal((await share('ana', id, [human('bia', 'manage')])).status, 200);
  assert.equal((await call('GET', path, 'bia')).body.access, 'manage');
  assert.equal((await write('DELETE', path, 'bia', undefined, 3)).status, 204);
  assert.equal((await call('GET', path, 'ana')).status, 404);
});

test('personal folders: isolated per person, unique name without case-differentiating, delete returns the holdings to the root', async () => {
  const folder = await write('POST', '/v1/object-exploration-folders', 'bia', { name: 'Atrasos' });
  assert.equal(folder.status, 201, folder.raw);
  assert.ok(isValid('ObjectExplorationFolder', folder.body), folder.raw);
  assert.equal((await write('POST', '/v1/object-exploration-folders', 'bia', { name: ' atrasos ' })).status, 409);
  assert.equal((await write('POST', '/v1/object-exploration-folders', 'bia', { name: '' })).status, 400);
  const folderPath = `/v1/object-exploration-folders/${folder.body.id}`;
  // Someone else doesn't see, they don't rename, they don't erase and they don't use the folder.
  const anaFolders = await call('GET', '/v1/object-exploration-folders', 'ana');
  assert.ok(!anaFolders.body.items.some((item: any) => item.id === folder.body.id));
  assert.equal((await write('PUT', folderPath, 'ana', { name: 'Minha' }, 1)).status, 404);
  assert.equal((await write('DELETE', folderPath, 'ana', undefined, 1)).status, 404);
  assert.equal((await write('POST', '/v1/object-explorations', 'ana', exploration({ folderId: folder.body.id }))).status, 400);
  // The owner uses, renames and erases; the exploration returns to the root with new revision.
  const saved = await write('POST', '/v1/object-explorations', 'bia', exploration({ name: 'Na pasta', folderId: folder.body.id }));
  assert.equal(saved.status, 201, saved.raw);
  const listed = await call('GET', '/v1/object-exploration-folders', 'bia');
  assert.deepEqual(listed.body.items.map((item: any) => item.name), ['Atrasos']);
  const renamed = await write('PUT', folderPath, 'bia', { name: 'Atrasos de setembro' }, 1);
  assert.deepEqual([renamed.status, renamed.body.name, renamed.body.revision], [200, 'Atrasos de setembro', 2]);
  assert.equal((await write('DELETE', folderPath, 'bia', undefined, 1)).status, 409);
  assert.equal((await write('DELETE', folderPath, 'bia', undefined, 2)).status, 204);
  const after = await call('GET', `/v1/object-explorations/${saved.body.id}`, 'bia');
  assert.deepEqual([after.body.folderId, after.body.revision], [null, 2]);
  assert.deepEqual((await call('GET', '/v1/object-exploration-folders', 'bia')).body.items, []);
});

test('Search around a set: links in both directions, only readable types; those who do not read the type of match receive 404', async () => {
  const body = { type: orderRef, objectIds: ['order:PED-1002', 'order:PED-1004'] };
  assert.equal((await call('POST', '/v1/objects:around', 'ana', { body: { ...body, objectIds: ['customer:C-001'] } })).status, 400);
  const around = await call('POST', '/v1/objects:around', 'ana', { body });
  assert.equal(around.status, 200, around.raw);
  assert.ok(isValid('ObjectAroundResult', around.body), around.raw);
  const link = (result: any, relationType: string, direction: string) => result.links.find((entry: any) => entry.relationType === relationType && entry.direction === direction);
  assert.deepEqual(link(around.body, 'customerId', 'outgoing')?.objectIds, ['customer:C-001', 'customer:C-002']);
  assert.deepEqual(link(around.body, 'supplierId', 'outgoing')?.objectIds, ['supplier:S-01', 'supplier:S-02']);
  assert.deepEqual([link(around.body, 'orderId', 'incoming')?.typeId, link(around.body, 'orderId', 'incoming')?.objectIds], ['delivery', ['delivery:ENT-02', 'delivery:ENT-03']]);
  // dani does not read Customer or Supplier: these links do not appear; Delivery yes.
  const partial = await call('POST', '/v1/objects:around', 'dani', { body });
  assert.equal(partial.status, 200, partial.raw);
  assert.deepEqual(partial.body.links.map((entry: any) => entry.typeId), ['delivery']);
  assert.equal((await call('POST', '/v1/objects:around', 'caio', { body })).status, 404);
});

test('FORCE RLS: no subject in the session no folder appears and no exploitation is created on behalf of another person', async () => {
  const folders = await w.app.withTenant(A, s => s.query('SELECT * FROM ontologia.object_exploration_folders'));
  assert.equal(folders.rows.length, 0);
  await assert.rejects(w.app.withTenant(A, s => s.query(
    `INSERT INTO ontologia.object_explorations (tenant_id, workspace_id, exploration_id, owner_subject_id, owner_kind, kind, name, type_id, state, updated_by)
     VALUES ($1, $2, 'forjada', 'ana', 'human', 'exploration', 'Forjada', 'order', '{}', 'ana')`, [A, WS1])));
  await assert.rejects(w.app.withTenant(A, s => s.query(
    `INSERT INTO ontologia.object_explorations (tenant_id, workspace_id, exploration_id, owner_subject_id, owner_kind, kind, name, type_id, state, updated_by)
     VALUES ($1, $2, 'forjada', 'ana', 'human', 'exploration', 'Forjada', 'order', '{}', 'ana')`, [A, WS1]), { subject: 'bia' }));
});
