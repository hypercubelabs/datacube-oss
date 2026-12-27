// Shared executor of the real tests DAT-91: working protocol and identical
// insulation to the adapter DuckDB, without depending on installation 8470.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../..');
const image = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
const libs = resolve(root, 'adapters/engines/duckdb/libs');
const worker = resolve(root, 'workers/python');

/** Runs a job framed in the actual DuckDB worker, without network and only read. */
export async function duck(job: unknown): Promise<unknown> {
  assert.ok(existsSync(libs), 'the DuckDB wheel of the adapter shall be installed before the test');
  const text = JSON.stringify(job);
  const frame = Buffer.concat([Buffer.from(`${Buffer.byteLength(text)}\n`, 'utf8'), Buffer.from(text, 'utf8'), Buffer.from('\n', 'utf8')]);
  const args = ['run', '--rm', '-i', '--name', `dc-dat91-metric-execution-${process.pid}`, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', '--memory', '512m', '--user', '10001:10001', '-v', `${worker}:/w:ro`, '-v', `${libs}:/opt/datacube-libs:ro`, image, 'python', '-I', '-B', '/w/duckdb_worker.py'];
  return await new Promise((resolveResult, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout: Buffer[] = []; const stderr: Buffer[] = [];
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) return reject(new Error(`DuckDB worker closed with ${code}: ${Buffer.concat(stderr).toString('utf8').slice(0, 300)}`));
      try { resolveResult(JSON.parse(Buffer.concat(stdout).toString('utf8'))); } catch (error) { reject(error); }
    });
    child.stdin.end(frame);
  });
}
