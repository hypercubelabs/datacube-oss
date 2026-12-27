// Foreign catalog (DAT-248, CON-05; Warehouse Federation of the reference): a metastore catalogue on a database-connection already tested.
// The schematics and tables come from the confirmed discovery of the connection; the query in SQL editor about `fcat.schema.tabela` turns a run `federated-query`
// in the bank worker (pushdown of a single SELECT, line ceiling), read only. Governance equal to that of other catalogues: USE CATALOG, USE SCHEMA,
// SELECT in the table and links by workspace.
import { arr, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
export const schemas = {
  ForeignCatalogRequest: obj({ name, connection: id }),
  // Snowflake and BigQuery (slice 6): the foreign catalogue is Snowflake database or BigQuery (datasets vide schemas) project.
  ForeignCatalog: obj({ ref: ref('ResourceRef'), name, connection: ref('ResourceRef'), driver: en('postgresql', 'mysql', 'sqlserver', 'oracle', 'redshift', 'synapse', 'snowflake', 'bigquery', 'teradata'), database: str(128), ownerSubjectId: id, schemas: int(0, 1000), tables: int(0, 1000), revision: int(1), createdAt: time }),
  ForeignCatalogPage: obj({ items: arr(ref('ForeignCatalog'), 0, 100), nextCursor: nullable(str(2048)) }),
  ForeignTable: obj({ catalog: name, schema: name, name, dataset: ref('ResourceRef'), sourceSchema: str(128), sourceTable: str(128), columns: arr(ref('LogicalColumn'), 1, 200), ownerSubjectId: id, createdAt: time }),
  ForeignTablePage: obj({ items: arr(ref('ForeignTable'), 0, 1000), nextCursor: nullable(str(2048)) }),
};
const r = (kind, id) => ({ tenantId: 'tenant-a', workspaceId: 'ws-1', kind, id, version: '1' });
const catalog = { ref: r('foreign-catalog', 'sales_pg'), name: 'sales_pg', connection: r('database-connection', 'connection-1'), driver: 'postgresql', database: 'sales', ownerSubjectId: 'ana', schemas: 1, tables: 1, revision: 1, createdAt: '2026-11-10T12:00:00Z' };
const table = { catalog: 'sales_pg', schema: 'public', name: 'sales', dataset: r('dataset', 'dataset-1'), sourceSchema: 'public', sourceTable: 'sales', columns: [{ name: 'id', type: 'integer', nullable: false }], ownerSubjectId: 'ana', createdAt: '2026-11-10T12:00:00Z' };
export const examples = { ForeignCatalogRequest: { name: 'sales_pg', connection: 'connection-1' }, ForeignCatalog: catalog, ForeignCatalogPage: { items: [catalog], nextCursor: null }, ForeignTable: table, ForeignTablePage: { items: [table], nextCursor: null } };
export const rejected = [
  ...Object.entries(examples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } })),
  { name: 'nome de catálogo fora do padrão Datacube Catalog', schema: 'ForeignCatalogRequest', data: { name: 'Sales-PG', connection: 'connection-1' } },
  { name: 'driver desconhecido', schema: 'ForeignCatalog', data: { ...catalog, driver: 'db2' } },
  { name: 'tabela sem colunas', schema: 'ForeignTable', data: { ...table, columns: [] } },
];
export const endpoints = [
  ['get', '/v1/foreign-catalogs', 'dados', 'ForeignCatalogPage'],
  ['post', '/v1/foreign-catalogs', 'dados', 'ForeignCatalog', 'ForeignCatalogRequest'],
  ['get', '/v1/foreign-catalogs/{name}', 'dados', 'ForeignCatalog'],
  ['get', '/v1/foreign-catalogs/{name}/tables', 'dados', 'ForeignTablePage'],
  ['get', '/v1/foreign-catalogs/{name}/tables/{schema}/{table}', 'dados', 'ForeignTable'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/foreign-catalogs')) return;
  if (method === 'get' && (path === '/v1/foreign-catalogs' || path.endsWith('/tables'))) operation.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
  if (path.endsWith('/tables')) operation.parameters.push({ name: 'schema', in: 'query', required: false, schema: str(128) });
  if (method === 'post') operation.description = 'Creates the foreign catalog on a database connection already tested (confirmed discovery): the catalog enters the metastore with the schemes and tables discovered; nothing is copied. Requires CREATE CATALOG and USE CONNECTION (read and run on the connection). Only reading: written in a foreign table is refused.';
  if (path.endsWith('/{schema}/{table}')) operation.description = 'Detail of a foreign table (columns discovered and origin) for those who have USE CATALOG, USE SCHEMA and SELECT in it.';
}
