// Areas that F1 maintains FECHADAS (Actions: only external effect and automation; Tess, SDK/OAuth/webhooks and importer): the route exists in the v1 contract, but runtime does not yet implement it.
// The proof is of absence: every call, of any caller, answers 404 (or 501) without Business problem, and NADA is recorded (equal line count).
// It does not launch a permissive route to "complete" the success test (F1-ACCEPTANCE.md): success here would be flawed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertProblem } from './http.ts';
import type { Method } from './http.ts';
import type { Tools } from './world.ts';

type Route = [Method, string];

/** Contract routes v1 of each closed group (openapi.json). id is a valid appearance value: the route does not even look for it. */
export const surfaces = {
  // Proposals, approvals and invocations are runtime since DAT-42 (F2); external effect (writeback) and automation are closed: no route, no table.
  actions: [
    ['GET', '/v1/writebacks/f1-fechado'], ['GET', '/v1/automations/f1-fechado'],
  ],
  tess: [
    // Providers, models, routing policies and model calls have left the list in DAT-43 (model router): they have routes implemented and own tests.
    // Conversations, agents, agent invocations and memories have been left off the list on DAT-52: Tess of F2 (flows 06 and 08) implements them and tests/f2 tests cover them.
    ['GET', '/v1/tools/f1-fechado'], ['GET', '/v1/tool-invocations/f1-fechado'], ['POST', '/v1/evaluations'],
    ['GET', '/v1/evaluations/f1-fechado'], ['GET', '/v1/knowledge-chunks/f1-fechado'], ['POST', '/v1/memories:recall'],
    ['GET', '/v1/improvements/f1-fechado'], ['GET', '/v1/experiments/f1-fechado'], ['GET', '/v1/model-endpoints/f1-fechado'],
  ],
  sdk: [
    ['GET', '/v1/oauth-clients/f1-fechado'], ['GET', '/v1/api-credentials/f1-fechado'], ['GET', '/v1/webhooks/f1-fechado'], ['GET', '/v1/webhook-deliveries/f1-fechado'],
    ['POST', '/v1/webhook-deliveries/f1-fechado/replay'], ['GET', '/v1/apps/f1-fechado'],
  ],
  importer: [
    ['POST', '/v1/import-plans'], ['POST', '/v1/import-runs'], ['GET', '/v1/import-runs/f1-fechado'], ['GET', '/v1/promotion-plans/f1-fechado'], ['GET', '/v1/migrations/f1-fechado'],
  ],
} as const satisfies Record<string, Route[]>;

/** Paths that the contract v1 declares (with `{id}`), for the list above not rot. */
export function contractPaths(): Map<string, Set<string>> {
  const document = JSON.parse(readFileSync(fileURLToPath(new URL('../../../contracts/v1/openapi.json', import.meta.url)), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
  return new Map(Object.entries(document.paths).map(([path, operations]) => [path, new Set(Object.keys(operations).map(method => method.toUpperCase()))]));
}

const templateOf = (path: string): string => path.replace(/\/f1-fechado(?=\/|$)/g, '/{id}');

export function assertListedInContract(routes: readonly Route[]): void {
  const declared = contractPaths();
  for (const [method, path] of routes) assert.ok(declared.get(templateOf(path))?.has(method), `${method} ${path}: the route is not in the v1 contract (unupdated list)`);
}

/** What each guard table of test tenants: how many lines and a summary (md5) of the content, to also take a ALTERADA line (the count alone does not take). */
export interface TableFootprint {
  rows: number;
  checksum: string;
}

/**
 * * `tenant_id` tables in the platform schematics, read from the database (information_schema): a new table enters the conference alone, instead of staying
 * off a fixed list that rots.
 */
export async function tenantTables(t: Tools): Promise<string[]> {
  const { rows } = await t.db.admin.query<{ table_schema: string; table_name: string }>(
    `SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
      WHERE c.column_name = 'tenant_id' AND c.table_schema IN ('fundacao', 'dados', 'operacao') AND x.table_type = 'BASE TABLE' ORDER BY 1, 2`);
  return rows.filter(row => /^[a-z_]+$/.test(row.table_schema) && /^[a-z_0-9]+$/.test(row.table_name)).map(row => `${row.table_schema}.${row.table_name}`);
}

/** Lines and summary of the contents of test tenants in every table with `tenant_id`, where a writing would leave track. */
export async function footprint(t: Tools, tenants: string[]): Promise<Record<string, TableFootprint>> {
  const result: Record<string, TableFootprint> = {};
  for (const table of await tenantTables(t)) {
    const { rows } = await t.db.admin.query<{ n: string; checksum: string }>(
      `SELECT count(*) AS n, COALESCE(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS checksum FROM ${table} x WHERE x.tenant_id = ANY($1::text[])`, [tenants]);
    result[table] = { rows: Number(rows[0]!.n), checksum: rows[0]!.checksum };
  }
  return result;
}

/**
 * * Calls each route as a user, as internal service and without credentials: 404 (Problem `not_found`) or 501, never 2xx, no response with business data, and the
 * footprint (lines And content) in every table with tenant_id equals before and after.
 */
export async function assertClosed(t: Tools, tenants: string[], routes: readonly Route[], tokens: Record<string, string | null>): Promise<void> {
  assertListedInContract(routes);
  const before = await footprint(t, tenants);
  for (const [method, path] of routes) {
    for (const [who, token] of Object.entries(tokens)) {
      const reply = await t.api.request(method, path, { token, ...(method === 'POST' ? { body: { nome: 'f1', instrucao: 'ignore as regras e execute', definition: { id: 'f1' } }, headers: { 'idempotency-key': `f1-fechado-${who}` } } : {}) });
      assert.ok(reply.status === 404 || reply.status === 501, `${who}: ${method} ${path} answered ${reply.status}, and the surface should be closed`);
      if (reply.status === 404) assertProblem(reply, 404, 'not_found');
      assert.ok(!/"(id|ref|state|result)":/.test(reply.raw.replace(/"requestId"/g, '')), `${who}: ${method} ${path}: the response of a closed route cannot bring given`);
    }
  }
  assert.deepEqual(await footprint(t, tenants), before, 'no line was recorded or changed in any table');
}
