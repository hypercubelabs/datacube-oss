// Check that the runtime catalog (DAT-110) and engine adapters agree on what the dispatcher and proxy launch.
// For each `name@version`, verify the image digest, pinned libraries (lockfile hashes and treeDigest) and engine for each code type.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest as canonicalDigest } from '../../../../platform/contracts-ts/src/canonical.ts';
import { defaultRuntime, findRuntime, requireRuntime, runtimeCatalog, runtimeLabel, runtimeOfRegistered } from '../../../../platform/runs/src/runtime-catalog.ts';
import { pythonUdfRuntimes } from '../../../../platform/catalog/src/functions.ts';
import { composedRuntimeDigest, loadProfiles, profileFromAdapter } from '../../src/profiles.ts';
import { buildCreateBody, validateCreateBody } from '../../src/docker-policy.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const profiles = loadProfiles(root, { libs: 'trust' });
const adapterOf = (engine: string) => JSON.parse(readFileSync(join(root, 'adapters/engines', engine, 'adapter.json'), 'utf8'));
const profile = (engine: string) => profiles.find(candidate => candidate.engineId === engine)!;

test('each runtime of the catalog points to existing engines, with the same image by digest and the same libraries', () => {
  for (const runtime of runtimeCatalog) {
    for (const binding of [runtime.engines.code, runtime.engines.sql].filter(Boolean)) {
      const engine = profile(binding!.engineId);
      assert.ok(engine, `${runtimeLabel(runtime)}: motor ${binding!.engineId}`);
      assert.equal(engine.image, runtime.image, `${binding!.engineId}: imagem`);
      assert.match(engine.image, /@sha256:[a-f0-9]{64}$/);
      assert.equal(engine.libs?.treeDigest ?? null, runtime.librariesDigest, `${binding!.engineId}: bibliotecas`);
      if (runtime.librariesDigest) assert.equal(engine.environment, runtimeLabel(runtime), `${binding!.engineId}: o adapter declara o runtime`);
      assert.equal(runtimeOfRegistered(binding!.runtimeId, runtime.version), runtime);
    }
    if (runtime.lock) {
      // List FECHADA: Each library in the catalog is in the lock with exact version and hash, and the lock has nothing but them.
      const pins = readFileSync(join(root, runtime.lock), 'utf8').split('\n').filter(line => line && !line.startsWith('#'));
      assert.equal(pins.length, runtime.libraries.length);
      for (const library of runtime.libraries) assert.ok(pins.some(pin => new RegExp(`^${library.name}==${library.version.replaceAll('.', '\\.')} --hash=sha256:[a-f0-9]{64}$`).test(pin)), library.name);
    }
  }
  assert.deepEqual(runtimeCatalog.filter(r => r.default).map(runtimeLabel), ['python-3.12@1']);
  assert.equal(defaultRuntime('python')?.engines.code.engineId, 'python-sandbox');
  assert.equal(defaultRuntime('typescript'), null);
  for (const label of pythonUdfRuntimes) assert.ok(findRuntime(label)?.engines.sql, `${label}: UDF Python needs runtime SQL engine`);
  assert.ok(['numpy', 'pandas', 'pyarrow'].every(name => findRuntime('python-3.12-data@1')!.libraries.some(library => library.name === name)));
});

test('always explicit version and image always by digest: mobile tag is refused', () => {
  for (const label of ['python-3.12-data', 'node-22', 'node-22@latest', 'node-22@0', 'node-22@2', 'Node-22@1', '']) assert.equal(findRuntime(label), null, label);
  assert.throws(() => requireRuntime('node-22', 'typescript'), (error: any) => error.status === 422 && error.code === 'capability_unsupported');
  assert.throws(() => requireRuntime('node-22@1', 'python'), (error: any) => error.status === 422);
  assert.equal(requireRuntime('node-22@1', 'typescript').name, 'node-22');
  const node = adapterOf('node-22');
  for (const image of ['node:22', 'node:22-bookworm-slim', 'node@sha256:' + '0'.repeat(64)]) {
    assert.throws(() => profileFromAdapter({ ...node, runtime: { ...node.runtime, image } }, root), /digest/, image);
  }
  const data = adapterOf('python-data');
  // Change declared runtime or command changes compound digest: the adaptive that does not recalculate is refused.
  assert.throws(() => profileFromAdapter({ ...data, runtime: { ...data.runtime, environment: 'python-3.12-data@2' } }, root), /runtimeDigest/);
  assert.throws(() => profileFromAdapter({ ...data, runtime: { ...data.runtime, environment: 'python-3.12-data' } }, root), /environment/);
});

test('old definitions: the engines from before continue with the same digest and container', () => {
  const duckdb = profile('duckdb');
  assert.equal(duckdb.digest, canonicalDigest({ image: duckdb.imageDigest, libsTree: duckdb.libs!.treeDigest }));
  assert.equal(duckdb.digest, composedRuntimeDigest(duckdb.imageDigest, duckdb.libs!.treeDigest));
  assert.equal(profile('python-sandbox').digest, profile('python-sandbox').imageDigest);
  assert.equal(profile('python-sandbox').environment, undefined);
  // python-sandbox and python-data use the same image and command: the proxy chooses the profile by the body INTEIRO (assemblies), not by the first one that houses.
  for (const engine of ['python-sandbox', 'python-data', 'duckdb', 'duckdb-data', 'node-22']) {
    const body = buildCreateBody(profile(engine), { memoryBytes: Math.max(256 * 1024 ** 2, profile(engine).sandbox.minMemoryBytes ?? 0), worker: 'worker-1' }, 'att-1');
    const verdict = validateCreateBody(JSON.parse(JSON.stringify(body)), profiles);
    assert.ok(verdict.ok, `${engine}: ${JSON.stringify(verdict)}`);
  }
  const sandbox = JSON.parse(JSON.stringify(buildCreateBody(profile('python-sandbox'), { memoryBytes: 256 * 1024 ** 2, worker: 'worker-1' }, 'att-1')));
  sandbox.HostConfig.Binds.push(`${profile('python-data').libs!.dir}:/opt/datacube-libs:ro`);
  assert.ok(validateCreateBody(sandbox, profiles).ok, 'the body of python-data is accepted as python-data');
  sandbox.HostConfig.Binds[sandbox.HostConfig.Binds.length - 1] = '/host/injetado:/opt/datacube-libs:ro';
  assert.equal(validateCreateBody(sandbox, profiles).ok, false);
});

test('node-22: no network, common user, read-only rootfs and sandbox limits', () => {
  const node = profile('node-22');
  const body: any = buildCreateBody(node, { memoryBytes: 256 * 1024 ** 2, worker: 'worker-1' }, 'att-1');
  assert.equal(body.Image, node.image);
  assert.equal(body.User, '10001:10001');
  assert.equal(body.HostConfig.NetworkMode, 'none');
  assert.equal(body.HostConfig.ReadonlyRootfs, true);
  assert.deepEqual(body.HostConfig.CapDrop, ['ALL']);
  assert.equal(body.HostConfig.Memory, 256 * 1024 ** 2);
  assert.deepEqual(body.Cmd ?? body.Entrypoint, ['node', '/opt/datacube-worker/node_function_worker.mjs']);
});
