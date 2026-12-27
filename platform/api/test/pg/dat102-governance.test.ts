// DAT-102: HTTP governance routes (governed tags, permissions, functions, SQL commands, policy preview) with actual PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { dat100World, WS } from './dat100-world.ts';

test('DAT-102 HTTP: ruled tags, permissions, functions and SQL commands', async () => {
  const before = process.env.DATACUBE_DEFAULT_WORKSPACE;
  process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
  const w = await dat100World();
  try {
    // Only the installation admin creates; the key is validated with the reference rule.
    assert.equal((await w.call('POST', '/v1/governed-tags', { key: 'pii', allowedValues: ['email'] }, 'bob')).statusCode, 403);
    assert.equal((await w.call('POST', '/v1/governed-tags', { key: 'a.b' }, 'admin')).statusCode, 400);
    const created = await w.call('POST', '/v1/governed-tags', { key: 'pii', description: 'Dados pessoais', allowedValues: ['email', 'cpf'] }, 'admin');
    assert.equal(created.statusCode, 201, created.body);
    const tag = created.json(), id = digest('pii').slice(7);
    assert.equal(tag.id, id); assert.equal(created.headers.etag, '"1"');
    const user = (await w.call('GET', '/v1/governed-tags?type=user', undefined, 'admin')).json();
    assert.deepEqual(user.items.map((t: { key: string }) => t.key), ['pii']);
    const system = (await w.call('GET', '/v1/governed-tags?type=system', undefined, 'admin')).json();
    assert.ok(system.items.length > 5 && system.items.every((t: { system: boolean }) => t.system));
    const detail = await w.call('GET', `/v1/governed-tags/${id}`, undefined, 'admin');
    assert.equal(detail.statusCode, 200, detail.body); assert.deepEqual(detail.json().taggedAssets, { items: [], nextCursor: null });
    // Swap values (keeps the rest), tag and account permissions.
    const changed = await w.call('PUT', `/v1/governed-tags/${id}`, { key: 'pii', allowedValues: ['cpf'] }, 'admin', { 'if-match': '"1"' });
    assert.equal(changed.statusCode, 200, changed.body); assert.equal(changed.json().description, 'Dados pessoais');
    const perms = await w.call('GET', `/v1/permissions/governed_tag/${id}`, undefined, 'admin');
    assert.equal(perms.statusCode, 200, perms.body); assert.equal(perms.json().grants[0].level, 'MANAGE');
    const granted = await w.call('PUT', `/v1/permissions/governed_tag/${id}`, { changes: [{ principal: { kind: 'human', id: 'ana' }, level: 'ASSIGN' }] }, 'admin', { 'if-match': perms.headers.etag as string });
    assert.equal(granted.statusCode, 200, granted.body); assert.ok(granted.json().grants.some((g: { level: string; principal: { id: string } }) => g.level === 'ASSIGN' && g.principal.id === 'ana'));
    assert.equal((await w.call('GET', `/v1/permissions/governed_tag/${id}`, undefined, 'bob')).statusCode, 404);
    const account = await w.call('GET', '/v1/permissions/governed_tags/account', undefined, 'admin');
    assert.equal(account.statusCode, 200, account.body);
    // Policy SQL preview, no recording.
    const preview = await w.call('POST', '/v1/policies:preview-sql', { name: 'Só BR', type: 'row_filter', securable: 'catalog:workspace', functionName: 'workspace.default.only_br', toPrincipals: ['account users'] }, 'ana');
    assert.equal(preview.statusCode, 200, preview.body); assert.match(preview.json().sql, /ROW FILTER workspace\.default\.only_br\nTO `account users`\nFOR TABLES/);
    // Functions: schema needs to exist; create with permission CREATE FUNCTION; EXECUTE and MANAGE by permission service.
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'dat102c' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/dat102c/schemas', { name: 's' })).statusCode, 201);
    const fnBody = { parameters: [{ name: 'v', type: 'string' }], returnType: 'string', language: 'sql', body: "concat('x',v)", comment: 'mascara' };
    assert.equal((await w.call('PUT', '/v1/functions/dat102c/s/mask', fnBody, 'bob')).statusCode, 404);
    const fn = await w.call('PUT', '/v1/functions/dat102c/s/mask', fnBody, 'admin');
    assert.equal(fn.statusCode, 201, fn.body); assert.equal(fn.json().name, 'dat102c.s.mask'); assert.equal(fn.headers.etag, '"1"');
    assert.equal((await w.call('PUT', '/v1/functions/dat102c/s/mask', fnBody, 'admin')).statusCode, 409);
    assert.equal((await w.call('GET', '/v1/functions/dat102c/s/mask', undefined, 'bob')).statusCode, 404);
    const listed = (await w.call('GET', '/v1/functions?catalog=dat102c&schema=s', undefined, 'admin')).json();
    assert.deepEqual(listed.items.map((f: { name: string }) => f.name), ['dat102c.s.mask']);
    const fperms = await w.call('GET', '/v1/permissions/function/dat102c.s.mask', undefined, 'admin');
    assert.equal(fperms.statusCode, 200, fperms.body);
    const replaced = await w.call('PUT', '/v1/functions/dat102c/s/mask', { ...fnBody, body: "concat('y',v)" }, 'admin', { 'if-match': '"1"' });
    assert.equal(replaced.statusCode, 200, replaced.body); assert.equal(replaced.json().revision, 2);
    // SQL Commands: Governance goes to service; the rest returns 400 to follow the engine.
    const show = await w.call('POST', '/v1/sql-commands', { statement: 'SHOW FUNCTIONS IN dat102c.s' }, 'admin');
    assert.equal(show.statusCode, 200, show.body); assert.deepEqual(show.json().rows, [['dat102c.s.mask']]);
    const created2 = await w.call('POST', '/v1/sql-commands', { statement: "CREATE FUNCTION dat102c.s.is_br(r STRING) RETURNS BOOLEAN RETURN r = 'BR'" }, 'admin');
    assert.equal(created2.statusCode, 200, created2.body);
    // CAT-17: The query that creates a nonexistent function needs to be saved before running DDL.
    const ddl = 'CREATE FUNCTION dat102c.s.new_function(value STRING) RETURNS STRING RETURN value';
    const savedDdl = await w.call('POST', '/v1/queries:save', {queryId:'create-function-draft',sql:ddl,dialect:'duckdb',parameters:null,context:{catalog:'dat102c',schema:'s'}}, 'ana');
    assert.equal(savedDdl.statusCode, 201, savedDdl.body);
    const reopenedDdl = await w.call('GET', '/v1/queries/create-function-draft', undefined, 'ana');
    assert.equal(reopenedDdl.statusCode, 200, reopenedDdl.body); assert.equal(reopenedDdl.json().sql, ddl);
    assert.deepEqual(reopenedDdl.json().context, {catalog: 'dat102c', schema: 's'});
    assert.equal((await w.call('GET', '/v1/functions/dat102c/s/new_function', undefined, 'admin')).statusCode, 404, 'save does not execute DDL');
    const calledMissing = await w.call('POST', '/v1/queries:save', {queryId:'call-function-missing',sql:'SELECT dat102c.s.new_function(\'x\')',dialect:'duckdb',parameters:null}, 'ana');
    assert.equal(calledMissing.statusCode, 404, 'Real call continues requiring existing and authorized function');
    assert.equal((await w.call('POST', '/v1/sql-commands', { statement: 'SELECT 1' }, 'admin')).statusCode, 400);
    assert.equal((await w.call('DELETE', '/v1/functions/dat102c/s/mask', undefined, 'admin', { 'if-match': '"1"' })).statusCode, 409);
    assert.equal((await w.call('DELETE', '/v1/functions/dat102c/s/mask', undefined, 'admin', { 'if-match': '"2"' })).statusCode, 200);
    assert.equal((await w.call('GET', '/v1/functions/dat102c/s/mask', undefined, 'admin')).statusCode, 404);
    // Tag Automations: create, rotate, delete.
    const auto = await w.call('POST', '/v1/tag-automations', { name: 'Marcar', scope: { catalog: 'dat102c', schemas: null, assetType: 'table' }, conditions: [], actions: [{ op: 'add', key: 'pii', value: 'cpf' }], schedule: { cron: '0 3 * * *', timezone: 'UTC' } }, 'admin');
    assert.equal(auto.statusCode, 201, auto.body);
    const run = await w.call('POST', `/v1/tag-automations/${auto.json().id}/run`, undefined, 'admin');
    assert.equal(run.statusCode, 200, run.body); assert.equal(run.json().assetsTargeted, 0);
    assert.equal((await w.call('GET', '/v1/tag-automations', undefined, 'bob')).json().items.length, 0);
    assert.equal((await w.call('DELETE', `/v1/tag-automations/${auto.json().id}`, undefined, 'admin', { 'if-match': '"1"' })).statusCode, 200);
    assert.ok(w.schedulables.some(s => s.kind === 'tag-automations'));
    // Delete the government tag.
    assert.equal((await w.call('DELETE', `/v1/governed-tags/${id}`, undefined, 'bob', { 'if-match': '"2"' })).statusCode, 404);
    assert.equal((await w.call('DELETE', `/v1/governed-tags/${id}`, undefined, 'admin', { 'if-match': '"2"' })).statusCode, 200);
    assert.deepEqual((await w.call('GET', '/v1/governed-tags?type=user', undefined, 'admin')).json().items, []);
  } finally { await w.close(); if (before === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = before; }
});
