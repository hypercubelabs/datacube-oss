// Adapters' exit policy: where the installation agrees to send the prompt. Two independent conferences:
//   check() without network, in the provider's record and before any connection: schematic, port, user/password, query, fragment, host;
//   admit() with the addresses that DNS returned: everyone needs to be of the right type (cloud: public; location: loopback or private network).
// The connection uses the admitted address (http.ts), not the name: reopening the resolution between the conference and the connection (DNS rebinding) does
// not change the destination. Redirection is never followed, environment proxy is never used.
import { BlockList, isIP } from 'node:net';
import { RouteRefusal } from './errors.ts';

export type AddressClass = 'loopback' | 'private' | 'public' | 'reserved';

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
const privateRanges = new BlockList();
for (const [network, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]] as const) privateRanges.addSubnet(network, bits, 'ipv4');
privateRanges.addSubnet('fc00::', 7, 'ipv6');
// Link-local (169.254/16 includes cloud metadata service), documentation, multicast, reserved, NAT64, 6to4 and Teredo: never model destination.
const reserved = new BlockList();
for (const [network, bits] of [['0.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) reserved.addSubnet(network, bits, 'ipv4');
// ::/96 (IPv4 compatible, discontinued; contains :: and ::1, and ::1 is treated as loopback before this list), fec0::/10 (site-local), 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64),
// 100::/64, 2001::/32 (Teredo), 2001:10::/28 (ORCHID), 2001:db8::/32, 2002::/16 (6to4), 3fff::/20 (documentation), ::ffff:0:0:0/96 (IPv4 translated, SIIT), fe80::/10, ff00::/8.
for (const [network, bits] of [['::', 96], ['fec0::', 10], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:10::', 28], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['::ffff:0:0:0', 96], ['fe80::', 10], ['ff00::', 8]] as const) reserved.addSubnet(network, bits, 'ipv6');

const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i;

/** Class of an IP address. Text that is not IP is reserved (never admitted). */
export function classify(address: string): AddressClass {
  const family = isIP(address);
  if (family === 0) return 'reserved';
  // IPv4 built in IPv6 (:ffff:10.0.0.1) is IPv4; the hexadecimal form (:ffff:a00:1) the Node blocking list also maps.
  const v4 = mapped.exec(address);
  const target = v4 ? v4[1]! : address;
  const kind = v4 ? 'ipv4' : family === 4 ? 'ipv4' : 'ipv6';
  if (loopback.check(target, kind)) return 'loopback';
  if (reserved.check(target, kind)) return 'reserved';
  if (privateRanges.check(target, kind)) return 'private';
  return 'public';
}

export interface EgressTarget {
  url: URL;
  /** Host without brackets, in tiny. */
  hostname: string;
  port: number;
  secure: boolean;
  /** Base path without final bar ('' or '/v1'). */
  basePath: string;
  /** Is the host a literal IP? So there is no DNS. */
  literal: boolean;
}

export interface EgressPolicy {
  /** Checks the networkless endpoint. Launch RouteRefusal('destination_denied'). */
  check(endpoint: string): EgressTarget;
  /** Check the resolved addresses and return those that can be used in connection, in order (all already checked). Launch RouteRefusal('destination_denied'). */
  admit(target: EgressTarget, addresses: readonly string[]): string[];
}

const denied = (detail: string): never => { throw new RouteRefusal('destination_denied', detail); };
const pathPattern = /^(?:\/[A-Za-z0-9._~-]+)*\/?$/;

/** Rules common to all policy: absolute URL, only http/https, no user, password, query or fragment, simple path. */
export function parseEndpoint(endpoint: string, schemes: readonly string[]): EgressTarget {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return denied('url');
  }
  if (!schemes.includes(url.protocol)) denied('scheme');
  if (url.username || url.password) denied('credentials');
  if (url.search || url.hash) denied('query');
  if (!url.hostname || endpoint.length > 2048) denied('host');
  // The original text also: WHATWG normalizes `/v1/../x` for `/x` and `%2e%2e` for `..`, and what the administrator typed must be what it is worth.
  if (/[%\\]|\.\./.test(endpoint) || !pathPattern.test(url.pathname)) denied('path');
  const secure = url.protocol === 'https:';
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) denied('port');
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return { url, hostname, port, secure, basePath: url.pathname.replace(/\/+$/, ''), literal: isIP(hostname) !== 0 };
}

export interface PublicHttpsOptions {
  /** Public hosts that the installation accepts (DATACUBE_MODEL_CLOUD_HOSTS). LISTA VAZIA or AUSENTE = no cloud destination (closed failure). */
  hosts?: readonly string[];
  /** Doors accepted. Standard: 443. */
  ports?: readonly number[];
}

/** Match exact hosts or subdomains of `*.example.com`. A wildcard requires another label and excludes the bare domain and lookalikes such as xexample.com. */
export function hostListed(hosts: readonly string[], hostname: string): boolean {
  return hosts.some(entry => entry.startsWith('*.') ? entry.length > 3 && hostname.length > entry.length - 1 && hostname.endsWith(entry.slice(1)) : entry === hostname);
}

/** Cloud Provider: https only, port 443, NOME that is on the installation list (no list, nothing) and resolves only for public addresses. */
export function publicHttpsEgress(options: PublicHttpsOptions = {}): EgressPolicy {
  const hosts = (options.hosts ?? []).map(host => host.toLowerCase());
  const ports = options.ports ?? [443];
  return {
    check(endpoint) {
      const target = parseEndpoint(endpoint, ['https:']);
      if (target.literal) denied('ip_literal');
      if (!ports.includes(target.port)) denied('port');
      if (!hostListed(hosts, target.hostname)) denied('host_not_listed');
      return target;
    },
    admit(_target, addresses) {
      if (addresses.length === 0 || !addresses.every(address => classify(address) === 'public')) denied('address');
      return [...addresses];
    },
  };
}

export interface ListedHost {
  host: string;
  port: number;
}

/** `host:porta` or `[ipv6]:porta`, the port is mandatory. Null if the text does not have that form. */
export function parseListedHost(entry: string): ListedHost | null {
  const match = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)):([0-9]{1,5})$/i.exec(entry.trim());
  if (!match) return null;
  const port = Number(match[3]);
  return port >= 1 && port <= 65535 ? { host: (match[1] ?? match[2])!.toLowerCase(), port } : null;
}

export interface LocalOptions {
  /** Destinations of the local model that the installation accepts (DATACUBE_MODEL_LOCAL_HOSTS), each `host:porta`: the service name in Compose, 127.0.0.1:8080... Empty list = no destination. */
  hosts: readonly string[];
}

/**
 * * Local model: Host and port need to be in the installation list (only the host configured port listed) and name resolves for loopback or
 * private network; never to public address. Entry of the list without port is ignored (does not see "any port").
 */
export function localEgress(options: LocalOptions): EgressPolicy {
  const listed = options.hosts.map(parseListedHost).filter((entry): entry is ListedHost => entry !== null);
  return {
    check(endpoint) {
      const target = parseEndpoint(endpoint, ['http:', 'https:']);
      if (!listed.some(entry => entry.host === target.hostname && entry.port === target.port)) denied('host_not_listed');
      return target;
    },
    admit(_target, addresses) {
      if (addresses.length === 0 || !addresses.every(address => ['loopback', 'private'].includes(classify(address)))) denied('address');
      return [...addresses];
    },
  };
}
