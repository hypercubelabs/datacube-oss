import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createTestDb, digestA, digestB } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { isValid } from '@datacube/contracts-ts';
import type { PolicyCheck, Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decide, decideAndAudit, shareDecisions, decideSnapshotWrite, ensureOwnerRead, ensureOwnerTypeRead, ownerReadPolicyId, ownerTypeReadPolicyId, policyVersionOf, publishPolicy } from '../../src/index.ts';
import type { PolicyRuleInput } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws';
let db: TestDb;
let app: Database;

const principal = (overrides: Partial<Principal> = {}): Principal => ({ tenantId: A, workspaceId: WS, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), ...overrides });
const identity = (p: Principal = principal(), delegate: ResolvedIdentity['delegate'] = null): ResolvedIdentity => ({ principal: p, delegate, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const check = (kind = 'dataset', id = 'ds-1', operation = 'read', purpose = 'analysis'): PolicyCheck => ({ resource: { tenantId: A, workspaceId: WS, kind, id, version: 'v1' }, operation, purpose });
const installer = (tenant = A) => ({ actor: principal({ tenantId: tenant, subjectId: 'system-installer', subjectKind: 'service', groups: [] }), requestId: 'seed' });
const publish = (rule: Partial<PolicyRuleInput> & Pick<PolicyRuleInput, 'policyId' | 'subject'>, tenant = A) =>
  app.withTenant(tenant, s => publishPolicy(s, installer(tenant), { workspaceId: WS, resource: { kind: 'dataset' }, operations: ['read'], ...rule }));
const versionKey = randomBytes(32);
const run = (id: ResolvedIdentity, c: PolicyCheck, tenant = A) => app.withTenant(tenant, s => decide(s, id, c, { versionKey }));

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

const versionPattern = /^pv[a-f0-9]{16}$/;

test('no rule: deny by default, valid decision with opaque version', async () => {
  const decision = await run(identity(), check());
  assert.ok(isValid('PolicyDecision', decision));
  assert.deepEqual([decision.allow, decision.reason, decision.allowedColumns, decision.rowFilterDigest, decision.obligations], [false, 'default_deny', [], null, ['audit']]);
  assert.match(decision.policyVersion, versionPattern);
});

test('rules of the subject and group add columns; the version of the policy changes to each publication and does not reveal the count', async () => {
  const empty = (await run(identity(), check())).policyVersion;
  await publish({ policyId: 'ana-cols', subject: { kind: 'human', id: 'ana' }, allowedColumns: ['b', 'a'] });
  const one = (await run(identity(), check())).policyVersion;
  await publish({ policyId: 'group-cols', subject: { kind: 'group', id: 'analysts' }, allowedColumns: ['c', 'a'] });
  const decision = await run(identity(), check());
  assert.deepEqual([decision.allow, decision.allowedColumns], [true, ['a', 'b', 'c']]);
  assert.equal(new Set([empty, one, decision.policyVersion]).size, 3);
  for (const version of [empty, one, decision.policyVersion]) assert.match(version, versionPattern);
  // Who's not ana or group gets nothing.
  const other = await run(identity(principal({ subjectId: 'bob', groups: [] })), check());
  assert.deepEqual([other.allow, other.reason], [false, 'default_deny']);
  // Human and service with the same identifier are not confused: the rule is of the human ana.
  const service = await run(identity(principal({ subjectKind: 'service', groups: [] })), check());
  assert.equal(service.allow, false);
});

test('rule for a specific id is not valid for another; rule without id is valid for all of the type', async () => {
  await publish({ policyId: 'one-id', subject: { kind: 'human', id: 'dina' }, resource: { kind: 'table', id: 't-1' } });
  const dina = identity(principal({ subjectId: 'dina', groups: [] }));
  const granted = await run(dina, check('table', 't-1'));
  // Rule without columns: grants the resource, but empty allowedColumns means NENHUMA column (closed failure), never "all".
  assert.deepEqual([granted.allow, granted.allowedColumns], [true, []]);
  assert.equal((await run(dina, check('table', 't-2'))).allow, false);
  await publish({ policyId: 'all-ids', subject: { kind: 'human', id: 'dina' }, resource: { kind: 'table' } });
  assert.equal((await run(dina, check('table', 't-2'))).allow, true);
});

test('validity: the end of the rule limits the decision, the session as well; expired rule gives expired', async () => {
  const dina = identity(principal({ subjectId: 'dina', groups: [], sessionExpiresAt: new Date(Date.now() + 5_000).toISOString() }));
  await publish({ policyId: 'short', subject: { kind: 'human', id: 'dina' }, resource: { kind: 'doc' } });
  const bySession = await run(dina, check('doc', 'd1'));
  assert.ok(Date.parse(bySession.expiresAt) <= Date.parse(dina.principal.sessionExpiresAt));
  const ends = new Date(Date.now() + 2_000);
  await publish({ policyId: 'short', subject: { kind: 'human', id: 'dina' }, resource: { kind: 'doc' }, expiresAt: ends });
  const byRule = await run(dina, check('doc', 'd1'));
  assert.ok(Date.parse(byRule.expiresAt) <= ends.getTime());
  await publish({ policyId: 'short', subject: { kind: 'human', id: 'dina' }, resource: { kind: 'doc' }, expiresAt: new Date('2001-01-01T00:00:00Z') });
  const expired = await run(dina, check('doc', 'd1'));
  assert.deepEqual([expired.allow, expired.reason], [false, 'expired']);
  // The old version still exists in the table, but only the last version is valid.
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.policies WHERE policy_id = 'short'")).rows[0].n, 3);
});

test('the decision expires in ttlSeconds (standard 30 s) and ttl out of 1.300 is refused', async () => {
  const id = identity();
  const quick = await app.withTenant(A, s => decide(s, id, check(), { versionKey, ttlSeconds: 1 }));
  assert.ok(Date.parse(quick.expiresAt) - Date.parse(quick.evaluatedAt) <= 1000);
  for (const ttlSeconds of [0, 301, 1.5, Number.NaN]) await assert.rejects(app.withTenant(A, s => decide(s, id, check(), { versionKey, ttlSeconds })), RangeError);
  const fixed = new Date('2030-01-01T00:00:00Z');
  const clocked = await app.withTenant(A, s => decide(s, identity(principal({ sessionExpiresAt: '2030-01-01T01:00:00.000Z' })), check(), { versionKey, now: () => fixed }));
  assert.equal(clocked.evaluatedAt, fixed.toISOString());
  assert.equal(clocked.expiresAt, '2030-01-01T00:00:30.000Z');
});

test('another tenant never lends rule: B session to A main is error; other scope resource denies', async () => {
  await publish({ policyId: 'so-b', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'secret' } }, B);
  await assert.rejects(run(identity(), check('secret', 's1'), B), RangeError);
  assert.equal((await run(identity(), check('secret', 's1'), A)).allow, false);
  // Ana has a rule for 'secret' in B, but the declared appeal of B, asked by A, denies without consulting.
  const foreign: PolicyCheck = { ...check('secret', 's1'), resource: { tenantId: B, workspaceId: WS, kind: 'secret', id: 's1', version: 'v1' } };
  assert.equal((await run(identity(), foreign, A)).allow, false);
  const otherWorkspace: PolicyCheck = { ...check('doc', 'd1'), resource: { tenantId: A, workspaceId: 'ws-outro', kind: 'doc', id: 'd1', version: 'v1' } };
  await publish({ policyId: 'any-doc', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'doc' } });
  assert.equal((await run(identity(), otherWorkspace, A)).allow, false);
});

test('delegation: column intersection, single filter and denial when one side denies', async () => {
  const worker = { subjectId: 'svc-w', groups: [] as string[] };
  const withDelegate = identity(principal({ delegatedSubjectId: 'svc-w' }), worker);
  await publish({ policyId: 'ana-x', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'rel' }, allowedColumns: ['a', 'b'] });
  // The service has no rule: the intersection denies even with ana allowed.
  assert.equal((await run(withDelegate, check('rel', 'r1'))).allow, false);
  await publish({ policyId: 'w-x', subject: { kind: 'service', id: 'svc-w' }, resource: { kind: 'rel' }, allowedColumns: ['b', 'c'] });
  const both = await run(withDelegate, check('rel', 'r1'));
  assert.deepEqual([both.allow, both.allowedColumns], [true, ['b']]);
  // A one-sided line filter is worth it.
  await publish({ policyId: 'w-x', subject: { kind: 'service', id: 'svc-w' }, resource: { kind: 'rel' }, allowedColumns: ['b', 'c'], rowFilterDigest: digestA });
  const filtered = await run(withDelegate, check('rel', 'r1'));
  assert.deepEqual([filtered.allow, filtered.rowFilterDigest], [true, digestA]);
  // Different filters on both sides do not match: denies.
  await publish({ policyId: 'ana-x', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'rel' }, allowedColumns: ['a', 'b'], rowFilterDigest: digestB });
  assert.equal((await run(withDelegate, check('rel', 'r1'))).allow, false);
  // Same filter on both sides: it's worth it.
  await publish({ policyId: 'ana-x', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'rel' }, allowedColumns: ['a', 'b'], rowFilterDigest: digestA });
  assert.deepEqual([(await run(withDelegate, check('rel', 'r1'))).rowFilterDigest], [digestA]);
  // Reason for denial: expired weighs more than "no rule".
  await publish({ policyId: 'w-x', subject: { kind: 'service', id: 'svc-w' }, resource: { kind: 'rel' }, expiresAt: new Date('2001-01-01T00:00:00Z') });
  assert.equal((await run(withDelegate, check('rel', 'r1'))).reason, 'expired');
});

test('decideAndAudit registers in the same transaction; no audit there is no decision', async () => {
  const before = (await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.check'")).rows[0].n;
  const { decision, audit } = await app.withTenant(A, s => decideAndAudit(s, identity(), check(), { requestId: 'req-d' }, { versionKey }));
  assert.equal(audit.policyVersion, decision.policyVersion);
  assert.equal(audit.decision, 'allowed');
  assert.equal(audit.principal.purpose, 'analysis');
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.check'")).rows[0].n, before + 1);
  await db.admin.query('REVOKE INSERT ON fundacao.audit FROM datacube_app');
  try {
    await assert.rejects(app.withTenant(A, s => decideAndAudit(s, identity(), check(), { requestId: 'req-e' }, { versionKey })));
  } finally {
    await db.admin.query('GRANT INSERT ON fundacao.audit TO datacube_app');
  }
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation = 'policy.check'")).rows[0].n, before + 1);
});

test('publish audit rule in the same transaction: if audit fails, the rule does not exist', async () => {
  const policiesBefore = (await db.admin.query('SELECT count(*)::int AS n FROM fundacao.policies')).rows[0].n;
  const versionBefore = await app.withTenant(A, s => currentPolicyVersion(s, WS, versionKey));
  await db.admin.query('REVOKE INSERT ON fundacao.audit FROM datacube_app');
  try {
    await assert.rejects(publish({ policyId: 'sem-trilha', subject: { kind: 'human', id: 'ana' } }));
  } finally {
    await db.admin.query('GRANT INSERT ON fundacao.audit TO datacube_app');
  }
  assert.equal((await db.admin.query('SELECT count(*)::int AS n FROM fundacao.policies')).rows[0].n, policiesBefore);
  assert.equal(await app.withTenant(A, s => currentPolicyVersion(s, WS, versionKey)), versionBefore);
});

test('invalid publication is refused; versions are sequential by policy_id', async () => {
  await assert.rejects(publish({ policyId: 'a b', subject: { kind: 'human', id: 'ana' } }), RangeError);
  await assert.rejects(publish({ policyId: 'sem-ops', subject: { kind: 'human', id: 'ana' }, operations: [] }), RangeError);
  const first = await publish({ policyId: 'seq', subject: { kind: 'human', id: 'ana' } });
  const second = await publish({ policyId: 'seq', subject: { kind: 'human', id: 'ana' } });
  assert.deepEqual([first.policyVersion, second.policyVersion], [1, 2]);
  // Competing publications of the same rule: one loses the race (PK) instead of doubling the version.
  const outcomes = await Promise.allSettled([publish({ policyId: 'race', subject: { kind: 'human', id: 'ana' } }), publish({ policyId: 'race', subject: { kind: 'human', id: 'ana' } })]);
  const versions = outcomes.flatMap(outcome => (outcome.status === 'fulfilled' ? [outcome.value.policyVersion] : []));
  assert.equal(new Set(versions).size, versions.length);
  assert.ok(versions.length >= 1);
});

test('the policy version is HMAC with the installation secret: you can\'t recover the count without the key', async () => {
  const { createHash } = await import('node:crypto');
  const count = (await db.admin.query("SELECT count(*)::int AS n FROM fundacao.policies WHERE tenant_id = 'tenant-a' AND workspace_id = 'ws'")).rows[0].n;
  const version = await app.withTenant(A, s => currentPolicyVersion(s, WS, versionKey));
  assert.equal(version, policyVersionOf(versionKey, A, WS, count));
  // The simple hash of the same three values (what an attacker would calculate) does not match.
  const plain = `pv${createHash('sha256').update(`${A}\n${WS}\n${count}`).digest('hex').slice(0, 16)}`;
  assert.notEqual(version, plain);
  // Another key, another version; and no small count (0 to 5000) reproduces the version with a wrong key.
  const other = randomBytes(32);
  assert.notEqual(policyVersionOf(other, A, WS, count), version);
  for (let guess = 0; guess <= 5000; guess += 1) assert.notEqual(policyVersionOf(other, A, WS, guess), version);
  assert.throws(() => policyVersionOf(randomBytes(31), A, WS, count), RangeError);
});

test('decide() reads rules and version in a single SQL statement (one snapshot), with or without delegation', async () => {
  await publish({ policyId: 'one-shot', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'oneshot' } });
  for (const delegate of [null, { subjectId: 'svc-w', groups: [] as string[] }]) {
    const statements: string[] = [];
    await app.withTenant(A, s => decide({ tenantId: s.tenantId, subject: s.subject, query: (text, values) => { statements.push(text); return s.query(text, values); } }, identity(principal(), delegate), check('oneshot', 'o1'), { versionKey }));
    // Apart from the scope of the account (set_config of app.workspace_id before and after, DAT-248 3b), rules and version come out of an instruction.
    assert.equal(statements.filter(text => !text.includes('app.workspace_id')).length, 1, JSON.stringify(delegate));
  }
  // Resource outside the scope: only counting is read, also in an instruction.
  const statements: string[] = [];
  const foreign: PolicyCheck = { ...check('oneshot', 'o1'), resource: { tenantId: B, workspaceId: WS, kind: 'oneshot', id: 'o1', version: 'v1' } };
  const out = await app.withTenant(A, s => decide({ tenantId: s.tenantId, subject: s.subject, query: (text, values) => { statements.push(text); return s.query(text, values); } }, identity(), foreign, { versionKey }));
  assert.deepEqual([out.allow, statements.filter(text => !text.includes('app.workspace_id')).length], [false, 1]);
});

test('verdict and version leave the same state: with a competing publication there is never an old decision with new version', async () => {
  const ana = identity();
  const rule = { subject: { kind: 'human' as const, id: 'ana' }, resource: { kind: 'snap' } };
  for (let i = 0; i < 60; i += 1) {
    const policyId = `snap-${i}`;
    await publish({ policyId, ...rule });
    const before = await app.withTenant(A, s => currentPolicyVersion(s, WS, versionKey));
    // In parallel: the decision and repeal of the rule (new version with validity in the past).
    const [decision] = await Promise.all([
      run(ana, check('snap', `s-${i}`)),
      publish({ policyId, ...rule, expiresAt: new Date('2000-01-01T00:00:00Z') }),
    ]);
    const after = await app.withTenant(A, s => currentPolicyVersion(s, WS, versionKey));
    // Rule granted <-> version prior to revocation; rule repealed <-> later version.
    assert.equal(decision.policyVersion, decision.allow ? before : after, `${i} iteration: allow=${decision.allow}`);
  }
});

test('read of the owner: explicit grant per column, only of the owner, only adds columns and never reopens rule revoked', async () => {
  const owner = identity(principal({ subjectId: 'dora', groups: [] }));
  const other = identity(principal({ subjectId: 'eli', groups: [] }));
  const grant = (columns: string[], dataset = 'ds-own') => app.withTenant(A, s => ensureOwnerRead(s, installer(), { workspaceId: WS, datasetId: dataset, subject: { kind: 'human', id: 'dora' }, columns }));
  assert.equal((await run(owner, check('dataset', 'ds-own'))).allow, false);
  assert.equal(await grant([]), 'unchanged', 'without columns does not publish rule');
  assert.equal(await grant(['id', 'valor']), 'granted');
  const read = await run(owner, check('dataset', 'ds-own'));
  assert.deepEqual([read.allow, read.allowedColumns], [true, ['id', 'valor']]);
  // Another member without grant is denied; the grant is not valid for another dataset.
  assert.equal((await run(other, check('dataset', 'ds-own'))).allow, false);
  assert.equal((await run(owner, check('dataset', 'ds-outro'))).allow, false);
  // Repeat does not publish; new column (drift accepted) enters by union.
  assert.equal(await grant(['id']), 'unchanged');
  assert.equal(await grant(['id', 'obs']), 'extended');
  assert.deepEqual((await run(owner, check('dataset', 'ds-own'))).allowedColumns, ['id', 'obs', 'valor']);
  // Writing (add) does not come together; replacing the contents of the OWN table comes (ADR-26), and only from it and only from the owner.
  assert.equal((await run(owner, check('dataset', 'ds-own', 'write'))).allow, false);
  const replace = (who: ResolvedIdentity, dataset: string) => app.withTenant(A, s => decideSnapshotWrite(s, who, check('dataset', dataset).resource, 'replace_snapshot', { requestId: 'r' }, { versionKey }));
  assert.equal((await replace(owner, 'ds-own')).allow, true);
  assert.equal((await replace(other, 'ds-own')).allow, false);
  assert.equal((await replace(owner, 'ds-outro')).allow, false);
  // Repeal (end-of-the-past version): never reopened.
  await publish({ policyId: ownerReadPolicyId('ds-own'), subject: { kind: 'human', id: 'dora' }, resource: { kind: 'dataset', id: 'ds-own' }, allowedColumns: ['id'], expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await grant(['id', 'novo']), 'revoked');
  assert.equal((await run(owner, check('dataset', 'ds-own'))).allow, false);
});

test('read (old installation): the rule only with read wins replace_snapshot once, audited, without reopening revoked', async () => {
  const owner = identity(principal({ subjectId: 'dora2', groups: [] }));
  const grant = () => app.withTenant(A, s => ensureOwnerRead(s, installer(), { workspaceId: WS, datasetId: 'ds-velho', subject: { kind: 'human', id: 'dora2' }, columns: ['id'] }));
  const replace = () => app.withTenant(A, s => decideSnapshotWrite(s, owner, check('dataset', 'ds-velho').resource, 'replace_snapshot', { requestId: 'r' }, { versionKey }));
  // Rule of the old format (read only, same id and columns).
  await publish({ policyId: ownerReadPolicyId('ds-velho'), subject: { kind: 'human', id: 'dora2' }, resource: { kind: 'dataset', id: 'ds-velho' }, operations: ['read'], allowedColumns: ['id'] });
  assert.equal((await replace()).allow, false);
  const versions = async () => Number((await db.admin.query("SELECT max(policy_version) AS n FROM fundacao.policies WHERE policy_id = $1", [ownerReadPolicyId('ds-velho')])).rows[0].n);
  const before = await versions();
  assert.equal(await grant(), 'extended');
  assert.equal((await replace()).allow, true);
  assert.equal(await versions(), before + 1);
  // Impotent: repeat does not publish new version.
  assert.equal(await grant(), 'unchanged');
  assert.equal(await versions(), before + 1);
});

test('reading of the object type creator: explicit grant per property, idempotent, only adds and never reopens rule revoked', async () => {
  const owner = identity(principal({ subjectId: 'tita', groups: [] }));
  const other = identity(principal({ subjectId: 'tito', groups: [] }));
  const grant = (properties: string[]) => app.withTenant(A, s => ensureOwnerTypeRead(s, installer(), { workspaceId: WS, typeId: 'pedidos', subject: { kind: 'human', id: 'tita' }, properties }));
  assert.equal(await grant([]), 'unchanged');
  assert.equal(await grant(['pedido_id', 'valor']), 'granted');
  const read = await run(owner, check('object-type', 'pedidos'));
  assert.deepEqual([read.allow, read.allowedColumns], [true, ['pedido_id', 'valor']]);
  assert.equal((await run(other, check('object-type', 'pedidos'))).allow, false);
  assert.equal((await run(owner, check('object-type', 'outro'))).allow, false);
  assert.equal(await grant(['pedido_id']), 'unchanged');
  assert.equal(await grant(['cliente']), 'extended');
  assert.deepEqual((await run(owner, check('object-type', 'pedidos'))).allowedColumns, ['cliente', 'pedido_id', 'valor']);
  await publish({ policyId: ownerTypeReadPolicyId('pedidos'), subject: { kind: 'human', id: 'tita' }, resource: { kind: 'object-type', id: 'pedidos' }, allowedColumns: ['pedido_id'], expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await grant(['novo']), 'revoked');
  assert.equal((await run(owner, check('object-type', 'pedidos'))).allow, false);
});

test('DAT-241: with shareDecisions, the same check in the same transaction is decided and audited once', async () => {
  await publish({ policyId: 'shared-eva', subject: { kind: 'human', id: 'eva' }, resource: { kind: 'shared-doc' }, allowedColumns: ['a'] });
  const eva = identity(principal({ subjectId: 'eva', groups: [] }));
  const audits = (requestId: string) => db.admin.query<{ n: number }>("SELECT count(*)::int AS n FROM fundacao.audit WHERE request_id=$1 AND operation='policy.check'", [requestId]).then(r => r.rows[0]!.n);
  const decisions = await app.withTenant(A, async s => {
    shareDecisions(s);
    const first = await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-1' }, { versionKey });
    const again = await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-1' }, { versionKey });
    const other = await decideAndAudit(s, eva, check('shared-doc', 'sd-2'), { requestId: 'shared-1' }, { versionKey });
    const write = await decideAndAudit(s, eva, check('shared-doc', 'sd-1', 'write'), { requestId: 'shared-1' }, { versionKey });
    const otherVersion = await decideAndAudit(s, eva, { ...check('shared-doc', 'sd-1'), resource: { ...check('shared-doc', 'sd-1').resource, version: 'v2' } }, { requestId: 'shared-1' }, { versionKey });
    return { first, again, other, write, otherVersion };
  });
  assert.equal(decisions.again.decision, decisions.first.decision);
  // Another version of the same feature: the version does not enter the evaluation, so the decision is the same; the audit line is another.
  assert.equal(decisions.otherVersion.decision, decisions.first.decision);
  assert.notEqual(decisions.otherVersion.audit, decisions.first.audit);
  assert.equal(decisions.again.audit, decisions.first.audit);
  assert.deepEqual([decisions.first.decision.allow, decisions.other.decision.allow, decisions.write.decision.allow], [true, true, false]);
  // sd-1 read (v1 and v2), sd-2 read and sd-1 write: four lines, not five.
  assert.equal(await audits('shared-1'), 4);
  // Without shareDecisions nothing changes: each request decides and audits.
  await app.withTenant(A, async s => {
    await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-2' }, { versionKey });
    await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-2' }, { versionKey });
  });
  assert.equal(await audits('shared-2'), 2);
  // The decision won on the watch of those who ask is calculated again.
  let clock = Date.now();
  const now = () => new Date(clock);
  await app.withTenant(A, async s => {
    shareDecisions(s);
    const first = await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-3' }, { versionKey, now, ttlSeconds: 1 });
    clock += 2_000;
    const later = await decideAndAudit(s, eva, check('shared-doc', 'sd-1'), { requestId: 'shared-3' }, { versionKey, now, ttlSeconds: 1 });
    assert.notEqual(later.decision, first.decision);
  });
  assert.equal(await audits('shared-3'), 2);
});
