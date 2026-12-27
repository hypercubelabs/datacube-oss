// Real backend of the tables (only in the armazenamento.yml job): SeaweedFS and Polaris real, the Python adapter with PyIceberg and PyArrow (F0 lock wheels) and
// the worker.py real as the Python subprocess of the test image (the same 3.12.11 of runtime). The sandbox here is NOT the container: the insulation is proven in
// test/docker; this proof is from the data path (entry -> function -> Parquet -> staging -> stage of Iceberg -> commit -> physical CAS).
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { PolarisClient, S3Client, readPolarisCredential } from '../../../../platform/storage/src/index.ts';
import { pythonScan, pythonScanStream, pythonStage, runAdapter } from '../../src/python-adapter.ts';
import { classify, describeTables, frameJob, parseOutput } from '../../src/sandbox.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { A, WS, receivedInputs } from './tabelas.ts';
import type { Backend, ControlledSandbox, SandboxMode } from './tabelas.ts';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`defina ${name}`);
  return value;
};
const secret = (name: string): string => readFileSync(`${env('DATACUBE_SECRETS_DIR', '/run/secrets')}/${name}`, 'utf8').trim();

const workerPath = fileURLToPath(new URL('../../../python/worker.py', import.meta.url));
const duckdbWorkerPath = fileURLToPath(new URL('../../../python/duckdb_worker.py', import.meta.url));
/** It also writes a file outside the stated scope (the hostile function that tries to publish in another dataset). */
const strayCode = [
  '',
  '_dc_main = main',
  'def main(parameters, secrets):',
  '    resultado = _dc_main(parameters, secrets)',
  '    write_parquet("outro", [{"name": "x", "type": "integer", "nullable": False}], [(1,)])',
  '    return resultado',
  '',
].join('\n');

/** The actual worker.py in a Python subprocess with the same container input and output protocol. */
export function processSandbox(): ControlledSandbox {
  const sandbox = (async (args: SandboxArgs): Promise<SandboxResult> => {
    const started = Date.now();
    sandbox.seen.push({ attempt: args.attempt, inputs: receivedInputs(args.job), parameters: args.job.parameters });
    await sandbox.hook?.(args.attempt);
    const tables = args.job.tables?.tables ?? [];
    const mode: SandboxMode = sandbox.next.shift() ?? 'aggregate';
    const job = JSON.stringify({
      v: 1, source: mode === 'stray-file' ? args.job.source + strayCode : args.job.source, entrypoint: args.job.entrypoint, parameters: args.job.parameters, secrets: args.job.secrets,
      ...(args.job.inputs && Object.keys(args.job.inputs).length > 0 ? { inputs: args.job.inputs } : {}),
      ...(tables.length > 0 ? { tables: describeTables(tables) } : {}),
      limits: {
        cpuSeconds: args.cpuSeconds, outputBytes: args.outputBytes, fileBytes: args.profile.sandbox.tmpfsBytes, memoryBytes: args.memoryBytes,
        threads: Math.max(1, Math.floor(args.profile.sandbox.nanoCpus / 1e9)), ...(args.maxResultRows !== undefined ? { maxRows: args.maxResultRows } : {}),
      },
    });
    // Engine duckdb: the actual duckdb_worker.py (lock libraries are in /opt/datacube-libs on the test image).
    const child = spawn(process.env.DATACUBE_PYTHON ?? 'python', ['-I', '-B', args.profile.dialect === 'duckdb' ? duckdbWorkerPath : workerPath], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.concat([frameJob(job), ...tables.flatMap(table => table.chunks)]));
    // Worker killed from outside, before delivering anything: the dispatcher reads it as output 137 (infrastructure).
    if (mode === 'killed') child.kill('SIGKILL');
    const code = await new Promise<number | null>(resolve => child.on('close', exit => resolve(exit)));
    const exitCode = code ?? 137;
    const output = parseOutput(Buffer.concat(chunks));
    const verdict = classify({ imposed: null, oomKilled: false, exitCode, lastLine: output.lastLine, files: output.files });
    return {
      outcome: verdict.outcome, exitCode, durationMs: Date.now() - started,
      ...(verdict.outcome === 'ok' ? { value: verdict.value, resultDigest: digest(verdict.value), files: verdict.files ?? [] } : {}),
    };
  }) as ControlledSandbox;
  sandbox.next = [];
  sandbox.seen = [];
  return sandbox;
}

export async function realBackend(): Promise<Backend> {
  const gatewayCredentials = { accessKeyId: secret('s3_gateway_access_key'), secretAccessKey: secret('s3_gateway_secret_key') };
  const s3 = new S3Client({ endpoint: env('DATACUBE_STORAGE_ENDPOINT'), bucket: 'datacube', credentials: gatewayCredentials });
  const credentialFile = env('DATACUBE_POLARIS_CREDENTIAL_FILE');
  const polaris = new PolarisClient({ endpoint: env('DATACUBE_POLARIS_ENDPOINT'), catalog: 'datacube', credential: () => readPolarisCredential(credentialFile) });
  const adapter = { env: { ...process.env, DATACUBE_POLARIS_CATALOG: 'datacube' } };
  return {
    mode: 'real', s3, polaris, sandbox: processSandbox(),
    stage: pythonStage(adapter),
    scan: pythonScan(adapter),
    scanStream: pythonScanStream(adapter),
    async stageRows(input) {
      const run = await runAdapter('stage', {
        dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: input.datasetId, version: 'current' }, runId: input.runId, attemptId: input.attemptId, snapshotId: input.snapshotId,
        expectedSnapshotId: input.expectedSnapshotId, schema: input.schema, rows: input.rows,
      }, adapter);
      if (run.code !== 0) throw new Error(`stage failed (${run.code} code): ${run.stdout.toString('utf8').trim()}`);
      return (JSON.parse(run.stdout.toString('utf8')) as { metadataDigest: string }).metadataDigest;
    },
    async close() {},
  };
}
