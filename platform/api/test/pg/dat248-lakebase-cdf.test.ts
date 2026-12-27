// DAT-248 (CMP-05, Datacube Database CDF) slice 1: Logical slot, read the changes and alarm against a real PostgreSQL with wal_level=logic.
// Jumps alone if DATACUBE_TEST_PG_ADMIN_URL does not exist or the server is not in wal_level=logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { lakebaseCdf, CDF_ROLE, CdfBatchTooLarge, CdfSlotLost, toHistoryRows } from '../../src/lakebase/cdf.ts';
import type { OwnerSession } from '../../src/lakebase/host.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';

test('Datacube Database CDF: slot, insert/update/delete with REPLICA IDENTITY FULL, read and drop (DAT-248)', { skip: !ADMIN_URL }, async t => {
  const url = new URL(ADMIN_URL);
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const physical = `lb_${randomBytes(8).toString('hex')}`;
  const owner = `${physical}_owner`;
  const ownerPassword = randomBytes(16).toString('hex'), cdfPassword = randomBytes(16).toString('hex');
  const feedId = randomUUID();
  const cdfExisted = (await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [CDF_ROLE])).rowCount === 1;
  let db: pg.Client | null = null;
  try {
    if ((await admin.query("SELECT current_setting('wal_level') AS w")).rows[0].w !== 'logical') return t.skip('wal_level != logical');
    if (!cdfExisted) await admin.query(`CREATE ROLE ${CDF_ROLE} LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
    await admin.query(`ALTER ROLE ${CDF_ROLE} PASSWORD '${cdfPassword}'`);
    await admin.query(`CREATE ROLE ${owner} LOGIN PASSWORD '${ownerPassword}'`);
    // Like host.provision: the database is administrative, PUBLIC does not connect and only the owner enters.
    await admin.query(`CREATE DATABASE ${physical}`);
    await admin.query(`REVOKE ALL ON DATABASE ${physical} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${physical} TO ${owner}`);
    const dbUrl = new URL(ADMIN_URL); dbUrl.pathname = `/${physical}`; dbUrl.username = owner; dbUrl.password = ownerPassword;
    db = new pg.Client({ connectionString: dbUrl.toString() });
    await db.connect();
    await admin.query(`SELECT 1`);
    { const a = new pg.Client({ connectionString: (() => { const u = new URL(ADMIN_URL); u.pathname = `/${physical}`; return u.toString(); })() }); await a.connect(); await a.query(`GRANT ALL ON SCHEMA public TO ${owner}`); await a.end(); }
    await db.query('CREATE TABLE public.itens (id integer PRIMARY KEY, nome text, valor numeric, quando timestamptz, extra text)');

    const cdf = lakebaseCdf({ host: url.hostname, port: Number(url.port || 5432), sslmode: 'disable', password: cdfPassword, adminUrl: ADMIN_URL });
    // The role owner of this test has password; in the installation who opens the connection is host.asOwner.
    const asOwner: OwnerSession = async (_physical, _database, fn) => {
      const client = new pg.Client({ connectionString: dbUrl.toString() }); await client.connect();
      try { return await fn(client); } finally { await client.end(); }
    };
    // REPLICA IDENTITY FULL by the owner; idempotent on the second call.
    assert.deepEqual(await cdf.ensureReplicaIdentityFull(physical, physical, asOwner, [{ schema: 'public', table: 'itens' }]), [{ schema: 'public', table: 'itens' }]);
    assert.deepEqual(await cdf.ensureReplicaIdentityFull(physical, physical, asOwner, [{ schema: 'public', table: 'itens' }]), []);
    await assert.rejects(cdf.ensureReplicaIdentityFull(physical, physical, asOwner, [{ schema: 'public', table: 'nao_existe' }]), /tabela não encontrada/);

    // Without slot, role does not connect (permission denied); createCdfSlot grants CONNECT.
    const denied = () => new pg.Client({ connectionString: (() => { const u = new URL(ADMIN_URL); u.pathname = `/${physical}`; u.username = CDF_ROLE; u.password = cdfPassword; return u.toString(); })() });
    { const d = denied(); await assert.rejects(d.connect(), /permission denied for database/); await d.end().catch(() => undefined); }
    const created = await cdf.createCdfSlot(physical, feedId);
    assert.equal(created.created, true);
    assert.match(created.slot, /^dcf_[0-9a-f]{32}$/);
    assert.deepEqual(await cdf.createCdfSlot(physical, feedId).then(x => [x.created, x.recreatedAfterLoss]), [false, false], 'idempotente');

    const hard = `a 'b' "c" x=1 [text]:y\nlinha 2 \ ;`;
    await db.query('INSERT INTO public.itens VALUES (1, $1, 12.50, $2, NULL), (2, NULL, -3, NULL, $3)', [hard, '2026-11-08T10:00:00Z', 'null']);
    await db.query("UPDATE public.itens SET nome = 'novo nome', extra = 'x' WHERE id = 1");
    await db.query('DELETE FROM public.itens WHERE id = 2');

    const peek = await cdf.readCdfChanges(physical, feedId, 100, { consume: false });
    assert.equal(peek.changes.length, 4);
    const read = await cdf.readCdfChanges(physical, feedId, 100);
    assert.deepEqual(read.changes.map(c => c.op), ['insert', 'insert', 'update', 'delete']);
    assert.equal(read.pending, 0);
    const [i1, i2, u, d] = read.changes;
    assert.deepEqual([i1!.schema, i1!.table], ['public', 'itens']);
    assert.deepEqual(i1!.newValues, { id: '1', nome: hard, valor: '12.50', quando: '2026-11-08 10:00:00+00', extra: null });
    assert.deepEqual(i1!.columns.map(c => c.type), ['integer', 'text', 'numeric', 'timestamp with time zone', 'text']);
    assert.deepEqual(i2!.newValues, { id: '2', nome: null, valor: '-3', quando: null, extra: 'null' });
    assert.equal(u!.oldValues!.nome, hard);
    assert.equal(u!.oldValues!.id, '1');
    assert.deepEqual([u!.newValues!.nome, u!.newValues!.extra], ['novo nome', 'x']);
    assert.equal(d!.oldValues!.id, '2');
    assert.equal(d!.oldValues!.extra, 'null');
    for (const c of read.changes) {
      assert.match(c.lsn, /^[0-9A-F]+\/[0-9A-F]+$/);
      assert.match(c.xid, /^\d+$/);
      assert.match(c.commitTimestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    }
    assert.deepEqual(toHistoryRows(u!).map(r => r._pg_change_type), ['update_preimage', 'update_postimage']);
    assert.deepEqual((await cdf.readCdfChanges(physical, feedId, 100)).changes, [], 'consumido');

    // Alarm: The slot appears with retained bytes and limit.
    await db.query("INSERT INTO public.itens VALUES (3, 'retido', 1, NULL, NULL)");
    const status = await cdf.status();
    const mine = status.slots.find(s => s.slot === created.slot);
    assert.ok(mine);
    assert.equal(mine.database, physical);
    assert.ok(mine.retainedBytes >= 0);
    assert.ok(['ok', 'warning', 'critical'].includes(status.level));

    // TRUNCATE of various tables becomes a change per table; too large reading does not consume anything.
    await db.query('CREATE TABLE public."Tab b" (id integer)');
    await db.query('TRUNCATE public.itens, public."Tab b" RESTART IDENTITY CASCADE');
    await db.query("INSERT INTO public.itens (id, nome) VALUES (9, repeat('z', 4000))");
    await assert.rejects(cdf.readCdfChanges(physical, feedId, 100, { maxBytes: 1024 }), CdfBatchTooLarge);
    const tr = await cdf.readCdfChanges(physical, feedId, 100);
    const truncated = tr.changes.filter(c => c.op === 'truncate').map(c => `${c.schema}.${c.table}`);
    assert.deepEqual(truncated, ['public.itens', 'public.Tab b']);

    assert.equal(await cdf.dropCdfSlot(physical, feedId), true);
    { const d = denied(); await assert.rejects(d.connect(), /permission denied for database/, 'sem slot o CONNECT é revogado'); await d.end().catch(() => undefined); }
    assert.equal(await cdf.dropCdfSlot(physical, feedId), false);
    assert.equal((await admin.query('SELECT 1 FROM pg_replication_slots WHERE slot_name = $1', [created.slot])).rowCount, 0);
    assert.throws(() => cdf.readCdfChanges(physical, 'não é uuid', 10), /feed/);
  } finally {
    await db?.end().catch(() => undefined);
    await admin.query("SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = $1", [`dcf_${feedId.replaceAll('-', '')}`]).catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${physical} WITH (FORCE)`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${owner}`).catch(() => undefined);
    if (!cdfExisted) await admin.query(`DROP ROLE IF EXISTS ${CDF_ROLE}`).catch(() => undefined);
    await admin.end();
  }
});

// Invalided Slot: needs a PostgreSQL with small max_slot_wal_keep_size (DATACUBE_TEST_PG_SMALL_KEEP_URL, administrative).
const SMALL_URL = process.env.DATACUBE_TEST_PG_SMALL_KEEP_URL ?? '';
test('Datacube Database CDF: Slot invalidated by max_slot_wal_keep_size turns CdfSlotLost and createCdfSlot recreates (DAT-248)', { skip: !SMALL_URL }, async () => {
  const url = new URL(SMALL_URL);
  const admin = new pg.Client({ connectionString: SMALL_URL });
  await admin.connect();
  const physical = `lb_${randomBytes(8).toString('hex')}`;
  const cdfPassword = randomBytes(16).toString('hex');
  const feedId = randomUUID();
  try {
    await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${CDF_ROLE}') THEN CREATE ROLE ${CDF_ROLE} LOGIN REPLICATION; END IF; END $$`);
    await admin.query(`ALTER ROLE ${CDF_ROLE} PASSWORD '${cdfPassword}'`);
    await admin.query(`CREATE DATABASE ${physical}`);
    await admin.query(`REVOKE ALL ON DATABASE ${physical} FROM PUBLIC`);
    const cdf = lakebaseCdf({ host: url.hostname, port: Number(url.port || 5432), sslmode: 'disable', password: cdfPassword, adminUrl: SMALL_URL });
    const made = await cdf.createCdfSlot(physical, feedId);
    const dbUrl = new URL(SMALL_URL); dbUrl.pathname = `/${physical}`;
    const db = new pg.Client({ connectionString: dbUrl.toString() });
    await db.connect();
    await db.query('CREATE TABLE public.t (id serial, pad text)');
    let lost = false;
    for (let i = 0; i < 40 && !lost; i++) {
      await db.query("INSERT INTO public.t (pad) SELECT repeat('x', 1000) FROM generate_series(1, 4000)");
      await admin.query('SELECT pg_switch_wal()');
      await admin.query('CHECKPOINT');
      lost = (await admin.query('SELECT wal_status FROM pg_replication_slots WHERE slot_name = $1', [made.slot])).rows[0]?.wal_status === 'lost';
    }
    assert.ok(lost, 'the slot should have been invalidated');
    await assert.rejects(cdf.readCdfChanges(physical, feedId, 10), CdfSlotLost);
    const status = await cdf.status();
    assert.equal(status.slots.find(x => x.slot === made.slot)?.level, 'critical');
    const again = await cdf.createCdfSlot(physical, feedId);
    assert.deepEqual([again.created, again.recreatedAfterLoss], [true, true]);
    await db.query('INSERT INTO public.t (pad) VALUES (\'novo\')');
    assert.equal((await cdf.readCdfChanges(physical, feedId, 10)).changes.length, 1);
    await db.end();
    await cdf.dropCdfSlot(physical, feedId);
  } finally {
    await admin.query('SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = $1', [`dcf_${feedId.replaceAll('-', '')}`]).catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${physical} WITH (FORCE)`).catch(() => undefined);
    await admin.end();
  }
});
