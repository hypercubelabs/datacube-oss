#!/usr/bin/env node
// SDK type generator: reads contracts/v1/openapi.json and contracts/v1/datacube.schema.json
// and writes sdk/src/generated/{types.ts,operations.ts}.
//   node scripts/generate.mjs saves the files node
//   scripts/generate.mjs --check fails (output 1) if the saved files differ from what would be generated
// No dependencies. Deterministic output (same input, same bytes, end line LF).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const contracts = join(here, '..', '..', 'contracts', 'v1');
const outDir = join(here, '..', 'src', 'generated');
const check = process.argv.includes('--check');

const openapi = JSON.parse(readFileSync(join(contracts, 'openapi.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(contracts, 'datacube.schema.json'), 'utf8'));
const defs = schema.$defs ?? {};

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const q = s => JSON.stringify(s);
const prop = name => (identifier.test(name) ? name : q(name));

/** Type name from a `./datacube.schema.json#/$defs/X` or `#/$defs/X` reference. */
function refName(ref) {
  const m = /#\/\$defs\/([A-Za-z0-9_]+)$/.exec(ref);
  if (!m) throw new Error(`unsupported reference: ${ref}`);
  if (!(m[1] in defs)) throw new Error(`non-existent definition: ${ref}`);
  return m[1];
}

const paren = t => (/[|&]/.test(t) && !/^[({]/.test(t) ? `(${t})` : t);

/** Convert a JSON scheme into TypeScript type text. */
function toTs(s, indent = '') {
  if (s === true || s === undefined) return 'unknown';
  if (s === false) return 'never';
  if (s.$ref) return refName(s.$ref);
  if ('const' in s) return q(s.const);
  if (s.enum) return s.enum.map(v => q(v)).join(' | ');
  const parts = [];
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  const base = types.map(t => baseType(t, s, indent));
  if (base.length) parts.push(base.join(' | '));
  if (s.anyOf) parts.push(s.anyOf.map(x => paren(toTs(x, indent))).join(' | '));
  if (s.oneOf) parts.push(s.oneOf.map(x => paren(toTs(x, indent))).join(' | '));
  if (s.allOf) for (const x of s.allOf) parts.push(toTs(x, indent));
  if (!parts.length) return 'unknown';
  if (parts.length === 1) return parts[0];
  return parts.map(paren).join(' & ');
}

function baseType(t, s, indent) {
  switch (t) {
    case 'string': return 'string';
    case 'integer': case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'array': return `${paren(toTs(s.items, indent))}[]`;
    case 'object': return objectType(s, indent);
    default: throw new Error(`unsupported type: ${t}`);
  }
}

function objectType(s, indent) {
  const props = s.properties ?? {};
  const required = new Set(s.required ?? []);
  const keys = Object.keys(props);
  const inner = `${indent}  `;
  const lines = keys.map(k => `${inner}${prop(k)}${required.has(k) ? '' : '?'}: ${toTs(props[k], inner)};`);
  if (s.additionalProperties && typeof s.additionalProperties === 'object') lines.push(`${inner}[key: string]: ${toTs(s.additionalProperties, inner)};`);
  else if (s.additionalProperties === true && !keys.length) lines.push(`${inner}[key: string]: unknown;`);
  if (!lines.length) return s.additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>';
  return `{\n${lines.join('\n')}\n${indent}}`;
}

// --- types.ts ---------------------------------------------------------------------------------------------
const typeNames = Object.keys(defs);
let types = '// GERADO por sdk/scripts/generate.mjs a partir de contracts/v1/datacube.schema.json. Não edite à mão.\n';
types += '// Regenerar: npm run generate (em sdk/). `npm run check` falha se este arquivo estiver desatualizado.\n\n';
for (const name of typeNames) {
  if (!identifier.test(name)) throw new Error(`invalid definition name: ${name}`);
  const d = defs[name];
  const owner = d['x-owner'] ? `dono: ${d['x-owner']}` : '';
  const concept = d['x-concept'] ? `conceito: ${d['x-concept']}` : '';
  const note = [owner, concept].filter(Boolean).join(', ');
  if (note) types += `/** ${note} */\n`;
  const body = toTs(d);
  const pure = d.type === 'object' && !d.anyOf && !d.oneOf && !d.allOf && body.startsWith('{');
  types += pure ? `export interface ${name} ${body}\n\n` : `export type ${name} = ${body};\n\n`;
}

// --- operations.ts ----------------------------------------------------------------------------------------
const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const headerParams = new Map(Object.entries(openapi.components?.parameters ?? {}).filter(([, p]) => p.in === 'header').map(([k, p]) => [k, p.name]));
const ignoredHeaders = new Set(['X-Request-Id']);

function mediaType(content) {
  if (!content) return null;
  const json = content['application/json'] ?? content['application/problem+json'];
  if (json) return json.schema?.$ref ? refName(json.schema.$ref) : 'unknown';
  const first = Object.keys(content)[0];
  return first ? 'Uint8Array' : null;
}

const ops = [];
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const method of methods) {
    const op = item[method];
    if (!op) continue;
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])];
    const required = [];
    const query = [];
    const pathParams = [];
    for (const p of params) {
      if (p.$ref) {
        const key = p.$ref.split('/').pop();
        const header = headerParams.get(key);
        if (header && !ignoredHeaders.has(header)) required.push(header);
        if (!header && openapi.components.parameters[key]?.in === 'query') query.push(openapi.components.parameters[key].name);
        continue;
      }
      if (p.in === 'header' && p.required && !ignoredHeaders.has(p.name)) required.push(p.name);
      else if (p.in === 'query') query.push(p.name);
      else if (p.in === 'path') pathParams.push(p.name);
    }
    const responses = Object.entries(op.responses ?? {}).filter(([code]) => Number(code) < 400).sort(([a], [b]) => Number(a) - Number(b));
    const [successCode, success] = responses[0] ?? ['200', undefined];
    ops.push({
      operationId: op.operationId,
      method: method.toUpperCase(),
      path,
      owner: op['x-owner'] ?? null,
      implementation: op['x-implementation-status'] ?? null,
      request: mediaType(op.requestBody?.content),
      response: mediaType(success?.content),
      successStatus: Number(successCode),
      headers: required.sort(),
      query: [...new Set(query)].sort(),
      pathParams,
    });
  }
}
ops.sort((a, b) => (a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0));
const ids = new Set();
for (const o of ops) {
  if (!o.operationId) throw new Error(`operation without operationId: ${o.method} ${o.path}`);
  if (ids.has(o.operationId)) throw new Error(`operationId duplicado: ${o.operationId}`);
  ids.add(o.operationId);
}
const usedTypes = new Set(ops.flatMap(o => [o.request, o.response]).filter(t => t && t !== 'unknown' && t !== 'Uint8Array'));

let operations = '// GERADO por sdk/scripts/generate.mjs a partir de contracts/v1/openapi.json. Não edite à mão.\n';
operations += `// ${ops.length} operações. \`headers\` lista só o que o OpenAPI documenta como obrigatório (Idempotency-Key, If-Match);\n`;
operations += '// o servidor pode exigir mais ou menos que isso: confira o módulo dono em platform/api/src/modules.\n\n';
operations += `import type { ${[...usedTypes].sort().join(', ')} } from './types.ts';\n\n`;
operations += 'export interface OperationInfo {\n  readonly method: \'GET\' | \'POST\' | \'PUT\' | \'PATCH\' | \'DELETE\' | \'HEAD\' | \'OPTIONS\';\n  readonly path: string;\n  readonly owner: string | null;\n';
operations += '  readonly implementation: string | null;\n  readonly request: string | null;\n  readonly response: string | null;\n  readonly successStatus: number;\n  readonly headers: readonly string[];\n  readonly query: readonly string[];\n  readonly pathParams: readonly string[];\n}\n\n';
operations += 'export const operations = {\n';
for (const o of ops) {
  operations += `  ${q(o.operationId)}: { method: ${q(o.method)}, path: ${q(o.path)}, owner: ${q(o.owner)}, implementation: ${q(o.implementation)}, request: ${q(o.request)}, response: ${q(o.response)}, successStatus: ${o.successStatus}, headers: ${q(o.headers)}, query: ${q(o.query)}, pathParams: ${q(o.pathParams)} },\n`;
}
operations += '} as const satisfies Record<string, OperationInfo>;\n\n';
operations += 'export type OperationId = keyof typeof operations;\n\n';
operations += '/** Tipos de corpo e de resposta de cada operação. */\nexport interface OperationTypes {\n';
for (const o of ops) {
  operations += `  ${q(o.operationId)}: { request: ${o.request ?? 'undefined'}; response: ${o.response ?? 'undefined'} };\n`;
}
operations += '}\n';

// ---recording / verification ----------------------------------------------------------------------------------
const outputs = { 'types.ts': types, 'operations.ts': operations };
const lf = s => s.replace(/\r\n/g, '\n');
let stale = false;
for (const [name, content] of Object.entries(outputs)) {
  const file = join(outDir, name);
  if (check) {
    if (!existsSync(file) || lf(readFileSync(file, 'utf8')) !== content) {
      console.error(`outdated: src/generated/${name} (rode: npm run generate)`);
      stale = true;
    }
  } else {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(file, content);
  }
}
if (check) {
  if (stale) process.exit(1);
  console.log(`generated in day: ${typeNames.length} types, ${ops.length} operations`);
} else {
  console.log(`generated: ${typeNames.length} types, ${ops.length} operations`);
}
