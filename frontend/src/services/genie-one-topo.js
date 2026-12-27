// B5 (DAT-248): What the top of Tess shows comes from the server, never fixed text.
// - Suggestions from the Home field: actual tables of Catalog that the person sees. Without table, the field shows only the standard text.
// - Compute: the actual SQL warehouses (GET /v1/compute-pools). Tess still does not accept a computer choice per conversation; the server decides.
import {phrase} from '../core/i18n.js';
import {workspaceTables} from './tess-context.js';
import {computePools} from './compute-pools-api.js';

export const COMPOSER_HINT = phrase('Ask a question, @ for objects, / for skills...');
const MAX_TABLES = 3;
const TEMPLATES = [name => phrase`Give me a quick overview of ${name}`, name => phrase`What are the main trends in ${name}?`];

/** Example phrases from real table names (two per table, up to three tables). */
export function promptsFor(tables) {
  const names = [];
  for (const table of Array.isArray(tables) ? tables : []) {
    const full = [table?.catalog, table?.schema, table?.name].filter(Boolean).join('.');
    if (table?.catalog && table.catalog !== 'system' && table?.name && !names.includes(full)) names.push(full);
    if (names.length >= MAX_TABLES) break;
  }
  return names.flatMap(name => TEMPLATES.map(make => make(name)));
}

const state = {prompts: [], pools: [], poolsStatus: 'idle'};
export const genieOneTopo = {
  prompts: () => state.prompts,
  /** Home field Hint: the suggestion of `index` index or the default text. */
  hint(index) { return state.prompts.length ? state.prompts[Math.abs(Number(index) || 0) % state.prompts.length] : COMPOSER_HINT; },
  async loadPrompts(signal) {
    try { state.prompts = promptsFor(await workspaceTables(signal)); } catch (error) { if (error?.name === 'AbortError') throw error; state.prompts = []; }
    return state.prompts;
  },
  pools: () => state.pools,
  poolsStatus: () => state.poolsStatus,
  async loadPools(signal) {
    state.poolsStatus = 'loading';
    try { state.pools = (await computePools.list({signal})).map(pool => ({id: pool.id, name: pool.name, status: pool.status})); state.poolsStatus = 'ready'; }
    catch (error) { if (error?.name === 'AbortError') throw error; state.pools = []; state.poolsStatus = 'error'; }
    return state.pools;
  }
};
