// fundacao/0006 (DAT-34): System role only reads the agenda, and the database rules that support fencing and "without partial receipt".
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { Database } from '../../src/index.ts';
import { createTestDb, digestA, rowFor, seedTenant, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seedTenant(app, A);
  await seedTenant(app, B);
});
after(async () => { await db.drop(); });

const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
const exec = (tenant: string, sql: string, values?: unknown[]) => app.withTenant(tenant, s => s.query(sql, values));

async function asSystem<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: db.systemUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

test('system role: sees the schedule of all tenants and nothing else', async () => {
  await asSystem(async client => {
    const runs = await client.query('SELECT tenant_id, run_id, state, pool_id, queued_at FROM fundacao.runs ORDER BY tenant_id');
    assert.deepEqual(runs.rows.map(r => r.tenant_id), [A, B]);
    const attempts = await client.query('SELECT tenant_id, attempt_id, state, expires_at FROM fundacao.run_attempts ORDER BY tenant_id');
    assert.deepEqual(attempts.rows.map(r => r.tenant_id), [A, B]);
    // Columns out of the agenda (spec with Main, receipt, failure) and other tables: denied by database.
    for (const sql of [
      'SELECT spec FROM fundacao.runs',
      'SELECT * FROM fundacao.runs',
      'SELECT receipt FROM fundacao.runs',
      'SELECT claimed_by FROM fundacao.run_attempts',
      'SELECT * FROM fundacao.memberships',
      'SELECT * FROM fundacao.secrets',
      'SELECT * FROM fundacao.audit',
      'SELECT * FROM fundacao.artifacts',
    ]) await assert.rejects(client.query(sql), sqlState('42501'), sql);
  });
});

test('system role does not write, does not delete and does not turn the application role', async () => {
  await asSystem(async client => {
    for (const sql of [
      "UPDATE fundacao.runs SET state = 'canceled'",
      'DELETE FROM fundacao.runs',
      "INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id) VALUES ('tenant-a', 'ws', 'x')",
      "UPDATE fundacao.run_attempts SET state = 'expired'",
      'SET ROLE datacube_app',
      'SET ROLE fundacao_owner',
      'ALTER ROLE datacube_system BYPASSRLS',
    ]) await assert.rejects(client.query(sql), sqlState('42501'), sql);
  });
  const roles = await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'datacube_system'");
  assert.deepEqual(roles.rows[0], { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_system'")).rows[0].n, 0);
});

test('the application goes on without seeing the other tenant even with the system policy (the exception is only the system role)', async () => {
  const runs = await exec(A, 'SELECT tenant_id FROM fundacao.runs');
  assert.deepEqual(runs.rows, [{ tenant_id: A }]);
});

test('only the completed run has receipt, and every completed run has receipt', async () => {
  const receipt = '{"id":"r"}';
  await assert.rejects(exec(A, "UPDATE fundacao.runs SET state = 'succeeded', finished_at = clock_timestamp() WHERE run_id = 'run-seed'"), sqlState('23514'));
  await assert.rejects(exec(A, "UPDATE fundacao.runs SET receipt = $1::jsonb WHERE run_id = 'run-seed'", [receipt]), sqlState('23514'));
  await exec(A, "UPDATE fundacao.runs SET state = 'succeeded', receipt = $1::jsonb, finished_at = clock_timestamp() WHERE run_id = 'run-seed'", [receipt]);
  await assert.rejects(exec(A, "UPDATE fundacao.runs SET state = 'failed' WHERE run_id = 'run-seed'"), sqlState('23514'));
});

test('failure and expiration require trouble; terminal state requires finished_at', async () => {
  await assert.rejects(exec(B, "UPDATE fundacao.runs SET state = 'failed', finished_at = clock_timestamp() WHERE run_id = 'run-seed'"), sqlState('23514'));
  await assert.rejects(exec(B, "UPDATE fundacao.runs SET state = 'canceled' WHERE run_id = 'run-seed'"), sqlState('23514'));
  await exec(B, 'UPDATE fundacao.runs SET state = \'failed\', failure = \'{"code":"x"}\'::jsonb, finished_at = clock_timestamp() WHERE run_id = \'run-seed\'');
});

test('At most a live attempt for run and the fencing token does not repeat itself', async () => {
  const insert = (id: string, number: number, fencing: number, state: string) => exec(A,
    `INSERT INTO fundacao.run_attempts (tenant_id, workspace_id, run_id, attempt_id, number, fencing_token, state, issued_at, heartbeat_at, expires_at, deadline_at, finished_at)
     VALUES ($1, 'ws', 'run-seed', $2, $3, $4, $5, clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp(), CASE WHEN $5 IN ('succeeded','failed','canceled','expired') THEN clock_timestamp() END)`,
    [A, id, number, fencing, state]);
  await insert('att-vivo-1', 10, 10, 'preparing');
  await assert.rejects(insert('att-vivo-2', 11, 11, 'running'), sqlState('23505'));
  // Even fencing in a closed attempt is also refused: the token is never reused.
  await assert.rejects(insert('att-morta', 12, 10, 'expired'), sqlState('23505'));
  await insert('att-morta', 12, 12, 'expired');
});

test('try only has worker along with who removed it', async () => {
  await assert.rejects(exec(A, "UPDATE fundacao.run_attempts SET worker_id = 'w1' WHERE attempt_id = 'att-vivo-1'"), sqlState('23514'));
  await exec(A, "UPDATE fundacao.run_attempts SET worker_id = 'w1', claimed_by = 'svc' WHERE attempt_id = 'att-vivo-1'");
});

test('artifact: with body, the manifesto digest is the body SHA-256; published does not change or erase', async () => {
  const body = 'def main(p, s):\n    return 1\n';
  const sha = (await db.admin.query("SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS h", [body])).rows[0].h;
  const insert = (digest: string) => exec(A, "INSERT INTO fundacao.artifacts (tenant_id, workspace_id, artifact_id, version, kind, manifest, content) VALUES ($1, 'ws', 'fn-1', '1', 'action', $2::jsonb, $3)", [A, JSON.stringify({ digest }), body]);
  await assert.rejects(insert(digestA), sqlState('23514'));
  await insert(`sha256:${sha}`);
  await assert.rejects(exec(A, "UPDATE fundacao.artifacts SET content = 'x' WHERE artifact_id = 'fn-1'"), sqlState('42501'));
  await assert.rejects(exec(A, "DELETE FROM fundacao.artifacts WHERE artifact_id = 'fn-1'"), sqlState('42501'));
});

test('secret: only revocation is UPDATE; revision does not change and nothing is deleted; encrypted value has minimum size', async () => {
  await assert.rejects(exec(A, "UPDATE fundacao.secrets SET ciphertext = decode(repeat('01', 32), 'hex')"), sqlState('42501'));
  await assert.rejects(exec(A, 'DELETE FROM fundacao.secrets'), sqlState('42501'));
  const bad = rowFor('secrets', A, 'curto');
  await assert.rejects(exec(A, bad.text.replace("decode(repeat('00', 32), 'hex')", "decode('00', 'hex')"), bad.values), sqlState('23514'));
  await exec(A, "UPDATE fundacao.secrets SET revoked_at = clock_timestamp() WHERE secret_id = 'sec-seed'");
});

test('run history: application does not erase runs, attempts, engines or pools', async () => {
  for (const table of ['runs', 'run_attempts', 'engines', 'compute_pools']) {
    await assert.rejects(exec(A, `DELETE FROM fundacao.${table}`), sqlState('42501'), table);
  }
  // Run identity columns do not change: tenant, motor, pool, owner and specification are fixed.
  for (const column of ['tenant_id', 'engine_id', 'pool_id', 'subject_id', 'spec', 'spec_digest', 'request_id']) {
    await assert.rejects(exec(A, `UPDATE fundacao.runs SET ${column} = ${column}`), sqlState('42501'), column);
  }
});
