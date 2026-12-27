// F1-SEC-05 · secrets: the vault delivers a short credential only to run, attempted and feature allowed, and closed failure.
// Accepts: the function of a run with permission receives the value (only by default worker input) and the value does not appear in environment, arguments, database, track or records.
// Refusal: the same SecretRef in another tenant, without permission of use, capacity of another run, tampered, expired, closed attempt, secret revoked and without key
// of the vault. Each refusal is audited without value. The vault is that of the installation (real PostgreSQL); Dispatcher is the one of production.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type { SecretRef } from '../../platform/contracts-ts/src/generated/types.ts';
import { createSecrets, keyringFromEnv } from '../../platform/secrets/src/index.ts';
import { assertProblem } from './support/http.ts';
import { skipReason, until } from './support/config.ts';
import { containerLogs, managedContainers, serviceContainer } from './support/docker.ts';
import { execWorld, startExecution, vaultKey } from './support/execution.ts';
import type { ExecWorld, Execution } from './support/execution.ts';
import { Tools, WS1, principalOf } from './support/world.ts';

const skip = skipReason('docker');
let t: Tools;
let ex: Execution;
let w: ExecWorld;
const value = `valor-secreto-f1-${randomBytes(12).toString('hex')}`;
const ref: SecretRef = { provider: 'local', id: 'f1-token', revision: '1' };
const restricted: SecretRef = { provider: 'local', id: 'f1-restrito', revision: '1' };

before(async () => {
  if (skip) return;
  t = Tools.open();
  ex = await startExecution(t);
  w = await execWorld(t, 'sec05');
  const context = { actor: t.installer(w.tenant), requestId: 'f1-sec05' };
  await t.db.app.withTenant(w.tenant, async session => {
    await ex.secrets.put(session, context, { workspaceId: WS1, id: ref.id, revision: ref.revision, value });
    await ex.secrets.put(session, context, { workspaceId: WS1, id: restricted.id, revision: restricted.revision, value: `${value}-restrito` });
  });
  // The group of readers can USAR the `f1-token` secret and only it.
  await t.rule(w.tenant, WS1, { policyId: 'readers-use-token', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'secret', id: ref.id }, operations: ['use'] });
}, { timeout: 120_000 });
after(async () => {
  if (skip) return;
  await ex.stop();
  await t.close();
});

const runCount = async (tenant = w.tenant): Promise<number> => Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.runs WHERE tenant_id = $1', [tenant])).rows[0]!.n);
const auditRows = async (operation: string, decision: string): Promise<number> => Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.audit WHERE tenant_id = $1 AND operation = $2 AND decision = $3', [w.tenant, operation, decision])).rows[0]!.n);

test('F1-SEC-05 accepts: Run with permission gets the value only by default worker input; it is not in environment, arguments, database, track or records', { skip, timeout: 240_000 }, async () => {
  const source = [
    'import hashlib, os, sys',
    'def main(parameters, secrets):',
    '    valor = secrets["f1-token"]',
    '    ambiente = open("/proc/self/environ", "rb").read().decode("utf-8", "replace")',
    '    argumentos = " ".join(sys.argv)',
    '    return {"tamanho": len(valor), "sha256": hashlib.sha256(valor.encode()).hexdigest(), "no_ambiente": valor in ambiente, "nos_argumentos": valor in argumentos, "chaves": sorted(secrets.keys())}',
    '',
  ].join('\n');
  const definition = await w.fn('usa-segredo', source, { secrets: [ref] });
  const before = { capability: await auditRows('secret.capability', 'allowed'), resolve: await auditRows('secret.resolve', 'allowed') };
  const runId = await w.submit(definition);
  const done = await w.finished(runId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.failure));
  const out = ex.results.get(done.attempts[0]!.attempt_id)!.value as Record<string, unknown>;
  assert.deepEqual([out.tamanho, out.sha256, out.no_ambiente, out.nos_argumentos, out.chaves], [value.length, createHash('sha256').update(value).digest('hex'), false, false, ['f1-token']]);
  // The capacity was issued and solved once for the attempt; the trail has both events and no value.
  assert.equal(await auditRows('secret.capability', 'allowed'), before.capability + 1);
  assert.equal(await auditRows('secret.resolve', 'allowed'), before.resolve + 1);
  const where = (table: string, column: string) => t.db.admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1 AND ${column}::text LIKE $2`, [w.tenant, `%${value}%`]);
  for (const [table, column] of [['fundacao.runs', 'spec'], ['fundacao.runs', 'receipt'], ['fundacao.audit', 'payload_digest'], ['fundacao.outbox', 'payload'], ['fundacao.artifacts', 'manifest']] as const) {
    assert.equal((await where(table, column)).rows[0]!.n, 0, `${table}.${column}: the value of the secret cannot be in the database in clear`);
  }
  const cipher = await t.db.admin.query<{ ciphertext: Buffer }>('SELECT ciphertext FROM fundacao.secrets WHERE tenant_id = $1 AND secret_id = $2', [w.tenant, ref.id]);
  assert.ok(!cipher.rows[0]!.ciphertext.includes(Buffer.from(value)), 'the value is encrypted at rest');
  // Nothing left: the container was removed (nothing from "worker reused") and the value is not in the API, database or dispatcher records.
  assert.deepEqual((await managedContainers()).filter(c => c.worker === ex.workerId), []);
  for (const service of ['api', 'postgres']) assert.ok(!(await containerLogs(serviceContainer(service))).includes(value), `${service}: value in the record`);
  assert.ok(!JSON.stringify(ex.events).includes(value));
});

test('F1-SEC-05 refusal to admit: same SecretRef in another tenant, secret without permission of use and revoked secret do not generate run', { skip, timeout: 240_000 }, async () => {
  // Another tenant with the same definition and the same SecretRef: it does not exist there (422), so nothing is born.
  const other = await execWorld(t, 'sec05-outro');
  const foreign = await other.fn('usa-segredo', 'def main(p, s):\n    return {"x": s["f1-token"]}\n', { secrets: [ref] });
  const beforeOther = await runCount(other.tenant);
  assertProblem(await t.api.post('/v1/runs', { token: other.token, body: { definition: foreign, runtime: other.engine.runtime, inputs: [], parameters: {}, budget: { cpuMillis: 1000, memoryBytes: 67_108_864, timeoutSeconds: 10, inputBytes: 65_536, outputBytes: 0, egressHosts: [], maxCalls: 0 } }, headers: { 'idempotency-key': `f1-cross-${randomBytes(4).toString('hex')}` } }), 422, 'capability_unsupported');
  assert.equal(await runCount(other.tenant), beforeOther);

  // In this tenant: the secret exists, but the group cannot use it (without rule `use`): 403, without run.
  const denied = await w.fn('usa-restrito', 'def main(p, s):\n    return {"x": s["f1-restrito"]}\n', { secrets: [restricted] });
  const before = await runCount();
  const body = { definition: denied, runtime: w.engine.runtime, inputs: [], parameters: {}, budget: { cpuMillis: 1000, memoryBytes: 67_108_864, timeoutSeconds: 10, inputBytes: 65_536, outputBytes: 0, egressHosts: [], maxCalls: 0 } };
  assertProblem(await t.api.post('/v1/runs', { token: w.token, body, headers: { 'idempotency-key': `f1-sem-uso-${randomBytes(4).toString('hex')}` } }), 403, 'forbidden');
  assert.equal(await runCount(), before);

  // Repealed: the review ceases to exist for admission (422) and no future resolution of delivery.
  const temporary: SecretRef = { provider: 'local', id: 'f1-revogado', revision: '1' };
  const context = { actor: t.installer(w.tenant), requestId: 'f1-sec05-revoga' };
  await t.db.app.withTenant(w.tenant, async session => { await ex.secrets.put(session, context, { workspaceId: WS1, id: temporary.id, revision: temporary.revision, value: `${value}-tmp` }); });
  await t.rule(w.tenant, WS1, { policyId: 'readers-use-revogado', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'secret', id: temporary.id }, operations: ['use'] });
  const fn = await w.fn('usa-revogado', 'def main(p, s):\n    return {}\n', { secrets: [temporary] });
  const submit = () => t.api.post('/v1/runs', { token: w.token, body: { ...body, definition: fn }, headers: { 'idempotency-key': `f1-revogado-${randomBytes(4).toString('hex')}` } });
  assert.equal((await submit()).status, 202, 'before withdrawing admission passes');
  await t.db.app.withTenant(w.tenant, async session => { assert.equal(await ex.secrets.revoke(session, context, WS1, temporary), true); });
  assertProblem(await submit(), 422, 'capability_unsupported');
});

test('F1-SEC-05 short capacity attached to the attempt: another run, adulterated, expired, another tenant, closed attempt, secret revoked and without key are denied and audited without value', { skip, timeout: 300_000 }, async () => {
  const source = 'import time\ndef main(p, s):\n    time.sleep(20)\n    return {"ok": s["f1-token"] == s["f1-token"]}\n';
  const definition = await w.fn('longa-segredo', source, { secrets: [ref] });
  const runId = await w.submit(definition);
  const running = await until(async () => (await w.state(runId)).attempts.find(attempt => attempt.state === 'running'), 60_000, 300);
  const ids = { runId, attemptId: running.attempt_id, fencingToken: running.fencing_token };
  const dispatcher = principalOf(w.tenant, WS1, 'svc-dispatcher', 'service');
  const vault = vaultKey();
  const open = createSecrets({ keyring: keyringFromEnv({ DATACUBE_SECRET_KEY: vault }) });
  const inTenant = <T>(fn: (session: Parameters<Parameters<typeof t.db.app.withTenant>[1]>[0]) => Promise<T>) => t.db.app.withTenant(w.tenant, fn);

  // Positive control: the broker emits the ability for the living attempt and she solves the LISTADO secret in spec.
  const issued = await inTenant(session => open.issue(session, dispatcher, 'f1-sec05-issue', ids));
  assert.ok(issued.granted, 'the living attempt receives the ability to');
  if (!issued.granted) return;
  const token = issued.token;
  const good = await inTenant(session => open.resolve(session, dispatcher, 'f1-sec05-ok', token, ref));
  assert.ok(good.granted && good.value.toString('utf8') === value, 'Solve the Secret Listed');

  const deniedBefore = await auditRows('secret.resolve', 'denied');
  const expect = async (what: string, result: Promise<{ granted: boolean; reason?: string }>, reason: string) => {
    const got = await result;
    assert.equal(got.granted, false, `${what}: should be denied`);
    assert.equal(got.reason, reason, what);
  };
  // 1. The same token asking for a secret that run NOT lists (another SecretRef of the same tenant): "false caller" / ample resource grant.
  await expect('segredo fora do spec do run', inTenant(session => open.resolve(session, dispatcher, 'f1-sec05-1', token, restricted)), 'not_listed');
  // 2. Ability tampered with.
  await expect('capacidade adulterada', inTenant(session => open.resolve(session, dispatcher, 'f1-sec05-2', `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`, ref)), 'bad_token');
  await expect('capacidade que não é capacidade', inTenant(session => open.resolve(session, dispatcher, 'f1-sec05-3', 'lixo', ref)), 'bad_token');
  // 3. Win: the vault clock walks 10 minutes.
  const later = createSecrets({ keyring: keyringFromEnv({ DATACUBE_SECRET_KEY: vault }), now: () => new Date(Date.now() + 10 * 60_000) });
  await expect('capacidade vencida', inTenant(session => later.resolve(session, dispatcher, 'f1-sec05-4', token, ref)), 'expired');
  // 4. Another tenant: the ability of Tenant A in a tenant B transaction.
  const mini = await t.mini('sec05-b');
  await expect('outro tenant', t.db.app.withTenant(mini.tenant, session => open.resolve(session, principalOf(mini.tenant, WS1, 'svc-dispatcher', 'service'), 'f1-sec05-5', token, ref)), 'wrong_tenant');
  // 5. Without a key to the vault: nothing is issued or solved (closed failure), and the cause is lack of key, not just any negative.
  const closed = createSecrets({ keyring: null });
  assert.equal(closed.isOpen, false);
  await expect('cofre fechado (emissão)', inTenant(session => closed.issue(session, dispatcher, 'f1-sec05-6', ids)), 'no_key');
  await expect('cofre fechado (resolução)', inTenant(session => closed.resolve(session, dispatcher, 'f1-sec05-7', token, ref)), 'no_key');
  await assert.rejects(inTenant(session => closed.put(session, { actor: t.installer(w.tenant), requestId: 'x' }, { workspaceId: WS1, id: 'x1', revision: '1', value: 'y' })), /cofre de segredos fechado/);
  // 6. Attempted that is not the current: another fencing.
  await expect('fencing que não é o vigente', inTenant(session => open.issue(session, dispatcher, 'f1-sec05-8', { ...ids, fencingToken: ids.fencingToken + 1 })), 'stale_attempt');
  // Each negative was audited (without value): 5 resolutions denied here (1, 2, 3, 4, 5-resolution).
  assert.ok((await auditRows('secret.resolve', 'denied')) >= deniedBefore + 5, 'the resolution negatives are on the trail');
  const leaked = await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id = $1 AND operation LIKE 'secret.%' AND payload_digest::text LIKE $2", [w.tenant, `%${value}%`]);
  assert.equal(leaked.rows[0]!.n, 0);

  // 7. Ended attempt: after the run is over, the same capacity no longer solves.
  const done = await w.finished(runId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.failure));
  await expect('tentativa encerrada', inTenant(session => open.resolve(session, dispatcher, 'f1-sec05-9', token, ref)), 'stale_attempt');
  // 8. Repeal of the secret: the review revoked is not delivered to a capacity that would be valid.
  const context = { actor: t.installer(w.tenant), requestId: 'f1-sec05-revoga-2' };
  await inTenant(session => ex.secrets.revoke(session, context, WS1, ref));
  assert.equal(await inTenant(session => open.lookup(session, WS1, ref)), null, 'admission no longer sees the review revoked');
});
