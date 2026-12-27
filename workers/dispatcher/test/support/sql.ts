// Point-to-point scenarios of CONSULTA SQL (DAT-39, SEC-02), written once and executed in two modes, such as those of the tables:
//   - Fake (test/pg/sql.test.ts, PC): S3 and Polaris in process and a lie DuckDB that performs the query of scenarios on the inputs that RECEBEU;
//   - real (test/integration/sql.test.ts, armazenamento.yml only): the real duckdb_worker.py with the lock DuckDB wheel, the real PyIceberg and the real SeaweedFS.
// What is shown here is CAMINHO: the server reads entries with the Main policy (columns and lines) before the engine, the engine returns the result, commits it to the
// same transaction, and GET /v1/results reads only to those who requested the run. The isolation of DuckDB (ATTACH, INSTALL, file, network, memory) is proven in the container
// Truth in test/docker/duckdb.test.ts and in the worker in workers/python/test_duckdb_worker.py.
//   1. SEC-02: prohibited column and prohibited line neither reach the engine, do not enter the count, sum or result; another subject with other access sees another result
//   2. The same query in the same snapshot gives the same result (even digest)
//   3. query that references the forbidden column fails (the column does not exist for the engine) and leaves no result
//   4. revocation while reading the entries: the next page is denied, the engine or wheel, nothing is recorded
//   5. Delegated service (a Tess) with less access: the entry and result are valid by INTERSECTION with the owner; delegate revoked after admission = denied entry
//   6. Query profile (SQL-24): the profile per operator that the engine measured gets run, out of result and digest, and only those who ordered run read it
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { isValid, Refusal } from '../../../../platform/contracts-ts/src/index.ts';
import type { QueryProfile } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { createQueryHistoryService } from '../../../../platform/queryhistory/src/index.ts';
import { Denied, registerRowFilter, unwrap } from '../../../../platform/catalog/src/index.ts';
import type { ResultPage, TypedValue } from '../../../../platform/contracts-ts/src/generated/types.ts';
import { grantMembership, revokeMembership } from '../../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../../platform/policy/src/index.ts';
import { createQueriesService } from '../../../../platform/queries/src/index.ts';
import { adminContext } from '../../../../platform/runs/src/testing.ts';
import { identityOf } from '../../../../platform/runs/test/pg/world.ts';
import { A, WS, buildTableWorld, countBySql, groupBySql } from './tabelas.ts';
import type { Backend, TableWorld } from './tabelas.ts';
import type { ScenarioOptions } from './cenarios.ts';

const MiB = 1024 ** 2;
const str = (value: string): TypedValue => ({ type: 'string', value });
const int = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
const table: Array<[string, number, string]> = [['sul', 10, 's-1'], ['norte', 5, 's-2'], ['sul', 7, 's-3'], ['leste', 1, 's-4'], ['norte', 2, 's-5']];
const schema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string' as const, nullable: false }, { name: 'valor', type: 'integer' as const, nullable: false }, { name: 'segredo', type: 'string' as const, nullable: false }] };
const installer = adminContext(A, WS).actor;
const ana = () => identityOf(A, 'ana');
const rita = () => identityOf(A, 'rita', { groups: ['chefes'] });
const rowsOf = async (w: TableWorld, sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.runs.testDb.admin.query(sql, values)).rows;
const tick = async (w: TableWorld): Promise<void> => {
  await w.dispatcher.tick();
  await w.dispatcher.idle();
};
const cells = (page: ResultPage): string[][] => page.rows.map(row => row.map(cell => String(cell.value)));

export function defineSqlScenarios(options: ScenarioOptions): void {
  const timeout = options.timeout ?? 180_000;
  const skip = options.skip ?? false;
  let w: TableWorld;
  let backend: Backend;
  before(async () => {
    if (skip) return;
    backend = await options.build();
    w = await buildTableWorld(backend);
    // Rita from the scenarios is from `chefes` group in SERVIDOR, not only in the token: since #103 (DAT-101) the dispatcher rereads the groups of the Main in membership with
    // each execution transaction (executionIdentity with refreshPrincipal), and the world of runs sows it in `analysts`.
    await w.app.withTenant(A, s => grantMembership(s, { actor: installer, requestId: 'seed' }, { workspaceId: WS, subjectId: 'rita', subjectKind: 'human', groups: ['chefes'] }));
  }, { timeout });
  after(async () => { if (w) await w.close(); });

  const queries = () => createQueriesService({ runs: w.runs.runs, catalog: w.catalog, policy: { versionKey: w.runs.policyKey, now: () => w.clock.current }, now: () => w.clock.current });

  /** Dataset `vendas` with the five lines, `ana` rules (rules and value, without the east region) and `rita` (all), and the query saves. */
  async function setup(name: string) {
    w.backend.sandbox.next.length = 0;
    w.backend.sandbox.seen.length = 0;
    delete w.backend.sandbox.hook;
    delete w.inputHooks.afterPage;
    w.events.length = 0;
    const input = await w.dataset(`${name}-vendas`, { schema, rows: table.map(([regiao, valor, segredo]) => [str(regiao), int(valor), str(segredo)]) });
    const noEast = (await w.app.withTenant(A, s => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'regiao', operator: 'not_in', values: [str('leste')] }))).digest;
    const grant = (policyId: string, group: string, columns: string[], rowFilterDigest: string | null, expired = false) => w.app.withTenant(A, s => publishPolicy(s, { actor: installer, requestId: 'seed' }, {
      policyId, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind: 'dataset', id: input.id }, operations: ['read'], allowedColumns: columns, rowFilterDigest,
      ...(expired ? { expiresAt: new Date(Date.now() - 60_000) } : {}),
    }));
    await grant(`ana-${name}`, 'analysts', ['regiao', 'valor'], noEast);
    await grant(`rita-${name}`, 'chefes', ['regiao', 'valor', 'segredo'], null);
    for (const group of ['analysts', 'chefes']) {
      await w.app.withTenant(A, s => publishPolicy(s, { actor: installer, requestId: 'seed' }, { policyId: `${group}-queries-${name}`, workspaceId: WS, subject: { kind: 'group', id: group }, resource: { kind: 'query' }, operations: ['create', 'read', 'execute'] }));
    }
    const save = (queryId: string, sql: string) => w.app.withTenant(A, async s => unwrap(await queries().save(s, ana(), {
      queryId, sql, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: input.id, version: 'current' }],
    }, `save-${queryId}`, { requestId: 'req-save' })));
    const grouped = await save(`${name}-grupo`, groupBySql(input.id));
    const run = async (who: ReturnType<typeof ana>, query: { ref: typeof grouped.ref }, key: string, extra: { use_cached_result?: boolean } = {}) => {
      const outcome = await w.app.withTenant(A, s => queries().run(s, who, {
        query: query.ref, parameters: {}, inputs: [input.snapshot!], budget: { cpuMillis: 20_000, memoryBytes: 256 * MiB, timeoutSeconds: 60, inputBytes: 1024, outputBytes: 262_144, egressHosts: [], maxCalls: 0 }, ...extra,
      }, key, { requestId: `req-${key}` }));
      assert.ok(outcome.ok, outcome.ok ? '' : `${outcome.refusal.status} ${outcome.refusal.code}`);
      return outcome.value.run;
    };
    const stateOf = async (runId: string) => (await rowsOf(w, 'SELECT state, receipt, failure FROM fundacao.runs WHERE run_id = $1', [runId]))[0]!;
    const read = (who: ReturnType<typeof ana>, runId: string) => w.app.withTenant(A, async s => unwrap(await w.catalog.readResult(s, who, runId, {}, { requestId: 'req-read' })));
    const readRefusal = async (who: ReturnType<typeof ana>, runId: string): Promise<number> => w.app.withTenant(who.principal.tenantId, async s => {
      const result = await w.catalog.readResult(s, who, runId, {}, { requestId: 'req-read' });
      assert.ok(result instanceof Denied);
      return result.refusal.status;
    });
    return { input, grouped, save, run, stateOf, read, readRefusal, revokeAna: () => grant(`ana-${name}`, 'analysts', ['regiao', 'valor'], noEast, true) };
  }

  test('SEC-02: column and line prohibited nor reach the engine, do not enter the count or the sum, and each subject sees the result of the access itself', { skip, timeout }, async () => {
    const s = await setup('sec02');
    const anas = await s.run(ana(), s.grouped, 'sec02-ana');
    await tick(w);
    const state = await s.stateOf(anas.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify([state.failure, w.events]));
    // The engine received only the allowed columns and only the allowed lines: the server read the page-by-page entries with Ana policy.
    const seen = w.backend.sandbox.seen.at(-1)!;
    const received = (seen.inputs as Record<string, { schema: { columns: Array<{ name: string }> }; rows: Array<Array<{ value: unknown }>> }>)[s.input.id]!;
    assert.deepEqual(received.schema.columns.map(column => column.name), ['regiao', 'valor']);
    assert.equal(received.rows.length, 4);
    const delivered = JSON.stringify(received);
    for (const hidden of ['leste', 's-1', 's-2', 's-3', 's-4', 's-5', 'segredo']) assert.ok(!delivered.includes(hidden), `reached the engine: ${hidden}`);
    // Ana's result: no east in count or sum.
    const page = await s.read(ana(), anas.ref.id);
    assert.deepEqual(page.schema.columns.map(column => column.name), ['regiao', 'n', 'total']);
    assert.deepEqual(cells(page), [['norte', '2', '7'], ['sul', '2', '17']]);
    assert.equal(page.run.id, anas.ref.id);
    // Rita has another access (all): the same saved consultation gives her another result, which includes east.
    const ritas = await s.run(rita(), s.grouped, 'sec02-rita');
    await tick(w);
    assert.equal((await s.stateOf(ritas.ref.id)).state, 'succeeded');
    const seenRita = (w.backend.sandbox.seen.at(-1)!.inputs as Record<string, { schema: { columns: Array<{ name: string }> }; rows: unknown[] }>)[s.input.id]!;
    assert.deepEqual(seenRita.schema.columns.map(column => column.name), ['regiao', 'valor', 'segredo']);
    assert.equal(seenRita.rows.length, 5);
    assert.deepEqual(cells(await s.read(rita(), ritas.ref.id)), [['leste', '1', '1'], ['norte', '2', '7'], ['sul', '2', '17']]);
    // Every result is just from the one who ordered the run.
    assert.equal(await s.readRefusal(ana(), ritas.ref.id), 404);
    assert.equal(await s.readRefusal(rita(), anas.ref.id), 404);
    assert.equal(await s.readRefusal(identityOf('tenant-b', 'ana'), anas.ref.id), 404);
    // The result is recorded in the commit transaction: a run record, connected to the input, with the commit audit.
    assert.equal((await rowsOf(w, 'SELECT count(*)::int AS n FROM dados.results WHERE result_id = ANY($1)', [[anas.ref.id, ritas.ref.id]]))[0]!.n, 2);
    assert.ok(w.events.some(event => event.type === 'committed' && event.runId === anas.ref.id));
    assert.equal((await rowsOf(w, "SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'catalog.result.store' AND resource_id = $1", [anas.ref.id]))[0]!.n, 1);
  });

  test('Query profile (SQL-24): the profile that the engine measured gets run, out of result and digest, and only those who ordered run read it', { skip, timeout }, async () => {
    const s = await setup('perfil');
    const first = await s.run(ana(), s.grouped, 'perfil-1');
    await tick(w);
    // The second run goes to the engine again (without the result cache), to measure again.
    const second = await s.run(ana(), s.grouped, 'perfil-2', { use_cached_result: false });
    await tick(w);
    const [a, b] = [await s.stateOf(first.ref.id), await s.stateOf(second.ref.id)];
    assert.deepEqual([a.state, b.state], ['succeeded', 'succeeded'], JSON.stringify([a.failure, b.failure]));
    assert.ok(a.receipt && b.receipt, 'the two executions passed the engine (no came from the cache)');
    assert.deepEqual(a.receipt.outputChecksums, b.receipt.outputChecksums, 'profile (measured times) does not enter the output digest');
    assert.deepEqual(cells(await s.read(ana(), first.ref.id)), [['norte', '2', '7'], ['sul', '2', '17']]);
    const stored = await rowsOf(w, 'SELECT run_id, attempt_id, profile FROM fundacao.run_profiles WHERE run_id = ANY($1)', [[first.ref.id, second.ref.id]]);
    assert.deepEqual(stored.map(row => row.run_id).sort(), [first.ref.id, second.ref.id].sort());
    const profile = stored.find(row => row.run_id === first.ref.id)!.profile as QueryProfile;
    assert.ok(isValid('QueryProfile', profile));
    assert.deepEqual([profile.runId, profile.rowsReturned], [first.ref.id, 2]);
    const scan = profile.operators.find(operator => operator.name === 'SEQ_SCAN' && operator.details.some(detail => detail.key === 'Table' && detail.value.includes(s.input.id)));
    assert.equal(scan?.rowsScanned, 4, 'the scan read only the lines that Ana\'s policy allowed to reach the engine');
    for (const hidden of ['leste', 'segredo', 's-1']) assert.ok(!JSON.stringify(profile).includes(hidden), `no perfil: ${hidden}`);
    // By Query History: Ana reads her own profile; Rita (reads the query) and another tenant receive 404.
    const history = createQueryHistoryService({ runs: w.runs.runs, queries: queries(), cursorKey: randomBytes(32) });
    const read = (who: ReturnType<typeof ana>, runId: string) => w.app.withTenant(who.principal.tenantId, session => history.profile(session, who, runId, { requestId: 'req-profile' }));
    assert.deepEqual(await read(ana(), first.ref.id), profile);
    await assert.rejects(read(rita(), first.ref.id), (error: Refusal) => error.status === 404);
    await assert.rejects(read(identityOf('tenant-b', 'ana'), first.ref.id), (error: Refusal) => error.status === 404);
  });

  test('the same query in the same snapshot gives exactly the same result (even digest)', { skip, timeout }, async () => {
    const s = await setup('deterministico');
    const first = await s.run(ana(), s.grouped, 'det-1');
    await tick(w);
    // The second run goes to the engine again (without the result cache of #109, DAT-92): what proves is the engine give the same digest, not the cache return the same run.
    const second = await s.run(ana(), s.grouped, 'det-2', { use_cached_result: false });
    await tick(w);
    const [a, b] = [await s.stateOf(first.ref.id), await s.stateOf(second.ref.id)];
    assert.deepEqual([a.state, b.state], ['succeeded', 'succeeded']);
    assert.ok(a.receipt && b.receipt, 'the two executions passed the engine (no came from the cache)');
    assert.equal(a.receipt.outputChecksums.length, 1);
    assert.deepEqual(a.receipt.outputChecksums, b.receipt.outputChecksums);
    assert.deepEqual(cells(await s.read(ana(), first.ref.id)), cells(await s.read(ana(), second.ref.id)));
    assert.notEqual(first.ref.id, second.ref.id);
  });

  test('query using the forbidden column fails (it does not exist for engine) and leaves no result', { skip, timeout }, async () => {
    const s = await setup('proibida');
    const spy = await s.save('proibida-segredo', `SELECT segredo FROM "${s.input.id}"`);
    const filter = await s.save('proibida-filtro', `SELECT regiao FROM "${s.input.id}" WHERE segredo = 's-1'`);
    for (const [query, key] of [[spy, 'p-1'], [filter, 'p-2']] as const) {
      const run = await s.run(ana(), query, key);
      await tick(w);
      const state = await s.stateOf(run.ref.id);
      assert.equal(state.state, 'failed', key);
      assert.equal(state.failure.status, 422);
      // The engine's motive reaches the Run Problem (DAT-55), without changing the code.
      assert.deepEqual([state.failure.code, state.failure.errorClass, typeof state.failure.message], ['invalid_schema', 'binder', 'string']);
      assert.equal((await rowsOf(w, 'SELECT count(*)::int AS n FROM dados.results WHERE result_id = $1', [run.ref.id]))[0]!.n, 0);
      // Neither of the two queries saw the column value: it was never delivered to the engine.
      assert.ok(!JSON.stringify(w.backend.sandbox.seen.at(-1)!.inputs).includes('s-1'));
    }
  });

  test('revocation during reading of entries: the following page is denied, the engine is not running and nothing is recorded (SEC-03)', { skip, timeout }, async () => {
    const s = await setup('revogada');
    const run = await s.run(ana(), s.grouped, 'rev-1');
    let revoked = false;
    w.inputHooks.afterPage = async page => {
      if (page === 1 && !revoked) {
        revoked = true;
        await s.revokeAna();
      }
    };
    await tick(w);
    const state = await s.stateOf(run.ref.id);
    assert.equal(state.state, 'failed');
    assert.deepEqual([state.failure.status, state.failure.code], [403, 'policy_revoked']);
    assert.equal(w.backend.sandbox.seen.length, 0, 'The engine shouldn\'t have run');
    assert.equal((await rowsOf(w, 'SELECT count(*)::int AS n FROM dados.results WHERE result_id = $1', [run.ref.id]))[0]!.n, 0);
  });

  test('delegate service with minor access: entry and result are worth the intersection with the owner; delegate revoked after admission denies entry', { skip, timeout }, async () => {
    const s = await setup('delegado');
    // The Tess service account can read the region (without value) and run queries; the owner (ana) reads region and value without the east region.
    const tess = { subjectId: 'svc-tess', groups: ['tess'] };
    await w.app.withTenant(A, async session => {
      await grantMembership(session, { actor: installer, requestId: 'seed' }, { workspaceId: WS, subjectId: tess.subjectId, subjectKind: 'service', groups: tess.groups });
      await publishPolicy(session, { actor: installer, requestId: 'seed' }, { policyId: 'tess-queries-delegado', workspaceId: WS, subject: { kind: 'group', id: 'tess' }, resource: { kind: 'query' }, operations: ['read', 'execute'] });
      await publishPolicy(session, { actor: installer, requestId: 'seed' }, { policyId: 'tess-read-delegado', workspaceId: WS, subject: { kind: 'group', id: 'tess' }, resource: { kind: 'dataset', id: s.input.id }, operations: ['read'], allowedColumns: ['regiao'] });
    });
    const delegated = { ...identityOf(A, 'ana', { delegate: tess.subjectId }), delegate: tess };
    const counting = await s.save('delegado-conta', countBySql(s.input.id));

    // With the delegation, the engine receives only the column that the two see (region) and only the lines that the owner sees (without east).
    const accepted = await s.run(delegated, counting, 'deleg-1');
    await tick(w);
    const state = await s.stateOf(accepted.ref.id);
    assert.equal(state.state, 'succeeded', JSON.stringify([state.failure, w.events]));
    const received = (w.backend.sandbox.seen.at(-1)!.inputs as Record<string, { schema: { columns: Array<{ name: string }> }; rows: unknown[] }>)[s.input.id]!;
    assert.deepEqual(received.schema.columns.map(column => column.name), ['regiao']);
    assert.equal(received.rows.length, 4);
    assert.ok(!JSON.stringify(received).includes('leste') && !JSON.stringify(received).includes('"10"'), 'value and east did not reach the engine');
    // The result respects the intersection: read by the owner (without delegation) and by the delegate himself, and only by them.
    assert.deepEqual(cells(await s.read(ana(), accepted.ref.id)), [['norte', '2'], ['sul', '2']]);
    assert.deepEqual(cells(await s.read(delegated, accepted.ref.id)), [['norte', '2'], ['sul', '2']]);
    assert.equal(await s.readRefusal(rita(), accepted.ref.id), 404);

    // Query that uses the column that the delegate does not see fails, although the owner sees it: the delegation does NOT fall for the entire access of the owner.
    const grouped = await s.run(delegated, s.grouped, 'deleg-2');
    await tick(w);
    const failed = await s.stateOf(grouped.ref.id);
    assert.deepEqual([failed.state, failed.failure.status], ['failed', 422]);
    const seenGrouped = w.backend.sandbox.seen.at(-1)!.inputs as Record<string, { schema: { columns: Array<{ name: string }> } }>;
    assert.deepEqual(seenGrouped[s.input.id]!.schema.columns.map(column => column.name), ['regiao']);
    assert.equal((await rowsOf(w, 'SELECT count(*)::int AS n FROM dados.results WHERE result_id = $1', [grouped.ref.id]))[0]!.n, 0);

    // Delegate revoked after admission and before execution: entry is denied (never full access of the owner) and the engine does not run.
    // Without the result cache (#109, DAT-92): the same query has already rotated in deleg-1 and would be served on admission before revocation; here it proves execution.
    const late = await s.run(delegated, counting, 'deleg-3', { use_cached_result: false });
    const before = w.backend.sandbox.seen.length;
    await w.app.withTenant(A, session => revokeMembership(session, { actor: installer, requestId: 'revoga' }, { workspaceId: WS, subjectId: tess.subjectId }));
    await tick(w);
    const denied = await s.stateOf(late.ref.id);
    assert.deepEqual([denied.state, denied.failure.status, denied.failure.code], ['failed', 403, 'policy_revoked']);
    assert.equal(w.backend.sandbox.seen.length, before, 'The engine shouldn\'t have run');
  });
}
