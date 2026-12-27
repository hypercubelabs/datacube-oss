// Catalog > Clean Rooms (CAT-08, part 1) through the real API: /v1/clean-rooms. The server decides who may see or change what;
// nothing is kept in the browser. Writes carry an Idempotency-Key (change) and, where the contract asks, the If-Match just read.
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';

export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;
export const ALIAS = /^(?!central$)[a-z][a-z0-9_]{0,62}$/;
export const IDENTIFIER = /^local:[a-f0-9]{64}$/;
export const MAX_COLLABORATORS = 9;
export const MAX_CODE_BYTES = 262144;
export const ACTIVE_RUN = new Set(['queued', 'running']);

export function cleanRoomError(error) {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The server did not confirm the action.'));
  const text = {
    400: phrase('The values are not valid. Check the name, the aliases and the sharing identifiers.'),
    403: phrase('You do not have permission to do this.'),
    404: phrase('The clean room, the table or the collaborator was not found or is not available to you.'),
    409: phrase('This clean room changed or the action conflicts with its current state. Reload and try again.'),
    412: phrase('This clean room changed in the meantime. Reload and try again.'),
    422: phrase('The server refused these values or a limit was reached (10 versions per notebook, 10 reviews per version, 10 output tables per run).'),
    503: phrase('Clean Rooms are not available in this installation right now.'),
  }[error.status];
  const server = error.serverMessage && !(text || '').includes(error.serverMessage) ? ' ' + error.serverMessage : '';
  return Object.assign(new Error(text ? text + server : error.message), {status: error.status});
}
const wrap = async work => { try { return await work(); } catch (error) { throw cleanRoomError(error); } };
const etagOf = (result, body) => result.etag || `"${body.revision}"`;
const items = (body, label) => { if (!body || !Array.isArray(body.items)) throw new Error(phrase`The server returned an incompatible ${label}.`); return body.items; };

export function room(row) {
  if (!row?.id || typeof row.name !== 'string' || !Array.isArray(row.collaborators)) throw new Error(phrase('The server returned an incompatible clean room.'));
  const me = row.collaborators.find(c => c.current) || null;
  const access = row.access || {};
  return {
    ...row, me,
    isOwner: !!me && me.alias === row.ownerAlias,
    invited: me?.state === 'invited',
    active: me?.state === 'active',
    canModify: !!access.canModify, canManage: !!access.canManage, canExecute: !!access.canExecute,
  };
}

export const cleanRooms = {
  context: ({signal} = {}) => wrap(async () => (await request('/v1/clean-rooms/context', {signal})).body),
  list: ({signal} = {}) => wrap(async () => items((await request(pagePath('/v1/clean-rooms', null, 200), {signal})).body, 'page').map(row => room(row))),
  get: (id, {signal} = {}) => wrap(async () => { const result = await request('/v1/clean-rooms/' + segment(id), {signal}); return {room: room(result.body), etag: etagOf(result, result.body)}; }),
  create: ({name, alias, collaborators}, {signal} = {}) => wrap(async () => {
    const made = await change('/v1/clean-rooms', {body: {name, alias, collaborators}, signal});
    return {room: room(made.body), etag: etagOf(made, made.body)};
  }),
  // Delete and Change owner use the revision just read, so a stale screen cannot overwrite a newer state.
  remove: (id, etag, {signal} = {}) => wrap(async () => { await change('/v1/clean-rooms/' + segment(id), {method: 'DELETE', etag, signal}); }),
  changeOwner: (id, ownerAlias, etag, {signal} = {}) => wrap(async () => {
    const result = await change('/v1/clean-rooms/' + segment(id) + '/owner', {method: 'PUT', body: {ownerAlias}, etag, signal});
    return {room: room(result.body), etag: etagOf(result, result.body)};
  }),
  accept: (id, {signal} = {}) => wrap(async () => { const result = await change('/v1/clean-rooms/' + segment(id) + '/accept', {body: {}, signal}); return {room: room(result.body), etag: etagOf(result, result.body)}; }),
  leave: (id, {signal} = {}) => wrap(async () => { await change('/v1/clean-rooms/' + segment(id) + '/leave', {body: {}, signal}); }),
  assets: (id, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/assets', {signal})).body, 'page').map(asset => ({...asset, etag: `"${asset.revision}"`}))),
  addAsset: (id, {catalog, schema, table, alias, partition}, {signal} = {}) => wrap(async () => {
    const body = {kind: 'table', catalog, schema, table, alias, ...(partition ? {partition} : {})};
    const made = await change('/v1/clean-rooms/' + segment(id) + '/assets', {body, signal});
    return {...made.body, etag: etagOf(made, made.body)};
  }),
  // "Edit" of an asset: the owner of the table reads its columns again; alias and partition stay as created.
  refreshAsset: (id, asset, {signal} = {}) => wrap(async () => {
    const result = await change('/v1/clean-rooms/' + segment(id) + '/assets/' + segment(asset.id), {method: 'PUT', etag: asset.etag, signal});
    return {...result.body, etag: etagOf(result, result.body)};
  }),
  removeAsset: (id, asset, {signal} = {}) => wrap(async () => { await change('/v1/clean-rooms/' + segment(id) + '/assets/' + segment(asset.id), {method: 'DELETE', etag: asset.etag, signal}); }),
  events: (id, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/events', {signal})).body, 'page')),
  // ---- Notebooks, versions, reviews and auto-approval (part 2) ----
  notebooks: (id, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/notebooks', {signal})).body, 'notebook page')),
  notebook: (id, notebookId, {signal} = {}) => wrap(async () => { const result = await request('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId), {signal}); return {notebook: result.body, etag: etagOf(result, result.body)}; }),
  addNotebook: (id, {name, language, content, executorAlias}, {signal} = {}) => wrap(async () => {
    const made = await change('/v1/clean-rooms/' + segment(id) + '/notebooks', {body: {name, language, content, executorAlias}, signal});
    return {notebook: made.body, etag: etagOf(made, made.body)};
  }),
  removeNotebook: (id, notebookId, etag, {signal} = {}) => wrap(async () => { await change('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId), {method: 'DELETE', etag, signal}); }),
  versions: (id, notebookId, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId) + '/versions', {signal})).body, 'version page')),
  // A new version (edit or another executor) carries the revision of the notebook just read; the server clears every approval.
  newVersion: (id, notebookId, etag, {language, content, executorAlias}, {signal} = {}) => wrap(async () => {
    const made = await change('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId) + '/versions', {body: {language, content, executorAlias}, etag, signal});
    return {notebook: made.body, etag: etagOf(made, made.body)};
  }),
  review: (id, notebookId, versionNo, {decision, comment}, {signal} = {}) => wrap(async () => (await change('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId) + '/versions/' + Number(versionNo) + '/reviews', {body: {decision, comment}, signal})).body),
  autoApproval: (id, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/auto-approval', {signal})).body, 'auto-approval')[0] || null),
  setAutoApproval: (id, {authorAlias, runnerAlias}, {signal} = {}) => wrap(async () => (await change('/v1/clean-rooms/' + segment(id) + '/auto-approval', {method: 'PUT', body: {authorAlias: authorAlias || null, runnerAlias}, signal})).body),
  removeAutoApproval: (id, {signal} = {}) => wrap(async () => { await change('/v1/clean-rooms/' + segment(id) + '/auto-approval', {method: 'DELETE', signal}); }),
  // ---- Runs and output tables (part 2) ----
  run: (id, notebookId, versionNo, {signal} = {}) => wrap(async () => (await change('/v1/clean-rooms/' + segment(id) + '/notebooks/' + segment(notebookId) + '/runs', {body: {versionNo: Number(versionNo)}, signal, fresh: true})).body),
  runs: (id, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/runs', {signal})).body, 'run page')),
  getRun: (id, runId, {signal} = {}) => wrap(async () => (await request('/v1/clean-rooms/' + segment(id) + '/runs/' + segment(runId), {signal})).body),
  cancelRun: (id, runId, {signal} = {}) => wrap(async () => (await change('/v1/clean-rooms/' + segment(id) + '/runs/' + segment(runId) + '/cancel', {body: {}, signal})).body),
  runResult: (id, runId, {signal} = {}) => wrap(async () => (await request('/v1/clean-rooms/' + segment(id) + '/runs/' + segment(runId) + '/result?limit=100', {signal})).body),
  outputs: (id, runId, {signal} = {}) => wrap(async () => items((await request('/v1/clean-rooms/' + segment(id) + '/runs/' + segment(runId) + '/outputs', {signal})).body, 'output page')),
  outputRows: (id, runId, table, {signal} = {}) => wrap(async () => (await request('/v1/clean-rooms/' + segment(id) + '/runs/' + segment(runId) + '/outputs/' + segment(table) + '/preview?limit=100', {signal})).body),
};
