// Release gate (pilot test, find 8): the unique spreadsheet of the collection becomes a table by type in a ETL pipeline. PostgreSQL and real services;
// only physical publication and worker are double (the physical proof of SQL and Parquet decimal is in test/docker/declarative.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService, unwrap } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { Refusal } from '@datacube/contracts-ts';
import type { DeclarativePipelineRequest, DeclarativeSource, LogicalSchema } from '@datacube/contracts-ts';
import { createRunsService, executionIdentity } from '@datacube/runs';
import { adminContext, seedPythonEngine, testBudget } from '@datacube/runs/testing';
import { identityOf } from '../../../runs/test/pg/world.ts';
import { createPipelinesService } from '../../src/index.ts';
const A = 'tenant-a', WS = 'ws-1', c = { requestId: 'portao-acervo' }, D = `sha256:${'1'.repeat(64)}`;
const acervo: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'numero_registro', type: 'string', nullable: false }, { name: 'tipo', type: 'string', nullable: true }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true }] };
const porTipo: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'numero_registro', type: 'string', nullable: false }, { name: 'peso_kg', type: 'decimal', precision: 18, scale: 1, nullable: true }] };
const refused = (pattern: RegExp) => (e: unknown) => e instanceof Refusal && e.status === 422 && pattern.test(e.extras?.message ?? '');

test('collection spreadsheet divided by type: short, two and three-part, decimal name, and the real reason for each failure', async () => {
  const db = await createTestDb();
  try {
    const app = db.openApp(2), who = identityOf(A, 'ana');
    const admin = adminContext(A, WS), policy = { versionKey: randomBytes(32) };
    const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher() });
    const runs = createRunsService({ policy, outputs: { head: (s, ws, id) => catalog.datasetHead(s, ws, id) }, publisher: {
      async publish(s, input) {
        const identity = await executionIdentity(s, input.run.spec.principal, { refreshPrincipal: true }); assert.ok(identity);
        const output = input.run.spec.outputs[0]!;
        const receipt = unwrap(await catalog.commitSnapshot(s, identity, { commit: input.commit, operation: 'replace_snapshot', schema: output.schema, format: 'iceberg', physicalBinding: { ...output.resource, kind: 'iceberg-binding', version: '1' } }, c));
        return { outputs: receipt.outputs, outputChecksums: receipt.outputChecksums };
      },
    } });
    const pipes = createPipelinesService({ catalog, runs, policy }).declarative;
    const run = <T>(fn: Parameters<typeof app.withTenant<T>>[1]) => app.withTenant(A, fn);
    const worker = { subjectId: 'dispatcher', workerId: 'proof' };
    const runtime = await run(async s => {
      await grantMembership(s, admin, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] });
      for (const kind of ['pipeline', 'runtime', 'schema', 'catalog', 'run', 'compute_pool']) await publishPolicy(s, admin, { workspaceId: WS, policyId: `allow-${kind}`, subject: { kind: 'group', id: 'analysts' }, resource: { kind }, operations: ['create', 'read', 'write', 'delete', 'execute', 'cancel', 'replace_snapshot'] });
      await publishPolicy(s, admin, { workspaceId: WS, policyId: 'allow-dataset', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete', 'replace_snapshot'], allowedColumns: ['numero_registro', 'tipo', 'peso_kg'] });
      await catalog.ensureDefaultNamespaces(s, WS, { principal: who.principal, requestId: c.requestId });
      return (await seedPythonEngine(s, admin, WS)).runtime;
    });
    /** One step from the coordinator and, if there is run, the fake worker: `result` is what the runner would return; runner error = dead end run. */
    const step = async (id: string, pipelineId: string, result: Record<string, unknown> = { rowsWritten: 1 }) => {
      await run(s => pipes.reconcile(s, WS, id, c));
      const claim = await run(s => runs.claim(s, worker, c));
      if (claim) {
        await run(s => runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
        await run(s => pipes.observeResult(s, WS, claim.run.ref.id, claim.attempt.id, result));
        const output = claim.spec.outputs[0]!;
        if ('error' in result) await run(s => runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, outcome: 'user_error', reason: 'missing_output' }, c));
        else await run(s => runs.commit(s, worker, WS, claim.run.ref.id, { dataset: output.resource, expectedSnapshotId: output.expectedSnapshot, newSnapshotId: `snap-${claim.attempt.id}`, metadataDigest: D, runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${claim.attempt.id}`, validatedOutputDigest: D }, { key: `commit-${claim.attempt.id}`, requestId: c.requestId }));
        await run(s => pipes.reconcile(s, WS, id, c, false));
      }
      return run(s => pipes.getUpdate(s, who, pipelineId, id, c));
    };
    const complete = async (id: string, pipelineId: string) => {
      for (let n = 0; n < 16; n++) { const current = await step(id, pipelineId); if (current.state !== 'running') return current; }
      assert.fail('o pipeline não terminou');
    };
    const base = { catalog: 'workspace', schema: 'default', mode: 'triggered', dialect: 'sqlite', runtime, budget: testBudget } as const;

    // The single spreadsheet (the file load is another service; here the table is born from a pipeline with the same schema).
    const origem = await run(s => pipes.create(s, who, { ...base, name: 'Carga do acervo', sources: [{ name: 'fes_acervo', sql: "SELECT 'FES-OBJ-0001' AS numero_registro, 'Objeto museológico' AS tipo, 0.5 AS peso_kg", dependsOn: [], inputs: [], outputSchema: acervo }] }, 'origem', c));
    const carga = await run(s => pipes.start(s, who, origem.id, { fullRefresh: true }, origem.revision, 'carga', c));
    const carregada = await complete(carga.id, origem.id);
    assert.equal(carregada.state, 'completed', carregada.failureMessage ?? carregada.failureCode ?? '');
    const snapshot = carregada.nodes[0]!.snapshot!;
    const input = [{ alias: 'fes_acervo', snapshot, followLatest: true }];

    // One table per type: name of three parts, short and two parts; a fifth file reads another file of the pipeline by full name.
    const file = (name: string, sql: string, extra: Partial<DeclarativeSource> = {}): DeclarativeSource => ({ name, sql, dependsOn: [], inputs: input, outputSchema: porTipo, ...extra });
    const sources = [
      file('fes_fotografias', "SELECT numero_registro, peso_kg FROM workspace.default.fes_acervo WHERE tipo = 'Fotografia'"),
      file('fes_plantas', "SELECT numero_registro, peso_kg FROM fes_acervo WHERE tipo = 'Planta'"),
      file('fes_documentos', "SELECT numero_registro, peso_kg FROM default.fes_acervo WHERE tipo = 'Documento'"),
      file('fes_objetos', "SELECT numero_registro, ROUND(peso_kg, 1) AS peso_kg FROM workspace.default.fes_acervo WHERE tipo = 'Objeto museológico'"),
      file('fes_pesados', 'SELECT numero_registro, peso_kg FROM workspace.default.fes_objetos WHERE peso_kg > 1', { inputs: [], dependsOn: ['fes_objetos'] }),
    ];
    const divisao: DeclarativePipelineRequest = { ...base, name: 'fes_acervo_por_tipo', sources };

    // Refuse the recording, with the phrase that the screen shows.
    const typed = { ...divisao, sources: [file('fes_objetos', sources[3]!.sql!.replace('ROUND(peso_kg, 1)', 'peso_kg'), { outputSchema: { ...porTipo, columns: [porTipo.columns[0]!, { name: 'peso_kg', type: 'string', nullable: true }] } })] };
    await assert.rejects(run(s => pipes.create(s, who, typed, 'tipo-errado', c)), refused(/fes_objetos\.sql: column peso_kg comes from fes_acervo\.peso_kg \(decimal\(18,1\)\), but is declared string\./));
    await assert.rejects(run(s => pipes.create(s, who, { ...divisao, sources: [file('fes_x', 'SELECT numero_registro, peso_kg FROM workspace.default.fes_unidades')] }, 'fora', c)), refused(/fes_x\.sql reads workspace\.default\.fes_unidades, which is not one of its inputs/));
    await assert.rejects(run(s => pipes.create(s, who, { ...divisao, sources: [file('fes_x', 'SELECT numero_registro, peso_kg FROM workspace.default.fes_acervo'), file('fes_y', 'SELECT numero_registro, peso_kg FROM workspace.default.fes_x', { inputs: [] })] }, 'sem-dep', c)), refused(/fes_y\.sql reads workspace\.default\.fes_x, which another file of this pipeline creates, but does not list it as a dependency/));

    const p = await run(s => pipes.create(s, who, divisao, 'divisao', c));
    const u = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'dividir', c));
    const done = await complete(u.id, p.id);
    assert.equal(done.state, 'completed', done.failureMessage ?? done.failureCode ?? '');
    assert.deepEqual(done.nodes.map(n => n.state), ['completed', 'completed', 'completed', 'completed', 'completed']);
    const names = unwrap(await run(s => catalog.listTables(s, who, 'workspace', 'default', {}, c))).items.map(t => t.name).sort();
    assert.deepEqual(names, ['fes_acervo', 'fes_documentos', 'fes_fotografias', 'fes_objetos', 'fes_pesados', 'fes_plantas']);
    // The saved text continues as the person wrote (only the person performing changes the alias-qualified name).
    assert.equal((await run(s => pipes.get(s, who, p.id, c))).definition.sources[0]!.sql, sources[0]!.sql);

    // Change only the type of a table column already created is worth; changing column names is refused with motive.
    const atual = await run(s => pipes.get(s, who, p.id, c));
    await assert.rejects(run(s => pipes.edit(s, who, p.id, { ...divisao, sources: [file('fes_fotografias', 'SELECT numero_registro FROM fes_acervo', { outputSchema: { ...porTipo, columns: [porTipo.columns[0]!] } }), ...sources.slice(1)] }, atual.revision, 'renomear', c)),
      refused(/Table workspace\.default\.fes_fotografias was already created with columns \(numero_registro, peso_kg\)/));

    // The runner refused (SQL or type): the run failed out of time and the update shows his motive, not "invalid_schema".
    const motivo = 'Column peso_kg of table fes_fotografias is declared decimal(18,1), but the query returns more than 1 decimal places. Use ROUND(..., 1).';
    const falha = await run(s => pipes.start(s, who, p.id, { fullRefresh: true }, p.revision, 'falha', c));
    let current = await step(falha.id, p.id, { error: motivo });
    for (let n = 0; n < 4 && current.state === 'running'; n++) current = await step(falha.id, p.id);
    assert.equal(current.state, 'failed');
    assert.equal(current.failureMessage, motivo);
    assert.equal(current.failureCode, 'invalid_schema');
  } finally { await db.drop(); }
});
