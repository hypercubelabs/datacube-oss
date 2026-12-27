// The restore tool error message never leads to the database URL or the storage keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets, secretForms } from '../../src/redact.ts';

test('the database URL goes whole and also the password itself (as is and decoded)', () => {
  const url = 'postgres://admin:s3nh%2Fsegura@db:5432/datacube';
  const message = `connect failed for ${url}; password s3nh%2Fsegura rejected; decoded s3nh/segura`;
  const clean = redactSecrets(message, [url]);
  assert.ok(!clean.includes('s3nh'), clean);
  assert.ok(!clean.includes('postgres://'), clean);
  assert.match(clean, /\[REDIGIDO\]/);
  assert.deepEqual(secretForms(url).sort(), ['s3nh%2Fsegura', 's3nh/segura', url].sort());
});

test('storage keys disappear; too short and empty values do not spoil the message', () => {
  const clean = redactSecrets('AccessDenied para AKIAEXEMPLO0000 com segredo wJalrXUtnFEMI/K7MDENG', ['AKIAEXEMPLO0000', 'wJalrXUtnFEMI/K7MDENG', '', 'ab']);
  assert.equal(clean, 'AccessDenied para [REDIGIDO] com segredo [REDIGIDO]');
  assert.equal(redactSecrets('erro ab cd', ['ab']), 'erro ab cd');
});
