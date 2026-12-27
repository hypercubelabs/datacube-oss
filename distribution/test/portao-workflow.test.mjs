// The F1 Gate Compose (DAT-37, idp-teste) complement within the compact profile safety rules. The portao-f1.yml workflow exited on 22/11/2026
// (Hypercube no longer uses GitHub Actions); the gate runs by `datacube gate f1`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { read, repository } from './lib/load.mjs';

test('the gate Compose override limits changes to the test issuer and API variables', () => {
  const document = parse(read('distribution/compose/gate/f1.yaml', repository));
  assert.deepEqual(Object.keys(document.services).sort(), ['api', 'idp-teste']);
  const idp = document.services['idp-teste'];
  assert.equal(idp.image, 'datacube-api:local');
  assert.equal(idp.pull_policy, 'never');
  assert.ok(!('ports' in idp), 'nenhuma porta publicada');
  assert.deepEqual(idp.networks, ['internal']);
  assert.equal(idp.read_only, true);
  assert.deepEqual(idp.cap_drop, ['ALL']);
  assert.ok(idp.mem_limit && idp.memswap_limit === idp.mem_limit && idp.pids_limit && idp.cpus);
  assert.match(idp.user, /^1000:1000$/);
  assert.ok(idp.volumes.every(volume => volume.endsWith(':ro')), 'shared folder is read only');
  // idp-teste only mounts the volume of public JWKS; the master key of the vault lives in another volume, which only the API mounts.
  assert.deepEqual(idp.volumes, ['gate_shared:/shared:ro']);
  assert.deepEqual(document.services.api.volumes, ['gate_vault:/vault:ro']);
  const env = document.services.api.environment;
  assert.equal(env.DATACUBE_OIDC_JWKS_URI, 'http://idp-teste:9099/jwks.json');
  assert.equal(env.DATACUBE_OIDC_ALLOW_INSECURE_HTTP, 'true');
  assert.equal(env.DATACUBE_SECRET_KEY_FILE, '/vault/secret-key');
  assert.equal(document.volumes.gate_shared.external, true);
  assert.equal(document.volumes.gate_vault.external, true);
  assert.notEqual(document.volumes.gate_vault.name, document.volumes.gate_shared.name);
  // Who writes the key (tests/f1/lite/prepare.ts) records it with mode 0600 and API owner (1000), in the volume of the vault.
  const prepare = read('tests/f1/lite/prepare.ts', repository);
  assert.match(prepare, /0o600/);
  assert.match(prepare, /chownSync\(keyFile, 1000, 1000\)/);
  assert.match(prepare, /join\(vault, 'secret-key'\)/);
  // The runtime test emitter and the complement sender speak of the same issuer and the same audience.
  const issuer = read('tests/f1/support/issuer.ts', repository);
  assert.ok(issuer.includes(`'${env.DATACUBE_OIDC_ISSUER}'`) && issuer.includes(`'${env.DATACUBE_OIDC_AUDIENCE}'`));
  assert.ok(issuer.includes(`jwksPort = ${new URL(env.DATACUBE_OIDC_JWKS_URI).port}`));
});
