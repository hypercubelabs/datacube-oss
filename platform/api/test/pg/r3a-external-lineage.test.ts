// External metadata (Datacube Catalog's Create lineage relationship): the external object liga-se to a catalog table or to another External metadata,
// upstream or downstream. Create and delete request management in the registry; upstream asks for table reading and downstream, writing;
// mapped columns need to exist (and, in the table, be readable). The connection enters the lineage graph only when the person sees both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { createOntologyService } from '@datacube/ontology';
import { createActionsService } from '@datacube/actions';
import { adminContext } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { readLineageGraph } from '../../src/modules/catalog-graph.ts';
import type { ApiContext } from '../../src/module.ts';
import type { SecurityRuntime } from '../../src/auth.ts';
import { dat100World, A, B, WS } from './dat100-world.ts';

const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
test.after(() => { if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous; });

test('External metadata line: create, list, delete, permissions, columns, isolation and graph', async () => {
  const w = await dat100World(), ana = identityOf(A, 'ana', { groups: [] }), ctx = { requestId: 'r3a-xl' };
  try {
    // Table xl.data.orders, of ana (ana reads and records datasets, only the column id; see dat100-world).
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'xl' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/xl/schemas', { name: 'data' })).statusCode, 201);
    const created = await w.call('POST', '/v1/assets', { kind: 'dataset', name: 'XL orders', parent: null, classification: 'internal' }); assert.equal(created.statusCode, 201, created.body);
    const datasetId = created.json().ref.id;
    unwrap(await w.app.withTenant(A, s => w.catalog.commitSnapshot(s, ana, { commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'xl-orders', metadataDigest: digest('meta'), runId: 'import-xl', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'import-xl', validatedOutputDigest: digest('output') }, schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'integer', nullable: false }, { name: 'region', type: 'string', nullable: true }] }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'binding-xl', version: '1' } }, ctx)));
    await w.app.withTenant(A, s => w.catalog.registerTable(s, WS, { catalog: 'xl', schema: 'data', table: 'orders', datasetId, createdBy: 'ana', now: new Date() }));

    // Two records of the metastore admin; ana manages the panel, bob only reads.
    let r = await w.call('POST', '/v1/external-metadata', { name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', columns: ['id', 'region', 'revenue'] }, 'admin'); assert.equal(r.statusCode, 201, r.body);
    const dashboard = r.json();
    r = await w.call('POST', '/v1/external-metadata', { name: 'orders_topic', systemType: 'kafka', entityType: 'Topic', columns: ['id'] }, 'admin'); assert.equal(r.statusCode, 201, r.body);
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-manages-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'external-metadata', id: dashboard.ref.id }, operations: ['read', 'manage'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-reads-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'external-metadata', id: dashboard.ref.id }, operations: ['read'] });
    });
    const path = '/v1/external-metadata/sales_dashboard/lineage';
    const upstream = { direction: 'upstream', target: { kind: 'table', name: 'xl.data.orders' }, columnMappings: [{ source: 'id', target: 'id' }], properties: { refresh: 'daily' } };

    // No management: 403; no reading of the record: 404; body outside the contract: 400.
    assert.equal((await w.call('POST', path, upstream, 'bob')).statusCode, 403);
    assert.equal((await w.call('POST', '/v1/external-metadata/orders_topic/lineage', upstream, 'ana')).statusCode, 404);
    assert.equal((await w.call('POST', path, { ...upstream, direction: 'sideways' }, 'ana')).statusCode, 400);
    assert.equal((await w.call('POST', path, upstream, 'ana', { 'idempotency-key': '' })).statusCode, 400, 'Mandatory Idempotency-Key');
    // Column that does not exist in the record, or that does not read in the table (region), is refused in the field columnMappings.
    for (const mapping of [{ source: 'id', target: 'missing' }, { source: 'region', target: 'region' }]) {
      r = await w.call('POST', path, { ...upstream, columnMappings: [mapping] }, 'ana'); assert.equal(r.statusCode, 400, JSON.stringify(mapping)); assert.equal(r.json().details?.[0]?.field, 'columnMappings');
    }
    // Table nonexistent: refusal in target field. The metastore admin manages the record, but does not read the table: the same refusal (does not leak that it exists).
    assert.equal((await w.call('POST', path, { ...upstream, target: { kind: 'table', name: 'xl.data.missing' } }, 'ana')).json().details?.[0]?.field, 'target');
    r = await w.call('POST', path, upstream, 'admin'); assert.equal(r.statusCode, 400); assert.equal(r.json().details?.[0]?.field, 'target');

    r = await w.call('POST', path, upstream, 'ana', { 'idempotency-key': 'xl-up' }); assert.equal(r.statusCode, 201, r.body);
    const up = r.json();
    assert.deepEqual({ ...up, id: undefined, createdAt: undefined }, { ...upstream, id: undefined, createdAt: undefined, externalMetadata: 'sales_dashboard', createdBy: 'ana' });
    assert.equal((await w.call('POST', path, upstream, 'ana', { 'idempotency-key': 'xl-up' })).json().id, up.id, 'replay');
    assert.equal((await w.call('POST', path, upstream, 'ana')).statusCode, 409, 'the same live connection');
    // Downstream: the record records in the table, and ana has written in the dataset.
    r = await w.call('POST', path, { direction: 'downstream', target: { kind: 'table', name: 'xl.data.orders' } }, 'ana'); assert.equal(r.statusCode, 201, r.body);
    const down = r.json();
    // Downstream without writing in table: 403. bob reads the dataset and manages the topic, but does not write in table.
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-reads-orders', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'dataset', id: datasetId }, operations: ['read'], allowedColumns: ['id', 'region'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-manages-topic', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'external-metadata', id: (await s.query<{ metadata_id: string }>("SELECT metadata_id FROM dados.external_metadata WHERE tenant_id=$1 AND name='orders_topic'", [A])).rows[0]!.metadata_id }, operations: ['read', 'manage'] });
    });
    assert.equal((await w.call('POST', '/v1/external-metadata/orders_topic/lineage', { direction: 'downstream', target: { kind: 'table', name: 'xl.data.orders' } }, 'bob')).statusCode, 403, 'downstream asks for writing in table');
    r = await w.call('POST', '/v1/external-metadata/orders_topic/lineage', { direction: 'upstream', target: { kind: 'table', name: 'xl.data.orders' }, columnMappings: [{ source: 'id', target: 'id' }] }, 'bob'); assert.equal(r.statusCode, 201, r.body);
    // Another External Metadata target: ana does not read the topic (400 in target); bob reads both.
    assert.equal((await w.call('POST', path, { direction: 'upstream', target: { kind: 'external_metadata', name: 'orders_topic' } }, 'ana')).json().details?.[0]?.field, 'target');
    assert.equal((await w.call('POST', path, { direction: 'upstream', target: { kind: 'external_metadata', name: 'sales_dashboard' } }, 'admin')).statusCode, 400, 'consigo mesmo');
    r = await w.call('POST', path, { direction: 'upstream', target: { kind: 'external_metadata', name: 'orders_topic' }, columnMappings: [{ source: 'id', target: 'id' }] }, 'admin'); assert.equal(r.statusCode, 201, r.body);

    // List: Each one sees only the links whose other side reads, without counting the rest.
    const list = async (who: string, name = 'sales_dashboard', tenant = A) => w.call('GET', `/v1/external-metadata/${name}/lineage`, undefined, who, {}, tenant);
    r = await list('ana'); assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().items.map((x: any) => `${x.direction}:${x.target.kind}:${x.target.name}`), ['upstream:table:xl.data.orders', 'downstream:table:xl.data.orders']);
    assert.deepEqual((await list('bob')).json().items.map((x: any) => `${x.direction}:${x.target.name}`), ['upstream:xl.data.orders', 'downstream:xl.data.orders', 'upstream:orders_topic']);
    assert.equal((await list('ana', 'orders_topic')).statusCode, 404, 'no record read');
    assert.equal((await list('admin', 'sales_dashboard', B)).statusCode, 404, 'other tenant');
    // The renamed table remains on (the dataset is guarded).
    await w.app.withTenant(A, s => s.query("UPDATE dados.table_names SET table_name='orders_v2' WHERE tenant_id=$1 AND dataset_id=$2", [A, datasetId]));
    assert.equal((await list('ana')).json().items[0].target.name, 'xl.data.orders_v2');

    // Linee graph: the panel enters the table in both directions to ana; the topic, which ana does not read, is left out.
    const ontology = createOntologyService({ catalog: w.catalog, cursorKey: w.policy.versionKey, policy: w.policy });
    const security = { policy: w.policy, catalog: w.catalog, ontology, actions: createActionsService({ ontology, policy: w.policy }) } as unknown as SecurityRuntime;
    const graph = (who: string) => w.app.withTenant(A, s => readLineageGraph({ db: w.app } as unknown as ApiContext, security, s, identityOf(A, who, { groups: [] }), { requestId: 'r3a-xl-graph' }));
    const g = await graph('ana'), ext = g.nodes.find(n => n.kind === 'external' && n.name === 'sales_dashboard'), table = g.nodes.find(n => n.kind === 'dataset' && n.resourceId === datasetId);
    assert.ok(ext && table, JSON.stringify(g.nodes.map(n => n.id)));
    assert.equal(ext.adapter, 'tableau');
    assert.ok(g.edges.some(e => e.from === table.id && e.to === ext.id), 'upstream: table -> panel');
    assert.ok(g.edges.some(e => e.from === ext.id && e.to === table.id), 'downstream: panel -> table');
    assert.ok(!g.nodes.some(n => n.name === 'orders_topic'), 'topic that ana does not read');
    // carol reads nothing: no external node (without loose end).
    assert.ok(!(await graph('carol')).nodes.some(n => n.kind === 'external'));

    // Delete: bob only reads the panel (403); ana deletes (204) and again is 404; delete the topic takes the links from it together.
    assert.equal((await w.call('DELETE', `${path}/${down.id}`, undefined, 'bob')).statusCode, 403);
    assert.equal((await w.call('DELETE', `${path}/${down.id}`, undefined, 'ana')).statusCode, 204);
    assert.equal((await w.call('DELETE', `${path}/${down.id}`, undefined, 'ana')).statusCode, 404);
    assert.equal((await w.call('DELETE', `${path}/${up.id}`, undefined, 'admin', {}, B)).statusCode, 404, 'other tenant');
    const topic = await w.call('GET', '/v1/external-metadata/orders_topic', undefined, 'admin');
    assert.equal((await w.call('DELETE', '/v1/external-metadata/orders_topic', undefined, 'admin', { 'if-match': topic.headers.etag as string })).statusCode, 204);
    assert.deepEqual((await list('ana')).json().items.map((x: any) => x.direction + ':' + x.target.kind), ['upstream:table']);
    const left = await w.app.withTenant(A, async s => (await s.query<{ live: number; gone: number }>('SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS live, count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS gone FROM dados.external_lineage WHERE tenant_id=$1', [A])).rows[0]);
    assert.deepEqual(left, { live: 1, gone: 3 });
    const audited = await w.app.withTenant(A, async s => (await s.query("SELECT operation, count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'external-lineage.%' AND decision='allowed' GROUP BY operation ORDER BY operation", [A])).rows);
    assert.deepEqual(audited, [{ operation: 'external-lineage.create', n: 4 }, { operation: 'external-lineage.delete', n: 1 }]);
  } finally { await w.close(); }
});
