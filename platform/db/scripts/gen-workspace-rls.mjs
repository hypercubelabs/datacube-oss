// DAT-248 / ADR-28 (fatia 3b): generates the static SQL of the RESTRICTIVE policy by workspace for workspace-local tables with
// "pending" rls in platform/db/workspace-scoped-tables.json. Migration generated and committed (without EXECUTE); this script and proof of origin.
// Uso: node platform/db/scripts/gen-workspace-rls.mjs [--write [--number NNNN]] [--mark]
//   Without --write it just prints SQL (nothing on disk). With --write it creates a new migration per group (number: --number, or the next free).
//   The generator never changes an existing migration (applied migration does not change): if the destination file exists, abort.
//   --mark swaps "pendant" for true in JSON (only along with --write).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const listPath = fileURLToPath(new URL('../workspace-scoped-tables.json', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const suffix = '_workspace_rls.sql';
const file = JSON.parse(readFileSync(listPath, 'utf8'));
const pending = Object.entries(file.tables).filter(([, e]) => e.mode === 'workspace-local' && e.rls === 'pendente').map(([t]) => t).sort();
// No setting (workers, jobs, bootstrap, migrations) or with empty setting: the entire tenant, as before. With setting: only the workspace.
// nullif and obligatorio: after a local set_config, current_setting(..., true) returns '' and not NULL.
const expr = "nullif(current_setting('app.workspace_id', true), '') IS NULL OR workspace_id = current_setting('app.workspace_id', true)";
// Each table receives the policy in the group that creates it (the order of the migration runners ensures that it already exists; the upgrade tests,
// which take migrations from one point onward in the group, also take the policy together).
const created = new Map();
for (const group of readdirSync(migrationsDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
  for (const f of readdirSync(`${migrationsDir}${group}`).sort()) {
    if (f.endsWith(suffix)) continue;
    for (const m of readFileSync(`${migrationsDir}${group}/${f}`, 'utf8').matchAll(/CREATE (?:UNLOGGED )?TABLE (?:IF NOT EXISTS )?([a-z_]+\.[a-z_]+)/g)) if (!created.has(m[1])) created.set(m[1], group);
  }
}
const write = process.argv.includes('--write');
const numberIndex = process.argv.indexOf('--number');
const numberArg = numberIndex >= 0 ? process.argv[numberIndex + 1] : null;
if (numberArg !== null && !/^\d{4}$/.test(numberArg)) throw new Error('--number requires 4 digits (e.g.: 0125)');
if (process.argv.includes('--mark') && !write) throw new Error('--mark requires --write');
const byGroup = new Map();
for (const t of pending) {
  const group = created.get(t);
  if (!group) throw new Error(`${t}: no migration creates this table (CREATE TABLE schema.tabela)`);
  byGroup.set(group, [...(byGroup.get(group) ?? []), t]);
}
for (const [group, tables] of [...byGroup].sort()) {
  const files = readdirSync(`${migrationsDir}${group}`).sort();
  const maxNumber = Math.max(...files.map(f => Number(f.slice(0, 4))).filter(Number.isFinite));
  const number = numberArg ?? String(maxNumber + 1).padStart(4, '0');
  const outPath = `${migrationsDir}${group}/${number}${suffix}`;
  if (existsSync(outPath) || files.some(f => f.startsWith(`${number}_`))) throw new Error(`${outPath}: migration already exists; the generator does not change existing migration (use another --number)`);
  if (Number(number) <= maxNumber && numberArg) throw new Error(`${group}: --number ${number} nao e posterior a ultima migration (${maxNumber})`);
  const sql = [
    '-- DAT-248 / ADR-28 (fatia 3b): isolamento entre workspaces garantido pelo banco nas tabelas workspace-local deste grupo.',
    '-- Gerado por platform/db/scripts/gen-workspace-rls.mjs a partir de workspace-scoped-tables.json; SQL estatico, sem EXECUTE.',
    '-- A sessao de requisicao grava app.workspace_id com o workspace da identidade resolvida; sem o setting, o tenant inteiro (workers).',
    '-- Linha com workspace_id NULL ficaria invisivel em contexto de workspace (NULL nunca e verdadeiro); hoje nenhuma tabela aceita NULL.',
    ...tables.flatMap(t => [
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`,
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`,
      `CREATE POLICY workspace_isolation ON ${t} AS RESTRICTIVE FOR ALL USING (${expr}) WITH CHECK (${expr});`,
    ]),
    '',
  ].join('\n');
  if (write) {
    writeFileSync(outPath, sql, { flag: 'wx' }); // wx: fails if file exists, even in running
    console.log(`${tables.length} politicas em ${outPath}`);
  } else {
    console.log(`-- ${outPath} (nao gravado; use --write)
${sql}`);
  }
}
if (process.argv.includes('--mark')) {
  for (const t of pending) file.tables[t].rls = true;
  writeFileSync(listPath, JSON.stringify(file, null, 1) + '\n');
  console.log('inventory marked with rls: true');
}
