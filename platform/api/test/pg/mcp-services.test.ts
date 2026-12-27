// DAT-248 (CAT-21, AIM-05): MCP server as a governed object of schema (catalogo.schema.nome). Datacube Catalog Permissions (USE CATALOG, USE SCHEMA,
// READ METADATA, EXECUTE, MANAGE), owner, schema Services tab, rename and schema deletion, tenant isolation. The external server is never called here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const server = (name: string, extra: Record<string, unknown> = {}) => ({ name, url: 'https://mcp.exemplo.example/mcp', authKind: 'person_oauth', egressDomains: ['mcp.exemplo.example'], ...extra });

test('MCP server no schema: registration, permissions, Services, rename and exclusion (DAT-248 CAT-21/AIM-05)', async () => {
  const w = await dat100World();
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'team' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/team/schemas', { name: 'agents' })).statusCode, 201);
    const where = { catalog: 'team', schema: 'agents' };
    const use = async (id: string, kinds: string[]) => w.app.withTenant(A, async s => { for (const kind of kinds) await publishPolicy(s, adminContext(A, WS), { policyId: `${id}-uses-${kind}`, workspaceId: WS, subject: { kind: 'human', id }, resource: { kind }, operations: ['use_catalog', 'use_schema', 'read'] }); });
    // The workspace admin registers, but the schema path also applies to it (USE CATALOG and USE SCHEMA).
    await use('admin', ['catalog', 'schema']);
    // Only admin register (CREATE SERVICE does not exist yet); incomplete location, name outside the rule and nonexistent schema are refused.
    assert.equal((await w.call('POST', '/v1/tess/mcp-servers', server('chamados', where), 'ana')).statusCode, 403);
    assert.equal((await w.call('POST', '/v1/tess/mcp-servers', server('chamados', { catalog: 'team' }), 'admin')).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/tess/mcp-servers', server('Chamados', where), 'admin')).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/tess/mcp-servers', server('chamados', { catalog: 'team', schema: 'nao_existe' }), 'admin')).statusCode, 404);
    let r = await w.call('POST', '/v1/tess/mcp-servers', server('chamados', { ...where, comment: 'Chamados do suporte' }), 'admin');
    assert.equal(r.statusCode, 201, r.body);
    const created = r.json();
    assert.equal(created.fullName, 'team.agents.chamados'); assert.equal(created.ownerSubjectId, 'admin'); assert.equal(created.canManage, true); assert.equal(created.canExecute, true);
    assert.equal((await w.call('POST', '/v1/tess/mcp-servers', server('chamados', where), 'admin')).statusCode, 409, 'repeated name in schema');
    // A localless server (like those already in existence) follows at the workspace level and only the admin sees it.
    r = await w.call('POST', '/v1/tess/mcp-servers', server('Legado Antigo'), 'admin');
    assert.equal(r.statusCode, 201, r.body); assert.equal(r.json().fullName, null); assert.equal(r.json().catalog, null);
    const legacy = r.json();

    // Without USE CATALOG/USE SCHEMA the person does not see schema, list or detail (404).
    assert.equal((await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await w.call('GET', '/v1/tess/mcp-servers', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'bob')).statusCode, 404);
    // With USE in the parents but without privilege in the object, you still don't see it.
    await use('bob', ['catalog', 'schema']);
    assert.deepEqual((await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', `/v1/tess/mcp-servers/${created.serverId}/connection`, { credential: 'x' }, 'bob')).statusCode, 404, 'without EXECUTE does not connect token');

    // READ METADATA: sees the configuration (without the list of tools), does not call or manage.
    const grant = async (level: string) => {
      const current = await w.call('GET', `/v1/permissions/mcp_service/${created.serverId}`, undefined, 'admin');
      assert.equal(current.statusCode, 200, current.body);
      return w.call('PUT', `/v1/permissions/mcp_service/${created.serverId}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level }] }, 'admin', { 'if-match': String(current.headers.etag) });
    };
    r = await grant('READ METADATA'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().items.map((x: any) => [x.fullName, x.canExecute, x.canManage, x.ownerSubjectId]), [['team.agents.chamados', false, false, 'admin']]);
    r = await w.call('GET', '/v1/tess/mcp-servers', undefined, 'bob');
    assert.deepEqual(r.json().items.map((x: any) => x.fullName), ['team.agents.chamados'], 'the localeless server does not appear for non-administrated');
    assert.equal(r.json().canRegister, false);
    r = await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().toolList, []);
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${legacy.serverId}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', `/v1/tess/mcp-servers/${created.serverId}/state`, { state: 'disabled' }, 'bob')).statusCode, 403, 'read does not administer');
    assert.equal((await w.call('DELETE', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'bob')).statusCode, 403);
    assert.equal((await w.call('PUT', `/v1/tess/mcp-servers/${created.serverId}/connection`, { credential: 'x' }, 'bob')).statusCode, 404, 'READ METADATA does not call');

    // EXECUTE: you can call (canExecute), still not given.
    r = await grant('EXECUTE'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'bob');
    assert.deepEqual(r.json().items.map((x: any) => [x.canExecute, x.canManage]), [[true, false]]);
    assert.equal((await w.call('PUT', `/v1/tess/mcp-servers/${created.serverId}/state`, { state: 'disabled' }, 'bob')).statusCode, 403);
    // MANAGE: manage and see the tools.
    r = await grant('MANAGE'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('PUT', `/v1/tess/mcp-servers/${created.serverId}/state`, { state: 'disabled' }, 'bob');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().state, 'disabled');
    // Taking USE from schema hides the server, even with MANAGE.
    await w.app.withTenant(A, async s => { for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `bob-uses-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['use_catalog', 'use_schema', 'read'], expiresAt: new Date(0) }); });
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'bob')).statusCode, 404, 'without USE SCHEMA and USE CATALOG');
    assert.equal((await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', '/v1/services?catalog=team&schema=agents', undefined, 'ana', {}, B, WS)).statusCode, 404, 'other tenant');
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'admin', {}, B, WS)).statusCode, 404, 'other tenant by id');

    // The schema list brings the server to the person who manages (admin of the metastore) and filters by text.
    r = await w.call('GET', '/v1/services?catalog=team&schema=agents&q=suporte', undefined, 'admin');
    assert.deepEqual(r.json().items.map((x: any) => x.name), ['chamados']);
    assert.deepEqual((await w.call('GET', '/v1/services?catalog=team&schema=agents&q=outra', undefined, 'admin')).json().items, []);
    assert.equal((await w.call('GET', '/v1/services?catalog=team&schema=agents&type=model_service', undefined, 'admin')).statusCode, 400);

    // Schema rename takes the server; deleting schema requires force and removes the server.
    const schema = await w.call('GET', '/v1/catalogs/team/schemas/agents', undefined, 'ana');
    r = await w.call('PUT', '/v1/catalogs/team/schemas/agents', { name: 'services' }, 'ana', { 'if-match': String(schema.headers.etag) });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'admin')).json().fullName, 'team.services.chamados');
    const current = await w.call('GET', '/v1/catalogs/team/schemas/services', undefined, 'ana');
    assert.equal((await w.call('DELETE', '/v1/catalogs/team/schemas/services', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 409, 'schema with server requires force');
    assert.equal((await w.call('DELETE', '/v1/catalogs/team/schemas/services?force=true', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 204);
    assert.equal((await w.call('GET', `/v1/tess/mcp-servers/${created.serverId}`, undefined, 'admin')).statusCode, 404);
    // Delete direct: admin deletes the server without a location; the list stops bringing it.
    assert.equal((await w.call('DELETE', `/v1/tess/mcp-servers/${legacy.serverId}`, undefined, 'admin')).statusCode, 204);
    assert.deepEqual((await w.call('GET', '/v1/tess/mcp-servers', undefined, 'admin')).json().items, []);
  } finally { await w.close(); }
});

test('delete the MCP server (direct or by schema drop with force) revokes the secret in the vault and disconnects people (DAT-248)', async () => {
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const w = await dat100World({ secrets });
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'team' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/team/schemas', { name: 'agents' })).statusCode, 201);
    const where = { catalog: 'team', schema: 'agents' };
    await w.app.withTenant(A, async s => {
      for (const id of ['admin', 'bob']) for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `${id}-uses-${kind}`, workspaceId: WS, subject: { kind: 'human', id }, resource: { kind }, operations: ['use_catalog', 'use_schema', 'read'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-secret', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'secret' }, operations: ['create', 'write', 'read', 'invoke', 'use'] });
    });
    const make = async (name: string, extra: Record<string, unknown>) => { const r = await w.call('POST', '/v1/tess/mcp-servers', server(name, { ...where, ...extra }), 'admin'); assert.equal(r.statusCode, 201, r.body); return r.json(); };
    const refOf = async (table: string, id: string) => (await w.app.withTenant(A, s => s.query<{ secret_ref: any }>(`SELECT secret_ref FROM tess.${table} WHERE server_id=$1`, [id]))).rows[0]!.secret_ref;
    const live = (ref: any) => w.app.withTenant(A, s => secrets.exists(s, WS, ref));
    const connect = async (id: string) => {
      const current = await w.call('GET', `/v1/permissions/mcp_service/${id}`, undefined, 'admin');
      assert.equal((await w.call('PUT', `/v1/permissions/mcp_service/${id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'EXECUTE' }] }, 'admin', { 'if-match': String(current.headers.etag) })).statusCode, 200);
      const r = await w.call('PUT', `/v1/tess/mcp-servers/${id}/connection`, { credential: 'token-pessoal-SINTETICO-1234' }, 'bob'); assert.equal(r.statusCode, 200, r.body);
      return refOf('mcp_person_connections', id);
    };
    const direct = await make('direto', { authKind: 'service_credential', credential: 'segredo-servico-SINTETICO-1' }), directPerson = await make('direto_pessoa', {});
    const viaSchema = await make('pelo_schema', { authKind: 'service_credential', credential: 'segredo-servico-SINTETICO-2' }), viaPerson = await make('schema_pessoa', {});
    const refs = { direct: await refOf('mcp_servers', direct.serverId), viaSchema: await refOf('mcp_servers', viaSchema.serverId), directPerson: await connect(directPerson.serverId), viaPerson: await connect(viaPerson.serverId) };
    for (const ref of Object.values(refs)) assert.equal(await live(ref), true);
    // Direct: the secret of the server and the personal token cease to exist in the vault and the connection is disconnected.
    assert.equal((await w.call('DELETE', `/v1/tess/mcp-servers/${direct.serverId}`, undefined, 'admin')).statusCode, 204);
    assert.equal((await w.call('DELETE', `/v1/tess/mcp-servers/${directPerson.serverId}`, undefined, 'admin')).statusCode, 204);
    assert.equal(await live(refs.direct), false); assert.equal(await live(refs.directPerson), false);
    const state = async (id: string) => (await w.app.withTenant(A, s => s.query<{ state: string }>('SELECT state FROM tess.mcp_person_connections WHERE server_id=$1', [id]))).rows[0]!.state;
    assert.equal(await state(directPerson.serverId), 'revoked');
    assert.equal(await live(refs.viaSchema), true, 'the other server is not touched');
    // Drop of schema with force does the same with the servers that remain.
    const current = await w.call('GET', '/v1/catalogs/team/schemas/agents', undefined, 'ana');
    assert.equal((await w.call('DELETE', '/v1/catalogs/team/schemas/agents?force=true', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 204);
    assert.equal(await live(refs.viaSchema), false); assert.equal(await live(refs.viaPerson), false);
    assert.equal(await state(viaPerson.serverId), 'revoked');
    const audit = JSON.stringify((await w.app.withTenant(A, s => s.query('SELECT * FROM fundacao.audit'))).rows);
    assert.ok(!audit.includes('SINTETICO'));
  } finally { await w.close(); }
});
