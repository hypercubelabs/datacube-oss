// Public installation address (DATACUBE_PUBLIC_URL): The source the browser uses to open Datacube.
// Standard http://127.0.0.1:<porta>. Another address (name of home network, local network IP or Tailscale) is operator choice:
// login, cookie, Dex emitter and redirect follow this address, and only it. Nothing here comes from the client's Host/X-Forwarded-Host.
export interface PublicOrigin {
  /** Normalized origin without final bar (e.g. http://datacube.casa:8470). */
  origin: string;
  /** Host as browser sends in the Host header (ports omitted when it is schema default). */
  host: string;
  hostname: string;
  protocol: 'http:' | 'https:';
  /** Effective port (80/443 when the URL does not bring port). */
  port: number;
  /** true when it is fixed loopback origin (http://127.0.0.1:<porta>), the only one where Apps are isolated. */
  loopback: boolean;
}

const dnsName = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function parsePublicOrigin(value: string): PublicOrigin {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error('public origin must be an http(s) URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('public origin must be http or https');
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash || value.includes('?') || value.includes('#')) throw new Error('public origin must be scheme, host and port only');
  // Only DNS or IPv4: IPv6 name between brackets and names with special characters are outside the gateway Host map.
  if (!dnsName.test(u.hostname) && !ipv4.test(u.hostname)) throw new Error('public origin host must be a DNS name or IPv4 address');
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('public origin port out of range');
  const protocol = u.protocol;
  return { origin: u.origin, host: u.host, hostname: u.hostname, protocol, port,
    loopback: protocol === 'http:' && u.hostname === '127.0.0.1' && u.port !== '' && port >= 1024 };
}

/** Origin used by the installation: DATACUBE_PUBLIC_URL when set, other than loopback on the installation port. */
export function installationOrigin(port: number, publicUrl?: string): PublicOrigin {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid port');
  return parsePublicOrigin(publicUrl && publicUrl.trim() ? publicUrl.trim() : `http://127.0.0.1:${port}`);
}
