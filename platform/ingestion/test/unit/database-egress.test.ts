import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseGate } from '../../../../connectors/database/egress.ts';
import { destinationsFromEnv, signDatabaseCapability, verifyDatabaseCapability } from '../../src/database-egress.ts';
import type { DatabaseCapability } from '../../src/database-egress.ts';
const key = randomBytes(32);
const cap = (port: number, patch: Partial<DatabaseCapability> = {}): DatabaseCapability => ({ v: 1, tenantId: 't', workspaceId: 'w', connectionId: 'c', runId: 'r', attemptId: 'a', fencingToken: 1, host: '127.0.0.1', port, expiresAt: Date.now() + 10000, nonce: randomUUID(), ...patch });
const path = () => process.platform === 'win32' ? `\\\\.\\pipe\\dc-db-${randomUUID()}` : join(tmpdir(), `dc-db-${randomUUID()}.sock`);
async function connect(socketPath: string, authority: string, token: string) { return new Promise<string>((resolve, reject) => { const socket = net.connect(socketPath); let text = ''; const timer = setTimeout(() => { socket.destroy(); reject(new Error('timeout')); }, 2000); socket.on('error', reject); socket.on('connect', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`)); socket.on('data', data => { text += data.toString(); if (text.includes('\r\n\r\n')) {
    clearTimeout(timer);
    socket.destroy();
    resolve(text);
} }); socket.on('close', () => { clearTimeout(timer); resolve(text); }); }); }
test('capacity: signature, expiration and explicit IP allowlist', () => {
    const good = cap(5432), token = signDatabaseCapability(key, good);
    assert.equal(verifyDatabaseCapability(key, token)?.tenantId, 't');
    assert.equal(verifyDatabaseCapability(randomBytes(32), token), null);
    assert.equal(verifyDatabaseCapability(key, token, good.expiresAt), null);
    for (const address of ['169.254.169.254', '0.0.0.0', '127.0.0.1'])
        assert.throws(() => destinationsFromEnv({ DATACUBE_DATABASE_DESTINATIONS: JSON.stringify([{ host: 'db.test', port: 5432, addresses: [address], tls: true }]) }));
    assert.throws(() => destinationsFromEnv({ DATACUBE_DATABASE_DESTINATIONS: JSON.stringify([{ host: 'db.test', port: 5432, addresses: ['8.8.8.8'], tls: false }]) }));
});
test('gateway: authorised destination and tokens of other tenant/porta/replay refused before bytes', { timeout: 10000 }, async () => {
    let accepts = 0;
    const target = net.createServer(s => { accepts++; s.on('error', () => { }); s.on('data', data => s.write(data)); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    const gate = createDatabaseGate({ key, destinations: [{ host: '127.0.0.1', port, addresses: ['127.0.0.1'], tls: false, allowLoopback: true }], authorize: async (c) => c.tenantId === 't' }), socket = path();
    await gate.listen(socket);
    try {
        const token = signDatabaseCapability(key, cap(port));
        assert.match(await connect(socket, `127.0.0.1:${port}`, token), /200/);
        assert.equal(accepts, 1);
        assert.match(await connect(socket, `127.0.0.1:${port}`, token), /403/);
        assert.match(await connect(socket, `127.0.0.1:${port + 1}`, signDatabaseCapability(key, cap(port))), /403/);
        assert.match(await connect(socket, `127.0.0.1:${port}`, signDatabaseCapability(key, cap(port, { tenantId: 'other' }))), /403/);
        assert.equal(accepts, 1);
    }
    finally {
        await gate.close();
        await new Promise<void>(resolve => target.close(() => resolve()));
    }
});
test('revocation during DNS does not open connection', { timeout: 10000 }, async () => {
    let allowed = true, accepts = 0;
    const target = net.createServer(s => { accepts++; s.destroy(); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    const gate = createDatabaseGate({ key, destinations: [{ host: 'db.test', port, addresses: ['127.0.0.1'], tls: false, allowLoopback: true }], authorize: async () => allowed, lookup: async () => { allowed = false; return ['127.0.0.1']; } }), socket = path();
    await gate.listen(socket);
    try {
        assert.match(await connect(socket, `db.test:${port}`, signDatabaseCapability(key, cap(port, { host: 'db.test' }))), /403/);
        assert.equal(accepts, 0);
    }
    finally {
        await gate.close();
        await new Promise<void>(resolve => target.close(() => resolve()));
    }
});
test('capacity reserved before authorisation: Simultaneous CONNECT does not reuse nonce', { timeout: 10000 }, async () => {
    let release!: () => void, entered!: () => void, accepts = 0;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const target = net.createServer(s => { accepts++; s.on('error', () => {}); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    const gate = createDatabaseGate({ key, destinations: [{ host: '127.0.0.1', port, addresses: ['127.0.0.1'], tls: false, allowLoopback: true }], authorize: async () => { entered(); await blocked; return true; } }), socket = path();
    await gate.listen(socket);
    try {
        const token = signDatabaseCapability(key, cap(port));
        const first = connect(socket, `127.0.0.1:${port}`, token);
        await waiting;
        assert.match(await connect(socket, `127.0.0.1:${port}`, token), /403/);
        assert.equal(accepts, 0);
        release();
        assert.match(await first, /200/);
        assert.equal(accepts, 1);
    } finally { release(); await gate.close(); await new Promise<void>(resolve => target.close(() => resolve())); }
});
