import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseGate } from '../../../../connectors/database/egress.ts';
import { signDatabaseCapability, verifyDatabaseCapability } from '../../src/database-egress.ts';
import type { DatabaseCapability } from '../../src/database-egress.ts';
import { addressAllowed, connectHost, isBucketName, parseEndpoint, tlsAllowed } from '../../src/object-storage-egress.ts';
import { formatOfKey } from '../../src/object-storage-batch.ts';
import { objectStorageFunctionSource } from '../../src/generated/object-storage-source.ts';
const key = randomBytes(32);
const cap = (port: number, patch: Partial<DatabaseCapability> = {}): DatabaseCapability => ({ v: 1, tenantId: 't', workspaceId: 'w', connectionId: 'c', runId: 'r', attemptId: 'a', fencingToken: 1, host: 'files.test', port, expiresAt: Date.now() + 10000, nonce: randomUUID(), kind: 'object-storage', tls: false, ...patch });
const path = () => process.platform === 'win32' ? `\\\\.\\pipe\\dc-os-${randomUUID()}` : join(tmpdir(), `dc-os-${randomUUID()}.sock`);
async function connect(socketPath: string, authority: string, token: string) { return new Promise<string>((resolve) => { const socket = net.connect(socketPath); let text = ''; const timer = setTimeout(() => { socket.destroy(); resolve(text); }, 3000); socket.on('connect', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`)); socket.on('data', d => { text += d.toString(); if (text.includes('\r\n\r\n')) { clearTimeout(timer); socket.destroy(); resolve(text); } }); socket.on('close', () => { clearTimeout(timer); resolve(text); }); socket.on('error', () => { }); }); }
test('endpoint: protocol, server and port only; path style connection buffer and server', () => {
    assert.deepEqual(parseEndpoint('https://s3.us-east-1.amazonaws.com'), { host: 's3.us-east-1.amazonaws.com', port: 443, tls: true });
    assert.deepEqual(parseEndpoint('http://minio.local:9000/'), { host: 'minio.local', port: 9000, tls: false });
    for (const bad of ['ftp://x.com', 'https://x.com/caminho', 'https://user@x.com', 'https://x.com:99999', 'x.com', 'https://X.com', 'https://x.com?a=1'])
        assert.equal(parseEndpoint(bad), null, bad);
    const ep = parseEndpoint('https://r2.example.com')!;
    assert.equal(connectHost(ep, 'meu-bucket', true), 'r2.example.com');
    assert.equal(connectHost(ep, 'meu-bucket', false), 'meu-bucket.r2.example.com');
    assert.equal(isBucketName('dados-exemplo'), true);
    for (const bad of ['Ab', 'a', 'a..b', '-ab', 'ab-', 'UPPER', 'a_b'])
        assert.equal(isBucketName(bad), false, bad);
});
test('addresses: reservado/metadata never; private and loopback only with opt-in; without TLS only off the Internet', () => {
    assert.equal(addressAllowed('8.8.8.8', false), true);
    for (const reserved of ['169.254.169.254', '0.0.0.0', '224.0.0.1', 'fe80::1', 'texto'])
        assert.equal(addressAllowed(reserved, true), false, reserved);
    for (const local of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '::1'])
        assert.deepEqual([addressAllowed(local, false), addressAllowed(local, true)], [false, true], local);
    assert.equal(tlsAllowed(['8.8.8.8'], false), false);
    assert.equal(tlsAllowed(['8.8.8.8'], true), true);
    assert.equal(tlsAllowed(['10.0.0.5'], false), true);
});
test('capacity: type is signed and an unknown type is refused', () => {
    const token = signDatabaseCapability(key, cap(9000));
    assert.equal(verifyDatabaseCapability(key, token)?.kind, 'object-storage');
    assert.equal(verifyDatabaseCapability(key, signDatabaseCapability(key, { ...cap(9000), kind: 'outro' as never })), null);
});
test('gateway: server of the connection solved; private, private without opt-in and HTTP for the Internet are refused before connecting; without configuration of type, refusal', { timeout: 15000 }, async () => {
    let accepts = 0;
    const target = net.createServer(s => { accepts++; s.on('error', () => { }); s.on('data', d => s.write(d)); });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    const port = (target.address() as net.AddressInfo).port;
    let resolved = ['127.0.0.1'];
    const lookup = async () => resolved;
    const closed = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup }), open = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup, objectStorage: { allowPrivate: true } }), plain = createDatabaseGate({ key, destinations: [], authorize: async () => true, lookup, objectStorage: { allowPrivate: false } });
    const sockets = [path(), path(), path()];
    await Promise.all([closed.listen(sockets[0]!), open.listen(sockets[1]!), plain.listen(sockets[2]!)]);
    try {
        const authority = `files.test:${port}`, fresh = (patch: Partial<DatabaseCapability> = {}) => signDatabaseCapability(key, cap(port, patch));
        assert.match(await connect(sockets[0]!, authority, fresh()), /403/, 'without the type configuration');
        assert.equal(accepts, 0);
        assert.match(await connect(sockets[2]!, authority, fresh()), /403/, 'loopback without opt-in');
        resolved = ['169.254.169.254'];
        assert.match(await connect(sockets[1]!, authority, fresh()), /403/, 'methadata never, not even with opt-in');
        resolved = ['8.8.8.8'];
        assert.match(await connect(sockets[2]!, authority, fresh({ tls: false })), /403/, 'HTTP to public address');
        resolved = ['127.0.0.1', '169.254.169.254'];
        assert.match(await connect(sockets[1]!, authority, fresh()), /403/, 'a bad address among the resolved refuses everything');
        assert.equal(accepts, 0);
        resolved = ['127.0.0.1'];
        const token = fresh();
        assert.match(await connect(sockets[1]!, authority, token), /200/, 'with opt-in loopback passes');
        assert.equal(accepts, 1);
        assert.match(await connect(sockets[1]!, authority, token), /403/, 'capacity is not reusable');
        assert.match(await connect(sockets[1]!, `outro.test:${port}`, fresh()), /403/, 'destination other than signed');
    }
    finally {
        await Promise.all([closed.close(), open.close(), plain.close()]);
        await new Promise<void>(resolve => target.close(() => resolve()));
    }
});
test('buffer formats: same as file upload (TSV as CSV), and the isolated machine function follows the same rule', () => {
    const cases: Array<[string, string | null]> = [['a/pedidos.csv', 'csv'], ['a/PEDIDOS.TSV', 'csv'], ['a/p.tab', 'csv'], ['a/p.json', 'json'], ['a/p.jsonl', 'json'], ['a/p.ndjson', 'json'], ['a/p.parquet', 'parquet'],
        ['a/p.xlsx', 'xlsx'], ['a/p.xlsm', 'xlsx'], ['a/notas.txt', 'text'], ['a/p.xml', 'xml'], ['a/p.avro', 'avro'], ['a/p.xls', null], ['a/p.pdf', null], ['a/csv', null], ['a/p.csv.gz', null]];
    for (const [key, format] of cases)
        assert.equal(formatOfKey(key), format, key);
    // FORMATS of function (Python): Each suffix gives the same format as formatOfKey.
    const block = /^FORMATS = \(([\s\S]*?)\)\n\n/m.exec(objectStorageFunctionSource)?.[1] ?? '';
    const pairs = [...block.matchAll(/\("(\w+)", \(([^)]*)\)\)/g)].flatMap(([, kind, suffixes]) => [...suffixes!.matchAll(/"(\.[a-z]+)"/g)].map(([, suffix]) => [kind!, suffix!] as const));
    assert.equal(pairs.length, 12);
    for (const [kind, suffix] of pairs)
        assert.equal(formatOfKey('x' + suffix), kind, suffix);
});
