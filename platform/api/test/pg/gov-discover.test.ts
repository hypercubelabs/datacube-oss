// DAT-248 (GOV-03 to GOV-08, GOV-10): Manage Discover (domains = governed tags, published sections, pages and permission Manage
// Discover), Compute for scans from Data Classification and Dry Run of Tag automations, with denied permission and tenant isolation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { identityOf } from '@datacube/runs/pg-world';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

async function table(w: Awaited<ReturnType<typeof dat100World>>, catalog: string, schema: string, name: string, tags: Array<{ key: string; value?: string }>) {
  const who = identityOf(A, 'ana', { groups: [] }), ctx = { requestId: 'gov' };
  const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: 'GOV ' + name, parent: null, classification: 'internal' }); assert.equal(created.statusCode, 201, created.body);
  const id = created.json().ref.id;
  unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, who, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'gov-' + name, metadataDigest: digest('meta'), runId: 'import-' + name, attemptId: 'a1', fencingToken: 1, idempotencyKey: 'import-' + name, validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-' + name, version: '1' } }, ctx)));
  await w.app.withTenant(A, s => w.catalog.registerTable(s, WS, { catalog, schema, table: name, datasetId: id, createdBy: 'ana', now: new Date() }));
  if (tags.length) { const tagged = await w.call('PUT', `/v1/tags/dataset/${id}`, { tags }, 'ana', { 'if-match': '"1"' }); assert.equal(tagged.statusCode, 200, tagged.body); }
  return id as string;
}

test('Manage Discover: domains, Manage Discover, sections and pages with permission and isolation (DAT-248 GOV-03 to GOV-07)', async () => {
  const w = await dat100World();
  try {
    const call = w.call;
    // You don't manage, you don't write.
    let r = await call('GET', '/v1/discover/domains', undefined, 'bob'); assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), { items: [], canManage: false });
    r = await call('POST', '/v1/discover/domains', { name: 'Finance', source: 'new' }, 'bob'); assert.equal(r.statusCode, 403, r.body);
    r = await call('GET', '/v1/discover/domains', undefined, 'admin'); assert.equal(r.json().canManage, true);
    // New tag creates the governed tag with domain name; repeated name and invalid key are rejected.
    r = await call('POST', '/v1/discover/domains', { name: 'Finance', source: 'new', subtitle: 'Receitas', technicalContacts: [{ kind: 'human', id: 'ana' }] }, 'admin');
    assert.equal(r.statusCode, 201, r.body); const finance = r.json(); assert.equal(finance.tagKey, 'Finance'); assert.equal(r.headers.etag, '"1"');
    assert.deepEqual(finance.technicalContacts, [{ kind: 'human', id: 'ana', displayName: 'ana' }]);
    const tag = (await call('GET', '/v1/governed-tags?q=Finance', undefined, 'admin')).json().items.find((t: { key: string }) => t.key === 'Finance'); assert.ok(tag);
    // ana receives ASSIGN in the domain's governed tag to mark the tables themselves (as in reference).
    assert.equal((await call('PUT', `/v1/governed-tags/${tag.id}`, { key: 'Finance', assignTo: [{ kind: 'human', id: 'ana' }] }, 'admin', { 'if-match': `"${tag.revision}"` })).statusCode, 200);
    assert.equal((await call('POST', '/v1/discover/domains', { name: 'finance', source: 'existing' }, 'admin')).statusCode, 409);
    assert.equal((await call('POST', '/v1/discover/domains', { name: 'a.b', source: 'new' }, 'admin')).statusCode, 400);
    assert.equal((await call('POST', '/v1/discover/domains', { name: 'Ghost', source: 'existing' }, 'admin')).statusCode, 400, 'Existing tag needs a governed tag');
    assert.equal((await call('POST', '/v1/discover/domains', { name: 'Sales', source: 'new', businessContacts: [{ kind: 'human', id: 'nobody' }] }, 'admin')).statusCode, 400);
    // The asset enters by the governed domain tag or by the domain=Name tag; Discover, search and count use the same rule.
    assert.equal((await call('POST', '/v1/catalogs', { name: 'gov' })).statusCode, 201);
    assert.equal((await call('POST', '/v1/catalogs/gov/schemas', { name: 'data' })).statusCode, 201);
    await table(w, 'gov', 'data', 'ledger', [{ key: 'Finance' }]);
    await table(w, 'gov', 'data', 'budget', [{ key: 'domain', value: 'finance' }]);
    await table(w, 'gov', 'data', 'other', []);
    r = await call('GET', '/v1/discover'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().domains, [{ id: finance.id, name: 'Finance', tag: 'Finance', namespace: '', assetCount: 2, source: 'domain' }]);
    assert.deepEqual(r.json().assets.filter((a: { domains: string[] }) => a.domains.includes(finance.id)).map((a: { name: string }) => a.name).sort(), ['budget', 'ledger']);
    r = await call('GET', '/v1/search?type=table&domain=Finance'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().items.map((x: { name: string }) => x.name).sort(), ['budget', 'ledger']);
    assert.deepEqual((await call('GET', '/v1/search?type=table&domain=Finance', undefined, 'bob')).json().items, [], 'bob does not read tables');
    r=await call('GET','/v1/search?type=table&domains=missing&domains=Finance&locations=gov.data&locations=missing');assert.equal(r.statusCode,200,r.body);
    assert.deepEqual(r.json().items.map((x:{name:string})=>x.name).sort(),['budget','ledger'],'domain governed and tag domain by the same group');
    assert.deepEqual((await call('GET','/v1/search?type=table&domains=Finance&domains=missing',undefined,'bob')).json().items,[]);
    // Pages with draft (GOV-03): Any member creates (born DRAFT); the draft is only from the owner and from whom manages; publish opens to everyone.
    r = await call('POST', '/v1/discover/pages', { title: 'Guia do bob', content: 'Rascunho do bob.', domainId: finance.id }, 'bob'); assert.equal(r.statusCode, 201, r.body);
    const rascunho = r.json(); assert.equal(rascunho.state, 'DRAFT'); assert.equal(rascunho.canEdit, true);
    assert.equal((await call('GET', `/v1/discover/pages/${rascunho.id}`, undefined, 'ana')).statusCode, 404);
    assert.deepEqual((await call('GET', '/v1/discover/pages?q=bob', undefined, 'ana')).json().items, [], 'draft of others off the list and search for Pages');
    assert.equal((await call('POST', `/v1/discover/pages/${rascunho.id}/publish`, undefined, 'ana', { 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('GET', `/v1/discover/pages/${rascunho.id}`, undefined, 'admin')).statusCode, 200);
    assert.equal((await call('GET', '/v1/discover/pages?q=bob', undefined, 'admin')).json().items.length, 1);
    assert.equal((await call('GET', '/v1/discover/pages?q=bob', undefined, 'bob')).json().items.length, 1);
    r = await call('POST', `/v1/discover/pages/${rascunho.id}/publish`, undefined, 'bob', { 'if-match': '"1"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().state, 'PUBLISHED'); assert.ok(r.json().publishedAt);
    r = await call('GET', `/v1/discover/pages/${rascunho.id}`, undefined, 'ana'); assert.equal(r.statusCode, 200); assert.equal(r.json().canEdit, false);
    assert.equal((await call('GET', '/v1/discover/pages?q=bob', undefined, 'ana')).json().items.length, 1);
    assert.equal((await call('PUT', `/v1/discover/pages/${rascunho.id}`, { title: 'Guia do bob' }, 'ana', { 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', `/v1/discover/pages/${rascunho.id}/unpublish`, undefined, 'ana', { 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', `/v1/discover/pages/${rascunho.id}/trash`, undefined, 'ana', { 'if-match': '"2"' })).statusCode, 403);
    r = await call('POST', `/v1/discover/pages/${rascunho.id}/unpublish`, undefined, 'bob', { 'if-match': '"2"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().state, 'DRAFT');
    assert.equal((await call('POST', `/v1/discover/pages/${rascunho.id}/publish`, undefined, 'bob', { 'if-match': '"1"' })).statusCode, 409, 'If-Match velho');
    r = await call('POST', `/v1/discover/pages/${rascunho.id}/unpublish`, undefined, 'bob', { 'if-match': '"3"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().revision, 3, 'unpublished draft doesn\'t change anything');
    assert.equal((await call('GET', `/v1/discover/pages/${rascunho.id}`, undefined, 'ana')).statusCode, 404);
    assert.equal((await call('POST', `/v1/discover/pages/${rascunho.id}/trash`, undefined, 'bob', { 'if-match': '"3"' })).statusCode, 200);
    // Manage Discover: Only the manager sees and changes permission; bob does not see the resource.
    assert.equal((await call('GET', '/v1/permissions/discover/page', undefined, 'bob')).statusCode, 404);
    assert.equal((await call('GET', '/v1/permissions/discover/other', undefined, 'admin')).statusCode, 404);
    r = await call('GET', '/v1/permissions/discover/page', undefined, 'admin'); assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().grants, []);
    r = await call('PUT', '/v1/permissions/discover/page', { changes: [{ principal: { kind: 'human', id: 'ana' }, level: 'manage' }] }, 'admin', { 'if-match': r.headers.etag as string });
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().grants.map((g: { principal: { id: string }; level: string }) => [g.principal.id, g.level]), [['ana', 'manage']]);
    assert.equal((await call('PUT', '/v1/permissions/discover/page', { changes: [{ principal: { kind: 'human', id: 'bob' }, level: 'manage' }] }, 'bob', { 'if-match': r.headers.etag as string })).statusCode, 404);
    // Now ana edits, deletes and restores; bob continues without writing. The name (tag key) does not change.
    assert.equal((await call('GET', '/v1/discover/domains', undefined, 'ana')).json().canManage, true);
    r = await call('PUT', `/v1/discover/domains/${finance.id}`, { name: 'Finance', source: 'new', subtitle: 'Contas' }, 'ana', { 'if-match': '"1"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().subtitle, 'Contas');
    assert.equal((await call('PUT', `/v1/discover/domains/${finance.id}`, { name: 'Finance', source: 'new' }, 'ana', { 'if-match': '"1"' })).statusCode, 409);
    assert.equal((await call('PUT', `/v1/discover/domains/${finance.id}`, { name: 'Money', source: 'new' }, 'ana', { 'if-match': '"2"' })).statusCode, 400);
    assert.equal((await call('PUT', `/v1/discover/domains/${finance.id}`, { name: 'Finance', source: 'new', subtitle: 'x' }, 'bob', { 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', `/v1/discover/domains/${finance.id}/trash`, undefined, 'bob', { 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', '/v1/discover/domains', { name: 'Ops', source: 'new' }, 'ana')).statusCode, 403, 'create governed tag asks permission to create tags');
    r = await call('POST', `/v1/discover/domains/${finance.id}/trash`, undefined, 'ana', { 'if-match': '"2"' }); assert.equal(r.statusCode, 200, r.body); assert.ok(r.json().deletedAt);
    assert.deepEqual((await call('GET', '/v1/discover/domains', undefined, 'ana')).json().items, []);
    assert.equal((await call('GET', '/v1/discover/domains?includeDeleted=true', undefined, 'ana')).json().items.length, 1);
    assert.deepEqual((await call('GET', '/v1/discover/domains?includeDeleted=true', undefined, 'bob')).json().items, [], 'The Trash is just the one who manages');
    assert.equal((await call('GET', `/v1/discover/domains/${finance.id}`, undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await call('GET', '/v1/discover')).json().domains, []);
    r = await call('POST', `/v1/discover/domains/${finance.id}/restore`, undefined, 'ana', { 'if-match': '"3"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().deletedAt, null);
    // Existing tag: with the governed tag that already exists (the one from the deleted domain continues to exist).
    r = await call('GET', '/v1/discover/domains', undefined, 'bob'); assert.equal(r.json().items[0].canEdit, false);
    // Another tenant doesn't see anything.
    assert.deepEqual((await call('GET', '/v1/discover/domains', undefined, 'admin', {}, B)).json().items, []);
    assert.equal((await call('GET', `/v1/discover/domains/${finance.id}`, undefined, 'admin', {}, B)).statusCode, 404);

    // Edit sections: default with the six sections; Save draft does not publish; Publisher publishes; Browse by domain does not hide.
    r = await call('GET', '/v1/discover/settings', undefined, 'bob'); assert.equal(r.statusCode, 200, r.body); assert.equal(r.headers.etag, '"0"');
    const sections = r.json().publishedSections as Array<{ id: string; hidden: boolean }>;
    assert.deepEqual(sections.map(x => x.id), ['localDomains', 'domains', 'certified', 'pages', 'popular', 'assets']);
    const draft = [...sections].reverse().map(x => ({ ...x, hidden: x.id === 'popular' }));
    assert.equal((await call('PUT', '/v1/discover/settings', { draftSections: draft }, 'bob', { 'if-match': '"0"' })).statusCode, 403);
    assert.equal((await call('PUT', '/v1/discover/settings', { draftSections: draft.map(x => ({ ...x, hidden: true })) }, 'admin', { 'if-match': '"0"' })).statusCode, 400);
    assert.equal((await call('PUT', '/v1/discover/settings', { draftSections: draft.slice(1) }, 'admin', { 'if-match': '"0"' })).statusCode, 400);
    r = await call('PUT', '/v1/discover/settings', { draftSections: draft }, 'admin', { 'if-match': '"0"' }); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().draftSections, draft); assert.deepEqual(r.json().publishedSections, sections);
    assert.equal((await call('PUT', '/v1/discover/settings', { draftSections: draft, publish: true }, 'admin', { 'if-match': '"0"' })).statusCode, 409);
    r = await call('PUT', '/v1/discover/settings', { draftSections: draft, publish: true }, 'ana', { 'if-match': '"1"' }); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual((await call('GET', '/v1/discover/settings', undefined, 'bob')).json().publishedSections, draft);
    assert.equal((await call('GET', '/v1/discover/settings', undefined, 'admin', {}, B)).json().revision, 0);

    // Pages: who manages creates and edits; everyone reads and seeks; the domain needs to exist.
    r = await call('POST', '/v1/discover/pages', { title: 'Receita líquida', content: 'Receita menos devoluções.', domainId: finance.id, state: 'PUBLISHED' }, 'ana'); assert.equal(r.statusCode, 201, r.body);
    const page = r.json(); assert.equal(page.domainId, finance.id);
    assert.equal((await call('POST', '/v1/discover/pages', { title: 'X' }, 'bob')).statusCode, 201, 'any member creates page (screech)');
    assert.equal((await call('POST', '/v1/discover/pages', { title: 'X', domainId: 'dom-none' }, 'ana')).statusCode, 400);
    assert.equal((await call('POST', '/v1/discover/pages', { title: 'X', contentDoc: { version: 1, children: [{ tag: 'a', href: 'javascript:alert(1)', children: [] }] } }, 'ana')).statusCode, 400);
    r = await call('GET', '/v1/discover/pages?q=devolu', undefined, 'bob'); assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().items.map((p: { id: string }) => p.id), [page.id]);
    assert.deepEqual((await call('GET', '/v1/discover/pages?q=nada', undefined, 'bob')).json().items, []);
    assert.equal((await call('GET', `/v1/discover/pages?domain=${finance.id}`, undefined, 'bob')).json().items.length, 1);
    r = await call('PUT', `/v1/discover/pages/${page.id}`, { title: 'Receita líquida', subtitle: 'Termo', domainId: null }, 'admin', { 'if-match': '"1"' }); assert.equal(r.statusCode, 200, r.body); assert.equal(r.json().domainId, null);
    assert.equal((await call('POST', `/v1/discover/pages/${page.id}/trash`, undefined, 'bob', { 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', `/v1/discover/pages/${page.id}/trash`, undefined, 'admin', { 'if-match': '"2"' })).statusCode, 200);
    assert.deepEqual((await call('GET', '/v1/discover/pages?q=receita', undefined, 'bob')).json().items, []);
    assert.equal((await call('GET', `/v1/discover/pages/${page.id}`, undefined, 'bob')).statusCode, 404);
    assert.deepEqual((await call('GET', '/v1/discover/pages', undefined, 'admin', {}, B)).json().items, []);
    // All audited, including denials.
    const audit = await w.app.withTenant(A, s => s.query<{ operation: string; decision: string }>("SELECT operation,decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'discover.%'", [A]));
    assert.ok(audit.rows.some(x => x.operation === 'discover.domain.create' && x.decision === 'denied'));
    assert.ok(audit.rows.some(x => x.operation === 'discover.settings.save' && x.decision === 'allowed'));
  } finally { await w.close(); }
});

test('Compute for scans and Dry Run of Tag automations with denied permission (DAT-248 GOV-08, GOV-10)', async () => {
  const w = await dat100World();
  try {
    const call = w.call;
    const pool = await w.app.withTenant(A, s => seedDuckdbEngine(s, adminContext(A, WS), WS, { poolId: 'pool-scan' }));
    let r = await call('GET', '/v1/data-classification/settings', undefined, 'bob'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { computePoolId: null, computePoolName: null, revision: 0, updatedBy: null, updatedAt: null, canManage: false });
    assert.equal((await call('PUT', '/v1/data-classification/settings', { computePoolId: pool.poolId }, 'bob', { 'if-match': '"0"' })).statusCode, 403);
    assert.equal((await call('PUT', '/v1/data-classification/settings', { computePoolId: 'pool-none' }, 'admin', { 'if-match': '"0"' })).statusCode, 400);
    r = await call('PUT', '/v1/data-classification/settings', { computePoolId: pool.poolId }, 'admin', { 'if-match': '"0"' }); assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().computePoolId, 'pool-scan'); assert.equal(r.json().revision, 1); assert.equal(r.headers.etag, '"1"');
    assert.equal((await call('PUT', '/v1/data-classification/settings', { computePoolId: null }, 'admin', { 'if-match': '"0"' })).statusCode, 409);
    assert.equal((await call('GET', '/v1/data-classification/settings', undefined, 'admin', {}, B)).json().computePoolId, null);
    r = await call('PUT', '/v1/data-classification/settings', { computePoolId: null }, 'admin', { 'if-match': '"1"' }); assert.equal(r.json().computePoolId, null);

    // Dry run: same execution choice, without recording anything; bob does not read the tables and see none.
    assert.equal((await call('POST', '/v1/catalogs', { name: 'auto' })).statusCode, 201);
    assert.equal((await call('POST', '/v1/catalogs/auto/schemas', { name: 'data' })).statusCode, 201);
    const tagged = await table(w, 'auto', 'data', 'clientes', [{ key: 'pii' }]);
    await table(w, 'auto', 'data', 'vendas', []);
    const body = { name: 'Marcar clientes', scope: { catalog: 'auto', schemas: null, assetType: 'table' }, conditions: [{ type: 'name', op: 'contains', value: 'client' }], actions: [{ op: 'add', key: 'sensitive', value: 'yes' }, { op: 'remove', key: 'pii' }], schedule: { cron: '0 0 * * *' } };
    r = await call('POST', '/v1/tag-automations:dry-run', body, 'ana'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), { assetsTargeted: 1, assetsChanged: 1, truncated: false, items: [{ kind: 'dataset', id: tagged, name: 'clientes', schema: 'data', add: [{ key: 'sensitive', value: 'yes' }], remove: [{ key: 'pii' }] }] });
    assert.deepEqual((await call('GET', `/v1/tags/dataset/${tagged}`)).json().tags.map((t: { key: string }) => t.key), ['pii'], 'nada foi gravado');
    assert.deepEqual((await call('GET', '/v1/tag-automations')).json().items, []);
    r = await call('POST', '/v1/tag-automations:dry-run', body, 'bob'); assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json(), { assetsTargeted: 0, assetsChanged: 0, truncated: false, items: [] });
    assert.equal((await call('POST', '/v1/tag-automations:dry-run', { ...body, scope: { ...body.scope, catalog: 'none' } }, 'ana')).statusCode, 404);
    assert.equal((await call('POST', '/v1/tag-automations:dry-run', body, 'ana', {}, B)).statusCode, 404);
    assert.equal((await call('POST', '/v1/tag-automations:dry-run', { ...body, actions: [] }, 'ana')).statusCode, 400);
  } finally { await w.close(); }
});
