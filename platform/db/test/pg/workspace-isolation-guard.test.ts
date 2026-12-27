// DAT-248 / ADR-28: Insulation guard between workspaces of the same account. Every table with column workspace_id needs to be
// in platform/db/workspace-scoped-tables.json with isolation mode; table out of the list (or list with table that does not exist) fails.
// This list is the inventory that stops the creation of a second workspace (slice 3); 3a ranks, 3b creates RLS by workspace.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestDb } from './helpers.ts';
import type { TestDb } from './helpers.ts';

const listPath = fileURLToPath(new URL('../../workspace-scoped-tables.json', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
let db: TestDb;
before(async () => { db = await createTestDb(); });
after(async () => { await db.drop(); });

type Entry = { mode: string; rls?: boolean | 'pendente'; reason?: string };
const modes = ['workspace-local', 'metastore', 'tenant-wide'];
// 3b zeroed the to-dos: workspace-local new table is born with rls:true (RESTRICTIVE policy in app.workspace_id), never with 'pendant'.
const PENDENTE_MAX = 0;
// The identity tables (groups, invitations and access of support) already had their own policy by app.identity_workspace (PERMISSIVE); the guard accepts them as they are.
const identityPolicyTables = ['fundacao.workspace_groups', 'fundacao.workspace_invitations', 'fundacao.workspace_support_access'];

const readFile = () => JSON.parse(readFileSync(listPath, 'utf8')) as { reasons: Record<string, string>; tables: Record<string, Entry> };
const readListed = () => readFile().tables;
// Form errors of an inventory item (no database): valid mode; workspace-local requires true
function shapeErrors(table: string, e: Entry): string[] {
  if (!modes.includes(e.mode)) return [`${table}: modo inválido (${e.mode})`];
  if (e.mode === 'workspace-local' && e.rls !== true && e.rls !== 'pendente') return [`${table}: workspace-local precisa declarar rls (true ou "pendente")`];
  if (e.mode !== 'workspace-local' && e.rls !== undefined) return [`${table}: rls só vale em workspace-local`];
  return [];
}
async function scan() {
  const { rows } = await db.admin.query<{ t: string; scoped: boolean; restrictive: boolean; forced: boolean }>(
    `SELECT c.table_schema || '.' || c.table_name AS t,
            EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = c.table_schema AND p.tablename = c.table_name
                     AND (coalesce(p.qual,'') || coalesce(p.with_check,'')) ~ 'workspace_id|app\.(identity_)?workspace') AS scoped,
            EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = c.table_schema AND p.tablename = c.table_name AND p.permissive = 'RESTRICTIVE'
                     AND coalesce(p.qual,'') LIKE '%app.workspace_id%' AND coalesce(p.with_check,'') LIKE '%app.workspace_id%') AS restrictive,
            (SELECT c2.relrowsecurity AND c2.relforcerowsecurity FROM pg_class c2 WHERE c2.oid = (c.table_schema || '.' || c.table_name)::regclass) AS forced
       FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
      WHERE c.column_name = 'workspace_id' AND c.table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1`);
  const listed = readListed();
  return { rows, listed, missing: rows.map(r => r.t).filter(t => !(t in listed)), stale: Object.keys(listed).filter(t => !rows.some(r => r.t === t)) };
}

test('all table with workspace_id is in the inventory with a valid isolation mode', async () => {
  const { rows, listed, missing, stale } = await scan();
  assert.deepEqual(missing, [], `tabelas com workspace_id fora de platform/db/workspace-scoped-tables.json (declare mode: workspace-local com rls true|"pendente", metastore ou tenant-wide):
${JSON.stringify(missing)}`);
  assert.deepEqual(stale, [], 'list list list table that no longer exists');
  const { reasons } = readFile();
  const counts: Record<string, number> = {};
  let pendentes = 0;
  for (const [table, e] of Object.entries(listed)) {
    assert.deepEqual(shapeErrors(table, e), []);
    assert.ok(e.reason && reasons[e.reason], `${table}: no reason recorded in Reasons`);
    counts[e.mode] = (counts[e.mode] ?? 0) + 1;
    if (e.mode === 'workspace-local' && e.rls === 'pendente') pendentes++;
    if (e.mode === 'workspace-local' && e.rls === true) {
      const row = rows.find(r => r.t === table)!;
      assert.ok(row.scoped, `${table}: rls:true, but without policy that refers to workspace_id (pg_policies)`);
      assert.ok(row.forced, `${table}: workspace-local needs ROW LEVEL SECURITY on and off`);
      if (!identityPolicyTables.includes(table)) assert.ok(row.restrictive, `${table}: workspace-local needs RESTRICTIVE policy with app.workspace_id (USING and WITH CHECK)`);
    }
  }
  console.log(`mode isolation: ${JSON.stringify(counts)}; workspace-local with pending lr: ${pendentes}`);
  assert.equal(pendentes, PENDENTE_MAX, `To-dos (${pendentes}) above ceiling ${PENDENTE_MAX}: new workspace-local table should be born with rls:true`);
});

test('New workspace-local without rls makes the guard fail', () => {
  assert.deepEqual(shapeErrors('x.y', { mode: 'workspace-local' }).length, 1);
  assert.deepEqual(shapeErrors('x.y', { mode: 'workspace-local', rls: true }), []);
  assert.deepEqual(shapeErrors('x.y', { mode: 'metastore' }), []);
  assert.equal(shapeErrors('x.y', { mode: 'filter+test:pendente' }).length, 1);
});

test('new table with workspace_id out of inventory makes the guard fail', async () => {
  await db.admin.query('CREATE TABLE public.guarda_workspace_tmp (tenant_id text, workspace_id text)');
  try { assert.deepEqual((await scan()).missing, ['public.guarda_workspace_tmp']); } finally { await db.admin.query('DROP TABLE public.guarda_workspace_tmp'); }
});
