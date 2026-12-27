import test from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { generateIdentityTls, browserIdpConfiguration } from '../../src/idp-configuration.ts';

test('Private CA, SAN idp and EKUs distinct: mTLS accepts client and refuses certificate absence', async () => {
  const files = await generateIdentityTls();
  const cert = new X509Certificate(files.idp_server_cert!);
  assert.equal(cert.checkHost('idp'), 'idp');
  assert.equal(cert.checkHost('attacker'), undefined);
  assert.deepEqual(cert.keyUsage, ['1.3.6.1.5.5.7.3.1']);
  assert.deepEqual(new X509Certificate(files.idp_client_cert!).keyUsage, ['1.3.6.1.5.5.7.3.2']);
  assert.equal(files.idp_ca_key, undefined);
  const server = tls.createServer({ cert: files.idp_server_cert, key: files.idp_server_key, ca: files.idp_ca, requestCert: true, rejectUnauthorized: true }, socket => { socket.end('ok'); });
  server.on('tlsClientError', () => {});
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  async function connect(authenticated: boolean) {
    return new Promise<string>((resolve, reject) => {
      const socket = tls.connect({ host: '127.0.0.1', port: (server.address() as { port: number }).port, servername: 'idp', ca: files.idp_ca,
        ...(authenticated ? { cert: files.idp_client_cert, key: files.idp_client_key } : {}) });
      socket.setTimeout(2000, () => socket.destroy(new Error('timeout')));
      socket.on('error', reject); socket.once('data', chunk => resolve(chunk.toString()));
    });
  }
  try { assert.equal(await connect(true), 'ok'); await assert.rejects(connect(false)); }
  finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  const config = browserIdpConfiguration(8470, { staticPasswords: [{ userID: 'preserved' }] });
  assert.equal('staticPasswords' in config, false);
  assert.deepEqual(config.oauth2.grantTypes, ['authorization_code']);
  assert.equal(config.grpc.reflection, false);
  // CLI: Public client without redirectURIs (Dex only accepts return on 127.0.0.1/localhost) and trusted API pair.
  const cli = config.staticClients.find(c => c.id === 'datacube-cli')!;
  assert.deepEqual([cli.public, cli.redirectURIs], [true, []]);
  assert.ok(config.staticClients.find(c => c.id === 'datacube-api')!.trustedPeers!.includes('datacube-cli'));
});
