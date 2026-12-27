import test from 'node:test';
import assert from 'node:assert/strict';
import type { TypedValue } from '@datacube/contracts-ts';
import type { SnapshotReader, SnapshotRowsRequest } from '../../src/runtime.ts';
import { SnapshotReadMemo } from '../../src/snapshot-read-memo.ts';

const str = (value: string): TypedValue => ({ type: 'string', value });
const request = (): SnapshotRowsRequest => {
  const resource = { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd', version: 'v1' };
  return { tenantId: 't', workspaceId: 'w', dataset: { ...resource },
    snapshot: { resource: { ...resource }, snapshotId: 's1', digest: 'sha256:abc' },
    schema: { schemaVersion: 'v1', columns: [{ name: 'a', type: 'string', nullable: false }, { name: 'b', type: 'string', nullable: true }] } };
};
async function collect(reader: SnapshotReader, input = request()): Promise<TypedValue[][][]> {
  const batches: TypedValue[][][] = [];
  for await (const batch of reader.read(input)) batches.push(batch);
  return batches;
}

test('memo uses the entire request, keeps order of schema and is restricted to operation', async () => {
  const variants: Array<(r: SnapshotRowsRequest) => void> = [
    r => { r.tenantId = 'other'; }, r => { r.workspaceId = 'other'; },
    ...(['tenantId', 'workspaceId', 'kind', 'id', 'version'] as const).flatMap(field => [
      (r: SnapshotRowsRequest) => { r.dataset[field] = 'other'; },
      (r: SnapshotRowsRequest) => { r.snapshot.resource[field] = 'other'; },
    ]),
    r => { r.snapshot.snapshotId = 's2'; }, r => { r.snapshot.digest = 'sha256:def'; },
    r => { r.schema.schemaVersion = 'v2'; }, r => { r.schema.columns.reverse(); },
    r => { r.schema.columns[0]!.name = 'other'; }, r => { r.schema.columns[0]!.type = 'integer'; },
    r => { r.schema.columns[0]!.nullable = true; }, r => { r.schema.columns[0]!.precision = 20; },
    r => { r.schema.columns[0]!.scale = 2; }, r => { r.schema.columns[0]!.timezone = 'UTC'; },
    r => { r.schema.columns[0]!.crs = 'EPSG:4326'; },
  ];
  for (const mutate of variants) {
    let reads = 0;
    const source: SnapshotReader = { async *read() { reads++; yield [[str('a')]]; } };
    const memo = new SnapshotReadMemo(source);
    await collect(memo);
    const original = request();
    await collect(memo, { schema: original.schema, snapshot: original.snapshot, dataset: original.dataset, workspaceId: original.workspaceId, tenantId: original.tenantId });
    assert.equal(reads, 1, 'object field order does not change key');
    const changed = request(); mutate(changed);
    await collect(memo, changed);
    assert.equal(reads, 2, 'change in any field physically rereads');
    memo.dispose();
    await collect(new SnapshotReadMemo(source));
    assert.equal(reads, 3, 'new operation does not share entries');
  }
});

test('late failure, interruption, discard and overlay reading do not allow incomplete data', async () => {
  for (const interruption of ['late-failure', 'break', 'throw', 'dispose', 'overlap'] as const) {
    let reads = 0;
    const failure = new Error('verification after last batch');
    const source: SnapshotReader = { async *read() {
      reads++; yield [[str('a')]];
      if (interruption === 'late-failure' && reads === 1) throw failure;
    } };
    const memo = new SnapshotReadMemo(source);
    if (interruption === 'late-failure') await assert.rejects(collect(memo), failure);
    else if (interruption === 'throw') {
      await assert.rejects(async () => { for await (const _ of memo.read(request())) throw failure; }, failure);
    } else if (interruption === 'overlap') {
      const iterator = memo.read(request())[Symbol.asyncIterator]();
      await iterator.next();
      await collect(memo);
      assert.equal(reads, 2, 'concurrent reading uses font without second candidate');
      await iterator.return?.();
    } else {
      for await (const _ of memo.read(request())) {
        if (interruption === 'dispose') memo.dispose();
        break;
      }
    }
    const before = reads;
    await collect(memo);
    assert.equal(reads, before + 1, interruption);
    await collect(memo);
    assert.equal(reads, before + (interruption === 'dispose' ? 2 : 1));
    memo.dispose();
  }
});

test('copies before the yellow isolam buffer reused and miss and hit mutations', async () => {
  let reads = 0;
  const source: SnapshotReader = { async *read() {
    reads++;
    const batch = [[str('first')]];
    yield batch;
    batch[0]![0] = str('second');
    yield batch;
  } };
  const memo = new SnapshotReadMemo(source);
  for await (const batch of memo.read(request())) batch[0]![0]!.value = 'consumer';
  const expected = [[[str('first')]], [[str('second')]]];
  const hit = await collect(memo);
  assert.deepEqual(hit, expected);
  hit[0]![0]![0]!.value = 'changed hit';
  hit[1]!.push([str('extra')]);
  assert.deepEqual(await collect(memo), expected);
  assert.equal(reads, 1);
  memo.dispose();
});

test('individual and aggregate limits only disable admission, preserving the entire flow', async () => {
  for (const kind of ['bytes', 'rows', 'cells', 'aggregate-bytes', 'aggregate-rows', 'entries'] as const) {
    let reads = 0;
    const batch: TypedValue[][] = kind === 'bytes' ? [[str('x'.repeat(16 * 1024 * 1024))]]
      : kind === 'rows' ? Array.from({ length: 100_001 }, () => [])
      : kind === 'cells' ? [Array.from({ length: 500_001 }, () => str('x'))]
      : kind === 'aggregate-bytes' ? [[str('x'.repeat(9 * 1024 * 1024))]]
      : kind === 'aggregate-rows' ? Array.from({ length: 60_000 }, () => [])
      : [[str('a')]];
    const source: SnapshotReader = { async *read() { reads++; yield batch; yield [[str('tail')]]; } };
    const memo = new SnapshotReadMemo(source);
    const consume = async (input = request()) => {
      let batches = 0;
      for await (const part of memo.read(input)) { batches++; if (batches === 2) assert.deepEqual(part, [[str('tail')]]); }
      assert.equal(batches, 2, 'overflow saves the rest of the flow');
    };
    await consume();
    const aggregate = kind.startsWith('aggregate') || kind === 'entries';
    const changed = request(); changed.dataset.id = 'next';
    if (kind === 'entries') {
      for (let n = 1; n < 8; n++) { const input = request(); input.dataset.id = `d${n}`; await consume(input); }
    }
    if (aggregate) await consume(changed);
    const before = reads;
    await consume(aggregate ? changed : request());
    assert.equal(reads, before + 1, `${kind}: surplus does not enter the memo`);
    if (aggregate) { await consume(); assert.equal(reads, before + 1, 'previous entry remains intact'); }
    memo.dispose();
  }
});
