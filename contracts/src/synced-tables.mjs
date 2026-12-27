// DAT-248 (CAT-16, Synced table): Synchronized Catalog table for a Postgres bank of the Datacube Database (the reference product "Synced tables"), only in Snapshot mode.
// Owner: data. Postgres schema is the UC schema and table has the same name; the primary key is mandatory and does not change. The table in Postgres is read-only
// for people (owner is an internal role of the project). The reading of the origin is based on the identity of the person who created it, revalidated at each execution.
import { arr, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

const uc = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const column = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[^\\u0000]+$' };
const counter = { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' };
const branchName = { type: 'string', pattern: '^[a-z0-9-]{1,63}$' };
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
export const syncedTableStates = ['PROVISIONING', 'SYNCING', 'ONLINE', 'FAILED', 'source_access_denied', 'needs_recreate', 'source_deleted'];
export const schemas = {
  SyncedTableSource: obj({ catalog: uc, schema: uc, table: uc }),
  // missing branch = production. mode: only SNAPSHOT in this version (Triggered and Continuous do not exist here).
  SyncedTableCreateRequest: obj({ source: ref('SyncedTableSource'), projectId: uuid, branch: branchName, primaryKey: arr(column, 1, 32), mode: en('SNAPSHOT') }, ['branch']),
  SyncedTable: obj({
    id: uuid, resourceName: str(200),
    source: obj({ catalog: uc, schema: uc, table: uc, snapshotId: nullable(str(128)) }),
    target: obj({ projectId: uuid, branch: str(63), schema: uc, table: uc }),
    primaryKey: arr(column, 1, 32), mode: en('SNAPSHOT'), state: en(...syncedTableStates), message: nullable(str(2000)),
    lastSyncedAt: nullable(time), rowCount: nullable(counter), sizeBytes: nullable(counter),
    createdBy: obj({ subjectId: id }), createdAt: time, updatedAt: time, revision: int(1),
  }),
  SyncedTablePage: obj({ items: arr(ref('SyncedTable'), 0, 200) }),
};
const at = '2026-11-08T12:00:00Z';
const synced = { id: '9d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d', resourceName: 'synced-tables/9d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
  source: { catalog: 'lake', schema: 'bronze', table: 'vendas', snapshotId: 'snap-vendas' },
  target: { projectId: 'b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', branch: 'production', schema: 'bronze', table: 'vendas' },
  primaryKey: ['id'], mode: 'SNAPSHOT', state: 'ONLINE', message: null, lastSyncedAt: at, rowCount: '3', sizeBytes: '16384',
  createdBy: { subjectId: 'ana' }, createdAt: at, updatedAt: at, revision: 1 };
export const examples = {
  SyncedTableSource: { catalog: 'lake', schema: 'bronze', table: 'vendas' },
  SyncedTableCreateRequest: { source: { catalog: 'lake', schema: 'bronze', table: 'vendas' }, projectId: synced.target.projectId, primaryKey: ['id'], mode: 'SNAPSHOT' },
  SyncedTable: synced,
  SyncedTablePage: { items: [synced] },
};
export const rejected = [
  ...Object.keys(schemas).filter(k => schemas[k].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'SyncedTableCreateRequest', name: 'modo Continuous não existe nesta versão', data: { ...examples.SyncedTableCreateRequest, mode: 'CONTINUOUS' } },
  { schema: 'SyncedTableCreateRequest', name: 'sem chave primária', data: { ...examples.SyncedTableCreateRequest, primaryKey: [] } },
  { schema: 'SyncedTableCreateRequest', name: 'campo desconhecido', data: { ...examples.SyncedTableCreateRequest, schemaName: 'x' } },
  { schema: 'SyncedTable', name: 'estado desconhecido', data: { ...synced, state: 'DONE' } },
];
const g = 'dados';
export const endpoints = [
  ['post', '/v1/synced-tables', g, 'SyncedTable', 'SyncedTableCreateRequest'],
  ['get', '/v1/synced-tables', g, 'SyncedTablePage'],
  ['get', '/v1/synced-tables/{id}', g, 'SyncedTable'],
  ['post', '/v1/synced-tables/{id}/sync', g, 'SyncedTable'],
  ['delete', '/v1/synced-tables/{id}', g, 'SyncedTable'],
];
export function decorateOperation(method, route, op) {
  if (!route.startsWith('/v1/synced-tables')) return;
  op['x-implementation-status'] = 'implemented';
  const drop = ['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'];
  op.parameters = (op.parameters ?? []).filter(p => !drop.includes(p.$ref));
  const accepted = (description) => { const base = op.responses['201'] ?? op.responses['200']; op.responses['202'] = { ...base, description, headers: { ...base.headers, Location: { description: 'Monitor from the synced table.', schema: { type: 'string', format: 'uri-reference' } } }, links: { status: { operationId: 'get__v1_synced_tables_id_', parameters: { id: route.endsWith('/sync') ? '$request.path.id' : '$response.body#/id' } } } }; delete op.responses['201']; delete op.responses['200']; };
  if (route === '/v1/synced-tables' && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    accepted('Synced table registered in PROVISIONING; first synchronization runs in the background (follow GET /v1/synced-tables/{id}).');
    op.description = 'Create synced table (Snapshot): Copy a table from the Datacube Postgres Catalogue Project Database and indicated branch (production standard). Postgres schema is the UC schema and the table has the same name. The primary key is mandatory and does not change; the mode is SNAPSHOT. Requires Can manage in the design and integral reading of the source table (without line filter, mask or column denied: 422). Reading rotates with the identity of the created one, revalidated at each execution; The state becomes source_access_denied. Types: integers and STRING/DECIMAL/TIMESTAMP/DATE/BOOLEAN/DOUBLE/BINARY have seen the equivalents of Postgres; ARRAY, MAP and STRUCT have seen JSONB; GEOGRAPHY and GEOMETRY are refused. Product limits: 5 million lines and 2 GiB per table; the effective ceiling is the smallest between it and what the engine delivers by reading (today 100.000 lines and 100 MiB), and above that synchronization fails with clear message. One sync per project at a time, and the table needs to fit into the Datacube Database storage (256 MiB). View of the owner over the table prevents the exchange: synchronization fails with the view list. Sync now preserves the SELECT passed by the owner. Idempotency-Key; no If-Match. Audit lakebase.synced_table.create.';
    return;
  }
  if (route === '/v1/synced-tables' && method === 'get') {
    for (const [name, description] of [['projectId', 'Only the synced tables of this project Datacube Database (require Can use in the project).'], ['catalog', 'With schema and table: only the synced tables of this table of the Catalog.'], ['schema', 'UC schema of the source table.'], ['table', 'Name of the source table.']])
      op.parameters.push({ name, in: 'query', required: false, description, schema: { type: 'string' } });
    op.description = 'List synced tables per project (projectId) or by source table (catalog, schema and table). Show only projects projects that the person can read. no-store response.';
    return;
  }
  if (route === '/v1/synced-tables/{id}' && method === 'get') { op.description = 'Synced table: state (PROVISIONING, SYNCING, ONLINE, FAILED, source_access_denied, needs_recreate, source_deleted), message, last synchronization and counts. Requires Can use in the project; without access is 404. no-store response.'; return; }
  if (route.endsWith('/sync') && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    accepted('Synchronization accepted: the state turns SYNCING and the new load changes the table atomically at the end.');
    op.description = 'Sync now: Reread the source table and replace the content in Postgres in an atomic exchange (reads never see table by half; if failed, the previous content stays). Requires Can manage, If-Match and Idempotency-Key; already in PROVISIONING or SYNCING is 409. Refuses the identity of the person who created the synced table. Audit lakebase.synced_table.sync.';
    return;
  }
  if (method === 'delete') {
    op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    op.responses['204'] = { description: 'Synced table deleted, including the table in Postgres.' };
    op.description = 'Delete synced table: deletes the record and table in the Postgres of the Datacube Database (the branch computer needs to be ACTIVE, otherwise 409). Requires Can manage and If-Match. Audit lakebase.synced_table.delete.';
  }
}
