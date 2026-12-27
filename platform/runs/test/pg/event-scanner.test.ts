// Scan of snapshot events with system role (fundacao/0008, DAT-39): sees only QUAIS tenants have `dataset.snapshot_committed` event, never
// content, and does not write.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createEventScanner } from '../../src/index.ts';
import type { EventScanner } from '../../src/index.ts';
import { A, B, WS, buildWorld } from './world.ts';
import type { World } from './world.ts';

let w: World;
let scanner: EventScanner;
const emit = (tenant: string, type: string, aggregate: string) => w.app.withTenant(tenant, s => s.query(
  `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
   VALUES ($1, $2, $3, 1, $4, 'c', 'c', '{"segredo":"valor-que-o-papel-de-sistema-nao-le"}'::jsonb)`, [tenant, WS, aggregate, type]));

before(async () => {
  w = await buildWorld();
  scanner = createEventScanner({ connectionString: w.testDb.systemUrl });
});
after(async () => {
  await scanner.close();
  await w.close();
});

test('lists the tenants who have snapshot event, without repeating, and ignores other types of event', async () => {
  assert.deepEqual(await scanner.tenants(), []);
  await emit(B, 'run.committed', 'run-1');
  assert.deepEqual(await scanner.tenants(), [], 'run.committed only doesn\'t count');
  await emit(B, 'dataset.snapshot_committed', 'dataset-1');
  await emit(B, 'dataset.snapshot_committed', 'dataset-2');
  assert.deepEqual(await scanner.tenants(), [B]);
  await emit(A, 'dataset.snapshot_committed', 'dataset-3');
  assert.deepEqual(await scanner.tenants(), [A, B]);
});

test('system role reads only tenant and event type, and never writes', async () => {
  const system = new (await import('pg')).default.Client({ connectionString: w.testDb.systemUrl });
  await system.connect();
  try {
    await assert.rejects(system.query('SELECT payload FROM fundacao.outbox'), /permission denied/);
    await assert.rejects(system.query('SELECT aggregate_id FROM fundacao.outbox'), /permission denied/);
    await assert.rejects(system.query('SELECT * FROM fundacao.outbox'), /permission denied/);
    await assert.rejects(system.query("DELETE FROM fundacao.outbox WHERE event_type = 'dataset.snapshot_committed'"), /permission denied/);
    await assert.rejects(system.query("UPDATE fundacao.outbox SET delivered_at = now()"), /permission denied/);
    assert.ok((await system.query('SELECT tenant_id, event_type FROM fundacao.outbox')).rows.length >= 3);
  } finally {
    await system.end();
  }
});

test('incremental discovery: read only new events, save the list and start over from scratch at each interval (long transaction does not hide event forever)', async () => {
  const starts: string[] = [];
  let clock = 0;
  const incremental = createEventScanner({ connectionString: w.testDb.systemUrl }, { fullRescanMs: 1000, now: () => clock, observe: after => starts.push(after) });
  try {
    const first = await incremental.tenants();
    assert.deepEqual(first, [A, B]);
    assert.equal(starts[0], '0');
    // No new event: the reading starts from the last sequence seen and the list saved is the same.
    assert.deepEqual(await incremental.tenants(), [A, B]);
    assert.notEqual(starts[1], '0');
    assert.ok(BigInt(starts[1]!) > 0n);
    // New event of a tenant that the list did not have yet: enters the list without rereading the past.
    await w.app.withTenant('tenant-c', s => s.query(
      `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
       VALUES ('tenant-c', $1, 'dataset-9', 1, 'dataset.snapshot_committed', 'c', 'c', '{}'::jsonb)`, [WS]));
    assert.deepEqual(await incremental.tenants(), [A, B, 'tenant-c']);
    const advanced = starts.length;
    await incremental.tenants();
    assert.ok(BigInt(starts[advanced]!) > BigInt(starts[1]!), 'the match advanced after the new event');
    // After the break, the discovery begins from scratch.
    clock = 5000;
    await incremental.tenants();
    assert.equal(starts.at(-1), '0');
    await incremental.tenants();
    assert.notEqual(starts.at(-1), '0');
  } finally {
    await incremental.close();
  }
});

const insertSnapshotEvent = (tenant: string, aggregate: string) => (s: { query(sql: string, values: unknown[]): Promise<unknown> }) => s.query(
  `INSERT INTO fundacao.outbox (tenant_id, workspace_id, aggregate_id, aggregate_version, event_type, causation_id, correlation_id, payload)
   VALUES ($1, $2, $3, 1, 'dataset.snapshot_committed', 'c', 'c', '{}'::jsonb)`, [tenant, WS, aggregate]);

test('event prior to the beginning of the worker is found: the first step sweeps everything (part of 0) and only the following are incremental', async () => {
  // Event of a tenant who had snapshot before this scanner (and the worker who uses it) was born, for example after a reboot of the dispatcher.
  await w.app.withTenant('tenant-antigo', insertSnapshotEvent('tenant-antigo', 'dataset-antigo'));
  const starts: string[] = [];
  const late = createEventScanner({ connectionString: w.testDb.systemUrl }, { observe: after => starts.push(after) });
  try {
    assert.ok((await late.tenants()).includes('tenant-antigo'), 'the first past finds the event that was already in the outbox');
    assert.equal(starts[0], '0', 'the first step starts from scratch, not from the end of the outbox');
    // The following are incremental (from the last sequence seen) and the old tenant remains on the saved list.
    assert.ok((await late.tenants()).includes('tenant-antigo'));
    assert.notEqual(starts[1], '0');
    // An event that arrives after the beginning also enters, without rereading the past.
    await w.app.withTenant('tenant-depois', insertSnapshotEvent('tenant-depois', 'dataset-depois'));
    const found = await late.tenants();
    assert.ok(found.includes('tenant-antigo') && found.includes('tenant-depois'));
    assert.equal(starts[2], starts[1], 'the match only advances after reading');
    assert.notEqual(starts[2], '0');
  } finally {
    await late.close();
  }
});

test('event confirmed out of order (sequence smaller than the already seen) escapes incremental reading and the complete rereading finds it', async () => {
  let clock = 0;
  const incremental = createEventScanner({ connectionString: w.testDb.systemUrl }, { fullRescanMs: 1000, now: () => clock });
  try {
    await incremental.tenants();
    // The slow tenant transaction inserts first (minor sequence) and only confirms after the fast tenant (major sequence).
    let inserted!: () => void;
    let failed!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => { inserted = resolve; failed = reject; });
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const slow = w.app.withTenant('tenant-lento', async s => {
      await insertSnapshotEvent('tenant-lento', 'dataset-lento')(s);
      inserted();
      await hold;
    });
    // Failed before INSERT also wakes up waiting; the transaction cannot be stuck if an assertion fails.
    void slow.catch(failed);
    try {
      await ready;
      await w.app.withTenant('tenant-rapido', insertSnapshotEvent('tenant-rapido', 'dataset-rapido'));
      assert.ok((await incremental.tenants()).includes('tenant-rapido'));
    } finally {
      release();
      await slow;
    }
    assert.ok(!(await incremental.tenants()).includes('tenant-lento'), 'the incremental reading has already passed the sequence of slow event.');
    clock = 5000;
    assert.ok((await incremental.tenants()).includes('tenant-lento'), 'a releitura completa, a cada fullRescanMs, o encontra');
  } finally {
    await incremental.close();
  }
});

test('the system role also reads the sequence of the event (increasing discovery), nothing more than the', async () => {
  const system = new (await import('pg')).default.Client({ connectionString: w.testDb.systemUrl });
  await system.connect();
  try {
    assert.ok((await system.query('SELECT tenant_id, event_type, sequence FROM fundacao.outbox')).rows.length >= 3);
    await assert.rejects(system.query('SELECT event_id FROM fundacao.outbox'), /permission denied/);
  } finally {
    await system.end();
  }
});
