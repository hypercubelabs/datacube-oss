import { createHash } from 'node:crypto';
import { posix } from 'node:path';

export const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']);
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
export const serialize = value => JSON.stringify(canonical(value), null, 2) + '\n';
export const digest = value => 'sha256:' + createHash('sha256').update(serialize(value)).digest('hex');
export const capabilityId = operation => `api:${operation}`;
export const routeKey = item => `${item.method.toUpperCase()} ${item.path}`;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

/** Resolve references only in local documents supplied by the caller. Never fetch URLs. */
export function contracts(documents, entry = 'openapi.json') {
  function resolve(ref, base) {
    const [file, fragment = ''] = ref.split('#');
    requireValue(!/^[a-z]+:/i.test(file), `Remote references are not allowed: ${ref}`);
    const name = file ? posix.normalize(posix.join(posix.dirname(base), file)) : base;
    requireValue(!name.startsWith('../') && documents[name], `Missing schema: ${name}`);
    let value = documents[name];
    requireValue(!fragment || fragment.startsWith('/'), `Invalid reference: ${ref}`);
    for (const key of fragment.split('/').slice(1)) value = value?.[decodeURIComponent(key).replaceAll('~1', '/').replaceAll('~0', '~')];
    requireValue(value !== undefined, `Missing schema: ${name}#${fragment}`);
    return { value, base: name, ref: `${name}#${fragment}` };
  }
  function dereference(value, base = entry, seen = new Set()) {
    if (!value?.$ref) return { value, base };
    const target = resolve(value.$ref, base);
    requireValue(!seen.has(target.ref), `Circular component reference: ${target.ref}`);
    return dereference(target.value, target.base, new Set([...seen, target.ref]));
  }
  function check(value, base = entry, visited = new Set()) {
    if (!value || typeof value !== 'object') return;
    if (value.$ref) {
      const target = resolve(value.$ref, base);
      if (!visited.has(target.ref)) {
        visited.add(target.ref);
        check(target.value, target.base, visited);
      }
    }
    for (const [key, child] of Object.entries(value)) if (key !== '$ref') check(child, base, visited);
  }
  // Qualify every schema reference with its base document, including local references.
  function schema(value, base) {
    requireValue(typeof value === 'boolean' || (value && typeof value === 'object'), 'Missing schema for content or parameter');
    check(value, base);
    function qualify(node) {
      if (Array.isArray(node)) return node.map(qualify);
      if (!node || typeof node !== 'object') return node;
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, key === '$ref' ? resolve(child, base).ref : qualify(child)]));
    }
    return qualify(value);
  }
  return { resolve, dereference, check, schema };
}

export function buildInventory(documents) {
  const api = documents['openapi.json'];
  const refs = contracts(documents);
  const operations = [], ids = new Set();
  function content(value = {}, base) {
    return Object.fromEntries(Object.entries(value).map(([media, spec]) => [media, refs.schema(spec.schema, base)]));
  }
  for (const [path, pathItem] of Object.entries(api.paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!methods.has(method)) continue;
      requireValue(typeof operation.operationId === 'string' && operation.operationId.length, `Missing operationId: ${method} ${path}`);
      const id = capabilityId(operation.operationId);
      requireValue(!ids.has(id), `Duplicate ID: ${id}`); ids.add(id);
      const parameters = new Map();
      for (const raw of [...pathItem.parameters ?? [], ...operation.parameters ?? []]) {
        const { value, base } = refs.dereference(raw);
        const parameter = { name: value.name, in: value.in, required: value.required === true,
          ...(value.schema !== undefined ? { schema: refs.schema(value.schema, base) } : { content: content(value.content, base) }) };
        requireValue(parameter.schema !== undefined || Object.keys(parameter.content).length, `Missing schema for parameter ${value.name}`);
        parameters.set(`${value.in}:${value.name}`, parameter);
      }
      const body = operation.requestBody ? refs.dereference(operation.requestBody) : null;
      const output = Object.fromEntries(Object.entries(operation.responses ?? {}).map(([status, raw]) => {
        const { value, base } = refs.dereference(raw);
        return [status, { content: content(value.content, base), noBody: !value.content }];
      }));
      requireValue(Object.keys(output).some(status => /^2\d\d$/.test(status)), `Missing output schema for a successful response: ${id}`);
      operations.push({ id, operation: operation.operationId, method: method.toUpperCase(), path,
        owner: operation['x-owner'] ?? 'unspecified',
        input: { parameters: [...parameters.values()].sort((a, b) => `${a.in}:${a.name}` < `${b.in}:${b.name}` ? -1 : `${a.in}:${a.name}` > `${b.in}:${b.name}` ? 1 : 0),
          body: body ? { required: body.value.required === true, content: content(body.value.content, body.base) } : null }, output });
    }
  }
  return { formatVersion: 1, schemaBase: 'contracts/v1/', operations: operations.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
}

function unique(items, key, label) {
  const map = new Map();
  for (const item of items) { const id = key(item); requireValue(!map.has(id), `Duplicate ID in ${label}: ${id}`); map.set(id, item); }
  return map;
}

export function buildCatalog(inventory, overlay, pilot, source) {
  const operations = unique(inventory.operations, x => x.id, 'inventory');
  const entries = unique(overlay.entries, x => x.id, 'overlay');
  const eligible = unique(pilot.eligible, x => capabilityId(x.operation), 'pilot');
  requireValue(eligible.size === pilot.denominator, 'Fixed pilot denominator has changed');
  const capabilities = [];
  for (const [id, entry] of entries) {
    requireValue(operations.has(id), `Overlay entry has no matching operation: ${id}`);
    requireValue(eligible.has(id), `Overlay entry is outside the pilot: ${id}`);
  }
  for (const [id, reviewed] of eligible) {
    const operation = operations.get(id), entry = entries.get(id);
    requireValue(operation && routeKey(operation) === routeKey(reviewed), `Missing or changed eligible operation: ${id}`);
    requireValue(entry, `Missing manifest entry: ${id}`);
    const bindings = reviewed.schemas;
    requireValue(bindings, `Missing reviewed schema bindings: ${id}`);
    const inputRef = operation.input.body?.content['application/json']?.$ref ?? null;
    requireValue(inputRef === bindings.input, `Missing or changed input schema: ${id}`);
    requireValue(Object.entries(operation.output).some(([status, value]) => /^2\d\d$/.test(status)
      && value.content['application/json']?.$ref === bindings.output), `Missing or changed output schema: ${id}`);
    for (const field of ['permission', 'dataClassification', 'risk', 'approval', 'idempotency', 'cancellation', 'retry', 'examples', 'mode']) {
      requireValue(entry[field] !== undefined, `Missing overlay field: ${id}.${field}`);
    }
    requireValue(Array.isArray(entry.examples) && entry.examples.length > 0, `Missing examples: ${id}`);
    requireValue(['read', 'proposal-only'].includes(entry.mode), `Invalid mode: ${id}`);
    requireValue(entry.mode === reviewed.mode, `Mode differs from the reviewed pilot mode: ${id}`);
    requireValue(entry.permission.authority?.length && entry.permission.evidence?.length, `Missing permission authority or evidence: ${id}`);
    requireValue(['confidential', 'restricted'].includes(entry.dataClassification.level), `Invalid data classification: ${id}`);
    requireValue(['low', 'medium', 'high'].includes(entry.risk.level) && entry.risk.reason?.length, `Invalid risk level or missing risk rationale: ${id}`);
    requireValue(entry.executionEnabled === false, `Execution must remain disabled in the catalog: ${id}`);
    if (entry.mode === 'proposal-only') {
      requireValue(entry.approval.required === true && entry.approval.actor === 'human'
        && entry.approval.bindings?.includes('inputDigest') && entry.approval.bindings?.includes('previewDigest'), `Missing required human approval or digest bindings: ${id}`);
      requireValue(entry.retry.automatic === false, `Automatic retries must be disabled for writes: ${id}`);
    }
    // Tess tools (DAT-176) require a name, argument schema, handler, version and migration.
    // Keep executionEnabled false here. Each workspace configures its own connection.
    const tool = entry.tool;
    requireValue(tool && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tool.name) && tool.description?.length && tool.parameters?.type === 'object' && Number.isInteger(tool.maxCalls) && tool.maxCalls > 0, `Invalid tool definition: ${id}`);
    requireValue(entry.handler?.id?.length && Number.isInteger(entry.handler.version) && entry.version === entry.handler.version && entry.compatibleVersions?.includes(entry.version), `Invalid handler or incompatible version: ${id}`);
    requireValue(/^tess\/[0-9]{4}_[a-z0-9_]+\.sql$/.test(entry.requires?.migration ?? ''), `Missing or invalid required migration path: ${id}`);
    requireValue(entry.mode === 'read' || tool.parameters.additionalProperties === false, `Proposal schema must disallow additional properties: ${id}`);
    capabilities.push({ ...operation, policy: entry });
  }
  requireValue(new Set(capabilities.map(item => item.policy.tool.name)).size === capabilities.length, 'Duplicate tool name');
  capabilities.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const payload = { formatVersion: 1, schemaBase: inventory.schemaBase, source, pilot: { id: pilot.id, denominator: pilot.denominator }, capabilities };
  return { ...payload, version: { sourceDigest: source.sourceDigest, digest: digest(payload) } };
}

/** Cross-check all routes in the reviewed modules, including explicit exclusions. */
export function validateHandlers(inventory, catalog, pilot, handlers) {
  const operations = unique(inventory.operations, routeKey, 'operations');
  const actual = unique(handlers, routeKey, 'handlers');
  const manifest = unique(catalog.capabilities, routeKey, 'manifest');
  const eligible = unique(pilot.eligible, routeKey, 'eligible operations');
  const excluded = unique(pilot.exclusions, routeKey, 'exclusions');
  requireValue(eligible.size === pilot.denominator, 'Fixed pilot denominator has changed');
  for (const [key, item] of excluded) {
    requireValue(!eligible.has(key), `Eligible route cannot also be excluded: ${key}`);
    requireValue(item.reason?.length && item.owner?.length, `Exclusion lacks a reason or owner: ${key}`);
    requireValue(operations.get(key)?.operation === item.operation, `Exclusion has no matching operation: ${key}`);
    requireValue(actual.has(key), `Excluded route has no registered handler: ${key}`);
  }
  for (const [key, handler] of actual) {
    requireValue(typeof handler.handler === 'function', `Missing handler function: ${key}`);
    requireValue(operations.has(key), `Handler has no matching operation: ${key}`);
    requireValue(eligible.has(key) || excluded.has(key), `Handler has no manifest entry or exclusion: ${key}`);
    if (eligible.has(key)) requireValue(manifest.has(key), `Handler has no manifest entry: ${key}`);
  }
  for (const [key, item] of eligible) {
    requireValue(operations.get(key)?.operation === item.operation, `Missing eligible operation: ${key}`);
    requireValue(manifest.has(key), `Missing manifest entry: ${key}`);
    requireValue(actual.has(key), `Missing registered handler: ${key}`);
  }
  for (const key of manifest.keys()) requireValue(eligible.has(key) && actual.has(key), `Manifest entry lacks an eligible route or registered handler: ${key}`);
}

export function assertCompatible(catalog, expected) {
  const { version, ...payload } = catalog;
  requireValue(version?.digest === digest(payload) && version.sourceDigest === catalog.source.sourceDigest, 'Invalid catalog digest or source digest');
  requireValue(version.sourceDigest === expected.sourceDigest && version.digest === expected.digest, 'Incompatible catalog version');
}
