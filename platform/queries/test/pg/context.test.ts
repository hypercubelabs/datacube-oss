// Integrity of SQL destination: versions, defaults, replay and restoration do not change the dataset of a relative name.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Denied, ensureWorkspaceHome, unwrap} from '@datacube/catalog';
import {digest, Refusal} from '@datacube/contracts-ts';
import type {SqlContext, ExecutionSpec} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext, testBudget} from '@datacube/runs/testing';
import {getArtifactByDigest} from '@datacube/runs';
import {readWorkspaceSettings, writeWorkspaceSettings} from '../../../settings/src/service.ts';
import {normalizeRequest} from '../../src/model.ts';
import {A, B, WS, buildWorld, ctx, identityOf, ordersSchema} from './world.ts';

test('context versioned: homonymous names, default vs {}, later default, submit/replay and restore keep the authorised destination', async () => {
  const w = await buildWorld(), ana = identityOf(A, 'ana'), admin = identityOf(A, 'admin', {groups: ['admins']});
  try {
    const first = await w.dataset(A, 'ContextA', ordersSchema), second = await w.dataset(A, 'ContextB', ordersSchema);
    await w.allow(A, [first, second].map(item => ({id: item.id, columns: ['id', 'region', 'amount']})));
    await w.app.withTenant(A, async s => {
      await ensureWorkspaceHome(s, WS, {subjectId: 'ana', email: 'ana@example.invalid'}, {principal: adminContext(A, WS).actor, requestId: ctx.requestId});
      for (const kind of ['catalog', 'schema']) await publishPolicy(s, adminContext(A, WS), {policyId: 'context-admin-' + kind, workspaceId: WS, subject: {kind: 'group', id: 'admins'}, resource: {kind}, operations: ['create', 'read', 'write', 'use_catalog', 'use_schema', 'create_schema']});
      for (const [name, dataset] of [['context_a', first], ['context_b', second]] as const) {
        unwrap(await w.catalog.createCatalog(s, admin, {name}, name, ctx));
        unwrap(await w.catalog.createSchema(s, admin, name, {name: 'default'}, name + '-schema', ctx));
        await w.catalog.registerTable(s, WS, {catalog: name, schema: 'default', table: 'orders', datasetId: dataset.id, createdBy: 'admin', now: w.clock.current, ownershipActor: admin.principal});
      }
    });
    let settingsKey = 0;
    const setDefault = (catalog: string) => w.app.withTenant(A, async s => {
      const {workspaceId, revision, updatedAt, ...settings} = await readWorkspaceSettings(s, WS);
      await writeWorkspaceSettings(s, WS, 'ana', {...settings, defaultCatalog: catalog}, revision, 'context-default-' + ++settingsKey);
    });
    const request = {queryId: 'namespace-query', sql: 'SELECT id FROM orders; SELECT id FROM orders WHERE id > 0', dialect: 'duckdb', parameters: null};
    const contextA = {catalog: 'context_a', schema: 'default'}, contextB = {catalog: 'context_b', schema: 'default'};
    const v1 = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, {...request, context: contextA}, 'context-v1', ctx)));
    await setDefault('context_b');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.get(s, ana, request.queryId, null, ctx))).context, contextA);
    const run = (key: string, context?: SqlContext) => w.app.withTenant(A, s => w.queries.run(s, ana, {query: v1.ref, parameters: {}, use_cached_result: false, budget: {...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65_536}, statement: {sql: 'SELECT id FROM orders', ...(context === undefined ? {} : {context})}}, key, ctx));
    const admitted = async (...args: Parameters<typeof run>) => {const result = await run(...args); assert.ok(result.ok); return result.value;};
    const compiled = (runId: string) => w.app.withTenant(A, async s => {
      const row = (await s.query<{spec: ExecutionSpec}>('SELECT spec FROM fundacao.runs WHERE run_id=$1', [runId])).rows[0]!;
      const artifact = await getArtifactByDigest(s, WS, row.spec.definitionDigest); assert.ok(artifact);
      return JSON.parse(artifact.content!).sql as string;
    });
    const inherited = await admitted('context-run-inherit');
    assert.ok((await compiled(inherited.run.ref.id)).includes(first.id));
    const explicitDefault = await admitted('context-run-default', {});
    assert.ok((await compiled(explicitDefault.run.ref.id)).includes(second.id));
    await setDefault('context_a');
    assert.equal((await admitted('context-run-inherit')).run.ref.id, inherited.run.ref.id, 'replay saves the context of the version, not the later default');
    assert.ok((await compiled((await admitted('context-run-default-new', {})).run.ref.id)).includes(first.id), '{} solves default before generating the snippet id');
    await setDefault('context_b');
    const v2 = unwrap(await w.app.withTenant(A, s => w.queries.saveVersion(s, ana, request.queryId, request, 1, 'context-v2', ctx)));
    assert.deepEqual(v2.context, contextA, 'default inherits open version');
    const v3 = unwrap(await w.app.withTenant(A, s => w.queries.saveVersion(s, ana, request.queryId, {...request, context: {}}, 2, 'context-v3', ctx)));
    assert.deepEqual(v3.context, contextB, '{} captura o default atual');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.saveVersion(s, ana, request.queryId, request, 1, 'context-v2', ctx))), v2);
    const restored = unwrap(await w.app.withTenant(A, s => w.queries.restoreVersion(s, ana, request.queryId, '1', 3, 'context-restore', ctx)));
    assert.deepEqual(restored.context, contextA); assert.equal(restored.revision, 4);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.restoreVersion(s, ana, request.queryId, '1', 3, 'context-restore', ctx))), restored);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.listVersions(s, ana, request.queryId, {}, ctx))).items.map(item => item.context), [contextA, contextB, contextA, contextA]);
    assert.deepEqual((await w.app.withTenant(A, s => w.queries.list(s, ana, {}, ctx))).items.find(item => item.ref.id === request.queryId)?.context, contextA);
    assert.ok(await w.app.withTenant(A, s => w.queries.get(s, identityOf(A, 'bia', {groups: ['outsiders']}), request.queryId, null, ctx)) instanceof Denied);
    assert.ok(await w.app.withTenant(B, s => w.queries.get(s, identityOf(B, 'ana'), request.queryId, null, ctx)) instanceof Denied);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), {policyId: 'analysts-read-' + first.id, workspaceId: WS, subject: {kind: 'group', id: 'analysts'}, resource: {kind: 'dataset', id: first.id}, operations: ['read'], allowedColumns: ['id'], expiresAt: w.clock.current}));
    assert.equal((await run('context-run-inherit')).ok, false, 'replay does not bypass the deleted reading');
  } finally { await w.close(); }
});

test('legacy context NULL: faithful restor, old receipt and strict CHECK without creating historical namespace', async () => {
  const w = await buildWorld(), ana = identityOf(A, 'ana');
  try {
    await w.allow(A, []);
    const request = {queryId: 'legacy-context', sql: 'SELECT 1 AS n', dialect: 'duckdb', parameters: null};
    const v1 = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, request, 'legacy-v1', ctx)));
    // It represents a line prior to migration, when the column did not yet exist.
    await w.runs.testDb.admin.query('UPDATE transformacao.queries SET sql_context=NULL WHERE tenant_id=$1 AND query_id=$2', [A, request.queryId]);
    const old = unwrap(await w.app.withTenant(A, s => w.queries.get(s, ana, request.queryId, '1', ctx)));
    assert.equal(old.context, undefined);
    const v2 = unwrap(await w.app.withTenant(A, s => w.queries.saveVersion(s, ana, request.queryId, {...request, context: {catalog: 'chosen', schema: 'schema_b'}}, 1, 'legacy-v2', ctx)));
    const restored = unwrap(await w.app.withTenant(A, s => w.queries.restoreVersion(s, ana, request.queryId, '1', v2.revision, 'legacy-restore', ctx)));
    assert.equal(restored.context, undefined); assert.equal(restored.revision, 3);
    assert.equal((await w.runs.testDb.admin.query('SELECT sql_context FROM transformacao.queries WHERE tenant_id=$1 AND query_id=$2 AND version_no=3', [A, request.queryId])).rows[0]!.sql_context, null);
    const restoreRequest = {queryId: old.ref.id, sql: old.sql, dialect: old.dialect, parameters: old.parameters, datasets: old.datasets, context: {}};
    await assert.rejects(w.app.withTenant(A, s => w.queries.saveVersion(s, ana, request.queryId, restoreRequest, 2, 'legacy-restore', ctx)), (e: Refusal) => e.code === 'idempotency_conflict');
    // Receipt format prior to column: same restor should remain replay without version4.
    const oldHash = digest({workspaceId: WS, queryId: request.queryId, expectedRevision: 2, query: normalizeRequest(restoreRequest, A, WS)});
    await w.runs.testDb.admin.query("UPDATE fundacao.idempotency SET payload_digest=$1 WHERE tenant_id=$2 AND subject_id='ana' AND operation='queries.version' AND key='legacy-restore'", [oldHash, A]);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.queries.restoreVersion(s, ana, request.queryId, '1', 2, 'legacy-restore', ctx))), restored);
    for (const invalid of [{catalog: 'x'}, {catalog: 'X', schema: 'default'}, {catalog: 'x', schema: 'default', extra: true}, {catalog: null, schema: 'default'}, [], 'x']) {
      await assert.rejects(w.runs.testDb.admin.query('UPDATE transformacao.queries SET sql_context=$1::jsonb WHERE tenant_id=$2 AND query_id=$3 AND version_no=1', [JSON.stringify(invalid), A, request.queryId]), (e: {code: string}) => e.code === '23514');
    }
    assert.equal((await w.runs.testDb.admin.query('SELECT count(*)::int AS n FROM transformacao.queries WHERE tenant_id=$1 AND query_id=$2', [A, request.queryId])).rows[0]!.n, 3);
    assert.equal(v1.context?.schema, 'default');
  } finally { await w.close(); }
});
