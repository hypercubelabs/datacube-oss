// Per-item permissions through the real API: GET/PUT /v1/permissions/{kind}/{id} and GET /v1/principals.
// Pure helpers are exported so the tests can validate the bodies against the v1 schemas.
import {phrase} from '../core/i18n.js';
import {request, segment} from '../real/api.js';

export const DATA_KINDS = ['metric_view', 'dataset', 'schema', 'catalog'];
export const GOVERNANCE_KINDS = ['function', 'governed_tag', 'governed_tags'];
export const KINDS = ['query', 'query_snippet', 'hosted_app', 'lakebase_project', ...GOVERNANCE_KINDS, 'notebook', 'file', 'app', 'alert', 'folder', 'compute_pool', 'volume', 'tess_agent', 'notification_destination', 'job', 'pipeline', ...DATA_KINDS, 'object-type', 'exploration', 'model_service'];
const ITEM_LEVELS = ['view', 'run', 'edit', 'manage'], DATA_LEVELS = ['SELECT', 'MODIFY', 'ALL PRIVILEGES', 'APPLY TAG'], VOLUME_LEVELS = ['READ VOLUME', 'WRITE VOLUME', 'manage', 'APPLY TAG'];
// DAT-248 (CAT-31): APPLY TAG is saved by the server in catalog, schema, table, volume and function (permission-levels.ts); BROWSE, CREATE SCHEMA,
// CREATE MODEL and the others remain out and the dialog shows them disabled.
// Prerequisites, as in Datacube Catalog: USE CATALOG only on a catalog; USE SCHEMA on a schema or on a catalog (all its schemas).
// They come after the data levels so the default level when adding people stays SELECT.
// CREATE TABLE and CREATE FUNCTION are schema privileges (the workspace catalog's default schema grants them to all users).
const SCHEMA_LEVELS = [...DATA_LEVELS, 'CREATE VOLUME', 'CREATE FUNCTION', 'CREATE TABLE', 'USE SCHEMA'], CATALOG_LEVELS = [...DATA_LEVELS, 'CREATE VOLUME', 'USE CATALOG', 'USE SCHEMA'];
const DESTINATION_LEVELS = ['run', 'manage'];
const LABELS = {use: phrase('Can use'), view: phrase('Can view'), run: phrase('Can run'), edit: phrase('Can edit'), manage: phrase('Can manage')};
const JOB_LEVELS = ['view', 'run', 'manage'];
// Object type (Security tab of the Ontology Manager): Viewer, Editor and Owner, as in Palantir Foundry.
const OBJECT_TYPE_LEVELS = ['view', 'edit', 'manage'];
// Function: EXECUTE and MANAGE. Governed tag: MANAGE and ASSIGN. Account level (all governed tags): CREATE, MANAGE and ASSIGN.
const FUNCTION_LEVELS = ['EXECUTE', 'MANAGE', 'APPLY TAG'], TAG_LEVELS = ['MANAGE', 'ASSIGN'], ACCOUNT_TAG_LEVELS = ['CREATE', 'MANAGE', 'ASSIGN'];

export const isDataKind = kind => DATA_KINDS.includes(kind);
export const levelsFor = kind => {
  if (!KINDS.includes(kind)) throw new Error(phrase('Unknown item kind.'));
  // Object Explorer Exploration and List: Can view, Can edit and Can manage, as in Foundry.
  if (kind === 'object-type' || kind === 'exploration' || kind === 'query_snippet') return OBJECT_TYPE_LEVELS;
  if (kind === 'hosted_app' || kind === 'lakebase_project') return ['use','manage'];
  if (kind === 'model_service') return ['view', 'use', 'manage'];
  if (kind === 'metric_view') return ['SELECT', 'MANAGE'];
  if (kind === 'function') return FUNCTION_LEVELS;
  if (kind === 'governed_tag') return TAG_LEVELS;
  if (kind === 'governed_tags') return ACCOUNT_TAG_LEVELS;
  if (kind === 'volume') return VOLUME_LEVELS;
  if (kind === 'notification_destination') return DESTINATION_LEVELS;
  if (kind === 'job' || kind === 'pipeline') return JOB_LEVELS;
  if (kind === 'schema') return SCHEMA_LEVELS;
  if (kind === 'catalog') return CATALOG_LEVELS;
  return isDataKind(kind) ? DATA_LEVELS : ITEM_LEVELS;
};
// Notification destinations say Can use where the other items say Can run.
// A job says Can manage run where the other items say Can run.
export const levelLabel = (level, kind) => (kind === 'governed_tag' || kind === 'governed_tags') && typeof level === 'string' ? level[0] + level.slice(1).toLowerCase() : kind === 'notification_destination' && level === 'run' ? phrase('Can use') : kind === 'job' && level === 'run' ? phrase('Can manage run') : LABELS[level] ?? (typeof level === 'string' ? level : phrase('No access'));
// Default level offered when adding people: the lowest one.
export const defaultLevel = kind => levelsFor(kind)[0];

// One change of the PUT body. policyId is required to change or revoke an existing row (editable rows only).
export function changeFor(kind, {principal, level, policyId}) {
  if (!principal || !['human', 'group', ...(kind === 'lakebase_project' ? ['service'] : [])].includes(principal.kind)) throw new Error(phrase('Choose a person or a group.'));
  if (level !== null && !levelsFor(kind).includes(level)) throw new Error(phrase('This level does not apply to this item.'));
  return {principal: {kind: principal.kind, id: principal.id}, level, ...(policyId ? {policyId} : {})};
}
export const permissionsRequest = (kind, changes) => {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 100) throw new Error(phrase('Choose between 1 and 100 changes.'));
  return {changes: changes.map(change => changeFor(kind, change))};
};

const view = ({body, etag}) => ({...body, etag: etag || body.etag});
const path = (kind, id) => {
  if (!KINDS.includes(kind)) throw new Error(phrase('Unknown item kind.'));
  return kind === 'governed_tags' ? '/v1/permissions/governed_tags/account' : `/v1/permissions/${kind}/${segment(id)}`;
};
const pending = new Map();
export const permissionsApi = {
  async get(kind, id, signal) {
    const result = await request(path(kind, id), {signal});
    if (!result.body || !Array.isArray(result.body.grants)) throw new Error(phrase('The server returned incompatible permissions.'));
    return view(result);
  },
  // The same request repeated after an interrupted connection reuses its Idempotency-Key.
  async put(kind, id, changes, etag) {
    const body = permissionsRequest(kind, changes), identity = `${kind}\n${id}\n${etag}\n${JSON.stringify(body)}`;
    if (!pending.has(identity)) pending.set(identity, crypto.randomUUID());
    const result = await request(path(kind, id), {method: 'PUT', body, etag, key: pending.get(identity)});
    pending.delete(identity);
    if (!result.body || !Array.isArray(result.body.grants)) throw new Error(phrase('The server returned incompatible permissions.'));
    return view(result);
  },
  async principals(q, signal, {includeServices=false}={}) {
    const text = String(q ?? '').trim().slice(0, 256);
    const result = await request('/v1/principals' + (text ? '?q=' + encodeURIComponent(text) : ''), {signal});
    if (!result.body || !Array.isArray(result.body.items)) throw new Error(phrase('The server returned an incompatible principal page.'));
    return {items: result.body.items.filter(item => ['human', 'group',...(includeServices?['service']:[])].includes(item.kind)), truncated: !!result.body.truncated};
  },
};
