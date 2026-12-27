// DAT-272 (SET-06): TOTP and recovery codes against RFC vectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { base32, matchTotp, newRecoveryCode, normalizeRecovery, otpauthUri, totp } from '../../src/local-mfa.ts';

test('TOTP segue a RFC 6238 (SHA-1) e base32 segue a RFC 4648', () => {
  const secret = Buffer.from('12345678901234567890');
  // RFC 6238 vectors truncated (8 digits) to the 6 that Datacube uses, such as authenticator applications.
  for (const [time, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']] as const) assert.equal(totp(secret, Math.floor(time / 30)), code);
  assert.equal(base32(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32(Buffer.from('12345678901234567890')), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
});

test('one step window for each side, no repeated or old step', () => {
  const secret = Buffer.from('12345678901234567890'), now = 1111111109_000, step = Math.floor(now / 30_000);
  assert.equal(matchTotp(secret, totp(secret, step), now, 0), step);
  assert.equal(matchTotp(secret, totp(secret, step - 1), now, 0), step - 1);
  assert.equal(matchTotp(secret, totp(secret, step + 1), now, 0), step + 1);
  assert.equal(matchTotp(secret, totp(secret, step - 2), now, 0), null);
  assert.equal(matchTotp(secret, totp(secret, step + 2), now, 0), null);
  assert.equal(matchTotp(secret, totp(secret, step), now, step), null, 'replay of the same step');
  assert.equal(matchTotp(secret, totp(secret, step - 1), now, step), null, 'step before last accepted');
});

test('Recovery codes: 80 bits, fixed form, tolerant input', () => {
  const codes = Array.from({ length: 50 }, newRecoveryCode);
  assert.equal(new Set(codes).size, 50);
  for (const code of codes) { assert.match(code, /^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/); assert.equal(normalizeRecovery(code.replaceAll('-', ' ').toUpperCase()), code); }
  for (const bad of ['', '123456', 'abcd-efgh-ijkl', 'abcd-efgh-ijkl-mno1', 'abcd-efgh-ijkl-mnop-q']) assert.equal(normalizeRecovery(bad), null);
  assert.equal(otpauthUri('ABC', 'a+b@x.invalid'), 'otpauth://totp/Datacube%3Aa%2Bb%40x.invalid?secret=ABC&issuer=Datacube&algorithm=SHA1&digits=6&period=30');
});
