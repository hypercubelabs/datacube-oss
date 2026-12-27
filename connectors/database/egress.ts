// Doorman TCP: Unix socket; ability to try, host/porta/IP approved and live authorization.
import http from 'node:http';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { chmod } from 'node:fs/promises';
import { prepareUnixSocket } from './unix-socket.ts';
import { resolveDestination, verifyDatabaseCapability } from '../../platform/ingestion/src/database-egress.ts';
import { addressAllowed, tlsAllowed } from '../../platform/ingestion/src/object-storage-egress.ts';
import { managedAddressAllowed } from '../../platform/ingestion/src/managed-egress.ts';
import type { ManagedEgressOptions } from '../../platform/ingestion/src/managed-egress.ts';
import type { DatabaseCapability, DatabaseDestination } from '../../platform/ingestion/src/database-egress.ts';
/** CONNECT to the output gateway of the installation with IP already checked as destination; any response that is not 200 clean refusal. */
function tunnelThroughProxy(proxy: string, address: string, port: number): Promise<net.Socket> {
    const url = new URL(proxy), authority = `${net.isIP(address) === 6 ? '[' + address + ']' : address}:${port}`;
    return new Promise((resolve, reject) => {
        const request = http.request({ hostname: url.hostname, port: url.port || 80, method: 'CONNECT', path: authority, headers: { host: authority }, agent: false, maxHeaderSize: 8192, timeout: 5000 });
        request.on('timeout', () => request.destroy(new Error('timeout')));
        request.on('error', reject);
        request.on('response', response => { response.destroy(); reject(new Error('proxy')); });
        request.on('connect', (response, raw, head) => { if (response.statusCode !== 200 || head.length) { raw.destroy(); reject(new Error('proxy')); return; } resolve(raw); });
        request.end();
    });
}
export function createDatabaseGate(options: {
    key: Uint8Array;
    destinations: readonly DatabaseDestination[];
    authorize: (cap: DatabaseCapability) => Promise<boolean>;
    lookup?: (host: string) => Promise<string[]>;
    /** Object storage (DAT-145): no list; the connection server is checked by live authorization and gateway resolves the name. privadas/loopback networks only with administrator opt-in. */
    objectStorage?: { allowPrivate: boolean };
    /** Managed connector rest (DAT-248, slice 3): no list; the domain comes from spec (checked by authorization), the gateway solves the name, requires only public IPs and TLS, and connects to the checked IP (direct or by CONNECT to the output gateway of the installation, always with the literal IP). */
    managed?: ManagedEgressOptions;
}) {
    const sockets = new Set<net.Socket>();
    const used = new Map<string, number>();
    const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (_req, res) => { res.writeHead(405); res.end(); });
    server.on('connect', (req, client, head) => {
        const socket = client as net.Socket;
        let upstream: net.Socket | undefined;
        let timer: NodeJS.Timeout | undefined;
        let recheck: NodeJS.Timeout | undefined;
        let checking = false;
        const close = () => { socket.destroy(); upstream?.destroy(); sockets.delete(socket); if (timer)
            clearTimeout(timer); if (recheck)
            clearInterval(recheck); };
        const deny = () => { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); setTimeout(close, 25).unref(); };
        if (sockets.size >= 8 || head.length) {
            deny();
            return;
        }
        sockets.add(socket);
        socket.on('error', close);
        socket.on('close', close);
        timer = setTimeout(close, 5000);
        void (async () => {
            try {
                const header = req.headers['proxy-authorization'];
                const cap = typeof header === 'string' && header.startsWith('Bearer ') ? verifyDatabaseCapability(options.key, header.slice(7)) : null;
                if (!cap || req.url !== `${cap.host}:${cap.port}`) {
                    deny();
                    return;
                }
                for (const [k, expiry] of used)
                    if (expiry <= Date.now())
                        used.delete(k);
                const objectStorage = cap.kind === 'object-storage', managed = cap.kind === 'managed';
                // Database (DAT-248, slice 5): administrative list or literal public IP with TLS (loopback only in #790) test mode.
                const dest = objectStorage || managed ? undefined : resolveDestination(options.destinations, cap.host, cap.port, { testLoopback: options.managed?.testLoopback === true });
                // Managed: requires configuration of type, TLS in capacity and a NOME (the domain of spec); literal IP never.
                if (objectStorage && !options.objectStorage || managed && (!options.managed || cap.tls !== true || net.isIP(cap.host)) || !objectStorage && !managed && !dest || used.has(cap.nonce)) {
                    deny();
                    return;
                }
                // Synchronous reserve: no authorization/DNS may let another call reuse the token.
                used.set(cap.nonce, cap.expiresAt);
                if (!await options.authorize(cap)) {
                    deny();
                    return;
                }
                const addresses = net.isIP(cap.host) ? [cap.host] : await (options.lookup ?? (async (host) => (await lookup(host, { all: true, verbatim: true })).map(a => a.address)))(cap.host);
                const refused = objectStorage ? addresses.some(ip => !addressAllowed(ip, options.objectStorage!.allowPrivate)) || !tlsAllowed(addresses, cap.tls === true)
                    : managed ? addresses.some(ip => !managedAddressAllowed(ip, options.managed!.testLoopback))
                        : addresses.some(ip => !dest!.addresses.includes(ip));
                if (!addresses.length || refused || cap.expiresAt <= Date.now() || socket.destroyed || !await options.authorize(cap)) {
                    deny();
                    return;
                }
                clearTimeout(timer);
                timer = setTimeout(close, cap.expiresAt - Date.now());
                const established = () => { void (async () => { if (socket.destroyed || cap.expiresAt <= Date.now() || !await options.authorize(cap))
                    return close(); socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); socket.pipe(upstream!); upstream!.pipe(socket); })().catch(close); };
                // Always to the admitted address, never to the name. By the installation exit gateway CONNECT takes the literal IP: the fixed IP remains valid.
                if (managed && options.managed!.proxy) {
                    upstream = await tunnelThroughProxy(options.managed!.proxy, addresses[0]!, cap.port);
                    if (socket.destroyed) { close(); return; }
                    upstream.on('error', close);
                    upstream.on('close', close);
                    established();
                }
                else {
                    upstream = net.connect({ host: addresses[0]!, port: cap.port });
                    upstream.on('error', close);
                    upstream.on('close', close);
                    upstream.once('connect', established);
                }
                // Repeal/change of fencing even closes tunnel already open, not more than 1 second.
                recheck = setInterval(() => { if (checking)
                    return; checking = true; void options.authorize(cap).then(ok => { checking = false; if (!ok)
                    close(); }, close); }, 1000);
            }
            catch {
                deny();
            }
        })();
    });
    return { server, async listen(path: string) { await prepareUnixSocket(path); await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); }); if (process.platform !== 'win32')
            await chmod(path, 0o666); }, async close() { for (const s of sockets)
            s.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
