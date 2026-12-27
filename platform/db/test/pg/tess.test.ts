// Schema tess (DAT-43): FORCE RLS by tenant, own owner, minimum privileges and what the database refuses alone: provider key in
// clear (credential only as SecretRef, endpoint without user, password or query), auto-set mode and invocation outside of contract.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../../src/index.ts';
import { testPool } from '../../src/testing.ts';
import { createTestDb, migrationTables, type TestDb } from './helpers.ts';

const A = 'tenant-a';
const B = 'tenant-b';
const tables = ['providers', 'models', 'routing_policies', 'invocations'] as const;
let db: TestDb;
let app: Database;

const ref = (tenant: string, kind: string, id: string, version = 'v1') => JSON.stringify({ tenantId: tenant, workspaceId: 'ws', kind, id, version });
const provider = (tenant: string, id: string, revision: number, extra: { endpoint?: string; credential?: string | null; kind?: string } = {}) => ({
  text: `INSERT INTO tess.providers (tenant_id, workspace_id, provider_id, revision, kind, endpoint, credential, regions, retention, allowed, created_by)
         VALUES ($1, 'ws', $2, $3, $4, $5, $6, '["eu"]', 'none', true, 'ana')`,
  values: [tenant, id, revision, extra.kind ?? 'hosted', extra.endpoint ?? 'https://models.example.invalid/v1', extra.credential === undefined ? null : extra.credential],
});
const model = (tenant: string, id: string, version: number, extra: { reproducibility?: string; revision?: string | null } = {}) => ({
  text: `INSERT INTO tess.models (tenant_id, workspace_id, model_id, version, provider, provider_id, provider_model_id, provider_revision, reproducibility, capabilities, context_tokens, price, allowed, created_by)
         VALUES ($1, 'ws', $2, $3, $4, 'prov-1', 'vendor/model-1', $5, $6, '["text"]', 8192, '{"currency":"USD","inputPerMillion":"1","outputPerMillion":"2","observedAt":"2026-10-22T00:00:00Z"}', true, 'ana')`,
  values: [tenant, id, version, ref(tenant, 'provider', 'prov-1'), extra.revision === undefined ? 'r1' : extra.revision, extra.reproducibility ?? 'pinned'],
});
const policy = (tenant: string, id: string, version: number, extra: { mode?: string; rules?: string | null } = {}) => ({
  text: `INSERT INTO tess.routing_policies (tenant_id, workspace_id, policy_id, version, mode, allowed_models, regions, retention, external_context_allowed, budget_usd, rules, created_by)
         VALUES ($1, 'ws', $2, $3, $4, $5, '["eu"]', 'none', false, '1', $6, 'ana')`,
  values: [tenant, id, version, extra.mode ?? 'rules', `[${ref(tenant, 'model', 'mod-1')}]`, extra.rules === undefined ? null : extra.rules],
});
const invocation = (tenant: string, id: string, extra: { mode?: string; state?: string; answer?: string | null; proposal?: string | null } = {}) => ({
  text: `INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids,
           policy_version, budget, provider, model, reproducibility, routing, usage, state, answer, proposal)
         VALUES ($1, 'ws', $2, $3, 'ana', 'req-1', $4, $4, $4, $5, '{}', '[]', '[]', 'pv1', '{}', $4, $4, 'pinned', '{}', '{}', $6, $7, $8)`,
  values: [tenant, id, extra.mode ?? 'ask', ref(tenant, 'agent', 'a-1'), `sha256:${'a'.repeat(64)}`, extra.state ?? 'accepted', extra.answer ?? null, extra.proposal ?? null],
});
const fixed = '{"pinnedByMode":{"ask":"mod-1","explain":"mod-1","act":"mod-1"}}';

async function seed(tenant: string): Promise<void> {
  await app.withTenant(tenant, async s => {
    for (const row of [provider(tenant, 'prov-1', 1), model(tenant, 'mod-1', 1), policy(tenant, 'pol-1', 1), invocation(tenant, 'inv-1')]) await s.query(row.text, row.values);
  });
}

before(async () => {
  db = await createTestDb();
  app = db.openApp();
  await seed(A);
  await seed(B);
});
after(async () => { await db.drop(); });

const count = async (s: { query: (t: string) => Promise<{ rows: Array<{ n: number }> }> }, table: string) => (await s.query(`SELECT count(*)::int AS n FROM tess.${table}`)).rows[0]!.n;
const sqlState = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

test('schema tess catalog: FORCE RLS per tenant in all tables, owner tess_owner, only the expected tables', async () => {
  const catalog = await db.admin.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
      (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid
         AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app.tenant_id%'
         AND pg_get_expr(p.polwithcheck, p.polrelid) LIKE '%app.tenant_id%') AS tenant_policies
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'tess' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  assert.deepEqual(catalog.rows.map(r => r.relname).sort(), migrationTables('tess'));
  for (const table of tables) assert.ok(migrationTables('tess').includes(table), table);
  for (const row of catalog.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname}: no ENABLE RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname}: no FORCE RLS`);
    assert.equal(row.owner, 'tess_owner', `${row.relname}: dono`);
    assert.ok(row.tenant_policies >= 1, `${row.relname}: no policy by app.tenant_id`);
  }
  const owner = (await db.admin.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'tess_owner'")).rows[0];
  assert.deepEqual(owner, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
  const memberships = await db.admin.query("SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member WHERE u.rolname = 'datacube_app'");
  assert.equal(memberships.rows[0].n, 0);
});

test('the tenant only sees what is his: no context zero lines, and A does not see or write line of tenant B', async () => {
  for (const table of tables) {
    const { rows } = await testPool(app).query(`SELECT * FROM tess.${table}`);
    assert.equal(rows.length, 0, `${table}: no context`);
    assert.equal(await count({ query: t => db.admin.query(t) }, table), 2, `${table}: the administrator sees both`);
  }
  await app.withTenant(A, async s => { for (const table of tables) assert.equal(await count(s, table), 1, table); });
  for (const row of [provider(B, 'prov-x', 1), model(B, 'mod-x', 1), policy(B, 'pol-x', 1), invocation(B, 'inv-x')]) {
    await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('42501'));
  }
});

test('revisions and versions are immutable; the invocation only updates the progress', async () => {
  for (const table of ['providers', 'models', 'routing_policies']) {
    await assert.rejects(app.withTenant(A, s => s.query(`UPDATE tess.${table} SET created_by = 'eve'`)), sqlState('42501'), table);
    await assert.rejects(app.withTenant(A, s => s.query(`DELETE FROM tess.${table}`)), sqlState('42501'), table);
  }
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE tess.invocations SET requester_id = 'eve'")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query("UPDATE tess.invocations SET prompt_digest = 'sha256:' || repeat('b', 64)")), sqlState('42501'));
  await assert.rejects(app.withTenant(A, s => s.query('DELETE FROM tess.invocations')), sqlState('42501'));
  await app.withTenant(A, async s => {
    assert.equal((await s.query("UPDATE tess.invocations SET state = 'running', attempts = '[]', updated_at = clock_timestamp() WHERE invocation_id = 'inv-1'")).rowCount, 1);
  });
  // The revision and version are compare-and-swap by the primary key.
  await assert.rejects(app.withTenant(A, s => s.query(provider(A, 'prov-1', 1).text, provider(A, 'prov-1', 1).values)), sqlState('23505'));
  await assert.rejects(app.withTenant(A, s => s.query(model(A, 'mod-1', 1).text, model(A, 'mod-1', 1).values)), sqlState('23505'));
  await assert.rejects(app.withTenant(A, s => s.query(policy(A, 'pol-1', 1).text, policy(A, 'pol-1', 1).values)), sqlState('23505'));
});

test('provider key does not fit in database: only as SecretRef and endpoint without user, password, query or fragment', async () => {
  const ok = JSON.stringify({ provider: 'local', id: 'provider-prov-1', revision: '1' });
  await app.withTenant(A, s => s.query(provider(A, 'prov-c', 1, { credential: ok }).text, provider(A, 'prov-c', 1, { credential: ok }).values));
  for (const bad of [
    JSON.stringify({ provider: 'local', id: 'x', revision: '1', value: 'sk-segredo' }),
    JSON.stringify({ provider: 'local', id: 'x' }),
    JSON.stringify('sk-segredo'),
    JSON.stringify({ apiKey: 'sk-segredo' }),
  ]) {
    const row = provider(A, 'prov-d', 1, { credential: bad });
    await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23514'), bad);
  }
  for (const endpoint of ['https://user:pass@models.example.invalid/v1', 'https://models.example.invalid/v1?key=sk-segredo', 'https://models.example.invalid/v1#sk', 'ftp://models.example.invalid', 'https://models.example.invalid/ v1', 'models.example.invalid']) {
    const row = provider(A, 'prov-e', 1, { endpoint });
    await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23514'), endpoint);
  }
  for (const endpoint of ['http://127.0.0.1:8080/v1', 'https://api.example.invalid', 'http://llama-local:8080']) {
    const row = provider(A, `prov-ok-${endpoint.length}`, 1, { endpoint });
    await app.withTenant(A, s => s.query(row.text, row.values));
  }
  const kind = provider(A, 'prov-k', 1, { kind: 'outro' });
  await assert.rejects(app.withTenant(A, s => s.query(kind.text, kind.values)), sqlState('23514'));
});

test('policy mode in the database: fixed, rules or automatic (Auto, ADR-27); another value is refused and the fixed requires a model by type', async () => {
  const unknown = policy(A, 'pol-auto', 1, { mode: 'decider' });
  await assert.rejects(app.withTenant(A, s => s.query(unknown.text, unknown.values)), sqlState('23514'));
  const automatic = policy(A, 'pol-auto', 1, { mode: 'automatic', rules: '{"pinnedByMode":{}}' });
  await app.withTenant(A, s => s.query(automatic.text, automatic.values));
  const noRules = policy(A, 'pol-fixa', 1, { mode: 'fixed' });
  await assert.rejects(app.withTenant(A, s => s.query(noRules.text, noRules.values)), sqlState('23514'));
  const partial = policy(A, 'pol-fixa', 1, { mode: 'fixed', rules: '{"pinnedByMode":{"ask":"mod-1"}}' });
  await assert.rejects(app.withTenant(A, s => s.query(partial.text, partial.values)), sqlState('23514'));
  const complete = policy(A, 'pol-fixa', 1, { mode: 'fixed', rules: fixed });
  await app.withTenant(A, s => s.query(complete.text, complete.values));
  const budget = policy(A, 'pol-orcamento', 1);
  for (const bad of ['-1', '1.1234567890123', '01', '1e3', '']) {
    await assert.rejects(app.withTenant(A, s => s.query(budget.text.replace("'1', $6", `'${bad}', $6`), budget.values)), sqlState('23514'), bad);
  }
});

test('fixed so-called model requires the provider version, and the invocation respects the contract (Act ends with proposal, Ask with response)', async () => {
  const unpinned = model(A, 'mod-sem-revisao', 1, { revision: null });
  await assert.rejects(app.withTenant(A, s => s.query(unpinned.text, unpinned.values)), sqlState('23514'));
  const free = model(A, 'mod-livre', 1, { revision: null, reproducibility: 'provider_unversioned' });
  await app.withTenant(A, s => s.query(free.text, free.values));
  for (const row of [
    invocation(A, 'inv-ask-proposta', { mode: 'ask', proposal: ref(A, 'proposal', 'p-1') }),
    invocation(A, 'inv-act-sem-proposta', { mode: 'act', state: 'succeeded', answer: 'texto' }),
    invocation(A, 'inv-ask-sem-resposta', { mode: 'ask', state: 'succeeded' }),
    invocation(A, 'inv-estado', { state: 'perdido' }),
  ]) await assert.rejects(app.withTenant(A, s => s.query(row.text, row.values)), sqlState('23514'), row.values[1] as string);
  const act = invocation(A, 'inv-act-ok', { mode: 'act', state: 'succeeded', proposal: ref(A, 'proposal', 'p-1') });
  await app.withTenant(A, s => s.query(act.text, act.values));
});
