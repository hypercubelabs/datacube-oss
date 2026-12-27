// Object storage (DAT-145): The connection server is the only destination released. Unlike databases, the address comes from the connection that the person creates, so
// the gateway solves the name, refuses metadata/reservado/loopback and (except for the administrator opt-in) private networks, and connects to the IP solved.
import { classify } from '../../ai/router/src/egress.ts';
export interface ObjectStorageEndpoint {
    host: string;
    port: number;
    tls: boolean;
}
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const isBucketName = (value: string) => BUCKET.test(value) && !value.includes('..');
/** Endpoint URL (protocol, server and port only): returns the destination or null. */
export function parseEndpoint(url: string): ObjectStorageEndpoint | null {
    const m = /^(https?):\/\/([a-z0-9][a-z0-9.-]{0,252})(?::([0-9]{1,5}))?\/?$/.exec(url);
    if (!m)
        return null;
    const tls = m[1] === 'https', port = m[3] ? Number(m[3]) : tls ? 443 : 80;
    return port >= 1 && port <= 65535 ? { host: m[2]!, port, tls } : null;
}
/** Server to which the function connects: endpoint (path-style) or `bucket.endpoint` (virtual-host). */
export function connectHost(endpoint: ObjectStorageEndpoint, bucket: string, pathStyle: boolean): string {
    return pathStyle ? endpoint.host : `${bucket}.${endpoint.host}`;
}
export const objectStorageAllowPrivate = (env: Record<string, string | undefined>) => env.DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE === 'true';
/** Address solved that gateway accepts for an Object Storage connection. */
export function addressAllowed(address: string, allowPrivate: boolean): boolean {
    const c = classify(address);
    if (c === 'public')
        return true;
    if (c === 'reserved')
        return false;
    // loopback and private network: only with opt-in from the administrator; and without TLS only in these cases (never credentially clear over the Internet).
    return allowPrivate;
}
export function tlsAllowed(addresses: readonly string[], tls: boolean): boolean {
    return tls || addresses.every(a => classify(a) !== 'public');
}
