// Egress by domain of managed connectors (DAT-248, slice 3): the real barrier, with local fake server and explicit test mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseGate } from '../../../../connectors/database/egress.ts';
import { signDatabaseCapability, verifyDatabaseCapability } from '../../src/database-egress.ts';
import type { DatabaseCapability } from '../../src/database-egress.ts';
import { MANAGED_PROXY_ENV, MANAGED_TEST_LOOPBACK_ENV, managedAddressAllowed, managedEgressFromEnv, managedHostAllowed, parseManagedProxy } from '../../src/managed-egress.ts';

const key = randomBytes(32);
const cap = (port: number, patch: Partial<DatabaseCapability> = {}): DatabaseCapability => ({ v: 1, tenantId: 't', workspaceId: 'w', connectionId: 'c', runId: 'r', attemptId: 'a', fencingToken: 1, host: 'api.acme.test', port, expiresAt: Date.now() + 10000, nonce: randomUUID(), kind: 'managed', tls: true, ...patch });
const path = () => process.platform === 'win32' ? `\\\\.\\pipe\\dc-mg-${randomUUID()}` : join(tmpdir(), `dc-mg-${randomUUID()}.sock`);
async function connect(socketPath: string, authority: string, token: string) {
    return new Promise<string>((resolve) => {
        const socket = net.connect(socketPath); let text = '';
        const timer = setTimeout(() => { socket.destroy(); resolve(text); }, 3000);
        socket.on('connect', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`));
        socket.on('data', d => { text += d.toString(); if (text.includes('\r\n\r\n')) { clearTimeout(timer); socket.destroy(); resolve(text); } });
        socket.on('close', () => { clearTimeout(timer); resolve(text); });
        socket.on('error', () => { });
    });
}

test('test mode: the variable only exists with NODE_ENV=test; out of this it drops the configuration', () => {
    assert.deepEqual(managedEgressFromEnv({}), { proxy: null, testLoopback: false });
    assert.deepEqual(managedEgressFromEnv({ NODE_ENV: 'test', [MANAGED_TEST_LOOPBACK_ENV]: 'on' }), { proxy: null, testLoopback: true });
    for (const env of [undefined, 'production', 'development', 'Test', '']) assert.throws(() => managedEgressFromEnv({ ...(env === undefined ? {} : { NODE_ENV: env }), [MANAGED_TEST_LOOPBACK_ENV]: 'on' }), /NODE_ENV=test/, String(env));
    assert.throws(() => managedEgressFromEnv({ NODE_ENV: 'test', [MANAGED_TEST_LOOPBACK_ENV]: 'true' }), /use on/);
    assert.deepEqual(managedEgressFromEnv({ NODE_ENV: 'production', [MANAGED_TEST_LOOPBACK_ENV]: '' }), { proxy: null, testLoopback: false }, 'empty is missing');
    assert.equal(managedEgressFromEnv({ [MANAGED_PROXY_ENV]: 'http://gate.internal:3128/' }).proxy, 'http://gate.internal:3128');
    for (const bad of ['https://gate:3128', 'http://u:p@gate:3128', 'http://gate:3128/x', 'http://gate:3128/?a=1', 'gate:3128', '']) if (bad) assert.throws(() => parseManagedProxy(bad), /endereço interno inválido/, bad);
});

test('addresses: public only; loopback only in test mode; private, link-local, CGNAT, multicast, reserved, ULA and IPv4 mapped never', () => {
    for (const ip of ['8.8.8.8', '2606:4700::1111', '93.184.216.34']) assert.equal(managedAddressAllowed(ip, false), true, ip);
    const refused = ['127.0.0.1', '127.1.2.3', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.64.0.1', '100.127.0.1', '169.254.169.254', '169.254.1.1', '224.0.0.1', '239.1.1.1', '240.0.0.1', '255.255.255.255', '0.0.0.0', '192.0.0.1', '198.18.0.1',
        '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'fec0::1', 'ff02::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:a00:1', '64:ff9b::a00:1', '2001:db8::1', 'texto', ''];
    for (const ip of refused) assert.equal(managedAddressAllowed(ip, false), false, ip);
    for (const loop of ['127.0.0.1', '::1']) assert.equal(managedAddressAllowed(loop, true), true, loop + ' no modo de teste');
    for (const ip of ['10.1.2.3', '169.254.169.254', 'fe80::1', '::ffff:127.0.0.1']) assert.equal(managedAddressAllowed(ip, true), false, ip + ' nem no modo de teste');
    assert.equal(managedHostAllowed(['api.acme.com', '*.zendesk.com'], 'api.acme.com'), true);
    assert.equal(managedHostAllowed(['api.acme.com', '*.zendesk.com'], 'acme.zendesk.com'), true);
    for (const host of ['zendesk.com', 'xzendesk.com', 'acme.zendesk.com.evil.test', 'evil.acme.com', 'api.acme.com.evil.test', '10.0.0.1']) assert.equal(managedHostAllowed(['api.acme.com', '*.zendesk.com'], host), false, host);
});

test('managed capacity is signed with type and requires tls', () => {
    const token = signDatabaseCapability(key, cap(443));
    assert.equal(verifyDatabaseCapability(key, token)?.kind, 'managed');
});

test('gateway: domain outside the configuration, loopback/privado/metadata/::1, HTTP, rebinding and literal IP are refused before connecting; the fake server only passes in test mode', { timeout: 20000 }, async () => {
    let accepts = 0;
    const target = net.createServer(s => { accepts++; s.on('error', () => { }); s.on('data', d => s.write(d)); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    let resolved: string[] = ['127.0.0.1'];
    const lookups: string[] = [];
    const lookup = async (host: string) => { lookups.push(host); return resolved; };
    const none = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup });
    const prod = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup, managed: { proxy: null, testLoopback: false } });
    const testing = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup, managed: { proxy: null, testLoopback: true } });
    const sockets = [path(), path(), path()];
    await Promise.all([none.listen(sockets[0]!), prod.listen(sockets[1]!), testing.listen(sockets[2]!)]);
    try {
        const authority = `api.acme.test:${port}`, fresh = (patch: Partial<DatabaseCapability> = {}) => signDatabaseCapability(key, cap(port, patch));
        assert.match(await connect(sockets[0]!, authority, fresh()), /403/, 'without the type configuration');
        assert.equal(lookups.length, 0, 'without DNS before type conference');
        // Production: the false server (loopback) never passes; nor does the rest of the internal network.
        for (const ips of [['127.0.0.1'], ['10.0.0.5'], ['169.254.169.254'], ['::1'], ['172.16.0.1'], ['100.64.0.1'], ['fd00::1'], ['::ffff:127.0.0.1'], ['8.8.8.8', '10.0.0.1']]) {
            resolved = ips;
            assert.match(await connect(sockets[1]!, authority, fresh()), /403/, ips.join());
        }
        assert.equal(accepts, 0);
        // Test mode: loopback passes; private network and metadata remain denied; HTTP (tls:false) and literal IP as well.
        for (const ips of [['10.0.0.5'], ['169.254.169.254'], ['192.168.1.1'], ['fe80::1']]) {
            resolved = ips;
            assert.match(await connect(sockets[2]!, authority, fresh()), /403/, ips.join() + ' no modo de teste');
        }
        resolved = ['127.0.0.1'];
        assert.match(await connect(sockets[2]!, authority, fresh({ tls: false })), /403/, 'without TLS');
        assert.match(await connect(sockets[2]!, `127.0.0.1:${port}`, fresh({ host: '127.0.0.1' })), /403/, 'literal IP instead of domain');
        assert.match(await connect(sockets[2]!, `outro.test:${port}`, fresh()), /403/, 'destination other than signed');
        assert.equal(accepts, 0);
        const token = fresh();
        assert.match(await connect(sockets[2]!, authority, token), /200/, 'fake server in test mode');
        assert.equal(accepts, 1);
        assert.match(await connect(sockets[2]!, authority, token), /403/, 'capacity is not reusable');
        // Rebinding: the second call resolves again and now private is refused; the first one called the checked IP, not the name.
        resolved = ['10.0.0.1'];
        const before = lookups.length;
        assert.match(await connect(sockets[2]!, authority, fresh()), /403/, 'rebinding to private network');
        assert.equal(lookups.length, before + 1, 'each CONNECT solves the name again');
        assert.equal(accepts, 1);
    }
    finally {
        await Promise.all([none.close(), prod.close(), testing.close()]);
        await new Promise<void>(resolve => target.close(() => resolve()));
    }
});

test('gateway with the installation\'s egress proxy: CONNECT to proxy takes the IP already checked, never name; proxy refusal is 403', { timeout: 20000 }, async () => {
    let accepts = 0;
    const target = net.createServer(s => { accepts++; s.on('error', () => { }); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    const seen: string[] = [];
    let refuse = false;
    const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
    proxy.on('connect', (req, client, head) => {
        seen.push(req.url ?? '');
        if (refuse || head.length) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
        const [host, p] = (req.url ?? '').split(':');
        const upstream = net.connect({ host: host!, port: Number(p) }, () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); client.pipe(upstream); upstream.pipe(client); });
        upstream.on('error', () => client.destroy());
        client.on('error', () => upstream.destroy());
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxy.address() as net.AddressInfo).port;
    const gate = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup: async () => ['127.0.0.1'], managed: { proxy: `http://127.0.0.1:${proxyPort}`, testLoopback: true } });
    const socket = path();
    await gate.listen(socket);
    try {
        const authority = `api.acme.test:${port}`;
        assert.match(await connect(socket, authority, signDatabaseCapability(key, cap(port))), /200/);
        assert.deepEqual(seen, [`127.0.0.1:${port}`], 'proxy gets IP checked, not domain');
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(accepts, 1);
        refuse = true;
        assert.match(await connect(socket, authority, signDatabaseCapability(key, cap(port))), /403/, 'proxy refusal');
        assert.equal(accepts, 1);
    }
    finally {
        await gate.close();
        await new Promise<void>(resolve => proxy.close(() => resolve()));
        await new Promise<void>(resolve => target.close(() => resolve()));
    }
});
