// Partner Connect (DAT-248, CON-16, slice 7) by the actual API with disposable PostgreSQL and test IdP. Proof: Connect creates service account
// `<PARCEIRO>_USER`, the minimal scope token and only the requested privileges (nothing else); the token appears once and never again in GET, list,
// receipt, audit or database; the token reads only the catalogue and scheme granted (other scheme and other workspace, no); disconnect rescind
// token (no login), revokes privileges and disables the account; non-administra receives 403; the URL "Connect to partner" has no secret.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRunsService } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { ensureDefaultNamespaces } from '@datacube/catalog';
import { buildWorld, A, WS1, WS2, installer } from './world.ts';
import type { World } from './world.ts';
import { connectUrl, partnerOf, partnerTokenScopes, privilegesOf } from '../../src/partner-connect/service.ts';

let w: World, admin: string, user: string, poolId = '';
let keys = 0;
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, token: string, payload?: unknown, headers: Record<string, string> = {}) =>
  w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(method === 'GET' ? {} : { 'idempotency-key': `k-${++keys}` }), ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
const FIVETRAN = 'partner-fivetran-integration', MATILLION = 'partner-matillion-data-productivity-cloud-integration', HEVO = 'partner-hevo-data-integration';
const request = (partner: string, extra: Record<string, unknown> = {}) => ({ partner, catalog: 'workspace', schema: 'default', computePool: poolId, tokenLifetimeDays: 90, ...extra });
/** Search for the value of the token in everything that the server guards: connection, idempotence receipts, policies, audit and credentials. */
const storedAnywhere = async (secret: string) => {
  const tables = ['dados.partner_connections', 'fundacao.idempotency', 'fundacao.policies', 'fundacao.audit', 'aplicacoes.credentials', 'fundacao.memberships'];
  for (const t of tables) {
    const r = await w.testDb.admin.query(`SELECT count(*)::int AS n FROM ${t} WHERE row_to_json(${t.split('.')[1]})::text LIKE '%' || $1 || '%'`, [secret]);
    if (r.rows[0].n > 0) return t;
  }
  return null;
};
const policiesOf = async (subjectId: string) => (await w.testDb.admin.query(
  `SELECT resource_kind, resource_id, operations, expires_at FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='service' AND subject_id=$3 ORDER BY resource_kind, resource_id, operations`, [A, WS1, subjectId])).rows;

before(async () => {
  // Install compute capability (like datacube up saves): Without it no warehouse is created.
  process.env.DATACUBE_COMPUTE_MEMORY_BYTES = String(512 * 1024 ** 2); process.env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS = '2'; process.env.DATACUBE_MAX_PARALLEL = '2';
  w = await buildWorld({ runs: ({ versionKey }) => createRunsService({ policy: { versionKey } }) });
  admin = await w.token({ sub: 'admin', tenant: A, workspace: WS1, scope: 'datacube.read' });
  user = await w.token({ sub: 'ana', tenant: A, workspace: WS1, scope: 'datacube.read' });
  await w.app.withTenant(A, async s => {
    const ctx = adminContext(A, WS1), c = { actor: installer(A), requestId: 'setup' };
    await grantMembership(s, c, { workspaceId: WS1, subjectId: 'admin', subjectKind: 'human', groups: ['admin', 'users'] });
    await grantMembership(s, { actor: installer(A, WS2), requestId: 'setup' }, { workspaceId: WS2, subjectId: 'admin', subjectKind: 'human', groups: ['admin', 'users'] });
    ({ poolId } = await seedDuckdbEngine(s, ctx, WS1));
    // What the admin screen already has on the installation: catalog/scheme, warehouse and engine, and reading the workspace identity (Settings › Identity).
    for (const kind of ['catalog', 'schema', 'compute_pool', 'engine', 'workspace-identity']) await publishPolicy(s, ctx, { policyId: `admin-${kind}`, workspaceId: WS1, subject: { kind: 'group', id: 'admin' }, resource: { kind }, operations: ['create', 'read', 'write', 'delete', 'execute', 'use_catalog', 'use_schema'] });
    await ensureDefaultNamespaces(s, WS1, { principal: ctx.actor, requestId: 'setup' });
    await ensureDefaultNamespaces(s, WS2, { principal: adminContext(A, WS2).actor, requestId: 'setup' });
  });
  // Another scheme in the same catalog: the partner gets nothing on it.
  const other = await call('POST', '/v1/catalogs/workspace/schemas', admin, { name: 'finance' });
  assert.equal(other.statusCode, 201, other.body);
});
after(async () => { if (w) { assert.deepEqual(w.unexpected, []); await w.close(); } });

test('partner catalogue: the seven of CON-16, with each one\'s privileges; anyone with session sees, without token', async () => {
  const r = await call('GET', '/v1/partner-connect/partners', user);
  assert.equal(r.statusCode, 200, r.body);
  const items = r.json().items;
  assert.deepEqual(items.map((p: any) => p.id).sort(), [FIVETRAN, HEVO, 'partner-informatica-cloud-data-integration-integration', MATILLION, 'partner-rivery-integration', 'partner-rudderstack-integration', 'partner-snowplow-integration'].sort());
  assert.deepEqual(items.find((p: any) => p.id === FIVETRAN).privileges, ['USE CATALOG', 'USE SCHEMA', 'SELECT', 'CREATE TABLE']);
  assert.deepEqual(items.find((p: any) => p.id === MATILLION).privileges, ['USE CATALOG', 'USE SCHEMA', 'SELECT']);
  assert.ok(items.every((p: any) => p.connected === false && p.site.startsWith('https://')));
  assert.ok(!r.body.includes('dcpat.'));
});

test('who is not workspace administrator receives 403 when connecting, listing, reading and disconnecting', async () => {
  for (const [method, url, body] of [['POST', '/v1/partner-connections', request(FIVETRAN)], ['GET', '/v1/partner-connections'], ['GET', '/v1/partner-connections/pc-00000000-0000-4000-8000-000000000000'], ['DELETE', '/v1/partner-connections/pc-00000000-0000-4000-8000-000000000000']] as const) {
    const r = await call(method, url, user, body, method === 'DELETE' ? { 'if-match': `"${'0'.repeat(64)}"` } : {});
    assert.equal(r.statusCode, 403, `${method} ${url}: ${r.body}`);
  }
});

let connection: any, secret = '';
test('Connecting Fivetran creates FIVETRAN_USER, a minimal scope token and only USE CATALOG, USE SCHEMA, SELECT and CREATE TABLE in the chosen catalog and scheme', async () => {
  const r = await call('POST', '/v1/partner-connections', admin, request(FIVETRAN));
  assert.equal(r.statusCode, 201, r.body);
  const body = r.json();
  assert.equal(body.replayed, false);
  assert.match(body.secret, /^dcpat\./);
  secret = body.secret; connection = body.connection;
  assert.equal(connection.state, 'connected');
  assert.equal(connection.servicePrincipal.name, 'FIVETRAN_USER');
  assert.deepEqual(connection.privileges, ['USE CATALOG', 'USE SCHEMA', 'SELECT', 'CREATE TABLE']);
  assert.equal(connection.computePool, poolId); assert.equal(connection.computePoolCreated, false);
  assert.equal(r.headers.etag, connection.etag);
  // Service account: active, in workspace, and only in it.
  const sp = await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}`, admin);
  assert.equal(sp.statusCode, 200); assert.equal(sp.json().active, true); assert.equal(sp.json().name, 'FIVETRAN_USER');
  const memberships = await w.testDb.admin.query('SELECT workspace_id FROM fundacao.memberships WHERE tenant_id=$1 AND subject_id=$2', [A, connection.servicePrincipal.id]);
  assert.deepEqual(memberships.rows.map(m => m.workspace_id), [WS1]);
  // Token: SP, with the requested validity and only given families and transformation (written); without auto-scope.
  const tokens = await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}/tokens`, admin);
  assert.equal(tokens.statusCode, 200);
  const token = tokens.json().items.find((t: any) => t.id === connection.tokenId);
  assert.ok(token); assert.equal(token.revoked, false); assert.equal(token.autoscope, null);
  assert.deepEqual(token.scopes, partnerTokenScopes.map(v => ({ ...v })));
  const days = (new Date(token.expiresAt).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 89 && days <= 90, String(days));
  // Grants: exactly the four in the catalogue/scheme plus CAN USE in the warehouse; nothing in `finance`, nothing in another catalog, no outside column released.
  const policies = await policiesOf(connection.servicePrincipal.id);
  assert.deepEqual(policies.filter(p => p.expires_at === null).map(p => [p.resource_kind, p.resource_id, p.operations]), [
    ['catalog', 'workspace', ['use_catalog']],
    ['compute_pool', poolId, ['execute', 'read']],
    ['schema', 'workspace.default', ['create']],
    ['schema', 'workspace.default', ['read']],
    ['schema', 'workspace.default', ['use_schema']],
  ]);
  assert.equal(connection.endpoint, null, 'without DATACUBE_SQL_GATEWAY_ORIGIN the installation does not announce endpoint');
  assert.ok(!connection.connectUrl.includes(secret.slice(-20)));
});

test('the token appears once: the repetition of the same key, the GET, the list, receipts, audit and database never bring it', async () => {
  const again = await call('POST', '/v1/partner-connections', admin, request(FIVETRAN), { 'idempotency-key': `k-${keys}` });
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json().replayed, true); assert.equal(again.json().secret, undefined);
  for (const url of [`/v1/partner-connections/${connection.id}`, '/v1/partner-connections', '/v1/partner-connect/partners', `/v1/service-principals/${connection.servicePrincipal.id}/tokens`]) {
    const r = await call('GET', url, admin);
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(!r.body.includes(secret) && !r.body.includes(secret.split('.').at(-1)!), url);
  }
  const partners = await call('GET', '/v1/partner-connect/partners', user);
  const fivetran = partners.json().items.find((p: any) => p.id === FIVETRAN);
  assert.equal(fivetran.connected, true); assert.equal(fivetran.connection, connection.id);
  assert.equal(await storedAnywhere(secret.split('.').at(-1)!), null, 'the value of the token is not in any table');
  const audit = await w.testDb.admin.query("SELECT operation FROM fundacao.audit WHERE tenant_id=$1 AND operation IN ('partner-connect.connect','developer.credential.create') ORDER BY operation", [A]);
  assert.deepEqual(audit.rows.map(r => r.operation), ['developer.credential.create', 'partner-connect.connect']);
  // Second connection from the same partner while the first is active: refused, without creating anything.
  const dup = await call('POST', '/v1/partner-connections', admin, request(FIVETRAN));
  assert.equal(dup.statusCode, 409, dup.body);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id=$1 AND service_name='FIVETRAN_USER'", [A])).rows[0].n, 1);
});

test('the partner token reads only the catalogue and scheme granted: another scheme, other catalog and other workspace stay out', async () => {
  const ok = await call('GET', '/v1/catalogs/workspace/schemas/default/tables', secret);
  assert.equal(ok.statusCode, 200, ok.body);
  const finance = await call('GET', '/v1/catalogs/workspace/schemas/finance/tables', secret);
  assert.equal(finance.statusCode, 404, finance.body);
  const catalogs = await call('GET', '/v1/catalogs', secret);
  assert.equal(catalogs.statusCode, 200, catalogs.body);
  assert.deepEqual(catalogs.json().items.map((c: any) => c.name), ['workspace']);
  const schemas = await call('GET', '/v1/catalogs/workspace/schemas', secret);
  assert.equal(schemas.statusCode, 200, schemas.body);
  assert.deepEqual(schemas.json().items.map((c: any) => c.name), ['default']);
  // Outside the scope of the token (Family identidade/aplications): refused even though it is the owner himself.
  const outOfScope = await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}/tokens`, secret);
  assert.equal(outOfScope.statusCode, 403, outOfScope.body);
});

test('the URL "Connect to partner" leads to the partner\'s website with only public parameters (host, path, catalog, schema, account); never token or ids of credentials', () => {
  const endpoint = { serverHostname: 'datacube.example.invalid', port: 443, httpPath: '/v1/compute-pools/pool-duckdb/sql', jdbcUrl: 'jdbc:hive2://datacube.example.invalid:443/default;transportMode=http;httpPath=v1/compute-pools/pool-duckdb/sql;cookieAuth=false;ssl=true', zerobusPath: '/zerobus/v1/tables/{table}/insert' };
  const url = new URL(connectUrl(partnerOf(FIVETRAN)!, endpoint, 'workspace', 'default', 'FIVETRAN_USER'));
  assert.equal(url.origin + url.pathname, 'https://fivetran.com/signup');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['catalog', 'host', 'http_path', 'port', 'principal', 'schema', 'source']);
  assert.equal(url.searchParams.get('principal'), 'FIVETRAN_USER');
  assert.ok(!connection.connectUrl.includes(connection.tokenId) && !connection.connectUrl.includes('dcpat'));
  assert.equal(new URL(connection.connectUrl).searchParams.get('host'), null, 'no gateway announced URL does not invent host');
});

test('disconnect requires If-Match and admin confirmation: revokes token (no login), revokes privileges and disables account', async () => {
  // Review scenario: an extra token issued by hand to the account and a rule granted from outside (schema finance) cannot survive the disconnect or return to the reconnection.
  const spEtag = (await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}`, admin)).headers.etag as string;
  const extra = await call('POST', `/v1/service-principals/${connection.servicePrincipal.id}/tokens`, admin, { name: 'extra', expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(), scopes: [{ family: 'dados', access: 'read' }], autoscope: false }, { 'if-match': spEtag });
  assert.equal(extra.statusCode, 201, extra.body);
  const extraSecret = extra.json().secret as string;
  await w.app.withTenant(A, s => publishPolicy(s, { actor: installer(A), requestId: 'extra' }, { policyId: 'extra-finance', workspaceId: WS1, subject: { kind: 'service', id: connection.servicePrincipal.id }, resource: { kind: 'schema', id: 'workspace.finance' }, operations: ['read', 'use_schema'] }));
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/finance/tables', extraSecret)).statusCode, 200, 'before: extra token read finance');
  assert.equal((await policiesOf(connection.servicePrincipal.id)).filter(p => p.expires_at === null).length, 6);
  const stale = await call('DELETE', `/v1/partner-connections/${connection.id}`, admin, undefined, { 'if-match': `"${'0'.repeat(64)}"` });
  assert.equal(stale.statusCode, 409, stale.body);
  const r = await call('DELETE', `/v1/partner-connections/${connection.id}`, admin, undefined, { 'if-match': connection.etag });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().state, 'disconnected'); assert.ok(r.json().disconnectedAt);
  assert.ok(!r.body.includes('dcpat'));
  const dead = await call('GET', '/v1/catalogs/workspace/schemas/default/tables', secret);
  assert.equal(dead.statusCode, 401, dead.body);
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/finance/tables', extraSecret)).statusCode, 401, 'the extra token also dies');
  const sp = await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}`, admin);
  assert.equal(sp.json().active, false);
  assert.deepEqual((await policiesOf(connection.servicePrincipal.id)).filter(p => p.expires_at === null), [], 'no living rules left for the partner account');
  const partners = await call('GET', '/v1/partner-connect/partners', user);
  assert.equal(partners.json().items.find((p: any) => p.id === FIVETRAN).connected, false);
  // Reconnect the same FIVETRAN_USER account from the previous connection (never a second with the same name), with new token; the old one remains dead.
  const fresh = await call('POST', '/v1/partner-connections', admin, request(FIVETRAN));
  assert.equal(fresh.statusCode, 201, fresh.body);
  const again = fresh.json();
  assert.equal(again.connection.servicePrincipal.id, connection.servicePrincipal.id);
  assert.equal(again.connection.servicePrincipal.name, 'FIVETRAN_USER');
  assert.notEqual(again.connection.tokenId, connection.tokenId);
  assert.equal((await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}`, admin)).json().active, true);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND service_name='FIVETRAN_USER'", [A, WS1])).rows[0].n, 1);
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/default/tables', again.secret)).statusCode, 200, 'the new token reads the scheme granted');
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/default/tables', secret)).statusCode, 401, 'the revoked token remains dead');
  assert.equal((await policiesOf(connection.servicePrincipal.id)).filter(p => p.expires_at === null).length, 5, 'only the five privileges of the new connection live; the extra rule does not return');
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/finance/tables', extraSecret)).statusCode, 401, 'the extra token does not return with reactivation');
  assert.equal((await call('GET', '/v1/catalogs/workspace/schemas/finance/tables', again.secret)).statusCode, 404, 'the new token does not see finance');
  const live = (await call('GET', `/v1/service-principals/${connection.servicePrincipal.id}/tokens`, admin)).json().items.filter((t: any) => !t.revoked);
  assert.deepEqual(live.map((t: any) => t.id), [again.connection.tokenId], 'Only the new token is alive');
});

test('name already in use by another account or warehouse (not from this connection) wins _2 suffix: never reuse account or pool other than the previous connection', async () => {
  const manual = await call('POST', '/v1/service-principals', admin, { name: 'HEVO_DATA_USER' });
  assert.equal(manual.statusCode, 201, manual.body);
  const pool = await call('POST', '/v1/compute-pools', admin, { engineId: 'duckdb', name: 'HEVO_DATA_ENDPOINT', profile: { memoryBytes: 268435456, cpuMillis: 30000, timeoutSeconds: 60 }, maxConcurrentRuns: 1, maxQueuedRuns: 10, autoStopMinutes: 10 });
  assert.equal(pool.statusCode, 201, pool.body);
  const r = await call('POST', '/v1/partner-connections', admin, request(HEVO, { computePool: null }));
  assert.equal(r.statusCode, 201, r.body);
  const c = r.json().connection;
  assert.equal(c.servicePrincipal.name, 'HEVO_DATA_USER_2');
  assert.notEqual(c.servicePrincipal.id, manual.json().id, 'the handmade account is not touched');
  assert.equal((await call('GET', `/v1/service-principals/${manual.json().id}`, admin)).json().active, true);
  assert.notEqual(c.computePool, pool.json().id);
  assert.equal((await call('GET', `/v1/compute-pools/${c.computePool}`, admin)).json().name, 'HEVO_DATA_ENDPOINT_2');
  assert.deepEqual((await policiesOf(manual.json().id)), [], 'the manual account receives no privileges');
  const gone = await call('DELETE', `/v1/partner-connections/${c.id}`, admin, undefined, { 'if-match': c.etag });
  assert.equal(gone.statusCode, 200, gone.body);
});

test('Transformer Partner (Matillion) does not receive CREATE TABLE; without chosen warehouse Partner Connect creates <PARCEIRO>_ENDPOINT and deletes it when disconnecting', async () => {
  const r = await call('POST', '/v1/partner-connections', admin, request(MATILLION, { computePool: null, tokenLifetimeDays: 30 }));
  assert.equal(r.statusCode, 201, r.body);
  const c = r.json().connection;
  assert.deepEqual(c.privileges, privilegesOf(partnerOf(MATILLION)!));
  assert.deepEqual(c.privileges, ['USE CATALOG', 'USE SCHEMA', 'SELECT']);
  assert.equal(c.servicePrincipal.name, 'MATILLION_USER');
  assert.equal(c.computePoolCreated, true); assert.ok(c.computePool);
  const pool = await call('GET', `/v1/compute-pools/${c.computePool}`, admin);
  assert.equal(pool.statusCode, 200, pool.body); assert.equal(pool.json().name, 'MATILLION_ENDPOINT');
  assert.ok(!(await policiesOf(c.servicePrincipal.id)).some(p => p.resource_kind === 'schema' && p.operations.includes('create')), 'without CREATE TABLE');
  const gone = await call('DELETE', `/v1/partner-connections/${c.id}`, admin, undefined, { 'if-match': c.etag });
  assert.equal(gone.statusCode, 200, gone.body);
  const after = await call('GET', `/v1/compute-pools/${c.computePool}`, admin);
  assert.equal(after.statusCode, 404, 'the warehouse created by Partner Connect is missing when disconnecting');
});

test('nonexistent scheme and partner out of list: refused before creating any resource', async () => {
  const before = (await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id=$1 AND subject_kind='service'", [A])).rows[0].n;
  assert.equal((await call('POST', '/v1/partner-connections', admin, request(HEVO, { schema: 'nope' }))).statusCode, 404);
  assert.equal((await call('POST', '/v1/partner-connections', admin, request('partner-unknown'))).statusCode, 404);
  assert.equal((await call('POST', '/v1/partner-connections', admin, request(HEVO, { tokenLifetimeDays: 0 }))).statusCode, 400);
  assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE tenant_id=$1 AND subject_kind='service'", [A])).rows[0].n, before);
});
