// DAT-110: Insulation and integrity of the actual PostgreSQL catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import { digest, Refusal } from '@datacube/contracts-ts';
import { adminContext, loadPythonAdapter, manifestFor, refOf, requestFor } from '../../src/testing.ts';
import { contentDigest, registerArtifact, registerEngine } from '../../src/registry.ts';
import { checkedRuntime, getRuntimeVersion, listRuntimeVersions, registerRuntimeVersion, retireRuntimeVersion } from '../../src/runtimes.ts';
import { A, WS, buildWorld, refused } from './world.ts';

test('runtime: immutable version, fixed digest, attachment prevents withdrawal, other tenant does not read and FORCE RLS', async () => {
  const db = await createTestDb();
  const app = db.openApp(2), ws = 'ws-1', ctx = adminContext('runtime-a', ws);
  const adapter = loadPythonAdapter(), imageDigest = adapter.engine.runtimeDigest;
  const descriptor = { name: 'python-test', version: '1', language: 'python', image: adapter.runtime.image, digest: imageDigest, libraries: [], librariesDigest: digest([]), engineId: 'python-sandbox' };
  try {
    await app.withTenant('runtime-a', async s => {
      await registerEngine(s, ctx, ws, adapter.engine);
      const runtime = refOf(s.tenantId, ws, 'runtime', descriptor.name);
      await registerArtifact(s, ctx, { manifest: manifestFor(runtime, 'runtime', descriptor.digest) });
      assert.deepEqual(await registerRuntimeVersion(s, ctx, descriptor), descriptor);
      assert.deepEqual(await registerRuntimeVersion(s, ctx, descriptor), descriptor);
      await assert.rejects(registerRuntimeVersion(s, ctx, { ...descriptor, engineId: 'other' }), (e: unknown) => e instanceof Refusal && e.status === 409);
      assert.throws(() => checkedRuntime({ ...descriptor, image: 'python:3.12' }), Refusal);
      assert.throws(() => checkedRuntime({ ...descriptor, libraries: [{ name: 'numpy', version: 'latest' }] }), Refusal);
      const definition = refOf(s.tenantId, ws, 'notebook', 'fixed-runtime');
      const content = JSON.stringify({ language: 'python', source: 'def main(p,s): return 1', entrypoint: 'main', runtime: { name: descriptor.name, version: '1' } });
      await registerArtifact(s, ctx, { manifest: manifestFor(definition, 'notebook', contentDigest(content)), content });
      await assert.rejects(retireRuntimeVersion(s, ctx, { name: descriptor.name, version: '1' }), (e: unknown) => e instanceof Refusal && e.status === 409);
      assert.equal((await listRuntimeVersions(s, ws)).items.length, 1);
    });
    await app.withTenant('runtime-b', async s => {
      assert.equal(await getRuntimeVersion(s, ws, { name: descriptor.name, version: '1' }), null);
      assert.equal((await listRuntimeVersions(s, ws)).items.length, 0);
      assert.equal((await s.query('SELECT * FROM fundacao.runtime_bindings')).rowCount, 0);
    });
    const flags = await db.admin.query("SELECT relname,relforcerowsecurity FROM pg_class WHERE oid IN ('fundacao.runtime_versions'::regclass,'fundacao.runtime_bindings'::regclass)");
    assert.ok(flags.rows.length === 2 && flags.rows.every(r => r.relforcerowsecurity));
  } finally { await db.drop(); }
});

test('admission respects runtime published in the definition and preserves legada definition', async () => {
  const w = await buildWorld(), adapter = loadPythonAdapter();
  try {
    const fixed = await w.app.withTenant(A, async s => {
      const ctx = adminContext(A, WS), runtime = refOf(A, WS, 'runtime', 'python-pinned');
      await registerArtifact(s, ctx, { manifest: manifestFor(runtime, 'runtime', adapter.engine.runtimeDigest) });
      await registerRuntimeVersion(s, ctx, { name: runtime.id, version: runtime.version, language: 'python', image: adapter.runtime.image, digest: adapter.engine.runtimeDigest, libraries: [], librariesDigest: digest([]), engineId: adapter.engine.id });
      const definition = refOf(A, WS, 'action', 'bound-function');
      const content = JSON.stringify({ language: 'python', source: 'def main(p,s): return 1', entrypoint: 'main', runtime: { name: runtime.id, version: runtime.version } });
      await registerArtifact(s, ctx, { manifest: manifestFor(definition, 'action', contentDigest(content)), content });
      return { runtime, definition };
    });
    await refused(w.submit(A, 'mismatch-runtime', requestFor(fixed.definition, w.tenants[A]!.seeded.runtime)), 422, 'capability_unsupported');
    const pinnedRun = await w.accepted(A, 'pinned-runtime', requestFor(fixed.definition, fixed.runtime));
    const legacyRun = await w.accepted(A, 'legacy-runtime');
    const pinned = (await w.testDb.admin.query("SELECT spec->'runtime' AS runtime FROM fundacao.runs WHERE tenant_id=$1 AND run_id=$2", [A, pinnedRun.ref.id])).rows[0].runtime;
    const legacy = (await w.testDb.admin.query("SELECT spec->'runtime' AS runtime FROM fundacao.runs WHERE tenant_id=$1 AND run_id=$2", [A, legacyRun.ref.id])).rows[0].runtime;
    assert.equal(pinned.id, fixed.runtime.id);
    assert.equal(legacy.id, 'python-3.12');
    assert.equal(legacy.version, '1');
  } finally { await w.close(); }
});
