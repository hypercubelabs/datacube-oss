// R2A (DAT-275, SQL-24): View Query Profile. The profile per operator the engine measured gets run (fundacao.run_profiles) and exits by GET
// /v1/query-history/{id}/profile only for those who requested run and still reads the query, such as the lines of the result. Disposable PostgreSQL and real services;
// the worker → dispatcher → commit path is proven in workers/dispatcher/test/support/sql.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService } from '@datacube/catalog';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { createRunsService, contentDigest, queryProfileOf, registerArtifact } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { artifactManifest, noParameters } from '@datacube/queries';
import { isValid } from '@datacube/contracts-ts';
import type { QueryHistoryPage, QueryProfile } from '@datacube/contracts-ts';
import { buildApp } from '../../../api/src/index.ts';

const measured = (rows: number) => ({
  totalTimeUs: 2500, cpuTimeUs: 1800, rowsReturned: rows, rowsScanned: 6, peakMemoryBytes: 4886528, truncated: false,
  operators: [
    { id: 0, parent: null, name: 'HASH_GROUP_BY', timeUs: 900, rows, rowsScanned: 0, details: [{ key: 'Groups', value: '#0' }] },
    { id: 1, parent: 0, name: 'SEQ_SCAN', timeUs: 1600, rows: 6, rowsScanned: 6, details: [{ key: 'Table', value: 'pedidos' }, { key: 'Filters', value: 'qtd>3' }] },
  ],
});

test('queryProfileOf: only record the profile following the contract and the plan tree', () => {
  const at = new Date('2026-11-02T12:00:00Z');
  const ok = queryProfileOf(measured(2), 'run-1', at);
  assert.ok(ok && isValid('QueryProfile', ok));
  assert.deepEqual([ok.runId, ok.measuredAt], ['run-1', '2026-11-02T12:00:00.000Z']);
  assert.equal(queryProfileOf({ ...measured(2), runId: 'outro' }, 'run-1', at)?.runId, 'run-1', 'the run id is the commit, not what the worker says');
  for (const broken of [null, [], 'x', { ...measured(2), operators: [] }, { ...measured(2), totalTimeUs: -1 }, { ...measured(2), extra: true },
    { ...measured(2), operators: [measured(2).operators[1]] }, { ...measured(2), operators: [measured(2).operators[0], { ...measured(2).operators[1], parent: 1 }] }]) {
    assert.equal(queryProfileOf(broken, 'run-1', at), null, JSON.stringify(broken));
  }
});

test('GET /v1/query-history/{id}/profile: run owner reads; other person, without reading the query, another tenant and without profile give 404; no token 401; no scope 403', async () => {
  const testDb = await createTestDb();
  const db = testDb.openApp(2);
  const idp = await TestIdp.start();
  const policy = { versionKey: randomBytes(32) };
  const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy });
  const errors: unknown[] = [];
  const app = buildApp({ context: { readiness: [], db, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policy.versionKey }), policy, catalog }, runs }, onError: error => errors.push(error) });
  const stored: Record<string, QueryProfile> = {};
  try {
    for (const tenant of ['tenant-a', 'tenant-b']) {
      await db.withTenant(tenant, async session => {
        const workspaceId = 'ws-1', ctx = adminContext(tenant, workspaceId);
        await seedDuckdbEngine(session, ctx, workspaceId, { poolId: 'sql-default' });
        for (const subjectId of ['ana', 'bob', 'outsider']) await grantMembership(session, ctx, { workspaceId, subjectId, subjectKind: 'human', groups: [] });
        // Ana and Bob read the consultation; Bob reads all runs (see Ana's run on the list, but not her profile).
        for (const subjectId of ['ana', 'bob']) await publishPolicy(session, ctx, { policyId: `read-query-${subjectId}`, workspaceId, subject: { kind: 'human', id: subjectId }, resource: { kind: 'query', id: 'q-orders' }, operations: ['read'] });
        await publishPolicy(session, ctx, { policyId: 'read-runs-bob', workspaceId, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'run' }, operations: ['read'] });
        const sql = 'SELECT regiao, count(*) AS n FROM pedidos GROUP BY regiao';
        const artifact = artifactManifest({ tenantId: tenant, workspaceId, kind: 'query', id: 'q-orders', version: '1' }, 1, sql);
        await registerArtifact(session, ctx, { manifest: artifact.manifest, content: sql });
        await session.query(`INSERT INTO transformacao.queries (tenant_id, workspace_id, query_id, version_no, sql_text, dialect, parameters, datasets, state, artifact_digest, created_by)
          VALUES ($1,$2,'q-orders',1,$3,'duckdb',$4::jsonb,'[]'::jsonb,'published',$5,'ana')`, [tenant, workspaceId, sql, JSON.stringify(noParameters()), artifact.digest]);
        const finished = async (runId: string, subject: string, at: string, profile: boolean) => {
          await session.query(`INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id, engine_id, pool_id, subject_id, state, spec, spec_digest, request_id, trace_id, created_at, queued_at, updated_at, finished_at, receipt, attempt_count, fencing_counter)
            VALUES ($1,$2,$3,'duckdb','sql-default',$4,'succeeded',$5::jsonb,$6,'req-fixture','trace-fixture',$7,$7,$7,$7,'{"id":"receipt-fixture"}'::jsonb,1,1)`, [tenant, workspaceId, runId, subject, JSON.stringify({ definitionDigest: artifact.digest, engineCapability: 'duckdb' }), contentDigest(runId), at]);
          await session.query(`INSERT INTO fundacao.run_attempts (tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,worker_id,claimed_by,issued_at,heartbeat_at,expires_at,deadline_at,started_at,finished_at,outcome)
            VALUES ($1,$2,$3,'attempt-1',1,1,'succeeded','worker-1','dispatcher',$4,$4,$4,$4,$4,$4,'succeeded')`, [tenant, workspaceId, runId, at]);
          // Only Tenant A has a recorded profile: the same run id in Tenant B is left without profile.
          if (!profile || tenant !== 'tenant-a') return;
          stored[runId] = queryProfileOf(measured(subject === 'ana' ? 2 : 3), runId, new Date(at))!;
          await session.query('INSERT INTO fundacao.run_profiles (tenant_id, workspace_id, run_id, attempt_id, profile) VALUES ($1,$2,$3,$4,$5)', [tenant, workspaceId, runId, 'attempt-1', stored[runId]]);
        };
        await finished('run-ana', 'ana', '2026-11-02T12:00:00Z', true);
        await finished('run-ana-plain', 'ana', '2026-11-02T11:00:00Z', false);
        await finished('run-bob', 'bob', '2026-11-02T10:00:00Z', true);
      });
    }
    const token = (sub: string, tenant = 'tenant-a', scope = 'datacube.read') => idp.token({ sub, tenant, scope });
    const [ana, bob, outsider, anaB] = [await token('ana'), await token('bob'), await token('outsider'), await token('ana', 'tenant-b')];
    const get = (url: string, bearer: string | null) => app.inject({ method: 'GET', url, headers: bearer ? { authorization: `Bearer ${bearer}`, 'x-datacube-workspace': 'ws-1' } : {} });
    const profileOf = (id: string, bearer: string | null) => get(`/v1/query-history/${id}/profile`, bearer);

    assert.equal((await profileOf('run-ana', null)).statusCode, 401);
    assert.equal((await profileOf('run-ana', await token('ana', 'tenant-a', 'openid'))).statusCode, 403, 'token without the reading scope');
    const own = await profileOf('run-ana', ana);
    assert.equal(own.statusCode, 200, own.body);
    assert.equal(own.headers['cache-control'], 'no-store');
    assert.ok(isValid('QueryProfile', own.json()));
    assert.deepEqual(own.json(), stored['run-ana']);
    // The list tells which runs of the person themselves have profile; the View Query Profile button only connects to those.
    const list = (await get('/v1/query-history', ana)).json<QueryHistoryPage>();
    assert.deepEqual(list.items.map(item => [item.run.id, item.hasProfile]), [['run-ana', true], ['run-ana-plain', false]]);
    const bobList = (await get('/v1/query-history?user=all', bob)).json<QueryHistoryPage>();
    assert.deepEqual(bobList.items.map(item => [item.run.id, item.hasProfile]), [['run-ana', false], ['run-ana-plain', false], ['run-bob', true]], 'Ana\'s run profile isn\'t Bob\'s');
    assert.equal((await profileOf('run-ana', bob)).statusCode, 404, 'Bob reads the run and the appointment, but the profile is just from the guy who ordered the run.');
    assert.equal((await profileOf('run-bob', bob)).statusCode, 200);
    assert.equal((await profileOf('run-ana', outsider)).statusCode, 404);
    assert.equal((await profileOf('run-ana-plain', ana)).statusCode, 404, 'run without profile');
    assert.equal((await profileOf('run-missing', ana)).statusCode, 404);
    assert.equal((await profileOf('run-ana', anaB)).statusCode, 404, 'another tenant: the same run id does not bring the profile of the tenant A');
    assert.ok([400, 404].includes((await profileOf('bad%20id', ana)).statusCode));
    // Without reading the query, nor does the run owner see the profile (the same rule as the Query History).
    await db.withTenant('tenant-a', session => publishPolicy(session, adminContext('tenant-a', 'ws-1'), { policyId: 'read-query-ana', workspaceId: 'ws-1', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query', id: 'q-orders' }, operations: ['read'], expiresAt: new Date(0) }));
    assert.equal((await profileOf('run-ana', ana)).statusCode, 404);
    // RLS: in the Tenant B session, the Tenant A line does not exist for direct reading.
    assert.equal((await db.withTenant('tenant-a', session => session.query("SELECT 1 FROM fundacao.run_profiles WHERE tenant_id='tenant-a'"))).rows.length, 2);
    assert.equal((await db.withTenant('tenant-b', session => session.query("SELECT 1 FROM fundacao.run_profiles WHERE tenant_id='tenant-a'"))).rows.length, 0);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    await idp.stop();
    await testDb.drop();
  }
});
