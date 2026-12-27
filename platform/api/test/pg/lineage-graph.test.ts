// Global lineage graph: HTTP contract, composition by owners and tenant/permisson
// isolation. The facts are created by the actual PG services.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import type { Principal, ResourceRef } from '@datacube/contracts-ts';
import { isValid } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { grantMembership } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { deliveryDateAction, deliveryDateActionId } from '@datacube/actions/fixture';
import { createFunctionsService } from '@datacube/functions';
import { createRunsService } from '@datacube/runs';
import { seedCatalogEngine } from '@datacube/runs/testing';
import { createAutomateService } from '@datacube/automate';
import { createAppsService } from '@datacube/apps';
import { createQueriesService } from '@datacube/queries';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '@datacube/ontology/fixture';
import type { FixtureDataset } from '@datacube/ontology/fixture';
import { emitSnapshotCommitted } from '@datacube/ontology/testing';
import { A, B, WS1, buildWorld, digestRow, installer } from './world.ts';
import type { World } from './world.ts';

type Graph = {
  nodes: Array<{ id: string; kind: string; name: string }>;
  edges: Array<{ from: string; to: string }>;
  truncated: boolean;
};

const context = { requestId: 'lineage-graph' };
const resolved = (tenantId: string, subjectId: string, groups: string[] = []): ResolvedIdentity => ({
  principal: { tenantId, workspaceId: WS1, subjectId, subjectKind: 'human', groups, purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null,
  token: { jti: null, sid: null, fingerprint: 'g'.repeat(64), expiresAt: 0 },
});
const policyContext = (tenantId: string) => ({ actor: installer(tenantId), requestId: 'lineage-graph-policy' });

async function permitModeler(w: World, tenantId: string, subjectId: string, groups: string[]) {
  await w.app.withTenant(tenantId, async session => {
    await grantMembership(session, policyContext(tenantId), { workspaceId: WS1, subjectId, subjectKind: 'human', groups });
    await grantMembership(session, policyContext(tenantId), { workspaceId: WS1, subjectId: `${subjectId}-writer`, subjectKind: 'service', groups: [] });
    for (const [kind, operations, columns] of [
      ['dataset', ['create', 'read', 'write'], Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name))],
      ['object-type', ['create', 'read', 'write'], []],
      ['action', ['create', 'read'], []],
      ['function', ['create', 'read', 'write', 'execute', 'publish'], []],
      ['app', ['create', 'read', 'write', 'publish'], []],
    ] as const) {
      await publishPolicy(session, policyContext(tenantId), {
        policyId: `lineage-graph-${tenantId}-${subjectId}-${kind}`,
        workspaceId: WS1,
        subject: { kind: 'human', id: subjectId },
        resource: { kind },
        operations: [...operations],
        allowedColumns: [...columns],
      });
    }
    await publishPolicy(session, policyContext(tenantId), {
      policyId: `lineage-graph-${tenantId}-${subjectId}-writer`, workspaceId: WS1,
      subject: { kind: 'service', id: `${subjectId}-writer` }, resource: { kind: 'dataset' },
      operations: ['read', 'write'], allowedColumns: Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name)),
    });
  });
}

async function seedChain(w: World, tenantId: string, subjectId: string, label: string) {
  const actor = resolved(tenantId, subjectId);
  const worker: ResolvedIdentity = { ...actor, principal: { ...actor.principal, subjectId: `${subjectId}-writer`, subjectKind: 'service' as Principal['subjectKind'] } };
  const ids = {} as Record<FixtureDataset, string>;
  for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
    const asset = unwrap(await w.app.withTenant(tenantId, session => w.catalog.createAsset(session, actor, {
      parent: null, kind: 'dataset', name: `${label} ${fixtureDatasets[name]}`, classification: 'internal',
    }, `lineage-graph-${label}-${name}`, context)));
    ids[name] = asset.ref.id;
    const receipt = unwrap(await w.app.withTenant(tenantId, session => w.catalog.commitSnapshot(session, worker, {
      commit: {
        dataset: { tenantId, workspaceId: WS1, kind: 'dataset', id: asset.ref.id, version: 'r1' } as ResourceRef,
        expectedSnapshotId: null, newSnapshotId: 's1', metadataDigest: digestRow('1'), runId: `lineage-graph-${label}-${name}`,
        attemptId: 'attempt-1', fencingToken: 1, idempotencyKey: `lineage-graph-${label}-${name}`, validatedOutputDigest: digestRow('2'),
      },
      schema: fixtureSchemas[name], format: 'iceberg',
      physicalBinding: { tenantId, workspaceId: WS1, kind: 'iceberg-binding', id: `lineage-graph-${label}-${name}`, version: 'v1' },
    }, context)));
    w.reader.seed({ tenantId, workspaceId: WS1 }, asset.ref.id, 's1', fixtureRows()[name]);
    await w.app.withTenant(tenantId, session => emitSnapshotCommitted(session, { workspaceId: WS1, receipt, requestId: `lineage-graph-${label}-${name}` }));
  }
  const types = fixtureTypes({ tenantId, workspaceId: WS1 }, ids);
  let delivery: { ref: { id: string } } | undefined;
  for (const name of ['customer', 'supplier', 'order', 'delivery'] as const) {
    const created = unwrap(await w.app.withTenant(tenantId, session => w.ontology.createType(session, actor, types[name], `lineage-graph-${label}-${name}`, context)));
    if (name === 'delivery') delivery = created;
  }
  assert.ok(delivery);
  unwrap(await w.app.withTenant(tenantId, session => w.actions.registerDefinition(session, actor, deliveryDateAction(), context)));
  return { deliveryDataset: ids.deliveries, deliveryType: delivery.ref.id };
}

test('GET /v1/lineage-graph composes dataset, type and action without leaking private neighbors', async () => {
  let apiContext: any;
  const w = await buildWorld({ extraModules: [{ name: 'lineage-graph-fixture-context', register(_app, context) { apiContext = context; } }] });
  try {
    await w.fastify.ready();
    await permitModeler(w, A, 'modeler', ['modelers']);
    // Even tipo/ation in Tenant B prevents global IDs from being used to cross tenants.
    await permitModeler(w, B, 'zed', ['analysts']);
    const a = await seedChain(w, A, 'modeler', 'A-privado');
    const b = await seedChain(w, B, 'zed', 'B-isolado');
    // Two versions published by your own service: automation gets stuck
    // on v1 even after v2 changes the subscription to Customer.
    const modeler = resolved(A, 'modeler', ['modelers']);
    const policy = { versionKey: Buffer.alloc(32, 7) };
    await w.app.withTenant(A, session => seedCatalogEngine(session, policyContext(A), WS1, 'node-22'));
    const functions = createFunctionsService({ runs: createRunsService({ policy }), ontology: w.ontology, policy });
    const fn = unwrap(await w.app.withTenant(A, session => functions.create(session, modeler, { apiName: 'classifyDelivery', displayName: 'Classify delivery', language: 'typescript' }, 'lineage-function-create', context)));
    const publish = (version: string, parameters: unknown[], revision: number) => w.app.withTenant(A, session => functions.publish(session, modeler, fn.id, {
      version, runtime: 'node-22@1', source: 'export function classifyDelivery(value: unknown): number { return 1; }', entrypoint: 'classifyDelivery', parameters, output: { type: 'integer' },
    }, revision, `lineage-function-${version}`, context));
    unwrap(await publish('1.0.0', [{ name: 'delivery', type: 'object', objectType: 'delivery' }], 1));
    unwrap(await publish('2.0.0', [{ name: 'customer', type: 'object', objectType: 'customer' }], 2));
    const functionPort = {
      inspect: (session: any, who: ResolvedIdentity, id: string, version: string) => functions.inspect(session, who, id, version, context),
      start: async () => 'not-run-in-lineage-fixture', result: async () => null, bind: async () => {}, unbind: async () => {},
    };
    const automate = createAutomateService({ policy, ontology: w.ontology, actions: w.actions, functions: functionPort, notifications: {
      destinationType: async () => null, enqueue: async () => 'not-enqueued', status: async () => new Map(),
    } });
    apiContext.automate = automate;
    const automation = unwrap(await w.app.withTenant(A, session => automate.create(session, modeler, {
      name: 'Pinned delivery classifier', condition: { kind: 'time', schedule: { intervalSeconds: 3600, startAt: new Date(Date.now() + 3_600_000).toISOString() } },
      effects: [{ kind: 'function', functionId: fn.id, version: '1.0.0', arguments: { delivery: { static: { type: 'string', value: 'delivery:demo' } } } }],
    }, 'lineage-automation-create', context)));
    const apps = createAppsService({ policy, catalog: w.catalog, ontology: w.ontology, actions: w.actions, queries: createQueriesService({ policy, catalog: w.catalog, runs: createRunsService({ policy }) }) });
    const deliveryV1 = { tenantId: A, workspaceId: WS1, kind: 'object-type' as const, id: a.deliveryType, version: 'v1' };
    const publishedApp = unwrap(await w.app.withTenant(A, session => apps.create(session, modeler, {
      kind: 'operational', title: 'Pinned delivery operations',
      variables: [{ name: 'selected', kind: 'selection', objectType: deliveryV1 }, { name: 'newDate', kind: 'filter', valueType: 'date' }],
      pages: [{ id: 'delivery-page', title: 'Deliveries', sections: [{ id: 'main', title: 'Main', widgets: ['deliveries', 'change-date'] }] }],
      widgets: [
        { id: 'deliveries', title: 'Deliveries', kind: 'object_table', query: { type: deliveryV1, filters: [], select: ['deliveryId'], orderBy: [{ property: 'deliveryId', direction: 'asc' }], cursor: null, limit: 20 }, selectionVariable: 'selected', filterBindings: [] },
        { id: 'change-date', title: 'Change date', kind: 'action_button', query: { type: deliveryV1 }, definition: { ...deliveryV1, kind: 'action', id: deliveryDateActionId, version: 'v1' }, selectionVariable: 'selected', input: {}, inputBindings: [{ parameter: 'delivery', variable: 'selected' }, { parameter: 'newDate', variable: 'newDate' }] },
      ],
    }, 'lineage-app-create', context)));
    await w.app.withTenant(A, session => apps.publish(session, modeler, publishedApp.application.ref.id, 1, 'lineage-app-publish', context));
    // The publication preserves the dependency on the version she fixed,
    // even after the guy wins a head v2.
    const deliveryV2 = fixtureTypes({ tenantId: A, workspaceId: WS1 }, {
      customers: a.deliveryDataset, suppliers: a.deliveryDataset, orders: a.deliveryDataset, deliveries: a.deliveryDataset,
    }).delivery;
    unwrap(await w.app.withTenant(A, session => w.ontology.createTypeVersion(session, modeler, a.deliveryType, deliveryV2, 1, 'lineage-delivery-v2', context)));
    const aToken = await w.token({ sub: 'modeler', tenant: A, workspace: WS1, scope: 'datacube.read' });
    const bToken = await w.token({ sub: 'zed', tenant: B, workspace: WS1, scope: 'datacube.read' });

    const unauthenticated = await w.get('/v1/lineage-graph');
    assert.equal(unauthenticated.status, 401, unauthenticated.raw);
    const timings: any[] = [];
    apiContext.onLineageTiming = (event: any) => timings.push(event);
    const response = await w.get('/v1/lineage-graph', aToken);
    assert.equal(response.status, 200, response.raw);
    // DAT-241: The time log brings the go-to database by step and the slower tables, never ids or names.
    assert.equal(timings.length, 1);
    const total = Object.values(timings[0].queries as Record<string, number>).reduce((a, b) => a + b, 0);
    assert.ok(total > 0 && timings[0].sharedHits > 0, JSON.stringify(timings[0]));
    // Independent readings spread through auxiliary transactions of the same tenant and subject.
    assert.equal(timings[0].helpers, 5, JSON.stringify(timings[0]));
    assert.ok(timings[0].topTables.every((t: string) => /^([a-z_]+\.[a-z_]+|other):\d+:\d+$/.test(t)), JSON.stringify(timings[0].topTables));
    assert.ok(timings[0].topStatements.length > 0 && timings[0].topStatements.every((t: string) => /^\d+:\d+:/.test(t) && !t.includes('modeler')), JSON.stringify(timings[0].topStatements));
    if (process.env.DATACUBE_GRAPH_TIMING) console.log(JSON.stringify(timings[0]));
    const graph = response.body as Graph;
    assert.ok(isValid('LineageGraph', graph), response.raw);
    // Optional local proof for the renderer: never contains token and does not change the
    // normal execution of the suite.
    if (process.env.DATACUBE_GRAPH_ARTIFACT) {
      await mkdir(new URL('.', `file:///${process.env.DATACUBE_GRAPH_ARTIFACT.replaceAll('\\', '/')}`), { recursive: true });
      await writeFile(process.env.DATACUBE_GRAPH_ARTIFACT, `${JSON.stringify(graph, null, 2)}\n`, 'utf8');
    }
    assert.equal(graph.truncated, false);
    const datasetId = `dataset:${a.deliveryDataset}`;
    const typeId = `type:${a.deliveryType}`;
    const actionId = `action:${deliveryDateActionId}`;
    assert.ok(graph.nodes.some(node => node.id === datasetId && node.kind === 'dataset'), response.raw);
    assert.ok(graph.nodes.some(node => node.id === typeId && node.kind === 'type'), response.raw);
    assert.ok(graph.nodes.some(node => node.id === actionId && node.kind === 'action'), response.raw);
    const typeV1 = graph.nodes.find((node: any) => node.kind === 'type' && node.resourceId === a.deliveryType && node.version === 'v1');
    const typeV2 = graph.nodes.find((node: any) => node.kind === 'type' && node.resourceId === a.deliveryType && node.version === 'v2');
    const functionV1 = graph.nodes.find((node: any) => node.kind === 'function' && node.resourceId === fn.id && node.version === '1.0.0');
    const functionV2 = graph.nodes.find((node: any) => node.kind === 'function' && node.resourceId === fn.id && node.version === '2.0.0');
    const automationNode = graph.nodes.find((node: any) => node.kind === 'automation' && node.resourceId === automation.ref.id);
    const appNode = graph.nodes.find((node: any) => node.kind === 'app' && node.resourceId === publishedApp.application.ref.id);
    assert.ok(typeV1 && typeV2 && functionV1 && functionV2 && automationNode && appNode, response.raw);
    assert.ok(graph.edges.some(edge => edge.from === typeV2.id && edge.to === functionV1.id), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === 'type:customer' && edge.to === functionV2.id), response.raw);
    assert.ok(!graph.edges.some(edge => edge.from === 'type:customer' && edge.to === functionV1.id), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === functionV1.id && edge.to === automationNode.id), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === typeV1.id && edge.to === appNode.id), response.raw);
    assert.ok(!graph.edges.some(edge => edge.from === typeV2.id && edge.to === appNode.id), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === actionId && edge.to === appNode.id), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === datasetId && edge.to === typeId), response.raw);
    assert.ok(graph.edges.some(edge => edge.from === typeV1.id && edge.to === actionId), response.raw);
    assert.ok(!JSON.stringify(graph).includes('B-isolado'), 'Tenant A does not receive tenant B names');
    // DAT-240: Counting properties, cardinality of links and double executions in the dataset status.
    assert.ok(typeof (typeV2 as any).properties === 'number' && (typeV2 as any).properties > 0, response.raw);
    const relations = graph.edges.filter((edge: any) => edge.relation === 'relation');
    assert.ok(relations.length > 0 && relations.every((edge: any) => ['one', 'many'].includes(edge.cardinality) && typeof edge.name === 'string'), response.raw);
    assert.ok(!graph.nodes.some(node => node.kind === 'run'), 'executions have not seen us; only give the dataset status');
    for (const node of graph.nodes as any[]) if (node.columns) assert.ok(Array.isArray(node.columns) && node.kind === 'dataset', response.raw);

    const otherTenant = await w.get('/v1/lineage-graph', bToken);
    assert.equal(otherTenant.status, 200, otherTenant.raw);
    assert.ok(!JSON.stringify(otherTenant.body).includes(a.deliveryDataset), 'tenant B does not receive dataset from tenant A');
    assert.ok(!JSON.stringify(otherTenant.body).includes('A-privado'), 'Tenant B does not receive the name of Tenant A');

    // The same already authorized session loses the source immediately
    // when the rule expires; tipos/ations remain visible, but cannot load a
    // edge hanging to the deleted dataset.
    await w.app.withTenant(A, async session => {
      const admin = policyContext(A);
      await publishPolicy(session, admin, { policyId: 'lineage-graph-bob-dataset', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'dataset', id: a.deliveryDataset }, operations: ['read'], allowedColumns: ['deliveryId'] });
      await publishPolicy(session, admin, { policyId: 'lineage-graph-bob-type', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'object-type', id: a.deliveryType }, operations: ['read'], allowedColumns: Object.values(fixtureSchemas).flatMap(schema => schema.columns.map(column => column.name)) });
      await publishPolicy(session, admin, { policyId: 'lineage-graph-bob-action', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'action' }, operations: ['read'] });
    });
    const bobToken = await w.token({ sub: 'bob', tenant: A, workspace: WS1, scope: 'datacube.read' });
    const beforeRevoke = await w.get('/v1/lineage-graph', bobToken);
    assert.equal(beforeRevoke.status, 200, beforeRevoke.raw);
    assert.ok(JSON.stringify(beforeRevoke.body).includes(a.deliveryDataset), `newly granted reading appears to the same token: ${beforeRevoke.raw}`);
    const bobDataset = (beforeRevoke.body as any).nodes.find((node: any) => node.kind === 'dataset' && node.resourceId === a.deliveryDataset);
    assert.ok(!bobDataset?.columns || bobDataset.columns.every((name: string) => name === 'deliveryId'), `columns follow permission per column: ${beforeRevoke.raw}`);
    await w.app.withTenant(A, session => publishPolicy(session, policyContext(A), {
      policyId: 'lineage-graph-bob-dataset', workspaceId: WS1, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'dataset', id: a.deliveryDataset }, operations: ['read'], allowedColumns: ['deliveryId'], expiresAt: new Date(0),
    }));
    const revoked = await w.get('/v1/lineage-graph', bobToken);
    assert.equal(revoked.status, 200, revoked.raw);
    assert.ok(isValid('LineageGraph', revoked.body), revoked.raw);
    assert.ok(!JSON.stringify(revoked.body).includes(a.deliveryDataset), 'repeal removes node and edge reference');
    assert.ok(!JSON.stringify(revoked.body).includes('A-privado'), 'revocation removes font name');
    const nodeIds = new Set((revoked.body as Graph).nodes.map(node => node.id));
    assert.ok((revoked.body as Graph).edges.every(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to)), 'There\'s no neighbor hanging after the revocation');
  } finally {
    assert.deepEqual(w.unexpected, []);
    await w.close();
  }
});
