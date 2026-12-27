import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { DashboardNotifier } from '../../src/index.ts';
import { createAppsService } from '@datacube/apps';
import { createDashboardsService } from '../../src/index.ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { grantMembership } from '@datacube/identity';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';

// R4A (DSH-18), as in the reference: Custom email subject, Schedule Edit (signers without deleting and creating again) and Subscribe/Unsubscribe
// from whom only reads the dashboard. False notifier: no upload leaves here; the end-to-end shipment is in api/test/pg/r4a-dashboard-subscriptions.test.ts.
test('schedule: Custom email subject, Edit with If-Match and Subscribe/Unsubscribe from whom only reads, with each refusal', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'), dani = identityOf(A, 'dani', { groups: ['editors'] }), bob = identityOf(A, 'bob', { groups: [] }), zed = identityOf(A, 'zed', { groups: [] });
    await w.app.withTenant(A, async s => {
      for (const [who, groups] of [['ana', ['analysts']], ['dani', ['editors']], ['bob', []], ['zed', []]] as const) {
        await grantMembership(s, { actor: adminContext(A, WS).actor, requestId: `r4a-membership-${who}` }, { workspaceId: WS, subjectId: who, subjectKind: 'human', groups: [...groups] });
        await s.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id) VALUES ($1,$2,$3,$4)', [A, `${who}@example.invalid`, `user-${who}`, who]);
      }
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-apps-analysts', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
    });
    const orders = await w.dataset(A, 'PedidosR4A', ordersSchema); await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    const query = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'r4a-region', sql: `SELECT region FROM "${orders.id}"`, dialect: 'duckdb', datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'r4a-query', ctx)));
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: async () => { throw new Error('not used'); }, countObjects: async () => { throw new Error('not used'); } }, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current });
    // False notifier: SMTP released only for those who are in `mail`; usable destinations per person in `usable`. Registers who has been checked.
    const mail = new Set(['ana']), usable: Record<string, string[]> = { ana: ['canal'], dani: ['canal', 'outro'] }, checked: string[] = [];
    let emailOn = true; // Settings › Notifications › Enable dashboard email subscriptions (SET-25)
    const notifier: DashboardNotifier = {
      check: async (_s, i, id) => { checked.push(`${i.principal.subjectId}:${id}`); if (!(usable[i.principal.subjectId] ?? []).includes(id)) throw new Refusal(404, 'not_found'); },
      checkMail: async (_s, i) => { checked.push(`${i.principal.subjectId}:mail`); if (!mail.has(i.principal.subjectId)) throw new Refusal(422, 'capability_unsupported', [{ field: 'subscribers', reason: 'unsupported' }]); },
      enqueue: async () => 'delivery', mail: async () => 'delivery', emailSubscriptions: async () => emailOn,
    };
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey, now: () => w.clock.current }, now: () => w.clock.current, notifier });
    const created = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { title: 'Vendas R4A', pages: [{ id: 'p', title: 'P', widgets: [{ id: 'w', title: 'W', kind: 'table', query: query.ref, mapping: { columns: ['region'] } }] }] }, 'r4a-create', ctx)));
    const id = created.application.ref.id;
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, id, 1, 'r4a-publish', ctx)));
    // bob only reads (Can view); dani edits (Can edit); zed has no access to the dashboard.
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-bob-read', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app', id }, operations: ['read'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-dani-edit', workspaceId: WS, subject: { kind: 'human', id: 'dani' }, resource: { kind: 'app', id }, operations: ['read', 'write'] });
    });
    const refused = (code: number, message?: RegExp) => (e: unknown) => e instanceof Refusal && e.status === code && (!message || message.test(String(e.extras?.message)));
    const denied = (value: unknown) => value instanceof Denied && value.refusal.status === 404;

    // Custom email subject in creation: no spaces in the tips; only spaces are refused; control character is rejected by the contract.
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, { cron: '0 6 * * *', timezone: 'UTC', subject: '   ' }, published.application.revision, 'r4a-blank', ctx)), refused(400));
    await assert.rejects(w.app.withTenant(A, s => dashboards.schedule(s, ana, id, { cron: '0 6 * * *', timezone: 'UTC', subject: 'Linha\nquebrada' }, published.application.revision, 'r4a-control', ctx)), refused(400));
    const scheduled = unwrap(await w.app.withTenant(A, s => dashboards.schedule(s, ana, id, { cron: '0 6 * * *', timezone: 'UTC', subscribers: [{ kind: 'destination', id: 'canal' }], subject: '  Resumo diário de vendas ' }, published.application.revision, 'r4a-schedule', ctx)));
    assert.equal(scheduled.subject, 'Resumo diário de vendas');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.notificationEvent(s, ana, id, ctx))), { title: 'Vendas R4A', subject: 'Resumo diário de vendas' });

    // canManage: Who edits the dashboard manages the agenda; who only reads sign up; without reading, 404.
    assert.equal(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, ana, id, ctx))).canManage, true);
    assert.equal(unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, dani, id, ctx))).canManage, true);
    const forBob = unwrap(await w.app.withTenant(A, s => dashboards.getSchedule(s, bob, id, ctx)));
    assert.equal(forBob.canManage, false); assert.equal(forBob.items[0]!.revision, scheduled.revision);
    assert.ok(denied(await w.app.withTenant(A, s => dashboards.getSchedule(s, zed, id, ctx))));

    // Edit: Those who only read do not edit (404, like pause and delete); old revision is 409; nothing changes with refusal.
    const edit = (subscribers: Array<{ kind: 'user' | 'destination'; id: string }>, subject?: string) => ({ cron: '30 7 * * 1-5', timezone: 'America/Sao_Paulo', subscribers, ...(subject ? { subject } : {}) });
    assert.ok(denied(await w.app.withTenant(A, s => dashboards.updateSchedule(s, bob, id, edit([]), scheduled.revision, 'r4a-bob-edit', ctx))));
    assert.ok(denied(await w.app.withTenant(A, s => dashboards.updateSchedule(s, zed, id, edit([]), scheduled.revision, 'r4a-zed-edit', ctx))));
    await assert.rejects(w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([]), scheduled.revision + 1, 'r4a-stale', ctx)), refused(409));
    await assert.rejects(w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, { ...edit([]), timezone: 'Lugar/Nenhum' }, scheduled.revision, 'r4a-zone', ctx)), refused(400));
    // The owner adds one person (needs his SMTP) and changes the subject; the agenda saves everything and the next execution follows the new cron and spindle.
    const before = (await w.app.withTenant(A, s => s.query('SELECT next_run_at FROM aplicacoes_dashboards.dashboard_schedules'))).rows[0]!.next_run_at as Date;
    const edited = unwrap(await w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'dani' }], 'Vendas: semana útil'), scheduled.revision, 'r4a-edit', ctx)));
    assert.deepEqual([edited.cron, edited.timezone, edited.subject, edited.revision, edited.state], ['30 7 * * 1-5', 'America/Sao_Paulo', 'Vendas: semana útil', scheduled.revision + 1, 'active']);
    assert.deepEqual(edited.subscribers, [{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'dani' }]);
    assert.notEqual(edited.nextRunAt, before.toISOString());
    assert.equal(new Date(edited.nextRunAt).getUTCMinutes(), 30, 'next run follows the new cron');
    // Repeating with the same key returns the same result without further revision.
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'dani' }], 'Vendas: semana útil'), scheduled.revision, 'r4a-edit', ctx))), edited);
    // Taking the subject back to standard.
    const plainSubject = unwrap(await w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'dani' }]), edited.revision, 'r4a-edit-plain', ctx)));
    assert.equal(plainSubject.subject, undefined);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.notificationEvent(s, ana, id, ctx))), { title: 'Vendas R4A', subject: null });

    // dani edits the ana agenda: the fate that dani adds needs can use dani and owner (ana), which is the one who sends.
    checked.length = 0;
    await assert.rejects(w.app.withTenant(A, s => dashboards.updateSchedule(s, dani, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'destination', id: 'outro' }, { kind: 'user', id: 'dani' }]), plainSubject.revision, 'r4a-dani-other', ctx)), refused(422, /owner of this schedule cannot notify/));
    assert.deepEqual(checked, ['dani:outro', 'ana:canal', 'ana:outro']);
    // Destination that dani cannot use: 404, even if the owner can (without climbing by those who edit).
    usable.dani = [];
    await assert.rejects(w.app.withTenant(A, s => dashboards.updateSchedule(s, dani, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'dani' }, { kind: 'destination', id: 'outro' }]), plainSubject.revision, 'r4a-dani-escalate', ctx)), refused(404));
    // Taking subscribers and changing cron does not ask for anything more; dani still cannot use 'channel', which was already there.
    const byDani = unwrap(await w.app.withTenant(A, s => dashboards.updateSchedule(s, dani, id, edit([{ kind: 'destination', id: 'canal' }]), plainSubject.revision, 'r4a-dani-ok', ctx)));
    assert.deepEqual(byDani.subscribers, [{ kind: 'destination', id: 'canal' }]);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT owner_subject_id FROM aplicacoes_dashboards.dashboard_schedules'))).rows[0]!.owner_subject_id, 'ana', 'the owner remains the same');

    // Subscribe: zed does not read the dashboard (404); bob sign up alone with the schedule revision; repeat does not duplicate.
    const subscribe = (who: typeof bob, on: boolean, revision: number, key: string) => w.app.withTenant(A, s => dashboards.setSubscription(s, who, id, on, revision, key, ctx));
    assert.ok(denied(await subscribe(zed, true, byDani.revision, 'r4a-zed-sub')));
    await assert.rejects(subscribe(bob, true, byDani.revision + 5, 'r4a-bob-stale'), refused(409));
    // Without the SMTP of the owner, the registration is refused with motive (e-mail goes out by the owner, not by bob).
    mail.delete('ana');
    await assert.rejects(subscribe(bob, true, byDani.revision, 'r4a-bob-nosmtp'), refused(422, /owner of this schedule has no email/));
    mail.add('ana');
    const joined = unwrap(await subscribe(bob, true, byDani.revision, 'r4a-bob-sub'));
    assert.deepEqual(joined.subscribers, [{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'bob' }]);
    assert.equal(joined.revision, byDani.revision + 1);
    assert.deepEqual(unwrap(await subscribe(bob, true, byDani.revision, 'r4a-bob-sub')), joined, 'same key, same result');
    const again = unwrap(await subscribe(bob, true, joined.revision, 'r4a-bob-sub-again'));
    assert.deepEqual([again.subscribers, again.revision], [joined.subscribers, joined.revision], 'already registered: nothing changes');
    // Those who read only do not pause or erase, even if inscribed.
    assert.ok(denied(await w.app.withTenant(A, s => dashboards.setScheduleState(s, bob, id, 'paused', joined.revision, 'r4a-bob-pause', ctx))));
    // Unsubscribe: bob leaves alone; fate stays.
    const left = unwrap(await subscribe(bob, false, joined.revision, 'r4a-bob-unsub'));
    assert.deepEqual([left.subscribers, left.revision], [[{ kind: 'destination', id: 'canal' }], joined.revision + 1]);
    assert.ok(denied(await subscribe(zed, false, left.revision, 'r4a-zed-unsub')));
    // SET-25 off: no one enters by e-mail, not signing up (403 with the reason); who is already saved, edit the agenda without adding
    // person continues to be valid and leave as well.
    emailOn = false;
    await assert.rejects(subscribe(bob, true, left.revision, 'r4a-bob-off'), refused(403, /turned off/));
    await w.app.withTenant(A, s => s.query(`UPDATE aplicacoes_dashboards.dashboard_schedules SET subscribers='[{"kind":"destination","id":"canal"},{"kind":"user","id":"bob"}]'::jsonb`));
    const kept = unwrap(await w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'bob' }], 'Com a opção desligada'), left.revision, 'r4a-off-edit', ctx)));
    assert.deepEqual([kept.subscribers, kept.subject], [[{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'bob' }], 'Com a opção desligada']);
    await assert.rejects(w.app.withTenant(A, s => dashboards.updateSchedule(s, ana, id, edit([{ kind: 'destination', id: 'canal' }, { kind: 'user', id: 'bob' }, { kind: 'user', id: 'dani' }]), kept.revision, 'r4a-off-add', ctx)), refused(403, /turned off/));
    const out = unwrap(await subscribe(bob, false, kept.revision, 'r4a-bob-off-unsub'));
    assert.deepEqual(out.subscribers, [{ kind: 'destination', id: 'canal' }]);
    emailOn = true;
    // Limit of 100 subscribers (a destination counts as one).
    await w.app.withTenant(A, s => s.query("UPDATE aplicacoes_dashboards.dashboard_schedules SET subscribers=(SELECT jsonb_agg(jsonb_build_object('kind','destination','id','d'||n)) FROM generate_series(1,100) n)"));
    await assert.rejects(subscribe(bob, true, out.revision, 'r4a-bob-full'), refused(422, /already has 100 subscribers/));
    // The audit records every change, no address.
    const ops = (await w.app.withTenant(A, s => s.query("SELECT operation FROM fundacao.audit WHERE operation LIKE 'dashboards.schedule.%' ORDER BY operation"))).rows.map(r => r.operation);
    for (const op of ['dashboards.schedule.create', 'dashboards.schedule.update', 'dashboards.schedule.subscribe', 'dashboards.schedule.unsubscribe']) assert.ok(ops.includes(op), op);
  } finally { await w.close(); }
});
