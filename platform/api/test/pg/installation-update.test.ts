// Settings › Advanced › Datacube (DAT-331): admin version, request and single-use computer app ticket. Disposable PostgreSQL.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dat100World, A, B, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';

const dir = mkdtempSync(join(tmpdir(), 'dc-update-')), statusFile = join(dir, 'status.json');
const saved = { ...process.env };
let w: Dat100World;
before(async () => {
  // The default module reads the environment when registering: Tenant A installation 0.5.6, with WS as the default workspace.
  writeFileSync(join(dir, 'installation.json'), JSON.stringify({ installationId: 'inst-a', installedAt: '2026-12-01T00:00:00Z', version: '0.5.6', profile: 'compact' }));
  Object.assign(process.env, { DATACUBE_INSTALLATION_FILE: join(dir, 'installation.json'), DATACUBE_IMAGES_LOCK_FILE: new URL('../../../../distribution/lock/images.lock.json', import.meta.url).pathname,
    DATACUBE_UPDATE_STATUS_FILE: statusFile, DATACUBE_DEFAULT_TENANT: A, DATACUBE_DEFAULT_WORKSPACE: WS });
  w = await dat100World();
});
after(async () => {
  await w?.close();
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  rmSync(dir, { recursive: true, force: true });
});

const GET = (who: string | null = 'admin', tenant = A, ws = WS) => w.call('GET', '/v1/installation/update', undefined, who, {}, tenant, ws);
const ask = (action: string, who: string | null = 'admin', tenant = A, ws = WS) => w.call('POST', '/v1/installation/update-requests', { action }, who, {}, tenant, ws);
const claim = (ticket: string) => w.call('POST', '/v1/installation/update-requests/claim', { ticket }, null);
const status = (value: unknown) => writeFileSync(statusFile, typeof value === 'string' ? value : JSON.stringify(value));
const ticketOf = (body: string) => new URL(JSON.parse(body).openUrl).searchParams.get('ticket')!;

test('version: no query yet, new version, on-time and strange file', async () => {
  const first = await GET();
  assert.equal(first.statusCode, 200, first.body);
  assert.deepEqual(first.json(), { version: '0.5.6', managed: true, latest: null, checkedAt: null, notesUrl: null, run: null, available: false, request: null });
  status({ latest: '0.10.0', checkedAt: '2026-12-24T12:00:00.000Z', notesUrl: 'https://datacube.example.invalid/news' });
  assert.deepEqual({ a: (await GET()).json().available, l: (await GET()).json().latest }, { a: true, l: '0.10.0' });
  status({ latest: '0.5.6', checkedAt: '2026-12-24T12:00:00.000Z' });
  assert.equal((await GET()).json().available, false);
  for (const bad of ['{', 'null', { latest: '<b>9</b>' }, { latest: '9.0.0', notesUrl: 'javascript:alert(1)' }]) { status(bad); assert.equal((await GET()).json().latest, null, JSON.stringify(bad)); }
});

test('only the installation administrator sees and asks; others receive 404 and the refusal is registered', async () => {
  assert.equal((await GET('ana')).statusCode, 404);
  assert.equal((await ask('update', 'ana')).statusCode, 404);
  assert.equal((await ask('update', null)).statusCode, 401);
  assert.equal((await ask('update', 'admin', B)).statusCode, 404, 'administrator of another tenant');
  assert.equal((await ask('uninstall')).statusCode, 400);
  const denied = await w.db.admin.query("SELECT count(*)::int n FROM fundacao.audit WHERE operation LIKE 'operacao.installation-update.%' AND decision='denied'");
  assert.equal(denied.rows[0].n, 3);
  assert.equal((await w.db.admin.query('SELECT count(*)::int n FROM operacao.installation_update_requests')).rows[0].n, 0);
});

test('ticket: it\'s only one time, only the last order, wins, and only the hash stays on the database', async () => {
  status({});
  const old = await ask('check'), fresh = await ask('update');
  assert.equal(fresh.statusCode, 201, fresh.body);
  assert.equal((await claim('x'.repeat(43))).statusCode, 404, 'forged address');
  assert.equal((await claim('curto')).statusCode, 400);
  assert.equal((await claim(ticketOf(old.body))).statusCode, 404, 'new request cancels previous');
  assert.equal((await GET()).json().request.state, 'pending');
  const ticket = ticketOf(fresh.body);
  const rows = (await w.db.admin.query('SELECT * FROM operacao.installation_update_requests')).rows;
  assert.equal(rows.length, 1); assert.ok(!JSON.stringify(rows).includes(ticket)); assert.equal(rows[0].requested_by, 'admin');
  const claimed = await claim(ticket);
  assert.equal(claimed.statusCode, 200, claimed.body);
  assert.deepEqual(claimed.json(), { id: fresh.json().id, action: 'update' });
  assert.equal((await claim(ticket)).statusCode, 404, 'single use');
  assert.equal((await GET()).json().request.state, 'claimed');
  const late = await ask('update');
  await w.db.admin.query("UPDATE operacao.installation_update_requests SET expires_at = clock_timestamp() - interval '1 second' WHERE request_id = $1", [late.json().id]);
  assert.equal((await claim(ticketOf(late.body))).statusCode, 404, 'vencido');
  assert.equal((await GET()).json().request.state, 'expired');
});

test('update in progress: another request is refused; stopped for more than 10 minutes counts as interrupted', async () => {
  const run = { from: '0.5.6', to: '0.6.0', state: 'running', step: 'backup', rolledBack: false, updatedAt: new Date().toISOString() };
  status({ latest: '0.6.0', checkedAt: run.updatedAt, run });
  assert.equal((await GET()).json().run.state, 'running');
  assert.equal((await ask('update')).statusCode, 409);
  status({ latest: '0.6.0', checkedAt: run.updatedAt, run: { ...run, updatedAt: new Date(Date.now() - 11 * 60_000).toISOString() } });
  assert.equal((await GET()).json().run.state, 'interrupted');
  assert.equal((await ask('update')).statusCode, 201);
});
