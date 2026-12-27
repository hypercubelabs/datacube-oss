// Automatic Tess (DAT-55) context: when the question arrives without tables (Home Ask, Code, panel without open table),
// the server looks for the most relevant tables that PESSOA can read, as Tess does in its workspace.
// Two sources, the two already filtered by the person's permission: the search (platform/search) and the list of the catalog.
// Only choose which datasets enter; the scheme (names and types, without rows) is mounted by `evidence`, which reapplies policy and columns.
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { ResourceRef } from '@datacube/contracts-ts';
import type { SearchService } from '@datacube/search';
import type { Context, Scope } from './store.ts';

/** Table and column limit per table that the automatic context sends to the model. */
export const AUTO_TABLES = 8;
export const AUTO_COLUMNS = 40;
const MAX_TERMS = 8;
const MAX_SCANNED = 300;
const MAX_ATTEMPTS = 16;

export interface DiscoveryPorts { catalog?: CatalogService; search?: Pick<SearchService, 'query'> }
export interface Candidate { datasetId: string; name: string; score: number }

const STOP = new Set(['qual', 'quais', 'quanto', 'quantos', 'quantas', 'quanta', 'valor', 'total', 'soma', 'media', 'mostre', 'liste', 'listar', 'mostrar',
  'para', 'por', 'com', 'sem', 'que', 'dos', 'das', 'nos', 'nas', 'uma', 'uns', 'umas', 'ser', 'tem', 'tenho', 'tenha', 'existe', 'existem', 'onde', 'como', 'quando', 'sobre', 'entre', 'minha', 'meu', 'meus', 'minhas', 'todos', 'todas', 'toda', 'todo', 'ultimos', 'ultimas', 'ultimo', 'ultima',
  'the', 'and', 'what', 'which', 'how', 'many', 'much', 'show', 'list', 'from', 'with', 'for', 'are', 'there', 'was', 'were', 'has', 'have', 'all', 'sum', 'count', 'select', 'where', 'group', 'order', 'limit', 'join', 'table', 'tabela', 'tabelas', 'dados']);

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Singular tosco (request -> request, customers -> client, items -> iten, orders -> order): enough to marry table names with the question. */
const stem = (word: string): string => (word.length > 4 && word.endsWith('s') ? word.slice(0, -1) : word);
const tokens = (text: string): string[] => plain(text).split(/[^a-z0-9]+/).filter(Boolean);

/** Useful words of the question, without accent, without common words and without repetition. */
export function termsOf(text: string): string[] {
  const seen = new Set<string>();
  for (const word of tokens(text)) {
    if (word.length < 3 || STOP.has(word) || /^[0-9]+$/.test(word)) continue;
    seen.add(stem(word));
    if (seen.size >= MAX_TERMS) break;
  }
  return [...seen];
}

/** How many words of the question appear in the name (catalogue.esquema.tabela) of the table; the name of the table weighs more than that of the scheme. */
export function nameScore(terms: readonly string[], name: { catalog: string; schema: string; table: string }): number {
  const table = tokens(name.table).map(stem), rest = [...tokens(name.schema), ...tokens(name.catalog)].map(stem);
  let score = 0;
  for (const term of terms) {
    if (table.some(t => t === term || (term.length >= 4 && (t.includes(term) || term.includes(t) && t.length >= 4)))) score += 3;
    else if (rest.some(t => t === term)) score += 1;
  }
  return score;
}

const refOf = (scope: Scope, datasetId: string, version: string): ResourceRef => ({ tenantId: scope.session.tenantId, workspaceId: scope.identity.principal.workspaceId, kind: 'dataset', id: datasetId, version });

/** Table readable by the person, by the list of the catalog (already filtered by policy). Limited: do not scan a giant workspace. */
async function listed(catalog: CatalogService, scope: Scope, ctx: Context, terms: readonly string[]): Promise<Candidate[]> {
  const { session: s, identity: i } = scope, found: Candidate[] = [];
  let scanned = 0;
  const catalogs = await catalog.listCatalogs(s, i, { limit: 20 }, ctx);
  for (const c of catalogs.items) {
    if (scanned >= MAX_SCANNED) break;
    const schemas = await catalog.listSchemas(s, i, c.name, { limit: 50 }, ctx);
    if (schemas instanceof Denied) continue;
    for (const schema of schemas.items) {
      if (scanned >= MAX_SCANNED) break;
      const tables = await catalog.listTables(s, i, c.name, schema.name, { limit: 100 }, ctx);
      if (tables instanceof Denied) continue;
      for (const table of tables.items) {
        scanned++;
        found.push({ datasetId: table.dataset.id, name: `${c.name}.${schema.name}.${table.name}`, score: nameScore(terms, { catalog: c.name, schema: schema.name, table: table.name }) });
      }
    }
  }
  return found;
}

/** Tables that the authorized search returns to the words of the question (the search already refuses what the person cannot read). */
async function searched(options: DiscoveryPorts, scope: Scope, ctx: Context, terms: readonly string[]): Promise<Candidate[]> {
  const { search, catalog } = options;
  if (!search || !catalog) return [];
  const { session: s, identity: i } = scope, found = new Map<string, Candidate>();
  for (const term of terms.slice(0, 6)) {
    let page;
    try { page = await search.query(s, i, { q: term, types: ['table'], limit: 20, sort: 'relevance' }, { requestId: ctx.requestId }); } catch { continue; }
    for (const item of page.items) {
      let datasetId: string | null = null, name = item.name ?? item.title;
      if (item.resource.kind === 'dataset') datasetId = item.resource.id;
      else if (item.resource.kind === 'table') {
        const [c, sc, t, ...extra] = item.resource.id.split('.');
        if (!c || !sc || !t || extra.length) continue;
        const access = await catalog.tableAccess(s, i, { catalog: c, schema: sc, table: t }, ctx);
        if (access instanceof Denied) continue;
        datasetId = access.datasetId; name = item.resource.id;
      }
      if (!datasetId) continue;
      const prior = found.get(datasetId);
      found.set(datasetId, { datasetId, name: prior?.name ?? name, score: (prior?.score ?? 0) + 2 });
    }
  }
  return [...found.values()];
}

/**
 * * Up to AUTO_TABLES datasets (current version) that one can read, the ones closest to the question first. Without any name matches, the
 * first readable tables of the catalog enter: the question may be general ("what data do I have?"). `usable` is
 * the final conference (the same as `evidence`): dataset that she refuses is jumped, never knocks down the question.
 */
export async function discoverDatasets(options: DiscoveryPorts, scope: Scope, question: string, ctx: Context, usable: (ref: ResourceRef) => Promise<boolean>): Promise<ResourceRef[]> {
  const catalog = options.catalog;
  if (!catalog) return [];
  const terms = termsOf(question), merged = new Map<string, Candidate>();
  const add = (list: Candidate[]) => { for (const item of list) { const prior = merged.get(item.datasetId); merged.set(item.datasetId, prior ? { ...prior, score: Math.max(prior.score, item.score) + (item.score > 0 && prior.score > 0 ? 1 : 0) } : item); } };
  try { add(await searched(options, scope, ctx, terms)); } catch { /* the search is only one of the sources */ }
  let all: Candidate[] = [];
  try { all = await listed(catalog, scope, ctx, terms); add(all); } catch { /* No list, no search */ }
  const ranked = [...merged.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const chosen = ranked.some(item => item.score > 0) ? ranked.filter(item => item.score > 0) : ranked;
  const result: ResourceRef[] = [];
  let attempts = 0;
  for (const item of chosen) {
    if (result.length >= AUTO_TABLES || attempts >= MAX_ATTEMPTS) break;
    attempts++;
    const head = await catalog.datasetHeadDetail(scope.session, scope.identity.principal.workspaceId, item.datasetId);
    if (!head) continue;
    const ref = refOf(scope, item.datasetId, `v${head.versionNo}`);
    if (await usable(ref)) result.push(ref);
  }
  return result;
}
