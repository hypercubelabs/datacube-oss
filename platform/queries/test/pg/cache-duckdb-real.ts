// Real DuckDB worker used by the DAT-92 proof. It uses the same protocol and the
// same homologated libraries as the adapter, without depending on the local installation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../../..');
const image = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
const libs = resolve(root, 'adapters/engines/duckdb/libs');
const worker = resolve(root, 'workers/python');

export async function duck(job: unknown): Promise<unknown> {
  assert.ok(existsSync(libs), 'the approved DuckDB libraries must be available');
  const text = JSON.stringify(job);
  const frame = Buffer.concat([Buffer.from(`${Buffer.byteLength(text)}\n`), Buffer.from(text), Buffer.from('\n')]);
  const args = ['run', '--rm', '-i', '--name', `dc-dat92-cache-${process.pid}`, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', '--memory', '512m', '--user', '10001:10001', '-v', `${worker}:/w:ro`, '-v', `${libs}:/opt/datacube-libs:ro`, image, 'python', '-I', '-B', '/w/duckdb_worker.py'];
  return new Promise((resolveResult, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = []; const err: Buffer[] = [];
    child.stdout.on('data', chunk => out.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => err.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) return reject(new Error(`Real DuckDB closed with ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 300)}`));
      try { resolveResult(JSON.parse(Buffer.concat(out).toString('utf8'))); } catch (error) { reject(error); }
    });
    child.stdin.end(frame);
  });
}
