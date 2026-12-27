// DAT-248 (CMP-05, Datacube Database CDF) slice 2: feed per schema that takes the changes of the Postgres of Datacube Database to history tables `lb_<tabela>_history`
// in the Catalogue (the reference product "Datacube Database CDF"). Owner: data. A feed by schema of origin; snapshot comes first (`insert` lines) and then lots of about 15 s.
// The writing in the Catalog runs with the identity of who started the feed (revalidated every cycle) and by the path of run -> publication of the platform.
import { arr, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

const uc = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const pgName = { type: 'string', minLength: 1, maxLength: 63, pattern: '^[^\\u0000]+$' };
const counter = { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' };
const lsn = { type: 'string', pattern: '^[0-9A-F]{1,8}/[0-9A-F]{1,8}$' };
const branchName = { type: 'string', pattern: '^[a-z0-9-]{1,63}$' };
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
export const cdfFeedStates = ['STARTING', 'SNAPSHOTTING', 'STREAMING', 'FAILED', 'DISABLED'];
export const cdfTableStates = ['Snapshotting', 'Streaming', 'Failed', 'Skipped'];
export const schemas = {
  // branch missing = production. The bank is branch; the origin schema is a Postgres schema.
  LakebaseCdfFeedCreateRequest: obj({ projectId: uuid, branch: branchName, sourceSchema: pgName, targetCatalog: uc, targetSchema: uc }, ['branch']),
  LakebaseCdfFeed: obj({
    id: uuid, resourceName: str(200),
    source: obj({ projectId: uuid, branch: str(63), database: str(63), schema: pgName }),
    target: obj({ catalog: uc, schema: uc }),
    state: en(...cdfFeedStates), message: nullable(str(2000)),
    committedLsn: nullable(lsn), lastUpdate: nullable(time),
    createdBy: obj({ subjectId: id }), createdAt: time, updatedAt: time, revision: int(1),
  }),
  LakebaseCdfFeedPage: obj({ items: arr(ref('LakebaseCdfFeed'), 0, 200) }),
  LakebaseCdfTable: obj({
    sourceTable: pgName, targetTable: nullable(uc), targetName: nullable(str(200)),
    state: en(...cdfTableStates), message: nullable(str(2000)), rowCount: counter, lsn: nullable(lsn), updatedAt: time,
  }),
  LakebaseCdfTablePage: obj({ items: arr(ref('LakebaseCdfTable'), 0, 500) }),
};
const at = '2026-11-08T12:00:00Z';
const feed = { id: '5a1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d', resourceName: 'lakebase-cdf-feeds/5a1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
  source: { projectId: 'b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', branch: 'production', database: 'lb_b1f0c2d45e6f4a7b', schema: 'public' },
  target: { catalog: 'lake', schema: 'cdf' }, state: 'STREAMING', message: null, committedLsn: '0/16B3748', lastUpdate: at,
  createdBy: { subjectId: 'ana' }, createdAt: at, updatedAt: at, revision: 1 };
const table = { sourceTable: 'pedidos', targetTable: 'lb_pedidos_history', targetName: 'lake.cdf.lb_pedidos_history', state: 'Streaming', message: null, rowCount: '3', lsn: '0/16B3748', updatedAt: at };
export const examples = {
  LakebaseCdfFeedCreateRequest: { projectId: feed.source.projectId, branch: 'production', sourceSchema: 'public', targetCatalog: 'lake', targetSchema: 'cdf' },
  LakebaseCdfFeed: feed,
  LakebaseCdfFeedPage: { items: [feed] },
  LakebaseCdfTable: table,
  LakebaseCdfTablePage: { items: [table] },
};
export const rejected = [
  ...Object.keys(schemas).filter(k => schemas[k].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'LakebaseCdfFeedCreateRequest', name: 'campo desconhecido', data: { ...examples.LakebaseCdfFeedCreateRequest, mode: 'CONTINUOUS' } },
  { schema: 'LakebaseCdfFeedCreateRequest', name: 'destino fora do padrão do UC', data: { ...examples.LakebaseCdfFeedCreateRequest, targetSchema: 'Maiúsculo' } },
  { schema: 'LakebaseCdfFeed', name: 'estado desconhecido', data: { ...feed, state: 'RUNNING' } },
  { schema: 'LakebaseCdfTable', name: 'estado desconhecido', data: { ...table, state: 'Online' } },
];
const g = 'dados';
export const endpoints = [
  ['post', '/v1/lakebase-cdf-feeds', g, 'LakebaseCdfFeed', 'LakebaseCdfFeedCreateRequest'],
  ['get', '/v1/lakebase-cdf-feeds', g, 'LakebaseCdfFeedPage'],
  ['get', '/v1/lakebase-cdf-feeds/{id}', g, 'LakebaseCdfFeed'],
  ['get', '/v1/lakebase-cdf-feeds/{id}/tables', g, 'LakebaseCdfTablePage'],
  ['post', '/v1/lakebase-cdf-feeds/{id}/disable', g, 'LakebaseCdfFeed'],
];
export function decorateOperation(method, route, op) {
  if (!route.startsWith('/v1/lakebase-cdf-feeds')) return;
  op['x-implementation-status'] = 'implemented';
  const drop = ['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'];
  op.parameters = (op.parameters ?? []).filter(p => !drop.includes(p.$ref));
  if (route === '/v1/lakebase-cdf-feeds' && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    const base = op.responses['201'] ?? op.responses['200'];
    op.responses['202'] = { ...base, description: 'Feed registered in STARTING; slot, snapshot and flow run in the background (follow GET /v1/lakebase-cdf-feeds/{id}).', headers: { ...base.headers, Location: { description: 'Feed monitor.', schema: { type: 'string', format: 'uri-reference' } } }, links: { status: { operationId: 'get__v1_lakebase_cdf_feeds_id_', parameters: { id: '$response.body#/id' } } } };
    delete op.responses['201']; delete op.responses['200'];
    op.description = 'Start (Datacube Database CDF): takes the changes of the tables of a Datacube Database Postgres schema (project and branch; production standard) to `lb_<tabela>_history` tables in the Datacube Catalog destination catalog and schema. First a snapshot (`insert` lines), then lots of about 15 s. Columns: the data from table plus `pg_change_type` (insert, delete, update_preimage, update_postimage), `pg_lsn`, `pg_xid`, `pg_timestamp` and `pg_sort_by` (the reference uses prefix `_pg_`); the column name of the Catalog cannot start with underscore. Only tables with REPLICA IDENTITY FULL and at least one row; partitioned tables do not enter (Skipped, with the reason; the platform does not change the REPLICA IDENTITY, who manages the table sets up). Requires Can manage in the project and USE CATALOG, USE SCHEMA and CREATE TABLE in the destination; destination with line filter or column mask is refused (422). A feed by origin schema (409 if already exist). Whole, boolean, date and timestamp maintain type; any other (float, numerical, json, uuid, bytea) turns STRING. Columns with name that the Catalog does not accept leave out table (Skipped). Column change remakes table snapshot; table deleted in origin keeps history. Idempotency-Key; No If-Match. Audit lakebase.cdf_feed.start.';
    return;
  }
  if (route === '/v1/lakebase-cdf-feeds' && method === 'get') {
    op.parameters.push({ name: 'projectId', in: 'query', required: true, description: 'Feeds from this project Datacube Database (require Can use in the project).', schema: { type: 'string' } },
      { name: 'branch', in: 'query', required: false, description: 'Only the feeds of this branch (default: all).', schema: { type: 'string' } });
    op.description = 'List Datacube Database CDF feeds from a project. no-store response.';
    return;
  }
  if (route === '/v1/lakebase-cdf-feeds/{id}' && method === 'get') { op.description = 'Datacube Database CDF feed: state (STARTING, SNAPSHOTTING, STREAMING, FAILED, DISABLED), message, Committed LSN and latest update (Last update). Requires Can use in the project; without access is 404. Answer no-store.'; return; }
  if (route.endsWith('/tables')) { op.description = 'Tables of the feed with the status per table (Snapshotting, Streaming, Failed or Skipped with the motif), the destination lb_<table>_history, the lines recorded and LSN. Requires Can use in the project. Answer no-store.'; return; }
  if (route.endsWith('/disable')) {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    op.description = 'Disable (Datacube Database CDF): for feed, delete the replication slot and revoke the CONNECT from the reading paper; the history tables in the Catalog stay. Requires Can manage, If-Match and Idempotency-Key. Audit lakebase.cdf_feed.disable.';
  }
}
