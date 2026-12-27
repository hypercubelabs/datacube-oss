// Object type roles from the Security tab (Viewer, Editor, Owner, as in Palantir Foundry), with disposable PostgreSQL and IdP test.
// Common users of truth: only the `users` group that every human receives, without administrator rule and without joke rule. The owner of the type
// grants the role by PUT /v1/permissions/object-type/{id}; After that one person proposes, the other sees the proposal in line and approves.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { ActionProposal, Principal, TypedValue } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { unwrap } from '@datacube/catalog';
import { deliveryDateAction } from '@datacube/actions/fixture';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { A, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

let w: World;
let types: ReturnType<typeof fixtureTypes>;
const ctx = { requestId: 'req-object-type-roles' };
const deliveryColumns = ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'];
const everyColumn = [...new Set(Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name))), 'priority', ...deliveryColumns];
const fourEyes = 'alterar-data-quatro-olhos';

const identityOf = (subject: string, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): ResolvedIdentity => ({
  principal: { tenantId: A, workspaceId: WS1, subjectId: subject, subjectKind: kind, groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
});

before(async () => {
  w = await buildWorld();
  const seed = { actor: installer(A), requestId: 'seed-object-type-roles' };
  await w.app.withTenant(A, async s => {
    // modeler creates the types and action. one, beto, vera and nina are common users (only the `users` group); beto is also in `curadores`.
    for (const [subject, groups] of [['modeler', ['modelers']], ['uma', []], ['beto', ['curadores']], ['vera', []], ['nina', []]] as const) {
      await grantMembership(s, seed, { workspaceId: WS1, subjectId: subject, subjectKind: 'human', groups: [...groups] });
    }
    const rule = (policyId: string, subject: { kind: 'service' | 'group'; id: string }, resource: { kind: string }, operations: string[], allowedColumns: string[] = []) =>
      publishPolicy(s, seed, { policyId, workspaceId: WS1, subject, resource, operations, allowedColumns });
    await rule('admins-datasets', { kind: 'group', id: 'admins' }, { kind: 'dataset' }, ['create', 'read', 'write', 'delete'], everyColumn);
    await rule('worker-datasets', { kind: 'service', id: 'svc-worker' }, { kind: 'dataset' }, ['read', 'write'], everyColumn);
    await rule('modelers-datasets', { kind: 'group', id: 'modelers' }, { kind: 'dataset' }, ['read'], everyColumn);
    await rule('modelers-types', { kind: 'group', id: 'modelers' }, { kind: 'object-type' }, ['create', 'read', 'write'], everyColumn);
    await rule('modelers-actions', { kind: 'group', id: 'modelers' }, { kind: 'action' }, ['create', 'read']);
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
  types = fixtureTypes({ tenantId: A, workspaceId: WS1 }, ids);
  for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) unwrap(await w.app.withTenant(A, s => w.ontology.createType(s, modeler, types[key], `type-${key}`, ctx)));
  const summary = await w.app.withTenant(A, s => w.ontology.projectPending(s, { requestId: 'req-projection' }));
  assert.deepEqual(summary.failed, []);
  unwrap(await w.app.withTenant(A, s => w.actions.registerDefinition(s, modeler, deliveryDateAction({ actionId: fourEyes, separationOfDuties: true }), ctx)));
});
after(async () => { assert.deepEqual(w.unexpected, []); await w.close(); });

interface Reply { status: number; body: any; raw: string; headers: Record<string, any> }
async function call(method: 'GET' | 'POST' | 'PUT', url: string, who: string, options: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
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
const str = (value: string): TypedValue => ({ type: 'string', value });
const day = (value: string): TypedValue => ({ type: 'date', value });
const typeIds = async (who: string) => { const r = await call('GET', '/v1/object-types', who); assert.equal(r.status, 200, r.raw); return r.body.items.map((item: any) => item.publishedVersion.ref.id); };
const pending = async (who: string) => { const r = await call('GET', '/v1/action-proposals?state=pending', who); assert.equal(r.status, 200, r.raw); return r.body.items.map((item: any) => item.ref.id); };
const security = (who: string) => call('GET', '/v1/permissions/object-type/delivery', who);
async function setRoles(who: string, changes: unknown[]): Promise<Reply> {
  const current = await security(who);
  return call('PUT', '/v1/permissions/object-type/delivery', who, { body: { changes }, headers: { 'if-match': current.status === 200 ? current.headers.etag : '"' + '0'.repeat(64) + '"', 'idempotency-key': key('roles') } });
}
const human = (id: string, level: string | null) => ({ principal: { kind: 'human', id }, level });
async function propose(who: string, delivery: string, date: string): Promise<Reply> {
  const read = await call('GET', `/v1/objects/${delivery}`, who);
  assert.equal(read.status, 200, read.raw);
  return call('POST', '/v1/action-proposals', who, { body: { definition: { tenantId: A, workspaceId: WS1, kind: 'action', id: fourEyes, version: 'current' }, input: { delivery: str(delivery), newDate: day(date) }, readSet: [read.body.object] }, headers: { 'idempotency-key': key('prop') } });
}
const approve = (who: string, proposal: ActionProposal, etag: string) =>
  call('POST', `/v1/action-proposals/${proposal.ref.id}/approval`, who, { body: { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve', apply: true }, headers: { 'if-match': etag, 'idempotency-key': key('apv') } });

test('security tab of type: no role the common user does not see type, object, action or proposal; the owner grants Editor and one proposes, the other approves', async () => {
  // Before the concession: common user sees nothing (only the `users` group, without joke rule).
  for (const who of ['uma', 'beto']) {
    assert.ok(!(await typeIds(who)).includes('delivery'));
    assert.equal((await call('GET', '/v1/objects/delivery:ENT-01', who)).status, 404);
    assert.deepEqual((await call('GET', '/v1/action-definitions', who)).body, { items: [], nextCursor: null });
  }
  // Owner (who created the type) reads the tab: he himself as Owner; the list is of the real rules.
  const before = await security('modeler');
  assert.equal(before.status, 200, before.raw);
  assert.ok(isValid('ItemPermissions', before.body), before.raw);
  assert.deepEqual([before.body.kind, before.body.ownerSubjectId], ['object-type', 'modeler']);
  assert.ok(before.body.grants.some((g: any) => g.owner && g.principal.id === 'modeler' && g.level === 'manage'));
  // Who is neither owner nor Owner does not change access (and does not find the type).
  assert.ok([403, 404].includes((await setRoles('nina', [human('nina', 'manage')])).status));
  // Editor for one (person) and the curator group (beto); Viewer for vera.
  const granted = await setRoles('modeler', [human('uma', 'edit'), { principal: { kind: 'group', id: 'curadores' }, level: 'edit' }, human('vera', 'view')]);
  assert.equal(granted.status, 200, granted.raw);
  assert.ok(isValid('ItemPermissions', granted.body), granted.raw);
  const level = (kind: string, id: string) => granted.body.grants.find((g: any) => !g.owner && g.principal.kind === kind && g.principal.id === id)?.level;
  assert.deepEqual([level('human', 'uma'), level('group', 'curadores'), level('human', 'vera')], ['edit', 'edit', 'view']);
  const roleRows = (body: any) => body.grants.filter((g: any) => !g.owner && ['uma', 'curadores', 'vera', 'nina'].includes(g.principal.id));
  assert.equal(roleRows(granted.body).length, 3);
  for (const g of roleRows(granted.body)) assert.deepEqual([...g.allowedColumns].sort(), [...deliveryColumns].sort());

  // one sees the type, objects and action; proposes. The proposal itself does not approve (four eyes).
  for (const who of ['uma', 'beto', 'vera']) assert.ok((await typeIds(who)).includes('delivery'), who);
  const list = await call('GET', '/v1/objects?type=delivery', 'uma');
  assert.equal(list.status, 200, list.raw);
  assert.ok(list.body.items.length > 0);
  assert.ok((await call('GET', '/v1/action-definitions', 'uma')).body.items.some((item: any) => item.ref.id === fourEyes));
  const proposed = await propose('uma', 'delivery:ENT-02', '2026-12-09');
  assert.equal(proposed.status, 201, proposed.raw);
  assert.equal(proposed.body.proposerSubjectId, 'uma');
  assert.equal((await approve('uma', proposed.body, proposed.headers.etag)).status, 403);
  // beto (Editor by group) sees the proposal of another person in queue and approves; approve with apply applies.
  assert.ok((await pending('beto')).includes(proposed.body.ref.id));
  assert.ok(!(await pending('uma')).includes(proposed.body.ref.id), 'the proposal itself does not fit in the list of those who proposed it.');
  const approved = await approve('beto', proposed.body, proposed.headers.etag);
  assert.equal(approved.status, 201, approved.raw);
  const after = await call('GET', '/v1/objects/delivery:ENT-02', 'vera');
  assert.equal(after.status, 200, after.raw);
  assert.deepEqual(after.body.properties.operationalDate, day('2026-12-09'));

  // vera (Viewer) reads the type and object, but does not see the action, does not propose, does not approve and does not change access.
  assert.deepEqual((await call('GET', '/v1/action-definitions', 'vera')).body, { items: [], nextCursor: null });
  const viewer = await propose('vera', 'delivery:ENT-03', '2026-12-10');
  assert.ok([403, 404].includes(viewer.status), viewer.raw);
  assert.deepEqual(await pending('vera'), []);
  assert.equal((await setRoles('vera', [human('vera', 'manage')])).status, 403);

  // Repeal the role takes it all out again.
  const revoked = await setRoles('modeler', [human('uma', null)]);
  assert.equal(revoked.status, 200, revoked.raw);
  assert.ok(!revoked.body.grants.some((g: any) => !g.owner && g.principal.id === 'uma'));
  assert.ok(!(await typeIds('uma')).includes('delivery'));
  assert.equal((await call('GET', '/v1/objects/delivery:ENT-01', 'uma')).status, 404);
  assert.deepEqual((await call('GET', '/v1/action-definitions', 'uma')).body, { items: [], nextCursor: null });
});

test('Security tab type: Owner granted manages access; new property of the following version enters the roles of type', async () => {
  const owner = await setRoles('modeler', [human('nina', 'manage')]);
  assert.equal(owner.status, 200, owner.raw);
  // nina, Owner by the tab, changes access without having created the type and without being administrator.
  const byNina = await setRoles('nina', [human('uma', 'view')]);
  assert.equal(byNina.status, 200, byNina.raw);
  assert.ok((await typeIds('uma')).includes('delivery'));
  assert.equal((await propose('uma', 'delivery:ENT-04', '2026-12-11')).status === 201, false, 'Viewer does not propose');
  // Version 2 of the type with a new operating property: the roles pass to cobri-la.
  const extended = { ...types.delivery, properties: [...types.delivery.properties, { column: { name: 'note', type: 'string', nullable: true }, owner: 'operational', derivation: null }] };
  const v2 = await call('POST', '/v1/object-types/delivery/versions', 'modeler', { body: extended, headers: { 'idempotency-key': key('v2'), 'if-match': '"1"' } });
  assert.equal(v2.status, 201, v2.raw);
  const roles = await security('modeler');
  assert.equal(roles.status, 200, roles.raw);
  const roleRows = roles.body.grants.filter((g: any) => !g.owner && ['uma', 'curadores', 'vera', 'nina'].includes(g.principal.id));
  assert.equal(roleRows.length, 4);
  for (const g of roleRows) assert.ok(g.allowedColumns.includes('note'), JSON.stringify(g));
  const object = await call('GET', '/v1/objects/delivery:ENT-01', 'vera');
  assert.equal(object.status, 200, object.raw);
  // "Organization" access policy: the `users` group (every member) as Viewer; "Restricted" takes the role of the group.
  assert.ok(!(await typeIds('bob')).includes('delivery'));
  const organization = await setRoles('modeler', [{ principal: { kind: 'group', id: 'users' }, level: 'view' }]);
  assert.equal(organization.status, 200, organization.raw);
  assert.ok((await typeIds('bob')).includes('delivery'));
  assert.equal((await setRoles('modeler', [{ principal: { kind: 'group', id: 'users' }, level: null }])).status, 200);
  assert.ok(!(await typeIds('bob')).includes('delivery'));
});

test('Security tab of type, like screen: Owner who did not create type adds a common user as Editor (Add) and removes it (bink with policyId)', async () => {
  await w.app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'seed-rui' }, { workspaceId: WS1, subjectId: 'rui', subjectKind: 'human', groups: [] }));
  assert.equal((await setRoles('modeler', [human('nina', 'manage')])).status, 200);
  assert.ok(!(await typeIds('rui')).includes('delivery'));
  // Add: the person chosen in /v1/principals and the role next to it, in a PUT with If-Match.
  const people = await call('GET', '/v1/principals', 'nina');
  assert.equal(people.status, 200, people.raw);
  assert.ok(people.body.items.some((p: any) => p.kind === 'human' && p.id === 'rui'));
  const added = await setRoles('nina', [human('rui', 'edit')]);
  assert.equal(added.status, 200, added.raw);
  const row = added.body.grants.find((g: any) => !g.owner && g.principal.kind === 'human' && g.principal.id === 'rui');
  assert.equal(row?.level, 'edit');
  // The Editor sees the type, objects and action, and proposes.
  assert.ok((await typeIds('rui')).includes('delivery'));
  assert.ok((await call('GET', '/v1/action-definitions', 'rui')).body.items.some((item: any) => item.ref.id === fourEyes));
  const proposed = await propose('rui', 'delivery:ENT-05', '2026-12-12');
  assert.equal(proposed.status, 201, proposed.raw);
  // Recycle Bin: same PUT with level null and policyId of the line. With old If-Match, 409 and nothing changes.
  const stale = await call('PUT', '/v1/permissions/object-type/delivery', 'nina', { body: { changes: [{ principal: { kind: 'human', id: 'rui' }, level: null, policyId: row.policyId }] }, headers: { 'if-match': '"' + '0'.repeat(64) + '"', 'idempotency-key': key('stale') } });
  assert.equal(stale.status, 409, stale.raw);
  assert.ok((await typeIds('rui')).includes('delivery'));
  const removed = await setRoles('nina', [{ ...human('rui', null), policyId: row.policyId }]);
  assert.equal(removed.status, 200, removed.raw);
  assert.ok(!removed.body.grants.some((g: any) => !g.owner && g.principal.id === 'rui'));
  assert.ok(!(await typeIds('rui')).includes('delivery'));
  assert.equal((await call('GET', '/v1/objects/delivery:ENT-05', 'rui')).status, 404);
  assert.deepEqual((await call('GET', '/v1/action-definitions', 'rui')).body, { items: [], nextCursor: null });
});
