import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import bcrypt from 'bcryptjs';

const setup = (input: string) => spawnSync(process.execPath, [new URL('../../src/setup.ts', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1')], { input, encoding: 'utf8' });
test('setup exclusively uses the informed identity, hash bcrypt and PKCE, no password output', async () => {
  const password = 'senha-unica-de-teste-53';
  const result = setup(`operador@teste.invalid\n${password}\n8470\n`);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(password));
  const config = JSON.parse(result.stdout);
  assert.equal(config.staticPasswords.length, 1);
  assert.equal(config.staticPasswords[0].email, 'operador@teste.invalid');
  assert.equal(await bcrypt.compare(password, config.staticPasswords[0].hash), true);
  assert.equal(config.oauth2.pkce.enforce, true);
  assert.deepEqual(config.oauth2.grantTypes, ['authorization_code']);
  assert.equal(config.staticClients[0].public, true);
  assert.equal(config.staticClients[1].id, 'datacube-api');
});
test('setup refuses short password without saving configuration or playing input', () => {
  const result = setup('operador@teste.invalid\ncurta\n8470\n');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.ok(!result.stderr.includes('curta'));
});
