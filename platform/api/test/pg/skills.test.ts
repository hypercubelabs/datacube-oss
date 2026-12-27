// DAT-248 (R5F, skills no schema): permissions from Datacube Catalog (CREATE VOLUME, READ VOLUME, WRITE VOLUME, MANAGE), isolation between tenants
// and no skill text on track or receipt. Anyone who cannot read does not see the skill or knows it exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const MARK = 'texto-sensivel-da-skill-9f3a';
const md = (name: string, extra = '') => `---\nname: ${name}\ndescription: Monta o relatório semanal.\n---\n${MARK} ${extra}\n`;

test('skills in schema: create, read, exchange, permissions and isolation (DAT-248 R5F)', async () => {
  const w = await dat100World();
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'team' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/team/schemas', { name: 'agents' })).statusCode, 201);
    await w.app.withTenant(A, async s => { await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-create-volume', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'schema' }, operations: ['create_volume'] }); });
    const body = { catalog: 'team', schema: 'agents', name: 'weekly-report', comment: 'Relatório', files: [{ path: 'SKILL.md', content: md('weekly-report') }, { path: 'refs/tabelas.md', content: 'main.sales.orders' }] };
    assert.equal((await w.call('POST', '/v1/skills', body, 'bob')).statusCode, 404, 'no schema reading');
    // Validations: header, mandatory SKILL.md, path up folder.
    assert.equal((await w.call('POST', '/v1/skills', { ...body, name: 'semcab', files: [{ path: 'SKILL.md', content: 'sem cabeçalho' }] }, 'ana')).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/skills', { ...body, name: 'semmd', files: [{ path: 'a.md', content: 'x' }] }, 'ana')).statusCode, 400);
    assert.equal((await w.call('POST', '/v1/skills', { ...body, name: 'sobe', files: [{ path: '../SKILL.md', content: md('x') }] }, 'ana')).statusCode, 400);
    let r = await w.call('POST', '/v1/skills', body, 'ana', { 'idempotency-key': 'sk-1' });
    assert.equal(r.statusCode, 201, r.body);
    const skill = r.json();
    assert.equal(skill.fullName, 'team.agents.weekly-report'); assert.equal(skill.bundleName, 'weekly-report'); assert.equal(skill.canManage, true);
    assert.deepEqual(skill.files.map((f: any) => f.path), ['SKILL.md', 'refs/tabelas.md']);
    assert.ok(!r.body.includes(MARK), 'text does not return to the list of files');
    assert.equal((await w.call('POST', '/v1/skills', body, 'ana', { 'idempotency-key': 'sk-1' })).json().ref.id, skill.ref.id, 'replay');
    assert.equal((await w.call('POST', '/v1/skills', body, 'ana')).statusCode, 409, 'repeated name in schema');
    r = await w.call('GET', `/v1/skills/${skill.ref.id}/files?path=SKILL.md`, undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body); assert.ok(r.json().content.includes(MARK));
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}/files?path=nao-existe.md`, undefined, 'ana')).statusCode, 404);

    // No trailing text, no receipt of idempotence or metadata.
    const leaks = await w.app.withTenant(A, async s => ({
      audit: (await s.query("SELECT 1 FROM fundacao.audit a WHERE tenant_id=$1 AND row_to_json(a)::text LIKE '%'||$2||'%'", [A, MARK])).rowCount,
      receipts: (await s.query("SELECT 1 FROM fundacao.idempotency WHERE tenant_id=$1 AND receipt::text LIKE '%'||$2||'%'", [A, MARK])).rowCount,
      meta: (await s.query("SELECT 1 FROM dados.skills c WHERE tenant_id=$1 AND row_to_json(c)::text LIKE '%'||$2||'%'", [A, MARK])).rowCount,
    }));
    assert.deepEqual(leaks, { audit: 0, receipts: 0, meta: 0 });

    // Those who do not read schema see nothing: 404 per id and empty list.
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await w.call('GET', '/v1/skills', undefined, 'bob')).json().items, []);
    // bob goes on to read schema: creating skill is 403 (without CREATE VOLUME) and the skill of the ana remains invisible (without READ VOLUME).
    await w.app.withTenant(A, async s => { for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `bob-uses-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['use_catalog', 'use_schema', 'read'] }); });
    assert.equal((await w.call('POST', '/v1/skills', { ...body, name: 'do-bob' }, 'bob')).statusCode, 403);
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await w.call('GET', '/v1/skills?catalog=team&schema=agents', undefined, 'bob')).json().items, []);
    assert.equal((await w.call('GET', '/v1/skills', undefined, 'ana', {}, B, WS)).json().items.length, 0, 'other tenant');
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'ana', {}, B, WS)).statusCode, 404, 'other tenant by id');

    // Share is to grant READ VOLUME in skill: bob reads, but does not change or delete.
    const grant = async (level: string) => {
      const current = await w.call('GET', `/v1/permissions/skill/${skill.ref.id}`, undefined, 'ana');
      assert.equal(current.statusCode, 200, current.body);
      return w.call('PUT', `/v1/permissions/skill/${skill.ref.id}`, { changes: [{ principal: { kind: 'human', id: 'bob' }, level }] }, 'ana', { 'if-match': String(current.headers.etag) });
    };
    r = await grant('READ VOLUME'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'bob');
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().canWrite, false); assert.equal(r.json().canManage, false);
    assert.deepEqual((await w.call('GET', '/v1/skills?owner=me', undefined, 'bob')).json().items, [], 'Owner only brings his');
    assert.deepEqual((await w.call('GET', '/v1/skills', undefined, 'bob')).json().items.map((x: any) => x.name), ['weekly-report']);
    const edit = { files: [{ path: 'SKILL.md', content: md('weekly-report', 'v2') }] };
    assert.equal((await w.call('PUT', `/v1/skills/${skill.ref.id}/files`, edit, 'bob', { 'if-match': '"1"' })).statusCode, 403, 'READ VOLUME does not exchange content');
    assert.equal((await w.call('DELETE', `/v1/skills/${skill.ref.id}`, undefined, 'bob', { 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await w.call('PATCH', `/v1/skills/${skill.ref.id}`, { comment: 'x' }, 'bob', { 'if-match': '"1"' })).statusCode, 403);
    r = await grant('WRITE VOLUME'); assert.equal(r.statusCode, 200, r.body);
    r = await w.call('PUT', `/v1/skills/${skill.ref.id}/files`, edit, 'bob', { 'if-match': '"1"' });
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().revision, 2); assert.deepEqual(r.json().files.map((x: any) => x.path), ['SKILL.md']);
    assert.equal((await w.call('PUT', `/v1/skills/${skill.ref.id}/files`, edit, 'bob', { 'if-match': '"1"' })).statusCode, 409, 'old revision');
    assert.ok((await w.call('GET', `/v1/skills/${skill.ref.id}/files?path=SKILL.md`, undefined, 'bob')).json().content.includes('v2'));

    // Without USE of schema, the skill disappears even with READ VOLUME.
    await w.app.withTenant(A, async s => { for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), { policyId: `bob-uses-${kind}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind }, operations: ['use_catalog', 'use_schema', 'read'], expiresAt: new Date(0) }); });
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'bob')).statusCode, 404, 'without USE SCHEMA and USE CATALOG');
    assert.deepEqual((await w.call('GET', '/v1/skills', undefined, 'bob')).json().items, []);

    // Comment by the owner; schema rename leads to skill; schema delete with force erases skill and files.
    r = await w.call('PATCH', `/v1/skills/${skill.ref.id}`, { comment: 'Novo' }, 'ana', { 'if-match': '"2"' });
    assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().comment, 'Novo');
    const schema = await w.call('GET', '/v1/catalogs/team/schemas/agents', undefined, 'ana');
    r = await w.call('PUT', '/v1/catalogs/team/schemas/agents', { name: 'services' }, 'ana', { 'if-match': String(schema.headers.etag) });
    assert.equal(r.statusCode, 200, r.body);
    const moved = await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'ana');
    assert.equal(moved.json().fullName, 'team.services.weekly-report');
    const current = await w.call('GET', '/v1/catalogs/team/schemas/services', undefined, 'ana');
    assert.equal((await w.call('DELETE', '/v1/catalogs/team/schemas/services', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 409, 'schema with skill requires force');
    assert.equal((await w.call('DELETE', '/v1/catalogs/team/schemas/services?force=true', undefined, 'ana', { 'if-match': String(current.headers.etag) })).statusCode, 204);
    assert.equal((await w.call('GET', `/v1/skills/${skill.ref.id}`, undefined, 'ana')).statusCode, 404);
    assert.equal(await w.app.withTenant(A, async s => (await s.query('SELECT 1 FROM dados.skill_files WHERE tenant_id=$1', [A])).rowCount), 0, 'content removed');

    // Owner erases his own skill with If-Match.
    assert.equal((await w.call('POST', '/v1/catalogs/team/schemas', { name: 'second' })).statusCode, 201);
    const again = (await w.call('POST', '/v1/skills', { ...body, schema: 'second' }, 'ana')).json();
    assert.equal((await w.call('DELETE', `/v1/skills/${again.ref.id}`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 204);
    assert.equal((await w.call('GET', `/v1/skills/${again.ref.id}`, undefined, 'ana')).statusCode, 404);
  } finally { await w.close(); }
});
