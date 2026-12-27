// DAT-248 round 2 (R2B), SET-33 Auto-scope tokens, as in the reference: the token of more than 30 days is born with full access, the server
// notes what it uses for 30 days and then reduces the scopes to what was used, once and audited. Disposable PostgreSQL and test IdP.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { grantMembership } from '@datacube/identity';
import { buildWorld, A, WS1, installer } from './world.ts';
import type { World } from './world.ts';

let w: World, human: string;
const families = ['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao'];
const all = families.map(family => ({ family, access: 'write' }));
const DAY = 86_400_000;
let keys = 0;
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, token: string, payload?: unknown, headers: Record<string, string> = {}) =>
  w.fastify.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...(method === 'GET' ? {} : { 'idempotency-key': `k-${++keys}` }), ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
const create = (body: Record<string, unknown>) => call('POST', '/v1/access-tokens', human, { name: 'Integração', expiresAt: new Date(Date.now() + 60 * DAY).toISOString(), scopes: all, ...body });
const row = async (id: string) => (await w.testDb.admin.query('SELECT scopes, observed_scopes, autoscope_until, autoscope_applied_at, revision FROM aplicacoes.credentials WHERE credential_id=$1', [id])).rows[0];
const endObservation = (id: string) => w.testDb.admin.query("UPDATE aplicacoes.credentials SET autoscope_until=clock_timestamp()-interval '1 second' WHERE credential_id=$1", [id]);
const listed = async (id: string) => (await call('GET', '/v1/access-tokens', human)).json().items.find((t: any) => t.id === id);

before(async () => {
  w = await buildWorld(); human = await w.token();
  await w.app.withTenant(A, s => grantMembership(s, { actor: installer(A), requestId: 'setup' }, { workspaceId: WS1, subjectId: 'admin', subjectKind: 'human', groups: ['admin'] }));
});
after(async () => { if (w) { assert.deepEqual(w.unexpected, []); await w.close(); } });

test('SET-33: auto-scope for more than 30 days only and starting from total access', async () => {
  const short = await create({ autoscope: true, expiresAt: new Date(Date.now() + 7 * DAY).toISOString() });
  assert.equal(short.statusCode, 400, short.body);
  assert.equal(short.json().message, 'Auto-scope applies only to tokens with a lifetime longer than 30 days.');
  const partial = await create({ autoscope: true, scopes: [{ family: 'dados', access: 'read' }] });
  assert.equal(partial.statusCode, 400, partial.body);
  assert.equal(partial.json().message, 'An auto-scoped token starts with access to all APIs.');
  assert.equal((await create({ autoscope: 'yes' })).statusCode, 400);
  // Without auto-scope, nothing changes: the token gets the chosen scopes and is not observed.
  const plain = await create({});
  assert.equal(plain.statusCode, 201, plain.body);
  assert.equal(plain.json().token.autoscope, null);
  assert.equal((await call('GET', '/v1/session', plain.json().secret)).statusCode, 200);
  assert.deepEqual((await row(plain.json().token.id)).observed_scopes, []);
});

test('SET-33: observes the use for 30 days, reduces to what was used once, audits and refuses the rest', async () => {
  const created = await create({ autoscope: true });
  assert.equal(created.statusCode, 201, created.body);
  const { token, secret } = created.json();
  assert.equal(token.scopes.length, 8);
  assert.equal(token.autoscope.appliedAt, null);
  const ends = Date.parse(token.autoscope.observationEndsAt) - Date.parse(token.createdAt);
  assert.ok(Math.abs(ends - 30 * DAY) < 60_000, String(ends));
  // During observation, you have full access; each family used (reading or writing) is noted once.
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 200);
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 200);
  assert.equal((await call('POST', '/v1/objects:query', secret, {})).statusCode, 400);
  // Border that the token never crosses (issue token) does not enter the observation.
  assert.equal((await call('POST', '/v1/access-tokens', secret, {})).statusCode, 403);
  const observing = await row(token.id);
  assert.deepEqual(observing.observed_scopes, [{ family: 'fundacao', access: 'read' }, { family: 'ontologia', access: 'read' }]);
  assert.equal(observing.autoscope_applied_at, null);

  await endObservation(token.id);
  // The owner list already shows the reduction (applied once, with new revision and audit).
  const applied = await listed(token.id);
  assert.deepEqual(applied.scopes, [{ family: 'fundacao', access: 'read' }, { family: 'ontologia', access: 'read' }]);
  assert.ok(applied.autoscope.appliedAt);
  assert.equal(applied.revision, 2);
  const audits = await w.testDb.admin.query("SELECT payload_digest FROM fundacao.audit WHERE operation='developer.credential.autoscope' AND resource_id=$1", [token.id]);
  assert.equal(audits.rowCount, 1);
  // What was used continues; the rest is refused, as a token with chosen scopes.
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 200);
  assert.equal((await call('POST', '/v1/objects:query', secret, {})).statusCode, 400);
  assert.equal((await call('POST', '/v1/apps', secret, { kind: 'dashboard', title: 'Fora do uso', widgets: [] })).statusCode, 403);
  assert.equal((await call('GET', '/v1/catalogs', secret)).statusCode, 403);
  // It does not run again: no new application, no new observation.
  assert.equal((await listed(token.id)).revision, 2);
  assert.deepEqual((await row(token.id)).observed_scopes, observing.observed_scopes);
});

test('SET-33: token without use in observation is without scope; the reduction is already valid in the following request', async () => {
  const { token, secret } = (await create({ autoscope: true })).json();
  await endObservation(token.id);
  // The first request after the deadline applies the reduction: without use, no scope, and the request itself is refused.
  assert.equal((await call('GET', '/v1/session', secret)).statusCode, 403);
  const stored = await row(token.id);
  assert.deepEqual(stored.scopes, []);
  assert.ok(stored.autoscope_applied_at);
  assert.deepEqual((await listed(token.id)).scopes, []);
  // Repealed token is not reduced afterwards (it remains as it was when it was revoked).
  const other = (await create({ autoscope: true })).json();
  const revoked = await call('DELETE', `/v1/access-tokens/${other.token.id}`, human, undefined, { 'if-match': other.token.etag });
  assert.equal(revoked.statusCode, 200, revoked.body);
  await endObservation(other.token.id);
  await listed(other.token.id);
  assert.equal((await row(other.token.id)).autoscope_applied_at, null);
});
