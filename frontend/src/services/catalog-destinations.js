// Destinations of the Catalog items that open the other resource's owner screen (DAT-248, CAT front). Pure functions: mount the document or
// address; the target screen is the one that reads and records on the server.
import {phrase} from '../core/i18n.js';
const TABLE_NAME = /^[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}$/;
// Preparation initial document: the table opened as Source (the server gives the name and read when previewing and running).
export function visualPrepFromTable(table) {
  const name = table?.fullName || table?.id || '';
  if (!TABLE_NAME.test(name)) throw new Error(phrase('Open an authorized table first.'));
  return {nodes: [{id: 'source', type: 'source', name: String(table.name || name.split('.').pop()).slice(0, 128), config: {sample: name}, position: {x: 40, y: 40}}], edges: []};
}
// Create › Table, Function and Model of open schema: the destination of each screen is already filled with the catalog and schema.
export function schemaCreateHref(kind, object) {
  const [catalog, schema] = String(object?.id || '').split('.');
  if (!catalog || !schema) throw new Error(phrase('Open a schema first.'));
  if (kind === 'Table') return `#/data-ingestion?${new URLSearchParams({source: 'files-create-or-modify-table', catalog, schema})}`;
  if (kind === 'Function') return `#/sql-editor?${new URLSearchParams({new: '1', catalog, schema, sql: `CREATE FUNCTION ${catalog}.${schema}.function_name(value STRING)\nRETURNS STRING\nCOMMENT 'Describe what this function returns'\nRETURN value`})}`;
  if (kind === 'Model') return `#/models?${new URLSearchParams({registry: 'catalog', new: '1', name: `${catalog}.${schema}.`})}`;
  throw new Error(phrase('Choose Table, Function or Model.'));
}
