// The local port continues to reach the internal nginx. Only the gateway needs a non-internal network to publish the door.
// Destination compiled, no client choice, no headers/body in logs, without changing gateway protocol.
import net from 'node:net';
export interface IngressRelayOptions {
  idleTimeoutMs?: number;
  /** Only for testing in process; the executable keeps the target fixed gateway:8080. */
  dial?: () => net.Socket;
}
export function createIngressRelay(options: IngressRelayOptions = {}): net.Server {
  const sockets = new Set<net.Socket>();
  const server = net.createServer(client => {
    sockets.add(client);
    const upstream = options.dial ? options.dial() : net.connect({ host: 'gateway', port: 8080 });
    function close(): void { sockets.delete(client); client.destroy(); upstream.destroy(); }
    // setTimeout of sockets measures I/O inactivity; traffic in any direction renews the deadline.
    client.setTimeout(options.idleTimeoutMs ?? 120_000, close);
    upstream.setTimeout(options.idleTimeoutMs ?? 120_000, close);
    client.on('error', close); client.on('close', close);
    upstream.on('error', close);
    upstream.on('close', () => { if (upstream.readableEnded) client.end(); else close(); });
    client.pipe(upstream); upstream.pipe(client);
  });
  server.maxConnections = 64;
  server.on('close', () => { for (const socket of sockets) socket.destroy(); });
  return server;
}
