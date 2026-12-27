// The driver's duckdb profile (DAT-39, ADR-22): the same image as python-sandbox per digest, plus the libraries (the DuckDB wheel) mounted only LEITURA next to the worker.
// Without libraries in PC, proxy policy and folder digest account are proven here; the real folder and actual wheel are proved in the runner (execucao.yml).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildCreateBody, MIN_MEMORY_BYTES, validateCreateBody } from '../../src/docker-policy.ts';
import { composedRuntimeDigest, libsMatch, loadProfiles, profileFromAdapter, treeDigestOf } from '../../src/profiles.ts';
import { installedProfiles } from '../../src/compact.ts';
import { MAX_TABLE_BYTES } from '../../src/sandbox.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const adapter = JSON.parse(readFileSync(join(root, 'adapters/engines/duckdb/adapter.json'), 'utf8'));
const previewAdapter = JSON.parse(readFileSync(join(root, 'adapters/engines/duckdb-preview/adapter.json'), 'utf8'));
const pythonAdapter = JSON.parse(readFileSync(join(root, 'adapters/engines/python-sandbox/adapter.json'), 'utf8'));
const profiles = loadProfiles(root, { libs: 'trust' });
const duckdb = profiles.find(candidate => candidate.engineId === 'duckdb')!;
const python = profiles.find(candidate => candidate.engineId === 'python-sandbox')!;
const MiB = 1024 ** 2;
const body = (profile = duckdb, memory = 256 * MiB): any => buildCreateBody(profile, { memoryBytes: memory, worker: 'worker-1' }, 'att-1');
const clone = (profile = duckdb, memory = 256 * MiB): any => JSON.parse(JSON.stringify(body(profile, memory)));

test('installation uses Linux volumes only after checking libs; change in content refuses engine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-compact-'));
  const env = { DATACUBE_WORKER_PYTHON_VOLUME: 'projeto_worker_python', DATACUBE_WORKER_DUCKDB_VOLUME: 'projeto_worker_duckdb', DATACUBE_DUCKDB_LIBS: join(dir, 'libs'),
    DATACUBE_WORKER_DUCKDB_PREVIEW_VOLUME: 'projeto_worker_duckdb_preview', DATACUBE_DUCKDB_PREVIEW_LIBS: join(dir, 'preview-libs') };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    mkdirSync(env.DATACUBE_DUCKDB_LIBS);
    writeFileSync(join(env.DATACUBE_DUCKDB_LIBS, 'module'), 'fixture da biblioteca');
    const copy = structuredClone(adapter);
    copy.runtime.libs.treeDigest = treeDigestOf(env.DATACUBE_DUCKDB_LIBS);
    copy.engine.runtimeDigest = composedRuntimeDigest(duckdb.imageDigest, copy.runtime.libs.treeDigest);
    mkdirSync(env.DATACUBE_DUCKDB_PREVIEW_LIBS);
    writeFileSync(join(env.DATACUBE_DUCKDB_PREVIEW_LIBS, 'module'), 'fixture da biblioteca Preview');
    const previewCopy = structuredClone(previewAdapter);
    previewCopy.runtime.libs.treeDigest = treeDigestOf(env.DATACUBE_DUCKDB_PREVIEW_LIBS);
    previewCopy.engine.runtimeDigest = composedRuntimeDigest(duckdb.imageDigest, previewCopy.runtime.libs.treeDigest);
    for (const [name, value] of [['python-sandbox', pythonAdapter], ['duckdb', copy], ['duckdb-preview', previewCopy]] as const) {
      const path = join(dir, 'adapters', 'engines', name); mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'adapter.json'), JSON.stringify(value));
    }
    // The profile stamps the printer's fingerprint. The folder must exist in the installation.
    mkdirSync(join(dir, 'workers', 'python'), { recursive: true });
    writeFileSync(join(dir, 'workers', 'python', 'worker.py'), 'fixture do worker');
    Object.assign(process.env, env);
    const installed = installedProfiles(dir);
    assert.ok(installed.every(profile => profile.workerDir === env.DATACUBE_WORKER_PYTHON_VOLUME));
    const sql = installed.find(profile => profile.engineId === 'duckdb')!;
    const preview = installed.find(profile => profile.engineId === 'duckdb-preview')!;
    assert.equal(sql.libs!.dir, env.DATACUBE_WORKER_DUCKDB_VOLUME);
    assert.equal(preview.libs!.dir, env.DATACUBE_WORKER_DUCKDB_PREVIEW_VOLUME);
    assert.notEqual(preview.digest, sql.digest);
    const previewCommand = body(preview);
    assert.ok(validateCreateBody(previewCommand, installed).ok);
    previewCommand.HostConfig.Binds[1] = `${sql.libs!.dir}:/opt/datacube-libs:ro`;
    assert.equal(validateCreateBody(previewCommand, installed).ok, false);
    const command = body(sql);
    assert.ok(validateCreateBody(command, installed).ok);
    command.HostConfig.Binds[1] = '/host/injetado:/opt/datacube-libs:ro';
    assert.equal(validateCreateBody(command, installed).ok, false);
    writeFileSync(join(env.DATACUBE_DUCKDB_PREVIEW_LIBS, 'module'), 'trocado');
    assert.ok(!installedProfiles(dir).some(profile => profile.engineId === 'duckdb-preview'));
    writeFileSync(join(env.DATACUBE_DUCKDB_LIBS, 'module'), 'trocado');
    assert.throws(() => installedProfiles(dir), /sem bibliotecas DuckDB verificadas/);
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the duckdb adapter: python image by digest, libraries with treeDigest and runtimeDigest = composition of the two', () => {
  assert.equal(duckdb.dialect, 'duckdb');
  assert.equal(duckdb.imageDigest, python.imageDigest);
  assert.equal(duckdb.image, python.image);
  assert.notEqual(duckdb.digest, python.digest);
  assert.equal(duckdb.digest, composedRuntimeDigest(duckdb.imageDigest, duckdb.libs!.treeDigest));
  assert.deepEqual([duckdb.libs!.package, duckdb.libs!.version, duckdb.libs!.mountPoint], ['duckdb', '1.5.6', '/opt/datacube-libs']);
  assert.ok(duckdb.libs!.dir.replaceAll('\\', '/').endsWith('/adapters/engines/duckdb/libs'));
  assert.deepEqual(duckdb.command, ['python', '-I', '-B', '/opt/datacube-worker/duckdb_worker.py']);
  assert.equal(duckdb.user, '10001:10001');
  assert.equal(python.libs, null);
  // The lock fixes the same version and hash of the wheel; the installer only accepts the one that hits.
  const lock = readFileSync(join(root, adapter.runtime.libs.lock), 'utf8');
  assert.match(lock, /^duckdb==1\.5\.6 --hash=sha256:[a-f0-9]{64}$/m);
});

test('Worker and adapter constants are the same (library mount point and job maximum input)', () => {
  const worker = readFileSync(join(root, 'workers/python/duckdb_worker.py'), 'utf8');
  assert.equal(/^LIBS_DIR = "([^"]+)"$/m.exec(worker)?.[1], adapter.runtime.libs.mountPoint);
  assert.equal(/^MAX_JOB_BYTES = (\d+) \* MIB$/m.exec(worker)?.[1], String(adapter.sandbox.stdinMaxBytes / MiB));
  assert.equal(/^MAX_TABLE_BYTES = (\d+) << 20$/m.exec(readFileSync(join(root, 'workers/python/worker.py'), 'utf8'))?.[1], String(MAX_TABLE_BYTES / MiB));
  assert.equal(adapter.sandbox.minMemoryBytes, 256 * MiB);
  assert.equal(adapter.sandbox.maxMemoryBytes, 512 * MiB);
  assert.equal(adapter.sandbox.nanoCpus, 1_000_000_000);
});

test('profile: adulterated composition, overlay library to worker and mobile tag do not enter', () => {
  assert.ok(profileFromAdapter(adapter, root));
  const mutate = (change: (value: any) => void) => { const copy = JSON.parse(JSON.stringify(adapter)); change(copy); return () => profileFromAdapter(copy, root); };
  assert.throws(mutate(a => { a.runtime.libs.treeDigest = `sha256:${'1'.repeat(64)}`; }), /composição/);
  assert.throws(mutate(a => { a.engine.runtimeDigest = python.imageDigest; }), /composição/);
  assert.throws(mutate(a => { a.runtime.image = `python@sha256:${'2'.repeat(64)}`; }), /composição/);
  assert.throws(mutate(a => { a.runtime.image = 'python:3.12'; }), /digest/);
  assert.throws(mutate(a => { a.runtime.libs.mountPoint = '/opt/datacube-worker'; }), /sobrepõe/);
  assert.throws(mutate(a => { a.runtime.libs.mountPoint = '/opt/datacube-worker/libs'; }), /sobrepõe/);
  assert.throws(mutate(a => { a.runtime.libs.mountPoint = 'relativo'; }), /libs/);
  assert.throws(mutate(a => { a.runtime.libs.treeDigest = 'sha256:curto'; }), /libs/);
  assert.throws(mutate(a => { delete a.runtime.libs.package; }), /libs/);
  assert.throws(mutate(a => { a.sandbox.minMemoryBytes = 0; }), /minMemoryBytes/);
  // Without the libs section the image alone is worth as in python-sandbox: the EngineAdapter digest would have to be that of the image.
  assert.throws(mutate(a => { delete a.runtime.libs; }), /digest/);
  assert.ok(profileFromAdapter(pythonAdapter, root));
});

test('the body of the sandbox of the duckdb: read-only worker and libraries, nothing else; the rest is equal to python-sandbox', () => {
  const duck: any = body();
  const py: any = body(python);
  assert.deepEqual(duck.HostConfig.Binds, [`${duckdb.workerDir}:/opt/datacube-worker:ro`, `${duckdb.libs!.dir}:/opt/datacube-libs:ro`]);
  assert.equal(py.HostConfig.Binds.length, 1);
  assert.deepEqual(duck.Cmd, duckdb.command);
  const { Binds: _duck, ...duckHost } = duck.HostConfig;
  const { Binds: _py, ...pyHost } = py.HostConfig;
  // Network none, read-only rootfs, no capabilities, tmpfs without exec, init, limits: exactly the same as python-sandbox.
  assert.deepEqual({ ...duckHost, Memory: 0, MemorySwap: 0 }, { ...pyHost, Memory: 0, MemorySwap: 0 });
  assert.deepEqual([duck.NetworkDisabled, duck.HostConfig.NetworkMode, duck.HostConfig.ReadonlyRootfs, duck.HostConfig.CapDrop, duck.HostConfig.Privileged, duck.HostConfig.Init], [true, 'none', true, ['ALL'], false, true]);
  assert.match(duck.HostConfig.Tmpfs['/tmp'], /noexec/);
  assert.equal(duck.HostConfig.Memory, duck.HostConfig.MemorySwap);
  assert.ok(!JSON.stringify(duck).includes('rw'.concat(',', 'exec')));
});

test('proxy: the same image serves both engines; the command chooses the profile and the whole body is checked against it', () => {
  const both = [python, duckdb];
  assert.ok(validateCreateBody(body(python, 64 * MiB), both).ok);
  const accepted = validateCreateBody(body(duckdb), both);
  assert.ok(accepted.ok && accepted.profile.engineId === 'duckdb');
  // Duckdb body without mounting libraries, or with one more: refused.
  const withoutLibs = clone();
  withoutLibs.HostConfig.Binds = [withoutLibs.HostConfig.Binds[0]];
  assert.equal((validateCreateBody(withoutLibs, both) as any).reason, 'body_differs:HostConfig.Binds');
  const extraBind = clone();
  extraBind.HostConfig.Binds.push('/:/host:ro');
  assert.equal((validateCreateBody(extraBind, both) as any).reason, 'body_differs:HostConfig.Binds');
  const writable = clone();
  writable.HostConfig.Binds[1] = writable.HostConfig.Binds[1].replace(/:ro$/, ':rw');
  assert.equal((validateCreateBody(writable, both) as any).reason, 'body_differs:HostConfig.Binds');
  // Duckdb body with python command: the command chooses the python profile, and the extra libraries drop it. The reverse (duckdb command, python body) falls on the Cmd of the duckdb profile.
  const crossed = clone();
  crossed.Cmd = python.command;
  assert.equal((validateCreateBody(crossed, both) as any).reason, 'body_differs:HostConfig.Binds');
  const pythonWithDuckdbCommand = clone(python, 256 * MiB);
  pythonWithDuckdbCommand.Cmd = duckdb.command;
  assert.equal((validateCreateBody(pythonWithDuckdbCommand, both) as any).reason, 'body_differs:HostConfig.Binds');
  const pyWithLibs = clone(python, 64 * MiB);
  pyWithLibs.HostConfig.Binds.push(`${duckdb.libs!.dir}:/opt/datacube-libs:ro`);
  assert.equal((validateCreateBody(pyWithLibs, both) as any).reason, 'body_differs:HostConfig.Binds');
});

test('proxy: the duckdb requires 256 MiB and respects the limit of 512 MiB; the python-sandbox follows with the general floor', () => {
  const both = [python, duckdb];
  assert.equal(MIN_MEMORY_BYTES, 32 * MiB);
  assert.equal((validateCreateBody(body(duckdb, 255 * MiB), both) as any).reason, 'memory_out_of_range');
  assert.equal((validateCreateBody(body(duckdb, 513 * MiB), both) as any).reason, 'memory_out_of_range');
  assert.ok(validateCreateBody(body(duckdb, 256 * MiB), both).ok);
  assert.ok(validateCreateBody(body(duckdb, 512 * MiB), both).ok);
  assert.ok(validateCreateBody(body(python, 32 * MiB), both).ok);
});

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'dc-libs-'));
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, ...name.split('/'));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

test('treeDigestOf: SHA-256 path, NUL, hash file and line break, in order of path (the same installer account)', () => {
  const dir = fixture({ 'b.txt': 'dois', 'a/z.py': 'um', 'a/a.py': 'zero', 'ação.txt': 'utf8' });
  try {
    // UTF-8 byte order for paths. 'a/a.py' < 'a/z.py' < 'ação.txt' < 'b.txt'. The slash is 0x2f and 'ç' starts with 0xc3.
    const entries: Array<[string, string]> = [['a/a.py', 'zero'], ['a/z.py', 'um'], ['ação.txt', 'utf8'], ['b.txt', 'dois']];
    const expected = createHash('sha256');
    for (const [name, content] of entries) expected.update(Buffer.concat([Buffer.from(name), Buffer.from([0]), Buffer.from(sha(content)), Buffer.from('\n')]));
    assert.equal(treeDigestOf(dir), `sha256:${expected.digest('hex')}`);
    // Change a byte, name or create file changes the digest; the creation order does not.
    const base = treeDigestOf(dir);
    writeFileSync(join(dir, 'b.txt'), 'doiz');
    assert.notEqual(treeDigestOf(dir), base);
    writeFileSync(join(dir, 'b.txt'), 'dois');
    assert.equal(treeDigestOf(dir), base);
    writeFileSync(join(dir, 'novo'), '');
    assert.notEqual(treeDigestOf(dir), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('treeDigestOf: Symbolic link is refused; libsMatch requires present folder and equal to treeDigest', () => {
  const dir = fixture({ 'duckdb/__init__.py': 'x' });
  try {
    const good = { libs: { package: 'duckdb', version: '1', dir, mountPoint: '/opt/datacube-libs', treeDigest: treeDigestOf(dir) } };
    assert.equal(libsMatch(good), true);
    assert.equal(libsMatch({ libs: { ...good.libs, treeDigest: `sha256:${'0'.repeat(64)}` } }), false);
    assert.equal(libsMatch({ libs: { ...good.libs, dir: join(dir, 'não-existe') } }), false);
    assert.equal(libsMatch({ libs: null }), true);
    try {
      symlinkSync('/etc/passwd', join(dir, 'link'));
    } catch {
      return; // without permission to create symbolic link on this system (Windows without privilege): the rest is proven above
    }
    assert.throws(() => treeDigestOf(dir), /arquivo comum/);
    assert.equal(libsMatch(good), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadProfiles: without libraries (or wrong folder) the duckdb stays out and the python-sandbox follows; with `trust` in', () => {
  const skipped: string[] = [];
  const verified = loadProfiles(root, { onSkip: engineId => skipped.push(engineId) });
  // In PC there is no library folder; in the runner (execucao.yml) it exists and beats: the two cases are valid, which can't be duckdb entering without knocking.
  const hasDuckdb = verified.some(candidate => candidate.engineId === 'duckdb');
  assert.equal(hasDuckdb, !skipped.includes('duckdb'));
  assert.ok(verified.some(candidate => candidate.engineId === 'python-sandbox'));
  const wrong = fixture({ 'duckdb/__init__.py': 'x' });
  try {
    const skippedWrong: string[] = [];
    const list = loadProfiles(root, { libsDirs: { duckdb: wrong }, onSkip: engineId => skippedWrong.push(engineId) });
    // python-data and duckdb-data (DAT-110) depend on another folder, which may or may not exist here: what matters is the duckdb with the wrong folder to stay out.
    assert.ok(skippedWrong.includes('duckdb'));
    assert.deepEqual(list.map(candidate => candidate.engineId).filter(engineId => !skippedWrong.includes(engineId)), list.map(candidate => candidate.engineId));
    assert.ok(!list.some(candidate => candidate.engineId === 'duckdb'));
    assert.ok(list.some(candidate => candidate.engineId === 'python-sandbox') && list.some(candidate => candidate.engineId === 'node-22'));
  } finally {
    rmSync(wrong, { recursive: true, force: true });
  }
  // media-extraction (#155, DAT-123) and semantic-embedding (#165, DAT-130) also have adaptive with libraries; database-python only enters with `database: true`.
  assert.deepEqual(profiles.map(candidate => candidate.engineId), ['duckdb', 'duckdb-data', 'duckdb-preview', 'media-extraction', 'migration-sql', 'node-22', 'python-data', 'python-data-v2', 'python-ml', 'python-sandbox', 'semantic-embedding']);
});

test('the library folder swapped by variable needs to be absolute path (relative would become volume name in the Docker mount)', () => {
  for (const relative of ['libs', './libs', '../libs', 'volume-do-docker']) {
    assert.throws(() => profileFromAdapter(adapter, root, relative), /absoluto/, relative);
    assert.throws(() => loadProfiles(root, { libs: 'trust', libsDirs: { duckdb: relative } }), /absoluto/, relative);
  }
  const absolute = resolve(tmpdir(), 'bibliotecas-do-duckdb');
  assert.equal(profileFromAdapter(adapter, root, absolute).libs!.dir, absolute);
  // Empty variable = standard adaptive.
  assert.ok(loadProfiles(root, { libs: 'trust', libsDirs: { duckdb: '' } }).some(candidate => candidate.engineId === 'duckdb'));
});
