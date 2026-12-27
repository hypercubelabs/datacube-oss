// Internal submission (service), motores/pools/artefatos registration and the system exception limit.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { digest, isValid } from '@datacube/contracts-ts';
import type { ExecutionSpec } from '@datacube/contracts-ts';
import { A, B, WS, buildWorld, identityOf, must, refused } from './world.ts';
import type { World } from './world.ts';
import { adminContext, loadPythonAdapter, manifestFor, poolCeiling, refOf } from '../../src/testing.ts';
import { contentDigest, getArtifact, getArtifactByDigest, getEngine, registerArtifact, registerComputePool, registerEngine, updateComputePool } from '../../src/index.ts';

let w: World;
before(async () => {
  w = await buildWorld({ config: { tenantMaxPendingRuns: 100 } });
  for (const tenant of [A, B]) await w.app.withTenant(tenant, s => s.query('UPDATE fundacao.compute_pools SET max_queued_runs = 100'));
});
after(async () => { await w.close(); });

const ana = identityOf(A, 'ana');
const ctxA = adminContext(A, WS);
const sqlRows = async (tenant: string, sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.app.withTenant(tenant, s => s.query(sql, values))).rows;

/** Spec that the server set up for a public run: that's what a legitimate service would send back. */
async function builtSpec(key: string): Promise<ExecutionSpec> {
  const run = await w.accepted(A, key, {}, ana);
  return (await sqlRows(A, 'SELECT spec FROM fundacao.runs WHERE run_id = $1', [run.ref.id]))[0]!.spec as ExecutionSpec;
}
const submitSpec = (spec: ExecutionSpec, key: string, engineId = 'python-sandbox', who = ana, engineRevision?: number) =>
  w.app.withTenant(A, s => w.runs.submitSpec(s, who, engineId, spec, { key, requestId: `req-${key}` }, engineRevision));

test('internal submission accepts exactly the spec that the server would mount and repeat with the same key', async () => {
  const spec = { ...(await builtSpec('int-base')), idempotencyKey: 'int-1' };
  const first = must(await submitSpec(spec, 'int-1'));
  assert.equal(first.replay, false);
  assert.equal(first.run.state, 'queued');
  assert.equal((await sqlRows(A, 'SELECT spec_digest FROM fundacao.runs WHERE run_id = $1', [first.run.ref.id]))[0]!.spec_digest, first.run.specDigest);
  const again = must(await submitSpec(spec, 'int-1'));
  assert.deepEqual([again.replay, again.run.ref.id], [true, first.run.ref.id]);
  // Idempotence Scope: The same key in the client's submission does not collide.
  assert.equal(must(await w.submit(A, 'int-1', {}, ana)).replay, false);
  // With If-Match of engine revision (now): accepted; the old: 409.
  const revision = (await getEngineRevision());
  must(await submitSpec({ ...spec, idempotencyKey: 'int-2' }, 'int-2', 'python-sandbox', ana, revision));
  await refused(submitSpec({ ...spec, idempotencyKey: 'int-3' }, 'int-3', 'python-sandbox', ana, revision + 1), 409, 'revision_conflict');
});

async function getEngineRevision(): Promise<number> {
  return (await w.app.withTenant(A, s => getEngine(s, WS, 'python-sandbox')))!.revision;
}

test('the spec sent is not entrusted: budget, main, secrets, parameters or divergent definition are refused', async () => {
  const base = { ...(await builtSpec('int-div')), idempotencyKey: 'int-d' };
  const before = (await sqlRows(A, 'SELECT count(*)::int AS n FROM fundacao.runs'))[0]!.n;
  // Different budget than the original request would? Here the budget is part of the request: changing only the spec does not change
  // the order, but fields that the server decides (policy, capacity, external effects, secrets) differ from the mounted one.
  await refused(submitSpec({ ...base, policyVersion: 'pv0000000000000000' }, 'int-d'), 400, 'invalid_schema');
  await refused(submitSpec({ ...base, engineCapability: 'sql' }, 'int-d'), 400, 'invalid_schema');
  await refused(submitSpec({ ...base, secrets: [{ provider: 'local', id: 'extra', revision: '1' }] }, 'int-d'), 400, 'invalid_schema');
  await refused(submitSpec({ ...base, externalEffects: 'idempotent_adapter' }, 'int-d'), 400, 'invalid_schema');
  await refused(submitSpec({ ...base, runtimeDigest: `sha256:${'9'.repeat(64)}` }, 'int-d'), 400, 'invalid_schema');
  await refused(submitSpec({ ...base, idempotencyKey: 'outra-chave' }, 'int-d'), 400, 'invalid_schema');
  // Main different from the server solved: 403 and registered.
  await refused(submitSpec({ ...base, principal: { ...base.principal, groups: ['admins'] } }, 'int-d'), 403, 'forbidden');
  await refused(submitSpec({ ...base, principal: { ...base.principal, subjectId: 'bob' } }, 'int-d'), 403, 'forbidden');
  // References from another tenant, unknown definition and wrong engine.
  await refused(submitSpec({ ...base, runtime: { ...base.runtime, tenantId: B } }, 'int-d'), 403, 'forbidden');
  await refused(submitSpec({ ...base, definitionDigest: `sha256:${'8'.repeat(64)}` }, 'int-d'), 404, 'not_found');
  await refused(submitSpec(base, 'int-d', 'outro-motor'), 422, 'capability_unsupported');
  // Whoever cannot execute the definition does not perform by internal path either.
  await refused(submitSpec(base, 'int-d', 'python-sandbox', identityOf(A, 'bob', { groups: [] })), 403, 'forbidden');
  assert.equal((await sqlRows(A, 'SELECT count(*)::int AS n FROM fundacao.runs'))[0]!.n, before);
  assert.ok((await sqlRows(A, "SELECT 1 FROM fundacao.audit WHERE operation = 'engine.submit' AND decision = 'denied'")).length >= 4);
});

test('engine registration: reregistering equal does not change anything; changing capacity goes up revision and version of reference', async () => {
  const adapter = loadPythonAdapter();
  const first = await w.app.withTenant(A, s => registerEngine(s, ctxA, WS, adapter.engine));
  assert.deepEqual([first.revision, first.engine.ref.version], [1, '1']);
  const same = await w.app.withTenant(A, s => registerEngine(s, ctxA, WS, adapter.engine));
  assert.equal(same.revision, 1);
  const changed = await w.app.withTenant(A, s => registerEngine(s, ctxA, WS, { ...adapter.engine, gpu: true }));
  assert.deepEqual([changed.revision, changed.engine.ref.version, changed.engine.gpu], [2, '2', true]);
  await w.app.withTenant(A, s => registerEngine(s, ctxA, WS, adapter.engine));
  assert.equal((await getEngineRevision()), 3);
  assert.ok(isValid('EngineAdapter', (await w.app.withTenant(A, s => getEngine(s, WS, 'python-sandbox')))!.engine));
  // Engine with descriptor outside the contract won't enter.
  await assert.rejects(w.app.withTenant(A, s => registerEngine(s, ctxA, WS, { ...adapter.engine, id: 'ruim', methods: ['capabilities'] } as never)));
});

test('pool registration: validated limits and budget; update up revision', async () => {
  await assert.rejects(w.app.withTenant(A, s => registerComputePool(s, ctxA, WS, { poolId: 'pool-ruim', engineId: 'python-sandbox', state: 'ready', maxConcurrentRuns: 0, maxQueuedRuns: 1, budget: poolCeiling })));
  await assert.rejects(w.app.withTenant(A, s => registerComputePool(s, ctxA, WS, { poolId: 'pool-sem-motor', engineId: 'nao-existe', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 1, budget: poolCeiling })));
  const updated = await w.app.withTenant(A, s => updateComputePool(s, ctxA, WS, 'pool-default', { maxConcurrentRuns: 3 }));
  assert.deepEqual([updated.revision, updated.pool.maxConcurrentRuns, updated.pool.ref.version], [2, 3, '2']);
  await w.app.withTenant(A, s => updateComputePool(s, ctxA, WS, 'pool-default', { maxConcurrentRuns: 2 }));
});

test('artifact: manifesto digest is that of the body; published is immutable; search for digest', async () => {
  const content = JSON.stringify({ language: 'python', entrypoint: 'main', source: 'def main(p, s):\n    return 7\n', secrets: [] });
  const ref = refOf(A, WS, 'action', 'fn-art');
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: manifestFor(ref, 'action', `sha256:${'1'.repeat(64)}`), content })), /digest do manifesto/);
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: { ...manifestFor(ref, 'action', contentDigest(content)), state: 'draft' }, content })), /publicado/);
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: manifestFor({ ...ref, tenantId: B }, 'action', contentDigest(content)), content })), /outro tenant/);
  await w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: manifestFor(ref, 'action', contentDigest(content)), content }));
  const found = await w.app.withTenant(A, s => getArtifactByDigest(s, WS, contentDigest(content)));
  assert.deepEqual([found?.id, found?.version, found?.kind, found?.content], ['fn-art', '1', 'action', content]);
  assert.equal(digest(JSON.parse(found!.content!)) === '', false);
  // Reserved prefix id (intake definitions) only the owner records: the common administrator, and anyone who tries to impersonate another owner, is refused.
  const reservedRef = refOf(A, WS, 'pipeline', 'ingest-load-reservado');
  const reservedContent = JSON.stringify({ language: 'python', entrypoint: 'main', source: 'def main(p, s):\n    return 1\n', secrets: [] });
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: manifestFor(reservedRef, 'pipeline', contentDigest(reservedContent)), content: reservedContent })), /reservado/);
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, { ...ctxA, owner: 'outro' }, { manifest: manifestFor(reservedRef, 'pipeline', contentDigest(reservedContent)), content: reservedContent })), /reservado/);
  await w.app.withTenant(A, s => registerArtifact(s, { ...ctxA, owner: 'ingestion' }, { manifest: manifestFor(reservedRef, 'pipeline', contentDigest(reservedContent)), content: reservedContent }));
  // The same version is not republished (immutable) and the other tenant does not see it.
  await assert.rejects(w.app.withTenant(A, s => registerArtifact(s, ctxA, { manifest: manifestFor(ref, 'action', contentDigest(content)), content })));
  assert.equal(await w.app.withTenant(B, s => getArtifactByDigest(s, WS, contentDigest(content))), null);
  assert.equal(await w.app.withTenant(A, s => getArtifact(s, WS, 'notebook', 'fn-art', '1')), null, 'Kind is part of the search');
});
