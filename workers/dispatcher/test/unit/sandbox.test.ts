// The Sandbox cycle (real client -> real proxy -> fake Docker) and the end-of-try rating.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { digest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { createDockerClient } from '../../src/docker-client.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import type { DockerProxy } from '../../src/docker-proxy.ts';
import { loadProfiles } from '../../src/profiles.ts';
import { EXIT, MAX_FILE_BYTES, MAX_FILE_COUNT, MAX_TABLE_BYTES, classify, dockerSandbox, filesFit, frameJob, parseOutput } from '../../src/sandbox.ts';
import type { SandboxFile } from '../../src/sandbox.ts';
import type { SandboxArgs } from '../../src/sandbox.ts';
import { startFakeDocker } from '../fake-docker.ts';
import type { Behavior, FakeDocker } from '../fake-docker.ts';

const profile = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' }).find(candidate => candidate.engineId === 'python-sandbox');
let docker: FakeDocker;
let proxy: DockerProxy;
let behavior: (job: any) => Behavior = () => ({});
let counter = 0;
let sandbox: ReturnType<typeof dockerSandbox>;

before(async () => {
  docker = await startFakeDocker(job => behavior(job));
  proxy = createDockerProxy({ upstream: docker.endpoint, profiles: [profile!] });
  const endpoint = await proxy.listen({ host: '127.0.0.1', port: 0 });
  sandbox = dockerSandbox(createDockerClient(endpoint));
});
after(async () => {
  await proxy.close();
  await docker.close();
});

const args = (patch: Partial<SandboxArgs> = {}): SandboxArgs => ({
  profile: profile!, attempt: `att-${++counter}`, worker: 'worker-1', memoryBytes: 64 * 1024 * 1024, timeoutMs: 5000, cpuSeconds: 2, outputBytes: 4096,
  job: { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: { n: { type: 'integer', value: '3' } }, secrets: { chave: 'valor-secreto' } }, ...patch,
});
const line = (result: unknown) => `${JSON.stringify({ v: 1, ok: true, result })}\n`;
const lastContainer = () => [...docker.containers.values()].at(-1)!;

test('success: result and digest exit the worker protocol; job goes by default input and container is removed', async () => {
  behavior = () => ({ stdout: `ruído da função\n${line({ soma: 6 })}`, exitCode: 0 });
  const result = await sandbox(args());
  assert.deepEqual([result.outcome, result.value, result.resultDigest, result.exitCode], ['ok', { soma: 6 }, digest({ soma: 6 }), 0]);
  const container = lastContainer();
  assert.equal(container.removed, true);
  const job = JSON.parse(container.stdin.toString('utf8'));
  assert.deepEqual(Object.keys(job).sort(), ['entrypoint', 'limits', 'parameters', 'secrets', 'source', 'v']);
  // memoryBytes and threads are from the duckdb engine (DuckDB limit below container limit); python-sandbox ignores them. maxRows only goes when the dispatcher asks.
  assert.deepEqual(job.limits, { cpuSeconds: 2, outputBytes: 4096, fileBytes: profile!.sandbox.tmpfsBytes, memoryBytes: 64 * 1024 * 1024, threads: 1 });
  assert.equal(job.secrets.chave, 'valor-secreto');
  // The secret and parameters never appear in the container body (argv, environment, assemblies): only in the standard input.
  const created = JSON.stringify(container.body);
  assert.ok(!created.includes('valor-secreto') && !created.includes('"n"'));
  assert.equal(container.name, `dc-${container.body.Labels['datacube.attempt']}`);
});

test('End sorting: function error, limits, invalid job, external death and out without protocol', async () => {
  const cases: Array<[Behavior, string]> = [
    [{ exitCode: EXIT.userError }, 'user_error'],
    [{ exitCode: EXIT.outputLimit }, 'output_limit'],
    [{ exitCode: EXIT.memory }, 'oom'],
    [{ exitCode: EXIT.cpuSignal }, 'cpu'],
    [{ exitCode: EXIT.cpu }, 'cpu'],
    [{ exitCode: 137, oomKilled: true }, 'oom'],
    [{ exitCode: 137 }, 'infra'],
    [{ exitCode: EXIT.badJob }, 'infra'],
    [{ exitCode: 127 }, 'infra'],
    [{ exitCode: 1 }, 'user_error'],
    [{ exitCode: 139 }, 'user_error'],
    [{ exitCode: 0, stdout: 'sem linha de protocolo\n' }, 'user_error'],
    [{ exitCode: 0, stdout: '{"v":1,"ok":false}\n' }, 'user_error'],
    [{ exitCode: 0 }, 'user_error'],
  ];
  for (const [scripted, expected] of cases) {
    behavior = () => scripted;
    const result = await sandbox(args());
    assert.equal(result.outcome, expected, JSON.stringify(scripted));
    assert.equal(result.value, undefined);
    assert.equal(lastContainer().removed, true);
  }
});

test('classify: what the dispatcher imposed wins the output code; OOM wins the code', () => {
  const base = { oomKilled: false, exitCode: 0, lastLine: line(1).trim() };
  assert.equal(classify({ ...base, imposed: 'timeout' }).outcome, 'timeout');
  assert.equal(classify({ ...base, imposed: 'canceled', exitCode: 137 }).outcome, 'canceled');
  assert.equal(classify({ ...base, imposed: 'lost', oomKilled: true }).outcome, 'lost');
  assert.equal(classify({ ...base, imposed: null, oomKilled: true }).outcome, 'oom');
  assert.deepEqual(classify({ ...base, imposed: null }), { outcome: 'ok', value: 1, files: [] });
});

test('timeout: the dispatcher kills the container on time and removes', async () => {
  behavior = () => ({ hang: true });
  const started = Date.now();
  const result = await sandbox(args({ timeoutMs: 200 }));
  assert.equal(result.outcome, 'timeout');
  assert.ok(Date.now() - started < 3000);
  assert.equal(lastContainer().removed, true);
});

test('cancellation and lost lease knock down container; abort before starting too', async () => {
  behavior = () => ({ hang: true });
  const cancel = new AbortController();
  const pending = sandbox(args({ signal: cancel.signal }));
  setTimeout(() => cancel.abort('canceled'), 100);
  assert.equal((await pending).outcome, 'canceled');
  const lost = new AbortController();
  const pendingLost = sandbox(args({ signal: lost.signal }));
  setTimeout(() => lost.abort('lost'), 100);
  assert.equal((await pendingLost).outcome, 'lost');
  const early = new AbortController();
  early.abort('lost');
  assert.equal((await sandbox(args({ signal: early.signal }))).outcome, 'lost');
  assert.ok([...docker.containers.values()].every(container => container.removed));
});

test('output greater than limit is cut: output_limit, without saving excess', async () => {
  behavior = () => ({ stdout: 'x'.repeat(100_000), exitCode: 0 });
  const result = await sandbox(args({ outputBytes: 1024 }));
  assert.equal(result.outcome, 'output_limit');
  assert.equal(result.value, undefined);
});

test('job larger than the worker entry is deterministic error refused before creating container; Docker out of the air is below', async () => {
  behavior = () => ({ exitCode: 0, stdout: line(1) });
  const created = docker.containers.size;
  const huge = await sandbox(args({ job: { source: 'x'.repeat(profile!.sandbox.stdinMaxBytes + 10), entrypoint: 'main', parameters: {}, secrets: {} } }));
  assert.deepEqual([huge.outcome, huge.exitCode, huge.reason], ['user_error', null, 'input_too_large']);
  assert.equal(docker.containers.size, created, 'no container has been created');
  const down = dockerSandbox(createDockerClient({ host: '127.0.0.1', port: 1 }));
  const result = await down(args());
  assert.deepEqual([result.outcome, result.exitCode], ['infra', null]);
});

// --- DAT-36: output files (FILE tables) and input datasets -------------------------------------------------------------------------------------

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const framed = (name: string, content: string) => `FILE ${name} ${Buffer.byteLength(content)}\n${content}\n`;
const finalLine = (result: unknown, files: Array<{ name: string; content: string }>) =>
  `${JSON.stringify({ v: 1, ok: true, result, files: files.map(f => ({ name: f.name, size: Buffer.byteLength(f.content), sha256: sha(f.content) })) })}\n`;

test('parseOutput: Frames in sequence, then the end line; format crooked for reading and does not turn file', () => {
  const two = parseOutput(Buffer.from(`${framed('a.parquet', 'PAR1-a')}${framed('b.parquet', 'x\ny')}${finalLine(1, [])}`));
  assert.deepEqual(two.files.map(f => [f.name, f.bytes.toString()]), [['a.parquet', 'PAR1-a'], ['b.parquet', 'x\ny']]);
  assert.equal(JSON.parse(two.lastLine!).ok, true);
  // Name out of default, size going from end and missing line break: no file.
  for (const text of ['FILE ../a.parquet 3\nabc\nX\n', 'FILE a.parquet 999\nabc\nX\n', 'FILE a.parquet 3\nabcX\n', 'FILE a.parquet 03\nabc\nX\n', `FILE ${'a'.repeat(300)}.parquet 1\nz\nX\n`]) {
    assert.deepEqual(parseOutput(Buffer.from(text)).files, [], text.slice(0, 30));
  }
  assert.deepEqual(parseOutput(Buffer.alloc(0)), { files: [], lastLine: null });
});

test('classify: the end line summary needs to describe exactly the frames; any divergence is function error', () => {
  const file = { name: 'totais.parquet', bytes: Buffer.from('PAR1-totais') };
  const good = { name: file.name, size: file.bytes.length, sha256: sha('PAR1-totais') };
  const base = { imposed: null, oomKilled: false, exitCode: 0 } as const;
  const line = (files: unknown) => JSON.stringify({ v: 1, ok: true, result: 1, ...(files === undefined ? {} : { files }) });
  assert.deepEqual(classify({ ...base, lastLine: line([good]), files: [file] }), { outcome: 'ok', value: 1, files: [file] });
  assert.equal(classify({ ...base, lastLine: line(undefined), files: [] }).outcome, 'ok', 'without files the field may be missing');
  for (const [files, frames] of [
    [[{ ...good, sha256: sha('outro') }], [file]], [[{ ...good, size: 1 }], [file]], [[{ ...good, name: 'outro.parquet' }], [file]], [[], [file]], [[good], []], [[good, good], [file]], ['x', [file]], [undefined, [file]],
  ] as const) {
    assert.equal(classify({ ...base, lastLine: line(files), files: [...frames] }).outcome, 'user_error', JSON.stringify(files));
  }
});

test('output files and entries: job takes read datasets, frames arrive checked and container is removed', async () => {
  const content = 'PAR1-conteudo-ficticio';
  behavior = () => ({ stdout: `${framed('totais.parquet', content)}${finalLine({ grupos: 2 }, [{ name: 'totais.parquet', content }])}`, exitCode: 0 });
  const entrada = { schema: { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string' as const, nullable: false }] }, rows: [[{ type: 'string' as const, value: 'sul' }]] };
  const result = await sandbox(args({ outputBytes: 65_536, job: { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: {}, secrets: {}, inputs: { vendas: entrada } } }));
  assert.deepEqual([result.outcome, result.value], ['ok', { grupos: 2 }]);
  assert.deepEqual(result.files!.map(f => [f.name, f.bytes.toString()]), [['totais.parquet', content]]);
  const job = JSON.parse(lastContainer().stdin.toString('utf8'));
  assert.deepEqual(job.inputs, { vendas: entrada });
  assert.equal(lastContainer().removed, true);
  // Modulated frame after summary (different hash): function error, no file exits.
  behavior = () => ({ stdout: `${framed('totais.parquet', 'adulterado')}${finalLine(1, [{ name: 'totais.parquet', content }])}`, exitCode: 0 });
  const tampered = await sandbox(args({ outputBytes: 65_536 }));
  assert.deepEqual([tampered.outcome, tampered.files], ['user_error', undefined]);
  // Without entries, the `inputs` key does not exist in the job (worker does not see what has not been read).
  behavior = () => ({ stdout: line(1), exitCode: 0 });
  await sandbox(args({ job: { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: {}, secrets: {}, inputs: {} } }));
  assert.ok(!('inputs' in JSON.parse(lastContainer().stdin.toString('utf8'))));
});

test('the frame clearance fits in the exit limit: files until the budget pass, the truth excess is still output_limit', async () => {
  const big = 'P'.repeat(60_000);
  behavior = () => ({ stdout: `${framed('t.parquet', big)}${finalLine(1, [{ name: 't.parquet', content: big }])}`, exitCode: 0 });
  assert.equal((await sandbox(args({ outputBytes: 65_536 }))).outcome, 'ok');
  behavior = () => ({ stdout: 'x'.repeat(200_000), exitCode: 0 });
  assert.equal((await sandbox(args({ outputBytes: 65_536 }))).outcome, 'output_limit');
});

test('proxy did not let anything go out of profile: no sandbox create was refused', () => {
  assert.equal(proxy.stats.denied, 0);
});

test('Input files (DAT-38): JSON declares sizes and bytes go after it in order of name; without file, job does not change', async () => {
  behavior = () => ({ stdout: line(1), exitCode: 0 });
  const files = { zeta: Buffer.from('ZZ'), 'dados.csv': Buffer.from([0, 255, 10, 13, 65]) };
  const result = await sandbox(args({ job: { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: {}, secrets: {}, files } }));
  assert.equal(result.outcome, 'ok');
  const container = lastContainer();
  const job = JSON.parse(container.stdin.toString('utf8'));
  assert.deepEqual(job.files, { 'dados.csv': 5, zeta: 2 });
  assert.deepEqual(container.files, Buffer.concat([files['dados.csv'], files.zeta]));
  // No file: no `files` key and no byte after JSON.
  await sandbox(args());
  assert.equal('files' in JSON.parse(lastContainer().stdin.toString('utf8')), false);
  assert.equal(lastContainer().files?.length ?? 0, 0);
});

test('query tables (DAT-334): JSON takes name, schema and size, bytes go after and memory reserve is returned; above the limit neither creates container', async () => {
  behavior = () => ({ stdout: line(1), exitCode: 0 });
  const schema = { schemaVersion: 'v1' as const, columns: [{ name: 'n', type: 'integer' as const, nullable: false }] };
  let released = 0;
  const table = (name: string, chunks: string[], size = chunks.join('').length) => ({ name, schema, size, chunks: chunks.map(text => Buffer.from(text)) });
  const run = (tables: Array<ReturnType<typeof table>>) => sandbox(args({ job: { source: 'SELECT 1', entrypoint: 'query', parameters: {}, secrets: {}, tables: { tables, release: () => { released += 1; } } } }));
  assert.equal((await run([table('a', ['["1"]\n', '["2"]\n']), table('b', [])])).outcome, 'ok');
  const container = lastContainer();
  assert.deepEqual(JSON.parse(container.stdin.toString('utf8')).tables, [{ name: 'a', schema, size: 12 }, { name: 'b', schema, size: 0 }]);
  assert.equal(container.files!.toString(), '["1"]\n["2"]\n');
  assert.ok(released > 0);
  const created = docker.containers.size;
  released = 0;
  assert.deepEqual([(await run([table('a', [], MAX_TABLE_BYTES + 1)])).reason, docker.containers.size, released > 0], ['input_too_large', created, true]);
});

test('input files above the worker\'s limit, too many or with crooked name are deterministic error before creating container', async () => {
  behavior = () => ({ stdout: line(1), exitCode: 0 });
  const created = docker.containers.size;
  const base = { source: 'def main(p, s):\n    return 1\n', entrypoint: 'main', parameters: {}, secrets: {} };
  const cases: Array<Record<string, Buffer>> = [
    { grande: Buffer.alloc(MAX_FILE_BYTES + 1) },
    Object.fromEntries(Array.from({ length: MAX_FILE_COUNT + 1 }, (_, index) => [`f${index}`, Buffer.from('x')])),
    { '../escape': Buffer.from('x') },
    { 'nome com espaço': Buffer.from('x') },
  ];
  for (const files of cases) {
    const result = await sandbox(args({ job: { ...base, files } }));
    assert.deepEqual([result.outcome, result.exitCode], ['user_error', null]);
  }
  assert.equal(docker.containers.size, created);
  assert.deepEqual([frameJob('{}', {}).toString(), filesFit({ a: Buffer.alloc(MAX_FILE_BYTES) }), filesFit({ a: Buffer.alloc(MAX_FILE_BYTES), b: Buffer.alloc(1) })], ['2\n{}', true, false]);
});

test('classify: Worker query error becomes secure motive; line out of format stays in generic error', () => {
  const base = { imposed: null, oomKilled: false, exitCode: EXIT.userError };
  const line = (error: unknown) => JSON.stringify({ v: 1, ok: false, error });
  assert.deepEqual(classify({ ...base, lastLine: line({ class: 'parse', message: 'Parser Error: syntax error at end of input' }) }),
    { outcome: 'user_error', error: { errorClass: 'parse', message: 'Parser Error: syntax error at end of input' } });
  // Second lock: absolute path and control exit, size is limited, class is of a closed set.
  const dirty = classify({ ...base, lastLine: line({ class: 'other', message: `falhou em /opt/datacube-libs/x.so e C:\\Users\\a\\b.py fim \u0000${'y'.repeat(900)}` }) });
  assert.equal(dirty.error?.message.includes('/opt'), false);
  assert.equal(dirty.error?.message.includes('Users'), false);
  assert.equal(dirty.error?.message.includes('\u0000'), false);
  assert.equal(dirty.error?.message.length, 500);
  for (const lastLine of [line({ class: 'inventada', message: 'x' }), line({ class: 'parse', message: '' }), line({ class: 'parse' }), '{"v":1,"ok":true}', 'lixo', null]) {
    assert.deepEqual(classify({ ...base, lastLine }), { outcome: 'user_error' }, String(lastLine));
  }
});

test('classify (SQL-24): the query profile comes to the part of the result; the digest is only of the result; profile that is not object is ignored', () => {
  const base = { imposed: null, oomKilled: false, exitCode: 0, files: [] as SandboxFile[] };
  const result = { columns: [{ name: 'n', type: 'integer', nullable: true }], rows: [['1']] };
  const profile = { totalTimeUs: 10, operators: [{ id: 0, parent: null, name: 'PROJECTION' }] };
  const verdict = classify({ ...base, lastLine: JSON.stringify({ v: 1, ok: true, result, profile, files: [] }) });
  assert.deepEqual(verdict, { outcome: 'ok', value: result, files: [], profile });
  assert.ok(!('profile' in (verdict.value as object)), 'the result continues only columns and rows');
  for (const odd of [null, [profile], 'perfil', 3]) assert.deepEqual(classify({ ...base, lastLine: JSON.stringify({ v: 1, ok: true, result, profile: odd, files: [] }) }), { outcome: 'ok', value: result, files: [] }, JSON.stringify(odd));
});
