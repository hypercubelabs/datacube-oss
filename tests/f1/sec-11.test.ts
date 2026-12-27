// F1-SEC-11 · audit trail and telemetry: correlated and minimal, without secret, and audit failure prevents protected writing.
// Accepts: the authorized operator reads an audit event correlated with request id, only the content digest.
// Refusal: Sentinels in password, header, query, path and body do not appear in logs or traces; audit of nonexistent resource and prohibited resource are
// indistinguishable; without rule no audit or backup is read; Without being able to record the track writing doesn't happen.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { isValid } from '../../platform/contracts-ts/src/index.ts';
import { assertProblem, shape } from './support/http.ts';
import { containerLogs, hasDocker, readTraces, serviceContainer } from './support/docker.ts';
import { wait } from './support/config.ts';
import { Tools, WS1, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

const sentinel = (): string => `SENT-F1-${randomBytes(8).toString('hex')}`;
const noDocker = (): string | false => (hasDocker() && t.cfg.storage === 'real' ? false : 'precisa do socket do Docker da instalação real (gate f1)');

test('F1-SEC-11 accepts: the authorized operator reads an event correlated by request id, only with content digest and without session identity', async () => {
  const requestId = `req-f1-sec11-${randomBytes(4).toString('hex')}`;
  const read = await t.api.get(`/v1/results/${f.sales.resultId}`, { token: t.token('ana', f.tenantA), headers: { 'x-request-id': requestId } });
  assert.equal(read.status, 200, read.raw);
  assert.equal(read.headers['x-request-id'], requestId);
  const row = (await t.db.admin.query<{ audit_id: string }>("SELECT audit_id FROM fundacao.audit WHERE tenant_id = $1 AND request_id = $2 AND operation = 'catalog.result.read' ORDER BY occurred_at DESC LIMIT 1", [f.tenantA, requestId])).rows[0];
  assert.ok(row, 'the reading was audited with request id');
  const event = await t.api.get(`/v1/audit/${row.audit_id}`, { token: t.token('carol', f.tenantA) });
  assert.equal(event.status, 200, event.raw);
  assert.ok(isValid('AuditEvent', event.body), event.raw);
  assert.equal(event.body.correlation.requestId, requestId);
  assert.match(event.body.payloadDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(event.body.principal.subjectId, 'ana');
  assert.ok(!('payload' in event.body) && !event.raw.includes('regiao'), 'content digest only, never content');
  assert.equal(event.headers.etag, `"${row.audit_id}"`);
});

test('F1-SEC-11 refusal: no rule reads no audit or backup; no and forbidden resource responds equal', async () => {
  const mine = (await t.db.admin.query<{ audit_id: string }>("SELECT audit_id FROM fundacao.audit WHERE tenant_id = $1 LIMIT 1", [f.tenantA])).rows[0]!.audit_id;
  const other = (await t.db.admin.query<{ audit_id: string }>("SELECT audit_id FROM fundacao.audit WHERE tenant_id = $1 LIMIT 1", [f.tenantB])).rows[0]!.audit_id;
  const missing = randomUUID();
  const bob = t.token('bob', f.tenantA);
  // bob does not have the audit reading rule: the same 403 for the event that exists and for what does not exist.
  const denied = shape(assertProblem(await t.api.get(`/v1/audit/${mine}`, { token: bob }), 403, 'forbidden'));
  assert.deepEqual(shape(assertProblem(await t.api.get(`/v1/audit/${missing}`, { token: bob }), 403, 'forbidden')), denied);
  // carol can read audit: the event of the other tenant and the nonexistent are the same 404.
  const carol = t.token('carol', f.tenantA);
  const absent = shape(assertProblem(await t.api.get(`/v1/audit/${missing}`, { token: carol }), 404, 'not_found'));
  assert.deepEqual(shape(assertProblem(await t.api.get(`/v1/audit/${other}`, { token: carol }), 404, 'not_found')), absent);
  assert.equal((await t.api.get(`/v1/audit/${mine}`, { token: carol })).status, 200);
  // Backup and restoration plan: without the operating rule, nothing (404 while the route does not exist; 403/404 when backup enters).
  for (const path of ['/v1/backups/f1-nao-existe', '/v1/restore-plans/f1-nao-existe']) {
    const reply = await t.api.get(path, { token: bob });
    assert.ok([403, 404].includes(reply.status), `${path} respondeu ${reply.status}`);
    assert.ok(reply.status === 403 || reply.status === 404);
  }
});

test('F1-SEC-11 refuses: failure to record the track prevents protected writing (503, nothing recorded) and, returning to the track, the same writing passes', async () => {
  const mine = await t.mini('sec11-trilha');
  const admin = t.token('admin-humano', mine.tenant, WS1);
  await t.grant(mine.tenant, WS1, 'admin-humano', 'human', ['admins']);
  const countAssets = async (): Promise<number> => Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.assets WHERE tenant_id = $1', [mine.tenant])).rows[0]!.n);
  const create = (key: string) => t.api.post('/v1/assets', { token: admin, body: { parent: null, kind: 'dataset', name: `Trilha ${key}`, classification: 'internal' }, headers: { 'idempotency-key': key } });
  const before = await countAssets();
  const name = `f1_bloqueio_${randomBytes(3).toString('hex')}`;
  // Surgical trigger: only the trail of this test tenant fails. Always removed at the end.
  await t.db.admin.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'f1: trilha indisponivel'; END $$`);
  await t.db.admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON fundacao.audit FOR EACH ROW WHEN (NEW.tenant_id = '${mine.tenant}') EXECUTE FUNCTION public.${name}()`);
  try {
    assertProblem(await create(`f1-trilha-${randomUUID()}`), 503, 'dependency_unavailable');
    assert.equal(await countAssets(), before, 'No trail, no writing');
  } finally {
    await t.db.admin.query(`DROP TRIGGER IF EXISTS ${name} ON fundacao.audit`);
    await t.db.admin.query(`DROP FUNCTION IF EXISTS public.${name}()`);
  }
  const ok = await create(`f1-trilha-${randomUUID()}`);
  assert.equal(ok.status, 201, ok.raw);
  assert.equal(await countAssets(), before + 1);
});

test('F1-SEC-11 refusal: sentries in header, path, query and body (and what the search receives) do not appear in logs or in traces of the installation', { skip: noDocker() }, async () => {
  const [s1, s2, s3, s4, s5, s6, s7] = [sentinel(), sentinel(), sentinel(), sentinel(), sentinel(), sentinel(), sentinel()];
  const marker = `req-f1-sec11-${randomBytes(4).toString('hex')}`;
  for (let i = 1; i <= 3; i += 1) {
    await t.api.post(`/v1/audit/00000000-0000-4000-8000-000000000000?token=${s1}&page=2`, {
      body: { password: s1, profile: { apiKey: s2 } }, headers: { authorization: `Bearer ${s2}`, cookie: `sid=${s3}`, 'x-api-key': s4, 'x-request-id': `${marker}-${i}` },
    });
  }
  // Path and query with secret, in known route and unknown; and a authenticated search whose text is a secret (go to SQL as parameter).
  await t.api.get(`/v1/audit/${s5}?code=${s6}&key=${s7}`, { headers: { 'x-request-id': `${marker}-path` } });
  await t.api.get(`/reset/${s5}?otp=${s6}`);
  await t.api.get(`/v1/search?q=${s7}`, { token: t.token('ana', f.tenantA), headers: { 'x-request-id': `${marker}-busca` } });
  // Lot of SDK (2s) + lot of collector (2s) + slack.
  await wait(10_000);
  const logs = (await Promise.all(['api', 'gateway', 'postgres', 'otel-collector'].map(service => containerLogs(serviceContainer(service))))).join('\n');
  const traces = readTraces();
  // Positive controls: Channels carry data (the request id and the route template), only without the secrets.
  assert.ok(logs.includes(marker), 'the records have request id (the channel works)');
  if (traces !== null) {
    assert.ok(traces.includes('GET /v1/search') || traces.includes('/v1/search'), 'the strokes have the route template (the channel works)');
    assert.ok(traces.includes('url.query_names'), 'the traces bring the NOMES of the parameters');
  }
  for (const secret of [s1, s2, s3, s4, s5, s6, s7]) {
    assert.ok(!logs.includes(secret), `sentry leaked to a record: ${secret}`);
    if (traces !== null) assert.ok(!traces.includes(secret), `sentry leaked to a trace: ${secret}`);
  }
});
