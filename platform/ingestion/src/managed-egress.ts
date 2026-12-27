// Egress of managed runtime rest connectors (DAT-248, slice 3): allowlist by SPEC DOMINIO, never list of IPs.
// The gateway resolves the name on admission of each CONNECT, requires that every returned address be public (loopback, private, link-local,
// CGNAT, multicast, reserved, ULA/link-local IPv6 and IPv4 mapped are refused) and connects to the given address, not to the name: Resolve
// between the conference and the connection (DNS rebinding) does not change the destination. Each new connection passes through the same admission, then
// a second CONNECT whose name now resolves for internal network is refused. TLS is mandatory (capacity with tls:true) and ends in the worker, with the
// host declared as servername; redirection is never followed by runtime.
//
// Test mode: DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK=on lets the false test server (loopback) pass the public IP rule.
// Only exists with NODE_ENV=test: in any other environment the variable drops the process in reading the configuration, so there is no way
// to connect it in production. It is not in the composition or installer.
import { classify, hostListed } from '../../ai/router/src/egress.ts';

export interface ManagedEgressOptions {
    /** Installation exit porter (http://host:porta, CONNECT) to connect to the address already checked; null = direct link. */
    proxy: string | null;
    /** Only tests (NODE_ENV=test): accepts loopback as the destination of the fake server. */
    testLoopback: boolean;
}

export const MANAGED_PROXY_ENV = 'DATACUBE_MANAGED_EGRESS_PROXY';
export const MANAGED_TEST_LOOPBACK_ENV = 'DATACUBE_MANAGED_EGRESS_TEST_LOOPBACK';

/** Infrastructure address fixed by the installation: http, without credentials, path, query or fragment. */
export function parseManagedProxy(value: string): string {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error(MANAGED_PROXY_ENV + ': invalid internal address'); }
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname) throw new Error(MANAGED_PROXY_ENV + ': invalid internal address');
    return url.origin;
}

export function managedEgressFromEnv(env: Record<string, string | undefined>): ManagedEgressOptions {
    const test = env[MANAGED_TEST_LOOPBACK_ENV];
    if (test !== undefined && test !== '') {
        if (env.NODE_ENV !== 'test') throw new Error(MANAGED_TEST_LOOPBACK_ENV + ' só existe com NODE_ENV=test');
        if (test !== 'on') throw new Error(MANAGED_TEST_LOOPBACK_ENV + ': use on');
    }
    const proxy = env[MANAGED_PROXY_ENV]?.trim();
    return { proxy: proxy ? parseManagedProxy(proxy) : null, testLoopback: test === 'on' && env.NODE_ENV === 'test' };
}

/** Accepted resolved address for a managed connector: only public; in test mode, also literal loopback (127.0.0.1 or ::1, never mapped form). */
export function managedAddressAllowed(address: string, testLoopback: boolean): boolean {
    return classify(address) === 'public' || (testLoopback && (address === '127.0.0.1' || address === '::1'));
}

/** Host of connection covered by the spec domains (exact name or `*.dominio`). */
export function managedHostAllowed(domains: readonly string[], host: string): boolean {
    return hostListed(domains, host.toLowerCase());
}
