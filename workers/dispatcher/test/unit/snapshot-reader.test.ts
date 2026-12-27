// Projection production snapshot reader (DAT-39): the adapter `scan` as `SnapshotReader` port of ontology, in flow and in batches. The "Python" here is a Node script that mimics
// the adapter (NDJSON on output, output code as contract); the real adapter with PyIceberg is proven in armazenamento.yml.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectionError, maxProjectedRows } from '../../../../platform/ontology/src/index.ts';
import type { SnapshotRowsRequest } from '../../../../platform/ontology/src/index.ts';
import type { TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { SnapshotMissing, createPythonSnapshotReader } from '../../src/snapshot-reader.ts';
import type { SnapshotReaderOptions } from '../../src/snapshot-reader.ts';

const folder = mkdtempSync(join(tmpdir(), 'dc-reader-'));
const stub = join(folder, 'adapter.mjs');
// The copyer: records the request you received (STUB_REQUEST_FILE) and the pid (STUB_PID_FILE); writes STUB_ROWS lines of an integer, or STUB_RAW; STUB_SPLIT breaks a
// two-byte UTF-8 character between two pieces; STUB_SLOW waits after the lines; STUB_HANG never ends; it leaves with STUB_CODE.
writeFileSync(stub, `
import { readFileSync, writeFileSync } from 'node:fs';
const request = readFileSync(0, 'utf8');
if (process.env.STUB_REQUEST_FILE) writeFileSync(process.env.STUB_REQUEST_FILE, request);
if (process.env.STUB_PID_FILE) writeFileSync(process.env.STUB_PID_FILE, String(process.pid));
// Sai só depois que TUDO o que foi escrito saiu do cano: num cano (Linux) a escrita pode ficar pendente quando o leitor é mais lento, e process.exit() a descartaria (no runner a saída chegou cortada).
const done = () => process.stdout.write('', () => process.exit(Number(process.env.STUB_CODE ?? 0)));
if (process.env.STUB_HANG === '1') setInterval(() => {}, 1000);
else if (process.env.STUB_SPLIT === '1') {
  const bytes = Buffer.from(JSON.stringify([{ type: 'string', value: 'ação—é' }]) + '\\n');
  const cut = bytes.indexOf(0xc3) + 1;
  process.stdout.write(bytes.subarray(0, cut));
  setTimeout(() => { process.stdout.write(bytes.subarray(cut)); done(); }, 30);
} else {
  if (process.env.STUB_RAW !== undefined) process.stdout.write(process.env.STUB_RAW);
  for (let i = 0; i < Number(process.env.STUB_ROWS ?? 0); i += 1) process.stdout.write(JSON.stringify([{ type: 'integer', value: String(i) }]) + '\\n');
  if (process.env.STUB_SLOW === '1') setInterval(() => {}, 1000);
  else done();
}
`);
const request: SnapshotRowsRequest = {
  tenantId: 't', workspaceId: 'w', dataset: { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'pedidos', version: 'v3' },
  snapshot: { resource: { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'pedidos', version: 'v3' }, snapshotId: 'snap-3', digest: `sha256:${'a'.repeat(64)}` },
  schema: { schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] },
};
const reader = (env: Record<string, string>, extra: Partial<SnapshotReaderOptions> = {}) => createPythonSnapshotReader({ python: process.execPath, entry: [stub], env: { ...process.env, ...env } as NodeJS.ProcessEnv, ...extra });
async function collect(source: ReturnType<typeof reader>): Promise<{ batches: TypedValue[][][]; error: unknown }> {
  const batches: TypedValue[][][] = [];
  try {
    for await (const batch of source.read(request)) batches.push(batch);
    return { batches, error: null };
  } catch (error) {
    return { batches, error };
  }
}

test.after(() => rmSync(folder, { recursive: true, force: true }));

test('delivers the lines in batches, in order, and the request to the adapter takes dataset, schema, logical snapshot and limits', async () => {
  const file = join(folder, 'request.json');
  const { batches, error } = await collect(reader({ STUB_ROWS: '1250', STUB_REQUEST_FILE: file }, { batchRows: 500 }));
  assert.equal(error, null);
  assert.deepEqual(batches.map(batch => batch.length), [500, 500, 250]);
  assert.deepEqual(batches.flat().map(row => (row[0] as { value: string }).value), Array.from({ length: 1250 }, (_, i) => String(i)));
  const sent = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(sent, { dataset: request.dataset, schema: request.schema, snapshotId: 'snap-3', maxRows: maxProjectedRows + 1, maxBytes: 1024 ** 3 });
  assert.equal((await collect(reader({ STUB_ROWS: '0' }))).batches.length, 0);
});

test('slow consumer does not lose lines: the pipe fills, the adapter waits and the exit arrives whole and in order', async () => {
  const source = reader({ STUB_ROWS: '5000' }, { batchRows: 500 });
  const values: string[] = [];
  for await (const batch of source.read(request)) {
    for (const row of batch) values.push((row[0] as { value: string }).value);
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.deepEqual(values, Array.from({ length: 5000 }, (_, i) => String(i)));
});

test('UTF-8 character broken between two pieces of output arrives whole', async () => {
  const { batches, error } = await collect(reader({ STUB_SPLIT: '1' }));
  assert.equal(error, null);
  assert.deepEqual(batches.flat(), [[{ type: 'string', value: 'ação—é' }]]);
});

test('code 5 is nonexistent snapshot, 7 is too big (deterministic), the rest is failure; error response with code 0 and truncated output also fail', async () => {
  assert.ok((await collect(reader({ STUB_CODE: '5', STUB_RAW: '{"error":"snapshot_not_found"}\n' }))).error instanceof SnapshotMissing);
  const tooLarge = (await collect(reader({ STUB_CODE: '7' }))).error;
  assert.ok(tooLarge instanceof ProjectionError && tooLarge.code === 'too_large');
  const failing: Array<Record<string, string>> = [{ STUB_CODE: '1' }, { STUB_CODE: '2' }, { STUB_CODE: '0', STUB_RAW: '{"error":"x"}\n' }, { STUB_CODE: '0', STUB_RAW: '[{"type":"integer","value":"1"}]' }];
  for (const env of failing) {
    const error = (await collect(reader(env))).error;
    assert.ok(error instanceof Error && !(error instanceof ProjectionError) && !(error instanceof SnapshotMissing), JSON.stringify(env));
  }
});

test('failure after batches delivered throws (the projection undoes what it did to them)', async () => {
  const { batches, error } = await collect(reader({ STUB_ROWS: '700', STUB_CODE: '7' }, { batchRows: 500 }));
  assert.equal(batches.length, 1);
  assert.ok(error instanceof ProjectionError);
});

test('consumer who gives up kills the adapter; maximum time also', async () => {
  const pidFile = join(folder, 'pid');
  const source = reader({ STUB_ROWS: '600', STUB_SLOW: '1', STUB_PID_FILE: pidFile }, { batchRows: 500 });
  for await (const batch of source.read(request)) {
    assert.equal(batch.length, 500);
    break;
  }
  const pid = Number(readFileSync(pidFile, 'utf8'));
  const deadline = Date.now() + 5000;
  const alive = (): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(alive(), false, 'the adapter should have died');
  assert.ok(existsSync(pidFile));
  const hung = await collect(reader({ STUB_HANG: '1' }, { timeoutMs: 300 }));
  assert.ok(hung.error instanceof Error);
});
