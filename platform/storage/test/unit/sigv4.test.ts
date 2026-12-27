// The gateway signer produces exactly the botocore signature (AWS reference in Python) on the same requests:
// GET with Range, PUT with body and metadata, key with reserved characters, listing with query, temporary credentials and STS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeRfc3986, sha256Hex, signRequest } from '../../src/sigv4.ts';

interface Vector {
  name: string;
  service: 's3' | 'sts';
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  sessionToken?: boolean;
  now: string;
  accessKeyId: string;
  secretAccessKey: string;
  expectedAuthorization: string;
  expectedContentSha256: string | null;
}

const vectors = JSON.parse(readFileSync(new URL('../fixtures/sigv4-vectors.json', import.meta.url), 'utf8')) as Vector[];
const sessionToken = 'FQoGZXIvYXdzEJr//////////wEaDExampleSessionTokenExampleSessionTokenExample==';

for (const vector of vectors) {
  test(`SigV4 igual ao botocore: ${vector.name}`, () => {
    const body = new TextEncoder().encode(vector.body ?? '');
    const headers = signRequest({
      method: vector.method,
      url: new URL(vector.url),
      headers: vector.headers ?? {},
      body,
      service: vector.service,
      region: 'us-east-1',
      credentials: { accessKeyId: vector.accessKeyId, secretAccessKey: vector.secretAccessKey, ...(vector.sessionToken ? { sessionToken } : {}) },
      now: new Date(vector.now),
    });
    assert.equal(headers.Authorization, vector.expectedAuthorization);
    assert.equal(headers['x-amz-content-sha256'] ?? null, vector.expectedContentSha256);
  });
}

test('RFC 3986 encoding byte UTF-8 and empty body hash', () => {
  assert.equal(encodeRfc3986('a b/ç!*\'()=+~._-', true), 'a%20b/%C3%A7%21%2A%27%28%29%3D%2B~._-');
  assert.equal(encodeRfc3986('a/b'), 'a%2Fb');
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('"+" raw in query is space (as on AWS servers): ?q=a+b sign equal to ?q=a%20b and different from ?q=a%2Bb', () => {
  const sign = (query: string) => signRequest({ method: 'GET', url: new URL(`http://seaweedfs:8333/datacube?${query}`), body: new Uint8Array(0), service: 's3', region: 'us-east-1', credentials: { accessKeyId: 'AKIDEXAMPLE0000000001', secretAccessKey: 'segredo-de-teste' }, now: new Date('2026-10-22T12:34:56Z') }).Authorization;
  assert.equal(sign('q=a+b'), sign('q=a%20b'));
  assert.notEqual(sign('q=a+b'), sign('q=a%2Bb'));
});
