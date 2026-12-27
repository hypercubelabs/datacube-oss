// Schema acoes (DAT-42): FORCE RLS by tenant, owner, definition and invocation immutable, proposal and approval that only change state, approval of person
// only (on database also) and at most one invocation per proposal. There is no writeback table or automation table.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, digestA, digestB, tenantPoliciesSql, migrationTables, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const WS = 'ws';
const tables = ['actions', 'approvals', 'invocations', 'proposals'] as const;
let db: TestDb;
let app: Database;

const action = (tenant: string, id = 'mudar-data', version = 1) => ({
  text: `INSERT INTO acoes.actions (tenant_id, workspace_id, action_id, version_no, spec, spec_digest, policy_version, created_by)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, 'pv1', 'installer')`,
  values: [tenant, WS, id, version, digestA],
});
const proposal = (tenant: string, id: string, extra: { by?: string; delegate?: string | null; state?: string; reason?: string | null } = {}) => ({
  text: `INSERT INTO acoes.proposals (tenant_id, workspace_id, proposal_id, action_id, action_version_no, input, input_digest, read_set, read_set_digest, effects, preview_digest,
           proposed_by, origin_subject_id, delegate_subject_id, state, invalid_reason, policy_version, expires_at)
         VALUES ($1, $2, $3, 'mudar-data', 1, '{}'::jsonb, $4, '[{}]'::jsonb, $4, '[{}]'::jsonb, $4, $5, 'ana', $6, $7, $8, 'pv1', clock_timestamp() + interval '30 minutes')`,
  values: [tenant, WS, id, digestA, extra.by ?? 'human', extra.delegate ?? null, extra.state ?? 'preview', extra.reason ?? null] as unknown[],
});
const approval = (tenant: string, id: string, proposalId: string, extra: { kind?: string; state?: string; revokedAt?: string | null } = {}) => ({
  text: `INSERT INTO acoes.approvals (tenant_id, workspace_id, approval_id, proposal_id, preview_digest, input_digest, definition_version, read_set_digest, subject_id, subject_kind, state, policy_version, decided_at, expires_at, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $5, 'v1', $5, 'ana', $6, $7, 'pv1', clock_timestamp(), clock_timestamp() + interval '10 minutes', $8)`,
  values: [tenant, WS, id, proposalId, digestA, extra.kind ?? 'human', extra.state ?? 'approved', extra.revokedAt ?? null] as unknown[],
});
const invocation = (tenant: string, id: string, proposalId: string, approvalId: string, state = 'committed') => ({
  text: `INSERT INTO acoes.invocations (tenant_id, workspace_id, invocation_id, proposal_id, approval_id, subject_id, idempotency_key, expected_preview_digest, policy_version, state, receipt)
         VALUES ($1, $2, $3, $4, $5, 'ana', 'k-1', $6, 'pv1', $7, '{}'::jsonb)`,
  values: [tenant, WS, id, proposalId, approvalId, digestA, state],
});

async function seed(tenant: string): Promise<void> {
  const rows = [action(tenant), proposal(tenant, 'prop-1'), proposal(tenant, 'prop-2'), approval(tenant, 'apv-1', 'prop-1')];
  for (const row of rows) await db.admin.query(row.text, row.values);
}

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seed(A);
  await seed(B);
});
after(async () => { await db.drop(); });

const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM acoes.${table}`)).rows[0]!.n;

test('schema acoes catalog: FORCE RLS by tenant, owner acoes_owner, all tables declared in migrations', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      ${tenantPoliciesSql}
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'acoes' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  // The list comes from migrations: in addition to actions, Alerts (alerts/0001), Notifications (DAT-82), Automate and function effects create tables in this schema; the RLS rules below are valid for all.
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), migrationTables('acoes'));
  for (const table of tables) assert.ok(migrationTables('acoes').includes(table), table);
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'acoes_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const owner = (await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'acoes_owner'")).rows[0];
  assert.deepEqual(owner, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0, 'application is not a member of role owner');
});

test('the tenant only sees what is his: no context zero lines, and A does not write line of tenant B', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM acoes.${table}`);
    assert.equal(rows.length, 0, `${table}: no context`);
  }
  await app.withTenant(A, async s => {
    assert.equal(await count(s, 'actions'), 1);
    assert.equal(await count(s, 'proposals'), 2);
    assert.equal(await count(s, 'approvals'), 1);
  });
  await app.withTenant(B, async s => assert.equal(await count(s, 'proposals'), 2));
  const other = proposal(B, 'prop-9');
  await assert.rejects(app.withTenant(A, s => s.query(other.text, other.values)), sqlState('42501'));
  const mine = proposal(A, 'prop-9');
  await app.withTenant(A, s => s.query(mine.text, mine.values));
  await db.admin.query("DELETE FROM acoes.proposals WHERE proposal_id = 'prop-9'");
});

test('definition and invocation are immutable; nobody erases anything; proposal and approval only change status', async () => {
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE acoes.actions SET spec = '{\"x\":1}'::jsonb")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM acoes.actions')), sqlState('42501'));
  // Proposal: Entry, readSet, effects, digests, author and deadline never change; the state and review yes.
  for (const column of ["input = '{\"x\":1}'::jsonb", `preview_digest = '${digestB}'`, `input_digest = '${digestB}'`, "read_set = '[]'::jsonb", "effects = '[]'::jsonb", "origin_subject_id = 'bia'", "expires_at = expires_at + interval '1 day'", "policy_version = 'pv2'"]) {
    await assert.rejects(app.withTenant(A, s => s.query(`UPDATE acoes.proposals SET ${column}`)), sqlState('42501'), column);
  }
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM acoes.proposals')), sqlState('42501'));
  await app.withTenant(A, async s => {
    await s.query("UPDATE acoes.proposals SET state = 'expired', revision = revision + 1, updated_at = clock_timestamp() WHERE proposal_id = 'prop-2'");
    assert.equal((await s.query("SELECT state FROM acoes.proposals WHERE proposal_id = 'prop-2'")).rows[0]!.state, 'expired');
  });
  // Approval: subject, digests and deadline never change; the state yes (repealed).
  for (const column of ["subject_id = 'bia'", `preview_digest = '${digestB}'`, "expires_at = expires_at + interval '1 day'", "proposal_id = 'prop-2'"]) {
    await assert.rejects(app.withTenant(A, s => s.query(`UPDATE acoes.approvals SET ${column}`)), sqlState('42501'), column);
  }
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM acoes.approvals')), sqlState('42501'));
  await app.withTenant(A, async s => {
    await s.query("UPDATE acoes.approvals SET state = 'revoked', revoked_at = clock_timestamp(), revision = revision + 1 WHERE approval_id = 'apv-1'");
    assert.equal((await s.query("SELECT state FROM acoes.approvals WHERE approval_id = 'apv-1'")).rows[0]!.state, 'revoked');
  });
  // Invocation: only INSERT and SELECT.
  const inv = invocation(A, 'inv-1', 'prop-1', 'apv-1');
  await app.withTenant(A, s => s.query(inv.text, inv.values));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE acoes.invocations SET receipt = '{\"x\":1}'::jsonb")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM acoes.invocations')), sqlState('42501'));
});

test('at most one invocation per proposal (two submissions = one application, also in the database) and only the one that it has committed exists', async () => {
  const second = invocation(A, 'inv-2', 'prop-1', 'apv-1');
  await assert.rejects(app.withTenant(A, s => s.query(second.text, second.values)), sqlState('23505'));
  const failed = invocation(A, 'inv-3', 'prop-1', 'apv-1', 'failed');
  await assert.rejects(app.withTenant(A, s => s.query(failed.text, failed.values)), sqlState('23514'));
  // The foreign key is composed with the tenant: invocation of proposal nonexistent in the tenant is refused.
  const orphan = invocation(A, 'inv-4', 'prop-inexistente', 'apv-1');
  await assert.rejects(app.withTenant(A, s => s.query(orphan.text, orphan.values)), sqlState('23503'));
  await db.admin.query("DELETE FROM acoes.invocations WHERE invocation_id = 'inv-1'");
});

test('approval is only of person and the decision is unique by proposal; states and closed reasons', async () => {
  const service = approval(A, 'apv-svc', 'prop-2', { kind: 'service' });
  await assert.rejects(app.withTenant(A, s => s.query(service.text, service.values)), sqlState('23514'));
  const second = approval(A, 'apv-2', 'prop-1');
  await assert.rejects(app.withTenant(A, s => s.query(second.text, second.values)), sqlState('23505'));
  const badState = approval(A, 'apv-3', 'prop-2', { state: 'aprovado' });
  await assert.rejects(app.withTenant(A, s => s.query(badState.text, badState.values)), sqlState('23514'));
  const revokedWithoutDate = approval(A, 'apv-4', 'prop-2', { state: 'revoked' });
  await assert.rejects(app.withTenant(A, s => s.query(revokedWithoutDate.text, revokedWithoutDate.values)), sqlState('23514'));
  const dated = approval(A, 'apv-5', 'prop-2', { state: 'approved', revokedAt: new Date().toISOString() });
  await assert.rejects(app.withTenant(A, s => s.query(dated.text, dated.values)), sqlState('23514'));
  // Proposal: Delegated service only with `tess`; `invalidated` requires motive and motive only with `invalidated`; state outside the list is refused.
  for (const [id, extra] of [
    ['prop-t1', { by: 'tess' }], ['prop-t2', { by: 'human', delegate: 'svc-tess' }], ['prop-t3', { state: 'invalidated' }], ['prop-t4', { reason: 'policy_changed' }],
    ['prop-t5', { state: 'invalidated', reason: 'porque_sim' }], ['prop-t6', { state: 'aplicada' }], ['prop-t7', { by: 'robo' }],
  ] as const) {
    const row = proposal(A, id, extra);
    await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23514'), id);
  }
  const ok = proposal(A, 'prop-ok', { by: 'tess', delegate: 'svc-tess' });
  await app.withTenant(A, s => s.query(ok.text, ok.values));
  // `invalidated` is born from a state change (the proposal is only born in preview), with motive.
  const invalidated = proposal(A, 'prop-inv');
  await app.withTenant(A, async s => {
    await s.query(invalidated.text, invalidated.values);
    await s.query("UPDATE acoes.proposals SET state = 'invalidated', invalid_reason = 'revision_changed', revision = revision + 1 WHERE proposal_id = 'prop-inv'");
  });
  await db.admin.query("DELETE FROM acoes.proposals WHERE proposal_id IN ('prop-ok', 'prop-inv')");
});

test('only valid transitions: born in the initial, revoked or expired state does not re-opt, terminal does not reopen and each change rises the revision in one', async () => {
  const rejected = (run: () => Promise<unknown>, message: string) => assert.rejects(run(), (error: unknown) => (error as { code?: string; message?: string }).code === '23514' && String((error as Error).message).includes(message));
  // Birth: proposal only in preview; approval only approved or rejected.
  const born = proposal(A, 'prop-s0', { state: 'approved' });
  await rejected(() => app.withTenant(A, s => s.query(born.text, born.values)), 'preview');
  const dead = approval(A, 'apv-s0', 'prop-2', { state: 'revoked', revokedAt: new Date().toISOString() });
  await rejected(() => app.withTenant(A, s => s.query(dead.text, dead.values)), 'nasce');
  // Proposal: preview -> approved -> expired; after that nothing changes state.
  const first = proposal(A, 'prop-s1');
  await app.withTenant(A, s => s.query(first.text, first.values));
  const move = (state: string, revision: string, id = 'prop-s1', reason: string | null = null) => app.withTenant(A, s => s.query(`UPDATE acoes.proposals SET state = $2, invalid_reason = $3, revision = ${revision}, updated_at = clock_timestamp() WHERE proposal_id = $1`, [id, state, reason]));
  await rejected(() => move('approved', 'revision'), 'proposta');
  await rejected(() => move('approved', 'revision + 2'), 'proposta');
  await move('approved', 'revision + 1');
  await rejected(() => move('preview', 'revision + 1'), 'proposta');
  await rejected(() => move('rejected', 'revision + 1'), 'proposta');
  await move('expired', 'revision + 1');
  for (const state of ['preview', 'approved', 'rejected']) await rejected(() => move(state, 'revision + 1'), 'proposta');
  await rejected(() => move('invalidated', 'revision + 1', 'prop-s1', 'policy_changed'), 'proposta');
  // Approval: approved -> revoke; revoked does not return to approved or win; rejected and expired are also terminals.
  const second = proposal(A, 'prop-s2');
  await app.withTenant(A, s => s.query(second.text, second.values));
  const live = approval(A, 'apv-s2', 'prop-s2');
  await app.withTenant(A, s => s.query(live.text, live.values));
  const turn = (id: string, state: string, revision: string) => app.withTenant(A, s => s.query(`UPDATE acoes.approvals SET state = $2, revoked_at = CASE WHEN $2 = 'revoked' THEN clock_timestamp() END, revision = ${revision} WHERE approval_id = $1`, [id, state]));
  await rejected(() => turn('apv-s2', 'rejected', 'revision + 1'), 'aprovação');
  await rejected(() => turn('apv-s2', 'revoked', 'revision'), 'aprovação');
  await turn('apv-s2', 'revoked', 'revision + 1');
  for (const state of ['approved', 'expired', 'rejected']) await rejected(() => turn('apv-s2', state, 'revision + 1'), 'aprovação');
  const third = proposal(A, 'prop-s3');
  await app.withTenant(A, s => s.query(third.text, third.values));
  const vanishing = approval(A, 'apv-s3', 'prop-s3');
  await app.withTenant(A, s => s.query(vanishing.text, vanishing.values));
  await turn('apv-s3', 'expired', 'revision + 1');
  await rejected(() => turn('apv-s3', 'approved', 'revision + 1'), 'aprovação');
  const refused = proposal(A, 'prop-s4');
  await app.withTenant(A, s => s.query(refused.text, refused.values));
  const no = approval(A, 'apv-s4', 'prop-s4', { state: 'rejected' });
  await app.withTenant(A, s => s.query(no.text, no.values));
  await rejected(() => turn('apv-s4', 'approved', 'revision + 1'), 'aprovação');
  // The review goes along with the state: it does not go up or down alone (the application could reduzi-la), and at birth is 1.
  await rejected(() => app.withTenant(A, s => s.query("UPDATE acoes.proposals SET revision = revision - 1 WHERE proposal_id = 'prop-s1'")), 'revisão');
  await rejected(() => app.withTenant(A, s => s.query("UPDATE acoes.proposals SET revision = revision + 1 WHERE proposal_id = 'prop-s1'")), 'revisão');
  await rejected(() => app.withTenant(A, s => s.query("UPDATE acoes.approvals SET revision = revision - 1 WHERE approval_id = 'apv-s2'")), 'revisão');
  await rejected(() => app.withTenant(A, s => s.query("UPDATE acoes.approvals SET revision = revision + 1 WHERE approval_id = 'apv-s2'")), 'revisão');
  const lateProposal = proposal(A, 'prop-s5');
  await rejected(() => app.withTenant(A, s => s.query(lateProposal.text.replace('expires_at)', 'expires_at, revision)').replace("interval '30 minutes')", "interval '30 minutes', 2)"), lateProposal.values)), 'revisão 1');
  const lateApproval = approval(A, 'apv-s5', 'prop-s2');
  await rejected(() => app.withTenant(A, s => s.query(lateApproval.text.replace('revoked_at)', 'revoked_at, revision)').replace(', $8)', ', $8, 2)'), lateApproval.values)), 'revisão 1');
  assert.deepEqual((await db.admin.query("SELECT revision FROM acoes.proposals WHERE proposal_id = 'prop-s1' UNION ALL SELECT revision FROM acoes.approvals WHERE approval_id = 'apv-s2'")).rows.map(row => row.revision), [3, 2]);
  // The database administrator (who ignores column privileges) continues to be able to correct data that is not a state change.
  await db.admin.query("UPDATE acoes.proposals SET updated_at = clock_timestamp() WHERE proposal_id = 'prop-s1'");
});
