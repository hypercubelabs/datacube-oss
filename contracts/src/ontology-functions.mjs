// DAT-120: Functions on ontology (names
// of Palantir Foundry: Function, published version, Live Preview = execution `test`, issues of ontology as a return).
import { arr, bool, digest, en, id, int, nullable, obj, ref, str, time, when, literal, dictionary } from './common.mjs';

const runtimeLabel = { type: 'string', pattern: '^[a-z0-9][a-z0-9.-]{0,62}@[1-9][0-9]{0,8}$' };
const semver = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' };
const apiName = { type: 'string', pattern: '^[a-z][A-Za-z0-9]{0,62}$' };
const scalar = ['string', 'integer', 'double', 'decimal', 'boolean', 'date', 'timestamp'];
const objectType = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }; // same rule of the ontology object type id (DAT-140)
const parameter = obj({ name: apiName, type: en(...scalar, 'object', 'objectList'), objectType, links: arr(id, 0, 10), description: str(1000) }, ['objectType', 'links', 'description']);
parameter.allOf = [when('type', ['object', 'objectList'], { required: ['objectType'] })];
const output = obj({ type: en(...scalar, 'list', 'object', 'objectList', 'ontologyEdits'), itemType: en(...scalar), objectType }, ['itemType', 'objectType']);
output.allOf = [when('type', ['list'], { required: ['itemType'] }), when('type', ['object', 'objectList'], { required: ['objectType'] })];
const configuration = obj({ timeoutSeconds: int(1, 30), memoryMiB: int(128, 256) });
const draft = { runtime: runtimeLabel, entrypoint: apiName, source: { type: 'string', minLength: 1, maxLength: 65536 }, parameters: arr(ref('FunctionParameter'), 0, 20), output: ref('FunctionOutput'), configuration: ref('FunctionConfiguration') };
const draftSchema = () => obj(draft, ['configuration']);
const objectLink = obj({ typeId: id, objectId: id });
const edit = obj({ op: en('createObject', 'modifyObject', 'deleteObject', 'addLink', 'removeLink'), typeId: id, objectId: id, properties: ref('ParameterValues'), relation: id, targetObjectId: id }, ['objectId', 'properties', 'relation', 'targetObjectId']);
const argument = { oneOf: [ref('TypedValue'), obj({ type: literal('object'), objectId: id }), obj({ type: literal('objectList'), objectIds: arr(id, 0, 100) })] };
const execution = {
  id, functionId: id, mode: en('test', 'call'), version: nullable(semver), runtime: runtimeLabel, subjectId: id,
  state: en('running', 'succeeded', 'failed'), run: nullable(ref('ResourceRef')), result: nullable(ref('FunctionResult')),
  failure: nullable(obj({ code: str(64), status: int(400, 599) })),
  logs: arr({ type: 'string', maxLength: 1000 }, 0, 100), logsTruncated: bool,
  usage: obj({ cpuMillisLimit: int(1), memoryBytesLimit: int(1, Number.MAX_SAFE_INTEGER), timeoutSeconds: int(1, 86400), outputBytes: nullable(int()), durationMillis: nullable(int()),cpuMillisObserved:nullable(int()),maxProcessResidentBytes:nullable(int()),objectsRead:nullable(int()) },['cpuMillisObserved','maxProcessResidentBytes','objectsRead']),
  revision: int(1), createdAt: time, finishedAt: nullable(time),
};

export const schemas = {
  FunctionConsumer: obj({ kind: en('action', 'workshop', 'logic', 'agent'), id, name: str(256), version: semver, notice: nullable(str(256)) }),
  FunctionConfiguration: configuration,
  OntologyFunctionDraft: draftSchema(),
  OntologyFunctionDraftState: obj({ draft: nullable(ref('OntologyFunctionDraft')), revision: int(1) }),
  OntologyFunctionLifecycleRequest: obj({ status: en('deprecated', 'deleted') }),
  OntologyFunctionInsights: obj({ days: literal(30), successfulRuns: int(), failedRuns: int(), running: int(), p95DurationMillis: nullable(int()), daily: arr(obj({ date: { type:'string',format:'date' }, successfulRuns:int(), failedRuns:int() }),0,31), usedByCount: int(), usedBy: arr(ref('FunctionConsumer'), 0, 100), limits: ref('FunctionConfiguration') }),
  FunctionParameter: parameter,
  FunctionOutput: output,
  FunctionResult: obj({ type: en(...scalar, 'list', 'object', 'objectList', 'ontologyEdits', 'null'), value: ref('TypedValue'), values: arr(ref('TypedValue'), 0, 1000), objects: arr(objectLink, 0, 1000), edits: arr(edit, 0, 1000) }, ['value', 'values', 'objects', 'edits']),
  FunctionArgument: argument,
  OntologyFunctionCreate: obj({ apiName, displayName: str(256), description: str(2000), language: en('typescript', 'python') }, ['description']),
  OntologyFunction: obj({ id, apiName, displayName: str(256), description: nullable(str(2000)), language: en('typescript', 'python'), ownerSubjectId: id, latestVersion: nullable(semver), revision: int(1), createdAt: time, updatedAt: time, status: en('active', 'deprecated', 'deleted') }, ['status']),
  OntologyFunctionPage: obj({ items: arr(ref('OntologyFunction'), 0, 100), nextCursor: nullable(str(2048)) }),
  OntologyFunctionVersionRequest: obj({ version: semver, ...draft }, ['configuration']),
  OntologyFunctionVersion: obj({ functionId: id, version: semver, runtime: runtimeLabel, language: en('typescript', 'python'), entrypoint: apiName, parameters: draft.parameters, output: ref('FunctionOutput'), sourceDigest: digest, artifactDigest: digest, publishedBy: id, publishedAt: time, configuration: ref('FunctionConfiguration') }, ['configuration']),
  OntologyFunctionVersionPage: obj({ items: arr(ref('OntologyFunctionVersion'), 0, 100) }),
  OntologyFunctionExecutionRequest: obj({ mode: en('test', 'call'), version: semver, draft: draftSchema(), arguments: dictionary(ref('FunctionArgument')),budget:ref('Budget') }, ['version', 'draft','budget']),
  OntologyFunctionExecution: obj(execution),
};
schemas.OntologyFunctionExecutionRequest.allOf = [when('mode', ['test'], { required: ['draft'], not: { required: ['version'] } }), when('mode', ['call'], { not: { required: ['draft'] } })];

const at = '2026-10-29T00:00:00.000Z';
const fnDraft = { runtime: 'node-22@1', entrypoint: 'creditOf', source: 'export function creditOf(p) { return p.order.links.customerId?.[0]?.properties.creditLimit ?? null; }', parameters: [{ name: 'order', type: 'object', objectType: 'order', links: ['customerId'] }], output: { type: 'decimal' } };
export const examples = {
  FunctionConsumer: { kind: 'action', id: 'inspection', name: 'Inspection', version: '1.0.0', notice: null },
  FunctionConfiguration: { timeoutSeconds: 30, memoryMiB: 256 },
  OntologyFunctionDraft: fnDraft,
  OntologyFunctionDraftState: { draft: null, revision: 1 },
  OntologyFunctionLifecycleRequest: { status: 'deprecated' },
  OntologyFunctionInsights: { days: 30, successfulRuns: 0, failedRuns: 0, running: 0, p95DurationMillis: null, daily: [], usedByCount: 0, usedBy: [], limits: { timeoutSeconds: 30, memoryMiB: 256 } },
  FunctionParameter: fnDraft.parameters[0], FunctionOutput: fnDraft.output,
  FunctionResult: { type: 'decimal', value: { type: 'decimal', value: '1500.00' } },
  FunctionArgument: { type: 'object', objectId: 'order:PED-1001' },
  OntologyFunctionCreate: { apiName: 'creditOf', displayName: 'Limite de crédito do cliente do pedido', language: 'typescript' },
  OntologyFunction: { id: 'ofn-creditOf', apiName: 'creditOf', displayName: 'Limite de crédito do cliente do pedido', description: null, language: 'typescript', ownerSubjectId: 'ana', latestVersion: '1.0.0', revision: 2, createdAt: at, updatedAt: at },
  OntologyFunctionPage: { items: [], nextCursor: null },
  OntologyFunctionVersionRequest: { version: '1.0.0', ...fnDraft },
  OntologyFunctionVersion: { functionId: 'ofn-creditOf', version: '1.0.0', runtime: 'node-22@1', language: 'typescript', entrypoint: 'creditOf', parameters: fnDraft.parameters, output: fnDraft.output, sourceDigest: `sha256:${'a'.repeat(64)}`, artifactDigest: `sha256:${'b'.repeat(64)}`, publishedBy: 'ana', publishedAt: at },
  OntologyFunctionVersionPage: { items: [] },
  OntologyFunctionExecutionRequest: { mode: 'call', version: '1.0.0', arguments: { order: { type: 'object', objectId: 'order:PED-1001' } } },
  OntologyFunctionExecution: { id: 'ofx-1', functionId: 'ofn-creditOf', mode: 'call', version: '1.0.0', runtime: 'node-22@1', subjectId: 'ana', state: 'succeeded', run: null, result: { type: 'decimal', value: { type: 'decimal', value: '1500.00' } }, failure: null, logs: [], logsTruncated: false, usage: { cpuMillisLimit: 10000, memoryBytesLimit: 268435456, timeoutSeconds: 30, outputBytes: 64, durationMillis: 420 }, revision: 2, createdAt: at, finishedAt: at },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'OntologyFunctionExecutionRequest', name: 'teste sem rascunho', data: { mode: 'test', arguments: {} } },
  { schema: 'OntologyFunctionExecutionRequest', name: 'chamada com rascunho', data: { mode: 'call', draft: { ...fnDraft }, arguments: {} } },
  { schema: 'OntologyFunctionVersionRequest', name: 'runtime sem versão (tag móvel)', data: { version: '1.0.0', ...fnDraft, runtime: 'node-22' } },
  { schema: 'FunctionArgument', name: 'objeto sem id', data: { type: 'object' } },
  { schema: 'FunctionParameter', name: 'objeto sem tipo', data: { name: 'order', type: 'object' } },
];
export const endpoints = [
  ['get', '/v1/ontology-functions/{id}/draft', 'ontologia', 'OntologyFunctionDraftState'],
  ['put', '/v1/ontology-functions/{id}/draft', 'ontologia', 'OntologyFunctionDraftState', 'OntologyFunctionDraft'],
  ['patch', '/v1/ontology-functions/{id}', 'ontologia', 'OntologyFunction', 'OntologyFunctionLifecycleRequest'],
  ['get', '/v1/ontology-functions/{id}/insights', 'ontologia', 'OntologyFunctionInsights'],
  ['get', '/v1/ontology-functions', 'ontologia', 'OntologyFunctionPage'],
  ['post', '/v1/ontology-functions', 'ontologia', 'OntologyFunction', 'OntologyFunctionCreate'],
  ['get', '/v1/ontology-functions/{id}', 'ontologia', 'OntologyFunction'],
  ['get', '/v1/ontology-functions/{id}/versions', 'ontologia', 'OntologyFunctionVersionPage'],
  ['post', '/v1/ontology-functions/{id}/versions', 'ontologia', 'OntologyFunctionVersion', 'OntologyFunctionVersionRequest'],
  ['get', '/v1/ontology-functions/{id}/versions/{version}', 'ontologia', 'OntologyFunctionVersion'],
  ['post', '/v1/ontology-functions/{id}/executions', 'ontologia', 'OntologyFunctionExecution', 'OntologyFunctionExecutionRequest'],
  ['get', '/v1/ontology-function-executions/{id}', 'ontologia', 'OntologyFunctionExecution'],
];
export function decorateOperation(method, path, op) {
  if (path.startsWith('/v1/ontology-functions/') && ['put', 'patch'].includes(method)) {
    for (const name of ['IdempotencyKey', 'IfMatch']) if (!op.parameters.some(p => p.$ref?.endsWith('/' + name))) op.parameters.push({ $ref: '#/components/parameters/' + name });
  }
  if (path === '/v1/ontology-functions/{id}/versions' && method === 'post') op.description = 'Posts an unchangeable version (without a release). If-Match with the revision of Function; the same version with other content answers 409. TypeScript is compiled here, never in the sandbox.';
  if (path === '/v1/ontology-functions/{id}/executions' && method === 'post') {
    if (op.responses?.['202']?.links) op.responses['202'].links.status.parameters = { id: '$response.body#/id' };
    op.description = '`test` runs a draft (Live Preview) and only those who asked for it see; `call` runs the published version (the last without `version`). If-Match with the revision of the Read Function. Objects are read as callers.';
  }
}
