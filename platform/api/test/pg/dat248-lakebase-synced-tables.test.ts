// DAT-248 (CAT-16): Synced table of Datacube Database (Snapshot) against actual Postgres. Covers: create and synchronize a Catalog table with varied types
// (lines and types checked in Postgres), read-only destination (INSERT person failure, writeRow 409), duplicate key, unsupported type, loss of
// Access (source_access_denied), Atomic Sync now, DELETE that deletes the table, other tenant and lack of Can manage. The engine of the Catalog is simulated, but the request passes
// through engineSource and the actual checkBudget with the standard installation limit (1 MiB input, 16 MiB output); the authorized reader is the actual one.
// Page: a table of several MiB (larger than a read of the default pool) is copied in N key readings, with equal count and checksum; the change of version of the source and a
// policy that goes on to be true in the middle makes the sync fail without swap. The simulated engine understands the page SQL (WHERE "id" >= n ORDER BY ... LIMIT n).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { Denied, unwrap } from '@datacube/catalog';
import type { LogicalColumn, TypedValue } from '@datacube/contracts-ts';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { resolveRunsConfig } from '@datacube/runs';
import { checkBudget } from '../../../runs/src/spec.ts';
import { Refusal } from '@datacube/contracts-ts';
import { dat100World, A, B, WS } from './dat100-world.ts';
import { lakebaseHost } from '../../src/lakebase/host.ts';
import { engineSource } from '../../src/lakebase/synced.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
const str = (value: string): TypedValue => ({ type: 'string', value });
const int = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
const nul: TypedValue = { type: 'null', value: null };
const principal = (subject: string, kind: 'human' | 'service') => ({
  principal: { tenantId: A, workspaceId: WS, subjectId: subject, subjectKind: kind, groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
}) as never;
const fullColumns: LogicalColumn[] = [
  { name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true },
  { name: 'total', type: 'decimal', nullable: true, precision: 12, scale: 2 }, { name: 'criado', type: 'timestamp', nullable: true, timezone: 'UTC' },
  { name: 'ativo', type: 'boolean', nullable: true }, { name: 'dia', type: 'date', nullable: true }, { name: 'taxa', type: 'double', nullable: true }, { name: 'bin', type: 'binary', nullable: true },
] as LogicalColumn[];
const names = fullColumns.map(c => c.name);

test('Datacube Database: synced table Snapshot (DAT-248, CAT-16)', { skip: !ADMIN_URL }, async () => {
  const url = new URL(ADMIN_URL);
  const host = lakebaseHost({ adminUrl: ADMIN_URL, publicHost: url.hostname, publicPort: Number(url.port || 5432), sslmode: 'disable' });
  const serverVersion = await host.version();
  assert.ok(serverVersion);
  // Simulated engine: each run records a result of truth in the Catalog with the current lines of fixture; the reader is authorized.
  let datasetColumns: LogicalColumn[] = fullColumns;
  let fixture: TypedValue[][] = [];
  let engine: 'ok' | 'failed' = 'ok';
  let worldRef: Awaited<ReturnType<typeof dat100World>> | null = null;
  const runsConfig = resolveRunsConfig();
  // Standard installation SQL Pool (compact-database on 8470): is ELE the actual limit, below the installation limit (checkBudget uses the smallest of the two).
  const pool = { cpuMillis: 60_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 120, inputBytes: 1024 ** 2, outputBytes: 1024 ** 2, egressHosts: [] as string[], maxCalls: 0 };
  let refusedBudgets = 0;
  const savedSql = new Map<string, string>(), failedRuns = new Set<string>(), pageLog: Array<{ rows: number; bytes: number; failed: boolean }> = [];
  let onRun: ((n: number) => Promise<void>) | null = null, runsSeen = 0;
  const requested: Array<{ inputBytes: number; outputBytes: number; memoryBytes: number }> = [];
  const fakeQueries = {
    async get(_s: never, _i: never, queryId: string) { return savedSql.has(queryId) ? {} : new Denied(404, 'not_found'); },
    async save(_s: never, _i: never, saved: { queryId: string; sql: string }) { savedSql.set(saved.queryId, saved.sql); return {}; },
    async run(s: never, i: never, request: { budget: never; inputs: Array<{ resource?: unknown } & Record<string, unknown>> }, _key: string, ctx: never) {
      // Like the real RunsService, the budget refusal is LANCED (does not return in outcome.refusal).
      try { checkBudget(request.budget, runsConfig, pool, false); } catch (error) { if (error instanceof Refusal) refusedBudgets++; throw error; }
      requested.push(request.budget);
      runsSeen++;
      const at = runsSeen;
      // Like the engine: ORDER BY id, WHERE "id" >= n and LIMIT n from the saved SQL; higher output than the budget makes the run fail.
      const text = savedSql.get((request as unknown as { query: { id: string } }).query.id) ?? '';
      let rows = fixture;
      const params = (request as unknown as { parameters: Record<string, { value: string }> }).parameters, from = /WHERE/.test(text) ? params['k0'] : undefined, limit = params['page_limit'];
      if (/ORDER BY/.test(text)) rows = [...rows].sort((a, b) => Number((a[0] as { value: string }).value) - Number((b[0] as { value: string }).value));
      if (from) rows = rows.filter(r => BigInt((r[0] as { value: string }).value) >= BigInt(from.value));
      if (limit) rows = rows.slice(0, Number(limit.value));
      const ref = request.inputs[0] as never;
      const stored = unwrap(await worldRef!.catalog.storeResult(s, i, {
        run: { tenantId: (s as { tenantId: string }).tenantId, workspaceId: (i as { principal: { workspaceId: string } }).principal.workspaceId, kind: 'run', id: `run-${randomBytes(4).toString('hex')}`, version: 'v1' }, snapshot: ref,
        schema: { schemaVersion: 'v1', columns: datasetColumns }, rows,
      }, ctx));
      const bytes = JSON.stringify(rows).length, failed = bytes > (request.budget as unknown as { outputBytes: number }).outputBytes;
      if (failed) failedRuns.add(stored.resultId);
      pageLog.push({ rows: rows.length, bytes, failed });
      if (onRun) await onRun(at); // after saving the result of this page: the change is worth from the next
      return { ok: true, value: { run: { ref: { id: stored.resultId } } } };
    },
  };
  const source = engineSource({
    queries: fakeQueries as never,
    runs: { config: runsConfig, async getRun(_s: never, _i: never, runId: string) { return { ok: true, value: { state: engine === 'ok' && !failedRuns.has(runId) ? 'succeeded' : 'failed', ...(engine === 'failed' ? { failure: { code: 'quota_exceeded', status: 429, details: [{ field: 'run.inputs', reason: 'denied' }] } } : {}) } }; } } as never,
  });
  let beforeFinish: (() => Promise<void>) | null = null;
  const extra = { secrets: createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } }), lakebase: host, syncedSource: source, syncedOptions: { beforeFinish: async () => { await beforeFinish?.(); } } };
  const w = await dat100World(extra);
  worldRef = w;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const physicals: string[] = [], extraRoles: string[] = [];
  let n = 0;
  const key = () => `st-${++n}`;
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const tickOnce = async () => {
    const item = w.schedulables.find(x => x.kind === 'lakebase-synced')!;
    assert.ok(item, 'bookable registered');
    return w.app.withTenant(A, s => item.tick(s, { requestId: 'st-tick' })) as Promise<number>;
  };
  const openRows = async () => (await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM dados.lakebase_synced_tables WHERE state IN ('PROVISIONING','SYNCING')"))).rows[0]!.n as number;
  const tick = async () => { for (let k = 0; k < 150; k++) { await tickOnce(); if (!await openRows()) return; await sleep(200); } };
  try {
    // ---- Design, catalog, source table and permissions ----
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-lakebase-create', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'lakebase_project' }, operations: ['create'] }));
    let r = await w.call('POST', '/v1/lakebase/projects', { name: 'st-db', pgVersion: serverVersion }, 'ana', { 'idempotency-key': key() });
    assert.equal(r.statusCode, 201, r.body);
    const project = r.json();
    const physical = project.connection.database as string;
    physicals.push(physical);
    const base = `/v1/lakebase/projects/${project.id}`;
    const sql = async (text: string, user = 'ana') => {
      const out = await w.call('POST', `${base}/statements`, { sql: text }, user, { 'if-match': `"${(await w.call('GET', base, undefined, 'ana')).json().revision}"`, 'idempotency-key': key() });
      return out;
    };
    // All rules are in the year (the world's have only the id column): the full rule below expands the columns and, when repealed, the integral reading disappears.
    const grant = (operations: string[], columns: string[]) => w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-sync-full', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' }, operations, allowedColumns: columns }));
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'svc-writer-dataset', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: names }));
    r = await w.call('POST', '/v1/catalogs', { name: 'lake' }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    r = await w.call('POST', '/v1/catalogs/lake/schemas', { name: 'bronze' }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    const tables: Record<string, string> = {};
    const makeTable = async (table: string, columns: LogicalColumn[], schema = 'bronze') => {
      datasetColumns = columns;
      r = await w.call('POST', '/v1/connectors', { name: table, adapter: 'file', classification: 'internal', dedupeKeys: [], schemaDrift: 'reject',
        file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'lake', schema, table } }, 'ana');
      assert.equal(r.statusCode, 201, r.body);
      const datasetId = (await w.app.withTenant(A, s => s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE table_name = $1', [table]))).rows[0]!.dataset_id;
      await w.app.withTenant(A, async s => unwrap(await w.catalog.commitSnapshot(s, principal('svc-writer', 'service'), {
        commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: `snap-${table}`, metadataDigest: `sha256:${'1'.repeat(64)}`, runId: `seed-${table}`, attemptId: 'a1', fencingToken: 1, idempotencyKey: `commit-${table}`, validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
        schema: { schemaVersion: 'v1', columns }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: `b-${table}`, version: 'v1' },
      }, { requestId: 'seed' })));
      tables[table] = datasetId;
    };
    await makeTable('vendas', fullColumns);
    await grant(['read'], names);
    fixture = [
      [int(1), str('Ana'), { type: 'decimal', value: '10.50' }, { type: 'timestamp', value: '2026-11-07T10:00:00Z', timezone: 'UTC' }, { type: 'boolean', value: true }, { type: 'date', value: '2026-11-07' }, { type: 'double', value: '1.5' }, { type: 'binary', encoding: 'base64', value: 'AQID' }],
      [int(2), nul, nul, nul, nul, nul, nul, nul],
      [int(3), str("O'Brien \"x\""), { type: 'decimal', value: '-3.00' }, { type: 'timestamp', value: '2026-01-01T00:00:00Z', timezone: 'UTC' }, { type: 'boolean', value: false }, { type: 'date', value: '2026-01-01' }, { type: 'double', value: '0.1' }, { type: 'binary', encoding: 'base64', value: '' }],
    ];
    const create = (body: unknown, user = 'ana', headers: Record<string, string> = {}) => w.call('POST', '/v1/synced-tables', body, user, { 'idempotency-key': key(), ...headers });
    const request = (table = 'vendas', pk = ['id'], branch?: string) => ({ source: { catalog: 'lake', schema: 'bronze', table }, projectId: project.id, primaryKey: pk, mode: 'SNAPSHOT', ...(branch ? { branch } : {}) });
    const pgRows = async (text: string) => (await sql(text)).json().results.at(-1) as { rows: (string | null)[][] };
    const get = async (id: string, user = 'ana') => w.call('GET', `/v1/synced-tables/${id}`, undefined, user);

    // ---- Validations of the application ----
    assert.equal((await create({ ...request(), mode: 'CONTINUOUS' })).statusCode, 400);
    assert.equal((await create(request('vendas', ['nao_existe']))).statusCode, 400, 'key out of columns');
    assert.equal((await create(request('vendas', []))).statusCode, 400, 'mandatory key');
    assert.equal((await create(request('fantasma'))).statusCode, 404, 'origem inexistente');
    // No Can manage in the project: 404 (no reading) and 403 (only Can use).
    assert.equal((await create(request(), 'bob')).statusCode, 404);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bob-lakebase-use', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'lakebase_project', id: project.id }, operations: ['read', 'execute'] }));
    assert.equal((await create(request(), 'bob')).statusCode, 403);

    // ---- Create and sync ----
    r = await create(request());
    assert.equal(r.statusCode, 202, r.body);
    const created = r.json();
    assert.equal(created.state, 'PROVISIONING'); assert.equal(created.target.schema, 'bronze'); assert.equal(created.target.table, 'vendas'); assert.equal(created.target.branch, 'production');
    assert.match(r.headers.location as string, new RegExp(`/v1/synced-tables/${created.id}$`));
    assert.equal((await create(request())).statusCode, 409, 'mesmo destino');
    await tick();
    r = await get(created.id);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().state, 'ONLINE', r.body); assert.equal(r.json().rowCount, '3'); assert.ok(r.json().lastSyncedAt); assert.equal(r.json().source.snapshotId, 'snap-vendas');
    assert.equal(runsSeen, 1, 'the table that fits in an output is read on one page only (one engine execution)');
    assert.ok(requested.length > 0 && requested.every(b => b.inputBytes <= pool.inputBytes && b.outputBytes <= pool.outputBytes && b.memoryBytes <= pool.memoryBytes), 'reading asks budget within the pool ceiling');
    assert.ok(refusedBudgets > 0, 'the first budget (larger) was refused by admission and reading went down the stairs.');
    let out = await pgRows('SELECT id, nome, total, criado, ativo, dia, taxa, encode(bin, \'hex\') FROM bronze.vendas ORDER BY id');
    assert.deepEqual(out.rows, [['1', 'Ana', '10.50', '2026-11-07 10:00:00+00', 't', '2026-11-07', '1.5', '010203'], ['2', null, null, null, null, null, null, null],
      ['3', 'O\'Brien "x"', '-3.00', '2026-01-01 00:00:00+00', 'f', '2026-01-01', '0.1', '']]);
    out = await pgRows("SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'bronze' AND table_name = 'vendas'");
    assert.equal(out.rows[0]![0], 'id:bigint,nome:text,total:numeric,criado:timestamp with time zone,ativo:boolean,dia:date,taxa:double precision,bin:bytea');
    out = await pgRows("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = 'bronze.vendas'::regclass AND i.indisprimary");
    assert.deepEqual(out.rows, [['id']], 'primary key');
    // Internal role: the schema and table owner is <physical>_sync, never the project owner.
    out = await pgRows("SELECT pg_get_userbyid(c.relowner), pg_get_userbyid(n.nspowner) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'bronze' AND c.relname = 'vendas'");
    assert.deepEqual(out.rows, [[`${physical}_sync`, `${physical}_sync`]]);
    assert.equal((await admin.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [`${physical}_sync`])).rows[0].rolcanlogin, false);
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'bronze' AND tablename <> 'vendas'")).rows[0].n, 0, 'no temporary table left');

    // ---- Destination read only ----
    for (const stmt of ["INSERT INTO bronze.vendas (id) VALUES (99)", "UPDATE bronze.vendas SET nome = 'x'", "DELETE FROM bronze.vendas", "TRUNCATE bronze.vendas", "DROP TABLE bronze.vendas", "ALTER TABLE bronze.vendas ADD COLUMN x int"]) {
      r = await sql(stmt);
      assert.equal(r.statusCode, 422, `${stmt}: ${r.body}`);
      assert.match(r.json().message, /permission denied|must be owner|Read-only/, stmt);
    }
    out = await pgRows('SELECT count(*) FROM bronze.vendas');
    assert.deepEqual(out.rows, [['3']]);
    // The trigger is even for those who have privilege: even a superuser other than the inner role is barred.
    const sup = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${physical}$1`) });
    await sup.connect();
    try { await assert.rejects(sup.query("INSERT INTO bronze.vendas (id) VALUES (99)"), /Read-only: synced table/); } finally { await sup.end(); }
    r = await w.call('POST', `${base}/tables/bronze/vendas/rows`, { op: 'insert', key: {}, values: { id: '99' } }, 'ana', { 'idempotency-key': key() });
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().message, /Read-only: synced table/);
    r = await w.call('POST', `${base}/tables/bronze/vendas/rows`, { op: 'delete', key: { id: '1' }, values: {} }, 'ana', { 'idempotency-key': key() });
    assert.equal(r.statusCode, 409, r.body);
    // The owner (and who acts like him) reads and can pass on SELECT; nothing else.
    out = await pgRows('SELECT count(*) FROM bronze.vendas');
    assert.deepEqual(out.rows, [['3']]);
    out = await pgRows("SELECT has_table_privilege(current_user, 'bronze.vendas', 'INSERT'), has_table_privilege(current_user, 'bronze.vendas', 'SELECT')");
    assert.deepEqual(out.rows, [['f', 't']]);

    // ---- listing ----
    r = await w.call('GET', `/v1/synced-tables?projectId=${project.id}`, undefined, 'ana');
    assert.equal(r.statusCode, 200, r.body); assert.deepEqual(r.json().items.map((x: { id: string }) => x.id), [created.id]);
    r = await w.call('GET', '/v1/synced-tables?catalog=lake&schema=bronze&table=vendas', undefined, 'ana');
    assert.deepEqual(r.json().items.map((x: { id: string }) => x.id), [created.id]);
    assert.equal((await w.call('GET', '/v1/synced-tables', undefined, 'ana')).statusCode, 400);
    assert.equal((await w.call('GET', `/v1/synced-tables?projectId=${project.id}`, undefined, 'bob')).statusCode, 200, 'Can use list');
    assert.equal((await get(created.id, 'bob')).statusCode, 200);
    assert.deepEqual((await w.call('GET', '/v1/synced-tables?catalog=lake&schema=bronze&table=vendas', undefined, 'admin', {}, B)).json().items ?? [], [], 'another tenant doesn\'t see');
    assert.equal((await w.call('GET', `/v1/synced-tables/${created.id}`, undefined, 'ana', {}, B)).statusCode, 404, 'Other tenant: 404');

    // ---- Sync now: atomic exchange ----
    const revision = async () => (await get(created.id)).json().revision as number;
    let seen: string[][] = [];
    const watcher = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${physical}$1`) });
    await watcher.connect();
    fixture = [[int(1), str('Ana Maria'), nul, nul, nul, nul, nul, nul], [int(5), str('Novo'), nul, nul, nul, nul, nul, nul]];
    assert.equal((await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'bob', { 'if-match': `"${await revision()}"`, 'idempotency-key': key() })).statusCode, 403);
    assert.equal((await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': '"999"', 'idempotency-key': key() })).statusCode, 409, 'old revision');
    r = await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key() });
    assert.equal(r.statusCode, 202, r.body); assert.equal(r.json().state, 'SYNCING');
    assert.equal((await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': `"${r.json().revision}"`, 'idempotency-key': key() })).statusCode, 409, 'syncing already');
    // As the new load happens, anyone who reads sees the old content complete or the new complete, never the middle.
    const reading = (async () => { for (let k = 0; k < 40; k++) seen.push((await watcher.query("SELECT string_agg(id::text, ',' ORDER BY id) FROM bronze.vendas")).rows.map(x => x.string_agg)); })();
    await tick();
    await reading;
    assert.ok(seen.every(x => x[0] === '1,2,3' || x[0] === '1,5'), JSON.stringify([...new Set(seen.map(x => x[0]))]));
    await watcher.end();
    assert.equal((await get(created.id)).json().state, 'ONLINE');
    out = await pgRows('SELECT id, nome FROM bronze.vendas ORDER BY id');
    assert.deepEqual(out.rows, [['1', 'Ana Maria'], ['5', 'Novo']]);

    // ---- SELECT passed by the owner survives Sync now (and the owner continues to be able to revoke) ----
    await admin.query('DROP ROLE IF EXISTS zed_reader');
    await admin.query('CREATE ROLE zed_reader NOLOGIN');
    extraRoles.push('zed_reader');
    const syncNow = async () => w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key() });
    const readerCan = async () => (await pgRows("SELECT has_table_privilege('zed_reader', 'bronze.vendas', 'SELECT')")).rows[0]![0];
    assert.equal((await sql('GRANT SELECT ON bronze.vendas TO zed_reader')).statusCode, 200);
    assert.equal(await readerCan(), 't');
    fixture = [[int(1), str('Ana Maria'), nul, nul, nul, nul, nul, nul], [int(5), str('Novo'), nul, nul, nul, nul, nul, nul]];
    assert.equal((await syncNow()).statusCode, 202);
    await tick();
    assert.equal((await get(created.id)).json().state, 'ONLINE');
    assert.equal(await readerCan(), 't', 'the SELECT passed continues after Sync now');
    assert.equal((await sql('REVOKE SELECT ON bronze.vendas FROM zed_reader')).statusCode, 200);
    assert.equal(await readerCan(), 'f', 'the owner can still revoke');
    assert.equal((await sql('INSERT INTO bronze.vendas (id) VALUES (1)')).statusCode, 422);

    // ---- Owner view on the table: clear failure and without getting stuck ----
    assert.equal((await sql('CREATE VIEW public.v_vendas AS SELECT id FROM bronze.vendas')).statusCode, 200);
    assert.equal((await syncNow()).statusCode, 202);
    await tick();
    r = await get(created.id);
    assert.equal(r.json().state, 'FAILED', r.body); assert.match(r.json().message, /dependent views \(public\.v_vendas\)/);
    assert.equal((await sql('DROP VIEW public.v_vendas')).statusCode, 200);

    // ---- swap lock: reader holding table => tries again in the next cycle without getting stuck ----
    const holder = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${physical}$1`) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT count(*) FROM bronze.vendas');
      assert.equal((await syncNow()).statusCode, 202);
      let message: string | null = null;
      await tickOnce(); // one round: the load follows in the background and the next cycle should only come after we read the state
      for (let k = 0; k < 100 && !/could not be swapped within 5 seconds/.test(message ?? ''); k++) { await sleep(300); message = (await get(created.id)).json().message; }
      r = await get(created.id);
      assert.match(message ?? '', /could not be swapped within 5 seconds/, r.body);
      assert.equal(r.json().state, 'SYNCING', 'Try again in the next cycle');
    } finally { await holder.query('COMMIT').catch(() => undefined); await holder.end(); }
    await tick();
    assert.equal((await get(created.id)).json().state, 'ONLINE');
    assert.deepEqual((await pgRows('SELECT id FROM bronze.vendas ORDER BY id')).rows, [['1'], ['5']]);

    // ---- Real jsonb (ARRAY, STRUCT, MAP): array/objeto, non string climb ----
    const jw = await host.syncBegin(physical, physical, { schema: 'jsonb_s', table: 'j', columns: [{ name: 'id', pgType: 'bigint' }, { name: 'a', pgType: 'jsonb' }, { name: 'o', pgType: 'jsonb' }], primaryKey: ['id'], capacityBytes: 1e9 });
    await jw.write([['1', '[1,2]', '{"k":{"a":1}}'], ['2', '[]', '{}'], ['3', null, null]], 100);
    await jw.finish();
    assert.deepEqual((await pgRows('SELECT id, jsonb_typeof(a), jsonb_typeof(o), a::text FROM jsonb_s.j ORDER BY id')).rows, [['1', 'array', 'object', '[1, 2]'], ['2', 'array', 'object', '[]'], ['3', null, null, null]]);

    // ---- Duplicate key: failure, previous content gets ----
    fixture = [[int(7), str('a'), nul, nul, nul, nul, nul, nul], [int(7), str('b'), nul, nul, nul, nul, nul, nul]];
    await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key() });
    await tick();
    r = await get(created.id);
    assert.equal(r.json().state, 'FAILED', r.body); assert.match(r.json().message, /duplicate values/);
    assert.deepEqual((await pgRows('SELECT id FROM bronze.vendas ORDER BY id')).rows, [['1'], ['5']], 'previous preserved content');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'bronze' AND tablename <> 'vendas'")).rows[0].n, 0);

    // ---- Loss of access: source_access_denied ----
    fixture = [[int(1), str('x'), nul, nul, nul, nul, nul, nul]];
    await grant(['create'], names); // repeals the broad reading; leaves the rule of the world, only with the id column
    await w.call('POST', `/v1/synced-tables/${created.id}/sync`, undefined, 'ana', { 'if-match': `"${await revision()}"`, 'idempotency-key': key() });
    await tick();
    r = await get(created.id);
    assert.equal(r.json().state, 'source_access_denied', r.body);
    assert.deepEqual((await pgRows('SELECT id FROM bronze.vendas ORDER BY id')).rows, [['1'], ['5']], 'No access, no exchange.');
    // Whoever lost access also does not create a new synced table.
    r = await create(request());
    assert.equal(r.statusCode, 422, r.body);
    await grant(['read'], names);

    // ---- Unsupported type ----
    await grant(['read'], [...names, 'geo']);
    await makeTable('lugares', [{ name: 'id', type: 'integer', nullable: false }, { name: 'geo', type: 'geometry', nullable: true, crs: 'EPSG:4326' }] as LogicalColumn[]);
    r = await create(request('lugares'));
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /GEOMETRY/);

    // ---- DELETE deletes the table in Postgres ----
    r = await w.call('DELETE', `/v1/synced-tables/${created.id}`, undefined, 'bob', { 'if-match': `"${await revision()}"` });
    assert.equal(r.statusCode, 403, r.body);
    assert.equal((await w.call('DELETE', `/v1/synced-tables/${created.id}`, undefined, 'ana', { 'if-match': '"999"' })).statusCode, 409);
    r = await w.call('DELETE', `/v1/synced-tables/${created.id}`, undefined, 'ana', { 'if-match': `"${await revision()}"` });
    assert.equal(r.statusCode, 204, r.body);
    assert.equal((await get(created.id)).statusCode, 404);
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [physical])).rowCount, 1);
    const probe = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${physical}$1`) });
    await probe.connect();
    try { assert.equal((await probe.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'bronze' AND c.relname = 'vendas'")).rowCount, 0, 'table deleted'); } finally { await probe.end(); }
    // A second table, from another type of origin, syncs without touching the first one.
    await makeTable('t', [{ name: 'id', type: 'integer', nullable: false }] as LogicalColumn[]);
    fixture = [[int(1)]];
    r = await create({ source: { catalog: 'lake', schema: 'bronze', table: 't' }, projectId: project.id, primaryKey: ['id'], mode: 'SNAPSHOT' });
    assert.equal(r.statusCode, 202, r.body);
    await tick();
    assert.equal((await get(r.json().id)).json().state, 'ONLINE');

    const policy = (body: unknown) => w.call('POST', '/v1/policies', body, 'ana', { 'idempotency-key': key() });
    // ---- pagination: table larger than a reading of the default pool (1 MiB output), copied in multiple readings in the same version ----
    await makeTable('grande', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[]);
    const BIG = 12_000, big = Array.from({ length: BIG }, (_, n) => ({ id: n * 3 + 1, nome: `linha-${n}-` + 'x'.repeat(380) }));
    const bigRows = (rows: typeof big) => rows.map(x => [int(x.id), str(x.nome)]);
    fixture = bigRows([...big].reverse()); // Out of order: order comes from the engine
    const md5 = (rows: typeof big) => createHash('md5').update(rows.map(x => `${x.id}|${x.nome}`).join(',')).digest('hex');
    const sourceMd5 = md5(big), sourceMiB = JSON.stringify(fixture).length / 1048576;
    assert.ok(sourceMiB > 4 * pool.outputBytes / 1048576, `the origin (${sourceMiB.toFixed(1)} MiB) is much larger than a standard pool reading`);
    const pgBig = async () => (await pgRows("SELECT count(*), md5(string_agg(id::text || '|' || nome, ',' ORDER BY id)) FROM bronze.grande")).rows[0]!;
    // The simulated engine does not record in transformacao.queries: each save that reaches it is a permanent object that the real service would create.
    const savedQueries = async () => [...savedSql.keys()].filter(id => id.startsWith('sample-synced-')).length;
    const queriesBefore = await savedQueries();
    pageLog.length = 0; runsSeen = 0;
    r = await create(request('grande'));
    assert.equal(r.statusCode, 202, r.body);
    const bigId = r.json().id as string;
    const copying: Array<{ state: string; message: string; rowCount: string | null }> = [];
    for (let k = 0; k < 900; k++) {
      await tickOnce();
      const g = (await get(bigId)).json();
      if (/^Copying: [\d,]+ rows read in \d+ pages?\.$/.test(g.message ?? '')) copying.push(g);
      if (g.state !== 'PROVISIONING' && g.state !== 'SYNCING') break;
      await sleep(50);
    }
    r = await get(bigId);
    assert.equal(r.json().state, 'ONLINE', r.body); assert.equal(r.json().rowCount, String(BIG)); assert.equal(r.json().message, null);
    assert.deepEqual(await pgBig(), [String(BIG), sourceMd5], 'count and checksum equal to those of origin');
    const okPages = pageLog.filter(x => !x.failed);
    assert.ok(okPages.length >= 5, `multiple pages (${okPages.length})`);
    assert.ok(okPages.every(x => x.bytes <= pool.outputBytes), 'each page fits in accepted budget');
    assert.ok(pageLog.some(x => x.failed), 'the page that blew the budget was redone smaller');
    assert.equal(okPages.reduce((sum, x) => sum + x.rows, 0), BIG + okPages.length - 1, 'each page, minus the first, repeats only the last line of the previous');
    assert.ok(copying.length >= 3 && copying.some(g => g.rowCount !== null && Number(g.rowCount) > 0 && Number(g.rowCount) < BIG), 'progress (line and page) appears in GET during loading');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'bronze' AND tablename = 'grande__new'")).rows[0].n, 0);
    // Saved queries do not grow with pages: the key and limit are parameters (1 of the first page + 1 of the continuation).
    const queriesAfter = await savedQueries();
    assert.ok(okPages.length >= 5 && queriesAfter - queriesBefore === 2, `queries saved before ${queriesBefore}, then ${queriesAfter}, pages ${okPages.length}`);

    // ---- the origin version changes in the middle: sync fails without swap ----
    const resync = async (id: string) => { r = await w.call('POST', `/v1/synced-tables/${id}/sync`, undefined, 'ana', { 'if-match': `"${(await get(id)).json().revision}"`, 'idempotency-key': key() }); assert.equal(r.statusCode, 202, r.body); await tick(); return (await get(id)).json(); };
    const shrunk = big.slice(0, 5000);
    fixture = bigRows(shrunk);
    runsSeen = 0;
    onRun = async n => { if (n === 3) await w.app.withTenant(A, async s => unwrap(await w.catalog.commitSnapshot(s, principal('svc-writer', 'service'), {
      commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: tables['grande']!, version: 'r1' }, expectedSnapshotId: 'snap-grande', newSnapshotId: 'snap-grande-2', metadataDigest: `sha256:${'3'.repeat(64)}`, runId: 'seed-grande-2', attemptId: 'a1', fencingToken: 2, idempotencyKey: 'commit-grande-2', validatedOutputDigest: `sha256:${'4'.repeat(64)}` },
      schema: { schemaVersion: 'v1', columns: datasetColumns }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b-grande', version: 'v1' },
    }, { requestId: 'seed2' }))); };
    let g = await resync(bigId);
    onRun = null;
    assert.equal(g.state, 'FAILED', JSON.stringify(g)); assert.match(g.message, /source table changed while it was being copied.*snap-grande.*snap-grande-2.*Nothing was swapped/);
    assert.equal(g.rowCount, String(BIG), 'the record goes back to the published table');
    assert.deepEqual(await pgBig(), [String(BIG), sourceMd5], 'no swap and no partial load: the previous table intact');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'bronze' AND tablename = 'grande__new'")).rows[0].n, 0);
    // Sync now again reads the whole new version.
    g = await resync(bigId);
    assert.equal(g.state, 'ONLINE', JSON.stringify(g)); assert.equal(g.source.snapshotId, 'snap-grande-2'); assert.equal(g.rowCount, '5000');
    assert.deepEqual(await pgBig(), ['5000', md5(shrunk)]);
    assert.equal(await savedQueries(), queriesAfter, 'other synchronizations of the same table reuse saved queries');

    // ---- a policy that goes on in the middle: failure without swap ----
    fixture = bigRows(big);
    runsSeen = 0;
    onRun = async n => { if (n === 3) { const out = await policy({ name: 'mask_grande', type: 'column_mask', securable: 'dataset:' + tables['grande'], expression: 'NULL', columns: ['nome'], toPrincipals: ['ana'] }); assert.equal(out.statusCode, 201, out.body); } };
    g = await resync(bigId);
    onRun = null;
    assert.equal(g.state, 'source_access_denied', JSON.stringify(g)); assert.match(g.message, /mask_grande|can no longer read the source table/);
    assert.equal(g.rowCount, '5000');
    assert.deepEqual(await pgBig(), ['5000', md5(shrunk)], 'the previous table continues');
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'bronze' AND tablename = 'grande__new'")).rows[0].n, 0);

    // ---- DELETE between the last page and the exchange, and in the middle of the load: there is no table or schema in Postgres ----
    r = await w.call('POST', '/v1/catalogs/lake/schemas', { name: 'silver' }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    await makeTable('corte', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[], 'silver');
    await makeTable('corte2', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[], 'silver');
    const silverReq = (table: string) => ({ ...request(table), source: { catalog: 'lake', schema: 'silver', table } });
    const silverLeft = async () => (await pgRows("SELECT (SELECT count(*) FROM pg_tables WHERE schemaname = 'silver') || '/' || (SELECT count(*) FROM pg_namespace WHERE nspname = 'silver')")).rows[0]![0];
    const del = async (id: string) => { const out = await w.call('DELETE', `/v1/synced-tables/${id}`, undefined, 'ana', { 'if-match': `"${(await get(id)).json().revision}"` }); assert.equal(out.statusCode, 204, out.body); };
    fixture = bigRows(big.slice(0, 3));
    r = await create(silverReq('corte'));
    assert.equal(r.statusCode, 202, r.body);
    const lateId = r.json().id as string;
    // DELETE arrives after the last page and before the exchange. You don't wait for it inside the hook: it waits for the load to drop Postgres.
    let pendingDelete: Promise<void> = Promise.resolve();
    beforeFinish = async () => { beforeFinish = null; pendingDelete = del(lateId); await sleep(1500); };
    await tick();
    await pendingDelete;
    await sleep(1500);
    assert.equal(await silverLeft(), '0/0', 'DELETE antes da troca: nenhuma tabela nem schema sobra');
    assert.equal((await get(lateId)).statusCode, 404);
    r = await create(silverReq('corte2'));
    const midId = r.json().id as string;
    await tick();
    assert.equal((await get(midId)).json().state, 'ONLINE');
    assert.equal(await silverLeft(), '1/1');
    fixture = bigRows(big);
    runsSeen = 0;
    onRun = async n => { if (n === 3) { onRun = null; pendingDelete = del(midId); await sleep(500); } }; // DELETE in the middle of a Sync now load
    r = await w.call('POST', `/v1/synced-tables/${midId}/sync`, undefined, 'ana', { 'if-match': `"${(await get(midId)).json().revision}"`, 'idempotency-key': key() });
    assert.equal(r.statusCode, 202, r.body);
    await tick();
    await pendingDelete;
    await sleep(1500);
    onRun = null;
    assert.equal(await silverLeft(), '0/0', 'DELETE no meio da carga: a __new, a tabela e o schema somem');
    assert.equal((await get(midId)).statusCode, 404);

    // Run that the engine refuses because the table does not fit as input (input_too_large): clear message in the state without repeating the page or returning the raw code.
    await makeTable('rejeitada', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[]);
    fixture = bigRows(big.slice(0, 3));
    engine = 'failed'; runsSeen = 0;
    r = await create(request('rejeitada'));
    assert.equal(r.statusCode, 202, r.body);
    await tick();
    engine = 'ok';
    g = (await get(r.json().id)).json();
    assert.equal(g.state, 'FAILED', JSON.stringify(g));
    assert.match(g.message, /larger than the engine can load to read it.*50,000 rows and 6 MiB/);
    assert.equal(runsSeen, 1, 'deterministic failure: page is not redone');
    // Primary key that accepts NULL is already refused in creation.
    await makeTable('nulavel', [{ name: 'id', type: 'integer', nullable: true }] as LogicalColumn[]);
    r = await create(request('nulavel'));
    assert.equal(r.statusCode, 400, r.body); assert.match(r.json().message, /NOT NULL/);

    // ---- inherited policy: only refuses when in fact applies to a column ----
    await makeTable('pessoas', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[]);
    fixture = [[int(1), str('Ana')]];
    // Policy in the catalogue for Ana, whose rule does not match any column of the table (such as mask_email_address in a catalogue without e-mail): syncs.
    r = await policy({ name: 'mask_sem_coluna', type: 'column_mask', securable: 'catalog:lake', expression: 'NULL', matchColumns: [{ alias: 'c', condition: "name = 'email_address'" }], using: [{ param: 'value', alias: 'c' }], toPrincipals: ['ana'] });
    assert.equal(r.statusCode, 201, r.body);
    r = await create(request('pessoas'));
    assert.equal(r.statusCode, 202, r.body);
    await tick();
    assert.equal((await get(r.json().id)).json().state, 'ONLINE', 'policy that does not marry with column does not block');
    // Mask that marries the column name: refused, with the column and the politics in the message; nothing goes to Postgres.
    await makeTable('clientes', [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[]);
    r = await policy({ name: 'mask_nome', type: 'column_mask', securable: 'dataset:' + tables['clientes'], expression: 'NULL', columns: ['nome'], toPrincipals: ['ana'] });
    assert.equal(r.statusCode, 201, r.body);
    r = await create(request('clientes'));
    assert.equal(r.statusCode, 422, r.body); assert.match(r.json().message, /"nome"/); assert.match(r.json().message, /mask_nome/);
  } finally {
    for (const physical of physicals) await host.drop(physical, []).catch(() => undefined);
    await w.close();
    await host.close();
    for (const name of extraRoles) await admin.query(`DROP ROLE IF EXISTS ${name}`).catch(() => undefined);
    await admin.end();
  }
});
