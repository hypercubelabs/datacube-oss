// Unit testing of the F2 suite (without installation): Every route the suite calls exists in the v1 contract with that method, and the bodies it assembles are valid against
// the contract schemes. It's the network against "falso-verde test": a wrong body or route would appear here before spending an hour of gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isValid } from '../../../platform/contracts-ts/src/index.ts';
import { fixtureTypes } from '../../../platform/ontology/src/fixture.ts';
import { routes, used } from '../support/routes.ts';
import { agentSpec, connectorBody, csvOf, badOrderLine, objectQuery, sqlBudget, tessBudget, day, str, ref } from '../support/world.ts';

const document = JSON.parse(readFileSync(fileURLToPath(new URL('../../../contracts/v1/openapi.json', import.meta.url)), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
const template = (path: string): string => path.split('?')[0]!.replace(/[A-Za-z0-9_.:-]+(?=\/|$)/g, segment => segment);
const declared = (method: string, path: string): boolean => {
  const wanted = path.split('?')[0]!;
  if (document.paths[wanted]?.[method.toLowerCase()]) return true;
  // Real paths (ids instead of {x}): house by segments.
  const parts = wanted.split('/');
  return Object.entries(document.paths).some(([pattern, ops]) => {
    const got = pattern.split('/');
    return got.length === parts.length && ops[method.toLowerCase()] !== undefined && got.every((segment, index) => segment.includes('{') || segment === parts[index]);
  });
};

test('all route used by the flow and SEC evidence exists in the v1 contract with the right method', () => {
  for (const [method, path] of [...used, ...routes]) assert.ok(declared(method, template(path)), `${method} ${path}: the route is not in contract v1`);
});

const tenant = 't';
test('the bodies assembled by the suite are valid against the contract schemes.', () => {
  for (const name of ['customers', 'suppliers', 'orders', 'deliveries'] as const) assert.ok(isValid('ConnectorRequest', connectorBody(name, 'x')), `ConnectorRequest ${name}`);
  const types = fixtureTypes({ tenantId: tenant, workspaceId: 'ws-1' }, { customers: 'a', suppliers: 'b', orders: 'c', deliveries: 'd' });
  for (const [key, type] of Object.entries(types)) assert.ok(isValid('ObjectTypeRequest', type), `ObjectTypeRequest ${key}`);
  assert.ok(isValid('ObjectQuery', objectQuery(tenant, 'order', { filters: [{ property: 'status', operator: 'eq', value: str('delayed') }], select: ['orderId'], orderBy: [{ property: 'orderId', direction: 'asc' }] })));
  assert.ok(isValid('Budget', sqlBudget) && isValid('Budget', tessBudget));
  assert.ok(isValid('TessAgentSpec', agentSpec('triagem', 'fixa')));
  assert.ok(isValid('ProviderRequest', { id: 'p', kind: 'local', endpoint: 'http://modelo-sintetico:8080/v1', regions: ['lab'], retention: 'none', allowed: true }));
  assert.ok(isValid('ActionProposalRequest', { definition: ref(tenant, 'action', 'alterar-data-entrega', 'v1'), input: { delivery: str('delivery:ENT-01'), newDate: day('2026-10-05') }, readSet: [{ resource: ref(tenant, 'object', 'delivery:ENT-01', 'r1'), typeId: 'delivery', objectId: 'delivery:ENT-01', revision: 1, sourceSnapshot: { resource: ref(tenant, 'dataset', 'd'), snapshotId: 's1', digest: `sha256:${'a'.repeat(64)}` } }] }));
  assert.ok(isValid('MemoryRequest', { scope: 'personal', binding: null, text: 'Prefiro respostas curtas', reason: 'Preferência', kind: 'preference', sources: [ref(tenant, 'workspace', 'ws-1')], explicitRequest: true }));
  assert.ok(isValid('MemoryRecallRequest', { query: 'respostas', scope: 'personal', binding: null, limit: 10 }));
  assert.ok(isValid('AppWidgetReadRequest', { version: 'published', cursor: null, limit: 50, resultId: null, state: {} }));
  assert.ok(isValid('AppDraftRequest', { kind: 'operational', title: 'T', widgets: [{ id: 'fila', title: 'Fila', kind: 'object_list', query: objectQuery(tenant, 'order') }] }));
});

test('the example CSV has header, the fixedture lines in pt-BR (decimal comma, dd/mm/aaaa date) and the invalid extra line', () => {
  const text = csvOf('orders', [badOrderLine]).toString('utf8').split('\n');
  assert.equal(text[0], 'orderId;customerId;supplierId;status;amount;region;orderedAt;promisedDate');
  assert.equal(text[1], 'PED-1001;C-001;S-01;open;1500,00;BR;01/09/2026;20/09/2026');
  assert.equal(text.length, 1 + 8 + 1 + 1, 'header, 8 lines, 1 invalid and end of line');
});
