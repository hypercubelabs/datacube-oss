// DAT-248 (CAT-16): Synced table's pagination against the actual service of queries and runs (no simulated engine): the parameterized query is saved and admitted as sync does,
// with standard SQL pool. What the DuckDB engine performs after admission is covered in 8470; here what matters is that the service accepts each page (first and continuing).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { unwrap } from '@datacube/catalog';
import type { LogicalColumn } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { createQueriesService } from '@datacube/queries';
import { createRunsService, executionIdentity, resolveRunsConfig } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import { engineSource } from '../../src/lakebase/synced.ts';

const ADMIN_URL = process.env.DATACUBE_TEST_PG_ADMIN_URL ?? '';
const columns = [{ name: 'id', type: 'integer', nullable: false }, { name: 'nome', type: 'string', nullable: true }] as LogicalColumn[];

test('Synced table: page accepted by the actual query service (DAT-248, CAT-16)', { skip: !ADMIN_URL }, async () => {
  const w = await dat100World();
  try {
    const policy = { versionKey: w.policy.versionKey };
    const runs = createRunsService({ policy });
    const queries = createQueriesService({ policy, runs, catalog: w.catalog });
    const admin = adminContext(A, WS);
    await w.app.withTenant(A, async s => {
      await seedDuckdbEngine(s, admin, WS);
      for (const kind of ['query', 'runtime', 'engine', 'compute_pool', 'run', 'dataset', 'schema', 'catalog']) {
        await publishPolicy(s, admin, { workspaceId: WS, policyId: `real-${kind}`, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write', 'execute', 'use'] as never, allowedColumns: ['id', 'nome'] });
      }
    });
    let r = await w.call('POST', '/v1/catalogs', { name: 'lake' }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    r = await w.call('POST', '/v1/catalogs/lake/schemas', { name: 'bronze' }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    r = await w.call('POST', '/v1/connectors', { name: 'grande', adapter: 'file', classification: 'internal', dedupeKeys: [], schemaDrift: 'reject',
      file: { format: 'csv', columns: [{ column: { name: 'id', type: 'integer', nullable: false } }] }, destination: { catalog: 'lake', schema: 'bronze', table: 'grande' } }, 'ana');
    assert.equal(r.statusCode, 201, r.body);
    const datasetId = (await w.app.withTenant(A, s => s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE table_name = $1', ['grande']))).rows[0]!.dataset_id;
    await w.app.withTenant(A, s => publishPolicy(s, admin, { policyId: 'svc-writer-real', workspaceId: WS, subject: { kind: 'service', id: 'svc-writer' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['id', 'nome'] }));
    const svc = { principal: { tenantId: A, workspaceId: WS, subjectId: 'svc-writer', subjectKind: 'service', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } } as never;
    await w.app.withTenant(A, async s => unwrap(await w.catalog.commitSnapshot(s, svc, {
      commit: { dataset: { tenantId: A, workspaceId: WS, kind: 'dataset', id: datasetId, version: 'r1' }, expectedSnapshotId: null, newSnapshotId: 'snap-real', metadataDigest: `sha256:${'1'.repeat(64)}`, runId: 'seed-real', attemptId: 'a1', fencingToken: 1, idempotencyKey: 'commit-real', validatedOutputDigest: `sha256:${'2'.repeat(64)}` },
      schema: { schemaVersion: 'v1', columns }, format: 'iceberg', physicalBinding: { tenantId: A, workspaceId: WS, kind: 'iceberg-binding', id: 'b-real', version: 'v1' },
    }, { requestId: 'seed' })));

    const source = engineSource({ queries, runs });
    const ctx = { requestId: 'real' };
    const pages: Array<{ after: string[] | null }> = [{ after: null }, { after: ['4000'] }];
    const ids: string[] = [];
    await w.app.withTenant(A, async s => {
      const identity = (await executionIdentity(s, { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 600_000).toISOString() }, { refreshPrincipal: true }))!;
      assert.ok(identity);
      const access = unwrap(await w.catalog.tableAccess(s, identity, { catalog: 'lake', schema: 'bronze', table: 'grande' }, ctx));
      for (const page of pages) {
        ids.push(await source.start(s, identity, { datasetId, snapshot: access.access.snapshot, columns: ['id', 'nome'], page: { keys: [{ name: 'id', type: 'integer' }], after: page.after, rowBytes: 400 } }, ctx));
      }
    });
    assert.equal(ids.length, 2);

    // ---- sync input limit only applies for server query: no one saves `sample-synced-*` or rotates someone else's by API ----
    const syncedIds = (await w.app.withTenant(A, s => s.query<{ query_id: string }>("SELECT DISTINCT query_id FROM transformacao.queries WHERE query_id LIKE 'sample-synced-%' AND sql_text NOT LIKE '%WHERE%'"))).rows.map(x => x.query_id);
    assert.ok(syncedIds.length >= 1, 'sync saved the server query');
    const key = (() => { let n = 0; return () => ({ 'idempotency-key': `real-${++n}` }); })();
    const forged = { sql: 'SELECT 1', dialect: 'duckdb', parameters: null, datasets: [] };
    for (const user of ['ana', 'bob']) {
      r = await w.call('POST', '/v1/queries:save', { queryId: 'sample-synced-forjado', ...forged }, user, key());
      assert.equal(r.statusCode, 400, `${user} does not save sample-synced-*: ${r.body}`);
      r = await w.call('POST', `/v1/queries/${syncedIds[0]}/versions`, { queryId: syncedIds[0], ...forged }, user, { ...key(), 'if-match': '"1"' });
      assert.ok([400, 404].includes(r.statusCode), `${user} does not create server query version: ${r.statusCode}`);
      const snapshot = (await w.app.withTenant(A, async s => unwrap(await w.catalog.tableAccess(s, (await executionIdentity(s, { tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: [], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 600_000).toISOString() }, { refreshPrincipal: true }))!, { catalog: 'lake', schema: 'bronze', table: 'grande' }, ctx)))).access.snapshot;
      r = await w.call('POST', '/v1/queries', { query: { tenantId: A, workspaceId: WS, kind: 'query', id: syncedIds[0], version: '1' }, parameters: { page_limit: { type: 'integer', value: '10' } }, inputs: [snapshot], budget: { cpuMillis: 30_000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1024 ** 2, outputBytes: 1024 ** 2, egressHosts: [], maxCalls: 0 } }, user, key());
      assert.equal(r.statusCode, 404, `${user} does not run the server query by the public API (nor owner): ${r.body}`);
    }
    r = await w.call('POST', `/v1/assets/${syncedIds[0]}/clone`, {}, 'ana', key());
    assert.ok([400, 404].includes(r.statusCode), `sample-synced-* clone: ${r.statusCode}`);
    assert.equal(runs.config.budgetCeiling !== undefined && resolveRunsConfig() !== undefined, true);
  } finally { await w.close(); }
});
