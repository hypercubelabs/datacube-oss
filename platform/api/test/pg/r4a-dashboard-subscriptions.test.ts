import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { operationsFor, publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';

// R4A (DSH-18): Schedule Edit, Subscribe/Unsubscribe from whom only reads and Custom email subject, by API. Delivery is end to end:
// the dashboard schedule runs by the API scheduler, queues the notices and the API's own notification worker (notifications-runtime) reads the
// real dashboard origin, opens the secret in the vault and sends it through the CONNECT tunnel. SMTP and webhook are fake local servers with
// certificate generated in the test; nothing comes out.
type Mail = { from: string; to: string[]; data: string };
const ENV = ['DATACUBE_SECRET_KEY', 'DATACUBE_NOTIFICATION_EGRESS_PROXY', 'DATACUBE_NOTIFICATION_HOSTS', 'DATACUBE_NOTIFICATION_BASE_URL', 'DATACUBE_NOTIFICATIONS_SYSTEM_DATABASE_URL', 'DATACUBE_JOBS_SYSTEM_DATABASE_URL', 'DATACUBE_DASHBOARD_RENDERER_SOCKET'] as const;
const decoded = (data: string, header: string) => { const m = new RegExp(`^${header}: =\\?UTF-8\\?B\\?([A-Za-z0-9+/=]+)\\?=`, 'm').exec(data); return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : null; };
const bodyOf = (data: string) => Buffer.from(/Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(data)![1]!, 'base64').toString('utf8');
const imageOf = (data: string) => Buffer.from(/filename="dashboard\.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(data)![1]!, 'base64');

for (const withImage of [false, true]) test(`HTTP: Edit, Subscribe and Custom email subject by the ${withImage ? 'com PNG' : 'sem renderer'} API worker`, { timeout: 120_000 }, async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'dc-r4a-notify-'));
  const previous = Object.fromEntries(ENV.map(name => [name, process.env[name]])), defaults = tls.getCACertificates('default');
  const sockets = new Set<Duplex>(); let smtp: tls.Server | undefined, hook: https.Server | undefined, proxy: http.Server | undefined, renderer: http.Server | undefined;
  const w = await dat100World();
  try {
    const openssl = process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe') ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl';
    execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=smtp.example.test', '-addext', 'subjectAltName=DNS:smtp.example.test,DNS:hooks.example.test', '-keyout', path.join(folder, 'key.pem'), '-out', path.join(folder, 'cert.pem')], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
    const key = readFileSync(path.join(folder, 'key.pem')), cert = readFileSync(path.join(folder, 'cert.pem'));
    // API transport uses the standard Node authorities: the test certificate enters them only during the test.
    tls.setDefaultCACertificates([...defaults, cert.toString('utf8')]);
    const mails: Mail[] = [], hooks: unknown[] = [];
    smtp = tls.createServer({ key, cert }, socket => {
      sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
      let buffer = '', data: string[] | null = null, from = '', to: string[] = [];
      socket.write('220 local test\r\n');
      socket.on('data', chunk => {
        buffer += chunk.toString();
        for (;;) {
          const end = buffer.indexOf('\r\n'); if (end < 0) break;
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          if (data) { if (line === '.') { mails.push({ from, to, data: data.join('\r\n') }); data = null; socket.write('250 accepted\r\n'); } else data.push(line); continue; }
          if (line.startsWith('EHLO')) socket.write('250-local\r\n250 AUTH PLAIN\r\n');
          else if (line.startsWith('AUTH')) socket.write('235 accepted\r\n');
          else if (line.startsWith('MAIL FROM:')) { from = line.slice(10); socket.write('250 accepted\r\n'); }
          else if (line.startsWith('RCPT TO:')) { to.push(line.slice(8)); socket.write('250 accepted\r\n'); }
          else if (line === 'DATA') { data = []; socket.write('354 send\r\n'); }
          else if (line === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 accepted\r\n');
        }
      });
    });
    hook = https.createServer({ key, cert }, (req, res) => { let text = ''; req.on('data', c => { text += c; }); req.on('end', () => { hooks.push(JSON.parse(text)); res.writeHead(200).end('{}'); }); });
    await new Promise<void>(r => smtp!.listen(0, '127.0.0.1', r)); await new Promise<void>(r => hook!.listen(0, '127.0.0.1', r));
    const ports: Record<string, number> = { 'smtp.example.test:465': (smtp.address() as net.AddressInfo).port, 'hooks.example.test:443': (hook.address() as net.AddressInfo).port };
    const targets: string[] = [];
    // Fake CONNECT porter: only the two hosts released, each to his local server.
    proxy = http.createServer(); proxy.on('connect', (req, client) => {
      targets.push(req.url!); const port = ports[req.url!]; if (!port) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      const upstream = net.connect({ host: '127.0.0.1', port }, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); client.pipe(upstream); upstream.pipe(client); });
      for (const socket of [client, upstream]) { sockets.add(socket); socket.on('error', () => {}); socket.on('close', () => { sockets.delete(socket); client.destroy(); upstream.destroy(); }); }
    });
    await new Promise<void>(r => proxy!.listen(0, '127.0.0.1', r));
    const renderInputs: string[] = [], renderImages: Buffer[] = [];
    delete process.env.DATACUBE_DASHBOARD_RENDERER_SOCKET;
    if (withImage) {
      const socket = process.platform === 'win32'
        ? '\\\\.\\pipe\\datacube-dsh18-' + randomBytes(6).toString('hex')
        : path.join(folder, 'renderer.sock');
      const chromium = process.env.DATACUBE_TEST_DASHBOARD_BROWSER;
      renderer = http.createServer(async (req, res) => {
        try {
          assert.equal(req.url, '/render');
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const html = Buffer.concat(chunks).toString('utf8');
          renderInputs.push(html);
          const image = chromium ? await (await import('../../../../workers/dashboard-renderer/render.mjs')).renderDashboard(chromium, html)
            : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lroAAAAASUVORK5CYII=', 'base64');
          renderImages.push(image);
          res.writeHead(200, { 'content-type': 'image/png' }).end(image);
        } catch { res.writeHead(503).end(); }
      });
      await new Promise<void>(r => renderer!.listen(socket, r));
      process.env.DATACUBE_DASHBOARD_RENDERER_SOCKET = socket;
    }
    // Installation configuration (read by API when mounting notifications in the first request).
    Object.assign(process.env, {
      DATACUBE_SECRET_KEY: randomBytes(32).toString('base64'), DATACUBE_NOTIFICATION_EGRESS_PROXY: `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`,
      DATACUBE_NOTIFICATION_HOSTS: 'smtp.example.test:465,hooks.example.test:443', DATACUBE_NOTIFICATION_BASE_URL: 'https://datacube.example.test/',
      DATACUBE_NOTIFICATIONS_SYSTEM_DATABASE_URL: w.db.systemUrl, DATACUBE_JOBS_SYSTEM_DATABASE_URL: w.db.systemUrl,
    });
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-admin-project', workspaceId: WS, subject: { kind: 'group', id: 'admin' }, resource: { kind: 'project' }, operations: ['read', 'create', 'write', 'delete'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-ana-publish', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
      for (const who of ['ana', 'bob']) await s.query('INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id) VALUES ($1,$2,$3,$4)', [A, `${who}@example.invalid`, `user-${who}`, who]);
    });
    // Destinations registered by the administrator: a e-mail (SMTP) and a webhook; ana can use both.
    const email = await w.call('POST', '/v1/notification-destinations', { name: 'SMTP do time', type: 'email', config: { type: 'email', host: 'smtp.example.test', port: 465, username: 'datacube', password: 'senha-sentinela-smtp', from: 'dashboards@example.invalid', recipients: ['time@example.invalid'] } }, 'admin');
    assert.equal(email.statusCode, 201, email.body);
    const webhook = await w.call('POST', '/v1/notification-destinations', { name: 'Webhook do time', type: 'webhook', config: { type: 'webhook', url: 'https://hooks.example.test/dashboards' } }, 'admin');
    assert.equal(webhook.statusCode, 201, webhook.body);
    await w.app.withTenant(A, async s => { for (const d of [email.json(), webhook.json()]) await publishPolicy(s, adminContext(A, WS), { policyId: `r4a-ana-use-${d.id}`, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'notification_destination', id: d.id }, operations: operationsFor('notification_destination', 'run') }); });

    const created = await w.call('POST', '/v1/dashboards', { title: 'Vendas do mês', pages: [{ id: 'p', title: 'Página', widgets: [{ id: 'nota', title: 'Nota', kind: 'text', markdown: 'Resumo <script>alert(1)</script>' }] }] });
    assert.equal(created.statusCode, 201, created.body); const id = created.json().application.ref.id;
    const published = await w.call('POST', `/v1/dashboards/${id}/publish`, undefined, 'ana', { 'if-match': '"1"' }); assert.equal(published.statusCode, 201, published.body);
    // bob only reads the dashboard.
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'r4a-bob-read', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app', id }, operations: ['read'] }));
    const scheduled = await w.call('POST', `/v1/dashboards/${id}/schedules`, { cron: '0 6 * * *', timezone: 'UTC', subscribers: [{ kind: 'destination', id: email.json().id }], subject: 'Resumo diário' }, 'ana', { 'if-match': `"${published.json().application.revision}"` });
    assert.equal(scheduled.statusCode, 201, scheduled.body); assert.equal(scheduled.json().subject, 'Resumo diário');
    let revision: number = scheduled.json().revision;

    // GET: who edits manages (Schedule); who only reads sign up (Subscribe).
    assert.equal((await w.call('GET', `/v1/dashboards/${id}/schedules`)).json().canManage, true);
    assert.equal((await w.call('GET', `/v1/dashboards/${id}/schedules`, undefined, 'bob')).json().canManage, false);

    // PUT (Edit): no session 401; no If-Match 400; who only reads 404; another workspace 404; old revision 409;.
    const editBody = { cron: '0 7 * * *', timezone: 'America/Sao_Paulo', subscribers: [{ kind: 'destination', id: email.json().id }, { kind: 'destination', id: webhook.json().id }], subject: 'Resumo de vendas: {fixo}' };
    const put = (who: string | null, etag: string | null, body: unknown = editBody, workspace = WS) => w.call('PUT', `/v1/dashboards/${id}/schedules`, body, who, etag ? { 'if-match': etag } : {}, A, workspace);
    assert.equal((await put(null, `"${revision}"`)).statusCode, 401);
    assert.equal((await put('ana', null)).statusCode, 400);
    assert.equal((await put('bob', `"${revision}"`)).statusCode, 404);
    assert.equal((await put('ana', `"${revision}"`, editBody, 'ws-2')).statusCode, 404);
    assert.equal((await put('ana', `"${revision + 1}"`)).statusCode, 409);
    assert.equal((await put('ana', `"${revision}"`, { ...editBody, subject: 'a\u0007b' })).statusCode, 400);
    const edited = await put('ana', `"${revision}"`);
    assert.equal(edited.statusCode, 200, edited.body); assert.equal(edited.headers.etag, `"${revision + 1}"`);
    assert.deepEqual([edited.json().cron, edited.json().timezone, edited.json().subject, edited.json().subscribers.length], ['0 7 * * *', 'America/Sao_Paulo', 'Resumo de vendas: {fixo}', 2]);
    revision = edited.json().revision;

    // Subscribe/Unsubscribe: no session 401; no If-Match 400; body with extra field 400; other workspace 404; those who only read enter and leave alone.
    const sub = (command: string, who: string | null, etag: string | null, body: unknown = {}, workspace = WS) => w.call('POST', `/v1/dashboards/${id}/schedules/${command}`, body, who, etag ? { 'if-match': etag } : {}, A, workspace);
    assert.equal((await sub('subscribe', null, `"${revision}"`)).statusCode, 401);
    assert.equal((await sub('subscribe', 'bob', null)).statusCode, 400);
    assert.equal((await sub('subscribe', 'bob', `"${revision}"`, { who: 'ana' })).statusCode, 400);
    assert.equal((await sub('subscribe', 'bob', `"${revision}"`, {}, 'ws-2')).statusCode, 404);
    const joined = await sub('subscribe', 'bob', `"${revision}"`);
    assert.equal(joined.statusCode, 201, joined.body); assert.ok(joined.json().subscribers.some((x: { kind: string; id: string }) => x.kind === 'user' && x.id === 'bob'));
    const left = await sub('unsubscribe', 'bob', `"${joined.json().revision}"`);
    assert.equal(left.statusCode, 201, left.body); assert.ok(!left.json().subscribers.some((x: { id: string }) => x.id === 'bob'));
    const rejoined = await sub('subscribe', 'bob', `"${left.json().revision}"`);
    assert.equal(rejoined.statusCode, 201, rejoined.body); revision = rejoined.json().revision;
    // Those who only read continue without pause or delete the agenda.
    assert.equal((await w.call('POST', `/v1/dashboards/${id}/schedules/pause`, {}, 'bob', { 'if-match': `"${revision}"` })).statusCode, 404);
    assert.equal((await w.call('DELETE', `/v1/dashboards/${id}/schedules`, undefined, 'bob', { 'if-match': `"${revision}"` })).statusCode, 404);

    // The time comes: the API scheduler updates the dashboard and queues the warnings; the API notification worker delivers.
    await w.app.withTenant(A, s => s.query("UPDATE aplicacoes_dashboards.dashboard_schedules SET next_run_at=now()-interval '1 minute'"));
    const scheduler = w.schedulables.find(item => item.kind === 'dashboards')!;
    assert.equal(await w.app.withTenant(A, s => scheduler.tick(s, { requestId: 'r4a-tick' })), 1);
    const queued = (await w.db.admin.query("SELECT source FROM acoes.notification_deliveries WHERE source->>'kind'='dashboard' ORDER BY created_at")).rows.map(r => r.source);
    assert.equal(queued.length, 3, JSON.stringify(queued));
    assert.equal(queued.filter(source => source.dashboardSnapshot?.subjectId === 'bob').length, withImage ? 1 : 0);
    const deadline = Date.now() + 60_000;
    for (;;) {
      const states = (await w.db.admin.query("SELECT state FROM acoes.notification_deliveries WHERE source->>'kind'='dashboard'")).rows.map(r => r.state);
      if (states.every(state => state === 'delivered')) break;
      assert.ok(!states.includes('failed'), JSON.stringify((await w.db.admin.query('SELECT a.* FROM acoes.notification_attempts a')).rows));
      assert.ok(Date.now() < deadline, `entregas presas: ${JSON.stringify(states)}`);
      await new Promise(r => setTimeout(r, 250));
    }
    assert.deepEqual(targets.sort(), ['hooks.example.test:443', 'smtp.example.test:465', 'smtp.example.test:465']);
    // Two e-mails: the destination (destination destination) and bob (e-mail of registration), both with Custom email subject.
    assert.deepEqual(mails.map(m => m.to).sort(), [['<bob@example.invalid>'], ['<time@example.invalid>']]);
    const link = `https://datacube.example.test/#/dashboards?id=${encodeURIComponent(id)}`;
    for (const mail of mails) {
      assert.equal(mail.from, '<dashboards@example.invalid>');
      assert.equal(decoded(mail.data, 'Subject'), 'Resumo de vendas: {fixo}');
      assert.equal(bodyOf(mail.data), `Vendas do mês\nrefreshed\n${link}\n`);
      assert.ok(!mail.data.includes('senha-sentinela'));
    }
    if (withImage) {
      assert.equal(renderInputs.length, 1);
      assert.match(renderInputs[0]!, /Resumo &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.doesNotMatch(renderInputs[0]!, /<script>/);
      const mail = mails.find(item => item.to.includes('<bob@example.invalid>'))!;
      assert.match(mail.data, /Content-Type: multipart\/mixed/);
      assert.deepEqual(imageOf(mail.data), renderImages[0]);
      assert.doesNotMatch(mails.find(item => item !== mail)!.data, /image\/png/);
    } else assert.ok(mails.every(mail => !mail.data.includes('image/png')));
    // The webhook gets the default message: the subject itself is only e-mail, as in the reference.
    assert.deepEqual(hooks, [{ name: 'Vendas do mês', state: 'refreshed', link }]);
    assert.ok(!JSON.stringify((await w.db.admin.query('SELECT * FROM acoes.notification_deliveries')).rows).includes('senha-sentinela'));
    // DAT-248 (SET-05): bob turns off "Dashboard subscriptions" in Settings › User › Notifications; next update only the destination receives and the signature remains stored.
    const before = (await w.db.admin.query("SELECT count(*)::int AS n FROM acoes.notification_deliveries WHERE source->>'kind'='dashboard'")).rows[0].n as number;
    await w.db.admin.query(`INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,notifications) VALUES($1,$2,'bob','system','en','UTC','locale','{"dashboardSubscriptions":false,"modelVersions":true}') ON CONFLICT (tenant_id,workspace_id,subject_id) DO UPDATE SET notifications=excluded.notifications`, [A, WS]);
    await w.app.withTenant(A, s => s.query("UPDATE aplicacoes_dashboards.dashboard_schedules SET next_run_at=now()-interval '1 minute'"));
    assert.equal(await w.app.withTenant(A, s => scheduler.tick(s, { requestId: 'r4a-tick-optout' })), 1);
    const after = (await w.db.admin.query("SELECT source FROM acoes.notification_deliveries WHERE source->>'kind'='dashboard' ORDER BY created_at")).rows.map(r => r.source);
    assert.equal(after.length, before + 2, 'only the two destinations: bob does not receive and nothing is lined up for him');
    assert.equal(after.filter(source => source.dashboardSnapshot?.subjectId === 'bob').length, withImage ? 1 : 0, 'the old bob delivery remains the only');
  } finally {
    tls.setDefaultCACertificates(defaults);
    for (const name of ENV) if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
    await w.close();
    for (const socket of sockets) socket.destroy();
    for (const server of [proxy, hook, smtp, renderer]) if (server) await new Promise<void>(r => server.close(() => r()));
    if (path.resolve(folder).startsWith(path.resolve(tmpdir()) + path.sep)) rmSync(folder, { recursive: true, force: true });
  }
});
