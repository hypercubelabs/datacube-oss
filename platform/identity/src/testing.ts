// IdP in process (DAT-30): keys generated on time, JWKS served by a local HTTP in 127.0.0.1.
// For testing only (it is not exported by index.ts). Nothing here depends on Dex or any real IdP.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { CryptoKey, JWK } from 'jose';
import type { IdentityConfig, SigningAlgorithm } from './config.ts';

export interface TestKey {
  kid: string;
  alg: SigningAlgorithm;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

export async function makeKey(kid: string, alg: SigningAlgorithm): Promise<TestKey> {
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
  const publicJwk = { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' } as JWK;
  return { kid, alg, privateKey, publicJwk };
}

let shared: Promise<Record<'rs' | 'es' | 'ed' | 'other', TestKey>> | undefined;
/** Keys reused by the test process (generate RSA at each test would be slow). `other` has the same `rs` kid, different key. */
export function sharedKeys(): Promise<Record<'rs' | 'es' | 'ed' | 'other', TestKey>> {
  shared ??= (async () => ({
    rs: await makeKey('k-rs', 'RS256'),
    es: await makeKey('k-es', 'ES256'),
    ed: await makeKey('k-ed', 'EdDSA'),
    other: await makeKey('k-rs', 'RS256'),
  }))();
  return shared;
}

export interface TokenSpec {
  sub?: string;
  /** Tenant's clay; null omits the clay. Default: tenant-a. */
  tenant?: string | null;
  workspace?: string | null;
  scope?: string | string[] | null;
  actor?: string;
  jti?: string | null;
  sid?: string;
  /** Seconds up to exp (negative = already expired). Standard 600. */
  expiresIn?: number;
  /** nbf/iat shift in seconds from now. */
  notBefore?: number;
  issuedAt?: number;
  issuer?: string;
  audience?: string | string[];
  kid?: string;
  alg?: SigningAlgorithm;
  key?: TestKey;
  /** Extra or overwritten clays; undefined value removes the clay. */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
}

export const b64 = (value: unknown): string => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
/** Mount a JWS by hand (for alg `none`, HMAC with public key, corrupted header etc.). */
export const rawToken = (header: unknown, payload: unknown, signature = ''): string => `${b64(header)}.${b64(payload)}.${signature}`;
export const hmacToken = (secret: string | Buffer, header: Record<string, unknown>, payload: unknown): string => {
  const signingInput = `${b64(header)}.${b64(payload)}`;
  return `${signingInput}.${createHmac('sha256', secret).update(signingInput).digest('base64url')}`;
};

export class TestIdp {
  readonly issuer = 'https://idp.test.invalid/dex';
  readonly audience = 'datacube-api';
  jwksUri = '';
  /** Requests to JWKS received. */
  requests = 0;
  /** Come in 500 while you're true. */
  failing = false;
  cacheControl: string | undefined;
  keys: TestKey[];
  private server: Server;
  readonly claimNames = { tenant: 'datacube_tenant', workspace: 'datacube_workspace', scope: 'scope' };

  private constructor(keys: TestKey[], server: Server) {
    this.keys = keys;
    this.server = server;
  }

  static async start(): Promise<TestIdp> {
    const { rs, es, ed } = await sharedKeys();
    const server = createServer();
    const idp = new TestIdp([rs, es, ed], server);
    server.on('request', (request, response) => {
      idp.requests += 1;
      if (request.url !== '/jwks.json' || idp.failing) {
        response.writeHead(idp.failing ? 500 : 404).end();
        return;
      }
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (idp.cacheControl) headers['cache-control'] = idp.cacheControl;
      response.writeHead(200, headers).end(JSON.stringify({ keys: idp.keys.map(key => key.publicJwk) }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    idp.jwksUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks.json`;
    return idp;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  /** Identity setting pointing to this IdP; `overrides` overwrites field to field. */
  config(overrides: Partial<IdentityConfig> = {}): IdentityConfig {
    return { issuer: this.issuer, audience: this.audience, jwksUri: this.jwksUri, ...overrides };
  }

  async token(spec: TokenSpec = {}): Promise<string> {
    const keys = await sharedKeys();
    const key = spec.key ?? this.keys.find(candidate => candidate.kid === spec.kid) ?? keys.rs;
    const alg = spec.alg ?? key.alg;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const payload: Record<string, unknown> = {
      iss: spec.issuer ?? this.issuer,
      aud: spec.audience ?? this.audience,
      sub: spec.sub ?? 'ana',
      iat: nowSeconds + (spec.issuedAt ?? 0),
      nbf: nowSeconds + (spec.notBefore ?? 0),
      exp: nowSeconds + (spec.expiresIn ?? 600),
    };
    if (spec.jti !== null) payload.jti = spec.jti ?? randomUUID();
    if (spec.sid !== undefined) payload.sid = spec.sid;
    if (spec.tenant !== null) payload[this.claimNames.tenant] = spec.tenant ?? 'tenant-a';
    if (spec.workspace !== null) payload[this.claimNames.workspace] = spec.workspace ?? 'ws-1';
    if (spec.scope !== null) payload[this.claimNames.scope] = spec.scope ?? 'datacube.read';
    if (spec.actor !== undefined) payload.act = { sub: spec.actor };
    for (const [name, value] of Object.entries(spec.claims ?? {})) {
      if (value === undefined) delete payload[name];
      else payload[name] = value;
    }
    return new SignJWT(payload).setProtectedHeader({ alg, kid: spec.kid ?? key.kid, typ: 'JWT', ...spec.header }).sign(key.privateKey);
  }
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Order of the P-256 curve group (n). */
const p256Order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** The token with the last character of a segment (0 header, 1 payload, 2 signature) exchanged, a variant by letter of the base64url alphabet. */
export function lastCharVariants(token: string, segment: 0 | 1 | 2): string[] {
  const parts = token.split('.');
  const original = parts[segment]!;
  return [...alphabet].filter(char => char !== original.at(-1)).map(char => [...parts.slice(0, segment), original.slice(0, -1) + char, ...parts.slice(segment + 1)].join('.'));
}

/**
 * * For a ES256: the same signature with s' = n - s (the other way, "high-S", always valid for the same content).
 * You don't need the private key: it is the classic softness of ECDSA.
 */
export function flipEcdsaS(token: string): string {
  const [header, payload, signature] = token.split('.') as [string, string, string];
  const raw = Buffer.from(signature, 'base64url');
  if (raw.length !== 64) throw new Error('ES256 signature expected');
  const s = BigInt(`0x${raw.subarray(32).toString('hex')}`);
  const flipped = Buffer.from((p256Order - s).toString(16).padStart(64, '0'), 'hex');
  return `${header}.${payload}.${Buffer.concat([raw.subarray(0, 32), flipped]).toString('base64url')}`;
}
