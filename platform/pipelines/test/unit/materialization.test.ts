import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import { prepareMaterialization, publishMaterialization } from '../../src/materialization.ts';
import type { MaterializationCandidate } from '../../src/materialization.ts';

const text = (value: string): TypedValue => ({ type: 'string', value });
const candidate = (): MaterializationCandidate => ({
  schema: { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }, { name: 'status', type: 'string', nullable: true }] },
  materialization: { operation: 'replace_snapshot', keyColumns: ['id'], digestVersion: 'typed-rows-v1' },
  quality: [], rows: [[text('P-1'), text('open')], [text('P-2'), text('open')], [text('P-3'), text('open')]],
});

test('full load: explicit update, inclusion and withdrawal; even content has stable digest', async () => {
  let current: TypedValue[][] = [];
  const sink = async (prepared: ReturnType<typeof prepareMaterialization>) => { current = prepared.rows; return 'receipt'; };
  await publishMaterialization(candidate(), sink);
  const next = candidate(); next.rows = [[text('P-4'), text('open')], [text('P-2'), text('closed')], [text('P-1'), text('open')]];
  const result = await publishMaterialization(next, sink);
  assert.deepEqual(current.map(row => row[0]), [text('P-1'), text('P-2'), text('P-4')]);
  assert.equal(current[1]![1]!.value, 'closed');
  const replay = prepareMaterialization({ ...next, rows: [...next.rows].reverse() });
  assert.equal(result.prepared.contentDigest, replay.contentDigest);
  assert.notEqual(prepareMaterialization(candidate()).contentDigest, replay.contentDigest);
  next.rows.push(next.rows[0]!);
  assert.throws(() => prepareMaterialization(next), (e: unknown) => e instanceof Refusal && e.code === 'snapshot_conflict');
});

test('block and quarantine do not call publication; warn publishes without exposing values', async () => {
  for (const mode of ['block', 'quarantine', 'warn'] as const) {
    const body = candidate();
    body.quality = [{ id: 'has-status', check: 'not_null', column: 'status', mode }];
    body.rows[1]![1] = { type: 'null', value: null };
    let calls = 0;
    const result = await publishMaterialization(body, async () => { calls++; return 'receipt'; });
    assert.equal(calls, mode === 'warn' ? 1 : 0);
    assert.deepEqual(result.prepared.violations, ['has-status']);
    assert.equal(result.prepared.decision, mode === 'warn' ? 'publish' : mode);
  }
  const invalid = candidate(); invalid.rows[0]![0] = { type: 'integer', value: '1' };
  assert.throws(() => prepareMaterialization(invalid));
});
