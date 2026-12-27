// TESTE gate token emitter F1. The compact installation does not yet bring IdP (Dex, ADR-21); during the gate the API starts to rely
// on a JWKS test (idp-teste Compose add-on service), whose private key only exists in the gate status folder and is deleted at the end.
// Uses only node:crypto (RS256, 2048 bits); API side verification is the product (JWKS, issuer, audit, validity, revocation, membership).
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const issuerUrl = 'https://idp.test.invalid/dex';
export const audience = 'datacube-api';
export const claimNames = { tenant: 'datacube_tenant', workspace: 'datacube_workspace', scope: 'scope' } as const;
export const jwksPort = 9099;

export interface IssuerKey {
  kid: string;
  privateJwk: Record<string, unknown>;
  publicJwk: Record<string, unknown>;
}

export function generateKey(kid: string): IssuerKey {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    kid,
    privateJwk: privateKey.export({ format: 'jwk' }) as Record<string, unknown>,
    publicJwk: { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'RS256', use: 'sig' },
  };
}

export interface TokenSpec {
  sub?: string;
  /** Claim de tenant; null omits the clan. */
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
  /** Sign with another key (e.g. one the installation does not know about). */
  key?: IssuerKey;
  /** Extra or overwritten clays; undefined value removes the clay. */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
}

const b64 = (value: unknown): string => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export class Issuer {
  readonly key: IssuerKey;
  constructor(key: IssuerKey) {
    this.key = key;
  }

  /** Loads the key saved by `save` (gate state folder). */
  static load(stateDir: string): Issuer {
    return new Issuer(JSON.parse(readFileSync(join(stateDir, 'issuer.json'), 'utf8')) as IssuerKey);
  }

  /** Saves the entire key in the (private) state and only public JWKS in the shared folder with idp-teste. */
  save(stateDir: string, sharedDir: string): void {
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(stateDir, 'issuer.json'), `${JSON.stringify(this.key)}\n`, { mode: 0o600 });
    writeFileSync(join(sharedDir, 'jwks.json'), `${JSON.stringify(this.jwks())}\n`, { mode: 0o644 });
  }

  jwks(): { keys: Array<Record<string, unknown>> } {
    return { keys: [this.key.publicJwk] };
  }

  token(spec: TokenSpec = {}): string {
    const key = spec.key ?? this.key;
    const now = Math.floor(Date.now() / 1000);
    const payload: Record<string, unknown> = {
      iss: spec.issuer ?? issuerUrl,
      aud: spec.audience ?? audience,
      sub: spec.sub ?? 'ana',
      iat: now + (spec.issuedAt ?? 0),
      nbf: now + (spec.notBefore ?? 0),
      exp: now + (spec.expiresIn ?? 600),
    };
    if (spec.jti !== null) payload.jti = spec.jti ?? randomUUID();
    if (spec.sid !== undefined) payload.sid = spec.sid;
    if (spec.tenant !== null) payload[claimNames.tenant] = spec.tenant ?? 'tenant-a';
    if (spec.workspace !== null) payload[claimNames.workspace] = spec.workspace ?? 'ws-1';
    if (spec.scope !== null) payload[claimNames.scope] = spec.scope ?? 'datacube.read';
    if (spec.actor !== undefined) payload.act = { sub: spec.actor };
    for (const [name, value] of Object.entries(spec.claims ?? {})) {
      if (value === undefined) delete payload[name];
      else payload[name] = value;
    }
    const header = { alg: 'RS256', kid: spec.kid ?? key.kid, typ: 'JWT', ...spec.header };
    const input = `${b64(header)}.${b64(payload)}`;
    const signature = cryptoSign('sha256', Buffer.from(input), createPrivateKey({ key: key.privateJwk as never, format: 'jwk' }));
    return `${input}.${signature.toString('base64url')}`;
  }
}

/** The public key of a IssuerKey as an object of node:crypto (to check signatures in the suite's own tests). */
export const publicKeyOf = (key: IssuerKey) => createPublicKey({ key: key.publicJwk as never, format: 'jwk' });
