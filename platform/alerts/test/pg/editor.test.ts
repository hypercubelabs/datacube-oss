// DAT-277: alert editor equal to the reference, connected to the server. Real PostgreSQL: Edition (PATCH), Version history and Restore, Legacy Alert
// conversion, List and History Filters, Test condition, Run as, Notify destinations, frequency and return to OK, comments and denials of each route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { unwrap } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AlertRequest, SnapshotCommit } from '@datacube/contracts-ts';
import { createDatabase } from '@datacube/db';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { publishPolicy } from '@datacube/policy';
import { buildApp } from '../../../api/src/app.ts';
import alertsModule from '../../../api/src/modules/alerts.ts';
import collaborationModule from '../../../api/src/modules/collaboration.ts';
import { buildWorld, A, B, WS, identityOf, ordersSchema, ctx, worker } from '../../../queries/test/pg/world.ts';
import { createAlertsService, migrateLegacyAlerts } from '../../src/index.ts';
import type { AlertNotifier } from '../../src/index.ts';

test('alert editor: editing, versions, legacy conversion, filters, Test condition, Run as, Notify and comments', async () => {
  const w = await buildWorld();
  const idp = await TestIdp.start();
  const unexpected: unknown[] = [];
  const enqueued: { destinationId: string; alertId: string; subject: string; key: string }[] = [];
  // Owner port of notifications: confers destination and queue; sending to third party is not part of this test.
  const notifier: AlertNotifier = {
    async check(_s, _i, destinationId) { if (destinationId !== 'dest-1') throw new Refusal(404, 'not_found'); },
    async enqueue(_s, i, destinationId, delivery, key) { enqueued.push({ destinationId, alertId: delivery.alertId, subject: i.principal.subjectId, key }); return `delivery-${enqueued.length}`; },
    async checkMail() {},
    async mail() { throw new Error('No people in this test'); },
  };
  const options = { policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current };
  const service = createAlertsService({ ...options, notifier });
  const fastify = buildApp({ modules: [alertsModule, collaborationModule], context: { readiness: [], db: w.app, runs: w.runs.runs, alerts: service,
    security: { identity: createIdentityService({ config: idp.config() }), policy: { versionKey: w.policyKey }, catalog: w.catalog, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }) } }, onError: error => unexpected.push(error) });
  try {
    await fastify.ready();
    const dataset = await w.dataset(A, 'Pedidos', ordersSchema);
    await w.allow(A, [{ id: dataset.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, async s => {
      for (const subject of ['ana', 'bia']) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'carol', subjectKind: 'human', groups: ['others'] });
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: ['analysts', 'admin'] });
    });
    const tokens = Object.fromEntries(await Promise.all(['ana', 'bia', 'carol', 'dora'].map(async sub => [sub, await idp.token({ sub, tenant: A, scope: 'datacube.read' })] as const)));
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, who = 'ana', headers: Record<string, string> = {}) => fastify.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
    async function complete(runId: string, values: string[][]) {
      const claim = (await w.runs.claim(A, worker))!;
      assert.equal(claim.run.ref.id, runId);
      await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
      const attachment = { columns: [{ name: 'n', type: 'integer', nullable: true }], rows: values };
      const sum = digest(attachment);
      const commit: SnapshotCommit = { dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: sum, runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${runId}`, validatedOutputDigest: sum };
      await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, commit, { key: commit.idempotencyKey, requestId: 'commit-alert', attachment }));
    }
    const tick = () => w.app.withTenant(A, s => service.tick(s, ctx));
    const history = async (id: string, who = identityOf(A, 'ana')) => unwrap(await w.app.withTenant(A, s => service.history(s, who, id, {}, ctx))).items;

    for (const [method, url] of [['PATCH', '/v1/alerts/a'], ['GET', '/v1/alerts/a/versions'], ['POST', '/v1/alerts/a/versions/1/restore'], ['POST', '/v1/alerts:test'], ['GET', '/v1/alerts/a/comment-threads']] as const)
      assert.equal((await fastify.inject({ method, url, ...(method === 'GET' ? {} : { payload: {} }) })).statusCode, 401);
    // E6-22: The legacy alert has been retired; the creation route no longer exists.
    assert.equal((await fastify.inject({ method: 'POST', url: '/v1/legacy-alerts', payload: {} })).statusCode, 404);

    // Test condition (ALR-09): evaluates the Run all run condition by the same schedule evaluator, without recording anything.
    const preview = await call('POST', '/v1/alerts:preview', { sql: 'SELECT 1 AS n' }, 'ana', { 'idempotency-key': 'preview' });
    assert.equal(preview.statusCode, 202, preview.body);
    const previewRun = preview.json().ref.id;
    // Connect: Compute that does not exist (or without execute) is 404, as in Jobs.
    assert.equal((await call('POST', '/v1/alerts:preview', { sql: 'SELECT 1 AS n', warehouseId: 'nao-existe' }, 'ana', { 'idempotency-key': 'preview-pool' })).statusCode, 404);
    const average = { column: 'n', operator: '>', value: { type: 'integer', value: '3' }, aggregation: 'avg' };
    assert.equal((await call('POST', '/v1/alerts:test', { run: previewRun, condition: average })).statusCode, 409);
    await complete(previewRun, [['1'], ['2'], ['7']]);
    const tested = await call('POST', '/v1/alerts:test', { run: previewRun, condition: average });
    assert.equal(tested.statusCode, 200, tested.body);
    assert.deepEqual([tested.json().status, tested.json().rows, Number(tested.json().value.value).toFixed(3)], ['triggered', 3, '3.333']);
    assert.equal((await call('POST', '/v1/alerts:test', { run: previewRun, condition: { ...average, aggregation: 'min' } })).json().status, 'ok');
    assert.deepEqual((await call('POST', '/v1/alerts:test', { run: previewRun, condition: { ...average, column: 'nada' } })).json(), { status: 'error', value: null, threshold: null, rows: 3, errorCode: 'invalid_result' });
    assert.equal((await call('POST', '/v1/alerts:test', { run: previewRun, condition: average }, 'bia')).statusCode, 404);
    assert.equal((await call('POST', '/v1/alerts:test', { run: previewRun, condition: { ...average, aggregation: 'p99' } })).statusCode, 400);

    const body: AlertRequest = { name: 'Contagem', sql: 'SELECT 3 AS n', parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 },
      condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' } }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 60 } };
    const created = await call('POST', '/v1/alerts', body, 'ana', { 'idempotency-key': 'create' });
    assert.equal(created.statusCode, 201, created.body);
    const alert = created.json();
    const url = `/v1/alerts/${alert.ref.id}`;
    assert.deepEqual([alert.legacy, alert.runAs, alert.runAsKind, alert.updatedAt, alert.parameterSchema], [false, 'ana', 'human', alert.createdAt, null]);
    assert.equal((await call('GET', url)).json().evaluated, false);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bia-alert-view', workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'automation', id: alert.ref.id }, operations: ['read'] }));

    // Editing (Editor's Save): If-Match mandatory; reader receives 403, who does not read 404, old revision 409.
    const edit = { sql: 'SELECT 4 AS n', condition: { column: 'n', operator: '!=', value: { type: 'integer', value: '4' }, aggregation: 'sum' }, schedule: { quartzCron: '0 0 9 ? * MON-FRI', timezone: 'America/Sao_Paulo' },
      emptyResultState: 'triggered', notification: { frequency: 'always', notifyOnOk: true, template: { subject: '{{ALERT_NAME}} is {{ALERT_STATUS}}', body: 'See {{ALERT_URL}}' } } };
    assert.equal((await call('PATCH', url, edit, 'ana', { 'idempotency-key': 'edit-0' })).statusCode, 400);
    assert.equal((await call('PATCH', url, edit, 'bia', { 'idempotency-key': 'edit-bia', 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await call('PATCH', url, edit, 'carol', { 'idempotency-key': 'edit-carol', 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, edit, 'ana', { 'idempotency-key': 'edit-stale', 'if-match': '"9"' })).statusCode, 409);
    assert.equal((await call('PATCH', url, { notification: { frequency: 'at_most' } }, 'ana', { 'idempotency-key': 'edit-at-most', 'if-match': '"1"' })).statusCode, 400);
    assert.equal((await call('PATCH', url, { notification: { frequency: 'once', template: { subject: '{{QUERY_RESULT_TABLE}}', body: 'x' } } }, 'ana', { 'idempotency-key': 'edit-template', 'if-match': '"1"' })).statusCode, 400);
    assert.equal((await call('PATCH', url, { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'total', version: '1' } }, 'ana', { 'idempotency-key': 'edit-query', 'if-match': '"1"' })).statusCode, 400);
    assert.equal((await call('PATCH', url, { warehouseId: 'nao-existe' }, 'ana', { 'idempotency-key': 'edit-warehouse', 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, { notification: { frequency: 'once', destinations: ['outro'] } }, 'ana', { 'idempotency-key': 'edit-dest', 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, { runAs: 'bia' }, 'ana', { 'idempotency-key': 'edit-run-as', 'if-match': '"1"' })).statusCode, 404);
    const edited = await call('PATCH', url, edit, 'ana', { 'idempotency-key': 'edit-1', 'if-match': '"1"' });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.headers.etag, '"2"');
    const v2 = edited.json();
    assert.deepEqual([v2.sql, v2.query.id, v2.emptyResultState, v2.notification.frequency, v2.condition.aggregation, v2.nextEvaluationAt], ['SELECT 4 AS n', `sample-alert-${alert.ref.id}.2`, 'triggered', 'always', 'sum', '2026-10-23T12:00:00.000Z']);
    assert.deepEqual((await call('PATCH', url, edit, 'ana', { 'idempotency-key': 'edit-1', 'if-match': '"1"' })).json(), v2);
    assert.equal((await call('GET', url, undefined, 'bia')).json().sql, 'SELECT 4 AS n');

    // Version history (ALR-06): a version by creation and editing; Restore becomes a new version.
    const versions = await call('GET', `${url}/versions?limit=1`, undefined, 'bia');
    assert.equal(versions.statusCode, 200, versions.body);
    assert.deepEqual([versions.json().items[0].version, versions.json().items[0].sql, versions.json().items[0].savedBy], [2, 'SELECT 4 AS n', 'ana']);
    const older = (await call('GET', `${url}/versions?cursor=${versions.json().nextCursor}`, undefined, 'bia')).json();
    assert.deepEqual([older.items.map((v: { version: number }) => v.version), older.items[0].sql, older.nextCursor], [[1], 'SELECT 3 AS n', null]);
    assert.equal((await call('GET', `${url}/versions`, undefined, 'carol')).statusCode, 404);
    assert.equal((await call('POST', `${url}/versions/1/restore`, {}, 'bia', { 'idempotency-key': 'restore-bia', 'if-match': '"2"' })).statusCode, 403);
    assert.equal((await call('POST', `${url}/versions/9/restore`, {}, 'ana', { 'idempotency-key': 'restore-9', 'if-match': '"2"' })).statusCode, 404);
    const restored = await call('POST', `${url}/versions/1/restore`, {}, 'ana', { 'idempotency-key': 'restore-1', 'if-match': '"2"' });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.deepEqual([restored.json().revision, restored.json().sql, restored.json().schedule.intervalSeconds, restored.json().notification, restored.json().nextEvaluationAt], [3, 'SELECT 3 AS n', 60, undefined, '2026-10-22T12:01:00.000Z']);
    assert.equal((await call('GET', `${url}/versions`)).json().items.length, 3);

    // Legacy alert conversion (DAT-248 E6-22): an old installation has alerts set in a saved query version. As the creation route came out,
    // the test mounts the legacy as it was recorded (spec.query = saved query, no internal query) and runs the conversion of bootstrap.
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, identityOf(A, 'ana', { groups: ['analysts'] }), { queryId: 'total', sql: `SELECT count(*) AS n FROM "${dataset.id}"`, dialect: 'duckdb', parameters: null,
      datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: dataset.id, version: 'current' }] }, 'save-total', ctx)));
    const legacyBody = { ...body, name: 'Total legado', sql: 'SELECT 0 AS n', condition: { column: 'n', operator: '<', value: { type: 'integer', value: '1' } }, schedule: { startAt: new Date(w.clock.current.getTime() + 86_400_000).toISOString(), intervalSeconds: 3600 } };
    const legacyId = (await call('POST', '/v1/alerts', legacyBody, 'ana', { 'idempotency-key': 'legacy' })).json().ref.id as string;
    const brokenId = (await call('POST', '/v1/alerts', { ...legacyBody, name: 'Legado sem consulta' }, 'ana', { 'idempotency-key': 'legacy-broken' })).json().ref.id as string;
    const migrator = createDatabase({ connectionString: w.runs.testDb.adminUrl, max: 1 });
    const pin = (id: string, version: string) => JSON.stringify({ tenantId: A, workspaceId: WS, kind: 'query', id, version });
    try {
      await migrator.withTenant(A, async s => {
        for (const [id, query] of [[legacyId, pin(saved.ref.id, saved.ref.version)], [brokenId, pin('sumiu', '1')]] as const) {
          await s.query("DELETE FROM transformacao.queries WHERE tenant_id=$1 AND query_id=$2", [A, `sample-alert-${id}`]);
          await s.query("DELETE FROM fundacao.artifacts WHERE tenant_id=$1 AND artifact_id=$2", [A, `sample-alert-${id}`]);
          await s.query("UPDATE acoes.automations SET spec=jsonb_set(spec,'{query}',$3::jsonb) WHERE tenant_id=$1 AND automation_id=$2", [A, id, query]);
          await s.query("UPDATE acoes.alert_versions SET spec=jsonb_set(spec,'{query}',$3::jsonb) WHERE tenant_id=$1 AND automation_id=$2", [A, id, query]);
        }
      });
      assert.deepEqual((await call('GET', `/v1/alerts/${legacyId}`)).json().legacy, true);
      const migrated = await migrator.withTenant(A, s => migrateLegacyAlerts(s, () => w.clock.current));
      assert.deepEqual(migrated, { migrated: [legacyId], kept: [brokenId] });
      // Again, nothing changes: the convert is no longer a legacy; the one without consultation remains from outside.
      assert.deepEqual(await migrator.withTenant(A, s => migrateLegacyAlerts(s, () => w.clock.current)), { migrated: [], kept: [brokenId] });
      const audited = await migrator.withTenant(A, s => s.query("SELECT subject_id FROM fundacao.audit WHERE tenant_id=$1 AND operation='alerts.migrated' AND resource_id=$2", [A, legacyId]));
      assert.deepEqual(audited.rows, [{ subject_id: 'system-installer' }]);
    } finally { await migrator.close(); }
    const converted = await call('GET', `/v1/alerts/${legacyId}`);
    assert.equal(converted.statusCode, 200, converted.body);
    assert.deepEqual([converted.json().legacy, converted.json().sql, converted.json().query.id, converted.json().revision, converted.json().name],
      [false, `SELECT count(*) AS n FROM "${dataset.id}"`, `sample-alert-${legacyId}`, 2, 'Total legado']);
    assert.equal((await call('GET', `/v1/alerts/${legacyId}`, undefined, 'carol')).statusCode, 404);
    // Version history: Conversion is a new version (from system-installer) and the old version also shows SQL of query, without returning to legacy in Restore.
    const convertedVersions = (await call('GET', `/v1/alerts/${legacyId}/versions`)).json().items;
    assert.deepEqual(convertedVersions.map((v: { version: number; savedBy: string; sql: string }) => [v.version, v.savedBy, v.sql]),
      [[2, 'system-installer', `SELECT count(*) AS n FROM "${dataset.id}"`], [1, 'ana', `SELECT count(*) AS n FROM "${dataset.id}"`]]);
    // The query saved remains of the person, intact.
    assert.equal(unwrap(await w.app.withTenant(A, s => w.queries.get(s, identityOf(A, 'ana', { groups: ['analysts'] }), saved.ref.id, saved.ref.version, ctx))).sql, `SELECT count(*) AS n FROM "${dataset.id}"`);
    // The convert is an alert like the others: SQL changes by the editor.
    const reedited = await call('PATCH', `/v1/alerts/${legacyId}`, { sql: 'SELECT 7 AS n' }, 'ana', { 'idempotency-key': 'legacy-edit', 'if-match': '"2"' });
    assert.equal(reedited.statusCode, 200, reedited.body);
    assert.deepEqual([reedited.json().sql, reedited.json().query.id], ['SELECT 7 AS n', `sample-alert-${legacyId}.3`]);
    // Workspace › Type: The entry of Workspace says the convert is new alert.
    const alertKind = async (id: string) => unwrap(await w.app.withTenant(A, s => w.catalog.getWorkspaceEntry(s, identityOf(A, 'ana', { groups: ['analysts'] }), id, ctx))).alertKind;
    assert.deepEqual([await alertKind(legacyId), await alertKind(alert.ref.id)], ['alert', 'alert']);

    // List Filters (ALR-03): Owned by me, Modified since and Status; without Legacy tab, nothing converted appears as legacy.
    const ids = async (query: string, who = 'ana') => (await call('GET', `/v1/alerts${query}`, undefined, who)).json().items.map((a: { ref: { id: string } }) => a.ref.id);
    assert.deepEqual(await ids('?type=legacy'), []);
    assert.deepEqual((await ids('?type=alert')).sort(), [alert.ref.id, legacyId].sort());
    assert.deepEqual(await ids('?owner=me', 'bia'), []);
    assert.deepEqual(await ids('?type=alert', 'bia'), [alert.ref.id]);
    assert.deepEqual(await ids(`?modifiedSince=${encodeURIComponent('2099-01-01T00:00:00Z')}`), []);
    assert.deepEqual((await ids('?status=not_run')).sort(), [alert.ref.id, legacyId].sort());
    assert.equal((await call('GET', '/v1/alerts?status=talvez')).statusCode, 400);
    assert.equal((await call('GET', '/v1/alerts?type=old')).statusCode, 400);

    // Run as (ALR-22): Workspace administrator chooses someone else; the evaluation runs like it.
    const dora = await call('POST', '/v1/alerts', { ...body, name: 'Como Bia', runAs: 'bia' }, 'dora', { 'idempotency-key': 'dora' });
    assert.equal(dora.statusCode, 201, dora.body);
    assert.deepEqual([dora.json().runAs, dora.json().runAsKind, dora.json().ownerSubjectId], ['bia', 'human', 'dora']);
    await tick();
    const doraRun = (await history(dora.json().ref.id, identityOf(A, 'dora', { groups: ['analysts', 'admin'] })))[0]!.run!.id;
    const principal = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [doraRun]))).rows[0]!.spec.principal;
    assert.equal(principal.subjectId, 'bia');
    await complete(doraRun, [['3']]);
    await tick();
    assert.equal((await call('GET', `/v1/alerts/${dora.json().ref.id}`, undefined, 'dora')).json().status, 'triggered');
    assert.equal((await call('POST', `/v1/alerts/${dora.json().ref.id}/pause`, {}, 'dora', { 'idempotency-key': 'dora-pause', 'if-match': '"1"' })).statusCode, 201);

    // DAT-321: Run as guard whoever chose it and that is checked again. Anyone who only edits the alert does not take over the Run as of someone else by exchanging SQL.
    const viaBia = await call('POST', '/v1/alerts', { ...body, name: 'Como Bia 2', runAs: 'bia' }, 'dora', { 'idempotency-key': 'dora-2' });
    assert.equal(viaBia.statusCode, 201, viaBia.body);
    const viaBiaUrl = `/v1/alerts/${viaBia.json().ref.id}`;
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-alert-write', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'automation', id: viaBia.json().ref.id }, operations: ['read', 'write'] }));
    const authorOf = async (id: string) => (await w.app.withTenant(A, s => s.query('SELECT run_as_author, revision FROM acoes.automations WHERE automation_id=$1', [id]))).rows[0]!;
    assert.equal((await authorOf(viaBia.json().ref.id)).run_as_author.subjectId, 'dora', 'Run author as recorded');
    // Ana (written, without being administrator) changes only SQL: 404, nothing changes. The condition and parameters follow the same rule.
    assert.equal((await call('PATCH', viaBiaUrl, { sql: 'SELECT 99 AS n' }, 'ana', { 'idempotency-key': 'ana-sql-bia', 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('PATCH', viaBiaUrl, { condition: { ...average, value: { type: 'integer', value: '1' } } }, 'ana', { 'idempotency-key': 'ana-cond-bia', 'if-match': '"1"' })).statusCode, 404);
    const emptyResultEdit = await call('PATCH', viaBiaUrl, { emptyResultState: 'ok' }, 'ana', { 'idempotency-key': 'ana-empty-result-bia', 'if-match': '"1"' });
    assert.equal(emptyResultEdit.statusCode, 404, emptyResultEdit.body);
    assert.equal((await authorOf(viaBia.json().ref.id)).revision, 1);
    // The refusal leaves the next version available, without requiring an intermediate rescue.
    const doraEdit = await call('PATCH', viaBiaUrl, { sql: 'SELECT 5 AS n' }, 'dora', { 'idempotency-key': 'dora-sql-bia', 'if-match': '"1"' });
    assert.equal(doraEdit.statusCode, 200, doraEdit.body);
    assert.equal((await authorOf(viaBia.json().ref.id)).run_as_author.subjectId, 'dora');
    const resultTabs = [{ id: 'counter-n', title: 'Contagem', kind: 'counter', mapping: { value: 'n' } }];
    const presentation = await call('PATCH', viaBiaUrl, { resultTabs }, 'ana', { 'idempotency-key': 'ana-result-tabs-bia', 'if-match': '"2"' });
    assert.equal(presentation.statusCode, 200, presentation.body);
    assert.deepEqual(presentation.json().resultTabs, resultTabs);
    assert.equal((await authorOf(viaBia.json().ref.id)).run_as_author.subjectId, 'dora');
    // Restore a version with this Run as also asks the right to assign it (ana has not).
    assert.equal((await call('POST', `${viaBiaUrl}/versions/1/restore`, {}, 'ana', { 'idempotency-key': 'ana-restore-bia', 'if-match': '"3"' })).statusCode, 404);

    // Grant access to this case before the tick that admits the execution used in Notify.
    // Run as default is owner. Having write access allows editing metadata, but does not change or restore SQL running like owner.
    const owned = await call('POST', '/v1/alerts', { ...body, name: 'Run as padrão' }, 'dora', { 'idempotency-key': 'default-run-as' });
    assert.equal(owned.statusCode, 201, owned.body);
    const ownedId = owned.json().ref.id, ownedUrl = `/v1/alerts/${ownedId}`;
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'ana-default-alert-write', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'automation', id: ownedId }, operations: ['read', 'write'] }));
    const metadata = await call('PATCH', ownedUrl, { resultTabs }, 'ana', { 'idempotency-key': 'ana-default-meta', 'if-match': '"1"' });
    assert.equal(metadata.statusCode, 200, metadata.body);
    const deniedEdit = await call('PATCH', ownedUrl, { sql: 'SELECT 6 AS n' }, 'ana', { 'idempotency-key': 'ana-default-edit', 'if-match': '"2"' });
    const deniedRestore = await call('POST', `${ownedUrl}/versions/1/restore`, {}, 'ana', { 'idempotency-key': 'ana-default-restore', 'if-match': '"2"' });
    assert.deepEqual([deniedEdit.statusCode, deniedRestore.statusCode], [404, 404]);
    const ownerEdit = await call('PATCH', ownedUrl, { sql: 'SELECT 7 AS n' }, 'dora', { 'idempotency-key': 'dora-default-edit', 'if-match': '"2"' });
    assert.equal(ownerEdit.statusCode, 200, ownerEdit.body);
    const ownerRestore = await call('POST', `${ownedUrl}/versions/1/restore`, {}, 'dora', { 'idempotency-key': 'dora-default-restore', 'if-match': '"3"' });
    assert.equal(ownerRestore.statusCode, 200, ownerRestore.body);
    assert.equal((await call('POST', `${ownedUrl}/pause`, {}, 'dora', { 'idempotency-key': 'default-alert-pause', 'if-match': '"4"' })).statusCode, 201);

    // Dora loses administration: in the next evaluation Run as de bia is no longer valid and the evaluation ends in error of access, without running as bia.
    await w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: ['analysts'] }));
    w.runs.advance(60);
    await tick();
    const afterDemotion = (await history(viaBia.json().ref.id, identityOf(A, 'dora', { groups: ['analysts'] })))[0];
    assert.ok(afterDemotion && afterDemotion.status === 'error' && afterDemotion.run === null, 'without the right to assign, the alert does not run like a');
    await w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: ['analysts', 'admin'] }));
    // A Run legacy can be explicitly confirmed without changing the chosen identity.
    await w.app.withTenant(A, s => s.query('UPDATE acoes.automations SET run_as_author=NULL WHERE automation_id=$1', [viaBia.json().ref.id]));
    const unconfirmedEdit = await call('PATCH', viaBiaUrl, { sql: 'SELECT 6 AS n' }, 'dora', { 'idempotency-key': 'edit-unconfirmed-run-as', 'if-match': '"3"' });
    assert.equal(unconfirmedEdit.statusCode, 409, unconfirmedEdit.body);
    assert.equal((await authorOf(viaBia.json().ref.id)).run_as_author, null);
    const confirmLegacy = await call('PATCH', viaBiaUrl, { runAs: 'bia' }, 'dora', { 'idempotency-key': 'confirm-legacy-run-as', 'if-match': '"3"' });
    assert.equal(confirmLegacy.statusCode, 200, confirmLegacy.body);
    assert.equal((await authorOf(viaBia.json().ref.id)).run_as_author.subjectId, 'dora');
    // Pause this alert: the rest of the test counts the executions of the other.
    const pausedViaBia = await call('POST', `${viaBiaUrl}/pause`, {}, 'dora', { 'idempotency-key': 'dora-pause-2', 'if-match': `"${(await authorOf(viaBia.json().ref.id)).revision}"` });
    assert.equal(pausedViaBia.statusCode, 201, pausedViaBia.body);

    // Notify (ALR-10/11/13): Workspace destination; Always warns all Triggered rating; return to OK also warns.
    const notify = await call('PATCH', url, { notification: { frequency: 'always', notifyOnOk: true, destinations: ['dest-1'] } }, 'ana', { 'idempotency-key': 'notify', 'if-match': '"3"' });
    assert.equal(notify.statusCode, 200, notify.body);
    for (const [value, status] of [['3', 'triggered'], ['5', 'triggered'], ['1', 'ok']] as const) {
      w.runs.advance(60);
      await tick();
      const pending = (await history(alert.ref.id))[0]!;
      assert.equal(pending.status, 'pending');
      await complete(pending.run!.id, [[value]]);
      await tick();
      assert.equal((await history(alert.ref.id))[0]!.status, status);
    }
    assert.deepEqual(enqueued.map(e => [e.destinationId, e.alertId, e.subject]), [['dest-1', alert.ref.id, 'ana'], ['dest-1', alert.ref.id, 'ana'], ['dest-1', alert.ref.id, 'ana']]);
    const items = await history(alert.ref.id);
    assert.deepEqual(items.map(h => [h.status, h.notification?.event, h.notification?.destinations?.[0]?.deliveryId]), [['ok', 'ok', 'delivery-3'], ['triggered', 'triggered', 'delivery-2'], ['triggered', 'triggered', 'delivery-1']]);
    // History Filters (ALR-20): Status, Start and End.
    const filtered = async (query: string, who = 'ana') => (await call('GET', `${url}/history${query}`, undefined, who)).json().items.map((h: { status: string }) => h.status);
    assert.deepEqual(await filtered('?status=ok'), ['ok']);
    assert.deepEqual(await filtered('?status=triggered', 'bia'), ['triggered', 'triggered']);
    assert.deepEqual(await filtered(`?from=${encodeURIComponent('2026-10-22T12:02:00Z')}`), ['ok', 'triggered']);
    assert.deepEqual(await filtered(`?to=${encodeURIComponent('2026-10-22T12:01:30Z')}`), ['triggered']);
    assert.equal((await call('GET', `${url}/history?from=ontem`)).statusCode, 400);
    assert.equal((await call('GET', `${url}/history?status=ok`, undefined, 'carol')).statusCode, 404);
    assert.deepEqual(await ids('?status=ok'), [alert.ref.id]);

    // Without the notifications queue installed, choosing destination receives a clear message.
    const plain = createAlertsService(options);
    await assert.rejects(w.app.withTenant(A, s => plain.create(s, identityOf(A, 'ana', { groups: ['analysts'] }), { ...body, notification: { frequency: 'once', destinations: ['dest-1'] } }, 'plain', ctx)),
      (error: Refusal) => error.status === 503 && error.extras?.message === 'Notification destinations are not configured in this installation.');

    // Comments (ALR-17): Those who read the alert comment; those who do not read receive 404.
    const thread = await call('POST', `${url}/comment-threads`, { text: 'Conferir o limite' }, 'bia', { 'idempotency-key': 'thread' });
    assert.equal(thread.statusCode, 201, thread.body);
    assert.equal(thread.json().kind, 'alert');
    assert.equal((await call('POST', `${url}/comment-threads`, { text: 'Oi' }, 'carol', { 'idempotency-key': 'thread-carol' })).statusCode, 404);
    assert.equal((await call('GET', `${url}/comment-threads`, undefined, 'carol')).statusCode, 404);
    assert.equal((await call('GET', `${url}/comment-threads`)).json().items[0].comments[0].text, 'Conferir o limite');
    assert.equal((await fastify.inject({ method: 'GET', url: `${url}/presence`, headers: { authorization: `Bearer ${tokens.ana}` } })).statusCode, 404);

    // The executable confirms the same choice after the previous author's revocation without saving another SQL.
    const viaBiaId = viaBia.json().ref.id;
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bia-own-run-as', workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'automation', id: viaBiaId }, operations: ['read', 'write'] });
      await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'dora', subjectKind: 'human', groups: ['analysts'] });
    });
    const previous = await authorOf(viaBiaId);
    assert.equal(previous.run_as_author.subjectId, 'dora');
    const confirmed = await call('PATCH', viaBiaUrl, { runAs: 'bia' }, 'bia', { 'idempotency-key': 'bia-reconfirm-run-as', 'if-match': `"${previous.revision}"` });
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.deepEqual([confirmed.json().runAs, confirmed.json().sql, confirmed.json().query], ['bia', doraEdit.json().sql, doraEdit.json().query]);
    assert.equal((await authorOf(viaBiaId)).run_as_author.subjectId, 'bia');
    const evaluation = await call('POST', `${viaBiaUrl}/evaluations`, {}, 'bia', { 'idempotency-key': 'bia-evaluate-reconfirmed', 'if-match': confirmed.headers.etag as string });
    assert.equal(evaluation.statusCode, 201, evaluation.body);
    assert.equal(evaluation.json().status, 'pending', evaluation.body);
    const resumed = (await w.app.withTenant(A, s => s.query('SELECT spec FROM fundacao.runs WHERE run_id=$1', [evaluation.json().run.id]))).rows[0]!;
    assert.equal(resumed.spec.principal.subjectId, 'bia');

    // Versions and edits are in the tenant: RLS forced and nothing visible from another tenant.
    const isolation = await w.runs.testDb.admin.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='acoes.alert_versions'::regclass");
    assert.deepEqual(isolation.rows[0], { relrowsecurity: true, relforcerowsecurity: true });
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT * FROM acoes.alert_versions'))).rows.length, 0);
    assert.deepEqual(unexpected, []);
  } finally {
    await fastify.close();
    await idp.stop();
    await w.close();
  }
});
