// Local safe with PostgreSQL: value encrypted in the database, capacity attached to attempt, closed failure and SecretRef of another run denied.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { A, B, WS, buildWorld, identityOf, must, worker } from '@datacube/runs/pg-world';
import type { World } from '@datacube/runs/pg-world';
import { adminContext, publishFunction } from '@datacube/runs/testing';
import { createSecrets, isReservedSecretId, keyEntryOf, providerVault, SecretsUnavailable,workspaceSecretVault } from '../../src/index.ts';
import type { SecretsService } from '../../src/index.ts';

const K1 = randomBytes(32);
const K2 = randomBytes(32);
// The vault uses the execution world clock (declared below, read only in time of use).
const secrets = createSecrets({ keyring: { current: keyEntryOf(K1), previous: [] }, now: () => w.clock.current, capabilityTtlSeconds: 20 });
const closed = createSecrets({ keyring: null, now: () => w.clock.current });
const ctx = (tenant: string) => adminContext(tenant, WS);
const service = (tenant: string): Principal => ({ tenantId: tenant, workspaceId: WS, subjectId: 'svc-dispatcher', subjectKind: 'service', groups: [], purpose: 'execution', sessionExpiresAt: '2030-01-01T00:00:00Z' });
const DB: SecretRef = { provider: 'local', id: 'db-password', revision: '1' };
const API: SecretRef = { provider: 'local', id: 'api-key', revision: '1' };
const PLAIN = 's3nh4-do-banco-xyz';

let w: World;
before(async () => {
  w = await buildWorld({ secrets, budget: { timeoutSeconds: 120 }, config: { tenantMaxPendingRuns: 50, tenantMaxActiveRuns: 5 } });
  for (const tenant of [A, B]) await w.app.withTenant(tenant, s => s.query('UPDATE fundacao.compute_pools SET max_concurrent_runs = 5, max_queued_runs = 50'));
  await w.app.withTenant(A, async s => {
    await secrets.put(s, ctx(A), { workspaceId: WS, id: DB.id, revision: '1', value: PLAIN });
    await secrets.put(s, ctx(A), { workspaceId: WS, id: API.id, revision: '1', value: 'chave-da-api' });
    await publishPolicy(s, ctx(A), { policyId: 'analysts-use-secrets', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'secret' }, operations: ['use'] });
    for (const [id, declared] of [['fn-db', [DB]], ['fn-api', [API]], ['fn-none', []]] as const) await publishFunction(s, ctx(A), WS, { id, source: 'def main(p, s):\n    return 1\n', secrets: [...declared] });
  });
  await w.app.withTenant(B, async s => {
    await secrets.put(s, ctx(B), { workspaceId: WS, id: DB.id, revision: '1', value: 'valor-do-tenant-b' });
  });
});
after(async () => { await w.close(); });

const rows = async (sql: string, values: unknown[] = []): Promise<Array<Record<string, any>>> => (await w.testDb.admin.query(sql, values)).rows;
const run = (fn: string, key: string, who = identityOf(A, 'ana')) => w.submit(A, key, { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: fn, version: '1' } }, who);
/** Take out of line what previous tests left: with the clock still everyone has the same queued_at and the clay would choose anyone. */
const drain = () => w.testDb.admin.query("UPDATE fundacao.runs SET state = 'canceled', finished_at = clock_timestamp() WHERE state = 'queued'");
async function claimedWith(fn: string, key: string) {
  await drain();
  must(await run(fn, key));
  const claim = (await w.claim(A))!;
  await w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, claim.run.ref.id, claim.attempt.lease));
  return claim;
}
const issue = (claim: Awaited<ReturnType<typeof claimedWith>>, svc: SecretsService = secrets) =>
  w.app.withTenant(A, s => svc.issue(s, service(A), 'req-issue', { runId: claim.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken }));
const resolve = (token: string, ref: SecretRef, svc: SecretsService = secrets, tenant = A) => w.app.withTenant(tenant, s => svc.resolve(s, service(tenant), 'req-resolve', token, ref));
const finish = (claim: Awaited<ReturnType<typeof claimedWith>>) => w.app.withTenant(A, s => w.runs.finish(s, worker, WS, claim.run.ref.id, { attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, outcome: 'user_error' }, { requestId: 'r' }));

test('recording: the database only has encrypted text, revision is immutable and no key is saved', async () => {
  const [row] = await rows("SELECT key_id, nonce, ciphertext, encode(ciphertext, 'escape') AS raw FROM fundacao.secrets WHERE tenant_id = $1 AND secret_id = 'db-password'", [A]);
  assert.match(row!.key_id, /^[a-f0-9]{16}$/);
  assert.equal(row!.ciphertext.length, PLAIN.length + 16);
  assert.ok(!String(row!.raw).includes(PLAIN) && !row!.ciphertext.includes(Buffer.from(PLAIN)));
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE payload_digest IS NOT NULL AND operation = 'secret.put'")).at(0)!.n, 3);
  await assert.rejects(w.app.withTenant(A, s => secrets.put(s, ctx(A), { workspaceId: WS, id: DB.id, revision: '1', value: 'outra' })), (e: unknown) => (e as { code?: string }).code === '23505');
  await assert.rejects(w.app.withTenant(A, s => closed.put(s, ctx(A), { workspaceId: WS, id: 'novo', revision: '1', value: 'x' })), SecretsUnavailable);
  await assert.rejects(w.app.withTenant(A, s => secrets.put(s, ctx(A), { workspaceId: WS, id: 'vazio', revision: '1', value: '' })), RangeError);
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id IN ('novo', 'vazio')")).at(0)!.n, 0);
  assert.equal(secrets.isOpen, true);
  assert.equal(closed.isOpen, false);
});

test('admission: definition that declares secrecy requires that it exists and that the subject can use it (use policy)', async () => {
  must(await run('fn-db', 'sec-ok'));
  const stranger = identityOf(A, 'bob', { groups: ['outsiders'] });
  // bob does not execute actions: 403 already in execution; just give it to him to execute and see the missing use.
  await w.app.withTenant(A, s => publishPolicy(s, ctx(A), { policyId: 'outsiders-execute', workspaceId: WS, subject: { kind: 'group', id: 'outsiders' }, resource: { kind: 'action' }, operations: ['execute'] }));
  await w.app.withTenant(A, s => publishPolicy(s, ctx(A), { policyId: 'outsiders-use-pool', workspaceId: WS, subject: { kind: 'group', id: 'outsiders' }, resource: { kind: 'compute_pool' }, operations: ['read', 'execute'] }));
  const denied = await run('fn-db', 'sec-no-use', stranger).catch(error => error);
  assert.ok(!(denied instanceof Error) && !denied.ok && denied.refusal.status === 403);
  assert.ok((await rows("SELECT 1 FROM fundacao.audit WHERE operation = 'policy.check' AND subject_id = 'bob' AND resource_kind = 'secret' AND decision = 'denied'")).length >= 1);
  // Secret revoked or nonexistent: the definition cannot be executed (422), never "without secrecy".
  await w.app.withTenant(A, s => secrets.revoke(s, ctx(A), WS, API));
  const revoked = await run('fn-api', 'sec-revoked');
  assert.ok(!revoked.ok && revoked.refusal.status === 422);
  assert.equal(await w.app.withTenant(A, s => secrets.exists(s, WS, API)), false);
  assert.equal(await w.app.withTenant(A, s => secrets.exists(s, WS, DB)), true);
  // The closed safe does not prevent the existence conference; but without configured catalog the run is refused (closed failure).
  const noCatalog = await buildWorld();
  try {
    await noCatalog.app.withTenant(A, async s => { await publishPolicy(s, ctx(A), { policyId: 'x', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'secret' }, operations: ['use'] }); await publishFunction(s, ctx(A), WS, { id: 'fn-db', source: 'x', secrets: [DB] }); });
    const out = await noCatalog.submit(A, 'sem-catalogo', { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: 'fn-db', version: '1' } });
    assert.ok(!out.ok && out.refusal.status === 422);
  } finally {
    await noCatalog.close();
  }
});

test('capacity: the current attempt receives, solves only the secret of the run itself and the value decoded back', async () => {
  const claim = await claimedWith('fn-db', 'cap-1');
  assert.deepEqual(claim.spec.secrets, [DB]);
  const issued = await issue(claim);
  assert.ok(issued.granted);
  if (!issued.granted) return;
  assert.match(issued.token, /^dccap1\./);
  // Short term: 20 s (lease has 30).
  assert.equal(issued.expiresAt, new Date(w.clock.current.getTime() + 20_000).toISOString());
  const got = await resolve(issued.token, DB);
  assert.ok(got.granted);
  if (got.granted) assert.equal(got.value.toString(), PLAIN);
  // Secret that exists in the tenant but is not of this run: denied.
  const other = await resolve(issued.token, API);
  assert.deepEqual(other, { granted: false, reason: 'not_listed' });
  assert.deepEqual(await resolve(issued.token, { ...DB, revision: '2' }), { granted: false, reason: 'not_listed' });
  assert.deepEqual(await resolve(issued.token, { ...DB, provider: 'vault' }), { granted: false, reason: 'not_listed' });
  await finish(claim);
});

test('SecretRef of another run is denied: the ability of one run does not open the secret that only the other declares', async () => {
  await w.app.withTenant(A, s => secrets.put(s, ctx(A), { workspaceId: WS, id: 'api-key', revision: '2', value: 'chave-da-api-v2' }));
  await w.app.withTenant(A, s => publishFunction(s, ctx(A), WS, { id: 'fn-api2', source: 'def main(p, s):\n    return 1\n', secrets: [{ provider: 'local', id: 'api-key', revision: '2' }] }));
  const claim1 = await claimedWith('fn-db', 'outro-1');
  const claim2 = await claimedWith('fn-api2', 'outro-2');
  const t1 = await issue(claim1);
  const t2 = await issue(claim2);
  assert.ok(t1.granted && t2.granted);
  if (!t1.granted || !t2.granted) return;
  const API2: SecretRef = { provider: 'local', id: 'api-key', revision: '2' };
  assert.ok((await resolve(t1.token, DB)).granted);
  assert.ok((await resolve(t2.token, API2)).granted);
  assert.deepEqual(await resolve(t1.token, API2), { granted: false, reason: 'not_listed' });
  assert.deepEqual(await resolve(t2.token, DB), { granted: false, reason: 'not_listed' });
  // Run without declared secrets: capacity exists, but it doesn't open anything.
  await drain();
  must(await run('fn-none', 'outro-3'));
  const claim3 = (await w.claim(A))!;
  await w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, claim3.run.ref.id, claim3.attempt.lease));
  const t3 = await issue(claim3);
  assert.ok(t3.granted);
  if (t3.granted) assert.deepEqual(await resolve(t3.token, DB), { granted: false, reason: 'not_listed' });
  for (const claim of [claim1, claim2, claim3]) await finish(claim);
});

test('deadline, over-try, cancellation and revocation: denied (capacity returns to database for each use)', async () => {
  const claim = await claimedWith('fn-db', 'vig-1');
  const token = (await issue(claim)) as { granted: true; token: string };
  assert.ok((await resolve(token.token, DB)).granted);
  // Expirou (20 s).
  w.advance(21);
  assert.deepEqual(await resolve(token.token, DB), { granted: false, reason: 'expired' });
  // Overcame Lease and overtaken attempt: neither issues nor solves.
  w.advance(20);
  assert.deepEqual(await issue(claim), { granted: false, reason: 'stale_attempt' });
  await w.app.withTenant(A, s => w.runs.reconcile(s, { requestId: 'rc' }));
  assert.deepEqual(await issue(claim), { granted: false, reason: 'stale_attempt' });
  // The new attempt (fencing 2) receives a capacity; the old one, even though not yet expired, ceases to be valid.
  const claim2 = (await w.claim(A, worker))!;
  assert.equal(claim2.attempt.lease.fencingToken, 2);
  await w.app.withTenant(A, s => w.runs.heartbeat(s, worker, WS, claim2.run.ref.id, claim2.attempt.lease));
  const fresh = (await issue(claim2)) as { granted: true; token: string };
  assert.ok((await resolve(fresh.token, DB)).granted);
  // Cancellation order: capacity no longer resolves.
  const current = must(await w.app.withTenant(A, s => w.runs.getRun(s, identityOf(A, 'ana'), claim2.run.ref.id, { requestId: 'r' })));
  must(await w.app.withTenant(A, s => w.runs.cancel(s, identityOf(A, 'ana'), claim2.run.ref.id, { reason: 'user', expectedRevision: current.revision }, { key: 'vig-cancel', ifMatch: current.revision, requestId: 'r' })));
  assert.deepEqual(await resolve(fresh.token, DB), { granted: false, reason: 'stale_attempt' });
  assert.deepEqual(await issue(claim2), { granted: false, reason: 'stale_attempt' });
  await w.app.withTenant(A, s => w.runs.finish(s, worker, WS, claim2.run.ref.id, { attemptId: claim2.attempt.id, fencingToken: 2, outcome: 'canceled' }, { requestId: 'r' }));
  // Repeal of secrecy: the next resolution is denied.
  const claim3 = await claimedWith('fn-db', 'vig-2');
  const t3 = (await issue(claim3)) as { granted: true; token: string };
  assert.ok((await resolve(t3.token, DB)).granted);
  await w.app.withTenant(A, s => secrets.revoke(s, ctx(A), WS, DB));
  assert.deepEqual(await resolve(t3.token, DB), { granted: false, reason: 'revoked' });
  await w.testDb.admin.query("UPDATE fundacao.secrets SET revoked_at = NULL WHERE secret_id = 'db-password' AND revision = '1'");
  await finish(claim3);
});

test('tenant and adulteration: A capacity does not fit in B or with a scrambled signature; ciphertext changed place does not decipher', async () => {
  const claim = await claimedWith('fn-db', 'ten-1');
  const token = (await issue(claim)) as { granted: true; token: string };
  assert.deepEqual(await resolve(token.token, DB, secrets, B), { granted: false, reason: 'wrong_tenant' });
  assert.deepEqual(await resolve(`${token.token.slice(0, -3)}AAA`, DB), { granted: false, reason: 'bad_token' });
  assert.deepEqual(await resolve('lixo', DB), { granted: false, reason: 'bad_token' });
  assert.deepEqual(await w.app.withTenant(A, s => secrets.resolve(s, { ...service(A), workspaceId: 'ws-2' }, 'r', token.token, DB)), { granted: false, reason: 'wrong_tenant' });
  // Token from another installation (other key): does not decode.
  const foreign = createSecrets({ keyring: { current: keyEntryOf(K2), previous: [] }, now: () => w.clock.current });
  assert.deepEqual(await resolve(token.token, DB, foreign), { granted: false, reason: 'bad_token' });
  // Encrypted text of api-key revision 1 placed in the db-password line: AAD does not match.
  const saved = (await rows("SELECT nonce, ciphertext, key_id FROM fundacao.secrets WHERE tenant_id = $1 AND secret_id = 'db-password' AND revision = '1'", [A]))[0]!;
  const apiRow = (await rows("SELECT nonce, ciphertext FROM fundacao.secrets WHERE tenant_id = $1 AND secret_id = 'api-key' AND revision = '1'", [A]))[0]!;
  await w.testDb.admin.query("UPDATE fundacao.secrets SET nonce = $2, ciphertext = $3 WHERE tenant_id = $1 AND secret_id = 'db-password' AND revision = '1'", [A, apiRow.nonce, apiRow.ciphertext]);
  assert.deepEqual(await resolve(token.token, DB), { granted: false, reason: 'undecryptable' });
  await w.testDb.admin.query("UPDATE fundacao.secrets SET nonce = $2, ciphertext = $3 WHERE tenant_id = $1 AND secret_id = 'db-password' AND revision = '1'", [A, saved.nonce, saved.ciphertext]);
  assert.ok((await resolve(token.token, DB)).granted);
  await finish(claim);
});

test('closed failure: no installation key is issued or solved; refusal is audited without value', async () => {
  const claim = await claimedWith('fn-db', 'fc-1');
  const token = (await issue(claim)) as { granted: true; token: string };
  assert.deepEqual(await issue(claim, closed), { granted: false, reason: 'no_key' });
  assert.deepEqual(await resolve(token.token, DB, closed), { granted: false, reason: 'no_key' });
  const trail = await rows("SELECT operation, decision FROM fundacao.audit WHERE tenant_id = $1 AND operation IN ('secret.resolve', 'secret.capability') ORDER BY occurred_at", [A]);
  assert.ok(trail.some(t => t.operation === 'secret.resolve' && t.decision === 'denied') && trail.some(t => t.operation === 'secret.resolve' && t.decision === 'allowed'));
  const text = JSON.stringify(await rows('SELECT * FROM fundacao.audit'));
  for (const sensitive of [PLAIN, 'chave-da-api', token.token]) assert.ok(!text.includes(sensitive), 'the trail never save value or token');
  await finish(claim);
});

test('rotation: the vault with the new key deciphers what was recorded with the old one (previous); without it, no', async () => {
  const claim = await claimedWith('fn-db', 'rot-1');
  const rotated = createSecrets({ keyring: { current: keyEntryOf(K2), previous: [keyEntryOf(K1)] }, now: () => w.clock.current });
  const token = (await issue(claim, rotated)) as { granted: true; token: string };
  const got = await resolve(token.token, DB, rotated);
  assert.ok(got.granted);
  if (got.granted) assert.equal(got.value.toString(), PLAIN);
  // New revision saved with new key uses the new key_id.
  await w.app.withTenant(A, s => rotated.put(s, ctx(A), { workspaceId: WS, id: 'novo', revision: '1', value: 'abc' }));
  assert.equal((await rows("SELECT key_id FROM fundacao.secrets WHERE secret_id = 'novo'"))[0]!.key_id, keyEntryOf(K2).id);
  const onlyNew = createSecrets({ keyring: { current: keyEntryOf(K2), previous: [] }, now: () => w.clock.current });
  const t2 = (await issue(claim, onlyNew)) as { granted: true; token: string };
  assert.deepEqual(await resolve(t2.token, DB, onlyNew), { granted: false, reason: 'undecryptable' });
  await finish(claim);
});


test('admission without the key of the installation: the secret exists, but the vault closed (or without the key that keyed it) refuses the definition on time', async () => {
  const ref = DB;
  assert.deepEqual(await w.app.withTenant(A, s => secrets.lookup(s, WS, ref)), { bytes: PLAIN.length });
  assert.equal(await w.app.withTenant(A, s => closed.lookup(s, WS, ref)), null);
  assert.equal(await w.app.withTenant(A, s => closed.exists(s, WS, ref)), true, 'exist not enough: without key not decipher');
  const onlyNew = createSecrets({ keyring: { current: keyEntryOf(K2), previous: [] }, now: () => w.clock.current });
  assert.equal(await w.app.withTenant(A, s => onlyNew.lookup(s, WS, ref)), null, 'Encrypted with a key that this safe doesn\'t have');
  assert.equal(await w.app.withTenant(A, s => secrets.lookup(s, WS, { ...ref, revision: '404' })), null);
  const shut = await buildWorld({ secrets: closed, budget: { timeoutSeconds: 120 } });
  try {
    await shut.app.withTenant(A, async s => {
      await secrets.put(s, ctx(A), { workspaceId: WS, id: 'db-password', revision: '1', value: PLAIN });
      await publishPolicy(s, ctx(A), { policyId: 'use', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'secret' }, operations: ['use'] });
      await publishFunction(s, ctx(A), WS, { id: 'fn-db', source: 'def main(p, s):\n    return 1\n', secrets: [ref] });
    });
    const out = await shut.submit(A, 'cofre-fechado', { definition: { tenantId: A, workspaceId: WS, kind: 'action', id: 'fn-db', version: '1' } });
    assert.ok(!out.ok && out.refusal.status === 422 && out.refusal.code === 'capability_unsupported');
    assert.equal((await shut.testDb.admin.query('SELECT count(*)::int AS n FROM fundacao.runs')).rows[0].n, 0);
  } finally {
    await shut.close();
  }
});

test('platform service opening: only in the workspace itself, audited without value, revoked or without key denies', async () => {
  const ref: SecretRef = { provider: 'local', id: 'provider.chave-do-provedor', revision: '1' };
  await w.app.withTenant(A, s => secrets.putServiceSecret(s, ctx(A), { workspaceId: WS, id: ref.id, revision: '1', value: 'chave-sentinela-do-provedor' }, 'model-provider'));
  const open = (svc: SecretsService, tenant: string, workspaceId = WS, who: SecretRef = ref) =>
    w.app.withTenant(tenant, s => svc.openForService(s, { ...service(tenant), workspaceId }, 'req-open', who, 'model-provider'));
  const ok = await open(secrets, A);
  assert.ok(ok.granted && ok.value.toString('utf8') === 'chave-sentinela-do-provedor');
  // Another workspace of the same tenant, another tenant, another review and other secret provider: denied by the same path.
  for (const denied of [await open(secrets, A, 'ws-outro'), await open(secrets, B), await open(secrets, A, WS, { ...ref, revision: '2' }), await open(secrets, A, WS, { ...ref, provider: 'vault' })]) assert.deepEqual(denied, { granted: false, reason: 'missing' });
  assert.deepEqual(await open(closed, A), { granted: false, reason: 'no_key' });
  // The trail has a permitted opening and denied, and none of them guard the value.
  const trail = await rows("SELECT decision, payload_digest FROM fundacao.audit WHERE operation = 'secret.open' AND tenant_id = $1 ORDER BY occurred_at", [A]);
  assert.equal(trail.filter(row => row.decision === 'allowed').length, 1);
  assert.ok(trail.filter(row => row.decision === 'denied').length >= 3);
  assert.ok(!JSON.stringify(trail).includes('sentinela'));
  await w.app.withTenant(A, s => secrets.revoke(s, ctx(A), WS, ref));
  assert.deepEqual(await open(secrets, A), { granted: false, reason: 'revoked' });
});

test('The vault denies and audits unsupported uses and secrets outside provider. even when they exist', async () => {
  // The secret of run (db-password) exists and is not revoked, but is not a provider key: the service does not open it.
  const open = (ref: SecretRef, use: string) => w.app.withTenant(A, s => secrets.openForService(s, service(A), 'req-uso', ref, use as never));
  assert.deepEqual(await open(DB, 'model-provider'), { granted: false, reason: 'use_denied' });
  assert.deepEqual(await open({ provider: 'local', id: 'provider', revision: '1' }, 'model-provider'), { granted: false, reason: 'use_denied' });
  const owned: SecretRef = { provider: 'local', id: 'provider.uso', revision: '1' };
  await w.app.withTenant(A, s => secrets.putServiceSecret(s, ctx(A), { workspaceId: WS, id: owned.id, revision: '1', value: 'valor-do-provedor' }, 'model-provider'));
  for (const use of ['execution', 'run', '', 'MODEL-PROVIDER', '__proto__', 'toString']) assert.deepEqual(await open(owned, use), { granted: false, reason: 'use_denied' }, use);
  assert.ok((await open(owned, 'model-provider')).granted);
  const denied = await rows("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'secret.open' AND decision = 'denied' AND tenant_id = $1", [A]);
  assert.ok(denied[0]!.n >= 8);
});

test('narrow router port: provider.* secrets only; what the execution service uses is out of its reach', async () => {
  const vault = providerVault(secrets);
  assert.equal(vault.isOpen, true);
  assert.equal(providerVault(closed).isOpen, false);
  assert.deepEqual(Object.keys(vault).sort(), ['exists', 'isOpen', 'openForService', 'put', 'revoke']);
  const ref: SecretRef = { provider: 'local', id: 'provider.porta', revision: '1' };
  await assert.rejects(w.app.withTenant(A, s => vault.put(s, ctx(A), { workspaceId: WS, id: 'db-password', revision: '9', value: 'x-nao-vai-gravar' })), RangeError);
  assert.equal((await rows("SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id = 'db-password' AND revision = '9'"))[0]!.n, 0);
  await w.app.withTenant(A, s => vault.put(s, ctx(A), { workspaceId: WS, id: ref.id, revision: '1', value: 'valor-da-porta' }));
  assert.equal(await w.app.withTenant(A, s => vault.exists(s, WS, ref)), true);
  assert.equal(await w.app.withTenant(A, s => vault.exists(s, WS, DB)), false, 'It\'s in the vault, but it\'s not from the door.');
  const opened = await w.app.withTenant(A, s => vault.openForService(s, service(A), 'req-porta', ref));
  assert.ok(opened.granted && opened.value.toString('utf8') === 'valor-da-porta');
  assert.deepEqual(await w.app.withTenant(A, s => vault.openForService(s, service(A), 'req-porta', DB)), { granted: false, reason: 'use_denied' });
  // Repeal through the door only reaches the provider key; the run secret remains valid.
  assert.equal(await w.app.withTenant(A, s => vault.revoke(s, ctx(A), WS, DB)), false);
  assert.equal(await w.app.withTenant(A, s => secrets.exists(s, WS, DB)), true);
  assert.equal(await w.app.withTenant(A, s => vault.revoke(s, ctx(A), WS, ref)), true);
  assert.equal(await w.app.withTenant(A, s => vault.exists(s, WS, ref)), false);
  assert.deepEqual(await w.app.withTenant(A, s => vault.openForService(s, service(A), 'req-porta', ref)), { granted: false, reason: 'revoked' });
});

test('double-hand insulation: common put refuses id provider.*, and only putServiceSecret (with the right use and prefix) records it', async () => {
  const input = { workspaceId: WS, revision: '1', value: 'valor-qualquer' };
  for (const id of ['provider.x', 'provider.', 'provider.a.b']) {
    await assert.rejects(w.app.withTenant(A, s => secrets.put(s, ctx(A), { ...input, id })), RangeError, id);
    assert.equal((await rows('SELECT count(*)::int AS n FROM fundacao.secrets WHERE secret_id = $1', [id]))[0]!.n, 0, id);
  }
  // Similar prefix is not reserved (continues common secret).
  await w.app.withTenant(A, s => secrets.put(s, ctx(A), { ...input, id: 'providers-comuns' }));
  await w.app.withTenant(A, s => secrets.put(s, ctx(A), { ...input, id: 'meu.provider.x', revision: '2' }));
  // The service path requires the use of the list and its prefix.
  await assert.rejects(w.app.withTenant(A, s => secrets.putServiceSecret(s, ctx(A), { ...input, id: 'db-novo' }, 'model-provider')), RangeError);
  await assert.rejects(w.app.withTenant(A, s => secrets.putServiceSecret(s, ctx(A), { ...input, id: 'provider.y' }, 'outro-uso' as never)), RangeError);
  await w.app.withTenant(A, s => secrets.putServiceSecret(s, ctx(A), { ...input, id: 'provider.y' }, 'model-provider'));
  assert.equal(isReservedSecretId('provider.y'), true);
  assert.equal(isReservedSecretId('providers-comuns'), false);
  assert.equal(isReservedSecretId(undefined), false);
});

test('provider key never goes to run sandbox: the definition that states provider.* is refused on admission and, if forced, resolves it denies without the value', async () => {
  const PV: SecretRef = { provider: 'local', id: 'provider.da-nuvem', revision: '1' };
  await w.app.withTenant(A, async s => {
    await secrets.putServiceSecret(s, ctx(A), { workspaceId: WS, id: PV.id, revision: '1', value: 'chave-da-nuvem-do-workspace' }, 'model-provider');
    await publishFunction(s, ctx(A), WS, { id: 'fn-pv', source: 'def main(p, s):\n    return 1\n', secrets: [PV] });
  });
  // There is, it is not revoked, and the analysts-use-secrets rule (secret/use without id) gives the use to the author of the function: yet admission refuses (422).
  assert.deepEqual(await w.app.withTenant(A, s => secrets.lookup(s, WS, PV)), null);
  assert.equal(await w.app.withTenant(A, s => secrets.exists(s, WS, PV)), true, 'the secret exists: it is the lookup of run that does not admit it');
  await drain();
  const before = (await rows('SELECT count(*)::int AS n FROM fundacao.runs'))[0]!.n;
  const out = await run('fn-pv', 'prov-na-admissao');
  assert.ok(!out.ok && out.refusal.status === 422);
  assert.equal((await rows('SELECT count(*)::int AS n FROM fundacao.runs'))[0]!.n, before, 'No run was created');
  // Forced: a legitimate run (that declares only db-password) has the spec changed from the outside to list the provider key. It still resolves it denies.
  const claim = await claimedWith('fn-db', 'prov-forcado');
  await w.testDb.admin.query("UPDATE fundacao.runs SET spec = jsonb_set(spec, '{secrets}', $2::jsonb) WHERE tenant_id = $1 AND run_id = $3", [A, JSON.stringify([DB, PV]), claim.run.ref.id]);
  const issued = await issue(claim);
  assert.ok(issued.granted);
  if (!issued.granted) return;
  const denied = await resolve(issued.token, PV);
  assert.deepEqual(denied, { granted: false, reason: 'use_denied' });
  assert.ok(!JSON.stringify(denied).includes('chave-da-nuvem'));
  // The common secret of the same run is still being delivered, and denial is on the trail.
  const common = await resolve(issued.token, DB);
  assert.ok(common.granted);
  const trail = await rows("SELECT decision FROM fundacao.audit WHERE tenant_id = $1 AND operation = 'secret.resolve' AND resource_id = $2", [A, PV.id]);
  assert.ok(trail.length >= 1 && trail.every(row => row.decision === 'denied'));
  await finish(claim);
});

test('provider of workspace scope is off Runs with valid capacity and keeps the same UUID on site',async()=>{
  const vault=workspaceSecretVault(secrets),id=randomUUID();
  const {scoped,local}=await w.app.withTenant(A,async s=>{
    const input={workspaceId:WS,id,revision:'1',value:'fixture-scope-private'};
    const scoped=await vault.put(s,ctx(A),input),local=await secrets.put(s,ctx(A),{...input,value:'fixture-local'});
    await publishFunction(s,ctx(A),WS,{id:'fn-scope-private',source:'def main(p, s):\n    return 1\n',secrets:[scoped]});
    return {scoped,local};
  });
  assert.equal(scoped.provider,'workspace-secret');assert.equal(local.provider,'local');
  assert.equal((await rows("SELECT 1 FROM fundacao.secrets WHERE tenant_id=$1 AND provider='workspace-secret' AND secret_id=$2 AND revoked_at IS NULL",[A,id])).length,1);
  assert.equal(await w.app.withTenant(A,s=>secrets.exists(s,WS,scoped)),false);
  assert.equal(await w.app.withTenant(A,s=>secrets.revoke(s,ctx(A),WS,scoped)),false);
  assert.equal(await w.app.withTenant(A,s=>vault.revoke(s,ctx(A),WS,local)),false);
  assert.equal(await w.app.withTenant(A,s=>vault.revoke(s,ctx(B),WS,scoped)),false);
  assert.equal(await w.app.withTenant(A,s=>secrets.lookup(s,WS,scoped)),null);
  assert.deepEqual(await w.app.withTenant(A,s=>secrets.lookup(s,WS,local)),{bytes:13});
  const denied=await run('fn-scope-private','scope-denied');assert.ok(!denied.ok&&denied.refusal.status===422);
  const claim=await claimedWith('fn-db','scope-forced');
  await w.testDb.admin.query("UPDATE fundacao.runs SET spec=jsonb_set(spec,'{secrets}',$2::jsonb) WHERE tenant_id=$1 AND run_id=$3",[A,JSON.stringify([scoped,local]),claim.run.ref.id]);
  const issued=await issue(claim);assert.ok(issued.granted);
  assert.deepEqual(await resolve(issued.token,scoped),{granted:false,reason:'use_denied'});
  const opened=await resolve(issued.token,local);assert.ok(opened.granted);
  assert.equal(opened.value.toString('utf8'),'fixture-local');opened.value.fill(0);
  await finish(claim);
  assert.equal(await w.app.withTenant(A,s=>vault.revoke(s,ctx(A),WS,scoped)),true);
});
