// Environment storage configuration: disabled with nothing, error with partial configuration, file read Polaris credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StorageEnvError, createStorage, readPolarisCredential, storageConfigFromEnv } from '../../src/config.ts';

const full = {
  DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181',
  DATACUBE_POLARIS_CREDENTIAL_FILE: '/var/lib/datacube/storage-client/publisher.json',
  DATACUBE_STORAGE_ENDPOINT: 'http://seaweedfs:8333',
  DATACUBE_STORAGE_ACCESS_KEY: 'acesso-de-teste-0001',
  DATACUBE_STORAGE_SECRET_KEY: 'segredo-de-teste-0001',
  DATACUBE_STORAGE_READER_ROLE_ARN: 'arn:aws:iam::000000000000:role/DatacubeReader',
};

test('without variables the storage is turned off; partial or invalid prevents the climb; complete mounts publisher and gateway', () => {
  assert.equal(storageConfigFromEnv({}), null);
  assert.throws(() => storageConfigFromEnv({ DATACUBE_POLARIS_ENDPOINT: 'http://polaris:8181' }), StorageEnvError);
  assert.throws(() => storageConfigFromEnv({ ...full, DATACUBE_STORAGE_CREDENTIAL_TTL_SECONDS: '30' }), StorageEnvError);
  const config = storageConfigFromEnv(full)!;
  assert.deepEqual([config.bucket, config.polarisCatalog, config.region, config.credentialTtlSeconds], ['datacube', 'datacube', 'us-east-1', 900]);
  const storage = createStorage(config);
  assert.equal(typeof storage.publisher.publish, 'function');
});

test('Polaris credentials come from the file, is checked and a missing or incomplete file is error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-cred-'));
  try {
    const file = join(dir, 'publisher.json');
    assert.throws(() => readPolarisCredential(file), StorageEnvError);
    writeFileSync(file, JSON.stringify({ clientId: 'pub' }));
    assert.throws(() => readPolarisCredential(file), StorageEnvError);
    writeFileSync(file, JSON.stringify({ clientId: 'pub', clientSecret: 'segredo-do-publisher' }));
    assert.deepEqual(readPolarisCredential(file), { clientId: 'pub', clientSecret: 'segredo-do-publisher' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
