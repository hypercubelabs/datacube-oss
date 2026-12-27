// The gate test transmitter signs tokens that the actual product verification (JWKS, issuer, audit, validity) accepts, and only his: without this the entire
// suite could "pass" for refusals that have nothing to do with the tested rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentityService } from '../../../platform/identity/src/index.ts';
import { TokenRejected } from '../../../platform/identity/src/index.ts';
import { Issuer, audience, claimNames, generateKey, issuerUrl } from '../support/issuer.ts';

async function serve(issuer: Issuer) {
  const server = createServer((request, response) => {
    if (request.url !== '/jwks.json') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(issuer.jwks()));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const uri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks.json`;
  return { uri, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

test('the token of the emitter passes in product verification with the tenant, workspace and scope clamps.', async () => {
  const issuer = new Issuer(generateKey('k-teste'));
  const jwks = await serve(issuer);
  try {
    const identity = createIdentityService({ config: { issuer: issuerUrl, audience, jwksUri: jwks.uri } });
    const verified = await identity.verify(`Bearer ${issuer.token({ sub: 'ana', tenant: 'f1gate-a-x', workspace: 'ws-1', scope: ['datacube.read', 'datacube.internal'], sid: 'sid-1', jti: 'jti-1' })}`);
    assert.equal(verified.subject, 'ana');
    assert.equal(verified.jti, 'jti-1');
    assert.equal(verified.sid, 'sid-1');
    assert.equal(identity.tenantFor(verified), 'f1gate-a-x');
    assert.deepEqual(Object.keys(claimNames).sort(), ['scope', 'tenant', 'workspace']);
  } finally {
    await jwks.close();
  }
});

test('token of another key with the same kid, another issuer, another audience and loser are refused', async () => {
  const issuer = new Issuer(generateKey('k-teste'));
  const jwks = await serve(issuer);
  try {
    const identity = createIdentityService({ config: { issuer: issuerUrl, audience, jwksUri: jwks.uri } });
    const bad = [
      issuer.token({ key: generateKey('k-teste') }),
      issuer.token({ issuer: 'https://outro.invalid/dex' }),
      issuer.token({ audience: 'outra-api' }),
      issuer.token({ expiresIn: -3600, issuedAt: -7200, notBefore: -7200 }),
      issuer.token({ kid: 'desconhecido' }),
    ];
    for (const token of bad) await assert.rejects(identity.verify(`Bearer ${token}`), TokenRejected);
  } finally {
    await jwks.close();
  }
});

test('save save saves private key only in the state and only public JWKS in shared folder', () => {
  const base = mkdtempSync(join(tmpdir(), 'f1-issuer-'));
  try {
    const issuer = new Issuer(generateKey('k-salvo'));
    issuer.save(join(base, 'state'), join(base, 'shared'));
    const publicText = readFileSync(join(base, 'shared', 'jwks.json'), 'utf8');
    for (const member of ['"d"', '"p"', '"q"', '"dp"', '"dq"', '"qi"']) assert.ok(!publicText.includes(member), `public JWKS cannot have ${member}`);
    assert.ok(readFileSync(join(base, 'state', 'issuer.json'), 'utf8').includes('"d"'), 'Private key is in state');
    const loaded = Issuer.load(join(base, 'state'));
    assert.equal(loaded.key.kid, 'k-salvo');
    assert.equal(loaded.token({ sub: 'x' }).split('.').length, 3);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
