// Only public HTTP APIs. In SQL, containers, larges or embedded identity.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { datasets, packageId, connectorRequest, objectTypeRequest, humiditySeries } from './manifest.mjs';

// Reads the server's problem document (code, title, field/reason pairs) so a refusal explains itself. Plain-text bodies and anything that looks like a secret are never echoed.
export async function serverReason(response, token) {
  try {
    const body = JSON.parse(await response.text());
    const parts = [body.code, body.title, body.detail ?? body.message, ...(Array.isArray(body.details) ? body.details.map(item => [item?.field, item?.reason].filter(value => typeof value === 'string').join(' ')) : [])].filter(value => typeof value === 'string' && value);
    let text = parts.join('; ');
    if (token) text = text.split(token).join('[hidden]');
    return text.replace(/bearer\s+\S+/gi, '[hidden]').replace(/[A-Za-z0-9_\-.]{32,}/g, '[hidden]').slice(0, 300);
  } catch { return ''; }
}

const directory = fileURLToPath(new URL('.', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error(message); };
const normalized = (column, value) => {
  if (column.type === 'boolean') return value === true || value === 'true';
  if (column.type === 'double') return Number(value);
  if (column.type === 'decimal') return String(value).replace(/(\.[0-9]*?)0+$/, '$1').replace(/\.$/, '');
  if (column.type === 'timestamp') return new Date(value).toISOString();
  return String(value);
};

export async function checkPackage() {
  const files = new Map();
  const records = new Map();
  for (const dataset of datasets) {
    const bytes = await readFile(resolve(directory, dataset.file));
    const [header, ...lines] = bytes.toString('utf8').trimEnd().split(/\r?\n/);
    if (header !== dataset.columns.map(c => c.name).join(',') || lines.length !== dataset.rows) fail(`Invalid sample file: ${dataset.file}`);
    const keys = new Set();
    const rows = lines.map(line => {
      const values = line.split(','); // This package is intended to contain no quoted fields.
      if (values.length !== dataset.columns.length) fail(`Invalid sample row: ${dataset.file}`);
      const row = Object.fromEntries(dataset.columns.map((c, i) => [c.name, values[i]]));
      if (!row[dataset.primaryKey] || keys.has(row[dataset.primaryKey]) || row.is_example !== 'true' || row.sample_label !== 'Fictional foundation sample') fail(`Invalid sample identity: ${dataset.file}`);
      keys.add(row[dataset.primaryKey]);
      for (const column of dataset.columns) {
        const value = row[column.name];
        if (!value || (['double', 'decimal', 'integer'].includes(column.type) && !Number.isFinite(Number(value))) || (['date', 'timestamp'].includes(column.type) && !Number.isFinite(Date.parse(value)))) fail(`Invalid sample value: ${dataset.file}`);
      }
      return row;
    });
    files.set(dataset.key, bytes);
    records.set(dataset.key, rows);
  }
  const units = new Set(records.get('units').map(row => row.unit_id));
  const items = new Set(records.get('collection').map(row => row.item_id));
  for (const key of ['collection', 'loans', 'climate']) for (const row of records.get(key)) {
    if (!units.has(row.unit_id) || (key === 'loans' && !items.has(row.item_id))) fail(`Broken sample reference: ${key}`);
  }
  return { files, records, digest: hash(Buffer.concat([...files.values()])) };
}

export function targetUrl(input, { allowInstallation = false } = {}) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (!allowInstallation && ['8470', '8480'].includes(url.port))) fail('Choose an isolated API URL. Ports 8470 and 8480 are protected; pass --allow-installation to load into the installation on purpose.');
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail('Use HTTPS outside localhost.');
  return url.href.replace(/\/$/, '');
}

export async function loadSample({ url, token, statePath, allowInstallation = false, withActions = false, timeoutMs = 180_000, pollMs = 1000, log = console.log }) {
  const base = targetUrl(url, { allowInstallation });
  if (!token || /[\r\n]/.test(token)) fail('Set DATACUBE_TOKEN to an authenticated API token.');
  if (!statePath) fail('Choose a private receipt path with --state. Reuse it when resuming.');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) fail('Timeout must be between 1 and 600000 milliseconds.');
  const pack = await checkPackage();
  const request = async (method, path, body, idempotencyKey, extraHeaders = {}) => {
    let response;
    try {
      response = await fetch(`${base}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }), ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}), ...extraHeaders },
        ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }),
      });
    } catch { fail('The sample API request could not be completed. Reuse the receipt to resume.'); }
    // Never echo server bodies, redirects or tokens into logs.
    if (!response.ok) { const reason = await serverReason(response, token); fail(`The sample API refused a ${method} ${path.split('?')[0]} request (HTTP ${response.status}${reason ? `: ${reason}` : ''}). No permissions were changed.`); }
    try { return await response.json(); } catch { fail('The API returned an invalid sample response.'); }
  };
  const exists = async path => {
    try {
      const response = await fetch(`${base}${path}`, { redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${token}` } });
      if (response.status === 404) { await response.body?.cancel(); return null; }
      if (!response.ok) { const reason = await serverReason(response, token); fail(`The sample API refused a GET ${path} request (HTTP ${response.status}${reason ? `: ${reason}` : ''}).`); }
      return await response.json();
    } catch (error) { if (/refused a GET/.test(error.message)) throw error; fail('The sample API request could not be completed. Reuse the receipt to resume.'); }
  };
  const { principal } = await request('GET', '/v1/session');
  const scope = { tenantId: principal.tenantId, workspaceId: principal.workspaceId, subjectId: principal.subjectId };
  let state;
  try { state = JSON.parse(await readFile(statePath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') fail('The receipt is invalid. Preserve it and check its contents locally.'); }
  if (state && (state.package !== packageId || state.url !== base || JSON.stringify(state.scope) !== JSON.stringify(scope))) fail('The receipt belongs to another sample version, identity, workspace or API.');
  // Same package, same identity and API, different contents: an older version of the package was loaded. Plan an update (additive only) instead of refusing.
  if (state && state.digest !== pack.digest) { log('Receipt from an earlier version of the package: updating the loaded installation.'); state.previousDigests = [...(state.previousDigests ?? []), state.digest]; state.digest = pack.digest; }
  state ??= { package: packageId, digest: pack.digest, url: base, scope, runId: randomUUID(), datasets: {} };
  const save = async () => {
    await mkdir(dirname(resolve(statePath)), { recursive: true });
    await writeFile(`${statePath}.tmp`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(`${statePath}.tmp`, statePath);
  };
  await save(); // Save the idempotency namespace before the first mutation.
  const key = (dataset, step) => `sample-${hash(`${state.runId}:${dataset.key}:${step}`)}`;
  const until = async (read, ready, message) => {
    const deadline = Date.now() + timeoutMs;
    do {
      const value = await read();
      if (ready(value)) return value;
      if (Date.now() >= deadline) break;
      await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    } while (Date.now() < deadline);
    fail(message);
  };
  // A loaded dataset that lacks columns of the newer package: the owner's path is a second connector into the SAME table in replace mode (append would duplicate the keys: dedupeKeys only apply inside one file) with the columns the dataset has today,
  // whose upload shows the new columns as additive drift; the decision is `evolve` (same dataset, schema 1.0 -> 1.1, a new snapshot; older snapshots stay in the history). The receipt keeps the progress in `upgrade`.
  const evolveDataset = async (dataset, receipt) => {
    const current = await request('GET', `/v1/connectors/${encodeURIComponent(receipt.connector)}`);
    const have = new Map((current.file?.columns ?? []).map(rule => [rule.column.name, rule.column]));
    const missing = dataset.columns.filter(column => !have.has(column.name));
    if (!missing.length) return;
    if (!receipt.upgrade) {
      if (missing.some(column => column.nullable === false)) fail(`Sample ${dataset.key}: the package adds the required column ${missing.find(column => column.nullable === false).name}; a loaded dataset only accepts new optional columns.`);
      if (dataset.columns.some(column => have.has(column.name) && have.get(column.name).type !== column.type)) fail(`Sample ${dataset.key}: a loaded column changed type. Nothing was overwritten.`);
      if (!current.destination) fail(`Sample ${dataset.key}: the loaded connector has no table destination to extend.`);
    }
    const up = receipt.upgrade ??= { generation: (receipt.generation ?? 1) + 1 };
    await save();
    const step = name => key(dataset, `upgrade-${up.generation}-${name}`);
    log(`Updating ${dataset.key}: new column ${missing.map(column => column.name).join(', ')}.`);
    if (!up.connector) {
      const base = connectorRequest(dataset);
      const { catalog, schema, table } = current.destination;
      up.connector = (await request('POST', '/v1/connectors', {
        ...base, name: `${base.name} (update ${up.generation})`, schemaDrift: 'nullable_addition',
        destination: { catalog, schema, table, mode: 'replace' },
        file: { ...base.file, columns: base.file.columns.filter(rule => have.has(rule.column.name)) },
      }, step('connector'))).ref.id;
      await save();
    }
    if (!up.ingestion) {
      up.ingestion = (await request('POST', `/v1/ingestions?connector=${encodeURIComponent(up.connector)}&name=${encodeURIComponent(dataset.file)}`, pack.files.get(dataset.key), step('upload'))).ref.id;
      await save();
    }
    const receiptPath = `/v1/ingestions/${encodeURIComponent(up.ingestion)}`;
    const watch = async waitingForDecision => until(() => request('GET', receiptPath), result => {
      if (['failed', 'rejected', 'discarded'].includes(result.state)) fail(`Sample ${dataset.key} update was not published. Inspect its receipt in Catalog.`);
      return ['published', 'duplicate'].includes(result.state) || (waitingForDecision && result.state === 'drift_pending');
    }, `Sample ${dataset.key} update is still processing. Check the ingestion worker, then resume with the same receipt.`);
    let settled = await watch(!up.decided);
    if (settled.state === 'drift_pending') {
      await request('POST', `${receiptPath}/drift-decision`, { decision: 'evolve' }, step('evolve'));
      up.decided = true;
      await save();
      settled = await watch(false);
    }
    receipt.connector = up.connector;
    receipt.ingestion = up.ingestion;
    receipt.generation = up.generation;
    delete receipt.upgrade;
    await save();
  };
  async function finishHumidityUpgrade(receipt){
    const pending=receipt.humidityUpgrade;if(!pending)return;
    const upgraded=await request('POST','/v1/object-types/example-unit/versions',pending.body,key(datasets.find(item=>item.key==='units'),'type-humidity'),{'if-match':`"${pending.revision}"`});
    receipt.type=upgraded.ref;delete receipt.humidityUpgrade;await save();
  }
  for (const dataset of datasets) {
    const receipt = state.datasets[dataset.key] ??= {};
    if (receipt.connector) await evolveDataset(dataset, receipt);
    if (!receipt.connector) {
      receipt.connector = (await request('POST', '/v1/connectors', connectorRequest(dataset), key(dataset, 'connector'))).ref.id;
      await save();
    }
    if (!receipt.ingestion) {
      const uploaded = await request('POST', `/v1/ingestions?connector=${encodeURIComponent(receipt.connector)}&name=${encodeURIComponent(dataset.file)}`, pack.files.get(dataset.key), key(dataset, 'upload'));
      receipt.ingestion = uploaded.ref.id;
      await save();
    }
    const published = await until(
      () => request('GET', `/v1/ingestions/${encodeURIComponent(receipt.ingestion)}`),
      result => {
        if (['failed', 'rejected', 'discarded', 'drift_pending'].includes(result.state)) fail(`Sample ${dataset.key} was not published. Inspect its receipt in Catalog.`);
        return ['published', 'duplicate'].includes(result.state);
      },
      `Sample ${dataset.key} is still processing. Check the ingestion worker, then resume with the same receipt.`,
    );
    if (published.rows.accepted !== dataset.rows || published.rows.quarantined !== 0 || !published.snapshot || published.dataset.tenantId !== scope.tenantId || published.dataset.workspaceId !== scope.workspaceId) fail(`Sample ${dataset.key} did not publish all expected rows in this workspace.`);
    receipt.dataset = published.dataset;
    await save();
    if (dataset.typeId) {
      if(dataset.key==='units')await finishHumidityUpgrade(receipt);
      if (!receipt.type) {
        const created = await request('POST', '/v1/object-types', objectTypeRequest(dataset, published.dataset, Object.fromEntries(Object.entries(state.datasets).filter(([, done]) => done.type).map(([name, done]) => [name, done.type]))), key(dataset, 'type'));
        receipt.type = created.ref;
        await save();
      }
      const typePath = `/v1/object-types/${encodeURIComponent(dataset.typeId)}`;
      const targets = Object.fromEntries(Object.entries(state.datasets).filter(([, done]) => done.type).map(([name, done]) => [name, done.type]));
      // A receipt from an older package: the type lacks properties of the newer one (new columns, the operational ones the example Actions write). Publish a new version that adds them (nothing is removed).
      const before = (await request('GET', typePath)).publishedVersion;
      if (before.ref.version === receipt.type.version && objectTypeRequest(dataset, published.dataset, targets).properties.some(wanted => !before.properties?.some(property => property.column.name === wanted.column.name))) {
        const upgraded = await request('POST', `${typePath}/versions`, objectTypeRequest(dataset, published.dataset, targets), key(dataset, 'type-operational'), { 'if-match': `"${before.ref.version.slice(1)}"` });
        receipt.type = upgraded.ref;
        await save();
      }
      const head = (await request('GET', typePath)).publishedVersion;
      if (head.ref.version !== receipt.type.version || head.projection.source.resource.id !== published.dataset.id) fail(`Sample type ${dataset.typeId} has changed. No existing type was overwritten.`);
      const result = await until(() => request('POST', '/v1/objects:query', {
        type: receipt.type, filters: [], select: dataset.columns.map(c => c.name),
        orderBy: [{ property: dataset.primaryKey, direction: 'asc' }], cursor: null, limit: 100,
      }), page => page.items.length >= dataset.rows && page.items.every(object => dataset.columns.every(column => object.properties[column.name] && object.properties[column.name].type !== 'null')), `Sample ${dataset.key} is waiting for ontology projection. Resume with the same receipt.`);
      const expected = pack.records.get(dataset.key).map(row => row[dataset.primaryKey]).sort();
      const actual = result.items.map(object => object.properties[dataset.primaryKey]?.value).sort();
      if (result.page?.nextCursor || JSON.stringify(actual) !== JSON.stringify(expected) || result.items.some(object => object.properties.is_example?.value !== true || object.properties.sample_label?.value !== 'Fictional foundation sample')) fail(`Sample ${dataset.key} objects from not match the published package.`);
      const rows = new Map(pack.records.get(dataset.key).map(row => [row[dataset.primaryKey], row]));
      for (const object of result.items) {
        const row = rows.get(object.properties[dataset.primaryKey].value);
        for (const column of dataset.columns) {
          const value = object.properties[column.name];
          if (!value || value.type !== column.type || normalized(column, value.value) !== normalized(column, row[column.name])) fail(`Sample ${dataset.key} object properties differ from the package. No values were overwritten.`);
        }
      }
      receipt.objects = result.items.length;
    }
    receipt.verifiedAt = new Date().toISOString();
    await save();
    log(`Verified ${dataset.key}: ${dataset.rows} rows${dataset.typeId ? `, ${receipt.objects} objects` : ''}.`);
  }
  // Create the climate source before adding the Unit series. A separate change checks
  // the receipt and revision so subsequent loads cannot duplicate or replace the mapping.
  const unit=state.datasets.units,climate=state.datasets.climate;
  const unitPath='/v1/object-types/example-unit',before=(await request('GET',unitPath)).publishedVersion;
  if(before.ref.version!==unit.type.version)fail('Sample type example-unit has changed. No existing type was overwritten.');
  const wanted=humiditySeries(climate.dataset),existing=before.timeSeries?.find(item=>item.name==='humidity');
  if(existing){
    const mapping=item=>({seriesIdProperty:item.seriesIdProperty,dataset:item.dataset,seriesIdColumn:item.seriesIdColumn,timestampColumn:item.timestampColumn,valueColumn:item.valueColumn,valueType:item.valueType});
    if(JSON.stringify(mapping(existing))!==JSON.stringify(mapping(wanted)))fail('Sample humidity mapping has changed. No existing series was overwritten.');
  }else{
    const dataset=datasets.find(item=>item.key==='units');
    const body=objectTypeRequest(dataset,unit.dataset);
    // A version saved by a person shall not be reduced to the manifest.
    const expectedNames=body.properties.map(p=>p.column.name).sort();
    if(JSON.stringify(before.properties.map(p=>p.column.name).sort())!==JSON.stringify(expectedNames))fail('Sample type example-unit has changed. No properties were removed.');
    body.timeSeries=[...(before.timeSeries??[]),wanted];
    unit.humidityUpgrade={body,revision:before.ref.version.slice(1)};await save();
    await finishHumidityUpgrade(unit);
  }
  log('Verified humidity: example-unit reads the fictional climate dataset.');
  // Optional step (DAT-153, DAT-155): publish the example Functions, then the example Actions. Needs the types from the load above; safe to repeat (receipt + a check on the server).
  if (withActions) {
    state.functions ??= {};
    for (const file of (await readdir(resolve(directory, 'functions'))).filter(name => name.endsWith('.json')).sort()) {
      const { create, version: { sourceFile, ...version } } = JSON.parse(await readFile(resolve(directory, 'functions', file), 'utf8'));
      const id = `ofn-${create.apiName}`;
      if (state.functions[id]?.version === version.version) { log(`Function ${create.apiName}: already published (receipt).`); continue; }
      const path = `/v1/ontology-functions/${encodeURIComponent(id)}`;
      let current = await exists(path);
      if (!current) current = await request('POST', '/v1/ontology-functions', create, `sample-function-${hash(`${state.runId}:${id}`)}`);
      if (!await exists(`${path}/versions/${encodeURIComponent(version.version)}`)) {
        version.source = await readFile(resolve(directory, 'functions', sourceFile), 'utf8');
        await request('POST', `${path}/versions`, version, `sample-function-version-${hash(`${state.runId}:${id}:${version.version}`)}`, { 'if-match': `"${current.revision}"` });
      }
      state.functions[id] = { version: version.version, publishedAt: new Date().toISOString() };
      await save();
      log(`Published function ${create.apiName} v${version.version}.`);
    }
    state.actions ??= {};
    for (const file of (await readdir(resolve(directory, 'actions'))).filter(name => name.endsWith('.json')).sort()) {
      const definition = JSON.parse(await readFile(resolve(directory, 'actions', file), 'utf8'));
      if (state.actions[definition.actionId]?.published) { log(`Action ${definition.actionId}: already published (receipt).`); continue; }
      if (!await exists(`/v1/action-definitions/${encodeURIComponent(definition.actionId)}`)) {
        await request('POST', '/v1/action-definitions', definition, `sample-action-${hash(`${state.runId}:${definition.actionId}`)}`);
      }
      state.actions[definition.actionId] = { published: true, publishedAt: new Date().toISOString() };
      await save();
      log(`Published action ${definition.actionId}.`);
    }
  }
  return state;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check') { await checkPackage(); console.log('Foundation sample: 4 files, 20 rows, references valid.'); return; }
  const withActions = args.includes('--with-actions');
  const rest = args.filter(arg => arg !== '--with-actions');
  const allowInstallation = rest.length === 5 && rest[4] === '--allow-installation';
  if ((rest.length !== 4 && !allowInstallation) || rest[0] !== '--url' || rest[2] !== '--state') fail('Usage: node examples/foundation/load.mjs --check | --url API_URL --state .local/foundation-receipt.json [--allow-installation] [--with-actions]');
  await loadSample({ url: rest[1], statePath: rest[3], token: process.env.DATACUBE_TOKEN, allowInstallation, withActions });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error(error.message); process.exitCode = 1; });
