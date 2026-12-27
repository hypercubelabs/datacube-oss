import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionRolledBackError } from '@datacube/db';
import type { Database } from '@datacube/db';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import { isValid } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import { AuditFailure, NO_POLICY, record } from '../../src/index.ts';

const A = 'tenant-a';
const B = 'tenant-b';
let db: TestDb;
let app: Database;

const principal = (tenantId = A): Principal => ({ tenantId, workspaceId: 'ws', subjectId: 'ana', subjectKind: 'human', groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00.000Z' });
const input = (overrides: Partial<Parameters<typeof record>[1]> = {}): Parameters<typeof record>[1] => ({
  principal: principal(),
  operation: 'dataset.read',
  resource: { kind: 'dataset', id: 'ds-1' },
  decision: 'allowed',
  policyVersion: 'p1',
  requestId: 'req-1',
  payload: { columns: ['id'] },
  ...overrides,
});
const rows = async (tenant = A) => (await db.admin.query('SELECT * FROM fundacao.audit WHERE tenant_id = $1 ORDER BY occurred_at', [tenant])).rows;

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

test('record saves to transaction and returns AuditEvent from contract', async () => {
  const event = await app.withTenant(A, s => record(s, input({ traceId: 'trace-1' })), { subject: 'ana' });
  assert.ok(isValid('AuditEvent', event));
  assert.equal(event.correlation.traceId, 'trace-1');
  assert.equal(event.retention.class, 'audit');
  const [row] = await rows();
  assert.equal(row.audit_id, event.id);
  assert.deepEqual([row.subject_id, row.operation, row.resource_kind, row.resource_id, row.decision, row.policy_version, row.request_id, row.trace_id], ['ana', 'dataset.read', 'dataset', 'ds-1', 'allowed', 'p1', 'req-1', 'trace-1']);
  assert.equal(row.payload_digest, event.payloadDigest);
  assert.match(row.transaction_id, /^\d+$/);
});

test('Missing traceId: Correlation uses requestId and column is null', async () => {
  const event = await app.withTenant(A, s => record(s, input({ requestId: 'req-2' })));
  assert.equal(event.correlation.traceId, 'req-2');
  assert.equal((await rows()).at(-1).trace_id, null);
});

test('only payload digest is recorded, never content', async () => {
  const secret = 'senha-super-secreta-123';
  const event = await app.withTenant(A, s => record(s, input({ requestId: 'req-3', payload: { sql: `SELECT '${secret}'`, token: secret } })));
  const row = (await rows()).find(item => item.audit_id === event.id);
  assert.ok(!JSON.stringify(row).includes(secret));
  assert.ok(!JSON.stringify(event).includes(secret));
});

test('the same payload (in any key order) has the same digest', async () => {
  const first = await app.withTenant(A, s => record(s, input({ requestId: 'req-4', payload: { a: 1, b: [2, 3] } })));
  const second = await app.withTenant(A, s => record(s, input({ requestId: 'req-5', payload: { b: [2, 3], a: 1 } })));
  assert.equal(first.payloadDigest, second.payloadDigest);
});

test('audit failure undoes the protected transaction operation of the same transaction', async () => {
  const insertMembership = (s: { query: (text: string, values?: unknown[]) => Promise<unknown> }) =>
    s.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ($1, 'ws', 'nova-pessoa', 'human')", [A]);
  // operation out of identifier pattern: database refuses track INSERT.
  await assert.rejects(app.withTenant(A, async s => {
    await insertMembership(s);
    await record(s, input({ operation: 'operação inválida', requestId: 'req-6' }));
    return 'sucesso';
  }), (error: unknown) => error instanceof AuditFailure && !String(error.message).includes('operação inválida'));
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE subject_id = 'nova-pessoa'")).rows[0].n, 0);
});

test('Even if the caller swallows AuditFailure, the transaction does not confirm', async () => {
  const outcome = app.withTenant(A, async s => {
    await s.query("INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind) VALUES ($1, 'ws', 'engolida', 'human')", [A]);
    try {
      await record(s, input({ resource: { kind: 'dataset', id: 'id com espaço' }, requestId: 'req-7' }));
    } catch {
      // error handled and ignored by application: transaction is already aborted
    }
    return 'sucesso aparente';
  });
  await assert.rejects(outcome, TransactionRolledBackError);
  assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.memberships WHERE subject_id = 'engolida'")).rows[0].n, 0);
});

test('database refusing INSERT (repealed privilege) also aborts without leaking driver error', async () => {
  await db.admin.query('REVOKE INSERT ON fundacao.audit FROM datacube_app');
  try {
    await assert.rejects(app.withTenant(A, s => record(s, input({ requestId: 'req-8' }))), (error: unknown) => error instanceof AuditFailure && !/permission|fundacao.audit|denied/i.test(error.message));
  } finally {
    await db.admin.query('GRANT INSERT ON fundacao.audit TO datacube_app');
  }
});

test('main of another tenant that the session is refused and nothing is recorded', async () => {
  const before = (await rows(A)).length;
  await assert.rejects(app.withTenant(A, s => record(s, input({ principal: principal(B), requestId: 'req-9' }))), AuditFailure);
  assert.equal((await rows(A)).length, before);
  assert.equal((await rows(B)).length, 0);
});

test('the track is by tenant (RLS) and append-only for the application', async () => {
  await app.withTenant(B, s => record(s, input({ principal: principal(B), requestId: 'req-10' })));
  await app.withTenant(A, async s => {
    const { rows: own } = await s.query('SELECT DISTINCT tenant_id FROM fundacao.audit');
    assert.deepEqual(own, [{ tenant_id: A }]);
  });
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE fundacao.audit SET decision = 'denied'")), (error: unknown) => (error as { code?: string }).code === '42501');
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM fundacao.audit')), (error: unknown) => (error as { code?: string }).code === '42501');
});

test('Administrative operations use policy_version none', () => {
  assert.equal(NO_POLICY, 'none');
});
