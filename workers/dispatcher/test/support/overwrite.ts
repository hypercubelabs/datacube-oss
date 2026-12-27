// DAT-58 focal proof: Real Python/DuckDB/Parquet in serial containers without network (256MiB).
// The physical catalogue and S3 remain explicit doubles. test_replace.py proves Iceberg manifests separately.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import type { LogicalSchema, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { classify, describeTables, frameJob, parseOutput } from '../../src/sandbox.ts';
import type { SandboxRunner } from '../../src/sandbox.ts';
import { fakeBackend } from './fake-backend.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const image = process.env.DATACUBE_TEST_ADAPTER_IMAGE ?? 'datacube-dispatcher:local';

async function python(source: string, input: Buffer, libs: string): Promise<{ code: number; bytes: Buffer }> {
  const child = spawn('docker', ['run', '--rm', '-i', '--network', 'none', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '--pids-limit', '48',
    '--read-only', '--tmpfs', '/tmp:rw,size=32m', '--user', '10001:10001', '--entrypoint', 'python',
    '-e', `PYTHONPATH=${libs}`, '-e', 'ARROW_NUM_THREADS=1', '-e', 'OMP_NUM_THREADS=1', '-v', `${root}:/repo:ro`, image, '-B', '-c', source], { stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  const errors: Buffer[] = [];
  child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
  child.stderr.on('data', chunk => errors.push(chunk as Buffer));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const code = await new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', value => resolve(value ?? 137)); });
  if (code !== 0) throw new Error(`Python focal saiu ${code}: ${Buffer.concat(errors).toString().slice(-1000)}`);
  return { code, bytes: Buffer.concat(chunks) };
}

export const offlineSandbox: SandboxRunner = async args => {
  const sql = args.profile.dialect === 'duckdb';
  const { tables, ...rest } = args.job;
  const job = JSON.stringify({ v: 1, ...rest, ...(tables ? { tables: describeTables(tables.tables) } : {}), files: Object.fromEntries(Object.entries(args.job.files ?? {}).map(([name, bytes]) => [name, bytes.length])),
    limits: { cpuSeconds: args.cpuSeconds, outputBytes: args.outputBytes, fileBytes: args.profile.sandbox.tmpfsBytes, memoryBytes: args.memoryBytes, threads: 1, maxRows: args.maxResultRows ?? 100_000 } });
  const path = `/repo/workers/python/${sql ? 'duckdb_worker.py' : 'worker.py'}`;
  const source = `import runpy, sys; sys.path.insert(0, '/repo/workers/python'); runpy.run_path('${path}', run_name='__main__')`;
  const result = await python(source, Buffer.concat([frameJob(job, args.job.files ?? {}), ...(tables?.tables ?? []).flatMap(table => table.chunks)]), sql ? '/opt/duckdb-dist' : '');
  const output = parseOutput(result.bytes);
  const verdict = classify({ imposed: null, oomKilled: false, exitCode: result.code, lastLine: output.lastLine, files: output.files });
  return { outcome: verdict.outcome, exitCode: result.code, durationMs: 1, ...(verdict.outcome === 'ok' ? { value: verdict.value, resultDigest: digest(verdict.value), files: verdict.files ?? [] } : {}) };
};

export async function overwriteBackend() {
  const backend = await fakeBackend();
  const stage = backend.stage;
  const schemas = new Map<string, LogicalSchema>();
  backend.stage = async request => {
    const result = await stage(request);
    if (!result.ok) return result;
    const source = [
      'import base64, io, json, sys',
      "sys.path.insert(0, '/repo/adapters/engines/iceberg-publisher/src')",
      'from datacube_iceberg.schema import parquet_to_arrow, arrow_to_typed_rows',
      'value = json.load(sys.stdin)',
      "table = parquet_to_arrow(value['schema'], base64.b64decode(value['parquet']))",
      "print(json.dumps(arrow_to_typed_rows(value['schema'], table)))",
    ].join('\n');
    const decoded = await python(source, Buffer.from(JSON.stringify(request)), '/opt/pydeps');
    const rows = JSON.parse(decoded.bytes.toString()) as TypedValue[][];
    const base = request.expectedSnapshotId === null || request.operation === 'replace_snapshot' ? [] : backend.registry.get(`${request.dataset.id}@${request.expectedSnapshotId}`) ?? [];
    backend.registry.set(`${request.dataset.id}@${request.snapshotId}`, [...base, ...rows]);
    schemas.set(`${request.dataset.id}@${request.snapshotId}`, request.schema);
    return result;
  };
  const scan = backend.scan;
  backend.scan = async request => {
    const key = `${request.dataset.id}@${request.snapshotId}`;
    const schema = schemas.get(key);
    if (!schema) return scan(request);
    const indexes = request.schema.columns.map(column => schema.columns.findIndex(stored => stored.name === column.name));
    return Buffer.from(backend.registry.get(key)!.map(row => JSON.stringify(indexes.map(index => row[index]!)) + '\n').join(''));
  };
  return backend;
}
