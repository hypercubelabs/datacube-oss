// DAT-241: Shared readings in a read-only transaction (lineage graph).
// Repeated SELECT is answered once; fresh reading, which depends on the clock and any writing goes to the database.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { freshReads, joinSession, observeQueries, shareReads, wrapSession, type Database, type TenantSession } from '../../src/index.ts';
import { createTestDb, rowFor, seedTenant, type TestDb } from './helpers.ts';

const A = 'tenant-a';
let db: TestDb;
let app: Database;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seedTenant(app, A);
});
after(async () => { await db.drop(); });

const policies = 'SELECT count(*)::int AS n FROM fundacao.policies';
// Another connection (administrator) records between two equal readings: only the reading that goes to the database sees it (READ COMMITTED).
const addPolicy = async (tag: string) => { const row = rowFor('policies', A, tag); await db.admin.query(row.text, row.values); };

test('without shareReads, each reading goes to database', async () => {
  await app.withTenant(A, async s => {
    const before = (await s.query<{ n: number }>(policies)).rows[0]!.n;
    await addPolicy('plain');
    assert.equal((await s.query<{ n: number }>(policies)).rows[0]!.n, before + 1);
  });
});

test('with shareReads, the equal SELECT is answered once and each request receives its copy', async () => {
  await app.withTenant(A, async s => {
    shareReads(s);
    const first = await s.query<{ n: number; at: Date; tags: string[] }>(`${policies.replace('AS n', "AS n, timestamptz '2026-11-02T00:00:00Z' AS at, ARRAY['a'] AS tags")}`);
    await addPolicy('shared');
    const second = await s.query<{ n: number; at: Date; tags: string[] }>(`${policies.replace('AS n', "AS n, timestamptz '2026-11-02T00:00:00Z' AS at, ARRAY['a'] AS tags")}`);
    assert.equal(second.rows[0]!.n, first.rows[0]!.n, 'the second reading of the same reads the first');
    // Anyone who changes the response received does not change the answer to the next request.
    first.rows[0]!.tags.push('mudou');
    first.rows[0]!.at.setUTCFullYear(2000);
    const third = await s.query<{ n: number; at: Date; tags: string[] }>(`${policies.replace('AS n', "AS n, timestamptz '2026-11-02T00:00:00Z' AS at, ARRAY['a'] AS tags")}`);
    assert.deepEqual(third.rows[0]!.tags, ['a']);
    assert.equal(third.rows[0]!.at.toISOString(), '2026-11-02T00:00:00.000Z');
    // Different parameter is another reading.
    const other = await s.query<{ n: number }>(`${policies} WHERE $1::int = 1`, [1]);
    assert.equal(other.rows[0]!.n, first.rows[0]!.n + 1);
    // Fresh reading goes to the database (it is the second reading of the double conferences).
    assert.equal((await freshReads(s).query<{ n: number }>(policies)).rows[0]!.n, first.rows[0]!.n + 1);
  });
});

test('with shareReads, reading that depends on the clock is not reused', async () => {
  await app.withTenant(A, async s => {
    shareReads(s);
    const sql = "SELECT count(*)::int AS n FROM fundacao.policies WHERE coalesce(expires_at, 'infinity') > clock_timestamp()";
    const before = (await s.query<{ n: number }>(sql)).rows[0]!.n;
    await addPolicy('clock');
    assert.equal((await s.query<{ n: number }>(sql)).rows[0]!.n, before + 1);
  });
});

test('with shareReads, a writing emptys what was saved; the audit line does not', async () => {
  await app.withTenant(A, async s => {
    shareReads(s);
    const before = (await s.query<{ n: number }>(policies)).rows[0]!.n;
    await addPolicy('audit-kept');
    const audit = rowFor('audit', A, 'shared-reads');
    await s.query(audit.text, audit.values);
    assert.equal((await s.query<{ n: number }>(policies)).rows[0]!.n, before, 'audit does not empty');
    const membership = rowFor('memberships', A, 'shared-reads');
    await s.query(membership.text, membership.values);
    assert.equal((await s.query<{ n: number }>(policies)).rows[0]!.n, before + 1, 'outra escrita esvazia');
  });
});

test('session wrapping another (the telemetry): the modes connected from outside are worth inside', async () => {
  await app.withTenant(A, async inner => {
    const outer: TenantSession = { tenantId: inner.tenantId, subject: inner.subject, query: (text, values) => inner.query(text, values) };
    wrapSession(outer, inner);
    const seen: Array<{ shared: boolean }> = [];
    observeQueries(outer, (_text, _ms, shared) => seen.push({ shared }));
    shareReads(outer);
    const before = (await outer.query<{ n: number }>(policies)).rows[0]!.n;
    await addPolicy('wrapped');
    assert.equal((await outer.query<{ n: number }>(policies)).rows[0]!.n, before, 'reused through the package');
    assert.equal((await freshReads(outer).query<{ n: number }>(policies)).rows[0]!.n, before + 1, 'fresh reading goes to database');
    assert.deepEqual(seen.map(e => e.shared), [false, true, false]);
  });
});

test('auxiliary transaction (joinSession): shares the main readings, each query in your connection', async () => {
  await app.withTenant(A, async main => {
    shareReads(main);
    const before = (await main.query<{ n: number }>(policies)).rows[0]!.n;
    await addPolicy('joined');
    await app.withTenant(A, async helper => {
      joinSession(helper, main);
      assert.equal((await helper.query<{ n: number }>(policies)).rows[0]!.n, before, 'the assistant receives the reading already done by the main');
      const pid = (await helper.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const mainPid = (await main.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      assert.notEqual(pid, mainPid, 'different connections');
    });
    // Another tenant doesn't join.
    await app.withTenant('tenant-b', async other => { assert.throws(() => joinSession(other, main), RangeError); });
  });
});
