// CONNECT explicit to internal gateway; TLS and the last authorization remain in API. Never uses environment proxy or direct fallback.
import http from 'node:http';
import tls from 'node:tls';
import type net from 'node:net';
import { TransportError } from './transport.ts';

export function validateProxy(proxy: string): URL {
  let url: URL;
  try { url = new URL(proxy); } catch { throw new TransportError('destination'); }
  // Infrastructure address fixed by the installation. It is neither provider parameter nor accept credential, path or query.
  if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new TransportError('destination');
  return url;
}

export function connectTunnel(proxy: string, hostname: string, signal: AbortSignal, timeoutMs: number, extra?: tls.ConnectionOptions): Promise<net.Socket> {
  const url = validateProxy(proxy);
  if (signal.aborted) return Promise.reject(new TransportError('aborted'));
  return new Promise((resolve, reject) => {
    let socket: net.Socket | undefined;
    let settled = false;
    const request = http.request({ hostname: url.hostname, port: url.port || 80, method: 'CONNECT', path: `${hostname}:443`, agent: false, maxHeaderSize: 8192, headers: { host: `${hostname}:443` } });
    const finish = (error?: TransportError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) { request.destroy(); socket?.destroy(); reject(error); }
      else { socket!.on('error', () => {}); resolve(socket!); }
    };
    const abort = (): void => finish(new TransportError('aborted'));
    const timer = setTimeout(() => finish(new TransportError('timeout')), timeoutMs);
    request.on('error', () => finish(new TransportError('network')));
    request.on('response', response => { response.destroy(); finish(new TransportError('destination')); });
    request.on('connect', (response, raw, head) => {
      socket = raw;
      if (settled) { raw.destroy(); return; }
      if (response.statusCode !== 200 || head.length) { finish(new TransportError('destination')); return; }
      socket = tls.connect({ ...extra, socket: raw, servername: hostname, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'], rejectUnauthorized: true });
      socket.on('error', () => finish(new TransportError('network')));
      socket.once('close', () => finish(new TransportError('network')));
      socket.once('secureConnect', () => finish());
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort(); else request.end();
  });
}
