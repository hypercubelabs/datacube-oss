import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValid } from '@datacube/contracts-ts';
import { artifacts, root } from '../../scripts/generate.mjs';
import { buildInventory, buildCatalog, validateHandlers, capabilityId, assertCompatible, digest } from '../../src/catalog.mjs';
import { registeredHandlers, openapiPath } from '../registered-handlers.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const documents = {
  'openapi.json': read('../../../../../contracts/v1/openapi.json'),
  'datacube.schema.json': read('../../../../../contracts/v1/datacube.schema.json'),
};
const overlay = read('../../overlay.json'), pilot = read('../../pilot.json');
const inventory = buildInventory(documents);
const catalog = read('../../generated/catalog.json');
const handlers = await registeredHandlers(pilot.reviewedModules);
const compile = (o = overlay, p = pilot) => buildCatalog(inventory, o, p, catalog.source);

test('eligible operations, manifest entries and registered handlers agree while the pilot denominator stays fixed and the inventory remains separate', () => {
  assert.equal(pilot.denominator, 6);
  assert.equal(catalog.capabilities.length, 6);
  assert.ok(inventory.operations.length > pilot.denominator);
  validateHandlers(inventory, catalog, pilot, handlers);
  assert.deepEqual(compile(), catalog);
  assert.ok(handlers.length > 6 && pilot.exclusions.length === handlers.length - 6);
  assert.equal(openapiPath('/v1/dashboards/:id/widgets/:widgetId([A-Za-z0-9_.:-]+)::read'), '/v1/dashboards/{id}/widgets/{widgetId}:read');
});

test('two generation runs produce identical bytes and match the checked-in artifacts', () => {
  const first = artifacts(), second = artifacts();
  for (const [file, bytes] of Object.entries(first)) {
    assert.ok(Buffer.from(bytes).equals(Buffer.from(second[file])), file);
    assert.ok(Buffer.from(bytes).equals(readFileSync(new URL(`../../generated/${file}`, import.meta.url))), `The checked-in copy of ${file} is out of date`);
  }
});

test('capability IDs depend on operationId and remain stable when routes are reordered', () => {
  const changed = structuredClone(documents);
  changed['openapi.json'].paths = Object.fromEntries(Object.entries(changed['openapi.json'].paths).reverse());
  assert.deepEqual(buildInventory(changed), inventory);
  assert.equal(capabilityId('get__v1_runs_id_'), catalog.capabilities.find(x => x.path === '/v1/runs/{id}').id);
});

test('reject duplicate IDs in OpenAPI, the overlay or the manifest', () => {
  const changed = structuredClone(documents);
  changed['openapi.json'].paths['/v1/false-duplicate'] = changed['openapi.json'].paths['/v1/runs/{id}'];
  assert.throws(() => buildInventory(changed), /Duplicate ID/);
  const o = structuredClone(overlay); o.entries.push(o.entries[0]);
  assert.throws(() => compile(o), /Duplicate ID/);
  const c = structuredClone(catalog); c.capabilities.push(c.capabilities[0]);
  assert.throws(() => validateHandlers(inventory, c, pilot, handlers), /Duplicate ID/);
});

test('reject missing input schemas, output schemas and transitive references', () => {
  for (const fault of ['input', 'output', 'ref']) {
    const changed = structuredClone(documents);
    if (fault === 'input') delete changed['openapi.json'].paths['/v1/dashboards'].post.requestBody.content['application/json'].schema;
    if (fault === 'output') delete changed['openapi.json'].paths['/v1/runs/{id}'].get.responses['200'].content['application/json'].schema;
    if (fault === 'ref') delete changed['datacube.schema.json'].$defs.SecretRef;
    assert.throws(() => buildInventory(changed), /Missing schema/, fault);
  }
  for (const field of ['requestBody', 'content']) {
    const changed = structuredClone(documents);
    if (field === 'requestBody') delete changed['openapi.json'].paths['/v1/dashboards'].post.requestBody;
    else delete changed['openapi.json'].paths['/v1/runs/{id}'].get.responses['200'].content;
    assert.throws(() => buildCatalog(buildInventory(changed), overlay, pilot, catalog.source), /Missing or changed (input|output) schema/);
  }
});

test('reject unmatched overlay entries and eligible operations without an overlay entry', () => {
  const o = structuredClone(overlay); o.entries[0].id = 'api:false-operation';
  assert.throws(() => compile(o), /Overlay entry has no matching operation/);
  const missing = structuredClone(overlay); missing.entries.shift();
  assert.throws(() => compile(missing), /Missing manifest entry/);
});

test('check handlers and manifest entries in both directions and require classification for every new route', () => {
  assert.throws(() => validateHandlers(inventory, catalog, pilot, handlers.filter(h => h.path !== '/v1/runs/{id}' || h.method !== 'GET')), /Missing registered handler/);
  const missing = structuredClone(catalog); missing.capabilities.shift();
  assert.throws(() => validateHandlers(inventory, missing, pilot, handlers), /Handler has no manifest entry/);
  const p = structuredClone(pilot); p.exclusions.shift();
  assert.throws(() => validateHandlers(inventory, catalog, p, handlers), /Handler has no manifest entry or exclusion/);
  assert.throws(() => validateHandlers(inventory, catalog, pilot, [...handlers, { method: 'GET', path: '/v1/false-operation', handler() {} }]), /Handler has no matching operation/);
  const drift = structuredClone(pilot); drift.eligible[0].operation = 'operation-removed';
  assert.throws(() => compile(overlay, drift), /Overlay entry is outside the pilot/);
});

test('require a reason and owner for each exclusion and prevent silent reductions in the denominator', () => {
  const p = structuredClone(pilot); delete p.exclusions[0].owner;
  assert.throws(() => validateHandlers(inventory, catalog, p, handlers), /Exclusion lacks a reason or owner/);
  const shrink = structuredClone(pilot); shrink.eligible.pop();
  assert.throws(() => compile(overlay, shrink), /Fixed pilot denominator/);
});

test('the orphan handler fixture exits with code 1 for the expected validation error and skips no tests', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // Run the fixture in a separate test runner.
  const result = spawnSync(process.execPath, ['--test', fileURLToPath(new URL('../fixtures/orphan-handler.mjs', import.meta.url))], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /Handler has no matching operation: GET \/v1\/catalog-fixture-orphan/);
  assert.match(result.stdout, /fail 1/);
  assert.match(result.stdout, /skipped 0/);
});

test('the version pins source content by digest and detects changes to the overlay or catalog', () => {
  assert.match(catalog.version.sourceDigest, /^sha256:[a-f0-9]{64}$/);
  assertCompatible(catalog, catalog.version);
  assert.throws(() => assertCompatible(catalog, { ...catalog.version, sourceDigest: "sha256:" + "0".repeat(64) }), /Incompatible catalog version/);
  const changed = structuredClone(catalog); changed.capabilities[0].policy.risk.level = 'high';
  assert.throws(() => assertCompatible(changed, catalog.version), /Invalid catalog digest or source digest/);
  const o = structuredClone(overlay); o.entries[0].risk.reason += ' Revisão adicional.';
  assert.notEqual(compile(o).version.digest, catalog.version.digest);
  assert.equal(digest(overlay), catalog.source.overlayDigest);
});

test('all writes require proposals and human approval bound to digests with automatic retries disabled', () => {
  assert.ok(catalog.capabilities.every(x => x.policy.executionEnabled === false));
  for (const entry of overlay.entries.filter(x => x.mode === 'proposal-only')) {
    const o = structuredClone(overlay); o.entries.find(x => x.id === entry.id).approval.required = false;
    assert.throws(() => compile(o), /Missing required human approval or digest bindings/);
    const demoted = structuredClone(overlay); demoted.entries.find(x => x.id === entry.id).mode = 'read';
    assert.throws(() => compile(demoted), /Mode differs from the reviewed/);
    assert.equal(entry.retry.automatic, false);
  }
});

test('write examples satisfy the official schemas and the connection example uses only SecretRef', () => {
  const types = { 'api:post__v1_dashboards': 'DashboardDraftRequest', 'api:post__v1_database_connections': 'DatabaseConnectionRequest', 'api:post__v1_database_connections_id_ingestions': 'DatabaseIngestionRequest' };
  for (const entry of overlay.entries.filter(x => types[x.id])) {
    for (const example of entry.examples) assert.ok(isValid(types[entry.id], example.request.body), entry.id);
  }
  const connection = overlay.entries.find(x => x.id === 'api:post__v1_database_connections');
  assert.equal(connection.dataClassification.constraints['body.password'], 'SecretRef-only');
  for (const example of connection.examples) {
    assert.ok(isValid('SecretRef', example.request.body.password));
    assert.equal(typeof example.request.body.password, 'object');
  }
});
