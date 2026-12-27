import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { DashboardNotifier } from '../../src/index.ts';
import { createAppsService } from '@datacube/apps';
import { createDashboardsService } from '../../src/index.ts';
import { createJobScanner } from '../../../jobs/src/index.ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { A, B, WS, buildWorld, ctx, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';

test('schedule: System scanner discovers tenant, default filter is turned on and RLS does not leak another tenant', async () => {
  const w = await buildWorld(); const scanner = createJobScanner({ connectionString: w.runs.testDb.systemUrl });
  try {
    const ana = identityOf(A, 'ana');
    await w.app.withTenant(A, s => grantMembership(s, { actor: adminContext(A, WS).actor, requestId: 'agenda-membership' }, { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] }));
    const orders = await w.dataset(A, 'PedidosAgenda', ordersSchema); await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'apps-agenda', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const parameters = { schema: { schemaVersion: 'v1', columns: [{ name: 'region', type: 'string', nullable: false }] }, schemaDigest: '' }; parameters.schemaDigest = digest(parameters.schema);
    const query = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'agenda-region', sql: `SELECT region FROM "${orders.id}" WHERE region=$region`, dialect: 'duckdb', parameters, datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'agenda-query', ctx)));
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: async () => { throw new Error('not used'); }, countObjects: async () => { throw new Error('not used'); } }, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current });
    const created = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { title: 'Agenda', filters: [{ column: 'region', type: 'string', default: { type: 'string', value: 'BR' } }], pages: [{ id: 'p', title: 'P', widgets: [{ id: 'w', title: 'W', kind: 'table', query: query.ref, mapping: { columns: ['region'] } }] }] }, 'agenda-create', ctx)));
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, created.application.ref.id, 1, 'agenda-publish', ctx)));
    const id = created.application.ref.id;
    const scheduled = unwrap(await w.app.withTenant(A, s => dashboards.schedule(s, ana, id, { cron: '*/5 * * * *', timezone: 'UTC' }, published.application.revision, 'agenda-schedule', ctx)));
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'agenda-reader', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] }));
    const bob = identityOf(A, 'bob', { groups: [] });
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, bob, id, ctx))).items.map(item => item.revision), [scheduled.revision]);
    const refused = await w.app.withTenant(A, s => dashboards.setScheduleState(s, bob, id, 'paused', scheduled.revision, 'reader-pause', ctx));
    assert.ok(refused instanceof Denied && refused.refusal.status === 404);
    const refusedDelete = await w.app.withTenant(A, s => dashboards.removeSchedule(s, bob, id, scheduled.revision, 'reader-delete', ctx));
    assert.ok(refusedDelete instanceof Denied && refusedDelete.refusal.status === 404);
    w.clock.current = new Date(w.clock.current.getTime() + 360_000);
    assert.ok((await scanner.tenants(w.clock.current)).includes(A));
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    const run = await w.app.withTenant(A, s => s.query("SELECT spec FROM fundacao.runs ORDER BY queued_at DESC LIMIT 1"));
    assert.equal((run.rows[0]!.spec as { parameters: { region: { value: string } } }).parameters.region.value, 'BR');
    assert.equal((await w.app.withTenant(B, s => s.query('SELECT * FROM aplicacoes_dashboards.dashboard_schedules'))).rowCount, 0);
    const count = (await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
    await w.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana' }));
    w.clock.current = new Date(w.clock.current.getTime() + 360_000);
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n, count);
    const paused = (await w.app.withTenant(A, s => s.query('SELECT state,revision FROM aplicacoes_dashboards.dashboard_schedules'))).rows[0]!;
    assert.equal(paused.state, 'paused');
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='dashboards.schedule.paused.automatic'"))).rows[0]!.n, 1);
    await w.app.withTenant(A, s => grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'] }));
    assert.equal(await w.app.withTenant(A, s => dashboards.removeSchedule(s, ana, id, paused.revision, 'delete-agenda', ctx)), undefined);
    assert.equal(await w.app.withTenant(A, s => dashboards.removeSchedule(s, ana, id, paused.revision, 'delete-agenda', ctx)), undefined);
    // No agenda: empty list, not 404 (the Schedule dialog opens without error).
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, ana, id, ctx))), { items: [], canManage: true });
  } finally { await scanner.close(); await w.close(); }
});

// R3B (DSH-18): Subscribers from the agenda, as in the reference: people from workspace (e-mail by SMTP of a released destination) and notification destinations.
test('subscribers: no notifications is 503; destination without Can use and outside person are 404; without SMTP is 422; refresh warns each subscriber and refusal of one does not undo the rest', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana');
    await w.app.withTenant(A, async s => {
      for (const who of ['ana', 'carla']) {
        await grantMembership(s, { actor: adminContext(A, WS).actor, requestId: `sub-membership-${who}` }, { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: ['analysts'] });
        await s.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id) VALUES ($1,$2,$3,$4)', [A, `${who}@example.invalid`, `user-${who}`, who]);
      }
    });
    const orders = await w.dataset(A, 'PedidosAssinantes', ordersSchema); await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'apps-assinantes', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] }));
    const query = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'assinantes-region', sql: `SELECT region FROM "${orders.id}"`, dialect: 'duckdb', datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'assinantes-query', ctx)));
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: async () => { throw new Error('not used'); }, countObjects: async () => { throw new Error('not used'); } }, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current });
    const options = { apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current };
    // False notifier: records calls; 'repeated' fails to send after an SQL error (the save point needs to clear the transaction).
    let mailReady = false, emailsOn = true; const calls: Array<{ kind: string; target: string | string[]; key: string; who: string }> = [];
    const notifier: DashboardNotifier = {
      check: async (_s, _i, id) => { if (!['canal', 'revogado'].includes(id)) throw new Refusal(404, 'not_found'); },
      checkMail: async () => { if (!mailReady) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'unsupported' }]); },
      enqueue: async (s, i, id, dashboardId, key) => {
        if (id === 'revogado') { try { await s.query('SELECT 1/0'); } catch { throw new Refusal(404, 'not_found'); } }
        assert.equal(dashboardId, created.application.ref.id); calls.push({ kind: 'destination', target: id, key, who: i.principal.subjectId }); return `delivery-${calls.length}`;
      },
      mail: async (_s, i, to, dashboardId, key) => { assert.equal(dashboardId, created.application.ref.id); calls.push({ kind: 'mail', target: to, key, who: i.principal.subjectId }); return `delivery-${calls.length}`; },
      emailSubscriptions: async (_s, workspaceId) => { assert.equal(workspaceId, WS); return emailsOn; },
    };
    const plain = createDashboardsService(options), dashboards = createDashboardsService({ ...options, notifier });
    const created = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { title: 'Assinantes', pages: [{ id: 'p', title: 'P', widgets: [{ id: 'w', title: 'W', kind: 'table', query: query.ref, mapping: { columns: ['region'] } }] }] }, 'assinantes-create', ctx)));
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, created.application.ref.id, 1, 'assinantes-publish', ctx)));
    const id = created.application.ref.id, revision = published.application.revision;
    const request = (subscribers: Array<{ kind: string; id: string }>) => ({ cron: '0 * * * *', timezone: 'UTC', subscribers });
    const refused = (code: number) => (e: unknown) => e instanceof Refusal && e.status === code;
    await assert.rejects(w.app.withTenant(A, s => plain.schedule(s, ana, id, request([{ kind: 'destination', id: 'canal' }]), revision, 'sub-plain', ctx)), (e: unknown) => refused(503)(e) && /Notifications are not configured/.test(String((e as Refusal).extras?.message)));
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request([{ kind: 'destination', id: 'alheio' }]), revision, 'sub-alien', ctx)), refused(404));
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request([{ kind: 'user', id: 'zed' }]), revision, 'sub-outsider', ctx)), refused(404));
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request([{ kind: 'user', id: 'carla' }]), revision, 'sub-no-smtp', ctx)), refused(422));
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request([{ kind: 'user', id: 'carla' }, { kind: 'user', id: 'carla' }]), revision, 'sub-duplicate', ctx)), refused(400));
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, ana, id, ctx))), { items: [], canManage: true }, 'no refusal left schedule');
    mailReady = true;
    const subscribers = [{ kind: 'destination', id: 'canal' }, { kind: 'destination', id: 'revogado' }, { kind: 'user', id: 'carla' }, { kind: 'user', id: 'ana' }];
    const scheduled = unwrap(await w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request(subscribers), revision, 'sub-ok', ctx)));
    assert.deepEqual(scheduled.subscribers, subscribers);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, ana, id, ctx))).items[0]!.subscribers, subscribers);
    const runsBefore = (await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n;
    const before = (await w.app.withTenant(A, s => s.query('SELECT next_run_at,published_version FROM aplicacoes_dashboards.dashboard_schedules'))).rows[0]!;
    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000);
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    assert.ok((await w.app.withTenant(A, s => s.query('SELECT count(*)::int AS n FROM fundacao.runs'))).rows[0]!.n > runsBefore, 'o refresh rodou');
    assert.deepEqual(calls.map(c => [c.kind, c.target, c.who]), [['destination', 'canal', 'ana'], ['mail', ['carla@example.invalid', 'ana@example.invalid'], 'ana']]);
    assert.ok(calls.every(c => /^dashboard-[0-9a-f]{64}$/.test(c.key))); assert.notEqual(calls[0]!.key, calls[1]!.key);
    // The audit will keep the summary (3 notices in line: channel and two people; 1 refused), without address or destination.
    const audited = (await w.app.withTenant(A, s => s.query("SELECT payload_digest FROM fundacao.audit WHERE operation='dashboards.schedule.refresh'"))).rows.map(r => r.payload_digest);
    assert.deepEqual(audited, [digest({ version: before.published_version, scheduledAt: (before.next_run_at as Date).toISOString(), subscribers: { queued: 3, failed: 1 } })]);
    const state = (await w.app.withTenant(A, s => s.query('SELECT state,next_run_at FROM aplicacoes_dashboards.dashboard_schedules'))).rows[0]!;
    assert.equal(state.state, 'active'); assert.ok((state.next_run_at as Date) > w.clock.current, 'the agenda has moved forward even with a fate refused');
    // Person who left workspace does not receive; the next cycle uses another key (other time).
    await w.app.withTenant(A, s => revokeMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId: 'carla' }));
    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000); calls.length = 0;
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    assert.deepEqual(calls.map(c => [c.kind, c.target]), [['destination', 'canal'], ['mail', ['ana@example.invalid']]]);
    // SET-25 (DAT-272): "Enable dashboard email subscriptions" is off. No one enters as a subscriber by e-mail (the refusal comes first of all) and
    // e-mail subscriptions are paused; the destination continues to receive. Reconnected, the same list returns to receive.
    emailsOn = false;
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, request([{ kind: 'user', id: 'ana' }]), revision, 'sub-emails-off', ctx)),
      (e: unknown) => refused(403)(e) && /email subscriptions are turned off/.test(String((e as Refusal).extras?.message)));
    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000); calls.length = 0;
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    assert.deepEqual(calls.map(c => [c.kind, c.target]), [['destination', 'canal']], 'e-mail paused, destination follows');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, ana, id, ctx))).items[0]!.subscribers!.filter(x => x.kind === 'user').map(x => x.id), ['carla', 'ana'], 'list is saved');
    emailsOn = true;
    w.clock.current = new Date(w.clock.current.getTime() + 3_600_000); calls.length = 0;
    await w.app.withTenant(A, s => dashboards.tick(s, ctx));
    assert.deepEqual(calls.map(c => [c.kind, c.target]), [['destination', 'canal'], ['mail', ['ana@example.invalid']]]);
  } finally { await w.close(); }
});
