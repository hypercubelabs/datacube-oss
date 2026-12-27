// DAT-248 (SRH-03): Server endpoint (AI Gateway model) saves the opening in Recents with type serving_endpoint, the Type filter
// returns only it and those who do not read the model receive 404 equal to nonexistent.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { createSecrets, keyEntryOf, providerVault } from '@datacube/secrets';
import { createCloudTransport, createLlamaTransport, createModelRouter } from '@datacube/ai-router';
import { canary, chatReply, labEgress, reply } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
let w: Dat100World;
let cloud: Canary;
before(async () => {
  cloud = await canary((_p, res) => reply(res, chatReply('ok')));
  const egress = labEgress([cloud.port]);
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  w = await dat100World({ modelsFactory: (db, key) => createModelRouter({ policy: { versionKey: key }, db, secrets: providerVault(secrets), transports: { hosted: createCloudTransport({ egress }), local: createLlamaTransport({ egress }) } }) });
  await w.app.withTenant(A, async s => {
    const admin = adminContext(A, WS);
    for (const kind of ['provider', 'model']) await publishPolicy(s, admin, { workspaceId: WS, policyId: `dat248-${kind}`, subject: { kind: 'human', id: 'ana' }, resource: { kind }, operations: ['create', 'read', 'write'], allowedColumns: ['id'] });
  });
});
after(async () => { await w?.close(); await cloud?.close(); });
const ref = (kind: string, id: string) => ({ tenantId: A, workspaceId: WS, kind, id, version: 'current' });

test('Recents: Server endpoint records the right type, filter separates and non-readers receive 404', async () => {
  const provider = await w.call('POST', '/v1/providers', { id: 'cloud-eu', kind: 'hosted', endpoint: cloud.endpoint, regions: ['eu'], retention: 'none', allowed: true, apiKey: 'sk-sentinela-dat248-5d4c3b2a1f0e' });
  assert.equal(provider.statusCode, 201, provider.body);
  const model = await w.call('POST', '/v1/models', { id: 'endpoint-recente', provider: { ...ref('provider', 'cloud-eu'), version: 'v1' }, providerModelId: 'vendor/endpoint-recente', providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 100000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '2', observedAt: '2026-10-22T00:00:00Z' }, allowed: true });
  assert.equal(model.statusCode, 201, model.body);
  const opened = await w.call('POST', '/v1/recents', { resource: ref('serving_endpoint', 'endpoint-recente') });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.equal(opened.json().kind, 'serving_endpoint');
  assert.equal(opened.json().name, 'endpoint-recente');
  assert.equal((await w.call('POST', '/v1/recents', { resource: ref('serving_endpoint', 'endpoint-recente') }, 'bob')).statusCode, 404);
  assert.equal((await w.call('POST', '/v1/recents', { resource: ref('serving_endpoint', 'nao-existe') })).statusCode, 404);
  assert.deepEqual((await w.call('GET', '/v1/recents?kind=serving_endpoint')).json().items.map((item: { resource: { id: string } }) => item.resource.id), ['endpoint-recente']);
  assert.deepEqual((await w.call('GET', '/v1/recents?kind=folder')).json().items, []);
});
