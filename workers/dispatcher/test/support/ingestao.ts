// End-to-end ingestion (DAT-38) combines the dispatcher, execution service, catalog, ingestion and staging with the actual file connector.
// Who runs Python: DATACUBE_PYTHON (a local interpreter, like in runner) or DATACUBE_TEST_PYTHON_IMAGE (the image of
// runtime, in a disposable container per run, without network and with rootfs read only: the work PC has no Python). Without either of the two, tests that
// depend on the function are skipped. Nothing here is production code.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { classify, describeTables, frameJob, parseOutput } from '../../src/sandbox.ts';
import type { SandboxArgs, SandboxResult } from '../../src/sandbox.ts';
import { receivedInputs } from './tabelas.ts';
import type { ControlledSandbox, SandboxMode } from './tabelas.ts';

const workerDir = fileURLToPath(new URL('../../../python/', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');

/** How to run the worker: local interpreter, disposable container or nothing (null = no Python in this environment). */
export function pythonCommand(): { command: string; args: string[] } | null {
  if (process.env.DATACUBE_PYTHON) return { command: process.env.DATACUBE_PYTHON, args: ['-I', '-B', `${workerDir}/worker.py`] };
  const image = process.env.DATACUBE_TEST_PYTHON_IMAGE;
  if (!image) return null;
  return {
    command: 'docker',
    args: [
      'run', '--rm', '-i', '--init', '--network', 'none', '--memory', '256m', '--pids-limit', '32', '--read-only', '--tmpfs', '/tmp:rw,size=16m', '--user', '10001:10001',
      '-v', `${workerDir}:/opt/datacube-worker:ro`, image, 'python', '-I', '-B', '/opt/datacube-worker/worker.py',
    ],
  };
}

/** The actual worker.py with the job exactly as the sandbox frames it (JSON + input files). `killed` simulates the worker's death in the middle. */
export function pythonSandbox(): ControlledSandbox | null {
  const runner = pythonCommand();
  if (!runner) return null;
  const sandbox = (async (args: SandboxArgs): Promise<SandboxResult> => {
    const started = Date.now();
    sandbox.seen.push({ attempt: args.attempt, inputs: receivedInputs(args.job), parameters: args.job.parameters });
    await sandbox.hook?.(args.attempt);
    if (args.signal?.aborted) return { outcome: args.signal.reason === 'lost' ? 'lost' : 'canceled', exitCode: null, durationMs: 1 };
    const mode: SandboxMode = sandbox.next.shift() ?? 'aggregate';
    if (mode === 'killed') return { outcome: 'infra', exitCode: 137, durationMs: 1 };
    const files = args.job.files ?? {};
    const tables = args.job.tables?.tables ?? [];
    const job = JSON.stringify({
      v: 1, source: args.job.source, entrypoint: args.job.entrypoint, parameters: args.job.parameters, secrets: args.job.secrets,
      ...(args.job.inputs && Object.keys(args.job.inputs).length > 0 ? { inputs: args.job.inputs } : {}),
      ...(tables.length > 0 ? { tables: describeTables(tables) } : {}),
      ...(Object.keys(files).length > 0 ? { files: Object.fromEntries(Object.keys(files).sort().map(name => [name, files[name]!.length])) } : {}),
      limits: { cpuSeconds: args.cpuSeconds, outputBytes: args.outputBytes, fileBytes: args.profile.sandbox.tmpfsBytes },
    });
    const child = spawn(runner.command, runner.args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', chunk => chunks.push(chunk as Buffer));
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.concat([frameJob(job, files), ...tables.flatMap(table => table.chunks)]));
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
