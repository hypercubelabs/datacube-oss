import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MigrationChecksumError, MigrationMissingError, defaultMigrationsDir, loadMigrations, migrate } from '../../src/index.ts';
import { createTestDb, type TestDb, removeMigrationsFrom } from './helpers.ts';

const first = 'fundacao/0001_fundacao.sql';
// All repository migrations in the order of application (increases with each task; tests do not fix the amount).
const all = loadMigrations().map(migration => migration.name);

async function withDb(fn: (db: TestDb) => Promise<void>): Promise<void> {
  const db = await createTestDb({ migrate: false });
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

function copyMigrations(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dc-migrations-'));
  cpSync(defaultMigrationsDir, dir, { recursive: true });
  return dir;
}

const exists = async (db: TestDb, table: string) => (await db.admin.query('SELECT to_regclass($1) AS t', [table])).rows[0].t !== null;

test('upgrade of workspace secret scopes preserves the previous vault and creates tables with FORCE RLS',()=>withDb(async db=>{
  const dir=copyMigrations();
  try{
    const pending=removeMigrationsFrom(dir,['dados/0066_workspace_secret_scopes.sql']);
    await migrate(db.adminUrl,{dir});
    await db.admin.query(`INSERT INTO fundacao.secrets(tenant_id,workspace_id,provider,secret_id,revision,key_id,nonce,ciphertext,created_by)
      VALUES('tenant-upgrade','ws-upgrade','local','catalog-secret-legacy','1','0123456789abcdef',decode(repeat('ab',12),'hex'),decode(repeat('cd',40),'hex'),'owner-upgrade')`);
    const before=(await db.admin.query("SELECT * FROM fundacao.secrets WHERE secret_id='catalog-secret-legacy'")).rows;
    assert.deepEqual((await migrate(db.adminUrl)).applied,pending);
    assert.deepEqual((await db.admin.query("SELECT * FROM fundacao.secrets WHERE secret_id='catalog-secret-legacy'")).rows,before);
    const secured=(await db.admin.query(`SELECT count(*)::int AS n FROM pg_class WHERE oid IN('dados.secret_scopes'::regclass,'dados.secret_scope_keys'::regclass) AND relrowsecurity AND relforcerowsecurity`)).rows[0]!.n;
    assert.equal(secured,2);
  }finally{rmSync(dir,{recursive:true,force:true});}
}));

test('applies migrations and registers name, SHA-256 checksum and date', () => withDb(async db => {
  const result = await migrate(db.adminUrl);
  assert.deepEqual(result, { applied: all, skipped: [] });
  const { rows } = await db.admin.query('SELECT name, checksum, applied_at FROM public.schema_migrations');
  assert.equal(rows.length, all.length);
  assert.equal(rows[0].name, first);
  assert.match(rows[0].checksum, /^[a-f0-9]{64}$/);
  assert.ok(rows[0].applied_at instanceof Date);
}));

test('Repeated migration is no-op', () => withDb(async db => {
  await migrate(db.adminUrl);
  const before = (await db.admin.query('SELECT name, checksum, applied_at FROM public.schema_migrations')).rows;
  const again = await migrate(db.adminUrl);
  assert.deepEqual(again, { applied: [], skipped: all });
  const after = (await db.admin.query('SELECT name, checksum, applied_at FROM public.schema_migrations')).rows;
  assert.deepEqual(after, before);
}));

test('DAT-73 upgrade fixes the existing definition without losing CHECKs or FORCE RLS', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    const pending = removeMigrationsFrom(dir, ['jobs/0003_revisions_cancel_tombstone.sql']);
    await migrate(db.adminUrl, { dir });
    const definition = { name: 'legado', tasks: [{ id: 'tarefa', kind: 'query' }], schedule: null };
    await db.admin.query(`INSERT INTO jobs.jobs (tenant_id, workspace_id, job_id, owner_subject_id, owner_kind, purpose, definition, schedule_state, next_run_at, created_at)
      VALUES ('tenant-upgrade','workspace-upgrade','job-upgrade','owner-upgrade','human','test',$1,'none',NULL,now())`, [definition]);
    await db.admin.query(`INSERT INTO jobs.job_runs (tenant_id, workspace_id, job_id, run_id, owner_subject_id, occurrence, expected_revision, trigger, scheduled_for, state, tasks, created_at, finished_at)
      VALUES ('tenant-upgrade','workspace-upgrade','job-upgrade','run-upgrade','owner-upgrade','manual:upgrade',1,'manual',NULL,'running','[]',now(),NULL)`);
    assert.deepEqual((await migrate(db.adminUrl)).applied, pending);
    assert.deepEqual((await db.admin.query('SELECT definition FROM jobs.job_runs WHERE run_id=$1', ['run-upgrade'])).rows[0]!.definition, definition);
    assert.equal((await db.admin.query(`SELECT conname FROM pg_constraint WHERE conrelid='jobs.job_runs'::regclass AND conname='job_runs_definition_check'`)).rowCount, 1);
    // The invalid line copies the migrated (the mandatory columns of later migrations come together) and only swap revision and tasks.
    await assert.rejects(db.admin.query(`INSERT INTO jobs.job_runs SELECT (jsonb_populate_record(NULL::jobs.job_runs, to_jsonb(r) || '{"run_id":"run-invalid","occurrence":"manual:invalid","expected_revision":0,"tasks":{}}'::jsonb)).*
      FROM jobs.job_runs r WHERE run_id = 'run-upgrade'`), /check constraint/);
    assert.equal((await db.admin.query(`SELECT relforcerowsecurity FROM pg_class WHERE oid='jobs.job_runs'::regclass`)).rows[0]!.relforcerowsecurity, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}));

test('0095 (M7): automation already indexed before migration receives the conference and new valid restriction', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    removeMigrationsFrom(dir, ['fundacao/0095_busca_automacoes.sql']);
    await migrate(db.adminUrl, { dir });
    await db.admin.query(`INSERT INTO fundacao.search_index (tenant_id, workspace_id, resource_kind, resource_id, resource_version, title, snippet, source_revision)
      VALUES ('tenant-m7','workspace-m7','automation','auto-legada','1','Automação legada','indexada antes da 0095',1)`);
    await migrate(db.adminUrl);
    assert.equal((await db.admin.query("SELECT revalidate_check FROM fundacao.search_index WHERE resource_id='auto-legada'")).rows[0]!.revalidate_check, 'automation');
    assert.equal((await db.admin.query("SELECT conname FROM pg_constraint WHERE conrelid='fundacao.search_index'::regclass AND conname='search_index_revalidate_check'")).rowCount, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}));

test('0124 (SRV-06/07): An existing database receives AI Gateway counters and FORCE RLS table Inference, and the conditioned upsert meets the limit', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    removeMigrationsFrom(dir, ['tess/0124_gateway_limites_e_inference.sql', 'tess/0125_workspace_rls.sql']);
    await migrate(db.adminUrl, { dir });
    assert.equal(await exists(db, 'tess.gateway_rate_windows'), false);
    await migrate(db.adminUrl);
    for (const table of ['tess.gateway_rate_windows', 'tess.inference_payload']) {
      assert.equal(await exists(db, table), true);
      assert.equal((await db.admin.query(`SELECT relforcerowsecurity FROM pg_class WHERE oid='${table}'::regclass`)).rows[0]!.relforcerowsecurity, true);
    }
    const upsert = `INSERT INTO tess.gateway_rate_windows AS w (tenant_id, workspace_id, endpoint_id, subject, window_start, calls, tokens) VALUES ('tenant-g','ws-g','ep','ana','2026-11-11T12:00:00Z',1,10)
      ON CONFLICT (tenant_id, workspace_id, endpoint_id, subject, window_start) DO UPDATE SET calls = w.calls + 1, tokens = w.tokens + 10 WHERE w.calls < 2`;
    assert.deepEqual([(await db.admin.query(upsert)).rowCount, (await db.admin.query(upsert)).rowCount, (await db.admin.query(upsert)).rowCount], [1, 1, 0]);
    await assert.rejects(db.admin.query(`INSERT INTO tess.inference_payload (tenant_id, workspace_id, record_id, endpoint_id, model_id, requester_id, request, response, request_truncated, response_truncated, latency_millis)
      VALUES ('tenant-g','ws-g','r1','ep','m','ana',repeat('x',9000),'ok',false,false,1)`), /check constraint/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}));

test('0126 (CAT-21): MCP server prior to migration follows siteless and location constraint valid', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    removeMigrationsFrom(dir, ['tess/0126_mcp_servers_in_schema.sql']);
    await migrate(db.adminUrl, { dir });
    await db.admin.query(`INSERT INTO tess.mcp_servers (tenant_id, workspace_id, server_id, name, url, auth_kind, egress_domains, created_by, updated_by)
      VALUES ('tenant-m124','ws-m124','mcp-legado','Servidor Legado','https://mcp.exemplo.example/mcp','none',ARRAY['mcp.exemplo.example'],'ana','ana')`);
    await migrate(db.adminUrl);
    const row = (await db.admin.query("SELECT name, catalog_name, schema_name, owner_subject_id, deleted_at FROM tess.mcp_servers WHERE server_id='mcp-legado'")).rows[0];
    assert.deepEqual(row, { name: 'Servidor Legado', catalog_name: null, schema_name: null, owner_subject_id: null, deleted_at: null });
    assert.equal((await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='tess.mcp_servers'::regclass")).rows[0].relforcerowsecurity, true);
    // Place without owner, or name outside the schema rule, is rejected by database.
    await assert.rejects(db.admin.query("UPDATE tess.mcp_servers SET catalog_name='main', schema_name='default', namespace_generation='1' WHERE server_id='mcp-legado'"), /mcp_servers_location/);
    await assert.rejects(db.admin.query("UPDATE tess.mcp_servers SET catalog_name='main', schema_name='default', namespace_generation='1', owner_subject_id='ana', owner_kind='human' WHERE server_id='mcp-legado'"), /mcp_servers_location/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}));

test('0127 (AIM-02): An existing database receives Document Parsing queue with FORCE RLS and only the system role sees tenant and state', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    removeMigrationsFrom(dir, ['tess/0127_document_parse_jobs.sql', 'tess/0128_workspace_rls.sql']);
    await migrate(db.adminUrl, { dir });
    assert.equal(await exists(db, 'tess.document_parse_jobs'), false);
    await migrate(db.adminUrl);
    assert.equal(await exists(db, 'tess.document_parse_jobs'), true);
    assert.equal((await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='tess.document_parse_jobs'::regclass")).rows[0].relforcerowsecurity, true);
    await assert.rejects(db.admin.query(`INSERT INTO tess.document_parse_jobs (tenant_id, workspace_id, job_id, volume_id, paths, destination, mode, language, requester_id, requester_kind, purpose, state)
      VALUES ('t','w','j','v','[]','{}','auto','auto','ana','human','p','queued')`), /check constraint/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}));

test('changed checksum is fatal error and nothing pending is applied', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    await migrate(db.adminUrl, { dir });
    writeFileSync(join(dir, 'fundacao/0001_fundacao.sql'), `${readFileSync(join(dir, 'fundacao/0001_fundacao.sql'), 'utf8')}\n-- alteração indevida\n`);
    writeFileSync(join(dir, 'fundacao/0099_pendente.sql'), 'CREATE TABLE public.nao_deve_existir (id integer);');
    await assert.rejects(migrate(db.adminUrl, { dir }), (error: unknown) => error instanceof MigrationChecksumError && error.migration === first);
    assert.equal(await exists(db, 'public.nao_deve_existir'), false);
    assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM public.schema_migrations')).rows[0].n, all.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test('migration applied without file is fatal error', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    await migrate(db.adminUrl, { dir });
    rmSync(join(dir, 'fundacao/0001_fundacao.sql'));
    writeFileSync(join(dir, 'fundacao/0099_outra.sql'), 'SELECT 1;');
    await assert.rejects(migrate(db.adminUrl, { dir }), (error: unknown) => error instanceof MigrationMissingError && error.migration === first);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test('migration with error undoes everything and does not record control', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    await migrate(db.adminUrl, { dir });
    writeFileSync(join(dir, 'fundacao/0099_falha.sql'), 'CREATE TABLE public.parcial (id integer); SELECT 1 / 0;');
    await assert.rejects(migrate(db.adminUrl, { dir }), /division by zero/);
    assert.equal(await exists(db, 'public.parcial'), false);
    assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM public.schema_migrations')).rows[0].n, all.length);
    // Fixed file, same migration passes and is applied once.
    writeFileSync(join(dir, 'fundacao/0099_falha.sql'), 'CREATE TABLE public.parcial (id integer);');
    assert.deepEqual(await migrate(db.adminUrl, { dir }), { applied: ['fundacao/0099_falha.sql'], skipped: all });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));

test('two concurrent migration processes apply each migration only once', () => withDb(async db => {
  const [a, b] = await Promise.all([migrate(db.adminUrl), migrate(db.adminUrl)]);
  assert.equal(a.applied.length + b.applied.length, all.length);
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM public.schema_migrations')).rows[0].n, all.length);
}));

test('CRLF line breaks do not change checksum (Windows checkout)', () => withDb(async db => {
  const dir = copyMigrations();
  try {
    await migrate(db.adminUrl, { dir });
    const file = join(dir, 'fundacao/0001_fundacao.sql');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
    assert.deepEqual(await migrate(db.adminUrl, { dir }), { applied: [], skipped: all });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}));
