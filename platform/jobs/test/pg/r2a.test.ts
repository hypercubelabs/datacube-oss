// R2A (DAT-275, SQL-05): The Schedule of a saved query turns job with summer time zone, the latest version saved from the query
// and e-mails at the end, by SMTP of a e-mail destination that saves can use. PostgreSQL and real services; SMTP is not exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { JobCreateRequest } from '@datacube/contracts-ts';
import { grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { createPipelinesService } from '@datacube/pipelines';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { createNotificationsService } from '../../../notifications/src/service.ts';
import { notificationVault } from '../../../notifications/src/vault.ts';
import { A, B, WS, buildWorld, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';
import { must } from '../../../runs/test/pg/world.ts';
import { createJobsService } from '../../src/service.ts';

test('R2A SQL-05: summer time zone, week range, latest version saved and e-mails of execution', async () => {
  const w = await buildWorld(), ctx = { requestId: 'job-r2a' }, ana = identityOf(A, 'ana', { groups: ['analysts', 'admin'] }), bob = identityOf(A, 'bob', { groups: ['analysts'] });
  const policy = { versionKey: w.policyKey, now: () => w.clock.current }, run = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
  const pipelines = createPipelinesService({ policy, runs: w.runs.runs, catalog: w.catalog, now: () => w.clock.current });
  let jobs: ReturnType<typeof createJobsService>;
  const notifications = createNotificationsService({ policy, vault: notificationVault(createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } })), transport: { validate() {} }, source: { async read(s, i, source, c) {
    if (source.kind !== 'job' || !source.runId || !source.event) return null;
    const event = await jobs.notificationEvent(s, i, source.id, source.runId, source.event, c);
    return event ? { name: event.name, state: event.state, link: '/#/jobs/' + source.id } : null;
  } } });
  const mailPort = {
    checkMail: async (s: Parameters<typeof notifications.mailDestination>[0], i: Parameters<typeof notifications.mailDestination>[1], c: { requestId: string }) => { if (!await notifications.mailDestination(s, i, c)) throw new Refusal(422, 'capability_unsupported', [{ field: 'emailNotifications', reason: 'unsupported' }]); },
    mail: (s: Parameters<typeof notifications.mailDestination>[0], i: Parameters<typeof notifications.mailDestination>[1], to: string[], id: string, runId: string, event: string, key: string, c: { requestId: string }) => notifications.enqueueMail(s, i, { to, source: { kind: 'job', id, runId, event } }, key, c),
  };
  const port = { check: (s: never, i: never, id: string, c: never) => notifications.checkUse(s, i, id, c), enqueue: (s: never, i: never, destinationId: string, id: string, runId: string, event: string, key: string, c: never) => notifications.enqueue(s, i, { destinationId, source: { kind: 'job', id, runId, event } }, key, c) };
  jobs = createJobsService({ policy, runs: w.runs.runs, queries: w.queries, pipelines, now: () => w.clock.current, notifications: { ...port, ...mailPort } });
  const withoutMail = createJobsService({ policy, runs: w.runs.runs, queries: w.queries, pipelines, now: () => w.clock.current, notifications: port });
  try {
    await run(async s => {
      for (const [subjectId, groups] of [['ana', ['analysts', 'admin']], ['bob', ['analysts']]] as const) await grantMembership(s, adminContext(A, WS), { workspaceId: WS, subjectId, subjectKind: 'human', groups: [...groups] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'notification-admin', workspaceId: WS, subject: { kind: 'group', id: 'admin' }, resource: { kind: 'project' }, operations: ['read', 'create', 'write', 'delete'] });
    });
    const ds = await w.dataset(A, 'r2a-orders', ordersSchema);
    await w.allow(A, [{ id: ds.id, columns: ['id', 'region', 'amount'] }]);
    const save = (sql: string) => ({ queryId: 'r2a-query', sql, dialect: 'duckdb', parameters: null, datasets: [ds.snapshot.resource] });
    const v1 = await run(async s => unwrap(await w.queries.save(s, ana, save(`SELECT id FROM "${ds.id}"`), 'r2a-v1', ctx)));
    const task = { id: 'query', kind: 'query' as const, query: { ...v1.ref, kind: 'query' as const }, parameters: {}, budget: { ...testBudget, memoryBytes: 268435456 } };
    const body: JobCreateRequest = { name: 'Agenda da consulta', schedule: null, tasks: [task], compute: { kind: 'pool', poolId: w.duck[A]!.poolId } };

    // Summer time zone (America/New_York): 9h from there is 13h UTC in October (EDT) and 14h UTC after 1 November (EST).
    const daily = must(await run(s => jobs.create(s, ana, { ...body, name: 'Diária NY', schedule: { cron: '0 9 * * *', timezone: 'America/New_York' } }, 'daily', ctx)));
    assert.equal(daily.nextRunAt, '2026-10-22T13:00:00.000Z');
    assert.deepEqual(daily.schedule, { cron: '0 9 * * *', timezone: 'America/New_York' });
    await assert.rejects(run(s => jobs.create(s, ana, { ...body, schedule: { cron: '0 9 * * *', timezone: 'Mars/Olympus' } }, 'mars', ctx)), (e: Refusal) => e.status === 400 && e.details?.[0]?.field === 'schedule.timezone');
    w.clock.current = new Date('2026-11-02T14:00:30.000Z');
    await run(s => jobs.tick(s, ctx));
    const dailyRuns = must(await run(s => jobs.listRuns(s, ana, daily.ref.id, {}, ctx))).items;
    assert.deepEqual(dailyRuns.map(r => [r.trigger, r.scheduledFor]), [['cron', '2026-11-02T14:00:00.000Z']]);
    assert.equal(must(await run(s => jobs.get(s, ana, daily.ref.id, ctx))).nextRunAt, '2026-11-03T14:00:00.000Z');
    const current = must(await run(s => jobs.get(s, ana, daily.ref.id, ctx)));
    must(await run(s => jobs.setSchedule(s, ana, daily.ref.id, false, current.revision, 'pause-daily', ctx)));

    // Every 2 weeks: periodic trigger in weeks.
    const biweekly = must(await run(s => jobs.create(s, ana, { ...body, name: 'Quinzenal', trigger: { kind: 'periodic', interval: 2, unit: 'weeks' } }, 'biweekly', ctx)));
    assert.equal(biweekly.nextRunAt, new Date(w.clock.current.getTime() + 14 * 86_400_000).toISOString());

    // Last saved version: the job fixed on v1 continues on it; the one from Schedule (latestVersion) runs the latest save version.
    const v2 = await run(async s => unwrap(await w.queries.saveVersion(s, ana, 'r2a-query', save(`SELECT id, region FROM "${ds.id}"`), v1.revision, 'r2a-v2', ctx)));
    assert.equal(v2.ref.version, '2');
    const pinned = must(await run(s => jobs.create(s, ana, { ...body, name: 'Fixada' }, 'pinned', ctx)));
    const latest = must(await run(s => jobs.create(s, ana, { ...body, name: 'Mais recente', tasks: [{ ...task, latestVersion: true }] }, 'latest', ctx)));
    assert.equal((latest.tasks[0] as { latestVersion?: boolean }).latestVersion, true);
    const versionOf = async (jobId: string, key: string) => {
      const started = must(await run(s => jobs.start(s, ana, jobId, 1, key, ctx)));
      return (await run(s => s.query<{ target: { ref: { version: string } } }>('SELECT target FROM jobs.task_attempts WHERE run_id=$1', [started.ref.id]))).rows[0]!.target.ref.version;
    };
    assert.equal(await versionOf(pinned.ref.id, 'pinned-run'), '1');
    assert.equal(await versionOf(latest.ref.id, 'latest-run'), '2');

    // E-mails of execution: without the e-mail port, 503 with the motive; without e-mail destination (SMTP) released, 422; with it, the delivery takes the addresses.
    const mailed: JobCreateRequest = { ...body, name: 'Com e-mail', emailNotifications: { onStart: ['ops@example.com'], onFailure: ['ops@example.com', 'dados@example.com'] } };
    const noPort = await run(s => withoutMail.create(s, ana, mailed, 'mail-no-port', ctx));
    assert.equal(!noPort.ok && noPort.refusal.status, 503);
    const noSmtp = await run(s => jobs.create(s, ana, mailed, 'mail-no-smtp', ctx));
    assert.equal(!noSmtp.ok && noSmtp.refusal.status, 422);
    const destination = await run(s => notifications.create(s, ana, { name: 'SMTP', type: 'email', config: { type: 'email', host: 'notify.example.test', port: 465, username: 'u', password: 'p', from: 'jobs@example.com', recipients: ['fixo@example.com'] } }, 'smtp', ctx));
    const bobJob = await run(s => jobs.create(s, bob, mailed, 'mail-bob', ctx));
    assert.equal(!bobJob.ok && bobJob.refusal.status, 422, 'bob cannot use e-mail destination');
    await assert.rejects(run(s => jobs.create(s, ana, { ...mailed, emailNotifications: { onStart: ['sem-arroba'] } }, 'mail-bad', ctx)), (e: Refusal) => e.status === 400);
    const withMail = must(await run(s => jobs.create(s, ana, mailed, 'mail', ctx)));
    assert.deepEqual(withMail.emailNotifications, mailed.emailNotifications);
    const started = must(await run(s => jobs.start(s, ana, withMail.ref.id, 1, 'mail-run', ctx)));
    await run(s => jobs.tick(s, ctx));
    const deliveries = (await run(s => s.query<{ destination_id: string; source: { kind: string; id: string; runId: string; event: string; to: string[] }; created_by: string }>("SELECT destination_id, source, created_by FROM acoes.notification_deliveries WHERE source->>'kind'='job'"))).rows;
    assert.deepEqual(deliveries.map(d => [d.destination_id, d.source, d.created_by]), [[destination.id, { kind: 'job', id: withMail.ref.id, runId: started.ref.id, event: 'onStart', to: ['ops@example.com'] }, 'ana']]);
    const events = (await run(s => s.query<{ events: Record<string, { deliveries: Record<string, string> }>; notification_pending: boolean }>('SELECT events, notification_pending FROM jobs.job_runs WHERE run_id=$1', [started.ref.id]))).rows[0]!;
    assert.equal(typeof events.events.onStart?.deliveries.email, 'string');
    assert.equal(events.notification_pending, false);
    // Another tenant doesn't see any of this.
    assert.equal((await w.app.withTenant(B, s => s.query("SELECT 1 FROM acoes.notification_deliveries WHERE source->>'kind'='job'"))).rows.length, 0);
    assert.equal((await w.app.withTenant(B, s => jobs.get(s, identityOf(B, 'ana', { groups: ['analysts'] }), withMail.ref.id, ctx))).ok, false);
  } finally { await w.close(); }
});
