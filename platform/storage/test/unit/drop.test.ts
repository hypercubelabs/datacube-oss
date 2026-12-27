// Table removal from the catalog (DropTable), used by the restorre to delete from Polaris what the exclusion ledger says has left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PolarisClient, PolarisError } from '../../src/iceberg.ts';
import { tableIdentifier } from '../../src/naming.ts';
import { FakePolaris } from '../support/fake-polaris.ts';

const dataset = { tenantId: 'tenant-a', workspaceId: 'ws', id: 'ds-1' };

test('dropTable removes the table without asking for purge, and repeat says it no longer existed', async t => {
  const polaris = new FakePolaris();
  await polaris.start();
  t.after(() => polaris.stop());
  const identifier = tableIdentifier(dataset);
  polaris.createTable(identifier, `s3://datacube/warehouse/${identifier.namespace[0]}/${identifier.name}`);
  const client = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => polaris.credential, timeoutMs: 2000 });
  assert.notEqual(await client.loadTable(identifier), null);
  assert.equal(await client.dropTable(identifier), true);
  assert.equal(await client.loadTable(identifier), null);
  assert.equal(await client.dropTable(identifier), false);
  // The files are deleted by callers (know the prefix): the catalog is never the one that blindly deletes them.
  assert.deepEqual(polaris.drops, ['?purgeRequested=false']);
});

test('dropTable with Polaris refusing (unprivileged credentials) is error, not "already removed"', async t => {
  const polaris = new FakePolaris();
  await polaris.start();
  t.after(() => polaris.stop());
  const client = new PolarisClient({ endpoint: polaris.url, catalog: 'datacube', credential: () => ({ clientId: 'publisher', clientSecret: 'errada' }), timeoutMs: 2000 });
  await assert.rejects(client.dropTable(tableIdentifier(dataset)), (error: unknown) => error instanceof PolarisError);
});
