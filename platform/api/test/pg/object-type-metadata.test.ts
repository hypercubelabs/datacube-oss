// DAT-66: HTTP contract with disposable PostgreSQL and identity authenticated by the test IdP.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS1, WS2, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';
import type { ResolvedIdentity } from '@datacube/identity';

let w: World; let token: string; let group: string; let dataset: string;
const ctx = { requestId: 'metadata-proof' };
const ref = (kind: string, id: string, version = 'current') => ({ tenantId: A, workspaceId: WS1, kind, id, version });
const identity = (): ResolvedIdentity => ({ principal: { tenantId: A, workspaceId: WS1, subjectId: 'carol', subjectKind: 'human', groups: ['admins'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3600_000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'a'.repeat(64), expiresAt: 0 } });
const request = (id = 'metadata') => ({ typeId: id, displayName: 'Pessoa', pluralName: 'Clientes', description: 'Faturamento', icon: 'users', color: '#12aBcD', groups: [group], identifierProperty: 'id', properties: [{ column: { name: 'id', type: 'string', nullable: false }, owner: 'source', derivation: null }], interfaces: [], relations: [], projection: { dataset: ref('dataset', dataset), strategy: 'materialized' } });
async function call(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown, key?: string, bearer: string | null = token, extra: Record<string, string> = {}) {
  const r = await w.fastify.inject({ method, url, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(key ? { 'idempotency-key': key } : {}), ...extra }, ...(body === undefined ? {} : { payload: body as any }) });
  return { status: r.statusCode, body: r.body ? r.json() : null, headers: r.headers };
}
before(async () => {
  w = await buildWorld();
  await w.app.withTenant(A, async s => {
    const seed = { actor: installer(A), requestId: 'metadata-setup' };
    await publishPolicy(s, seed, { policyId: 'metadata-datasets', workspaceId: WS1, subject: { kind: 'human', id: 'carol' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write'], allowedColumns: ['id'] });
    // Admin does not receive read or properties: reading the type depends on the owner's grant.
    await publishPolicy(s, seed, { policyId: 'metadata-admin-types', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'object-type' }, operations: ['create', 'write'], allowedColumns: [] });
  });
  dataset = unwrap(await w.app.withTenant(A, s => w.catalog.createAsset(s, identity(), { parent: null, kind: 'dataset', name: 'Metadados', classification: 'internal' }, 'metadata-ds', ctx))).ref.id;
  unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, identity(), { commit: { dataset: ref('dataset', dataset, 'r1'), expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: 'metadata-run', attemptId: 'metadata-attempt', fencingToken: 1, idempotencyKey: 'metadata-commit', validatedOutputDigest: digestRow('2') }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }] }, format: 'iceberg', physicalBinding: ref('iceberg-binding', 'metadata-binding', 'v1') }, ctx)));
  token = await w.token({ sub: 'carol' });
});
after(async () => { try { if (w) assert.deepEqual(w.unexpected, []); } finally { await w?.close(); } });

test('HTTP groups: 401, 403 without create, admin creates with idempotence; GET isola tenant and workspace', async () => {
  for (const url of ['/v1/object-type-groups', '/v1/object-type-groups/missing']) assert.equal((await call('GET', url, undefined, undefined, null)).status, 401);
  assert.equal((await call('POST', '/v1/object-type-groups', {}, 'anon', null)).status, 401);
  assert.equal((await call('POST', '/v1/object-type-groups', { name: 'x' }, 'no-create', await w.token({ sub: 'bob' }))).status, 403);
  assert.equal((await call('POST', '/v1/object-type-groups', { name: 'x' })).status, 400);
  const created = await call('POST', '/v1/object-type-groups', { name: 'Financeiro', description: 'Receitas' }, 'group');
  assert.equal(created.status, 201, JSON.stringify(created.body)); assert.ok(isValid('ObjectTypeGroup', created.body));
  group = created.body.ref.id;
  assert.equal(created.headers.location, `/v1/object-type-groups/${group}`);
  assert.deepEqual((await call('POST', '/v1/object-type-groups', { name: 'Financeiro', description: 'Receitas' }, 'group')).body, created.body);
  assert.equal((await call('POST', '/v1/object-type-groups', { name: 'Outra' }, 'group')).status, 409);
  assert.equal((await call('POST', '/v1/object-type-groups', { name: 'x', description: 'x'.repeat(2001) }, 'long')).status, 400);
  assert.deepEqual((await call('GET', `/v1/object-type-groups/${group}`)).body, created.body);
  assert.equal((await call('GET', '/v1/object-type-groups')).body.items.length, 1);
  for (const other of [await w.token({ sub: 'zed', tenant: B }), await w.token({ sub: 'carol', workspace: WS2 })]) {
    assert.equal((await call('GET', `/v1/object-type-groups/${group}`, undefined, undefined, other)).status, 404);
    assert.deepEqual((await call('GET', '/v1/object-type-groups', undefined, undefined, other)).body.items, []);
  }
});

test('HTTP types: creation, new version, lista/busca and history save metadata and creator reading', async () => {
  const created = await call('POST', '/v1/object-types', request(), 'type');
  assert.equal(created.status, 201, JSON.stringify(created.body)); assert.ok(isValid('ObjectTypeVersion', created.body));
  assert.equal(created.body.pluralName, 'Clientes'); assert.deepEqual(created.body.groups, [group]);
  for (const q of ['PESSOA', 'CLIENTES', 'FATURAMENTO']) {
    const listed = await call('GET', `/v1/object-types?q=${q}&group=${group}`);
    assert.equal(listed.status, 200); assert.equal(listed.body.items[0].publishedVersion.displayName, 'Pessoa');
  }
  const updated = await call('POST', '/v1/object-types/metadata/versions', { ...request(), displayName: 'Cliente', description: 'Nova' }, 'v2', token, { 'if-match': '"1"' });
  assert.equal(updated.status, 201, JSON.stringify(updated.body)); assert.equal(updated.body.ref.version, 'v2');
  const detail = await call('GET', '/v1/object-types/metadata');
  assert.equal(detail.status, 200); assert.equal(detail.body.publishedVersion.displayName, 'Cliente');
  assert.equal(detail.body.versions.items.find((v: any) => v.ref.version === 'v1').description, 'Faturamento');
  const bob = await w.token({ sub: 'bob' });
  assert.deepEqual((await call('GET', `/v1/object-types?q=CLIENTES&group=${group}`, undefined, undefined, bob)).body.items, []);
  assert.equal((await call('GET', '/v1/object-types/metadata', undefined, undefined, bob)).status, 404);
  for (const invalid of [{ description: 'x'.repeat(2001) }, { icon: 'anything' }, { color: 'red' }, { groups: ['missing'] }]) assert.equal((await call('POST', '/v1/object-types', { ...request('invalid'), ...invalid }, 'bad-' + Object.keys(invalid)[0])).status, 400);
  assert.equal((await call('GET', '/v1/object-types?group=*')).status, 400);
  assert.equal((await call('GET', '/v1/object-types?q=' + 'x'.repeat(257))).status, 400);
});

test('HTTP DAT-111: aliases, contact, title and property names and link; delete blocks with link, asks If-Match and goes away', async () => {
  const self = { name: 'parentes', targetType: ref('object-type', 'dat111'), cardinality: 'many', onDelete: 'unlink', displayName: 'Parentes', inverseDisplayName: 'Parente de' };
  const body = { ...request('dat111'), aliases: ['Freguês'], contact: 'Ana', titleProperty: 'id', properties: [{ ...request().properties[0], displayName: 'Código', description: 'Chave do cliente' }], relations: [self] };
  assert.equal((await call('POST', '/v1/object-types', { ...body, titleProperty: 'nao_existe' }, 'dat111-bad-title')).status, 400);
  const created = await call('POST', '/v1/object-types', body, 'dat111');
  assert.equal(created.status, 201, JSON.stringify(created.body)); assert.ok(isValid('ObjectTypeVersion', created.body));
  assert.deepEqual([created.body.aliases, created.body.contact, created.body.titleProperty], [['Freguês'], 'Ana', 'id']);
  assert.deepEqual([created.body.properties[0].displayName, created.body.properties[0].description], ['Código', 'Chave do cliente']);
  assert.deepEqual([created.body.relations[0].displayName, created.body.relations[0].inverseDisplayName], ['Parentes', 'Parente de']);
  assert.equal((await call('GET', '/v1/object-types?q=FREGUÊS')).body.items.length, 1);
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'dat111-delete' }, { policyId: 'dat111-delete', workspaceId: WS1, subject: { kind: 'group', id: 'admins' }, resource: { kind: 'object-type' }, operations: ['delete'], allowedColumns: [] }));
  assert.equal((await call('DELETE', '/v1/object-types/dat111')).status, 400);
  const linked = await call('DELETE', '/v1/object-types/dat111', undefined, undefined, token, { 'if-match': '"1"' });
  assert.equal(linked.status, 409); assert.deepEqual(linked.body.details, [{ field: 'relations', reason: 'conflict' }]);
  assert.equal((await call('POST', '/v1/object-types/dat111/versions', { ...body, relations: [] }, 'dat111-v2', token, { 'if-match': '"1"' })).status, 201);
  assert.equal((await call('DELETE', '/v1/object-types/dat111', undefined, undefined, token, { 'if-match': '"1"' })).status, 409);
  assert.equal((await call('DELETE', '/v1/object-types/dat111', undefined, undefined, await w.token({ sub: 'bob' }), { 'if-match': '"2"' })).status, 404);
  assert.equal((await call('DELETE', '/v1/object-types/dat111', undefined, undefined, token, { 'if-match': '"2"' })).status, 204);
  assert.equal((await call('GET', '/v1/object-types/dat111')).status, 404);
  assert.equal((await call('GET', '/v1/object-types?q=FREGUÊS')).body.items.length, 0);
  assert.equal((await call('DELETE', '/v1/object-types/dat111', undefined, undefined, token, { 'if-match': '"2"' })).status, 404);
});

test('HTTP title: default saves, null cleans without persisting null, replay saves version and acesso/CAS refuse', async () => {
  const body = request('clear_title'), url = '/v1/object-types/clear_title/versions';
  const create = await call('POST', '/v1/object-types', { ...body, titleProperty: 'id' }, 'clear-create');
  assert.equal(create.status, 201, JSON.stringify(create.body));
  const preserve = await call('POST', url, body, 'clear-preserve', token, { 'if-match': '"1"' });
  assert.equal(preserve.status, 201, JSON.stringify(preserve.body)); assert.equal(preserve.body.titleProperty, 'id');
  const clear = { ...body, titleProperty: null };
  for (const bearer of [await w.token({ sub: 'bob' }), await w.token({ sub: 'zed', tenant: B }), await w.token({ sub: 'carol', workspace: WS2 })]) {
    assert.equal((await call('POST', url, clear, 'clear-denied', bearer, { 'if-match': '"2"' })).status, 404);
  }
  assert.equal((await call('POST', url, clear, 'clear-stale', token, { 'if-match': '"1"' })).status, 409);
  const cleared = await call('POST', url, clear, 'clear-once', token, { 'if-match': '"2"' });
  assert.equal(cleared.status, 201, JSON.stringify(cleared.body)); assert.equal(cleared.body.ref.version, 'v3');
  assert.equal(Object.hasOwn(cleared.body, 'titleProperty'), false); assert.ok(isValid('ObjectTypeVersion', cleared.body));
  assert.equal((await call('POST', url, body, 'clear-once', token, { 'if-match': '"2"' })).status, 409, 'null and absence are distinct commands');
  const restored = await call('POST', url, { ...body, titleProperty: 'id' }, 'clear-restore', token, { 'if-match': '"3"' });
  assert.equal(restored.status, 201, JSON.stringify(restored.body)); assert.equal(restored.body.titleProperty, 'id');
  assert.deepEqual((await call('POST', url, clear, 'clear-once', token, { 'if-match': '"2"' })).body, cleared.body);
  const versions = (await w.app.withTenant(A, s => s.query<{ version_no: number; definition: Record<string, unknown> }>(
    'SELECT version_no, definition FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 ORDER BY version_no', [A, WS1, 'clear_title']))).rows;
  assert.deepEqual(versions.map(v => v.definition.titleProperty), ['id', 'id', undefined, 'id']);
  assert.equal(Object.hasOwn(versions[2]!.definition, 'titleProperty'), false);
  const fresh = await call('POST', '/v1/object-types', { ...request('null_initial'), titleProperty: null }, 'null-create');
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body)); assert.equal(Object.hasOwn(fresh.body, 'titleProperty'), false);
});
