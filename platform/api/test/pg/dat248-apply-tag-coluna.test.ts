// DAT-248 (CAT-31): As in the reference, APPLY TAG (in the table or inherited) plus USE CATALOG and USE SCHEMA just apply and remove COLUNA tag.
// Permission does not expand reading: the column and table remain unreadable by detail, sample, statistics, history and by the tag's own response.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { identityOf } from '@datacube/runs/pg-world';
import { dat100World, A, B, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World, prior: string | undefined;
// Install administrator (governed tag creation) depends on the default workspace.
before(async () => { prior = process.env.DATACUBE_DEFAULT_WORKSPACE; process.env.DATACUBE_DEFAULT_WORKSPACE = WS; w = await dat100World(); });
after(async () => { await w?.close(); if (prior === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = prior; });

const grant = async (kind: string, id: string, level: string, who = 'bob') => {
  const read = await w.call('GET', `/v1/permissions/${kind}/${id}`, undefined, 'ana');
  assert.equal(read.statusCode, 200, read.body);
  const done = await w.call('PUT', `/v1/permissions/${kind}/${id}`, { changes: [{ principal: { kind: 'human', id: who }, level }] }, 'ana', { 'if-match': String(read.headers.etag) });
  assert.equal(done.statusCode, 200, `${kind} ${level}: ${done.body}`);
};
const table = async (catalog: string) => {
  assert.equal((await w.call('POST', '/v1/catalogs', { name: catalog })).statusCode, 201);
  assert.equal((await w.call('POST', `/v1/catalogs/${catalog}/schemas`, { name: 's' })).statusCode, 201);
  const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: `Tabela ${catalog}`, parent: null, classification: 'internal' });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().ref.id as string, who = identityOf(A, 'ana', { groups: [] });
  const columns = [{ name: 'id', type: 'integer' as const, nullable: false }, { name: 'segredo', type: 'string' as const, nullable: true }];
  unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, who, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: `snap-${catalog}`, metadataDigest: digest('meta'), runId: `run-${catalog}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `idem-${catalog}`, validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `binding-${catalog}`, version: '1' } }, { requestId: 'apply-tag-coluna' })));
  await w.app.withTenant(A, s => w.catalog.registerTable(s, WS, { catalog, schema: 's', table: 'entrada', datasetId: id, createdBy: 'ana', now: new Date() }));
  return id;
};
// Reading probes: none can open for those who only have APPLY TAG.
const probes = async (catalog: string, id: string, column: string, who = 'bob') => {
  const base = `/v1/tables/${catalog}/s/entrada`;
  for (const url of [base, `${base}/sample`, `${base}/sample?limit=1`, `/v1/datasets/${id}/insights`, `/v1/datasets/${id}/history`, `/v1/datasets/${id}/versions/1`, `/v1/tags/dataset/${id}`, `/v1/tags/column/${id}%23${column}`, `/v1/tags/column/${catalog}.s.entrada.${column}`]) {
    const r = await w.call('GET', url, undefined, who);
    assert.ok([403, 404].includes(r.statusCode), `${url} should refuse and gave ${r.statusCode}: ${r.body}`);
    assert.ok(!/segredo|"rows"|"sample"|min|max|distinct/i.test(r.body) || r.statusCode === 404, `${url} vazou: ${r.body}`);
  }
};

test('APPLY TAG in the table + USE in parents applies and removes column tag without reading column', async () => {
  const id = await table('dat248c');
  const url = `/v1/tags/column/${id}%23segredo`, alt = `/v1/tags/column/dat248c.s.entrada.segredo`;
  const put = (path: string, tags: Array<{ key: string; value?: string }>, etag: string, who = 'bob') => w.call('PUT', path, { tags }, who, { 'if-match': etag });
  await probes('dat248c', id, 'segredo');
  // No APPLY TAG: refuses, even with USE in the parents.
  await grant('catalog', 'dat248c', 'USE CATALOG');
  await grant('schema', 'dat248c.s', 'USE SCHEMA');
  assert.equal((await put(url, [{ key: 'sem_apply', value: 'v' }], '"1"')).statusCode, 404);
  // With APPLY TAG in the table and without USE... USE already exist: apply.
  await grant('dataset', id, 'APPLY TAG');
  const applied = await put(url, [{ key: 'pii', value: 'sim' }], '"1"');
  assert.equal(applied.statusCode, 200, applied.body);
  // The response of the operation only brings tags and revision: none of the data in the column.
  const body = applied.json();
  assert.deepEqual(Object.keys(body).sort(), ['revision', 'tags']);
  assert.ok(!/segredo|rows|sample|distinct|min|max/i.test(JSON.stringify(body.tags.map((t: Record<string, unknown>) => Object.values(t)))));
  await probes('dat248c', id, 'segredo');
  // Remove also works (by the other public name of the same column).
  const removed = await put(alt, [], `"${body.revision}"`);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.deepEqual(removed.json().tags, []);
  await probes('dat248c', id, 'segredo');
  // Column that doesn't exist: 404.
  assert.equal((await put(`/v1/tags/column/${id}%23nao_existe`, [{ key: 'x' }], '"1"')).statusCode, 404);
  // Those who have nothing (or are in another tenant) are rejected.
  assert.equal((await w.call('PUT', url, { tags: [{ key: 'x' }] }, 'bob', { 'if-match': '"3"' }, B)).statusCode, 404);
});

test('APPLY TAG inherited from schema applies column tag; without USE in schema refusal; governed tag requires permission of tag', async () => {
  const id = await table('dat248h');
  const url = `/v1/tags/column/${id}%23id`;
  const put = (tags: Array<{ key: string; value?: string }>, etag: string) => w.call('PUT', url, { tags }, 'bob', { 'if-match': etag });
  await grant('schema', 'dat248h.s', 'APPLY TAG');
  await grant('catalog', 'dat248h', 'USE CATALOG');
  assert.equal((await put([{ key: 'herdada' }], '"1"')).statusCode, 404, 'USE SCHEMA missing');
  await grant('schema', 'dat248h.s', 'USE SCHEMA');
  const ok = await put([{ key: 'herdada' }], '"1"');
  assert.equal(ok.statusCode, 200, ok.body);
  await probes('dat248h', id, 'id');
  // Ruled tag: without permission to use the tag, refusal; refusal does not require or grant reading.
  const created = await w.call('POST', '/v1/governed-tags', { key: 'regulada', description: 'Tag regulada', allowedValues: ['a'] }, 'admin');
  assert.ok([200, 201].includes(created.statusCode), created.body);
  const governed = await put([{ key: 'regulada', value: 'a' }], `"${ok.json().revision}"`);
  assert.ok([403, 404].includes(governed.statusCode), `ruled without permission should refuse: ${governed.statusCode} ${governed.body}`);
  await probes('dat248h', id, 'id');
});

test('APPLY TAG inherited from the catalog applies column and table tag without reading; USE missing or other catalogue refuses', async () => {
  const id = await table('dat248k'), other = await table('dat248o');
  const col = (cat: string, did: string) => `/v1/tags/column/${did}%23segredo`;
  const put = (url: string, tags: Array<{ key: string }>, etag: string) => w.call('PUT', url, { tags }, 'bob', { 'if-match': etag });
  await grant('catalog', 'dat248k', 'APPLY TAG');
  await grant('catalog', 'dat248k', 'USE CATALOG');
  assert.equal((await put(col('dat248k', id), [{ key: 'c1' }], '"1"')).statusCode, 404, 'USE SCHEMA missing');
  await grant('schema', 'dat248k.s', 'USE SCHEMA');
  assert.equal((await put(col('dat248k', id), [{ key: 'c1' }], '"1"')).statusCode, 200);
  assert.equal((await put(`/v1/tags/dataset/${id}`, [{ key: 't1' }], '"1"')).statusCode, 200);
  await probes('dat248k', id, 'segredo');
  // The same bob, without APPLY TAG in the other catalogue (even with USE), remains rejected.
  await grant('catalog', 'dat248o', 'USE CATALOG');
  await grant('schema', 'dat248o.s', 'USE SCHEMA');
  assert.equal((await put(col('dat248o', other), [{ key: 'c1' }], '"1"')).statusCode, 404);
  await probes('dat248o', other, 'segredo');
});

test('APPLY TAG inherited no mark-off or checkpoint from table: refusal without leaking tags or revision', async () => {
  const id = await table('dat248m'), other = await table('dat248n');
  await grant('catalog', 'dat248m', 'USE CATALOG'); await grant('schema', 'dat248m.s', 'USE SCHEMA');
  await grant('catalog', 'dat248n', 'USE CATALOG'); await grant('schema', 'dat248n.s', 'USE SCHEMA');
  await grant('schema', 'dat248m.s', 'APPLY TAG'); await grant('schema', 'dat248n.s', 'APPLY TAG');
  const column = (did: string) => `/v1/tags/column/${did}%23segredo`, dataset = (did: string) => `/v1/tags/dataset/${did}`;
  const put = (url: string, etag = '"1"') => w.call('PUT', url, { tags: [{ key: 'x' }] }, 'bob', { 'if-match': etag });
  const refused = async (did: string) => {
    for (const url of [column(did), dataset(did)]) for (const etag of ['"1"', '"2"', '"99"']) {
      const r = await put(url, etag);
      assert.equal(r.statusCode, 404, `${url} ${etag}: ${r.body}`); // 404 Opaque: neither 409 revision nor tags
      assert.ok(!/revision|"tags"|etag/i.test(r.body) && !r.headers.etag, r.body);
    }
  };
  await w.app.withTenant(A, async s => {
    await s.query("INSERT INTO dados.marking_categories(tenant_id,workspace_id,category_id,name,created_by) VALUES($1,$2,'cat-m','Sigilo','ana')", [A, WS]);
    await s.query("INSERT INTO dados.markings(tenant_id,workspace_id,marking_id,category_id,name,created_by) VALUES($1,$2,'mk-m','cat-m','Restrito','ana')", [A, WS]);
    await s.query("INSERT INTO dados.marking_members(tenant_id,workspace_id,marking_id,principal_kind,principal_id,role,added_by) VALUES($1,$2,'mk-m','human','ana','member','ana')", [A, WS]);
    await s.query("INSERT INTO dados.resource_markings(tenant_id,workspace_id,resource_kind,resource_id,marking_id,origin,applied_by) VALUES($1,$2,'dataset',$3,'mk-m','direct','ana')", [A, WS, id]);
    // View checkpoint in the other table, without justification of bob.
    await s.query("INSERT INTO dados.checkpoint_rules(tenant_id,workspace_id,rule_id,scope_kind,scope_id,action,prompt_type,validity_minutes,created_by) VALUES($1,$2,'cp-n','dataset',$3,'view','text',60,'ana')", [A, WS, other]);
  });
  await refused(id);      // bob has no tag (table and column)
  await refused(other);   // unexplained view checkpoint
  await probes('dat248m', id, 'segredo'); await probes('dat248n', other, 'segredo');
  // Tag of the other table without checkpoint remains applicable: the case without control continues to pass.
  const free = await table('dat248f');
  await grant('catalog', 'dat248f', 'USE CATALOG'); await grant('schema', 'dat248f.s', 'USE SCHEMA'); await grant('schema', 'dat248f.s', 'APPLY TAG');
  assert.equal((await put(column(free))).statusCode, 200);
});
