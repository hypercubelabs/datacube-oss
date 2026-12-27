// R2A (DAT-277): Location of the alert list (ALR-03), people in Notify (ALR-10), result variables in Customize template (ALR-14) and
// result tabs recorded with alert (ALR-15). Real PostgreSQL, with 401, 403, 404, who does not read the folder and other tenant.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { unwrap } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AlertRequest, SnapshotCommit } from '@datacube/contracts-ts';
import { createIdentityService, grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { publishPolicy } from '@datacube/policy';
import { buildApp } from '../../../api/src/app.ts';
import alertsModule from '../../../api/src/modules/alerts.ts';
import { buildWorld, A, B, WS, identityOf, ctx, worker } from '../../../queries/test/pg/world.ts';
import { createAlertsService } from '../../src/index.ts';
import type { AlertDelivery, AlertNotifier } from '../../src/index.ts';

test('R2A: Location, people in Notify, result variables and warning result tabs', async () => {
  const w = await buildWorld();
  const idp = await TestIdp.start();
  const unexpected: unknown[] = [];
  let smtp = false;
  const mails: { to: string[]; delivery: AlertDelivery; key: string; sender: string }[] = [];
  const queued: { destinationId: string; delivery: AlertDelivery }[] = [];
  // Owner port of notifications: no e-mail destination released, refusal with motive (such as the real queue); with it, log the shipment.
  const notifier: AlertNotifier = {
    async check(_s, _i, destinationId) { if (destinationId !== 'dest-1') throw new Refusal(404, 'not_found'); },
    async enqueue(_s, _i, destinationId, delivery) { queued.push({ destinationId, delivery }); return `delivery-${queued.length}`; },
    async checkMail() { if (!smtp) throw new Refusal(422, 'capability_unsupported', [{ field: 'notification.users', reason: 'unsupported' }], { message: 'No email (SMTP) notification destination is set up or shared with you, so people cannot be notified by email.' }); },
    async mail(_s, i, to, delivery, key) { mails.push({ to, delivery, key, sender: i.principal.subjectId }); return `mail-${mails.length}`; },
  };
  const service = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current, notifier });
  const fastify = buildApp({ modules: [alertsModule], context: { readiness: [], db: w.app, runs: w.runs.runs, alerts: service,
    security: { identity: createIdentityService({ config: idp.config() }), policy: { versionKey: w.policyKey }, catalog: w.catalog, search: createSearchService({ cursorKey: randomBytes(32), policyVersionKey: w.policyKey }) } }, onError: error => unexpected.push(error) });
  try {
    await fastify.ready();
    for (const tenant of [A, B]) await w.app.withTenant(tenant, async s => {
      for (const subject of ['ana', 'bia']) await grantMembership(s, adminContext(tenant, WS), { workspaceId: WS, subjectId: subject, subjectKind: 'human', groups: ['analysts'] });
      await grantMembership(s, adminContext(tenant, WS), { workspaceId: WS, subjectId: 'carol', subjectKind: 'human', groups: ['others'] });
    });
    // E-mail of the registration: ana and bia have local account; carol is workspace but has no e-mail.
    await w.app.withTenant(A, async s => {
      for (const who of ['ana', 'bia']) await s.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id) VALUES ($1,$2,$3,$4)', [A, `${who}@example.invalid`, `user-${who}`, who]);
    });
    await w.allow(A, []);
    await w.allow(B, []);
    const tokens = Object.fromEntries(await Promise.all([['ana', A], ['bia', A], ['carol', A], ['bruno', B]].map(async ([sub, tenant]) => [sub, await idp.token({ sub: sub!, tenant: tenant!, scope: 'datacube.read', claims: { auth_time: Math.floor(Date.now() / 1000) } })] as const)));
    await w.app.withTenant(B, s => grantMembership(s, adminContext(B, WS), { workspaceId: WS, subjectId: 'bruno', subjectKind: 'human', groups: ['analysts'] }));
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown, who = 'ana', headers: Record<string, string> = {}) => fastify.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }) });
    async function complete(runId: string, rows: string[][]) {
      const claim = (await w.runs.claim(A, worker))!;
      assert.equal(claim.run.ref.id, runId);
      await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
      const attachment = { columns: [{ name: 'region', type: 'string', nullable: true }, { name: 'n', type: 'integer', nullable: true }], rows };
      const sum = digest(attachment);
      const commit: SnapshotCommit = { dataset: { tenantId: A, workspaceId: WS, kind: 'run', id: runId, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: sum, runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: `commit-${runId}`, validatedOutputDigest: sum };
      await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, commit, { key: commit.idempotencyKey, requestId: 'commit-alert', attachment }));
    }
    const ana = identityOf(A, 'ana', { groups: ['analysts'] });
    const history = async (id: string) => unwrap(await w.app.withTenant(A, s => service.history(s, ana, id, {}, ctx))).items;

    for (const url of ['/v1/alerts?parentId=x', '/v1/alerts?parentId=x&type=alert']) assert.equal((await fastify.inject({ method: 'GET', url })).statusCode, 401);

    const tab = { id: 'tab-1', title: 'Por região', kind: 'bar', mapping: { x: 'region', y: ['n'] } };
    const body: AlertRequest = { name: 'Vendas', sql: "SELECT 'Sul' AS region, 3 AS n", parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 },
      condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' }, aggregation: 'sum' }, schedule: { startAt: w.clock.current.toISOString(), intervalSeconds: 60 },
      resultTabs: [tab] } as AlertRequest;

    // Result tabs (ALR-15): recorded with alert, in each version; repeated id is 400; Restore returns the version tabs.
    assert.equal((await call('POST', '/v1/alerts', { ...body, resultTabs: [tab, { ...tab, title: 'Outra' }] }, 'ana', { 'idempotency-key': 'dup-tabs' })).statusCode, 400);
    assert.equal((await call('POST', '/v1/alerts', { ...body, resultTabs: [{ ...tab, kind: 'pizza' }] }, 'ana', { 'idempotency-key': 'bad-tab' })).statusCode, 400);
    const created = await call('POST', '/v1/alerts', body, 'ana', { 'idempotency-key': 'create' });
    assert.equal(created.statusCode, 201, created.body);
    const alert = created.json();
    const url = `/v1/alerts/${alert.ref.id}`;
    assert.deepEqual(alert.resultTabs, [tab]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'bia-alert-view', workspaceId: WS, subject: { kind: 'human', id: 'bia' }, resource: { kind: 'automation', id: alert.ref.id }, operations: ['read'] }));
    const counter = { id: 'tab-2', title: 'Total', kind: 'counter', mapping: { value: 'n' } };
    assert.equal((await call('PATCH', url, { resultTabs: [tab, counter] }, 'bia', { 'idempotency-key': 'tabs-bia', 'if-match': '"1"' })).statusCode, 403);
    assert.equal((await call('PATCH', url, { resultTabs: [tab, counter] }, 'carol', { 'idempotency-key': 'tabs-carol', 'if-match': '"1"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, { resultTabs: [tab, counter] }, 'bruno', { 'idempotency-key': 'tabs-bruno', 'if-match': '"1"' })).statusCode, 404);
    const tabbed = await call('PATCH', url, { resultTabs: [tab, counter] }, 'ana', { 'idempotency-key': 'tabs', 'if-match': '"1"' });
    assert.equal(tabbed.statusCode, 200, tabbed.body);
    assert.deepEqual((await call('GET', url, undefined, 'bia')).json().resultTabs, [tab, counter]);
    assert.deepEqual((await call('GET', `${url}/versions`)).json().items.map((v: { version: number; resultTabs?: unknown[] }) => [v.version, v.resultTabs?.length]), [[2, 2], [1, 1]]);
    const restored = await call('POST', `${url}/versions/1/restore`, {}, 'ana', { 'idempotency-key': 'restore', 'if-match': '"2"' });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.deepEqual(restored.json().resultTabs, [tab]);

    // Location (ALR-03): the folder and subfolders; those who do not read the folder and other tenant receive an empty list; invalid id is 400.
    const home = (await w.app.withTenant(A, s => s.query<{ parent_id: string }>('SELECT parent_id FROM fundacao.assets WHERE asset_id=$1', [alert.ref.id]))).rows[0]!.parent_id;
    const folder = unwrap(await w.app.withTenant(A, s => w.catalog.createFolder(s, ana, { name: 'Vendas Sul', parent: { tenantId: A, workspaceId: WS, kind: 'folder', id: home, version: 'current' } }, 'folder', ctx)));
    const inner = await call('POST', '/v1/alerts', { ...body, name: 'Vendas na pasta', parentId: folder.ref.id, schedule: { startAt: new Date(w.clock.current.getTime() + 86_400_000).toISOString(), intervalSeconds: 3600 } }, 'ana', { 'idempotency-key': 'inner' });
    assert.equal(inner.statusCode, 201, inner.body);
    const ids = async (query: string, who = 'ana') => { const r = await call('GET', `/v1/alerts${query}`, undefined, who); assert.equal(r.statusCode, 200, r.body); return r.json().items.map((a: { ref: { id: string } }) => a.ref.id).sort(); };
    assert.deepEqual(await ids(`?parentId=${home}`), [alert.ref.id, inner.json().ref.id].sort());
    assert.deepEqual(await ids(`?parentId=${folder.ref.id}`), [inner.json().ref.id]);
    assert.deepEqual(await ids(`?parentId=${folder.ref.id}&type=legacy`), []);
    assert.deepEqual(await ids(`?parentId=${home}`, 'bia'), []);
    assert.deepEqual(await ids(`?parentId=${home}`, 'carol'), []);
    assert.deepEqual(await ids(`?parentId=${home}`, 'bruno'), []);
    assert.deepEqual(await ids('?parentId=nao-existe'), []);
    assert.deepEqual(await ids(''), [alert.ref.id, inner.json().ref.id].sort());
    assert.equal((await call('GET', '/v1/alerts?parentId=..%2Fx')).statusCode, 400);

    // People in Notify (ALR-10): no e-mail destination released, 422 with motive; who is not of workspace, 404; reader, 403.
    const people = { notification: { frequency: 'always', users: ['bia', 'carol'], template: { subject: '{{ALERT_NAME}} {{ALERT_STATUS}}: {{QUERY_RESULT_VALUE}}', body: 'Colunas {{QUERY_RESULT_COLS}}\n{{QUERY_RESULT_TABLE}}' } } };
    const noSmtp = await call('PATCH', url, people, 'ana', { 'idempotency-key': 'people-no-smtp', 'if-match': '"3"' });
    assert.equal(noSmtp.statusCode, 422, noSmtp.body);
    assert.match(noSmtp.body, /No email \(SMTP\) notification destination/);
    smtp = true;
    assert.equal((await call('PATCH', url, { notification: { frequency: 'always', users: ['zeca'] } }, 'ana', { 'idempotency-key': 'people-outsider', 'if-match': '"3"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, { notification: { frequency: 'always', users: ['bruno'] } }, 'ana', { 'idempotency-key': 'people-tenant', 'if-match': '"3"' })).statusCode, 404);
    assert.equal((await call('PATCH', url, people, 'bia', { 'idempotency-key': 'people-bia', 'if-match': '"3"' })).statusCode, 403);
    assert.equal((await call('PATCH', url, { notification: { frequency: 'always', users: ['bia', 'bia'] } }, 'ana', { 'idempotency-key': 'people-dup', 'if-match': '"3"' })).statusCode, 400);
    const notify = await call('PATCH', url, people, 'ana', { 'idempotency-key': 'people', 'if-match': '"3"' });
    assert.equal(notify.statusCode, 200, notify.body);
    assert.deepEqual(notify.json().notification.users, ['bia', 'carol']);

    // The evaluation sends a e-mail to those who have e-mail in the registry, such as the alert owner; those who do not have not_found in the history.
    await w.app.withTenant(A, s => service.tick(s, ctx));
    const pending = (await history(alert.ref.id))[0]!;
    assert.equal(pending.status, 'pending');
    await complete(pending.run!.id, [['Sul <b>', '3'], ['Norte', '4']]);
    await w.app.withTenant(A, s => service.tick(s, ctx));
    const evaluated = (await history(alert.ref.id))[0]!;
    assert.equal(evaluated.status, 'triggered');
    assert.deepEqual(mails, [{ to: ['bia@example.invalid'], delivery: { alertId: alert.ref.id, evaluationId: evaluated.id, event: 'triggered' }, key: `alert-mail-${evaluated.id}`, sender: 'ana' }]);
    assert.deepEqual(evaluated.notification?.users, [{ subjectId: 'bia', deliveryId: 'mail-1', errorCode: null }, { subjectId: 'carol', deliveryId: null, errorCode: 'not_found' }]);
    assert.deepEqual((await call('GET', `${url}/history`, undefined, 'bia')).json().items[0].notification.users.map((u: { subjectId: string }) => u.subjectId), ['bia', 'carol']);

    // Results variables (ALR-14): read from the evaluation run at the time of submission, as who enfilarou; the table goes in HTML escaped only in e-mail.
    const message = await w.app.withTenant(A, s => service.notificationEvent(s, ana, alert.ref.id, evaluated.id, 'triggered', 'https://dc.example/#/alerts', ctx));
    assert.equal(message?.subject, 'Vendas TRIGGERED: 7');
    assert.equal(message?.body, 'Colunas ["region","n"]\nregion | n\nSul <b> | 3\nNorte | 4');
    assert.ok(message?.html?.includes('<td style="border:1px solid #ccc;padding:4px">Sul &lt;b&gt;</td>'), message?.html);
    // Event that is not the evaluation, evaluation of another alert, who does not read the alert and another tenant: nothing.
    assert.equal(await w.app.withTenant(A, s => service.notificationEvent(s, ana, alert.ref.id, evaluated.id, 'ok', 'L', ctx)), null);
    assert.equal(await w.app.withTenant(A, s => service.notificationEvent(s, ana, inner.json().ref.id, evaluated.id, 'triggered', 'L', ctx)), null);
    assert.equal(await w.app.withTenant(A, s => service.notificationEvent(s, identityOf(A, 'carol', { groups: ['others'] }), alert.ref.id, evaluated.id, 'triggered', 'L', ctx)), null);
    assert.equal(await w.app.withTenant(B, s => service.notificationEvent(s, identityOf(B, 'bruno', { groups: ['analysts'] }), alert.ref.id, evaluated.id, 'triggered', 'L', ctx)), null);

    // Destinations and people together: each destination has its own delivery and the e-mail to the people is one.
    const both = await call('PATCH', url, { notification: { ...people.notification, destinations: ['dest-1'], users: ['bia'] } }, 'ana', { 'idempotency-key': 'both', 'if-match': '"4"' });
    assert.equal(both.statusCode, 200, both.body);
    w.runs.advance(60);
    await w.app.withTenant(A, s => service.tick(s, ctx));
    const second = (await history(alert.ref.id))[0]!;
    await complete(second.run!.id, [['Sul', '9']]);
    await w.app.withTenant(A, s => service.tick(s, ctx));
    const notified = (await history(alert.ref.id))[0]!;
    assert.deepEqual([notified.notification?.destinations, notified.notification?.users], [[{ destinationId: 'dest-1', deliveryId: 'delivery-1', errorCode: null }], [{ subjectId: 'bia', deliveryId: 'mail-2', errorCode: null }]]);
    assert.deepEqual(queued, [{ destinationId: 'dest-1', delivery: { alertId: alert.ref.id, evaluationId: notified.id, event: 'triggered' } }]);

    // Without the notifications queue installed, choosing people gets a clear message.
    const plain = createAlertsService({ policy: { versionKey: w.policyKey }, queries: w.queries, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
    await assert.rejects(w.app.withTenant(A, s => plain.create(s, ana, { ...body, notification: { frequency: 'once', users: ['bia'] } }, 'plain', ctx)),
      (error: Refusal) => error.status === 503 && error.extras?.message === 'Email notifications are not configured in this installation.');
    // Nothing from Tenant A shows up on B.
    assert.equal((await w.app.withTenant(B, s => s.query("SELECT * FROM acoes.alert_history WHERE notification_users <> '[]'::jsonb"))).rows.length, 0);
    assert.deepEqual(unexpected, []);
  } finally {
    await fastify.close();
    await idp.stop();
    await w.close();
  }
});
