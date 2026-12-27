import 'reflect-metadata';
import { webcrypto, randomBytes } from 'node:crypto';
import { identityTokenLifetime } from './session-policy.ts';
import { signInApps } from './sign-in-apps.ts';
import {gatewayOriginConfiguration} from './apps-origin.ts';
import { installationOrigin } from './public-origin.ts';
import { X509CertificateGenerator, BasicConstraintsExtension, KeyUsagesExtension, KeyUsageFlags, ExtendedKeyUsageExtension, SubjectAlternativeNameExtension, cryptoProvider } from '@peculiar/x509';

cryptoProvider.set(webcrypto as unknown as Crypto);
export async function generateIdentityTls(): Promise<Record<string, string>> {
  const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  const generate = () => webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const ca = await generate();
  const validity = { notBefore: new Date(Date.now() - 300_000), notAfter: new Date(Date.now() + 730 * 86400_000) };
  const issuer = 'CN=Datacube local identity management';
  const cert = await X509CertificateGenerator.createSelfSigned({ ...validity, name: issuer, keys: ca as unknown as CryptoKeyPair, signingAlgorithm: alg,
    extensions: [new BasicConstraintsExtension(true, 0, true), new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)] });
  const result: Record<string, string> = { idp_ca: cert.toString('pem') };
  for (const role of ['server', 'client']) {
    const keys = await generate();
    const leaf = await X509CertificateGenerator.create({ ...validity, subject: `CN=${role === 'server' ? 'idp' : 'datacube-api'}`, issuer,
      publicKey: keys.publicKey as unknown as CryptoKey, signingKey: ca.privateKey as unknown as CryptoKey, signingAlgorithm: alg,
      extensions: [new BasicConstraintsExtension(false, undefined, true), new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([role === 'server' ? '1.3.6.1.5.5.7.3.1' : '1.3.6.1.5.5.7.3.2'], true),
        ...(role === 'server' ? [new SubjectAlternativeNameExtension([{ type: 'dns', value: 'idp' }])] : [])] });
    result[`idp_${role}_cert`] = leaf.toString('pem');
    const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
    result[`idp_${role}_key`] = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
  }
  // CA signature key is not persisted: only this pair of sheets can administer the engine.
  return result;
}

/** `publicUrl`: DATACUBE_PUBLIC_URL. Emitter and login returns follow the address that the browser uses; http://127.0.0.1:<porta> standard. */
export function browserIdpConfiguration(port: number, previous?: Record<string, any>, publicUrl?: string) {
  const origin = installationOrigin(port, publicUrl).origin;
  const { staticPasswords: _removed, ...preserved } = previous ?? {};
  const config = { ...preserved,
    issuer: `${origin}/auth/identity`, storage: { type: 'sqlite3', config: { file: '/var/dex/dex.db' } },
    web: { http: '0.0.0.0:5556' }, logger: { level: 'error', format: 'json' },
    grpc: { addr: '0.0.0.0:5557', tlsCert: '/run/secrets/idp_server_cert', tlsKey: '/run/secrets/idp_server_key', tlsClientCA: '/run/secrets/idp_ca', reflection: false },
    frontend: { dir: '/srv/dex/web', issuer: 'Datacube' },
    oauth2: { grantTypes: ['authorization_code'], responseTypes: ['code'], skipApprovalScreen: true, alwaysShowLoginScreen: false, pkce: { enforce: true, codeChallengeMethods: ['S256'] } },
    expiry: { idTokens: identityTokenLifetime, signingKeys: '6h', authRequests: '5m' }, enablePasswordDB: true,
    staticClients: [
      { id: signInApps[0].clientId, name: signInApps[0].name, public: true, redirectURIs: [`${origin}/auth/callback`] },
      { id: 'datacube-api', name: 'Datacube API', public: true, trustedPeers: ['datacube-web', 'datacube-bootstrap', 'datacube-cli'], redirectURIs: [] },
      { id: 'datacube-bootstrap', name: 'Datacube', public: true, redirectURIs: [`${origin}/auth/bootstrap/callback`] },
      // The CLI browser login uses a public client without registered redirect URIs. Dex accepts only a loopback callback
      // at http://127.0.0.1:<port>/... on an available port chosen by the CLI, as in `databricks auth login`. PKCE is required.
      { id: signInApps[1].clientId, name: signInApps[1].name, public: true, redirectURIs: [] },
    ],
  };
  return config;
}

if (process.argv[1]?.endsWith('idp-configuration.ts')) {
  try {
    let raw = '';
    for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 131072) throw new Error(); }
    // PowerShell 5.1 can prefix BOM by channeling text to a native program.
    const input = JSON.parse(raw.replace(/^﻿/, ''));
    const publicUrl = typeof input.publicUrl === 'string' && input.publicUrl ? input.publicUrl : undefined;
    const result = { config: browserIdpConfiguration(input.port, input.config, publicUrl), gatewayOrigin: gatewayOriginConfiguration(input.port, publicUrl), legacy: input.config?.staticPasswords ?? [],
      tls: input.generateTls ? await generateIdentityTls() : {}, ticket: { token: randomBytes(32).toString('base64url'), expiresAt: new Date(0).toISOString() } };
    process.stdout.write(JSON.stringify(result));
  } catch { console.error('identity preparation failed'); process.exitCode = 1; }
}
