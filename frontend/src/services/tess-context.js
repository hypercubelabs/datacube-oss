// The datasets Tess is told about: the tables the SQL names. When it names none (or none is found) the list is empty and the server picks the context itself.
// Resolved from the Catalog API; never invented. Cached for a short while.
import {catalogApi} from './catalog-api.js';

let cache = null, at = 0;
const MAX = 16;
export async function workspaceTables(signal) {
  if (cache && Date.now() - at < 30000) return cache;
  const rows = [];
  for (const catalog of await catalogApi.listCatalogs({signal})) {
    for (const schema of await catalogApi.listSchemas(catalog.name, signal)) {
      for (const table of await catalogApi.listTables(catalog.name, schema.name, signal)) if (table.datasetRef) rows.push(table);
      if (rows.length > 200) break;
    }
  }
  cache = rows; at = Date.now();
  return rows;
}
// Table names in FROM / JOIN, last part of a qualified name, without quotes.
export function tableNamesIn(sql) {
  const names = new Set();
  for (const match of String(sql ?? '').matchAll(/\b(?:from|join)\s+([`"\w.]+)/gi)) names.add(match[1].replace(/[`"]/g, '').split('.').pop().toLowerCase());
  return [...names];
}
export async function datasetRefs({sql = '', signal} = {}) {
  const all = await workspaceTables(signal), wanted = tableNamesIn(sql);
  const chosen = wanted.length ? all.filter(table => wanted.includes(table.name.toLowerCase())) : [];
  return chosen.slice(0, MAX).map(table => table.datasetRef);
}
export const forgetTables = () => { cache = null; };
