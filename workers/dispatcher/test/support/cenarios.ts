// Point-to-point scenarios of TABELAS (DAT-36), written once and executed in two modes: with the fake backend (PC) and with the Polaris and the real
// SeaweedFS (Job armazenamento.yml). Each scenario creates the datasets and rules themselves; The world is one by test file.
//   1. tip by tip: reads the entry by pages, the worker aggregates, the snapshot is published; receipt, lineage (entry, run, output), audit and event
//   2. revocation during reading: the following page is denied, sandbox does not go up, nothing is published (SEC-03)
//   3. Worker killed before commit: nothing is published; the new attempt publishes exactly a snapshot
//   4. Out of scope: refused in preparation and, no commit, even with coherent manifest and receipt
//   5. Lost answer: the database confirmed and the answer was lost; the repetition finds the receipt and does not create another snapshot
//   6. Worker killed after physical commit and before database COMMIT: the reconciler finds snapshot, completes the record and concludes, with a snapshot
//   7. policy revoked before commit: commit is refused and nothing published
//   8. Another writer advanced the output dataset: the base changed, the attempt fails and the other snapshot gets
//   9. Physical snapshot ORPHON (fall after CAS + repealed writing policy): the reconciler returns the main to the parent by CAS, the run fails with the true motive and the
//      Dataset DO NOT get locked (next run publishes)
//  10. the same orphan, but with cancellation order: cancellation wins and the main also returns
//  11. the same orphan by AMBIGUUM commit: attempt 1 of the commit made the CAS and lost the COMMIT, the 2 is refused; the dispatcher does not erase the manifesto or finalize, and the reconciler undoes
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unwrap } from '../../../../platform/catalog/src/index.ts';
import { Refusal } from '../../../../platform/contracts-ts/src/index.ts';
import type { Principal } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { buildManifest, commitKeyOf, manifestName } from '../../../../platform/runs/src/index.ts';
import { must } from '../../../../platform/runs/test/pg/world.ts';
import { schemaDigest } from '../../../../platform/runs/src/index.ts';
import { summaryKeys, tableIdentifier } from '../../../../platform/storage/src/index.ts';
import { A, WS, aggregateSource, buildTableWorld, inputSchema, outputSchema, profiles, typedRow, vendas } from './tabelas.ts';
import type { Backend, TableWorld } from './tabelas.ts';

export interface ScenarioOptions {
  mode: 'fake' | 'real';
  build(): Promise<Backend>;
  skip?: string | false;
  timeout?: number;
}

const admin: { principal: Principal; delegate: null; token: { jti: null; sid: null; fingerprint: string; expiresAt: number } } = {
  principal: { tenantId: A, workspaceId: WS, subjectId: 'admin', subjectKind: 'human', groups: ['admins'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString() },
  delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 },
};
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const rowsOf = async (w: TableWorld, sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.runs.testDb.admin.query(sql, values)).rows;
const tick = async (w: TableWorld, dispatcher = w.dispatcher): Promise<void> => {
  await dispatcher.tick();
  await dispatcher.idle();
};
const stateOf = async (w: TableWorld, runId: string) => (await rowsOf(w, 'SELECT state, receipt, failure, attempt_count FROM fundacao.runs WHERE run_id = $1', [runId]))[0]!;
const snapshotsOf = async (w: TableWorld, datasetId: string) => (await w.backend.polaris.loadTable(tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId })))?.snapshots ?? [];
const stagedOf = (w: TableWorld, runId: string, attemptId: string) => w.gateway.listStaged({ tenantId: A, workspaceId: WS, runId, attemptId });
const attemptsOf = async (w: TableWorld, runId: string) => rowsOf(w, 'SELECT attempt_id, number, state, outcome FROM fundacao.run_attempts WHERE run_id = $1 ORDER BY number', [runId]);
const versionsOf = async (w: TableWorld, datasetId: string) => rowsOf(w, 'SELECT version_no, snapshot_id, producer_run_id, attempt_id FROM dados.datasets WHERE dataset_id = $1 ORDER BY version_no', [datasetId]);
/** It closes every run that a previous scenario left alive, for the next round of the scenario not to reconcile it or withdraw it. */
const retireAll = async (w: TableWorld): Promise<void> => {
  await rowsOf(w, "UPDATE fundacao.run_attempts SET state = 'failed', outcome = 'infra', finished_at = now() WHERE state IN ('preparing', 'running', 'committing')");
  await rowsOf(w, "UPDATE fundacao.runs SET state = 'failed', failure = '{\"retirado\":true}'::jsonb, finished_at = now() WHERE state IN ('accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested')");
};

/** Input dataset with sales, empty output dataset, "aggregate dataset" function, `ana` rules and a run submitted. */
async function scenario(w: TableWorld, name: string) {
  await retireAll(w);
  w.backend.sandbox.next.length = 0;
  w.backend.sandbox.seen.length = 0;
  delete w.backend.sandbox.hook;
  delete w.inputHooks.afterPage;
  w.events.length = 0;
  const input = await w.dataset(`${name}-in`, { schema: inputSchema, rows: vendas.map(([regiao, valor]) => typedRow(regiao, valor)) });
  const output = await w.dataset(`${name}-out`);
  const fn = await w.aggregator(`fn-${name}`, output.id);
  const rules = {
    read: () => w.rule(`ana-read-${name}`, { subject: { kind: 'group', id: 'analysts' }, datasetId: input.id, operations: ['read'], columns: ['regiao', 'valor'] }),
    write: () => w.rule(`ana-write-${name}`, { subject: { kind: 'group', id: 'analysts' }, datasetId: output.id, operations: ['write'], columns: ['regiao', 'total'] }),
    revokeRead: () => w.rule(`ana-read-${name}`, { subject: { kind: 'group', id: 'analysts' }, datasetId: input.id, operations: ['read'], columns: ['regiao', 'valor'], expired: true }),
    revokeWrite: () => w.rule(`ana-write-${name}`, { subject: { kind: 'group', id: 'analysts' }, datasetId: output.id, operations: ['write'], columns: ['regiao', 'total'], expired: true }),
  };
  await rules.read();
  await rules.write();
  const submit = (key: string) => w.runs.accepted(A, `${name}-${key}`, {
    definition: fn, inputs: [input.snapshot!],
    parameters: { entrada: { type: 'string', value: input.id }, saida: { type: 'string', value: output.id } },
  });
  return { input, output, fn, rules, submit };
}

export function defineScenarios(options: ScenarioOptions): void {
  const timeout = options.timeout ?? 120_000;
  const skip = options.skip ?? false;
  let w: TableWorld;
  before(async () => { if (!skip) w = await buildTableWorld(await options.build()); }, { timeout });
  after(async () => { if (w) await w.close(); });

  test('tip by tip: reads the entry by pages, the worker aggregates, the snapshot is published; receipt, lineage (entry, run, output), audit and event in the same transaction', { skip, timeout }, async () => {
    const s = await scenario(w, 'ponta');
    const run = await s.submit('1');
    const pages: number[] = [];
    w.inputHooks.afterPage = page => { pages.push(page); };
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify(state.failure));
    const [attempt] = await attemptsOf(w, run.ref.id);
    // The worker received the dataset dealt with the policy (only the columns allowed), on more than one page.
    assert.ok(pages.length >= 3, `5 lines in pages of 2: ${pages.length} pages`);
    const seen = w.backend.sandbox.seen.at(-1)!;
    assert.deepEqual(Object.keys(seen.inputs ?? {}), [s.input.id]);
    const received = (seen.inputs as Record<string, { schema: { columns: Array<{ name: string }> }; rows: unknown[] }>)[s.input.id]!;
    assert.deepEqual(received.schema.columns.map(column => column.name), ['regiao', 'valor']);
    assert.equal(received.rows.length, vendas.length);
    // Exactly a physical snapshot, identified by the run and the attempt, and the logical catalog points to it.
    const snapshots = await snapshotsOf(w, s.output.id);
    assert.equal(snapshots.length, 1);
    assert.deepEqual([snapshots[0]!.summary[summaryKeys.runId], snapshots[0]!.summary[summaryKeys.attemptId], snapshots[0]!.summary[summaryKeys.snapshotId]], [run.ref.id, attempt!.attempt_id, `snapshot-${attempt!.attempt_id}`]);
    const [version] = await versionsOf(w, s.output.id);
    assert.deepEqual([version!.snapshot_id, version!.producer_run_id, version!.attempt_id], [`snapshot-${attempt!.attempt_id}`, run.ref.id, attempt!.attempt_id]);
    const receipt = state.receipt;
    assert.deepEqual([receipt.outputs.length, receipt.outputs[0].resource.id, receipt.outputs[0].snapshotId, receipt.attemptId], [1, s.output.id, `snapshot-${attempt!.attempt_id}`, attempt!.attempt_id]);
    // Lineage: connects the input (snapshot of spec), run and output.
    const lineage = await w.app.withTenant(A, async session => unwrap(await w.catalog.getLineage(session, admin, receipt.lineageEventId, { requestId: 'lin' })));
    assert.deepEqual(lineage.inputs.map(ref => [ref.resource.id, ref.snapshotId]), [[s.input.id, s.input.snapshot!.snapshotId]]);
    assert.deepEqual(lineage.outputs.map(ref => [ref.resource.id, ref.snapshotId]), [[s.output.id, `snapshot-${attempt!.attempt_id}`]]);
    assert.deepEqual([lineage.run.id, lineage.attemptId, lineage.completeness], [run.ref.id, attempt!.attempt_id, 'complete']);
    // Audit and event in the same commit; staging was cleaned after commit.
    assert.equal((await rowsOf(w, "SELECT count(*)::int AS n FROM fundacao.audit WHERE operation IN ('run.commit', 'catalog.snapshot.commit') AND resource_id IN ($1, $2)", [run.ref.id, s.output.id]))[0]!.n, 2);
    assert.equal((await rowsOf(w, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type = 'dataset.snapshot_committed'", [s.output.id]))[0]!.n, 1);
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), []);
    assert.ok(w.events.some(event => event.type === 'committed'));
    if (options.mode === 'real') {
      // With the real PyIceberg, the read-back output is the right aggregation.
      const body = await w.backend.scan({ dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: s.output.id, version: 'v1' }, schema: outputSchema, snapshotId: `snapshot-${attempt!.attempt_id}`, maxRows: 1000, maxBytes: 1_000_000 });
      const totals = Buffer.from(body!).toString('utf8').split('\n').filter(Boolean).map(line => (JSON.parse(line) as Array<{ value: string }>).map(cell => cell.value).join('=')).sort();
      assert.deepEqual(totals, ['leste=1', 'norte=7', 'sul=17']);
    }
  });

  test('revocation during reading: the following page is denied, sandbox does not go up, nothing is published or stays in the staging (SEC-03)', { skip, timeout }, async () => {
    const s = await scenario(w, 'revoga-leitura');
    const run = await s.submit('1');
    w.inputHooks.afterPage = async page => { if (page === 1) await s.rules.revokeRead(); };
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    // True code and motive: policy is no longer worth entry (and not "function error").
    assert.deepEqual([state.state, state.receipt, state.failure.status, state.failure.code, state.failure.details], ['failed', null, 403, 'policy_revoked', [{ field: 'run.inputs', reason: 'denied' }]]);
    assert.equal(w.backend.sandbox.seen.length, 0, 'the sandbox did not go up');
    assert.ok(w.events.some(event => event.type === 'rejected' && /^input:(not_found|denied)$/.test(event.detail ?? '')), JSON.stringify(w.events));
    assert.equal((await snapshotsOf(w, s.output.id)).length, 0);
    assert.equal((await versionsOf(w, s.output.id)).length, 0);
  });

  test('Worker killed before commit does not publish anything; the new attempt publishes exactly a snapshot', { skip, timeout }, async () => {
    const s = await scenario(w, 'morto-antes');
    const run = await s.submit('1');
    w.backend.sandbox.next.push('killed');
    await tick(w);
    assert.deepEqual([(await stateOf(w, run.ref.id)).state, (await stateOf(w, run.ref.id)).attempt_count], ['running', 2], 'the death from outside opens the second attempt');
    assert.equal((await snapshotsOf(w, s.output.id)).length, 0, 'nada foi publicado');
    assert.equal((await versionsOf(w, s.output.id)).length, 0);
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify(state.failure));
    const attempts = await attemptsOf(w, run.ref.id);
    assert.deepEqual(attempts.map(a => [a.number, a.outcome]), [[1, 'infra'], [2, 'succeeded']]);
    const snapshots = await snapshotsOf(w, s.output.id);
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0]!.summary[summaryKeys.attemptId], attempts[1]!.attempt_id);
    assert.equal(state.receipt.fencingToken, 2);
  });

  test('out of scope: refused in preparation; no commit, refused even with coherent manifest and receipt; nothing is published', { skip, timeout }, async () => {
    const s = await scenario(w, 'fora-escopo');
    const run = await s.submit('1');
    w.backend.sandbox.next.push('stray-file');
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.deepEqual([state.state, state.failure.status, state.failure.code], ['failed', 403, 'forbidden']);
    assert.ok(w.events.some(event => event.type === 'rejected' && event.detail === 'output:out_of_scope'));
    assert.equal((await snapshotsOf(w, s.output.id)).length, 0);
    const [attempt] = await attemptsOf(w, run.ref.id);
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), []);

    // No commit: a committed preparation list the file of others in a coherent way (manifesto, hash and output digest beat).
    const other = await scenario(w, 'fora-escopo-commit');
    const second = await other.submit('1');
    const claim = (await w.runs.claim(A))!;
    assert.equal(claim.run.ref.id, second.ref.id);
    await w.app.withTenant(A, session => w.runs.runs.heartbeat(session, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, WS, claim.run.ref.id, claim.attempt.lease));
    // The declared file is what the worker (true or false) produces for this run.
    const produced = await w.backend.sandbox({
      profile: profiles.find(candidate => candidate.engineId === 'python-sandbox')!, attempt: 'produz-saida', worker: 'worker-1', memoryBytes: 256 * 1024 ** 2, timeoutMs: 60_000, cpuSeconds: 10, outputBytes: 262_144,
      job: { source: aggregateSource, entrypoint: 'main', parameters: claim.spec.parameters, secrets: {}, inputs: { [other.input.id]: { schema: inputSchema, rows: vendas.map(([regiao, valor]) => typedRow(regiao, valor)) } } },
    });
    assert.equal(produced.outcome, 'ok');
    const declared = Buffer.from(produced.files![0]!.bytes);
    const commit = await w.preparer.prepare({ tenantId: A, workspaceId: WS, runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: 1, spec: claim.spec, files: [{ name: `${other.output.id}.parquet`, bytes: declared }] });
    const alien = Buffer.from('PAR1|alheio');
    const scope = { tenantId: A, workspaceId: WS, runId: claim.run.ref.id, attemptId: claim.attempt.id };
    await w.gateway.putStaged(scope, 'alheio.parquet', alien, sha(alien));
    const outputs = [{ name: `${other.output.id}.parquet`, size: declared.length, sha256: sha(declared) }, { name: 'alheio.parquet', size: alien.length, sha256: sha(alien) }];
    const manifest = buildManifest({ runId: claim.run.ref.id, attemptId: claim.attempt.id, dataset: other.output.id, snapshotId: commit.newSnapshotId, expectedSnapshotId: commit.expectedSnapshotId, metadataDigest: commit.metadataDigest, schemaDigest: schemaDigest(claim.spec.outputs[0]!.schema), outputs });
    const body = Buffer.from(JSON.stringify(manifest));
    await w.gateway.putStaged(scope, manifestName, body, sha(body));
    await assert.rejects(
      w.app.withTenant(A, session => w.runs.runs.commit(session, { subjectId: 'svc-dispatcher', workerId: 'worker-1' }, WS, claim.run.ref.id, { ...commit, validatedOutputDigest: manifest.outputDigest }, { key: commitKeyOf(claim.attempt.id), requestId: 'r' })),
      (error: unknown) => error instanceof Refusal && [error.status, error.code].join() === '403,forbidden',
    );
    assert.equal((await stateOf(w, claim.run.ref.id)).state, 'running');
    assert.equal((await snapshotsOf(w, other.output.id)).length, 0);
    assert.equal((await versionsOf(w, other.output.id)).length, 0);
  });

  test('lost answer: database confirmed and response was lost; repetition with the same key finds receipt and does not create another snapshot', { skip, timeout }, async () => {
    const s = await scenario(w, 'resposta-perdida');
    const run = await s.submit('1');
    w.faults.loseCommitResponses = 1;
    w.faults.commitCalls = 0;
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify(state.failure));
    assert.equal(w.faults.commitCalls, 2, 'the dispatcher repeated commit with the same key');
    assert.equal((await snapshotsOf(w, s.output.id)).length, 1);
    const versions = await versionsOf(w, s.output.id);
    assert.equal(versions.length, 1, 'one logical record only');
    assert.equal(state.receipt.outputs[0].snapshotId, versions[0]!.snapshot_id);
    assert.equal((await rowsOf(w, "SELECT count(*)::int AS n FROM fundacao.outbox WHERE aggregate_id = $1 AND event_type = 'dataset.snapshot_committed'", [s.output.id]))[0]!.n, 1);
    assert.equal((await rowsOf(w, "SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'run.commit' AND resource_id = $1", [run.ref.id]))[0]!.n, 1);
  });

  test('Worker killed after physical commit and before COMMIT: the reconciler finds the snapshot, completes the record and concludes with a snapshot, without further attempt', { skip, timeout }, async () => {
    const s = await scenario(w, 'morto-depois');
    const run = await s.submit('1');
    // One attempt to commit: after the first failure the worker no longer exists.
    const dying = w.dispatcherWith({ commitTries: 1 });
    w.publisher.crashAfterPublish = 1;
    await tick(w, dying);
    const stranded = await stateOf(w, run.ref.id);
    const [first] = await attemptsOf(w, run.ref.id);
    assert.deepEqual([stranded.state, stranded.receipt, first!.state], ['running', null, 'running'], 'the COMMIT of the database did not happen');
    assert.equal((await versionsOf(w, s.output.id)).length, 0, 'the logical catalog did not record');
    const physical = await snapshotsOf(w, s.output.id);
    assert.equal(physical.length, 1, 'the physical catalog has already advanced');
    assert.ok((await stagedOf(w, run.ref.id, first!.attempt_id)).length >= 2, 'the staging stays for recovery');
    // The leaase wins; the next round reconciles before creating another attempt.
    w.clock.current = new Date(w.clock.current.getTime() + 31_000);
    const report = await w.app.withTenant(A, session => w.runs.runs.reconcile(session, { requestId: 'rc' }));
    assert.deepEqual([report.recovered, report.retried, report.deferred], [1, 0, 0]);
    const state = await stateOf(w, run.ref.id);
    assert.equal(state.state, 'succeeded');
    assert.equal(state.attempt_count, 1, 'no new attempt');
    const attempts = await attemptsOf(w, run.ref.id);
    assert.deepEqual(attempts.map(a => [a.number, a.state, a.outcome]), [[1, 'succeeded', 'succeeded']]);
    assert.equal((await snapshotsOf(w, s.output.id)).length, 1, 'exactly a snapshot');
    const versions = await versionsOf(w, s.output.id);
    assert.deepEqual(versions.map(v => [v.snapshot_id, v.producer_run_id, v.attempt_id]), [[physical[0]!.summary[summaryKeys.snapshotId], run.ref.id, first!.attempt_id]]);
    assert.equal(state.receipt.attemptId, first!.attempt_id);
    const lineage = await w.app.withTenant(A, async session => unwrap(await w.catalog.getLineage(session, admin, state.receipt.lineageEventId, { requestId: 'lin' })));
    assert.deepEqual([lineage.inputs.map(ref => ref.resource.id), lineage.run.id, lineage.completeness], [[s.input.id], run.ref.id, 'complete']);
    // The live dispatcher, with the three attempts to commit, goes through the same point and recovers alone (the physical publisher is idempotent).
    const alive = await scenario(w, 'morto-depois-vivo');
    const second = await alive.submit('1');
    w.publisher.crashAfterPublish = 1;
    await tick(w);
    const recovered = await stateOf(w, second.ref.id);
    assert.deepEqual([recovered.state, recovered.attempt_count], ['succeeded', 1]);
    assert.equal((await snapshotsOf(w, alive.output.id)).length, 1);
    assert.equal((await versionsOf(w, alive.output.id)).length, 1);
  });

  test('DAT-365: another table created during execution does not drop run; narrow reading during execution drops', { skip, timeout }, async () => {
    const s = await scenario(w, 'politica-no-meio');
    const run = await s.submit('1');
    w.backend.sandbox.hook = async () => {
      const other = await w.dataset('politica-no-meio-outra');
      await w.rule('ana-read-outra', { subject: { kind: 'group', id: 'analysts' }, datasetId: other.id, operations: ['read'], columns: ['regiao'] });
    };
    await tick(w);
    assert.equal((await stateOf(w, run.ref.id)).state, 'succeeded', JSON.stringify(w.events));
    assert.equal((await versionsOf(w, s.output.id)).length, 1);

    const second = await s.submit('2');
    w.backend.sandbox.hook = async () => { await w.rule('ana-read-politica-no-meio', { subject: { kind: 'group', id: 'analysts' }, datasetId: s.input.id, operations: ['read'], columns: ['regiao'] }); };
    await tick(w);
    const state = await stateOf(w, second.ref.id);
    assert.deepEqual([state.state, state.failure.code], ['failed', 'policy_revoked']);
    assert.equal((await versionsOf(w, s.output.id)).length, 1, 'nothing new published');
  });

  test('DAT-365: another table created between two pages of the reading does not drop the run; narrow reading between two pages drops', { skip, timeout }, async () => {
    const s = await scenario(w, 'politica-na-leitura');
    const run = await s.submit('1');
    w.inputHooks.afterPage = async page => {
      if (page !== 1) return;
      const other = await w.dataset('politica-na-leitura-outra');
      await w.rule('ana-read-outra-leitura', { subject: { kind: 'group', id: 'analysts' }, datasetId: other.id, operations: ['read'], columns: ['regiao'] });
    };
    await tick(w);
    assert.equal((await stateOf(w, run.ref.id)).state, 'succeeded', JSON.stringify(w.events));
    const seen = w.backend.sandbox.seen.at(-1)!.inputs as Record<string, { rows: unknown[] }>;
    assert.equal(seen[s.input.id]!.rows.length, vendas.length, 'no line lost or repeated');

    const second = await s.submit('2');
    w.inputHooks.afterPage = async page => { if (page === 1) await w.rule('ana-read-politica-na-leitura', { subject: { kind: 'group', id: 'analysts' }, datasetId: s.input.id, operations: ['read'], columns: ['regiao'] }); };
    await tick(w);
    const state = await stateOf(w, second.ref.id);
    assert.deepEqual([state.state, state.failure.code], ['failed', 'policy_revoked']);
    delete w.inputHooks.afterPage;
  });

  test('write policy revoked before commit: commit is refused, run fails, nothing is published or stays in the setting', { skip, timeout }, async () => {
    const s = await scenario(w, 'revoga-escrita');
    const run = await s.submit('1');
    w.backend.sandbox.hook = async () => { await s.rules.revokeWrite(); };
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.equal(state.state, 'failed', JSON.stringify([state.state, w.events]));
    assert.deepEqual([state.receipt, state.failure.status, state.failure.code], [null, 403, 'policy_revoked']);
    assert.ok(w.events.some(event => event.type === 'rejected' && /^commit:/.test(event.detail ?? '')));
    assert.equal((await snapshotsOf(w, s.output.id)).length, 0);
    assert.equal((await versionsOf(w, s.output.id)).length, 0);
    const [attempt] = await attemptsOf(w, run.ref.id);
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), []);
  });

  test('another writer advanced the output dataset between admission and attempt: the base changed, the attempt fails and only the snapshot of the other', { skip, timeout }, async () => {
    const s = await scenario(w, 'base-mudou');
    const run = await s.submit('1');
    let other: Awaited<ReturnType<TableWorld['commitTo']>> | null = null;
    w.backend.sandbox.hook = async () => { other = await w.commitTo(s.output.id, { rows: [typedRow('x', 1)], schema: outputSchema, expectedSnapshotId: null }); };
    await tick(w);
    const state = await stateOf(w, run.ref.id);
    assert.deepEqual([state.state, state.receipt, state.failure.status, state.failure.code], ['failed', null, 409, 'snapshot_conflict']);
    assert.ok(w.events.some(event => event.type === 'rejected' && event.detail === 'output:base_changed'));
    const snapshots = await snapshotsOf(w, s.output.id);
    assert.deepEqual(snapshots.map(snapshot => snapshot.summary[summaryKeys.snapshotId]), [other!.snapshotId]);
    assert.deepEqual((await versionsOf(w, s.output.id)).map(v => v.snapshot_id), [other!.snapshotId]);
    const [attempt] = await attemptsOf(w, run.ref.id);
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), []);
  });

  /** After the orphan is undone the dataset is NOT stopped: with the policy back, the next run publishes on the empty basis. */
  async function nextRunPublishes(s: Awaited<ReturnType<typeof scenario>>, previousRun: string): Promise<void> {
    await s.rules.write();
    const next = await s.submit('proximo');
    await tick(w);
    const state = await stateOf(w, next.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify([state.failure, w.events.slice(-4)]));
    assert.notEqual(next.ref.id, previousRun);
    const snapshots = await snapshotsOf(w, s.output.id);
    assert.equal(snapshots.length, 1, 'exactly a snapshot: the new run');
    assert.equal(snapshots[0]!.summary[summaryKeys.runId], next.ref.id);
    assert.equal((await versionsOf(w, s.output.id)).length, 1);
  }

  const mainOf = async (datasetId: string) => (await w.backend.polaris.loadTable(tableIdentifier({ tenantId: A, workspaceId: WS, id: datasetId })))?.mainSnapshotId ?? null;
  const reconcileAfter = async (seconds = 31) => {
    w.clock.current = new Date(w.clock.current.getTime() + seconds * 1000);
    return w.app.withTenant(A, session => w.runs.runs.reconcile(session, { requestId: 'rc' }));
  };
  const auditCount = async (operation: string, runId: string) => (await rowsOf(w, 'SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = $1 AND resource_id = $2', [operation, runId]))[0]!.n as number;

  test('physical snapshot ORPHON (fall after CAS and deleted writing policy): main returns to parent by CAS, run fails with true motive and dataset does not get locked', { skip, timeout }, async () => {
    const s = await scenario(w, 'orfao');
    const run = await s.submit('1');
    const dying = w.dispatcherWith({ commitTries: 1 });
    w.publisher.crashAfterPublish = 1;
    await tick(w, dying);
    const [attempt] = await attemptsOf(w, run.ref.id);
    assert.equal((await snapshotsOf(w, s.output.id)).length, 1, 'the physical catalog advanced');
    assert.equal((await versionsOf(w, s.output.id)).length, 0, 'the logical catalog did not record');
    assert.notEqual(await mainOf(s.output.id), null);
    // The writing policy is revoked before the reconciler: to register the orphan would be to circumvent the revocation.
    await s.rules.revokeWrite();
    const report = await reconcileAfter();
    assert.deepEqual([report.refused, report.reverted, report.recovered, report.deferred, report.retried], [1, 1, 0, 0, 0]);
    const state = await stateOf(w, run.ref.id);
    assert.deepEqual([state.state, state.attempt_count, state.failure.status, state.failure.code, state.failure.details], ['failed', 1, 403, 'policy_revoked', [{ field: 'run.outputs', reason: 'denied' }]]);
    assert.deepEqual([(await snapshotsOf(w, s.output.id)).length, await mainOf(s.output.id), (await versionsOf(w, s.output.id)).length], [0, null, 0], 'the main returned to the father (here, the empty table) and the orphan left');
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), [], 'staging discarded after reversal');
    assert.equal(await auditCount('run.commit_reverted', run.ref.id), 1);
    assert.equal(await auditCount('run.commit_recover_refused', run.ref.id), 1);
    await nextRunPublishes(s, run.ref.id);
  });

  test('orphan with cancellation order: cancellation wins and main also returns to the parent; dataset is not locked', { skip, timeout }, async () => {
    const s = await scenario(w, 'orfao-cancela');
    const run = await s.submit('1');
    const dying = w.dispatcherWith({ commitTries: 1 });
    w.publisher.crashAfterPublish = 1;
    await tick(w, dying);
    assert.equal((await snapshotsOf(w, s.output.id)).length, 1);
    const ana = { principal: { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human' as const, groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } };
    const current = must(await w.app.withTenant(A, session => w.runs.runs.getRun(session, ana, run.ref.id, { requestId: 'r' })));
    must(await w.app.withTenant(A, session => w.runs.runs.cancel(session, ana, run.ref.id, { reason: 'user', expectedRevision: current.revision }, { key: 'cancel-orfao', ifMatch: current.revision, requestId: 'r' })));
    const report = await reconcileAfter();
    assert.deepEqual([report.canceled, report.reverted, report.recovered, report.deferred], [1, 1, 0, 0]);
    assert.equal((await stateOf(w, run.ref.id)).state, 'canceled');
    assert.deepEqual([(await snapshotsOf(w, s.output.id)).length, await mainOf(s.output.id)], [0, null]);
    await nextRunPublishes(s, run.ref.id);
  });

  test('ambiguous commit: the commit\'s attempt 1 made the CAS and lost the COMMIT, the 2 is refused; the dispatcher does not erase the manifesto or finalizes and the reconciler undoes the orphan', { skip, timeout }, async () => {
    const s = await scenario(w, 'orfao-ambiguo');
    const run = await s.submit('1');
    w.publisher.crashAfterPublish = 1;
    // Between the first attempt (CAS made, COMMIT lost) and the second, the writing policy is revoked: the second is definitively refused.
    w.publisher.afterCrash = async () => { await s.rules.revokeWrite(); };
    try {
      await tick(w);
    } finally {
      delete w.publisher.afterCrash;
    }
    const [attempt] = await attemptsOf(w, run.ref.id);
    assert.equal((await stateOf(w, run.ref.id)).state, 'running', 'the dispatcher NOT finished the run: the first attempt may have published');
    assert.ok(!w.events.some(event => event.type === 'finished'), JSON.stringify(w.events));
    assert.ok((await stagedOf(w, run.ref.id, attempt!.attempt_id)).length >= 2, 'the manifesto and file stayed for the reconciler');
    assert.equal((await snapshotsOf(w, s.output.id)).length, 1);
    const report = await reconcileAfter();
    assert.deepEqual([report.refused, report.reverted, report.deferred], [1, 1, 0]);
    const state = await stateOf(w, run.ref.id);
    assert.deepEqual([state.state, state.failure.status, state.failure.code], ['failed', 403, 'policy_revoked']);
    assert.deepEqual([(await snapshotsOf(w, s.output.id)).length, await mainOf(s.output.id)], [0, null]);
    assert.deepEqual(await stagedOf(w, run.ref.id, attempt!.attempt_id), []);
    await nextRunPublishes(s, run.ref.id);
  });

}
