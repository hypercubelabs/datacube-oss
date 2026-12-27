import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { operationsFor, publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { createNotificationsService } from '@datacube/notifications';
import { createNotificationTransport } from '@datacube/notifications/transport';
import { notificationVault } from '@datacube/notifications/vault';
import { dat100World, A, WS } from './dat100-world.ts';

// R3B (ALR-10, SQL-05, DSH-18, JOB): the alert destination selector, jobs, query schedule and dashboard signature uses ?usable=true;
// the dashboard schedule accepts destinations and people as subscribers by the same notification queue. Nothing comes out: the transport is never called.
test('HTTP: ?usable=true list only destinations that a person can use; dashboard agenda subscribers pass through the notification queue', async () => {
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const notifications = createNotificationsService({ policy: { versionKey: randomBytes(32) }, vault: notificationVault(secrets), transport: createNotificationTransport({ proxy: 'http://localhost:8080', hosts: ['notify.example.test:443'] }), source: { read: async () => ({ name: 'Painel', state: 'refreshed', link: '/' }) } });
  const previous = process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL;
  const w = await dat100World({ secrets, notifications });
  try {
    process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL = w.db.systemUrl;
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r3b-admin-project', workspaceId: WS, subject: { kind: 'group', id: 'admin' }, resource: { kind: 'project' }, operations: ['read', 'create', 'write', 'delete'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r3b-ana-publish', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
    });
    const created = await w.call('POST', '/v1/notification-destinations', { name: 'Canal do time', type: 'teams', config: { type: 'teams', url: 'https://notify.example.test/teams-sentinel' } }, 'admin');
    assert.equal(created.statusCode, 201, created.body); const destination = created.json();
    assert.equal((await w.call('GET', '/v1/notification-destinations?usable=true', undefined, null)).statusCode, 401);
    assert.equal((await w.call('GET', '/v1/notification-destinations?usable=talvez', undefined, 'bob')).statusCode, 400);
    // The administration list continues only for administrators; the usable one responds to any member, empty without Can use.
    assert.equal((await w.call('GET', '/v1/notification-destinations', undefined, 'bob')).statusCode, 404);
    const empty = await w.call('GET', '/v1/notification-destinations?usable=true', undefined, 'bob'); assert.equal(empty.statusCode, 200, empty.body); assert.deepEqual(empty.json().items, []);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: `bob-use-${destination.id}`, workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'notification_destination', id: destination.id }, operations: operationsFor('notification_destination', 'run') }));
    const usable = await w.call('GET', '/v1/notification-destinations?usable=true', undefined, 'bob');
    assert.deepEqual(usable.json().items.map((d: { id: string; type: string }) => [d.id, d.type]), [[destination.id, 'teams']]); assert.ok(!usable.body.includes('sentinel'));
    // Another workspace doesn't see fate.
    assert.deepEqual((await w.call('GET', '/v1/notification-destinations?usable=true', undefined, 'admin', {}, A, 'ws-2')).json().items, []);

    // Dashboard agenda subscribers: Destination without Can use is 404; Person without SMTP released is 422 with motive; with Can use, the schedule saves subscribers.
    const dashboard = await w.call('POST', '/v1/dashboards', { title: 'Assinado', pages: [{ id: 'p', title: 'Página', widgets: [{ id: 'nota', title: 'Nota', kind: 'text', markdown: 'Olá' }] }] });
    assert.equal(dashboard.statusCode, 201, dashboard.body); const id = dashboard.json().application.ref.id;
    const published = await w.call('POST', `/v1/dashboards/${id}/publish`, undefined, 'ana', { 'if-match': '"1"' }); assert.equal(published.statusCode, 201, published.body);
    const revision = published.json().application.revision;
    const schedule = (subscribers: unknown[], who = 'ana') => w.call('POST', `/v1/dashboards/${id}/schedules`, { cron: '0 6 * * *', timezone: 'America/Sao_Paulo', subscribers }, who, { 'if-match': `"${revision}"` });
    assert.equal((await schedule([{ kind: 'destination', id: destination.id }])).statusCode, 404);
    const noSmtp = await schedule([{ kind: 'user', id: 'bob' }]); assert.equal(noSmtp.statusCode, 422, noSmtp.body); assert.match(noSmtp.body, /No email \(SMTP\) notification destination/);
    assert.equal((await schedule([{ kind: 'user', id: 'quem-nao-existe' }])).statusCode, 404);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: `ana-use-${destination.id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notification_destination', id: destination.id }, operations: operationsFor('notification_destination', 'run') }));
    const saved = await schedule([{ kind: 'destination', id: destination.id }]); assert.equal(saved.statusCode, 201, saved.body);
    assert.deepEqual(saved.json().subscribers, [{ kind: 'destination', id: destination.id }]);
    assert.deepEqual((await w.call('GET', `/v1/dashboards/${id}/schedules`)).json().items[0].subscribers, [{ kind: 'destination', id: destination.id }]);
  } finally {
    if (previous === undefined) delete process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL; else process.env.DATACUBE_JOBS_SYSTEM_DATABASE_URL = previous;
    await w.close();
  }
});
