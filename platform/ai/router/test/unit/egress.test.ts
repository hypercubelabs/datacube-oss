// Gateway permission and privacy: loopback only network; DNS and dial injected exclusively in this test process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { createEgressProxy, parseCloudDestinations, parseCloudHosts } from '../../src/egress-proxy.ts';
import type { EgressEvent, EgressProxyOptions } from '../../src/egress-proxy.ts';
import { createCloudTransport } from '../../src/cloud.ts';
import { TransportError } from '../../src/transport.ts';
import { clientHelloHost } from '../../src/tls-hello.ts';
import { createIngressRelay } from '../../src/egress-ingress.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const host = 'api.allowed.invalid';
// Exclusive ephemeral pair of this test process. The key never enters Git.
function testCredentials() {
  const dir = mkdtempSync(join(tmpdir(), 'datacube-tls-'));
  try {
    const pem = join(dir, 'cert.pem'), privateFile = join(dir, 'key.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=' + host, '-addext', 'subjectAltName=DNS:' + host,
      '-keyout', privateFile, '-out', pem], { stdio: 'ignore' });
    return { cert: readFileSync(pem), key: readFileSync(privateFile) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const { cert, key } = testCredentials();
const secret = 'TEST_ONLY_provider_key_do_not_log';
const prompt = 'TEST_ONLY_private_prompt_do_not_log';
const call = { endpoint: `https://${host}/v1`, model: 'test', messages: [{ role: 'user' as const, content: prompt }], maxOutputTokens: 10, credential: secret };
const hooks = () => ({ signal: AbortSignal.timeout(3000), beforeSend: async () => {} });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const listen = async (server: net.Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as net.AddressInfo).port;
};
async function proxy(overrides: Partial<EgressProxyOptions> = {}) {
  const events: EgressEvent[] = [];
  const dials: Array<[string, number]> = [];
  const p = createEgressProxy({ hosts: [host], log: event => events.push(event), lookup: async () => ['1.1.1.1'], dial: (address, port) => { dials.push([address, port]); throw new Error(secret); }, ...overrides });
  const port = await listen(p.server);
  return { ...p, port, url: `http://127.0.0.1:${port}`, events, dials };
}
async function connect(port: number, authority: string, headers: Record<string, string> = {}): Promise<{ status: number; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method: 'CONNECT', path: authority, agent: false, headers });
    req.on('error', reject);
    req.on('connect', (res, socket) => { socket.on('error', () => {}); resolve({ status: res.statusCode!, socket }); });
    req.end();
  });
}
function hello(name: string): Buffer {
  const hostname = Buffer.from(name);
  const names = Buffer.alloc(5 + hostname.length);
  names.writeUInt16BE(3 + hostname.length); names[2] = 0; names.writeUInt16BE(hostname.length, 3); hostname.copy(names, 5);
  const extension = Buffer.alloc(4 + names.length); extension.writeUInt16BE(0); extension.writeUInt16BE(names.length, 2); names.copy(extension, 4);
  const extensions = Buffer.alloc(2 + extension.length); extensions.writeUInt16BE(extension.length); extension.copy(extensions, 2);
  const body = Buffer.concat([Buffer.from([3, 3]), Buffer.alloc(32), Buffer.from([0, 0, 2, 0x13, 1, 1, 0]), extensions]);
  const handshake = Buffer.alloc(4 + body.length); handshake[0] = 1; handshake.writeUIntBE(body.length, 1, 3); body.copy(handshake, 4);
  const record = Buffer.alloc(5 + handshake.length); record[0] = 22; record[1] = 3; record[2] = 1; record.writeUInt16BE(handshake.length, 3); handshake.copy(record, 5);
  return record;
}

test('empty list closes all; invalid configuration does not turn wildcard and is never echoed', async () => {
  for (const invalid of ['*', '*.exemplo.com', 'https://api.exemplo.com', 'api.exemplo.com:443', '127.0.0.1', 'a..com', 'host/segredo']) assert.throws(() => parseCloudHosts(invalid), { message: 'invalid_cloud_hosts' });
  assert.deepEqual(parseCloudHosts('API.EXEMPLO.COM, api.exemplo.com'), ['api.exemplo.com']);
  const p = await proxy({ hosts: [] });
  try {
    const result = await connect(p.port, `${host}:443`); result.socket.destroy();
    assert.equal(result.status, 403);
    assert.deepEqual(p.dials, []);
  } finally { await p.shutdown(); }
});

test('only exact host and 443; IP, suffix, other port, credential and CONNECT with body are refused without DNS', async () => {
  let lookups = 0;
  const p = await proxy({ lookup: async () => { lookups++; return ['1.1.1.1']; } });
  try {
    for (const [authority, headers] of [
      [`${host}.evil.invalid:443`, {}], ['1.1.1.1:443', {}], [`${host}:80`, {}], [`${host}:443/secret`, {}],
      [`${host}:443`, { authorization: secret }], [`${host}:443`, { 'proxy-authorization': secret }], [`${host}:443`, { 'content-length': '1' }],
    ] as Array<[string, Record<string, string>]>) {
      const r = await connect(p.port, authority, headers); assert.equal(r.status, 403); r.socket.destroy();
    }
    assert.equal(lookups, 0); assert.deepEqual(p.dials, []);
    assert.ok(!JSON.stringify(p.events).includes(secret));
    assert.ok(p.events.every(event => event.host === null));
  } finally { await p.shutdown(); }
});

test('Empty, private, mixed DNS and metadata are refused before the dial; DNS failure is sanitized', async () => {
  for (const addresses of [[], ['127.0.0.1'], ['1.1.1.1', '10.0.0.1'], ['169.254.169.254'], ['::ffff:a9fe:a9fe']]) {
    const p = await proxy({ lookup: async () => addresses });
    try {
      const r = await connect(p.port, `${host}:443`); assert.equal(r.status, 403); r.socket.destroy();
      assert.deepEqual(p.dials, []);
      await sleep(5); assert.equal(p.events[0]?.reason, 'address');
    } finally { await p.shutdown(); }
  }
  const p = await proxy({ lookup: async () => { throw new Error(secret); } });
  try { const r = await connect(p.port, `${host}:443`); assert.equal(r.status, 403); r.socket.destroy(); await sleep(5); assert.equal(p.events[0]?.reason, 'dns'); assert.ok(!JSON.stringify(p.events).includes(secret)); }
  finally { await p.shutdown(); }
});

test('ClientHello needs exact SNI; TCP fragmentation and records is accepted; TLS pure or SNI exchanged does not open network', async () => {
  const bytes = hello(host);
  assert.equal(clientHelloHost(bytes), host);
  for (let i = 0; i < bytes.length; i++) assert.equal(clientHelloHost(bytes.subarray(0, i)), null);
  const body = bytes.subarray(5);
  const record = (data: Buffer): Buffer => { const h = Buffer.from([22, 3, 1, 0, 0]); h.writeUInt16BE(data.length, 3); return Buffer.concat([h, data]); };
  assert.equal(clientHelloHost(Buffer.concat([record(body.subarray(0, 20)), record(body.subarray(20))])), host);
  const p = await proxy();
  try {
    for (const data of [hello('other.invalid'), Buffer.from(`GET /${secret} HTTP/1.1\r\n\r\n`), Buffer.alloc(32_769)]) {
      const r = await connect(p.port, `${host}:443`); assert.equal(r.status, 200); r.socket.write(data);
      await new Promise<void>(resolve => r.socket.once('close', () => resolve()));
    }
    assert.deepEqual(p.dials, []); assert.ok(p.events.every(event => event.reason === 'tls'));
    assert.ok(!JSON.stringify(p.events).includes(secret));
  } finally { await p.shutdown(); }
});

test('Real transport by CONNECT+TLS: DNS only on gateway, fixed IP, provider-only key and metadata without content', async () => {
  let requests = 0;
  const provider = https.createServer({ cert, key }, (req, res) => {
    requests++; assert.equal(req.headers.authorization, `Bearer ${secret}`);
    let body = ''; req.on('data', b => { body += b; }); req.on('end', () => {
      assert.ok(body.includes(prompt)); assert.ok(!body.includes(secret));
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  });
  const port = await listen(provider);
  const dialed: Array<[string, number]> = [];
  const p = await proxy({ dial: (address, targetPort) => { dialed.push([address, targetPort]); return net.connect({ host: '127.0.0.1', port }); } });
  try {
    const transport = createCloudTransport({ allow: { hosts: [host] }, proxy: p.url, tls: { ca: cert }, lookup: async () => { throw new Error('API tried external DNS'); } });
    const result = await transport.send(call, hooks()); assert.equal(result.text, 'ok');
    await sleep(20);
    assert.deepEqual(dialed, [['1.1.1.1', 443]]); assert.equal(requests, 1);
    const event = p.events[0]!;
    assert.equal(event.host, host); assert.equal(event.outcome, 'closed'); assert.ok(event.sentBytes > 0); assert.ok(event.receivedBytes > 0);
    assert.ok(!JSON.stringify(p.events).includes(secret)); assert.ok(!JSON.stringify(p.events).includes(prompt));
    // Repeal after TLS and abortion during the last conference: no request reaches the provider.
    await assert.rejects(transport.send(call, { ...hooks(), beforeSend: async () => { throw new Error('revoked'); } }), /revoked/);
    const aborted = new AbortController();
    await assert.rejects(transport.send(call, { signal: aborted.signal, beforeSend: async () => { aborted.abort(); } }), { kind: 'aborted' });
    assert.equal(requests, 1);
    // Without the CA test, TLS refuses the certificate: nothing comes out in clear HTTP.
    await assert.rejects(createCloudTransport({ allow: { hosts: [host] }, proxy: p.url }).send(call, hooks()), { kind: 'network' });
    assert.equal(requests, 1);
  } finally { await p.shutdown(); provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});

test('gateway out of ar/negando or invalid never fallsback direct, nor external DNS in API', async () => {
  const closed = net.createServer(); const port = await listen(closed); await new Promise<void>(resolve => closed.close(() => resolve()));
  const p = await proxy({ hosts: [] });
  let lookups = 0;
  try {
    for (const url of [p.url, `http://127.0.0.1:${port}`]) {
      const transport = createCloudTransport({ allow: { hosts: [host] }, proxy: url, lookup: async () => { lookups++; return ['127.0.0.1']; } });
      await assert.rejects(transport.send(call, hooks()), TransportError);
    }
    assert.equal(lookups, 0);
    for (const url of ['', 'https://egress:8080', 'http://u:senha@egress:8080', 'http://egress:8080/?key=segredo']) assert.throws(() => createCloudTransport({ proxy: url }), { kind: 'destination' });
  } finally { await p.shutdown(); }
});

test('IPs admitted in sequence: IPv4 first, next after recusa/timeout and IPv6 as fallback, without repeating DNS', async () => {
  const provider = https.createServer({ cert, key }, (req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({ choices: [{ message: { content: 'fallback-ok' } }] }))); });
  const port = await listen(provider);
  const v6 = '2606:4700:4700::1111';
  try {
    for (const scenario of [
      { addresses: [v6, '1.1.1.1', '8.8.8.8'], winner: '8.8.8.8', hang: false, expected: ['1.1.1.1', '8.8.8.8'] },
      { addresses: [v6, '1.1.1.1'], winner: v6, hang: true, expected: ['1.1.1.1', v6] },
    ]) {
      const attempts: string[] = [];
      let lookups = 0;
      const p = await proxy({ connectTimeoutMs: 600, lookup: async () => { lookups++; return scenario.addresses; }, dial: (address, targetPort) => {
        assert.equal(targetPort, 443); attempts.push(address);
        if (address === scenario.winner) return net.connect({ host: '127.0.0.1', port });
        const refused = new net.Socket();
        if (!scenario.hang) queueMicrotask(() => refused.destroy(new Error(secret)));
        return refused;
      } });
      try {
        const transport = createCloudTransport({ allow: { hosts: [host] }, proxy: p.url, tls: { ca: cert } });
        assert.equal((await transport.send(call, hooks())).text, 'fallback-ok');
        assert.deepEqual(attempts, scenario.expected); assert.equal(lookups, 1);
        assert.ok(!JSON.stringify(p.events).includes(secret));
      } finally { await p.shutdown(); }
    }
    const p = await proxy({ lookup: async () => ['1.1.1.1', v6], dial: () => { const refused = new net.Socket(); queueMicrotask(() => refused.destroy(new Error(secret))); return refused; } });
    try {
      await assert.rejects(createCloudTransport({ allow: { hosts: [host] }, proxy: p.url, tls: { ca: cert } }).send(call, hooks()), TransportError);
      assert.equal(p.events[0]?.reason, 'network');
      assert.ok(!JSON.stringify(p.events).includes(secret));
    } finally { await p.shutdown(); }
  } finally { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); }
});

test('entry keeps traffic in both directions beyond the deadline and closes only after inactivity', { timeout: 3000 }, async () => {
  const echo = net.createServer(socket => socket.pipe(socket));
  const echoPort = await listen(echo);
  const idleMs = 150;
  const relay = createIngressRelay({ idleTimeoutMs: idleMs, dial: () => net.connect({ host: '127.0.0.1', port: echoPort }) });
  const relayPort = await listen(relay);
  const client = net.connect({ host: '127.0.0.1', port: relayPort });
  client.on('error', () => {});
  let received = 0; client.on('data', chunk => { received += chunk.length; });
  try {
    await new Promise<void>(resolve => client.once('connect', resolve));
    for (let i = 0; i < 8; i++) { client.write('x'); await sleep(40); assert.equal(client.destroyed, false); }
    assert.equal(received, 8, 'traffic continues after two windows of inactivity');
    const closed = new Promise<void>(resolve => client.once('close', () => resolve()));
    await closed;
    assert.equal(client.destroyed, true);
  } finally { client.destroy(); await new Promise<void>(resolve => relay.close(() => resolve())); await new Promise<void>(resolve => echo.close(() => resolve())); }
});

test('healthcheck requires healthy HTTP on the entrance proxy port and listener; 8081 drop is failure', async () => {
  const script = readFileSync(new URL('../../src/egress-health.sh', import.meta.url), 'utf8');
  const check = (port: number, ingress: number | '--proxy-only') =>
    promisify(execFile)('bash', ['-c', script, 'egress-health', String(port), String(ingress)], { timeout: 3000 });
  const unhealthy = http.createServer((_req, res) => { res.writeHead(503); res.end(); });
  const unhealthyPort = await listen(unhealthy);
  try {
    await assert.rejects(check(unhealthyPort, '--proxy-only'));
  } finally { await new Promise<void>(resolve => unhealthy.close(() => resolve())); }
  const p = await proxy({ hosts: [] });
  const ingress = net.createServer(socket => socket.end());
  const ingressPort = await listen(ingress);
  try {
    await check(p.port, ingressPort);
    await new Promise<void>(resolve => ingress.close(() => resolve()));
    await assert.rejects(check(p.port, ingressPort), 'proxy sozinho não basta');
    await check(p.port, '--proxy-only');
    await p.shutdown();
    await assert.rejects(check(p.port, '--proxy-only'));
    await assert.rejects(check(p.port, ingressPort));
  } finally { await p.shutdown(); if (ingress.listening) await new Promise<void>(resolve => ingress.close(() => resolve())); }
});

test('deadline, cancellation and limit of tunnels release vacancies; late DNS does not open connection after deadline', async () => {
  let late: ((ips: string[]) => void) | undefined;
  let lookups = 0;
  const p = await proxy({ connectTimeoutMs: 80, maxConnections: 1, lookup: () => { lookups++; return new Promise(resolve => { late = resolve; }); } });
  try {
    const request = http.request({ hostname: '127.0.0.1', port: p.port, method: 'CONNECT', path: `${host}:443`, agent: false });
    request.on('error', () => {}); request.end();
    while (!late) await sleep(5);
    const busy = await connect(p.port, `${host}:443`); assert.equal(busy.status, 503); busy.socket.destroy();
    await sleep(100); late!(['1.1.1.1']); await sleep(5);
    assert.equal(lookups, 1); assert.deepEqual(p.dials, []); assert.ok(p.events.some(e => e.reason === 'timeout'));
    request.destroy();
    const control = new AbortController();
    const pending = createCloudTransport({ allow: { hosts: [host] }, proxy: p.url }).send(call, { signal: control.signal, beforeSend: async () => {} });
    setTimeout(() => control.abort(), 10);
    await assert.rejects(pending, { kind: 'aborted' });
  } finally { await p.shutdown(); }
});

test('Common HTTP, upgrade and parser error are refused without reflecting log entry', async () => {
  const p = await proxy();
  try {
    assert.equal((await fetch(`${p.url}/healthz`)).status, 200);
    assert.equal((await fetch(`${p.url}/${secret}`)).status, 405);
    const raw = net.connect({ host: '127.0.0.1', port: p.port }); raw.on('error', () => {});
    raw.write(`INVALID ${secret}\r\n\r\n`); await new Promise<void>(resolve => raw.once('close', () => resolve()));
    assert.equal(p.events.length, 2); assert.ok(p.events.every(event => event.reason === 'protocol'));
    assert.ok(!JSON.stringify(p.events).includes(secret));
  } finally { await p.shutdown(); }
});

test('notifications gateway: exact host:porta pairs in 443 and 465, own event, empty list denies everything and the list of models does not count', async () => {
  for (const invalid of ['smtp.exemplo.com', 'smtp.exemplo.com:25', 'smtp.exemplo.com:80', '*:465', 'https://smtp.exemplo.com:465', '127.0.0.1:465', 'a..com:465', 'x:465:1']) assert.throws(() => parseCloudDestinations(invalid, [443, 465]), { message: 'invalid_cloud_hosts' }, invalid);
  assert.deepEqual(parseCloudDestinations('SMTP.Exemplo.com:465, smtp.exemplo.com:465,hooks.slack.com:443', [443, 465]), [{ host: 'smtp.exemplo.com', port: 465 }, { host: 'hooks.slack.com', port: 443 }]);
  assert.deepEqual(parseCloudDestinations('', [443, 465]), []);
  const smtp = 'smtp.allowed.invalid';
  const mail = (overrides: Partial<EgressProxyOptions> = {}) => proxy({ hosts: undefined, destinations: [{ host: smtp, port: 465 }, { host: host, port: 443 }], eventName: 'notification_egress', lookup: async () => ['1.1.1.1'], ...overrides });
  const p = await mail();
  try {
    // The listed host only goes on the listed port for it; outside 443/465 port and model host on the wrong port are refused without DNS.
    for (const authority of [`${smtp}:443`, `${host}:465`, `${smtp}:25`, `${smtp}:587`, 'outro.invalid:465']) {
      const r = await connect(p.port, authority); assert.equal(r.status, 403, authority); r.socket.destroy();
    }
    assert.deepEqual(p.dials, []);
    // 465 listed: the tunnel opens (200), the SNI is checked and the dial uses port 465 in the fixed public IP.
    const r = await connect(p.port, `${smtp}:465`); assert.equal(r.status, 200);
    r.socket.write(hello(smtp));
    await sleep(30); r.socket.destroy(); await sleep(10);
    assert.deepEqual(p.dials, [['1.1.1.1', 465]]);
    assert.ok(p.events.length > 0 && p.events.every(event => event.event === 'notification_egress'));
    assert.ok(p.events.some(event => event.host === smtp && event.port === 465));
    // SNI different from the CONNECT destination does not open network.
    p.dials.length = 0;
    const swapped = await connect(p.port, `${smtp}:465`); assert.equal(swapped.status, 200); swapped.socket.write(hello(host));
    await new Promise<void>(resolve => swapped.socket.once('close', () => resolve()));
    assert.deepEqual(p.dials, []);
  } finally { await p.shutdown(); }
  const empty = await mail({ destinations: [] });
  try {
    for (const authority of [`${smtp}:465`, `${host}:443`]) { const r = await connect(empty.port, authority); assert.equal(r.status, 403); r.socket.destroy(); }
    assert.deepEqual(empty.dials, []);
  } finally { await empty.shutdown(); }
});

test('list of hosts with wildcard: "*.dominion" house only subdomains; the naked domain and similar names not', async () => {
  const { hostListed, publicHttpsEgress } = await import('../../src/egress.ts');
  const list = ['*.sharepoint.com', 'graph.microsoft.com'];
  assert.equal(hostListed(list, 'contoso-my.sharepoint.com'), true);
  assert.equal(hostListed(list, 'a.b.sharepoint.com'), true);
  assert.equal(hostListed(list, 'graph.microsoft.com'), true);
  for (const bad of ['sharepoint.com', 'xsharepoint.com', 'sharepoint.com.evil.example', 'evil.example', 'x.microsoft.com']) assert.equal(hostListed(list, bad), false, bad);
  const policy = publicHttpsEgress({ hosts: list });
  assert.doesNotThrow(() => policy.check('https://contoso-my.sharepoint.com'));
  assert.throws(() => policy.check('http://contoso-my.sharepoint.com'));
  assert.throws(() => policy.check('https://evil.example'));
});
