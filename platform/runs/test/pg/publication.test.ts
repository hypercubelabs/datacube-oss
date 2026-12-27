// Committing step with table outputs (DAT-36) with actual PostgreSQL and memory ports: scope of publication decided on admission, staging conference,
// recibo/linhagem/evento in the same transaction, untraceable refusal and reconciler recovery (already existing receipt, snapshot only in the catalog
// The actual logical catalog, the Polaris and the SeaweedFS enter platform/storage/test (pg and integration).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { CommitReceipt, LogicalSchema, SnapshotCommit, SnapshotRef } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildWorld, identityOf, must, refused, worker } from './world.ts';
import type { World } from './world.ts';
import { buildManifest, commitKeyOf, createSnapshotCommitPublisher, manifestName, outputsDigest, schemaDigest, selectAttempts, selectRun, workerKills } from '../../src/index.ts';
import type { CatalogPort, Claim, OutputCatalog, PhysicalPort, StagedObject, StagingPort } from '../../src/index.ts';
import { adminContext, publishFunction } from '../../src/testing.ts';

const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'total', type: 'integer', nullable: false }] };
const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

// --- doors in memory ---------------------------------------------------------------------------------------------------------------------
const heads = new Map<string, string | null>([['vendas-totais', null], ['entrada', 's-in'], ['outro-dataset', null]]);
const outputsPort: OutputCatalog = { head: async (_session, _ws, id) => (heads.has(id) ? { snapshotId: heads.get(id)! } : null) };

const staged = new Map<string, { bytes: Buffer; sha256: string }>();
const stagingPort: StagingPort = {
  async list(scope) {
    const prefix = `staging/${scope.tenantId}/${scope.workspaceId}/${scope.runId}/${scope.attemptId}/`;
    return [...staged].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, size: value.bytes.length, sha256: value.sha256 }));
  },
  async read(object: StagedObject) {
    const found = staged.get(object.key);
    if (!found || sha(found.bytes) !== object.sha256) throw new Error('content other than that announced');
    return found.bytes;
  },
  async discard(scope) {
    discards.push(scope.attemptId);
    for (const key of [...staged.keys()]) if (key.startsWith(`staging/${scope.tenantId}/${scope.workspaceId}/${scope.runId}/${scope.attemptId}/`)) staged.delete(key);
  },
};
const discards: string[] = [];

interface Call { commit: SnapshotCommit; lineage: { inputs: SnapshotRef[]; transformationDigest: string }; identity: string; requestId: string }
const calls: Call[] = [];
const receipts = new Map<string, CommitReceipt>(); // by idempotencyKey
let catalogFailure: Error | null = null;
const catalogPort: CatalogPort = {
  async commit(session, identity, input, ctx) {
    calls.push({ commit: input.commit, lineage: input.lineage, identity: identity.principal.subjectId, requestId: ctx.requestId });
    if (catalogFailure) throw catalogFailure;
    const known = receipts.get(input.commit.idempotencyKey);
    if (known) return known;
    const receipt: CommitReceipt = {
      id: `receipt-${receipts.size + 1}`, runId: input.commit.runId, attemptId: input.commit.attemptId, fencingToken: input.commit.fencingToken,
      outputs: [{ resource: { ...input.commit.dataset, version: 'v1' }, snapshotId: input.commit.newSnapshotId, digest: input.commit.metadataDigest }],
      outputChecksums: [input.commit.validatedOutputDigest], committedAt: new Date().toISOString(), lineageEventId: `lineage-${receipts.size + 1}`, idempotencyKey: input.commit.idempotencyKey,
    };
    receipts.set(input.commit.idempotencyKey, receipt);
    return receipt;
  },
  readsInFull: async () => true,
  async receiptOfRun(_session, _ws, _dataset, runId) {
    return [...receipts.values()].find(receipt => receipt.runId === runId) ?? null;
  },
};
let physical: Awaited<ReturnType<PhysicalPort['published']>> | Error = null;
/** Physical pointer reversals requested (tempt), and a failure to inject (main is no longer the orphan, physical catalogue is out of the air). */
const reverts: string[] = [];
let revertFailure: Error | null = null;
const physicalPort: PhysicalPort = {
  async published() {
    if (physical instanceof Error) throw physical;
    return physical;
  },
  async revert(_dataset, _runId, attemptId) {
    if (revertFailure) throw revertFailure;
    if (physical === null || physical instanceof Error || physical.attemptId !== attemptId) return null;
    const done = { snapshotId: physical.snapshotId, parentSnapshotId: null };
    reverts.push(attemptId);
    physical = null;
    return done;
  },
};

let w: World;
before(async () => {
  w = await buildWorld({
    config: { maxAttempts: 3, tenantMaxActiveRuns: 6, tenantMaxPendingRuns: 20, recoverDeferSeconds: 600, recoverAuditSeconds: 300 }, budget: { timeoutSeconds: 60 }, outputs: outputsPort,
    publisher: createSnapshotCommitPublisher({ catalog: catalogPort, staging: stagingPort, physical: physicalPort }),
  });
  for (const tenant of [A, B]) {
    await w.app.withTenant(tenant, async s => {
      await s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 50, max_queued_runs = 50');
      const ctx = adminContext(tenant, WS);
      await publishPolicy(s, ctx, { policyId: 'analysts-write-datasets', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: 'vendas-totais' }, operations: ['write'] });
      await publishPolicy(s, ctx, { policyId: 'analysts-read-entrada', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: 'entrada' }, operations: ['read'] });
      const source = 'def main(p, s):\n    return {"ok": True}\n';
      await publishFunction(s, ctx, WS, { id: 'fn-agregar', source, outputs: [{ dataset: 'vendas-totais', schema }] });
      await publishFunction(s, ctx, WS, { id: 'fn-sem-regra', source, outputs: [{ dataset: 'outro-dataset', schema }] });
      await publishFunction(s, ctx, WS, { id: 'fn-fantasma', source, outputs: [{ dataset: 'nao-existe', schema }] });
      await publishFunction(s, ctx, WS, { id: 'fn-entrada-saida', source, outputs: [{ dataset: 'entrada', schema }] });
    });
  }
});
after(async () => { await w.close(); });

const definition = (tenant: string, id: string) => ({ tenantId: tenant, workspaceId: WS, kind: 'action', id, version: '1' });
const dataset = (id: string, tenant = A) => ({ tenantId: tenant, workspaceId: WS, kind: 'dataset', id, version: 'current' });
const rows = async (sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.testDb.admin.query(sql, values)).rows;
const reconcile = () => w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'req-reconcile' }));
/** It closes every run that a previous test left alive, for reconciliation and the next test queue to begin clean. */
const retireAll = async (): Promise<void> => {
  await rows("UPDATE fundacao.run_attempts SET state = 'failed', outcome = 'infra', finished_at = now() WHERE state IN ('preparing', 'running', 'committing')");
  await rows("UPDATE fundacao.runs SET state = 'failed', failure = '{\"retirado\":true}'::jsonb, finished_at = now() WHERE state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested')");
};
const heartbeat = (claim: Claim) => w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));

/** Submit an output function, remove and lead to `running` attempt. */
async function running(key: string, fn = 'fn-agregar', inputs: Array<{ id: string; snapshotId: string }> = []): Promise<Claim> {
  await retireAll();
  const submitted = await w.accepted(A, key, {
    definition: definition(A, fn),
    inputs: inputs.map(input => ({ resource: dataset(input.id), snapshotId: input.snapshotId, digest: `sha256:${'a'.repeat(64)}` })),
  });
  const claim = (await w.claim(A))!;
  assert.equal(claim?.run.ref.id, submitted.ref.id, 'the attempt is taken from the run submitted to the');
  await heartbeat(claim);
  return claim;
}

const keyOf = (claim: Claim, name: string) => `staging/${claim.run.ref.tenantId}/${claim.workspaceId}/${claim.run.ref.id}/${claim.attempt.id}/${name}`;
const put = (claim: Claim, name: string, content: string | Buffer, metadataSha?: string): void => {
  const bytes = Buffer.from(content);
  staged.set(keyOf(claim, name), { bytes, sha256: metadataSha ?? sha(bytes) });
};

interface Prepared { commit: SnapshotCommit; file: Buffer }
/** What the dispatcher preparation leaves in the staging and the SnapshotCommit that it returns. */
function prepare(claim: Claim, patch: { dataset?: string; file?: string; extra?: string; metadataDigest?: string } = {}): Prepared {
  const output = claim.spec.outputs[0]!;
  const file = Buffer.from(`PAR1-${claim.attempt.id}`);
  const name = patch.file ?? `${output.resource.id}.parquet`;
  put(claim, name, file);
  const outputs = [{ name, size: file.length, sha256: sha(file) }];
  const metadataDigest = patch.metadataDigest ?? `sha256:${'b'.repeat(64)}`;
  const snapshotId = `snapshot-${claim.attempt.id}`;
  const manifest = buildManifest({ runId: claim.run.ref.id, attemptId: claim.attempt.id, dataset: patch.dataset ?? output.resource.id, snapshotId, expectedSnapshotId: output.expectedSnapshot, metadataDigest, schemaDigest: schemaDigest(output.schema), outputs });
  put(claim, manifestName, JSON.stringify(manifest));
  if (patch.extra) put(claim, patch.extra, 'lixo');
  return {
    file,
    commit: {
      dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: snapshotId, metadataDigest, runId: claim.run.ref.id, attemptId: claim.attempt.id,
      fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: commitKeyOf(claim.attempt.id), validatedOutputDigest: manifest.outputDigest,
    },
  };
}
const commit = (claim: Claim, body: SnapshotCommit) => w.app.withTenant(A, s => w.runs.commit(s, worker, WS, claim.run.ref.id, body, { key: body.idempotencyKey, requestId: `req-${body.idempotencyKey}` }));
const rejects = (promise: Promise<unknown>, status: number, code: string) => assert.rejects(promise, (error: unknown) => {
  assert.ok(error instanceof Refusal, `I was waiting for Refusal ${status} ${code}, came: ${String(error)}`);
  assert.deepEqual([error.status, error.code], [status, code]);
  return true;
});
const untouched = async (claim: Claim) => {
  const [state] = await rows('SELECT state, receipt FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([state!.state, state!.receipt], ['running', null], 'The refusal left no trace on the run');
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type = 'dataset.snapshot_committed'", [claim.run.ref.id]))[0]!.n, 0);
};

test('admission: the definition declares output; the spec guard dataset, schema and snapshot-base (CAS); no nonexistent writing rule or dataset is refused', async () => {
  const run = await w.accepted(A, 'adm-ok', { definition: definition(A, 'fn-agregar') });
  const [stored] = await rows('SELECT spec FROM fundacao.runs WHERE run_id = $1', [run.ref.id]);
  assert.deepEqual(stored!.spec.outputs, [{ resource: dataset('vendas-totais'), schema, expectedSnapshot: null }]);
  heads.set('vendas-totais', 'snap-antigo');
  const based = await w.accepted(A, 'adm-base', { definition: definition(A, 'fn-agregar') });
  assert.equal((await rows('SELECT spec FROM fundacao.runs WHERE run_id = $1', [based.ref.id]))[0]!.spec.outputs[0].expectedSnapshot, 'snap-antigo');
  heads.set('vendas-totais', null);
  // No writing rule in dataset: 403. Dataset nonexistent (with writing rule via the whole kind? there is not): also 403, by politics before existence.
  await refused(w.submit(A, 'adm-403', { definition: definition(A, 'fn-sem-regra') }), 403, 'forbidden');
  await refused(w.submit(A, 'adm-fantasma', { definition: definition(A, 'fn-fantasma') }), 403, 'forbidden');
  // Even with writing rule, input that is also output is refused (input used as output), and input needs reading.
  await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-write-entrada', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: 'entrada' }, operations: ['write'] }));
  await refused(w.submit(A, 'adm-io', { definition: definition(A, 'fn-entrada-saida'), inputs: [{ resource: dataset('entrada'), snapshotId: 's-in', digest: `sha256:${'a'.repeat(64)}` }] }), 422, 'capability_unsupported');
  await refused(w.submit(A, 'adm-sem-leitura', { definition: definition(A, 'fn-agregar'), inputs: [{ resource: dataset('outro-dataset'), snapshotId: 's', digest: `sha256:${'a'.repeat(64)}` }] }), 403, 'forbidden');
  // Input that is not dataset: 422.
  await refused(w.submit(A, 'adm-kind', { definition: definition(A, 'fn-agregar'), inputs: [{ resource: { ...dataset('entrada'), kind: 'run' }, snapshotId: 's-in', digest: `sha256:${'a'.repeat(64)}` }] }), 422, 'capability_unsupported');
});

test('Admission: without the service exit catalogue, the definition declaring exit is refused (closed failure)', async () => {
  const bare = await buildWorld({ config: { tenantMaxActiveRuns: 3 } });
  try {
    await bare.app.withTenant(A, async s => {
      const ctx = adminContext(A, WS);
      await publishPolicy(s, ctx, { policyId: 'analysts-write', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset' }, operations: ['write'] });
      await publishFunction(s, ctx, WS, { id: 'fn-agregar', source: 'def main(p, s):\n    return 1\n', outputs: [{ dataset: 'vendas-totais', schema }] });
    });
    await refused(bare.submit(A, 'bare-1', { definition: definition(A, 'fn-agregar') }), 422, 'capability_unsupported');
  } finally {
    await bare.close();
  }
});

test('end-to-end commit: scope, staging and receipt; lineage takes the entries of spec; event in outbox and audit in the same transaction', async () => {
  const claim = await running('ok-1', 'fn-agregar', [{ id: 'entrada', snapshotId: 's-in' }]);
  const { commit: body } = prepare(claim);
  const done = await commit(claim, body);
  assert.equal(done.run.state, 'succeeded');
  assert.equal(done.receipt.outputs.length, 1);
  assert.deepEqual([done.receipt.outputs[0]!.resource.id, done.receipt.outputs[0]!.snapshotId, done.receipt.outputChecksums, done.receipt.attemptId, done.receipt.fencingToken], ['vendas-totais', body.newSnapshotId, [body.validatedOutputDigest], claim.attempt.id, 1]);
  assert.equal(done.receipt.lineageEventId, 'lineage-1');
  const call = calls.at(-1)!;
  // The policy goes for the Main who asked for the run, not for the dispatcher account; the lineage takes the spec entries and the digest of the definition.
  assert.equal(call.identity, 'ana');
  assert.deepEqual(call.lineage.inputs.map(ref => ref.resource.id), ['entrada']);
  assert.equal(call.lineage.transformationDigest, claim.spec.definitionDigest);
  const events = await rows("SELECT event_type, aggregate_id, payload FROM fundacao.outbox WHERE aggregate_id IN ($1, 'vendas-totais') ORDER BY sequence", [claim.run.ref.id]);
  assert.deepEqual(events.map(event => event.event_type).filter(type => type.startsWith('dataset')), ['dataset.snapshot_committed']);
  assert.equal(events.find(event => event.event_type === 'dataset.snapshot_committed')!.payload.snapshotId, body.newSnapshotId);
  const audit = await rows("SELECT operation FROM fundacao.audit WHERE operation = 'run.commit' AND resource_id = $1", [claim.run.ref.id]);
  assert.equal(audit.length, 1);
  // Lost answer: Repeat commit with the same key returns the same receipt and does not call the catalog again.
  const before = calls.length;
  const again = await commit(claim, body);
  assert.deepEqual([again.replay, again.receipt.id], [true, done.receipt.id]);
  assert.equal(calls.length, before);
});

test('scope: dataset outside ExecutionSpec.outputs, exchanged base and run outside others are refused and leave no trace', async () => {
  const claim = await running('esc-1');
  const { commit: body } = prepare(claim);
  const before = calls.length;
  await rejects(commit(claim, { ...body, dataset: dataset('outro-dataset') }), 403, 'forbidden');
  await rejects(commit(claim, { ...body, dataset: { ...body.dataset, tenantId: B } }), 403, 'forbidden');
  await rejects(commit(claim, { ...body, dataset: { ...body.dataset, kind: 'run' } }), 403, 'forbidden');
  await rejects(commit(claim, { ...body, expectedSnapshotId: 'snap-trocado', idempotencyKey: 'k-base' }), 409, 'snapshot_conflict');
  assert.equal(calls.length, before, 'no refusal has reached the catalog');
  await untouched(claim);
  // The same commit goes right.
  assert.equal((await commit(claim, body)).run.state, 'succeeded');
});

test('input used as output: even if spec was tampered with, commit refuses dataset which is input', async () => {
  const claim = await running('io-1');
  const output = claim.spec.outputs[0]!;
  // Adultes the saved spec: the input becomes the output dataset itself (admission would never produce this).
  await rows("UPDATE fundacao.runs SET spec = jsonb_set(spec, '{inputs}', $2::jsonb) WHERE run_id = $1", [claim.run.ref.id, JSON.stringify([{ resource: output.resource, snapshotId: 's-x', digest: `sha256:${'a'.repeat(64)}` }])]);
  const { commit: body } = prepare(claim);
  await rejects(commit(claim, body), 403, 'forbidden');
  await untouched(claim);
});

test('staging: manifesto absent, other commit or with schema/digest exchanged is refused (422)', async () => {
  const claim = await running('stg-1');
  const prepared = prepare(claim);
  const before = calls.length;
  staged.delete(keyOf(claim, manifestName));
  await rejects(commit(claim, prepared.commit), 422, 'invalid_schema');
  // Manifesto of another dataset, other metadata digest, another snapshot, another output digest.
  prepare(claim, { dataset: 'outro-dataset' });
  await rejects(commit(claim, prepared.commit), 422, 'invalid_schema');
  prepare(claim, { metadataDigest: `sha256:${'c'.repeat(64)}` });
  await rejects(commit(claim, prepared.commit), 422, 'invalid_schema');
  const good = prepare(claim);
  put(claim, manifestName, JSON.stringify({ ...JSON.parse(staged.get(keyOf(claim, manifestName))!.bytes.toString()), operation: 'replace_snapshot' }));
  await rejects(commit(claim, good.commit), 422, 'invalid_schema');
  prepare(claim);
  await rejects(commit(claim, { ...good.commit, validatedOutputDigest: outputsDigest([{ name: 'x.parquet', size: 1, sha256: sha('x') }]) }), 422, 'invalid_schema');
  await rejects(commit(claim, { ...good.commit, newSnapshotId: 'snapshot-outro' }), 422, 'invalid_schema');
  // Modulated manifest (digest of files that does not match the files) and crooked JSON.
  put(claim, manifestName, JSON.stringify({ ...JSON.parse(staged.get(keyOf(claim, manifestName))!.bytes.toString()), schemaDigest: digest({ outro: 'schema' }) }));
  await rejects(commit(claim, good.commit), 422, 'invalid_schema');
  put(claim, manifestName, '{ não é json');
  await rejects(commit(claim, good.commit), 422, 'invalid_schema');
  assert.equal(calls.length, before);
  await untouched(claim);
  prepare(claim);
  assert.equal((await commit(claim, good.commit)).run.state, 'succeeded');
});

test('staging: file out of scope is refused even with manifest and coherent receipt; tampered checksum also', async () => {
  const claim = await running('stg-2');
  // (a) The manifest consistently lists a file for another dataset. The spec determines the allowed scope.
  const alien = prepare(claim, { file: 'outro-dataset.parquet' });
  await rejects(commit(claim, alien.commit), 403, 'forbidden');
  staged.delete(keyOf(claim, 'outro-dataset.parquet'));
  // (b) Extra file on staging that the manifest does not list.
  const extra = prepare(claim, { extra: 'outro-dataset.parquet' });
  await rejects(commit(claim, extra.commit), 403, 'forbidden');
  staged.delete(keyOf(claim, 'outro-dataset.parquet'));
  // (c) Strange name output file, even if listed.
  const odd = prepare(claim, { extra: 'extra.txt' });
  await rejects(commit(claim, odd.commit), 403, 'forbidden');
  staged.delete(keyOf(claim, 'extra.txt'));
  // (d) Content is not what metadata hash announces (corruption at rest).
  const good = prepare(claim);
  staged.set(keyOf(claim, 'vendas-totais.parquet'), { bytes: Buffer.from('X'.repeat(good.file.length)), sha256: sha(good.file) });
  await assert.rejects(commit(claim, good.commit), /diferente do anunciado/);
  // (e) the size or hash of the manifest different from those of the object.
  put(claim, 'vendas-totais.parquet', 'outro conteúdo');
  await rejects(commit(claim, good.commit), 422, 'invalid_schema');
  await untouched(claim);
  prepare(claim);
  assert.equal((await commit(claim, good.commit)).run.state, 'succeeded');
});

test('catalogue failure (CAS physical, policy revoked...) undoes everything: run follows running, without receipt, event or lineage', async () => {
  const claim = await running('rb-1');
  const { commit: body } = prepare(claim);
  catalogFailure = new Refusal(409, 'snapshot_conflict', [{ field: 'expectedSnapshotId', reason: 'conflict' }]);
  try {
    await rejects(commit(claim, body), 409, 'snapshot_conflict');
    catalogFailure = new Refusal(503, 'dependency_unavailable');
    await rejects(commit(claim, body), 503, 'dependency_unavailable');
    catalogFailure = new Refusal(404, 'not_found');
    await rejects(commit(claim, body), 404, 'not_found');
  } finally {
    catalogFailure = null;
  }
  await untouched(claim);
  assert.deepEqual((await rows('SELECT state FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id])).map(row => row.state), ['running']);
  assert.equal((await commit(claim, body)).run.state, 'succeeded');
});

test('reconciler: receipt that the catalog already has (lost response) concludes the run without repeating the attempt', async () => {
  const claim = await running('rec-1');
  const { commit: body } = prepare(claim);
  // The catalog recorded the commit, but the run did not know (the run transaction did not come to an end): the receipt is in the logical catalogue.
  const lost = await catalogPort.commit({ tenantId: A } as never, { principal: claim.spec.principal } as never, { commit: body, lineage: { inputs: [], transformationDigest: claim.spec.definitionDigest } } as never, { requestId: 'perdido' });
  assert.equal((await rows('SELECT state FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.state, 'running');
  w.advance(31);
  const report = await reconcile();
  assert.deepEqual([report.expired, report.recovered, report.retried, report.deferred], [1, 1, 0, 0]);
  const [state] = await rows('SELECT state, receipt, attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([state!.state, state!.receipt.outputs[0].snapshotId, state!.receipt.lineageEventId, state!.attempt_count], ['succeeded', body.newSnapshotId, lost.lineageEventId, 1]);
  const [attempt] = await rows('SELECT state, outcome, result_digest FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id]);
  assert.deepEqual([attempt!.state, attempt!.outcome, attempt!.result_digest], ['succeeded', 'succeeded', body.validatedOutputDigest]);
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.commit_recovered' AND resource_id = $1", [claim.run.ref.id]))[0]!.n, 1);
  assert.deepEqual(await reconcile(), { expired: 0, retried: 0, canceled: 0, timedOut: 0, exhausted: 0, recovered: 0, deferred: 0, reverted: 0, refused: 0, gaveUp: 0 }, 'Reconciliation does not repeat anything');
});

test('reconciliator: snapshot only in the physical catalog (fall after the physical CAS and before the COMMIT) is registered, run concludes and no other attempt is born', async () => {
  const claim = await running('rec-2');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken };
  w.advance(31);
  const before = calls.length;
  const report = await reconcile();
  assert.deepEqual([report.recovered, report.retried, report.deferred], [1, 0, 0]);
  // The logical record was remade with the same commit (same key, same base, same digest) and the same strain of spec.
  const call = calls[before]!;
  assert.deepEqual([call.commit.idempotencyKey, call.commit.newSnapshotId, call.commit.metadataDigest, call.commit.expectedSnapshotId, call.commit.validatedOutputDigest, call.commit.fencingToken],
    [commitKeyOf(claim.attempt.id), body.newSnapshotId, body.metadataDigest, null, body.validatedOutputDigest, 1]);
  assert.equal(call.identity, 'ana');
  const [state] = await rows('SELECT state, receipt, attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([state!.state, state!.attempt_count, state!.receipt.attemptId], ['succeeded', 1, claim.attempt.id]);
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = 'vendas-totais' AND event_type = 'dataset.snapshot_committed' AND causation_id = 'req-reconcile'")) [0]!.n, 1);
  physical = null;
});

test('reconciler: consultation that fails postpones the attempt (nothing is written, no new attempt); past the failure, recovers', async () => {
  const claim = await running('rec-3');
  const { commit: body } = prepare(claim);
  physical = new Error('physical catalog out of the air');
  w.advance(31);
  const report = await reconcile();
  assert.deepEqual([report.expired, report.deferred, report.recovered, report.retried], [0, 1, 0, 0]);
  const attempts = await w.app.withTenant(A, s => selectAttempts(s, WS, claim.run.ref.id));
  assert.deepEqual(attempts.map(a => [a.number, a.state]), [[1, 'running']], 'No new attempt in the dark');
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.commit_recover_deferred' AND resource_id = $1", [claim.run.ref.id]))[0]!.n, 1);
  // The logical catalogue failing in the middle of the record also postpones and undoes what the query wrote.
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 1 };
  catalogFailure = new Refusal(503, 'dependency_unavailable');
  try {
    assert.equal((await reconcile()).deferred, 1);
  } finally {
    catalogFailure = null;
  }
  await untouched(claim);
  assert.deepEqual([(await reconcile()).recovered, (await w.app.withTenant(A, s => selectRun(s, WS, claim.run.ref.id)))!.state], [1, 'succeeded']);
  physical = null;
});

test('reconciler: physical snapshot of another attempt, or without manifesto, is inconsistency (adia); nothing published follows normal retry', async () => {
  const claim = await running('rec-4');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: 'attempt-de-outro', fencingToken: 1 };
  w.advance(31);
  assert.deepEqual([(await reconcile()).deferred, (await rows('SELECT attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.attempt_count], [1, 1]);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 1 };
  staged.delete(keyOf(claim, manifestName));
  assert.equal((await reconcile()).deferred, 1);
  // Nothing has been published anywhere: the normal path (letase overcome, new attempt) is the usual.
  physical = null;
  const report = await reconcile();
  assert.deepEqual([report.expired, report.retried, report.recovered, report.deferred], [1, 1, 0, 0]);
  assert.equal((await rows('SELECT attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.attempt_count, 2);
  // The new attempt can still conclude with the staging itself.
  const next = (await w.claim(A))!;
  await heartbeat(next);
  const second = prepare(next);
  const done = await commit(next, second.commit);
  assert.deepEqual([done.run.state, done.receipt.fencingToken], ['succeeded', 2]);
});

test('reconciler: DEFINITIVA refusal of the record (written policy revoked after physical commit): the main returns to the parent, the orphan leaves, run FALHA with the true motive', async () => {
  const claim = await running('rec-5');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 1 };
  catalogFailure = new Refusal(404, 'not_found');
  w.advance(31);
  reverts.length = 0;
  discards.length = 0;
  try {
    const report = await reconcile();
    assert.deepEqual([report.expired, report.recovered, report.deferred, report.retried, report.refused, report.reverted], [1, 0, 0, 0, 1, 1]);
  } finally {
    catalogFailure = null;
  }
  assert.deepEqual([physical, reverts, discards], [null, [claim.attempt.id], [claim.attempt.id]], 'the physical pointer returned and the attempt was discarded after the reversal.');
  const [state] = await rows('SELECT state, failure, attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  // Code and true reason: policy that is no longer worth, not "function error" (invalid_schema in run.function).
  assert.deepEqual([state!.state, state!.attempt_count, state!.failure.status, state!.failure.code, state!.failure.details], ['failed', 1, 403, 'policy_revoked', [{ field: 'run.outputs', reason: 'denied' }]]);
  assert.deepEqual((await rows('SELECT state, outcome FROM fundacao.run_attempts WHERE attempt_id = $1', [claim.attempt.id])).map(r => [r.state, r.outcome]), [['failed', 'user_error']]);
  for (const operation of ['run.commit_recover_refused', 'run.commit_reverted']) {
    assert.equal((await rows('SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = $1 AND resource_id = $2', [operation, claim.run.ref.id]))[0]!.n, 1, operation);
  }
});

test('Reconciliator: cancellation order after the physical hand walk: cancellation wins and the orphan is undone (not the main one is in front)', async () => {
  const claim = await running('rec-6');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 1 };
  const current = must(await w.app.withTenant(A, s => w.runs.getRun(s, identityOf(A, 'ana'), claim.run.ref.id, { requestId: 'r' })));
  must(await w.app.withTenant(A, s => w.runs.cancel(s, identityOf(A, 'ana'), claim.run.ref.id, { reason: 'user', expectedRevision: current.revision }, { key: 'cancel-rec-6', ifMatch: current.revision, requestId: 'r' })));
  w.advance(31);
  reverts.length = 0;
  const report = await reconcile();
  assert.deepEqual([report.canceled, report.reverted, report.recovered, report.deferred], [1, 1, 0, 0]);
  assert.deepEqual([physical, reverts], [null, [claim.attempt.id]]);
  assert.equal((await rows('SELECT state FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.state, 'canceled');
});

test('reconciler: if the CAS back fails (the main is no longer the orphan), the attempt is NOT abandoned nor the adopted orphan; past failure, undoes and run fails', async () => {
  const claim = await running('rec-7');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 1 };
  catalogFailure = new Refusal(404, 'not_found');
  revertFailure = new Error('the main advance');
  w.advance(31);
  reverts.length = 0;
  try {
    const report = await reconcile();
    assert.deepEqual([report.deferred, report.refused, report.reverted, report.retried], [1, 0, 0, 0]);
    assert.equal((await rows('SELECT state FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.state, 'running', 'Run wasn\'t closed');
    assert.deepEqual((await w.app.withTenant(A, s => selectAttempts(s, WS, claim.run.ref.id))).map(a => a.state), ['running'], 'no new attempt on a forward pointer');
    assert.equal(reverts.length, 0);
    revertFailure = null;
    assert.deepEqual([(await reconcile()).refused, physical], [1, null]);
  } finally {
    catalogFailure = null;
    revertFailure = null;
  }
  const [state] = await rows('SELECT state, failure FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([state!.state, state!.failure.code], ['failed', 'policy_revoked']);
});

test('reconciler: the unsolved query has a limit: after the deadline the run FALHA (unverified), without a line of audit by past', async () => {
  const claim = await running('rec-8');
  prepare(claim);
  physical = new Error('physical catalog out of the air');
  w.advance(31);
  try {
    for (let pass = 0; pass < 4; pass++) assert.deepEqual([(await reconcile()).deferred, (await reconcile()).gaveUp], [1, 0]);
    // Still within the deadline (600 s after the end of the lease): eight passes, an audit line of the postponement.
    assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.commit_recover_deferred' AND resource_id = $1", [claim.run.ref.id]))[0]!.n, 1);
    assert.equal((await rows('SELECT state FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]))[0]!.state, 'running');
    w.advance(601);
    const report = await reconcile();
    assert.deepEqual([report.gaveUp, report.deferred, report.expired], [1, 0, 1]);
  } finally {
    physical = null;
  }
  const [state] = await rows('SELECT state, failure, attempt_count FROM fundacao.runs WHERE run_id = $1', [claim.run.ref.id]);
  assert.deepEqual([state!.state, state!.attempt_count, state!.failure.status, state!.failure.code, state!.failure.details], ['failed', 1, 503, 'dependency_unavailable', [{ field: 'run.outputs', reason: 'expired' }]]);
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.commit_recover_abandoned' AND resource_id = $1", [claim.run.ref.id]))[0]!.n, 1);
});

test('recovery confers the fencing token of the physical summary with that of the attempt: another is inconsistency (adia), not commit', async () => {
  const claim = await running('rec-9');
  const { commit: body } = prepare(claim);
  physical = { snapshotId: body.newSnapshotId, metadataDigest: body.metadataDigest, attemptId: claim.attempt.id, fencingToken: 99 };
  w.advance(31);
  const before = calls.length;
  try {
    assert.deepEqual([(await reconcile()).deferred, calls.length - before], [1, 0]);
  } finally {
    physical = null;
  }
});

test('end with reason: the Run Problem takes the code and the real motive; 137 without OOM counts as death from outside and the second is run', async () => {
  const expected: Array<[Parameters<typeof w.runs.finish>[4]['reason'], number, string, string]> = [
    ['base_changed', 409, 'snapshot_conflict', 'run.outputs.expectedSnapshot'], ['commit_denied', 403, 'policy_revoked', 'run.outputs'], ['out_of_scope', 403, 'forbidden', 'run.outputs'],
    ['schema_mismatch', 422, 'invalid_schema', 'run.outputs.schema'], ['missing_output', 422, 'invalid_schema', 'run.outputs'], ['output_too_large', 429, 'quota_exceeded', 'run.outputs'],
    ['input_denied', 403, 'policy_revoked', 'run.inputs'], ['input_unavailable', 422, 'invalid_schema', 'run.inputs'], ['input_too_large', 429, 'quota_exceeded', 'run.inputs'],
  ];
  for (const [reason, status, code, field] of expected) {
    await retireAll();
    const claim = await running(`motivo-${reason}`);
    const done = await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: 1, outcome: 'user_error', reason }, { requestId: 'r' }));
    assert.deepEqual([done.state, done.failure?.status, done.failure?.code, done.failure?.details[0]?.field], ['failed', status, code, field], String(reason));
  }
  await retireAll();
  const claim = await running('morto-de-fora');
  const count = () => w.app.withTenant(A, s => workerKills(s, WS, claim.run.ref.id));
  assert.equal(await count(), 0);
  await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: 1, outcome: 'infra', cause: 'worker_killed' }, { requestId: 'r' }));
  assert.equal(await count(), 1);
  // Infra without cause (Docker off air) does not count.
  const second = (await w.claim(A))!;
  await heartbeat(second);
  await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, second.run.ref.id, { attemptId: second.attempt.id, fencingToken: 2, outcome: 'infra' }, { requestId: 'r' }));
  assert.equal(await count(), 1);
});

test('Admission: Repeated entries of the same dataset are refused (the job would overwrite them) and there are entrance limits', async () => {
  await retireAll();
  const input = (id: string, snapshotId = 's') => ({ resource: dataset(id), snapshotId, digest: `sha256:${'a'.repeat(64)}` });
  await refused(w.submit(A, 'dup-1', { definition: definition(A, 'fn-agregar'), inputs: [input('entrada', 's1'), input('entrada', 's2')] }), 422, 'capability_unsupported');
  const many = Array.from({ length: 9 }, (_, index) => input(`dataset-${index}`));
  await refused(w.submit(A, 'teto-1', { definition: definition(A, 'fn-agregar'), inputs: many }), 429, 'quota_exceeded');
});

test('run dead end continues with the commit "without publication"; the reconciler does not consult anything for it', async () => {
  await retireAll();
  await w.accepted(A, 'sem-saida');
  const claim = (await w.claim(A))!;
  await heartbeat(claim);
  const body: SnapshotCommit = {
    dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: claim.run.ref.id, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: `sha256:${'d'.repeat(64)}`,
    runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: 1, idempotencyKey: commitKeyOf(claim.attempt.id), validatedOutputDigest: `sha256:${'d'.repeat(64)}`,
  };
  const before = calls.length;
  const done = await commit(claim, body);
  assert.deepEqual([done.run.state, done.receipt.outputs], ['succeeded', []]);
  assert.equal(calls.length, before);
  assert.ok(identityOf(A, 'ana'));
});
