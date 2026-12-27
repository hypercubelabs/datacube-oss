import { arr, en, id, int, literal, nullable, obj, ref, str, time } from './common.mjs';
// DAT-133: Agent Studio. Agent with instructions and ontology tools, semantic search, Function (fixed version) and Action (only
// proposed), published versions and sessions with step execution log. Owner: tess. Execution re-use the Tess tool loop.
const semver = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' };
const tool = (kind, fields) => obj({ kind: literal(kind), name: str(80), ...fields });
export const agentStudio = {
  StudioTool: { oneOf: [
    tool('objects', { objectTypes: arr(id, 1, 8) }),
    tool('semantic', { indexIds: arr(id, 1, 8) }),
    tool('function', { functionId: id, version: semver }),
    tool('action', { actionIds: arr(id, 1, 8) }),
  ] },
  StudioVariable: obj({ name: id, description: str(300) }),
  StudioAgentDefinition: obj({ name: str(200), description: str(2000), instructions: str(8000), modelPolicy: id, tools: arr(ref('StudioTool'), 0, 12), variables: arr(ref('StudioVariable'), 0, 8) }, ['description']),
  StudioAgent: obj({ id, ownerSubjectId: id, revision: int(1), publishedVersion: nullable(int(1)), createdAt: time, updatedAt: time, definition: ref('StudioAgentDefinition') }),
  StudioAgentPage: obj({ items: arr(ref('StudioAgent'), 0, 100), nextCursor: nullable(str(2048)) }),
  StudioAgentVersion: obj({ agentId: id, version: int(1), definition: ref('StudioAgentDefinition'), publishedBy: id, publishedAt: time }),
  StudioAgentVersionPage: obj({ items: arr(ref('StudioAgentVersion'), 0, 100) }),
  StudioVariableValue: obj({ name: id, values: arr(str(160), 0, 32) }),
  StudioSessionRequest: obj({ title: str(300), variables: arr(ref('StudioVariableValue'), 0, 8) }, ['title', 'variables']),
  StudioMessageRequest: obj({ prompt: str(16000), mode: en('ask', 'act') }, ['mode']),
  StudioCitation: obj({ citationId: str(128), title: str(300), locator: str(512), kind: en('document', 'object', 'dataset'), excerpt: str(1000) }),
  StudioStep: obj({ id: str(128), kind: en('tool', 'search', 'proposal'), tool: str(64), title: str(300), state: en('done', 'failed', 'awaiting_approval'), input: str(4000), output: str(4000), citations: arr(str(128), 0, 64), durationMs: int(0), startedAt: time }),
  StudioTurn: obj({ id, prompt: str(16000), mode: en('ask', 'act'), state: en('succeeded', 'failed'), answer: { type: 'string', maxLength: 32768 }, citations: arr(ref('StudioCitation'), 0, 64), steps: arr(ref('StudioStep'), 0, 64), proposal: nullable(ref('ResourceRef')), error: nullable(str(300)), createdAt: time }),
  StudioSession: obj({ id, agentId: id, version: int(1), subjectId: id, title: str(300), variables: arr(ref('StudioVariableValue'), 0, 8), revision: int(1), turns: arr(ref('StudioTurn'), 0, 50), createdAt: time, updatedAt: time }),
  StudioSessionPage: obj({ items: arr(ref('StudioSession'), 0, 100), nextCursor: nullable(str(2048)) }),
};

const problem = { $ref: '#/components/responses/Problem' };
const responses = (name, code = 200) => ({ [code]: { description: 'Resultado autorizado.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } }, 400: problem, 401: problem, 404: problem, 409: problem, 422: problem, 429: problem, 503: problem });
export function agentStudioPaths(paths) {
  const auth = [{ sessionBearer: [] }], key = { $ref: '#/components/parameters/IdempotencyKey' }, match = { $ref: '#/components/parameters/IfMatch' };
  const param = name => ({ name, in: 'path', required: true, schema: id });
  const body = name => ({ required: true, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } });
  const page = [{ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }];
  const op = (method, path, result, { request, params = [], code = 200, extra = [], etag = false } = {}) => {
    const operation = { operationId: method + '_' + path.slice(1).replaceAll('/', '_').replaceAll('{', '').replaceAll('}', '').replaceAll('-', '_').toLowerCase(), tags: ['tess'], 'x-owner': 'tess', security: auth, parameters: [...params, ...extra, { $ref: '#/components/parameters/RequestId' }], ...(request ? { requestBody: body(request) } : {}), responses: responses(result, code) };
    if (etag) operation.responses[code].headers = { ETag: { description: 'Quote review for If-Match.', schema: { type: 'string' } } };
    (paths[path] ??= {})[method] = operation;
  };
  const a = '/v1/studio-agents', one = a + '/{id}', sessions = one + '/sessions', session = sessions + '/{sessionId}';
  op('get', a, 'StudioAgentPage', { extra: [...page, { name: 'published', in: 'query', schema: { type: 'boolean' } }] });
  op('post', a, 'StudioAgent', { request: 'StudioAgentDefinition', code: 201, extra: [key], etag: true });
  op('get', one, 'StudioAgent', { params: [param('id')], etag: true });
  op('put', one, 'StudioAgent', { request: 'StudioAgentDefinition', params: [param('id')], extra: [key, match], etag: true });
  op('delete', one, 'StudioAgent', { params: [param('id')], extra: [key, match] });
  const agentRemoval = paths[one].delete;
  agentRemoval.description = 'Delete Agent Studio agent for all workspace: exits the list, chat and Workshop, and published versions stop running. Chats no longer open; the history stays for audit.';
  delete agentRemoval.responses[200];
  agentRemoval.responses[204] = { description: 'Deleted agent; empty body. Requires If-Match (current revision) and Idempotency-Key; the replay is also 204. Absent, already excluded or without permission to delete responds 404.' };
  op('post', one + '/publish', 'StudioAgentVersion', { params: [param('id')], code: 201, extra: [key, match] });
  op('get', one + '/versions', 'StudioAgentVersionPage', { params: [param('id')] });
  op('get', sessions, 'StudioSessionPage', { params: [param('id')], extra: page });
  op('post', sessions, 'StudioSession', { request: 'StudioSessionRequest', params: [param('id')], code: 201, extra: [key, match], etag: true });
  op('get', session, 'StudioSession', { params: [param('id'), param('sessionId')], etag: true });
  op('delete', session, 'StudioSession', { params: [param('id'), param('sessionId')], extra: [key, match] });
  const removal = paths[session].delete;
  removal.description = 'I\'m definitely deleting Agent Studio\'s conversation and the Tess conversation behind it. Only those who talked exclude it; the agent\'s owner does not delete someone else\'s conversation.';
  delete removal.responses[200];
  removal.responses[204] = { description: 'Excluded conversation; empty body. Requires If-Match (current revision) and Idempotency-Key; the replay is also 204. Absent, already excluded or from another person responds 404.' };
  op('post', session + '/messages', 'StudioTurn', { request: 'StudioMessageRequest', params: [param('id'), param('sessionId')], extra: [key, match], etag: true });
}
