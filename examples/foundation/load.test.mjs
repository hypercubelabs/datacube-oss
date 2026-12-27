// Integrity and contract of the loader. local HTTP replaces only the server:
// is not a real intake/projection test or a visual validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv from '../../contracts/node_modules/ajv/dist/2020.js';
import addFormats from '../../contracts/node_modules/ajv-formats/dist/index.js';
import { checkPackage, loadSample, serverReason, targetUrl } from './load.mjs';
import { connectorRequest, datasets, objectTypeRequest, humiditySeries } from './manifest.mjs';

test('package: keys and full references, all fictitious records and v1-compatible requests', async () => {
  const schema = JSON.parse(await readFile(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(schema, 'sample');
  const ref = { tenantId: 'tenant-a', workspaceId: 'ws-1', kind: 'dataset', id: 'dataset-1', version: 'v1' };
  const pack = await checkPackage();
  assert.equal(pack.records.size, 4);
  for (const dataset of datasets) {
    for (const [name, body] of [['ConnectorRequest', connectorRequest(dataset)], ...(dataset.typeId ? [['ObjectTypeRequest', objectTypeRequest(dataset, ref, { units: { ...ref, kind: 'object-type', id: 'example-unit', version: 'v1' } })]] : [])]) {
      const validate = ajv.compile({ $ref: `sample#/$defs/${name}` });
      assert.ok(validate(body), JSON.stringify(validate.errors));
    }
  }
  const series=humiditySeries(ref),validate=ajv.compile({$ref:'sample#/$defs/TimeSeriesDefinition'});
  assert.ok(validate(series),JSON.stringify(validate.errors));assert.equal(series.dataset.id,ref.id);assert.equal(series.valueColumn,'relative_humidity');
});

test('connectors only use types that the file function understands (double is not one of them)', () => {
  const supported = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'];
  for (const dataset of datasets) for (const { column } of connectorRequest(dataset).file.columns) {
    assert.ok(supported.includes(column.type), `${dataset.key}.${column.name}: tipo ${column.type}`);
    if (column.type === 'decimal') assert.ok(column.precision >= 1 && column.scale <= column.precision);
  }
});

test('load: resume preserves IDs without repeating mutations; refuses changed identity and partial publication', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dc-sample-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pack = await checkPackage();
  const scope = { tenantId: 'tenant-a', workspaceId: 'ws-1', subjectId: 'sample-user' };
  let mutations = 0;
  let partial = false;
  let changed = false;
  let failOnce = true;
  let loseHumidityResponse = true;
  const types = new Map();
  const actions = new Map();
  const functions = new Map();
  const connectors = [];
  const accepted = new Map();
  const pending = new Set();
  const datasetOf = index => datasets.find(dataset => dataset.primaryKey === connectors[index].dedupeKeys[0]);
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer private-test-token');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = Buffer.concat(chunks);
      const path = new URL(req.url, 'http://localhost');
      let body;
      const ref = (kind, id) => ({ tenantId: scope.tenantId, workspaceId: scope.workspaceId, kind, id, version: 'v1' });
      if (req.method === 'GET' && path.pathname === '/v1/session') body = { principal: scope };
      else if (req.method === 'POST' && path.pathname === '/v1/connectors') {
        const key = req.headers['idempotency-key'];
        if (!accepted.has(key)) { mutations++; const index = connectors.length; connectors.push(JSON.parse(payload)); accepted.set(key, { ref: ref('connector', String(index)) }); }
        body = accepted.get(key);
      } else if (req.method === 'POST' && path.pathname === '/v1/ingestions') {
        const index = Number(path.searchParams.get('connector'));
        assert.deepEqual(payload, pack.files.get(datasetOf(index).key));
        mutations++;
        if (connectors[index].destination?.mode === 'replace') pending.add(index);
        body = { ref: ref('ingestion', String(index)) };
      } else if (req.method === 'GET' && path.pathname.startsWith('/v1/ingestions/')) {
        const index = Number(path.pathname.split('/').at(-1));
        if (failOnce) { failOnce = false; res.writeHead(503); res.end('private-server-detail'); return; }
        const dataset = datasetOf(index);
        body = pending.has(index) ? { state: 'drift_pending' } : { state: 'published', dataset: ref('dataset', `ds-${datasets.indexOf(dataset)}`), rows: { accepted: dataset.rows - Number(partial), quarantined: Number(partial) }, snapshot: { snapshotId: 'snap-1' } };
      } else if (req.method === 'POST' && /^\/v1\/ingestions\/\d+\/drift-decision$/.test(path.pathname)) {
        assert.deepEqual(JSON.parse(payload), { decision: 'evolve' });
        mutations++;
        const decided = Number(path.pathname.split('/').at(-2));
        pending.delete(decided);
        connectors[decided].file = { ...connectors[decided].file, columns: connectorRequest(datasetOf(decided)).file.columns }; // like the server: the evolved connector now expects the new columns
        body = { state: 'ready' };
      } else if (req.method === 'GET' && /^\/v1\/connectors\/\d+$/.test(path.pathname)) {
        const index = Number(path.pathname.split('/').at(-1));
        body = { ref: ref('connector', String(index)), file: connectors[index].file, destination: { catalog: 'workspace', schema: 'default', table: datasetOf(index).key } };
      } else if (req.method === 'POST' && /^\/v1\/object-types\/[^/]+\/versions$/.test(path.pathname)) {
        const key=req.headers['idempotency-key'];
        if(accepted.has(key)){body=accepted.get(key);}else{
        const request = JSON.parse(payload);
        const before = types.get(decodeURIComponent(path.pathname.split('/').at(-2)));
        assert.equal(req.headers['if-match'], `"${before.ref.version.slice(1)}"`);
        assert.equal(request.projection.dataset.id, before.projection.source.resource.id, 'a type version never changes the source dataset');
        mutations++;
        body = { ...request, ref: ref('object-type', request.typeId), projection: { source: { resource: request.projection.dataset } } };
        body.ref.version = `v${Number(before.ref.version.slice(1)) + 1}`;
        types.set(request.typeId, body);
        accepted.set(key,structuredClone(body));
        if(request.typeId==='example-unit'&&request.timeSeries?.length&&loseHumidityResponse){loseHumidityResponse=false;res.writeHead(503);res.end();return;}
        }
      } else if (req.method === 'POST' && path.pathname === '/v1/object-types') {
        const request = JSON.parse(payload);
        mutations++;
        body = { ...request, ref: ref('object-type', request.typeId), projection: { source: { resource: request.projection.dataset } } };
        types.set(request.typeId, body);
      } else if (req.method === 'GET' && path.pathname.startsWith('/v1/object-types/')) body = { publishedVersion: types.get(path.pathname.split('/').at(-1)) };
      else if (req.method === 'POST' && path.pathname === '/v1/objects:query') {
        const request = JSON.parse(payload);
        const dataset = datasets.find(d => d.typeId === request.type.id);
        assert.deepEqual(request.select, dataset.columns.map(c => c.name));
        body = { items: pack.records.get(dataset.key).map(row => ({ properties: Object.fromEntries(dataset.columns.map(column => [column.name, { type: column.type, value: column.name === 'is_example' ? true : changed && column.name === dataset.title ? 'Changed title' : row[column.name] }])) })), page: { nextCursor: null } };
      } else if (req.method === 'GET' && /^\/v1\/ontology-functions\/[^/]+$/.test(path.pathname)) {
        const found = functions.get(decodeURIComponent(path.pathname.split('/').at(-1)));
        if (!found) { res.writeHead(404); res.end(); return; }
        body = found.document;
      } else if (req.method === 'POST' && path.pathname === '/v1/ontology-functions') {
        const request = JSON.parse(payload);
        mutations++;
        functions.set(`ofn-${request.apiName}`, { document: { id: `ofn-${request.apiName}`, revision: 1, ...request }, versions: new Map() });
        body = functions.get(`ofn-${request.apiName}`).document;
      } else if (req.method === 'GET' && /^\/v1\/ontology-functions\/[^/]+\/versions\/[^/]+$/.test(path.pathname)) {
        const parts = path.pathname.split('/');
        const version = functions.get(decodeURIComponent(parts.at(-3)))?.versions.get(decodeURIComponent(parts.at(-1)));
        if (!version) { res.writeHead(404); res.end(); return; }
        body = version;
      } else if (req.method === 'POST' && /^\/v1\/ontology-functions\/[^/]+\/versions$/.test(path.pathname)) {
        const found = functions.get(decodeURIComponent(path.pathname.split('/').at(-2)));
        const request = JSON.parse(payload);
        assert.equal(req.headers['if-match'], `"${found.document.revision}"`);
        assert.ok(request.source.includes('returnLoan') && !('sourceFile' in request));
        mutations++;
        found.versions.set(request.version, request);
        body = request;
      } else if (req.method === 'GET' && path.pathname.startsWith('/v1/action-definitions/')) {
        const id = decodeURIComponent(path.pathname.split('/').at(-1));
        if (!actions.has(id)) { res.writeHead(404); res.end(); return; }
        body = actions.get(id);
      } else if (req.method === 'POST' && path.pathname === '/v1/action-definitions') {
        const request = JSON.parse(payload);
        mutations++;
        actions.set(request.actionId, request);
        body = request;
      } else { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
    } catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const options = { url: `http://127.0.0.1:${server.address().port}`, token: 'private-test-token', statePath: join(directory, 'receipt.json'), pollMs: 1, timeoutMs: 100, log() {} };
  await assert.rejects(loadSample(options), /HTTP 503/);
  await assert.rejects(loadSample(options), /HTTP 503/,'resposta perdida após adicionar humidity deve preservar passo pendente');
  const state = await loadSample(options);
  assert.equal(mutations, 13);
  assert.equal(types.get('example-unit').timeSeries[0].dataset.id,state.datasets.climate.dataset.id);
  assert.equal(types.get('example-unit').timeSeries[0].name,'humidity');
  assert.deepEqual(Object.values(state.datasets).map(d => d.objects), [3, 6, 3, 8]);
  const identities = value => Object.fromEntries(Object.entries(value.datasets).map(([key, { verifiedAt, ...identity }]) => [key, identity]));
  assert.deepEqual(identities(await loadSample(options)), identities(state), 'IDs, refs and object counts must survive resume');
  assert.equal(mutations, 13, 'resume must not recreate connectors, ingestions, types or humidity');
  const withActions = await loadSample({ ...options, withActions: true });
  assert.equal(mutations, 19, 'the Function (create + version) and the four Actions are published once');
  assert.ok(functions.get('ofn-exampleReturnLoan').versions.has('1.0.0') && withActions.functions['ofn-exampleReturnLoan'].version === '1.0.0');
  assert.ok(actions.has('example-mark-loan-returned') && withActions.actions['example-mark-loan-returned'].published);
  await loadSample({ ...options, withActions: true });
  assert.equal(mutations, 19, 'publishing the Functions and Actions again must not duplicate them');
  const preserved=structuredClone(types.get('example-unit').timeSeries[0]);
  types.get('example-unit').timeSeries[0].valueColumn='another_column';
  await assert.rejects(loadSample(options),/humidity mapping has changed/);
  assert.equal(mutations,19,'an existing series cannot be overwritten by the load');
  types.get('example-unit').timeSeries[0]=preserved;
  const saved = await readFile(options.statePath, 'utf8');
  assert.ok(!saved.includes('private-test-token'));
  scope.workspaceId = 'other-workspace';
  await assert.rejects(loadSample(options), /another sample version, identity, workspace or API/);
  assert.equal(mutations, 19);
  scope.workspaceId = 'ws-1'; changed = true;
  await assert.rejects(loadSample(options), /object properties differ/);
  assert.equal(mutations, 19);
  changed = false; partial = true;
  await assert.rejects(loadSample(options), /did not publish all expected rows/);
  partial = false;
  await t.test('installation loaded with previous package is updated by itself and the second load does not change anything (DAT-184)', async () => {
    // Simulate 8470: receipt of another version of the package, dataset/conector without image_release and type without the property.
    const { readFile: read, writeFile } = await import('node:fs/promises');
    const old = JSON.parse(await read(options.statePath, 'utf8'));
    old.digest = 'older-package-digest';
    await writeFile(options.statePath, JSON.stringify(old));
    const legacy = connectors[1];
    legacy.file = { ...legacy.file, columns: legacy.file.columns.filter(rule => rule.column.name !== 'image_release') };
    const type = types.get('example-collection-item');
    type.properties = type.properties.filter(property => property.column.name !== 'image_release');
    const before = mutations;
    const updated = await loadSample({ ...options, withActions: true });
    assert.equal(mutations - before, 4, 'connector into the same table, upload, evolve decision and one new type version');
    const successor = connectors.at(-1);
    assert.equal(successor.destination.mode, 'replace', 'append would duplicate the keys of the loaded rows');
    assert.equal(successor.schemaDrift, 'nullable_addition');
    assert.ok(type.ref.version === 'v1' && types.get('example-collection-item').ref.version === 'v2');
    assert.ok(types.get('example-collection-item').properties.some(property => property.column.name === 'image_release'));
    assert.equal(updated.datasets.collection.generation, 2);
    assert.equal(updated.datasets.collection.upgrade, undefined);
    assert.equal(updated.previousDigests[0], 'older-package-digest');
    const after = mutations;
    const again = await loadSample({ ...options, withActions: true });
    assert.equal(mutations, after, 'a second load changes nothing');
    assert.deepEqual(identities(again), identities(updated));
  });
});

test('refuses protected targets and token absent before any mutation', async () => {
  for (const url of ['http://127.0.0.1:8470', 'http://localhost:8480/api', 'http://user:password@localhost:8499', 'http://remote.test:8499']) assert.throws(() => targetUrl(url));
  assert.equal(targetUrl('http://127.0.0.1:8470/api', { allowInstallation: true }), 'http://127.0.0.1:8470/api');
  await assert.rejects(loadSample({ url: 'http://127.0.0.1:8499', statePath: '.local/unused' }), /DATACUBE_TOKEN/);
});

test('Example action "Mark loan returned" fulfills the v1 contract and points to the Loan type of the package (DAT-150)', async () => {
  const schema = JSON.parse(await readFile(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(schema, 'sample');
  const request = JSON.parse(await readFile(new URL('./actions/mark-loan-returned.json', import.meta.url), 'utf8'));
  const validate = ajv.compile({ $ref: 'sample#/$defs/RulesActionDefinitionRequest' });
  assert.ok(validate(request), JSON.stringify(validate.errors));
  const loan = datasets.find(dataset => dataset.key === 'loans');
  assert.ok(request.parameters.every(parameter => parameter.typeId === loan.typeId));
  assert.ok(loan.operational.some(property => property.column.name === 'loan_status'));
  assert.equal(request.rules[0].properties.loan_status.static.value, 'Returned');
});

test('Example action "Grant image release" (DAT-133) fulfills the v1 contract and changes only image_release of Collection item', async () => {
  const schema = JSON.parse(await readFile(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(schema, 'sample');
  const request = JSON.parse(await readFile(new URL('./actions/grant-image-release.json', import.meta.url), 'utf8'));
  assert.ok(ajv.compile({ $ref: 'sample#/$defs/RulesActionDefinitionRequest' })(request));
  const item = datasets.find(dataset => dataset.key === 'collection');
  assert.ok(request.parameters.every(parameter => parameter.typeId === item.typeId));
  assert.deepEqual(Object.keys(request.rules[0].properties), ['image_release_decision']);
  assert.ok(item.operational.some(property => property.column.name === 'image_release_decision'));
});

test('all Example Action only writes on operating property (the server refuses the source) and fulfills the v1 (DAT-155) contract', async () => {
  const schema = JSON.parse(await readFile(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(schema, 'sample');
  const validate = ajv.compile({ $ref: 'sample#/$defs/RulesActionDefinitionRequest' });
  const functionIds = new Set();
  for (const name of (await readdir(new URL('./functions/', import.meta.url))).filter(file => file.endsWith('.json'))) functionIds.add(`ofn-${JSON.parse(await readFile(new URL(`./functions/${name}`, import.meta.url), 'utf8')).create.apiName}`);
  for (const name of (await readdir(new URL('./actions/', import.meta.url))).filter(file => file.endsWith('.json'))) {
    const request = JSON.parse(await readFile(new URL(`./actions/${name}`, import.meta.url), 'utf8'));
    assert.ok(validate(request), `${name}: ${JSON.stringify(validate.errors)}`);
    for (const rule of request.rules) {
      if (rule.kind === 'function') { assert.ok(functionIds.has(rule.functionId), `${name}: Function inexistente no pacote`); continue; }
      const parameter = request.parameters.find(candidate => candidate.name === rule.target);
      const dataset = datasets.find(candidate => candidate.typeId === parameter.typeId);
      for (const property of Object.keys(rule.properties)) assert.ok(dataset.operational?.some(extra => extra.column.name === property), `${name}: ${property} is not operational`);
    }
  }
});

test('Example function fulfills the v1 contract and returns the loan change list (DAT-155)', async () => {
  const schema = JSON.parse(await readFile(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(schema, 'sample');
  const { create, version: { sourceFile, ...version } } = JSON.parse(await readFile(new URL('./functions/example-return-loan.json', import.meta.url), 'utf8'));
  version.source = await readFile(new URL(`./functions/${sourceFile}`, import.meta.url), 'utf8');
  assert.ok(ajv.compile({ $ref: 'sample#/$defs/OntologyFunctionCreate' })(create), 'create');
  assert.ok(ajv.compile({ $ref: 'sample#/$defs/OntologyFunctionVersionRequest' })(version), 'version');
  assert.equal(version.output.type, 'ontologyEdits');
  assert.equal(version.parameters[0].objectType, datasets.find(dataset => dataset.key === 'loans').typeId);
  const js = version.source.replace(/interface[^}]*}/, '').replace('export function returnLoan(loan: LoanObject)', 'function returnLoan(loan)');
  const returnLoan = new Function(`${js}; return returnLoan;`)();
  assert.deepEqual(returnLoan({ objectId: 'example-loan:EX-L001', properties: {} }), [{ op: 'modifyObject', typeId: 'example-loan', objectId: 'example-loan:EX-L001', properties: { loan_status: { type: 'string', value: 'Returned' } } }]);
});

test('climate readings have seen type of object connected to the unit, with the Action "Propose inspection" for automation (DAT-155)', async () => {
  const climate = datasets.find(dataset => dataset.key === 'climate');
  assert.equal(climate.typeId, 'example-climate-reading');
  const unitType = { tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'example-unit', version: 'v1' };
  const request = objectTypeRequest(climate, { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd', version: 'v1' }, { units: unitType });
  assert.deepEqual(request.relations.map(relation => [relation.name, relation.sourceProperty, relation.targetType.id, relation.cardinality]), [['unit', 'unit_id', 'example-unit', 'one']]);
  assert.equal(request.relations[0].targetType.version, 'current');
  assert.ok(request.properties.some(property => property.owner === 'operational' && property.column.name === 'inspection_status' && property.column.nullable));
  const action = JSON.parse(await readFile(new URL('./actions/propose-inspection.json', import.meta.url), 'utf8'));
  assert.equal(action.parameters[0].typeId, climate.typeId);
  assert.ok(climate.columns.some(column => column.name === 'relative_humidity' && column.type === 'decimal'));
});

test('failures show server message without token or free text (DAT-184)', async () => {
  const problem = new Response(JSON.stringify({ code: 'invalid_schema', status: 400, details: [{ field: 'body.properties', reason: 'invalid' }, { field: 'Bearer private-test-token', reason: 'x' }] }), { status: 400 });
  const text = await serverReason(problem, 'private-test-token');
  assert.match(text, /invalid_schema; body\.properties invalid/);
  assert.ok(!text.includes('private-test-token'));
  assert.equal(await serverReason(new Response('private-server-detail', { status: 503 }), 'private-test-token'), '');
});
