// Closed administrative list and capabilities by attempt. No DNS in API process.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { classify } from '../../ai/router/src/egress.ts';
export interface DatabaseDestination {
    host: string;
    port: number;
    addresses: string[];
    tls: boolean;
    allowLoopback?: boolean;
}
export interface DatabaseCapability {
    v: 1;
    tenantId: string;
    workspaceId: string;
    connectionId: string;
    runId: string;
    attemptId: string;
    fencingToken: number;
    host: string;
    port: number;
    expiresAt: number;
    nonce: string;
    /** Absent = database (administrative list). object-storage = only the connection server, provided live by authorization. 'managed' = managed connector rest: spec domain, public IP only, mandatory TLS. */
    kind?: 'object-storage' | 'odata' | 'custom' | 'managed';
    /** Object storage: Does the connection use TLS? Without TLS the gateway only connects to non-public address. Managed: needs to be true. */
    tls?: boolean;
}
export const DATABASE_SOCKET = '/run/datacube/database-egress.sock';
export const DATABASE_CAPABILITY = '__database_egress';
export function destinationsFromEnv(env: Record<string, string | undefined>): DatabaseDestination[] {
    const raw = JSON.parse(env.DATACUBE_DATABASE_DESTINATIONS ?? '[]');
    if (!Array.isArray(raw) || raw.length > 100)
        throw new Error('invalid database');
    const seen = new Set<string>();
    for (const e of raw) {
        if (!e || typeof e.host !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,252}$/.test(e.host) || !Number.isInteger(e.port) || e.port < 1 || e.port > 65535 || typeof e.tls !== 'boolean' || !Array.isArray(e.addresses) || e.addresses.length < 1 || e.addresses.length > 16)
            throw new Error('invalid bank destination');
        if (e.addresses.some((ip: unknown) => typeof ip !== 'string' || !isIP(ip) || classify(ip) === 'reserved' || classify(ip) === 'loopback' && e.allowLoopback !== true))
            throw new Error('Bank address refused');
        // Without TLS only approved privadas/loopback networks; no password via Internet in clear.
        if (!e.tls && e.addresses.some((ip: string) => classify(ip) === 'public'))
            throw new Error('Mandatory TLS');
        const key = `${e.host}:${e.port}`;
        if (seen.has(key))
            throw new Error('destino duplicado');
        seen.add(key);
    }
    return raw;
}
export function destinationFor(list: readonly DatabaseDestination[], host: string, port: number): DatabaseDestination | undefined { return list.find(e => e.host === host && e.port === port); }
/**
 * * Rule of egress of database connections (DAT-248, slice 5): the destination is (1) one of the administrative list, or (2) a literal public IP,
 * always with TLS (the password never goes out in plain terms over the Internet). Name without entry in the list is refused: API does not solve
 * DNS, and a name that would solve for the internal network would be SSRF. Loopback, private, link-local (169.254.169.254) and reserved are refused;
 * only the test mode (DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK=on with NODE_ENV=test, same as #790) accepts 127.0.0.1, for the disposable test
 * database. Without `undefined` ambiguous: caller treats absence as `destination_not_approved`.
 */
export function resolveDestination(list: readonly DatabaseDestination[], host: string, port: number, options: { testLoopback?: boolean } = {}): DatabaseDestination | undefined {
    const listed = destinationFor(list, host, port);
    if (listed)
        return listed;
    if (!isIP(host))
        return undefined;
    if (classify(host) === 'public')
        return { host, port, addresses: [host], tls: true };
    if (options.testLoopback === true && (host === '127.0.0.1' || host === '::1'))
        return { host, port, addresses: [host], tls: false, allowLoopback: true };
    return undefined;
}
/**
 * *SaaS (DAT-248, slice 6: Snowflake and BigQuery) connections. Do not use administrative list or literal IP: the destination is derived
 * from DRIVER (Snowflake host mounted from account identifier; Google fixed hosts), always 443 with TLS, and the gateway connects with
 * `kind: managed` capability (the same barrier of #790: name solved on admission of each CONNECT, only public IP, connection to the checked
 * IP, without redirect). The worker speaks HTTPS by a loopback-powered CONNECT proxy (one by connection, such as the custom connector).
 */
export const SAAS_DRIVERS = {
    snowflake: { domains: ['*.snowflakecomputing.com'], port: 443 },
    bigquery: { domains: ['bigquery.googleapis.com', 'oauth2.googleapis.com'], port: 443 },
} as const;
export type SaasDriver = keyof typeof SAAS_DRIVERS;
export const isSaasDriver = (driver: string): driver is SaasDriver => Object.hasOwn(SAAS_DRIVERS, driver);
export const SNOWFLAKE_ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(\.[A-Za-z0-9][A-Za-z0-9_-]{0,62}){0,3}$/;
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** Snowflake host for account identifier (locator `xy12345.us-east-1` or org-conta `myorg-myaccount`): Small, `_` turns `-`; null if not an identifier. */
export function snowflakeHost(account: string): string | null {
    if (!SNOWFLAKE_ACCOUNT.test(account)) return null;
    const host = `${account.toLowerCase().replaceAll('_', '-')}.snowflakecomputing.com`;
    return host.length <= 253 && HOSTNAME.test(host) && saasHostAllowed('snowflake', host) ? host : null;
}
/** Host checked for the SaaS driver: a name (never IP) within the fixed domains of the driver. */
export function saasHostAllowed(driver: SaasDriver, host: string): boolean {
    const lower = host.toLowerCase();
    if (isIP(lower) || !HOSTNAME.test(lower) || lower.length > 253) return false;
    return SAAS_DRIVERS[driver].domains.some(entry => entry.startsWith('*.') ? lower.length > entry.length - 1 && lower.endsWith(entry.slice(1)) : entry === lower);
}
/** Authorities (host:porta) that the worker can connect to this connection: the host of the connection and, in BigQuery, also the Google token emitter. */
export function saasAuthorities(driver: SaasDriver, host: string): Array<{ host: string; port: number }> {
    if (!saasHostAllowed(driver, host)) return [];
    const port = SAAS_DRIVERS[driver].port;
    const hosts = driver === 'bigquery' ? [...SAAS_DRIVERS.bigquery.domains] : [host.toLowerCase()];
    return hosts.map(h => ({ host: h, port }));
}
/** Destination SaaS in the same format as the administrative list (no IPs: gateway solves and confers on each CONNECT). */
export function saasDestination(driver: string, host: string): DatabaseDestination | undefined {
    return isSaasDriver(driver) && saasHostAllowed(driver, host) ? { host: host.toLowerCase(), port: SAAS_DRIVERS[driver].port, addresses: [], tls: true } : undefined;
}
/**
 * * Teradata (CON-03): driver who only speaks HTTPS/TLS by the CONNECT proxy in worker loopback, such as SaaS, but with the destination of CLIENTE: the same
 * rule of classic databases (administrative list or literal public IP, Required TLS) and database capacity (without type) for host:porta. The batch takes one per connection.
 */
export const isPooledDriver = (driver: string): boolean => isSaasDriver(driver) || driver === 'teradata';
/** Name of the secret that leads to the worker the lot of capabilities by authority (JSON {"host:porta": [tokens]}) of connections SaaS and Teradata. */
export const DATABASE_CAPABILITY_POOL = '__database_egress_pool';
/** Ability by authority in each attempt: the driver opens few connections (login, query, token), with clearance for reconnection; each CONNECT spends one. */
export const SAAS_CAPABILITIES_PER_AUTHORITY = 16;
const mac = (key: Uint8Array, text: string) => createHmac('sha256', key).update(`datacube/database-egress/v1\n${text}`).digest();
export function signDatabaseCapability(key: Uint8Array, body: DatabaseCapability, now = Date.now()): string {
    if (key.length < 32 || body.expiresAt <= now || body.expiresAt > now + 60000)
        throw new Error('invalid capacity');
    const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
    return `${encoded}.${mac(key, encoded).toString('base64url')}`;
}
export function verifyDatabaseCapability(key: Uint8Array, token: string, now = Date.now()): DatabaseCapability | null {
    try {
        if (key.length < 32 || token.length > 4096)
            return null;
        const [body, sig, ...rest] = token.split('.');
        if (!body || !sig || rest.length)
            return null;
        const got = Buffer.from(sig, 'base64url'), want = mac(key, body);
        if (got.length !== want.length || !timingSafeEqual(got, want))
            return null;
        const c = JSON.parse(Buffer.from(body, 'base64url').toString());
        if (c.v !== 1 || !Number.isInteger(c.fencingToken) || c.fencingToken < 1 || !Number.isInteger(c.port) || !Number.isFinite(c.expiresAt) || c.expiresAt <= now || c.expiresAt > now + 60000)
            return null;
        if (c.kind !== undefined && c.kind !== 'object-storage' && c.kind !== 'odata' && c.kind !== 'custom' && c.kind !== 'managed')
            return null;
        for (const field of ['tenantId', 'workspaceId', 'connectionId', 'runId', 'attemptId', 'nonce', 'host'])
            if (typeof c[field] !== 'string' || !c[field] || c[field].length > 256)
                return null;
        return c;
    }
    catch {
        return null;
    }
}
