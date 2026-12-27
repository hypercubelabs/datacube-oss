// CONNECT porter: exact list (host, or host:porta in instances declaring ports), public DNS fixed by connection, TLS with SNI equals destination.
// One instance per purpose (models of Tess: 443; notifications: 443, 465), each with its list and its event name; never share list.
// Not finished TLS. Logs have only closed metadata; refused entries have never seen text in log.
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { publicHttpsEgress } from './egress.ts';
import { clientHelloHost } from './tls-hello.ts';

export type EgressReason = 'complete' | 'destination' | 'dns' | 'address' | 'tls' | 'capacity' | 'timeout' | 'network' | 'shutdown' | 'protocol';
export type EgressEventName = 'model_egress' | 'notification_egress' | 'map_egress' | 'git_egress';
export interface EgressEvent {
  event: EgressEventName;
  at: string;
  host: string | null;
  port: number | null;
  outcome: 'denied' | 'closed';
  reason: EgressReason;
  sentBytes: number;
  receivedBytes: number;
  durationMs: number;
}
export function parseCloudHosts(value = ''): string[] {
  const hosts = [...new Set(value.split(',').map(host => host.trim().toLowerCase()).filter(Boolean))];
  for (const host of hosts) {
    if (host.length > 253 || net.isIP(host) || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) throw new Error('invalid_cloud_hosts');
  }
  return hosts;
}

/** List `host:porta` (without schema, IP, joker or path), only on permitted ports. Repeated items are worth once; empty list denies everything. */
export function parseCloudDestinations(value = '', ports: readonly number[] = [443]): Array<{ host: string; port: number }> {
  const result = new Map<string, { host: string; port: number }>();
  for (const item of value.split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean)) {
    const match = /^([^:]+):([0-9]{1,5})$/.exec(item);
    const port = match ? Number(match[2]) : 0;
    if (!match || !ports.includes(port)) throw new Error('invalid_cloud_hosts');
    const [host] = parseCloudHosts(match[1]);
    result.set(`${host}:${port}`, { host: host!, port });
  }
  return [...result.values()];
}

export interface EgressProxyOptions {
  /** Hosts, all on port 443 (gateway of models). Ignored when `destinations` is informed. */
  hosts?: readonly string[];
  /** Exact pairs host:porta (gateway notifications). The listed host only goes on the listed ports for it. */
  destinations?: ReadonlyArray<{ host: string; port: number }>;
  /** Log event name; `model_egress` default. */
  eventName?: EgressEventName;
  log(event: EgressEvent): void;
  // Process injections for testing only; the executable does not read them from the environment.
  lookup?: (host: string) => Promise<string[]>;
  dial?: (address: string, port: number) => net.Socket;
  connectTimeoutMs?: number;
  tunnelTimeoutMs?: number;
  maxConnections?: number;
}

export function createEgressProxy(options: EgressProxyOptions): { server: http.Server; shutdown(): Promise<void> } {
  const listed = options.destinations
    ? options.destinations.map(entry => ({ host: parseCloudHosts(entry.host)[0]!, port: entry.port }))
    : parseCloudHosts((options.hosts ?? []).join(',')).map(host => ({ host, port: 443 }));
  if (listed.some(entry => !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535)) throw new Error('invalid_cloud_hosts');
  const policy = publicHttpsEgress({ hosts: listed.map(entry => entry.host), ports: [...new Set(listed.map(entry => entry.port))] });
  const eventName = options.eventName ?? 'model_egress';
  const lookup = options.lookup ?? (async (host: string) => (await dns.lookup(host, { all: true, verbatim: true })).map(entry => entry.address));
  const dial = options.dial ?? ((address: string, port: number) => net.connect({ host: address, port }));
  const connections = new Map<net.Socket, (reason: EgressReason) => void>();
  const allSockets = new Set<net.Socket>();
  const emit = (event: EgressEvent): void => { options.log(event); };
  const denied = (reason: EgressReason): void => emit({ event: eventName, at: new Date().toISOString(), host: null, port: null, outcome: 'denied', reason, sentBytes: 0, receivedBytes: 0, durationMs: 0 });
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    const health = req.method === 'GET' && req.url === '/healthz';
    if (!health) denied('protocol');
    res.writeHead(health ? 200 : 405, { connection: 'close' }); res.end();
  });
  server.maxConnections = 64;
  server.maxHeadersCount = 32;
  server.setTimeout(5000, socket => socket.destroy());
  server.on('connection', socket => { allSockets.add(socket); socket.on('close', () => allSockets.delete(socket)); });
  server.on('clientError', (_error, socket) => { denied('protocol'); socket.destroy(); });
  server.on('upgrade', (_req, socket) => { denied('protocol'); socket.destroy(); });
  server.on('connect', (req, client, head) => {
    const socket = client as net.Socket;
    socket.pause();
    socket.setTimeout(0);
    const started = Date.now();
    let host: string | null = null;
    let port: number | null = null;
    let upstream: net.Socket | undefined;
    let connected = false;
    let finished = false;
    let sentBytes = 0;
    let receivedBytes = 0;
    let timer: ReturnType<typeof setTimeout>;
    let attemptTimer: ReturnType<typeof setTimeout> | undefined;
    const connectDeadline = started + (options.connectTimeoutMs ?? 10_000);
    const finish = (reason: EgressReason): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(attemptTimer);
      connections.delete(socket);
      upstream?.destroy();
      socket.destroy();
      emit({ event: eventName, at: new Date().toISOString(), host, port, outcome: connected ? 'closed' : 'denied', reason, sentBytes, receivedBytes, durationMs: Date.now() - started });
    };
    const refuse = (reason: EgressReason, status = 403): void => {
      if (finished) return;
      socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => finish(reason));
      // Even if the client doesn't read the refusal, it releases the vacancy and socket.
      clearTimeout(timer); timer = setTimeout(() => finish(reason), 100);
    };
    timer = setTimeout(() => finish('timeout'), options.connectTimeoutMs ?? 10_000);
    socket.on('error', () => finish('network'));
    socket.on('close', () => finish('complete'));
    if (connections.size >= (options.maxConnections ?? 16)) { refuse('capacity', 503); return; }
    connections.set(socket, finish);
    if (head.length || req.headers.authorization || req.headers['proxy-authorization'] || req.headers['transfer-encoding'] || req.headers['content-length'] || !/^[a-z0-9][a-z0-9.-]*:[0-9]{1,5}$/i.test(req.url ?? '')) { refuse('destination'); return; }
    let target: ReturnType<typeof policy.check>;
    try {
      target = policy.check(`https://${req.url}`);
      if (!listed.some(entry => entry.host === target.hostname && entry.port === target.port)) throw new Error('destination');
      host = target.hostname; port = target.port;
    } catch { refuse('destination'); return; }
    void (async () => {
      let addresses: string[];
      try { addresses = await lookup(target.hostname); }
      catch { refuse('dns'); return; }
      if (finished) return;
      try { addresses = [...new Set(policy.admit(target, addresses))].sort((a, b) => Number(net.isIPv4(b)) - Number(net.isIPv4(a))); }
      catch { refuse('address'); return; }
      // The 200 only opens the TLS protocol: ClientHello is not yet sent to anyone.
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      let pending = Buffer.alloc(0);
      const hello = (chunk: Buffer): void => {
        if (finished) return;
        pending = Buffer.concat([pending, chunk]);
        let sni: string | null;
        try { sni = clientHelloHost(pending); }
        catch { finish('tls'); return; }
        if (sni === null) return;
        if (sni !== host) { finish('tls'); return; }
        socket.pause(); socket.removeListener('data', hello);
        // All IPs were checked before the first attempt. IPv4 first; no new DNS query.
        let next = 0;
        const tryNext = (): void => {
          if (finished) return;
          const remaining = connectDeadline - Date.now();
          if (remaining <= 0) { finish('timeout'); return; }
          if (next === addresses.length) { finish('network'); return; }
          const slice = Math.max(1, Math.floor(remaining / (addresses.length - next)));
          let candidate: net.Socket;
          try { candidate = dial(addresses[next++]!, target.port); }
          catch { queueMicrotask(tryNext); return; }
          upstream = candidate;
          let settled = false;
          const clean = (): void => {
            clearTimeout(attemptTimer);
            candidate.removeListener('error', retry);
            candidate.removeListener('close', retry);
            candidate.removeListener('connect', ready);
            candidate.on('error', () => {});
          };
          const retry = (): void => {
            if (settled) return;
            settled = true; clean(); candidate.destroy();
            tryNext();
          };
          const ready = (): void => {
            if (settled) return;
            settled = true; clean();
            if (finished) { candidate.destroy(); return; }
            connected = true;
            candidate.on('error', () => finish('network'));
            candidate.on('close', () => {
              if (candidate.readableEnded) socket.end(() => finish('complete'));
              else finish('network');
            });
            clearTimeout(timer); timer = setTimeout(() => finish('timeout'), options.tunnelTimeoutMs ?? 120_000);
            sentBytes += pending.length;
            candidate.write(pending); pending = Buffer.alloc(0);
            socket.on('data', (data: Buffer) => { sentBytes += data.length; });
            candidate.on('data', (data: Buffer) => { receivedBytes += data.length; });
            socket.pipe(candidate); candidate.pipe(socket);
            socket.resume();
          };
          candidate.once('error', retry); candidate.once('close', retry); candidate.once('connect', ready);
          attemptTimer = setTimeout(retry, slice);
        };
        tryNext();
      };
      socket.on('data', hello); socket.resume();
    })();
  });
  return { server, shutdown: async () => {
    for (const finish of connections.values()) finish('shutdown');
    for (const socket of allSockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
