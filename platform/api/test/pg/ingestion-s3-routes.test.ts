// CON-01: HTTP contracts, safe and refusals with actual PostgreSQL. Leitura/publica physical test in dispatcher test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSecrets, keyEntryOf } from '@datacube/secrets';
import { publishPolicy } from '@datacube/policy';
import { registerArtifact, registerComputePool, registerEngine } from '@datacube/runs';
import { adminContext, manifestFor, poolCeiling, refOf } from '@datacube/runs/testing';
import { dat100World, A, B, WS } from './dat100-world.ts';

test('S3: HTTP connection and execution, secret only in the vault, without permission and other tenant refused', async () => {
  const previous = process.env.DATACUBE_DATABASE_CONNECTORS;
  process.env.DATACUBE_DATABASE_CONNECTORS = 'on';
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const w = await dat100World({ secrets });
  try {
    const adapter = JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json', import.meta.url), 'utf8'));
    await w.app.withTenant(A, async s => {
      const admin = adminContext(A, WS);
      await registerEngine(s, admin, WS, adapter.engine);
      await registerComputePool(s, admin, WS, { poolId: 'database', engineId: 'database-python', state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: poolCeiling });
      await registerArtifact(s, admin, { manifest: manifestFor(refOf(A, WS, 'runtime', 'database-python'), 'runtime', adapter.engine.runtimeDigest) });
      await publishPolicy(s, admin, { policyId: 's3-pipeline', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'pipeline' }, operations: ['execute'] });
      await publishPolicy(s, admin, { policyId: 's3-pool', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'compute_pool' }, operations: ['read', 'execute'] });
    });
    const connector=await w.call('POST','/v1/connectors',{name:'Arquivo sem histórico S3',adapter:'file',classification:'internal',dedupeKeys:['id'],schemaDrift:'reject',file:{format:'csv',columns:[{column:{name:'id',type:'integer',nullable:false}}]}});
    assert.equal(connector.statusCode,201,connector.body);
    const startObjects='/v1/connectors/'+connector.json().ref.id+'/start-objects';
    assert.equal((await w.call('POST',startObjects,{},'ana')).statusCode,400);
    assert.equal((await w.call('POST',startObjects,{keys:['wrong.csv']},'ana',{'if-match':'"1"'})).statusCode,400);
    assert.equal((await w.call('POST',startObjects,{},'ana',{'if-match':'"1"'})).statusCode,204);
    assert.equal((await w.call('POST',startObjects,{},'bob',{'if-match':'"1"'})).statusCode,404);
    assert.equal((await w.call('POST',startObjects,{},'ana',{'if-match':'"1"'},B)).statusCode,404);
    const secret = randomBytes(24).toString('hex');
    const body = { name: 'S3', endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', bucket: 'dat286-source', accessKeyId: 'SOURCEKEY', secretAccessKey: secret, pathStyle: false };
    assert.equal((await w.call('POST', '/v1/object-storage-connections', body, null)).statusCode, 401);
    assert.equal((await w.call('POST', '/v1/object-storage-connections', body, 'bob')).statusCode, 403);
    const created = await w.call('POST', '/v1/object-storage-connections', body, 'ana', { 'idempotency-key': 's3-create' });
    assert.equal(created.statusCode, 201, created.body);
    assert.ok(!created.body.includes(secret));
    const connection = created.json(), base = `/v1/object-storage-connections/${connection.ref.id}`;
    assert.equal(connection.secretAccessKey.id, `osconn-${connection.ref.id}`);
    assert.equal((await w.call('POST', '/v1/object-storage-connections', body, 'ana', { 'idempotency-key': 's3-create' })).json().ref.id, connection.ref.id);
    assert.equal((await w.call('GET', base, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', base, undefined, 'ana', {}, B)).statusCode, 404);
    assert.equal((await w.call('POST', `${base}/test`, {}, 'ana')).statusCode, 400);
    const submitted = await w.call('POST', `${base}/test`, {}, 'ana', { 'if-match': '"1"' });
    assert.equal(submitted.statusCode, 202, submitted.body);
    const operation = await w.call('GET', String(submitted.headers.location));
    assert.equal(operation.statusCode, 200, operation.body);
    assert.equal(operation.json().state, 'queued');
    assert.equal((await w.call('GET', String(submitted.headers.location), undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('GET', String(submitted.headers.location), undefined, 'ana', {}, B)).statusCode, 404);
    for (const table of ['dados.object_storage_connections', 'dados.object_storage_operations', 'fundacao.audit', 'fundacao.idempotency']) {
      const rows = await w.db.admin.query(`SELECT 1 FROM ${table} WHERE to_jsonb(${table.split('.')[1]})::text LIKE $1`, [`%${secret}%`]);
      assert.equal(rows.rowCount, 0, table);
    }
  } finally {
    await w.close();
    if (previous === undefined) delete process.env.DATACUBE_DATABASE_CONNECTORS; else process.env.DATACUBE_DATABASE_CONNECTORS = previous;
  }
});
