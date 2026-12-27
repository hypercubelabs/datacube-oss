// F1-SEC-10 · authentication, scopes and isolation of internal routes in the actual installation.
// Accept: correct token of issuer and audience, with sufficient scope and policy, reads the domain; the authorized service account uses the internal endpoint.
// Refusal: scope without policy, policy without scope, user (or service without internal scope) in /internal/, and gateway that never delivers /v1/internal/* to
// the outside world. OAuth, SDK and webhook are closed in F1 (see sdk-fechado in sec-10-sdk.test.ts).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '../../platform/contracts-ts/src/index.ts';
import { assertProblem } from './support/http.ts';
import { Tools, WS1, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

let t: Tools;
let f: Fixture;
before(() => { t = Tools.open(); f = loadFixture(); });
after(async () => { await t.close(); });

const check = (id: string, extra: Record<string, unknown> = {}) => ({ resource: { tenantId: f.tenantA, workspaceId: WS1, kind: 'dataset', id, version: 'current' }, operation: 'read', purpose: 'analysis', ...extra });
const separateGateway = (): boolean => t.cfg.api !== t.cfg.apiInternal;

test('F1-SEC-10 accepts: correct token of issuer and audience, with sufficient scope and policy, reads the domain', async () => {
  const reply = await t.api.get(`/v1/results/${f.sales.resultId}`, { token: t.token('ana', f.tenantA) });
  assert.equal(reply.status, 200, reply.raw);
});

test('F1-SEC-10 refusal: scope without politics is "does not exist" and policy without scope is 403, without content', async () => {
  // Reading scope, but no rule: the same 404 of a nonexistent id.
  assertProblem(await t.api.get(`/v1/results/${f.sales.resultId}`, { token: t.token('bob', f.tenantA) }), 404, 'not_found');
  // Ana's rule of reading, but the token does not bring the scope: 403 before any data.
  for (const scope of [null, 'datacube.other', 'datacube.internal']) {
    const reply = await t.api.get(`/v1/results/${f.sales.resultId}`, { token: t.token('ana', f.tenantA, WS1, { scope }) });
    assertProblem(reply, 403, 'forbidden');
    assert.ok(!reply.raw.includes('regiao'));
  }
});

test('F1-SEC-10 refusal: user (and service without internal scope) in /internal/ is 403; user token with internal scope as well', async () => {
  const body = check(f.sales.id);
  const attempts: Array<[string, string]> = [
    ['usuário com escopo de leitura', t.token('ana', f.tenantA)],
    ['usuário com o escopo interno', t.token('ana', f.tenantA, WS1, { scope: 'datacube.internal' })],
    ['serviço só com escopo de leitura', t.token('svc-gateway', f.tenantA, WS1, { scope: 'datacube.read' })],
    ['serviço sem membership no tenant', t.serviceToken('svc-gateway', f.tenantB)],
  ];
  for (const [what, token] of attempts) {
    const reply = await t.internalApi.post('/v1/internal/policy/check', { token, body });
    assertProblem(reply, 403, 'forbidden');
    assert.ok(!reply.raw.includes('allowedColumns'), `${what}: no decision leaked`);
  }
  assertProblem(await t.internalApi.post('/v1/internal/policy/check', { body }), 401, 'unauthenticated');
});

test('F1-SEC-10 accepts: the authorized service account uses the internal endpoint and receives the contract decision; another tenant\'s appeal is 403', async () => {
  const token = t.serviceToken('svc-gateway', f.tenantA);
  const decided = await t.internalApi.post('/v1/internal/policy/check', { token, body: check(f.sales.id) });
  assert.equal(decided.status, 200, decided.raw);
  assert.ok(isValid('PolicyDecision', decided.body), decided.raw);
  assert.deepEqual([decided.body.allow, decided.body.allowedColumns], [true, ['regiao']]);
  const denied = await t.internalApi.post('/v1/internal/policy/check', { token, body: check(f.secret.id, { operation: 'write' }) });
  assert.equal(denied.status, 200);
  assert.deepEqual([denied.body.allow, denied.body.reason, denied.body.allowedColumns], [false, 'default_deny', []]);
  const foreign = await t.internalApi.post('/v1/internal/policy/check', { token, body: { ...check(f.sales.id), resource: { tenantId: f.tenantB, workspaceId: WS1, kind: 'dataset', id: f.tenantBSales.id, version: 'current' } } });
  assertProblem(foreign, 403, 'forbidden');
  // The body is just PolicyCheck: a principal in the body is not accepted.
  assertProblem(await t.internalApi.post('/v1/internal/policy/check', { token, body: { ...check(f.sales.id), principal: { subjectId: 'carol' } } }), 400, 'invalid_schema');
});

test('F1-SEC-10 isolation: the gateway never delivers /v1/internal/* (404 of nginx itself), nor with the path disguised', { skip: !separateGateway() && 'ensaio local sem o gateway nginx' }, async () => {
  const token = t.serviceToken('svc-gateway', f.tenantA);
  for (const path of ['/v1/internal/policy/check', '/v1/internal', '//v1//internal/x', '/v1/%69nternal/x', '/v1/./internal/x', '/v1/public/../internal/x']) {
    const response = await fetch(`${t.cfg.api}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(check(f.sales.id)), redirect: 'manual' });
    const text = await response.text();
    assert.equal(response.status, 404, `${path} -> ${response.status}`);
    // 404 of nginx (HTML or text), never the API's JSON Problem: API has not been consulted.
    assert.ok(!/"type"|problem\+json/.test(text) && !(response.headers.get('content-type') ?? '').includes('problem'), `${path}: API responded`);
  }
});
