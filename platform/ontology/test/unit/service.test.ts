// Service configuration and consistency of the synthetic fixture (types valid in the contract, lines that marry schemas).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid } from '@datacube/contracts-ts';
import type { CatalogService } from '@datacube/catalog';
import { createOntologyService } from '../../src/index.ts';
import { fixtureDatasets, fixtureRows, fixtureSchemas, fixtureTypes } from '../../src/fixture.ts';
import type { FixtureDataset } from '../../src/fixture.ts';
import { acceptsValue } from '../../src/typed.ts';

const catalog = {} as CatalogService;
const policy = { versionKey: randomBytes(32) };

test('configuration: short cursor key and validity outside 30..3600 are refused', () => {
  assert.throws(() => createOntologyService({ cursorKey: randomBytes(31), policy, catalog }), RangeError);
  for (const cursorTtlSeconds of [0, 29, 3601, 1.5]) assert.throws(() => createOntologyService({ cursorKey: randomBytes(32), policy, catalog, cursorTtlSeconds }), RangeError);
  assert.ok(createOntologyService({ cursorKey: randomBytes(32), policy, catalog }));
  assert.ok(createOntologyService({ cursorKey: randomBytes(32), policy, catalog, cursorTtlSeconds: 3600 }));
});

test('a fixture: four valid types in the contract, valid schemas and lines that marry the columns', () => {
  const types = fixtureTypes({ tenantId: 't', workspaceId: 'w' });
  assert.deepEqual(Object.keys(types), ['customer', 'supplier', 'order', 'delivery']);
  for (const [name, request] of Object.entries(types)) assert.ok(isValid('ObjectTypeRequest', request), name);
  for (const name of Object.keys(fixtureDatasets) as FixtureDataset[]) {
    assert.ok(isValid('LogicalSchema', fixtureSchemas[name]), name);
    const rows = fixtureRows()[name];
    assert.ok(rows.length >= 2, name);
    for (const row of rows) {
      assert.equal(row.length, fixtureSchemas[name].columns.length, name);
      row.forEach((cell, index) => assert.ok(acceptsValue(fixtureSchemas[name].columns[index]!, cell), `${name}[${index}]`));
    }
  }
  // Unique keys and relationships that close: every customer and supplier quoted in the orders exists, every order quoted in the deliveries as well.
  const rows = fixtureRows();
  const keys = (name: FixtureDataset) => rows[name].map(row => (row[0] as { value: string }).value);
  for (const name of Object.keys(rows) as FixtureDataset[]) assert.equal(new Set(keys(name)).size, keys(name).length, name);
  for (const row of rows.orders) {
    assert.ok(keys('customers').includes((row[1] as { value: string }).value));
    assert.ok(keys('suppliers').includes((row[2] as { value: string }).value));
  }
  for (const row of rows.deliveries) assert.ok(keys('orders').includes((row[1] as { value: string }).value));
  // Synthetic data: e-mails only in reserved domain.
  assert.ok(JSON.stringify(rows.customers).includes('.invalid') && !/@(gmail|hotmail|outlook)\./.test(JSON.stringify(rows)));
});

test('fixture uses the actual dataset id when it is given', () => {
  const ids = { customers: 'ds-c', suppliers: 'ds-s', orders: 'ds-o', deliveries: 'ds-d' };
  const types = fixtureTypes({ tenantId: 't', workspaceId: 'w' }, ids);
  assert.deepEqual(Object.values(types).map(type => type.projection.dataset.id), ['ds-c', 'ds-s', 'ds-o', 'ds-d']);
  assert.ok(Object.values(types).every(type => type.projection.dataset.tenantId === 't' && type.projection.dataset.kind === 'dataset'));
});
