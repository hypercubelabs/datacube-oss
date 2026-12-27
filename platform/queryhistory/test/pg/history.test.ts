// Public procurement and privacy, with disposable PostgreSQL and real services.
// Database Fixtures are test exclusive; no installation of the product is used.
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
import { createRunsService, contentDigest, registerArtifact } from '@datacube/runs';
import { adminContext, seedDuckdbEngine } from '@datacube/runs/testing';
import { artifactManifest, noParameters } from '@datacube/queries';
import { problem, isValid } from '@datacube/contracts-ts';
import type { QueryHistoryPage } from '@datacube/contracts-ts';
import { buildApp } from '../../../api/src/index.ts';

test('Query History: authorized reading, filters, cursor, revocation and isolation without altering executions', async () => {
  const testDb = await createTestDb();
  const db = testDb.openApp(2);
  const idp = await TestIdp.start();
  const policy = { versionKey: randomBytes(32) };
  const catalog = createCatalogService({ policy, cursorKey: randomBytes(32), publisher: new FakeSnapshotPublisher() });
  const runs = createRunsService({ policy });
  const errors: unknown[] = [];
  const app = buildApp({ context: { readiness: [], db, security: { identity: createIdentityService({ config: idp.config() }), search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: policy.versionKey }), policy, catalog }, runs }, onError: error => errors.push(error) });
  const failure = problem(422, 'capability_unsupported', 'failed-query', [], { errorClass: 'binder', message: 'Binder Error: Referenced column "x" not found in FROM clause!' });
  try {
    for (const tenant of ['tenant-a', 'tenant-b']) {
      for (const workspaceId of ['ws-1', 'ws-other']) {
        await db.withTenant(tenant, async session => {
          const ctx = adminContext(tenant, workspaceId);
          await seedDuckdbEngine(session, ctx, workspaceId, { poolId: 'sql-default' });
          for (const subjectId of ['ana', 'bob', 'outsider']) await grantMembership(session, ctx, { workspaceId, subjectId, subjectKind: 'human', groups: [] });
          // Ana reads only q-visible. Bob reads all the runs, but only this consultation.
          for (const subjectId of ['ana', 'bob']) await publishPolicy(session, ctx, { policyId: `read-query-${subjectId}`, workspaceId, subject: { kind: 'human', id: subjectId }, resource: { kind: 'query', id: 'q-visible' }, operations: ['read'] });
          await publishPolicy(session, ctx, { policyId: 'read-runs-bob', workspaceId, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'run' }, operations: ['read'] });
          const ref = (id: string, version = '1') => ({ tenantId: tenant, workspaceId, kind: 'query', id, version });
          const definition = async (id: string, version: number, sql: string, content = `${id}/${version}/${sql}`) => {
            const artifact = artifactManifest(ref(id, String(version)), version, content);
            await registerArtifact(session, ctx, { manifest: artifact.manifest, content });
            await session.query(`INSERT INTO transformacao.queries (tenant_id, workspace_id, query_id, version_no, sql_text, dialect, parameters, datasets, state, artifact_digest, created_by)
              VALUES ($1,$2,$3,$4,$5,'duckdb',$6::jsonb,$7::jsonb,'published',$8,'ana')`, [tenant, workspaceId, id, version, sql, JSON.stringify(noParameters()), JSON.stringify([{ tenantId: tenant, workspaceId, kind: 'dataset', id: 'fixture-only', version: '1' }]), artifact.digest]);
            return artifact.digest;
          };
          const v1 = await definition('q-visible', 1, `SELECT 11 AS ${tenant.replace('-', '_')}`);
          const v2 = await definition('q-visible', 2, 'SELECT 22 AS latest_version');
          const secret = await definition('q-secret', 1, 'SELECT 99 AS secret');
          const internal = await definition('sample-internal', 1, 'SELECT 88 AS sample');
          // Alert SQL is internal query, but its executions appear in the history; the internal sample remains out even with reading.
          const alert = await definition('sample-alert-1', 1, 'SELECT 5 AS alert_value');
          for (const id of ['sample-alert-1', 'sample-internal']) await publishPolicy(session, ctx, { policyId: `read-${id}-bob`, workspaceId, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'query', id }, operations: ['read'] });
          const ambiguous = await definition('q-duplicate-a', 1, 'SELECT 77', 'same-body');
          await definition('q-duplicate-b', 1, 'SELECT 77', 'same-body');
          const seededRun = async (id: string, definitionDigest: string, subject: string, createdAt: string, failed = false) => {
            await session.query(`INSERT INTO fundacao.runs (tenant_id, workspace_id, run_id, engine_id, pool_id, subject_id, state, spec, spec_digest, request_id, trace_id, created_at, queued_at, updated_at, finished_at, failure)
              VALUES ($1,$2,$3,'duckdb','sql-default',$4,$5,$6::jsonb,$7,'req-fixture','trace-fixture',$8,$8,$8,$9,$10::jsonb)`, [tenant, workspaceId, id, subject, failed ? 'failed' : 'queued', JSON.stringify({ definitionDigest, engineCapability: 'duckdb' }), contentDigest(id), createdAt, failed ? '2026-10-22T12:01:00Z' : null, failed ? JSON.stringify(failure) : null]);
          };
          await seededRun('run-secret', secret, 'ana', '2026-10-22T14:00:00Z');
          await seededRun('run-internal', internal, 'ana', '2026-10-22T13:00:00Z');
          await seededRun('run-ambiguous', ambiguous, 'ana', '2026-10-22T12:40:00Z');
          await seededRun('run-new', v1, 'ana', '2026-10-22T12:00:00Z', true);
          await seededRun('run-mid', v2, 'bob', '2026-10-22T11:00:00Z');
          await seededRun('run-old', v1, 'ana', '2026-10-22T10:00:00Z');
          await seededRun('run-alert', alert, 'bob', '2026-10-22T10:30:00Z');
          // Unique fonts that the projection reads: the name of the file in Workspace (Source column) and the lines of the result recorded in the commit (Rows).
          await session.query(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification) VALUES ($1,$2,'q-visible','query',NULL,'Vendas visíveis','ana','internal')`, [tenant, workspaceId]);
          const storedResult = (runId: string, subject: string, rows: number) => session.query(`INSERT INTO dados.results (tenant_id,workspace_id,result_id,run,dataset_id,snapshot,snapshot_id,schema_def,row_data,row_count,policy_version,byte_limit,created_by,expires_at,source_access)
            VALUES ($1,$2,$3,$4::jsonb,$3,$5::jsonb,$3,$6::jsonb,'[]'::jsonb,$7,'policy-fixture',1024,$8,clock_timestamp() + interval '1 hour','[]'::jsonb)`, [tenant, workspaceId, runId,
            JSON.stringify({ tenantId: tenant, workspaceId, kind: 'run', id: runId, version: '1' }),
            JSON.stringify({ resource: { tenantId: tenant, workspaceId, kind: 'run', id: runId, version: '1' }, snapshotId: runId, digest: `sha256:${'0'.repeat(64)}` }),
            JSON.stringify({ schemaVersion: 'v1', columns: [{ name: 'n', type: 'integer', nullable: false }] }), rows, subject]);
          await storedResult('run-old', 'ana', 3);
          await storedResult('run-mid', 'bob', 5);
          await session.query(`INSERT INTO fundacao.run_attempts (tenant_id,workspace_id,run_id,attempt_id,number,fencing_token,state,worker_id,claimed_by,issued_at,heartbeat_at,expires_at,deadline_at,started_at,finished_at)
            VALUES ($1,$2,'run-new','attempt-1',1,1,'failed','worker-1','dispatcher',$3,$3,$4,$4,$3,$4)`, [tenant, workspaceId, '2026-10-22T12:00:01Z', '2026-10-22T12:01:00Z']);
        });
      }
    }
    const before = await testDb.admin.query('SELECT (SELECT count(*) FROM fundacao.runs) AS runs, (SELECT count(*) FROM fundacao.run_attempts) AS attempts, (SELECT count(*) FROM transformacao.queries) AS queries, (SELECT sum(revision) FROM fundacao.runs) AS revisions');
    const token = await idp.token({ sub: 'ana', tenant: 'tenant-a', scope: 'datacube.read' });
    const bobToken = await idp.token({ sub: 'bob', tenant: 'tenant-a', scope: 'datacube.read' });
    const outsider = await idp.token({ sub: 'outsider', tenant: 'tenant-a', scope: 'datacube.read' });
    const call = (query = '', bearer: string | null = token) => app.inject({ method: 'GET', url: `/v1/query-history${query}`, headers: bearer ? { authorization: `Bearer ${bearer}`, 'x-datacube-workspace': 'ws-1' } : {} });
    assert.equal((await call('?status=invalid', null)).statusCode, 401, 'authentic before filters');
    const own = await call();
    assert.equal(own.statusCode, 200, own.body);
    assert.equal(own.headers['cache-control'], 'no-store');
    const ownPage: QueryHistoryPage = own.json();
    assert.ok(isValid('QueryHistoryPage', ownPage));
    assert.deepEqual(ownPage.items.map(item => item.run.id), ['run-new', 'run-old']);
    assert.deepEqual([ownPage.items[0]!.query.version, ownPage.items[0]!.sql, ownPage.items[0]!.subjectId], ['1', 'SELECT 11 AS tenant_a', 'ana']);
    assert.deepEqual([ownPage.items[0]!.startedAt, ownPage.items[0]!.finishedAt, ownPage.items[0]!.durationMs, ownPage.items[0]!.rowCount, ownPage.items[0]!.error?.code], ['2026-10-22T12:00:01.000Z', '2026-10-22T12:01:00.000Z', 59000, null, 'capability_unsupported']);
    assert.deepEqual([ownPage.items[0]!.error?.errorClass, ownPage.items[0]!.error?.message], ['binder', 'Binder Error: Referenced column "x" not found in FROM clause!']);
    assert.deepEqual([ownPage.items[0]!.queueDurationMs, ownPage.items[0]!.compileDurationMs, ownPage.items[0]!.executionDurationMs, ownPage.items[0]!.resultReadDurationMs, ownPage.items[0]!.rowsRead, ownPage.items[0]!.bytesRead], [1000, null, null, null, null, null]);
    assert.deepEqual([ownPage.items[1]!.startedAt, ownPage.items[1]!.finishedAt, ownPage.items[1]!.durationMs], [null, null, null]);
    assert.equal(own.body.includes('secret'), false, 'does not leak SQL or denied query reference');
    // Source = File name in Workspace; Rows = lines of saved result. Run failed has not resulted (null).
    assert.deepEqual(ownPage.items.map(item => [item.queryName, item.rowCount]), [['Vendas visíveis', null], ['Vendas visíveis', 3]]);
    assert.deepEqual((await call('?user=all')).json().items.map((item: QueryHistoryPage['items'][number]) => item.run.id), ['run-new', 'run-old'], 'all does not extend the permission of runes');
    const bobAll = (await call('?user=all', bobToken)).json<QueryHistoryPage>();
    assert.deepEqual(bobAll.items.map(item => item.run.id), ['run-new', 'run-mid', 'run-alert', 'run-old']);
    assert.deepEqual(bobAll.items.map(item => item.rowCount), [null, 5, null, null], 'lines only for those who ordered the run: ana\'s do not appear for bob');
    assert.deepEqual((await call('?user=all', outsider)).json(), { items: [], nextCursor: null });
    // DAT-263: Reference filters applied to the server (Compute, Duration, Status, Statement, Source, Statement ID) and order by duration.
    assert.deepEqual(bobAll.items.map(item => [item.computePoolId, item.statementType, item.source]), [['sql-default', 'SELECT', 'query'], ['sql-default', 'SELECT', 'query'], ['sql-default', 'SELECT', 'alert'], ['sql-default', 'SELECT', 'query']]);
    const bobIds = async (query: string) => {
      const response = await call(`?user=all${query}`, bobToken);
      assert.equal(response.statusCode, 200, response.body);
      return response.json<QueryHistoryPage>().items.map(item => item.run.id);
    };
    const everything = ['run-new', 'run-mid', 'run-alert', 'run-old'];
    assert.deepEqual(await bobIds('&statuses=failed'), ['run-new']);
    assert.deepEqual(await bobIds('&statuses=queued,failed'), everything);
    assert.deepEqual(await bobIds('&durationMin=1000'), ['run-new'], 'without measured duration stays out');
    assert.deepEqual(await bobIds('&durationMin=59001'), []);
    assert.deepEqual(await bobIds('&compute=sql-default'), everything);
    assert.deepEqual(await bobIds('&compute=other-pool,another'), []);
    assert.deepEqual(await bobIds('&sources=alert'), ['run-alert']);
    assert.deepEqual(await bobIds('&sources=query'), ['run-new', 'run-mid', 'run-old']);
    assert.deepEqual(await bobIds('&statementTypes=SELECT'), everything);
    assert.deepEqual(await bobIds('&statementTypes=INSERT,UPDATE'), []);
    assert.deepEqual(await bobIds('&statementId=run-mid'), ['run-mid']);
    assert.deepEqual(await bobIds('&statementId=run-secret'), [], 'Statement ID does not open query denied');
    assert.deepEqual(await bobIds('&sort=duration'), everything, 'longer first; not lasting last, from youngest to oldest');
    assert.deepEqual(await bobIds('&sort=duration&direction=asc'), ['run-new', 'run-old', 'run-alert', 'run-mid']);
    const longest = (await call('?user=all&sort=duration&limit=2', bobToken)).json<QueryHistoryPage>();
    assert.deepEqual(longest.items.map(item => item.run.id), ['run-new', 'run-mid']);
    const rest = (await call(`?user=all&sort=duration&limit=2&cursor=${longest.nextCursor}`, bobToken)).json<QueryHistoryPage>();
    assert.deepEqual(rest.items.map(item => item.run.id), ['run-alert', 'run-old'], 'cursor continues in order by duration');
    assert.equal((await call(`?user=all&limit=2&cursor=${longest.nextCursor}`, bobToken)).statusCode, 400, 'cursor attached to order');
    assert.equal((await call(`?user=all&sort=duration&limit=2&statuses=queued&cursor=${longest.nextCursor}`, bobToken)).statusCode, 400, 'cursor attached to new filters');
    for (const query of ['?statuses=nope', '?statuses=', '?durationMin=-1', '?durationMin=1.5', '?compute=bad%20id', '?statementTypes=SELEC', '?sources=notebook', '?statementId=bad%20id', '?sort=name', '?direction=up']) assert.equal((await call(query)).statusCode, 400, query);
    const filtered = await call('?status=queued&from=2026-10-22T10:00:00Z&to=2026-10-22T11:00:00Z');
    assert.deepEqual(filtered.json().items.map((item: QueryHistoryPage['items'][number]) => item.run.id), ['run-old'], '[from,to)');
    for (const query of ['?status=nope', '?user=ana', '?limit=0', '?limit=201', '?from=2026-02-30T00:00:00Z', '?to=bad', '?from=2026-10-23T00:00:00Z&to=2026-10-22T00:00:00Z', '?subjectId=bob', '?cursor=broken']) assert.equal((await call(query)).statusCode, 400, query);
    const first = (await call('?limit=1')).json<QueryHistoryPage>();
    assert.deepEqual(first.items.map(item => item.run.id), ['run-new']);
    assert.ok(first.nextCursor?.startsWith('qh1.'));
    const cursor = first.nextCursor!;
    const next = (await call(`?limit=1&cursor=${cursor}`)).json<QueryHistoryPage>();
    assert.deepEqual(next.items.map(item => item.run.id), ['run-old']);
    assert.equal((await call(`?limit=1&user=all&cursor=${cursor}`)).statusCode, 400, 'cursor attached to filter');
    assert.equal((await call(`?limit=1&cursor=${cursor}`, bobToken)).statusCode, 400, 'cursor attached to the subject');
    assert.equal((await call(`?limit=1&cursor=${cursor.slice(0, -4)}AAAA`)).statusCode, 400, 'adulteration');
    const otherTenant = await idp.token({ sub: 'ana', tenant: 'tenant-b', scope: 'datacube.read' });
    assert.equal((await call(`?limit=1&cursor=${cursor}`, otherTenant)).statusCode, 400);
    assert.equal((await call('', otherTenant)).json().items[0].sql, 'SELECT 11 AS tenant_b');
    const otherWorkspaceToken = await idp.token({ sub: 'ana', tenant: 'tenant-a', workspace: 'ws-other', scope: 'datacube.read' });
    const otherWorkspace = await call(`?limit=1&cursor=${cursor}`, otherWorkspaceToken);
    assert.equal(otherWorkspace.statusCode, 400, 'cursor preso ao workspace');
    await db.withTenant('tenant-a', session => publishPolicy(session, adminContext('tenant-a', 'ws-1'), { policyId: 'read-query-ana', workspaceId: 'ws-1', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'query', id: 'q-visible' }, operations: ['read'], expiresAt: new Date(0) }));
    assert.deepEqual((await call(`?limit=1&cursor=${cursor}`)).json<QueryHistoryPage>().items, [], 'repeal even worth with old cursor');
    assert.deepEqual((await call()).json(), { items: [], nextCursor: null }, 'Run owner does not release SQL');
    const after = await testDb.admin.query('SELECT (SELECT count(*) FROM fundacao.runs) AS runs, (SELECT count(*) FROM fundacao.run_attempts) AS attempts, (SELECT count(*) FROM transformacao.queries) AS queries, (SELECT sum(revision) FROM fundacao.runs) AS revisions');
    assert.deepEqual(after.rows, before.rows, 'history does not record in owner domain');
    const denied = await testDb.admin.query("SELECT count(*) AS n FROM fundacao.audit WHERE operation = 'policy.check' AND resource_kind = 'query' AND decision = 'denied'");
    assert.ok(Number(denied.rows[0]!.n) > 0, 'refusal audited and confirmed');
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    await idp.stop();
    await testDb.drop();
  }
});

test('Query History: command type (Statement filter) by the first palavra-chave', async () => {
  const { statementType } = await import('../../src/index.ts');
  const cases: Array<[string, string]> = [
    ['SELECT 1', 'SELECT'], ['  -- comentário\n/* bloco */ (select 1)', 'SELECT'], ['WITH a AS (SELECT 1) SELECT * FROM a', 'SELECT'], ['FROM t', 'SELECT'],
    ['insert into t values (1)', 'INSERT'], ['DESC t', 'DESCRIBE'], ['describe t', 'DESCRIBE'], ['CREATE TABLE t (a int)', 'CREATE'], ['PRAGMA version', 'OTHER'], ['', 'OTHER'],
  ];
  for (const [sql, type] of cases) assert.equal(statementType(sql), type, sql);
});
