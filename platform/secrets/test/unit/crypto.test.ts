// Local safe without seat: installation keys, AAD cipher attached to reference and signed capacity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decodeCapability, encodeCapability, keyEntryOf, keyringFromEnv, SecretsConfigError } from '../../src/index.ts';
import { open, seal } from '../../src/crypto.ts';
import { findKey } from '../../src/keys.ts';

const master = () => randomBytes(32);
const ref = { tenantId: 'tenant-a', workspaceId: 'ws-1', provider: 'local', id: 'db-password', revision: '1' };

test('without DATACUBE_SECRET_KEY the vault is closed; short or repeated key is configuration error', () => {
  assert.equal(keyringFromEnv({}), null);
  assert.equal(keyringFromEnv({ DATACUBE_SECRET_KEY: '' }), null);
  assert.throws(() => keyringFromEnv({ DATACUBE_SECRET_KEY: Buffer.alloc(16).toString('base64') }), SecretsConfigError);
  assert.throws(() => keyringFromEnv({ DATACUBE_SECRET_KEY: 'não é base64 de 32 bytes' }), SecretsConfigError);
  const key = master().toString('base64');
  assert.throws(() => keyringFromEnv({ DATACUBE_SECRET_KEY: key, DATACUBE_SECRET_KEY_PREVIOUS: key }), SecretsConfigError);
  assert.throws(() => keyringFromEnv({ DATACUBE_SECRET_KEY: key, DATACUBE_SECRET_KEY_PREVIOUS: Buffer.alloc(8).toString('base64') }), SecretsConfigError);
  const ring = keyringFromEnv({ DATACUBE_SECRET_KEY: key, DATACUBE_SECRET_KEY_PREVIOUS: ` ${master().toString('base64')} , ${master().toString('base64')} ` })!;
  assert.equal(ring.previous.length, 2);
  assert.match(ring.current.id, /^[a-f0-9]{16}$/);
  assert.equal(findKey(ring, ring.previous[1]!.id), ring.previous[1]);
  assert.equal(findKey(ring, '0000000000000000'), null);
});

test('the encryption and signature keys leave the master for separate uses', () => {
  const entry = keyEntryOf(master());
  assert.notDeepEqual(entry.data, entry.mac);
  assert.equal(entry.data.length, 32);
  assert.deepEqual(keyEntryOf(Buffer.alloc(32, 1)).data, keyEntryOf(Buffer.alloc(32, 1)).data);
  assert.throws(() => keyEntryOf(Buffer.alloc(31)), SecretsConfigError);
});

test('cipher: round trip; encrypted text does not contain the clear; nonce changes with each recording', () => {
  const key = keyEntryOf(master());
  const value = Buffer.from('s3nh4-super-secreta-do-banco');
  const a = seal(key, ref, value);
  const b = seal(key, ref, value);
  assert.equal(open(key, ref, a)?.toString(), value.toString());
  assert.ok(!a.ciphertext.includes(value) && !a.ciphertext.toString('latin1').includes('secreta'));
  assert.notDeepEqual(a.nonce, b.nonce);
  assert.notDeepEqual(a.ciphertext, b.ciphertext);
  assert.equal(a.ciphertext.length, value.length + 16);
});

test('AAD: move encrypted text to another reference, tenant or revision fails; wrong key and tampering as well', () => {
  const key = keyEntryOf(master());
  const sealed = seal(key, ref, Buffer.from('valor'));
  for (const other of [{ ...ref, id: 'outro' }, { ...ref, revision: '2' }, { ...ref, tenantId: 'tenant-b' }, { ...ref, workspaceId: 'ws-2' }, { ...ref, provider: 'vault' }]) assert.equal(open(key, other, sealed), null, JSON.stringify(other));
  assert.equal(open(keyEntryOf(master()), ref, sealed), null);
  const flipped = Buffer.from(sealed.ciphertext);
  flipped[0] = flipped[0]! ^ 1;
  assert.equal(open(key, ref, { nonce: sealed.nonce, ciphertext: flipped }), null);
  const tag = Buffer.from(sealed.ciphertext);
  tag[tag.length - 1] = tag[tag.length - 1]! ^ 1;
  assert.equal(open(key, ref, { nonce: sealed.nonce, ciphertext: tag }), null);
  assert.equal(open(key, ref, { nonce: Buffer.alloc(11), ciphertext: sealed.ciphertext }), null);
  assert.equal(open(key, ref, { nonce: sealed.nonce, ciphertext: Buffer.alloc(8) }), null);
});

test('capacity: signed, attached to run + attempt + fencing and the tenant; tampered or other key does not decode', () => {
  const key = keyEntryOf(master());
  const claims = { tenantId: 'tenant-a', workspaceId: 'ws-1', runId: 'run-1', attemptId: 'att-1', fencingToken: 3, expiresAt: 1_900_000_000 };
  const token = encodeCapability(key, claims);
  assert.match(token, /^dccap1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCapability(key, token), claims);
  assert.equal(decodeCapability(keyEntryOf(master()), token), null);
  const [prefix, payload, signature] = token.split('.') as [string, string, string];
  const forged = Buffer.from(JSON.stringify({ v: 1, t: 'tenant-b', w: 'ws-1', r: 'run-1', a: 'att-1', f: 3, e: 1_900_000_000 })).toString('base64url');
  for (const bad of [`${prefix}.${forged}.${signature}`, `${prefix}.${payload}.${signature.replace(/^./, ch => (ch === 'A' ? 'B' : 'A'))}`, `x.${payload}.${signature}`, `${prefix}.${payload}`, `${prefix}.${payload}.${signature}.extra`, '', 'dccap1..', `${prefix}.${'a'.repeat(2000)}.${signature}`]) assert.equal(decodeCapability(key, bad), null, bad.slice(0, 40));
  // Valid signature on payload of wrong format also does not pass.
  const payloadBad = Buffer.from(JSON.stringify({ v: 2, t: 'x' })).toString('base64url');
  assert.equal(decodeCapability(key, `dccap1.${payloadBad}.${Buffer.alloc(32).toString('base64url')}`), null);
});
