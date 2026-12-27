// The bridge with the Iceberg Python adapter: requested by default input, environment for Python, and the adapter output code map (0 ok, 3 base, 4 attempt already
// prepared, 5 nonexistent snapshot, 6 schema that does not confer, any other = infrastructure failure). "Python" here is a Node script that mimics the adapter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { ScanNotFound, ScanTooLarge } from '../../src/inputs.ts';
import { FileRefused } from '../../src/files.ts';
import { AdapterFailure, pythonParquetRows, pythonScan, pythonScanStream, pythonStage, runAdapter } from '../../src/python-adapter.ts';
import type { AdapterOptions } from '../../src/python-adapter.ts';
import type { StageRequest } from '../../src/staging.ts';

const folder = mkdtempSync(join(tmpdir(), 'dc-adapter-'));
const stub = join(folder, 'adapter.mjs');
// The copyer returns what the environment sends (STUB_CODE/STUB_OUT) and echoes the request and environment it received when STUB_ECHO=1.
writeFileSync(stub, `
import { readFileSync } from 'node:fs';
const request = readFileSync(0, 'utf8');
const control = process.argv[2]?.startsWith('{') ? JSON.parse(process.argv[2]) : process.env;
if (control.STUB_HANG === '1') setInterval(() => {}, 1000);
else {
if (control.STUB_ECHO === '1') process.stdout.write(JSON.stringify({ command: process.argv.at(-1), request: JSON.parse(request), pythonPath: process.env.PYTHONPATH, catalog: process.env.DATACUBE_POLARIS_CATALOG, memory: process.env.DATACUBE_ADAPTER_MEMORY_BYTES, envKeys: Object.keys(process.env) }));
else if (control.STUB_FLOOD === '1') process.stdout.write('x'.repeat(200000));
else process.stdout.write(control.STUB_OUT ?? '');
process.exit(Number(control.STUB_CODE ?? 0));
}
`);
const options = (env: Record<string, string | undefined>, extra: Partial<AdapterOptions> = {}): AdapterOptions => ({ python: process.execPath, entry: [stub], env: { ...process.env, ...env } as NodeJS.ProcessEnv, ...extra });
const digest = `sha256:${'a'.repeat(64)}`;
const request: StageRequest = {
  dataset: { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd', version: 'current' }, runId: 'r', attemptId: 'a', snapshotId: 's', expectedSnapshotId: null,
  schema: { schemaVersion: 'v1', columns: [{ name: 'x', type: 'integer', nullable: false }] }, parquet: 'UEFSMQ==',
};

test.after(() => rmSync(folder, { recursive: true, force: true }));

test('the order goes by default input, the command is argument and the environment leads the path of Python and the catalog', async () => {
  const run = await runAdapter('stage', request, options({ STUB_ECHO: '1', DATACUBE_PYDEPS: '/opt/pydeps', DATACUBE_POLARIS_CATALOG: 'datacube' }));
  const echoed = JSON.parse(run.stdout.toString('utf8')) as { command: string; request: unknown; pythonPath: string; catalog: string };
  assert.deepEqual([run.code, echoed.command, echoed.request, echoed.catalog], [0, 'stage', request, 'datacube']);
  assert.match(echoed.pythonPath, /^\/opt\/pydeps/);
  assert.equal((JSON.parse(run.stdout.toString('utf8')) as { memory: string }).memory, String(3 * 1024 ** 3), 'Python default memory ceiling');
  assert.ok(echoed.pythonPath.replaceAll(sep, '/').endsWith('adapters/engines/iceberg-publisher/src'), echoed.pythonPath);
});

test('stage receives typed rows and empty overwrite without adding a fictitious Parquet file', async () => {
  const {parquet: _parquet, ...base}=request;
  for (const rows of [[], [[{type:'integer' as const,value:'7'}]]]) {
    const typed:StageRequest={...base,operation:'replace_snapshot',rows};
    const run=await runAdapter('stage',typed,options({STUB_ECHO:'1'}));
    const echoed=JSON.parse(run.stdout.toString('utf8')) as {request:StageRequest};
    assert.deepEqual(echoed.request,typed);
    assert.equal('parquet' in echoed.request,false);
    assert.deepEqual(await pythonStage(options({STUB_CODE:'0',STUB_OUT:JSON.stringify({metadataDigest:digest})}))(typed),{ok:true,metadataDigest:digest});
  }
});

test('stage in batches: sends the order, lines and count; reading that fails kills the adapter; who leaves before the end responds by code', async () => {
  const { parquet: _parquet, ...base } = request;
  const received = join(folder, 'lines.ndjson');
  const lines = join(folder, 'lines.mjs');
  writeFileSync(lines, `
import { createWriteStream } from 'node:fs';
if (process.env.STUB_CODE) process.exit(Number(process.env.STUB_CODE));
process.stdin.pipe(createWriteStream(process.env.STUB_FILE)).on('finish', () => process.stdout.write(JSON.stringify({ metadataDigest: '${digest}' })));
`);
  const stage = pythonStage(options({ STUB_FILE: received }, { entry: [lines] }));
  const batch = [[{ type: 'integer' as const, value: '7' }], [{ type: 'integer' as const, value: '8' }]];
  assert.deepEqual(await stage({ ...base, feed: async write => { await write(batch); await write([]); } }), { ok: true, metadataDigest: digest });
  assert.deepEqual(readFileSync(received, 'utf8').trim().split('\n').map(line => JSON.parse(line)), [base, ...batch, { rows: 2 }]);
  await assert.rejects(stage({ ...base, feed: async write => { await write(batch); throw new Error('banco caiu'); } }), /banco caiu/);
  const long = Array.from({ length: 5000 }, () => [{ type: 'string' as const, value: 'x'.repeat(200) }]);
  const gone = pythonStage(options({ STUB_CODE: '3' }, { entry: [lines] }));
  assert.deepEqual(await gone({ ...base, feed: async write => { for (let index = 0; index < 50; index++) await write(long); } }), { ok: false, error: 'base_mismatch' });
});

test('stage: 0 returns the descriptor digest; 6, 3 and 4 are known answers; crooked response or other code is infrastructure failure', async () => {
  const stage = (env: Record<string, string | undefined>) => pythonStage(options(env))(request);
  assert.deepEqual(await stage({ STUB_CODE: '0', STUB_OUT: JSON.stringify({ metadataDigest: digest }) }), { ok: true, metadataDigest: digest });
  assert.deepEqual(await stage({ STUB_CODE: '6', STUB_OUT: '{"error":"schema_mismatch"}' }), { ok: false, error: 'schema_mismatch' });
  assert.deepEqual(await stage({ STUB_CODE: '3', STUB_OUT: '{"error":"base_mismatch"}' }), { ok: false, error: 'base_mismatch' });
  assert.deepEqual(await stage({ STUB_CODE: '4' }), { ok: false, error: 'attempt_already_staged' });
  for (const env of [{ STUB_CODE: '1' }, { STUB_CODE: '2' }, { STUB_CODE: '0', STUB_OUT: '{}' }, { STUB_CODE: '0', STUB_OUT: JSON.stringify({ metadataDigest: 'sha256:curto' }) }]) {
    await assert.rejects(stage(env), /stage|metadataDigest|JSON/);
  }
});

test('scan: 0 returns NDJSON, 5 is missing snapshot (null), other failed code', async () => {
  const scan = (env: Record<string, string | undefined>) => pythonScan(options(env))({ dataset: request.dataset, schema: request.schema, snapshotId: 's', maxRows: 1000, maxBytes: 1000 });
  assert.equal(Buffer.from((await scan({ STUB_CODE: '0', STUB_OUT: '[{"type":"integer","value":"1"}]\n' }))!).toString('utf8'), '[{"type":"integer","value":"1"}]\n');
  assert.equal(await scan({ STUB_CODE: '5' }), null);
  await assert.rejects(scan({ STUB_CODE: '1' }), /scan/);
});

test('scan in flow: delivers the bytes; nonexistent snapshot, limit and failure have seen error without delivering error response as given', async () => {
  const scan = async (env: Record<string, string | undefined>) => {
    const chunks: Buffer[] = [];
    for await (const chunk of pythonScanStream(options(env))({ dataset: request.dataset, schema: request.schema, snapshotId: 's', maxRows: 1000, maxBytes: 1000 })) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };
  assert.equal(await scan({ STUB_CODE: '0', STUB_OUT: '["1"]\n' }), '["1"]\n');
  assert.equal(await scan({ STUB_CODE: '0' }), '');
  await assert.rejects(scan({ STUB_CODE: '5', STUB_OUT: '{"error":"not_found"}' }), ScanNotFound);
  await assert.rejects(scan({ STUB_CODE: '7', STUB_OUT: '["1"]\n{"error":"too_large"}' }), ScanTooLarge);
  await assert.rejects(scan({ STUB_CODE: '1' }), /scan/);
});

test('the maximum time kills the adapter and the call fails', async () => {
  await assert.rejects(runAdapter('scan', {}, options({ STUB_HANG: '1' }, { timeoutMs: 300 })), /excedeu o tempo/);
});

test('memory limit: the requested value goes to Python (RLIMIT_DATA); code 7 is "too big", deterministic, and not infrastructure failure', async () => {
  const run = await runAdapter('scan', {}, options({ STUB_ECHO: '1' }, { memoryBytes: 512 * 1024 ** 2 }));
  assert.equal((JSON.parse(run.stdout.toString('utf8')) as { memory: string }).memory, String(512 * 1024 ** 2));
  assert.deepEqual(await pythonStage(options({ STUB_CODE: '7' }))(request), { ok: false, error: 'too_large' });
  await assert.rejects(pythonScan(options({ STUB_CODE: '7' }))({ dataset: request.dataset, schema: request.schema, snapshotId: 's', maxRows: 10, maxBytes: 10 }), (error: unknown) => error instanceof ScanTooLarge);
});

test('the output of the subprocess has limit: above it the subprocess is killed and the call counts as too large', async () => {
  const run = await runAdapter('scan', {}, options({ STUB_FLOOD: '1' }, { maxOutputBytes: 1000 }));
  assert.deepEqual([run.code, run.stdout.length], [7, 0]);
  // The scan derives the order limit (maxBytes plus slack): 200,000 bytes pass 1000 + 64 KiB.
  await assert.rejects(pythonScan(options({ STUB_FLOOD: '1' }))({ dataset: request.dataset, schema: request.schema, snapshotId: 's', maxRows: 10, maxBytes: 1000 }), (error: unknown) => error instanceof ScanTooLarge);
});

test('rows (DAT-38): 0 returns the compact NDJSON, 6 is unreadable file or non-certified type, 7 is too big; another code is infrastructure', async () => {
  const rowOptions = (control: Record<string, string>) => options({}, { entry: [stub, JSON.stringify(control)] });
  const rows = (control: Record<string, string>) => pythonParquetRows(rowOptions(control))(Buffer.from('PAR1....PAR1'), { maxRows: 10, maxBytes: 1000 });
  assert.equal((await rows({ STUB_CODE: '0', STUB_OUT: '{"columns":[]}\n' })).toString('utf8'), '{"columns":[]}\n');
  await assert.rejects(rows({ STUB_CODE: '6' }), (error: unknown) => error instanceof FileRefused && error.reason === 'invalid');
  await assert.rejects(rows({ STUB_CODE: '7' }), (error: unknown) => error instanceof FileRefused && error.reason === 'too_large');
  await assert.rejects(rows({ STUB_CODE: '1' }), /normalizador/);
  const echoed = JSON.parse((await pythonParquetRows(rowOptions({ STUB_ECHO: '1' }))(Buffer.from('xyz'), { maxRows: 5, maxBytes: 99 })).toString('utf8')) as { command: string; request: unknown };
  assert.deepEqual([echoed.command, echoed.request], ['rows', { parquet: Buffer.from('xyz').toString('base64'), maxRows: 5, maxBytes: 99 }]);
});

test('rows only gets the minimal environment, without dispatcher secret', async () => {
  const clean = options({ DATACUBE_TEST_SECRET: 'sentinela', DATACUBE_POLARIS_CATALOG: 'catalogo' }, {
    entry: [stub, JSON.stringify({ STUB_ECHO: '1' })], pythonPath: ['/opt/pydeps'], memoryBytes: 512 * 1024 ** 2,
  });
  const echoed = JSON.parse((await pythonParquetRows(clean)(Buffer.from('PAR1'), { maxRows: 1, maxBytes: 1000 })).toString('utf8')) as { envKeys: string[]; pythonPath: string; memory: string };
  // The Windows test environment can add these system variables when creating the process, even with explicit `env`.
  const windowsDefaults = new Set(process.platform === 'win32' ? ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR'] : []);
  assert.deepEqual(echoed.envKeys.filter(key => !windowsDefaults.has(key.toUpperCase())).sort(), ['ARROW_DEFAULT_MEMORY_POOL', 'ARROW_IO_THREADS', 'DATACUBE_ADAPTER_MEMORY_BYTES', 'OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'PATH', 'PYTHONDONTWRITEBYTECODE', 'PYTHONPATH'].sort());
  assert.equal(echoed.pythonPath, '/opt/pydeps');
  assert.equal(echoed.memory, String(512 * 1024 ** 2));
});

test('rows: death by the way is deterministic refusal', { skip: process.platform === 'win32' ? 'TerminateProcess não informa sinal; vetor POSIX requer runner Linux' : false }, async () => {
  const pidFile = join(folder, 'rows.pid');
  const killed = join(folder, 'rows-killed.mjs');
  writeFileSync(killed, `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);`);
  const pending = pythonParquetRows(options({}, { entry: [killed, pidFile], timeoutMs: 5000 }))(Buffer.from('PAR1'), { maxRows: 1, maxBytes: 1000 });
  const refused = assert.rejects(pending, (error: unknown) => error instanceof FileRefused && error.reason === 'too_large');
  const deadline = Date.now() + 3000;
  while (!existsSync(pidFile) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(existsSync(pidFile), 'o normalizador iniciou');
  process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
  await refused;
});

test('the adapter rises with system allocator and few Arrow threads, and the infrastructure failure leads only code and signal (diagnosis)', async () => {
  const run = await runAdapter('stage', request, options({ STUB_ECHO: '1' }));
  const keys = (JSON.parse(run.stdout.toString('utf8')) as { envKeys: string[] }).envKeys;
  for (const key of ['ARROW_DEFAULT_MEMORY_POOL', 'ARROW_IO_THREADS', 'OMP_NUM_THREADS']) assert.ok(keys.includes(key), key);
  const failure = await pythonStage(options({ STUB_CODE: '1', STUB_OUT: 'segredo-que-nao-pode-vazar' }))(request).catch((error: unknown) => error);
  assert.ok(failure instanceof AdapterFailure);
  assert.deepEqual([failure.name, failure.code, failure.signal], ['AdapterFailure', 1, null]);
  assert.doesNotMatch(failure.message, /segredo/);
});
