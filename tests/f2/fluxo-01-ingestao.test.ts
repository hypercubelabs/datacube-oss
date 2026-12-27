// F2-FLUXO-01 · step 1: intake of physical CSV (pt-BR) with dedupe and quarantine, by the actual connector and shipping routes; the dispatcher of the installation validates and publishes.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { csvOf, ensure, tokenOf, upload } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 1); });
after(async () => { await t.close(); });

test('F2-FLUXO-01 the four CSVs were published as datasets with real snapshot and the invalid line went into quarantine without dropping the file', () => {
  for (const name of ['customers', 'suppliers', 'orders', 'deliveries'] as const) assert.ok(w.datasets[name]?.snapshot?.snapshotId, `${name}: No snapshot published`);
  assert.equal(w.datasets.orders!.accepted, 8, 'the 8 valid lines of applications entered');
  assert.equal(w.ingestion!.quarantined, 1, 'invalid line (ABC value, 31/02 date) is in quarantine');
});

test('F2-FLUXO-01 the same file twice is duplicated from the first receipt: same dataset, no new fact', async () => {
  assert.equal(w.ingestion!.duplicateState, 'duplicate');
  assert.equal(w.ingestion!.duplicateOf, w.datasets.orders!.firstReceipt);
  const list = await t.api.get(`/v1/ingestions?connector=${w.datasets.orders!.connector}`, { token: tokenOf(t, w, 'carol') });
  assert.equal(list.status, 200, list.raw);
  assert.equal(list.body.items.filter((item: { state: string }) => item.state === 'published').length, 1, 'only one receipt published');
});

test('F2-FLUXO-01 adulterated file (hash announced different) and fake type are refused before recording; anyone who cannot ingest receives 404', async () => {
  assert.equal(w.ingestion!.refusedBeforeWrite, true);
  const carol = tokenOf(t, w, 'carol');
  const count = async (): Promise<number> => (await t.api.get(`/v1/ingestions?connector=${w.datasets.orders!.connector}`, { token: carol })).body.items.length;
  const before = await count();
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2, 3, 4, 5]);
  assertProblem(await upload(t, carol, w.datasets.orders!.connector, zip, 'falso.csv'), 422, 'invalid_schema');
  assertProblem(await upload(t, tokenOf(t, w, 'bob'), w.datasets.orders!.connector, csvOf('orders'), 'bob.csv'), 404, 'not_found');
  assert.equal(await count(), before, 'no new receipt');
});
