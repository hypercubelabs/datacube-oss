// Path of the object and object type to the origin of the data: the table in the Catalog (by full name catalogo.schema.tabela, the format
// that the Catalog reads), the SELECT of the line in SQL Editor and the job, pipeline or source of ingestion that writes the table
// (read from the server lineage graph). Pure functions: no table name or without those who write it, there is no link.
const enc = encodeURIComponent;
const NUMERIC = new Set(['integer', 'long', 'short', 'byte', 'double', 'float', 'decimal', 'bigint', 'int', 'smallint', 'tinyint']);

export const tableHref = full => full ? '#/catalog?table=' + enc(full) : '';

// Simple identifier goes as it is; the rest in double quotes (folding internal quotes), as in standard SQL.
export const sqlIdentifier = name => /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name)) ? String(name) : '"' + String(name).replace(/"/g, '""') + '"';
// Number only when the property is numerical and the value is a number; the rest in simple quotes (folding the internal).
export const sqlLiteral = (value, type) => NUMERIC.has(String(type || '').toLowerCase()) && /^-?\d+(\.\d+)?$/.test(String(value)) ? String(value) : "'" + String(value).replace(/'/g, "''") + "'";

/** SELECT of the source line of an object: the table by full name and the key column equals the value of the object. */
export function rowSql(full, column, value, type) {
  return `SELECT * FROM ${String(full).split('.').map(sqlIdentifier).join('.')} WHERE ${sqlIdentifier(column)} = ${sqlLiteral(value, type)}`;
}

/** New query in SQL Editor with the SELECT line, already in the catalog and schema of the table. */
export function rowSqlHref(full, column, value, type) {
  const parts = String(full || '').split('.');
  if (parts.length < 3 || !column || value === undefined || value === null || value === '') return '';
  return '#/sql-editor?new=1&catalog=' + enc(parts[0]) + '&schema=' + enc(parts[1]) + '&sql=' + enc(rowSql(full, column, value, type));
}

const PRODUCER_ORDER = ['job', 'pipeline', 'source'];
/**
 * * Origin table and who writes it, for a type of object, in the lineage graph (GET /v1/lineage-graph): the node of the table that
 * feeds the type and, among those who write in this table, the job, then the pipeline, then the source of ingestion (the latest).
 */
export function typeSourceNodes(graph, typeId) {
  if (!graph || graph.status !== 'ready') return {table: null, producer: null};
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const type = graph.nodes.find(n => n.kind === 'type' && n.resourceId === typeId);
  if (!type) return {table: null, producer: null};
  const table = graph.edges.map(e => e.to === type.id ? byId.get(e.from) : null).find(n => n?.kind === 'dataset') || null;
  if (!table) return {table: null, producer: null};
  const writers = graph.edges.filter(e => e.to === table.id).map(e => byId.get(e.from)).filter(n => n && PRODUCER_ORDER.includes(n.kind));
  writers.sort((a, b) => PRODUCER_ORDER.indexOf(a.kind) - PRODUCER_ORDER.indexOf(b.kind) || String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || '')));
  return {table, producer: writers[0] || null};
}

/** Full name of a table node of the lineage graph. */
export const nodeTableName = n => n?.catalog && n.schema && n.table ? `${n.catalog}.${n.schema}.${n.table}` : '';
