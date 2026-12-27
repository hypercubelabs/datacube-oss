// DAT-248 (CMP-05, Datacube Database CDF): parser of the test_decoding output, slot alarm and slot name. No PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCdfStatus, cdfSlotName, isoFromCommitTimestamp, parseTestDecoding, slotLevel, toHistoryRows } from '../../src/lakebase/cdf.ts';

const rows = (...lines: string[]) => lines.map((data, i) => ({ lsn: `0/${(0x100 + i * 8).toString(16).toUpperCase()}`, xid: '7', data }));
const tx = (...body: string[]) => rows('BEGIN 7', ...body, 'COMMIT 7 (at 2026-11-08 10:30:49.486616+00)');

test('CDF parser: INSERT with hard text, NULL, numeric types, date, array and type with spaces', () => {
  const { changes } = parseTestDecoding(tx(
    `table public.t: INSERT: id[integer]:1 nome[text]:'a ''b'' "c" x=1 [text]:y' n[numeric]:12.50 d[timestamp with time zone]:'2026-11-08 10:00:00+00' f[double precision]:NaN ok[boolean]:true tags[text[]]:'{x,"y z"}' z[text]:null s[text]:'null'`));
  assert.equal(changes.length, 1);
  const c = changes[0]!;
  assert.equal(c.op, 'insert');
  assert.deepEqual([c.schema, c.table, c.xid, c.commitTimestamp], ['public', 't', '7', '2026-11-08T10:30:49.486616Z']);
  assert.deepEqual(c.newValues, { id: '1', nome: `a 'b' "c" x=1 [text]:y`, n: '12.50', d: '2026-11-08 10:00:00+00', f: 'NaN', ok: 'true', tags: '{x,"y z"}', z: null, s: 'null' });
  assert.deepEqual(c.columns.map(x => x.type), ['integer', 'text', 'numeric', 'timestamp with time zone', 'double precision', 'boolean', 'text[]', 'text', 'text']);
  assert.equal(c.oldValues, null);
});

test('CDF parser: UPDATE with old-key (REPLICA IDENTITY FULL), TOAST intact, DELETE, TRUNCATE and quotation marks identifiers', () => {
  const { changes, pending } = parseTestDecoding(tx(
    `table "Meu Schema"."Tab ""x"".y": UPDATE: old-key: id[integer]:1 "Col A"[text]:'um dois' new-tuple: id[integer]:1 "Col A"[text]:'tr es' big[text]:unchanged-toast-datum`,
    `table public.t: DELETE: id[integer]:2 nome[text]:'linha
com quebra'`,
    `table public.t: DELETE: (no-tuple-data)`,
    `table public.t: TRUNCATE: (no-flags)`));
  assert.equal(pending, 0);
  const [u, d, e, t] = changes;
  assert.deepEqual([u!.schema, u!.table, u!.op], ['Meu Schema', 'Tab "x".y', 'update']);
  assert.deepEqual(u!.oldValues, { id: '1', 'Col A': 'um dois' });
  assert.deepEqual(u!.newValues, { id: '1', 'Col A': 'tr es' });
  assert.deepEqual(u!.unchangedToast, ['big']);
  assert.deepEqual(d!.oldValues, { id: '2', nome: 'linha\ncom quebra' });
  assert.deepEqual(e!.oldValues, {});
  assert.equal(t!.op, 'truncate');
  assert.deepEqual(toHistoryRows(u!).map(r => r._pg_change_type), ['update_preimage', 'update_postimage']);
  assert.deepEqual(toHistoryRows(d!).map(r => r._pg_change_type), ['delete']);
});

test('CDF parser: transactions without COMMIT remain pending, unexpected lines and mismatched COMMIT are rejected', () => {
  assert.deepEqual(parseTestDecoding(rows('BEGIN 7', `table public.t: INSERT: id[integer]:1`)), { changes: [], pending: 1 });
  assert.throws(() => parseTestDecoding(rows('BEGIN 7', 'algo estranho')), /unrecognized test_decoding line/);
  assert.throws(() => parseTestDecoding(rows('BEGIN 7', 'COMMIT 8 (at 2026-11-08 10:30:49+00)')), /COMMIT/);
  assert.throws(() => parseTestDecoding(rows(`table public.t: INSERT: id[integer]:1`)), /change outside a transaction/);
  assert.throws(() => parseTestDecoding(tx(`table public.t: INSERT: nome[text]:'sem fechar`)), /unterminated string/);
});

test('CDF: commit timestamps with microseconds and any UTC offset', () => {
  assert.equal(isoFromCommitTimestamp('2026-11-08 10:30:49.5+00'), '2026-11-08T10:30:49.500000Z');
  assert.equal(isoFromCommitTimestamp('2026-11-08 10:30:49.000001-03'), '2026-11-08T13:30:49.000001Z');
  assert.equal(isoFromCommitTimestamp('2026-11-08 10:30:49+05:30'), '2026-11-08T05:00:49.000000Z');
  assert.throws(() => isoFromCommitTimestamp('ontem'), /invalid commit timestamp/);
});

test('CDF: Slot name only comes out of a UUID; byte-retained alarm, wal_status and limit failure', () => {
  assert.equal(cdfSlotName('0123ABCD-0123-4567-89ab-0123456789ab'), 'dcf_0123abcd0123456789ab0123456789ab');
  for (const bad of ['', 'x', "0123abcd-0123-4567-89ab-0123456789a'; DROP", '0123abcd-0123-4567-89ab-0123456789abc']) assert.throws(() => cdfSlotName(bad), /feed/);
  const GB = 1024 ** 3;
  const slot = (retainedBytes: number, walStatus: string | null = 'reserved', active = true) => ({ slot: 'dcf_' + 'a'.repeat(32), database: 'lb_0123456789abcdef', active, retainedBytes, walStatus, safeWalSizeBytes: null });
  assert.equal(slotLevel(slot(0.5 * GB), GB), 'ok');
  assert.equal(slotLevel(slot(0.85 * GB, 'extended'), GB), 'warning');
  assert.equal(slotLevel(slot(0.97 * GB, 'extended'), GB), 'critical');
  assert.equal(slotLevel(slot(1, 'unreserved'), GB), 'critical');
  assert.equal(slotLevel(slot(1, 'lost'), GB), 'critical');
  assert.equal(slotLevel(slot(1, 'reserved', false), null), 'critical', 'homeless, slot stopped fills the disk');
  const status = buildCdfStatus([slot(0.1 * GB), slot(0.9 * GB)], GB, new Date('2026-11-08T12:00:00Z'));
  assert.equal(status.level, 'warning');
  assert.equal(status.slots[1]!.usedPercent, 90);
  assert.equal(buildCdfStatus([], GB).level, 'ok');
});

test('CDF parser: TRUNCATE of various tables becomes a change per table, with schema and own quotes', () => {
  const { changes } = parseTestDecoding(tx(
    `table public.a, "Meu Schema"."b, ""c"": x": TRUNCATE: restart_seqs cascade`,
    `table public.t3, public.t4: TRUNCATE: (no-flags)`));
  assert.deepEqual(changes.map(c => [c.op, c.schema, c.table]), [['truncate', 'public', 'a'], ['truncate', 'Meu Schema', 'b, "c": x'], ['truncate', 'public', 't3'], ['truncate', 'public', 't4']]);
  assert.throws(() => parseTestDecoding(tx(`table public.a, public.b: INSERT: id[integer]:1`)), /table list outside TRUNCATE/);
});
