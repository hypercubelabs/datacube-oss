// F2-SEC-09 · exclusion, ledger and resture in NOVOS stores of F2 (ontology, actions, applications, Tess, memory): the forgotten does not resuscitate and every new table has RLS forced.
// The restorative proof in isolated installation is the step (c) of the `gate f2 --lite` script (forgotten memory after backup does not return).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { assertProblem } from '../f1/support/http.ts';
import { Tools } from '../f1/support/world.ts';
import { agentSpec, conversation, ensure, idem, ok, tokenOf } from './support/world.ts';
import type { FlowWorld } from './support/world.ts';

let t: Tools;
let w: FlowWorld;
before(async () => { t = Tools.open(); w = await ensure(t, 9); });
after(async () => { await t.close(); });

test('F2-SEC-09 all table of new schemes has tenant_id and RLS FORCEED (isolation and restor by tenant)', async () => {
  const { rows } = await t.db.admin.query<{ name: string; forced: boolean; rls: boolean }>(
    `SELECT n.nspname || '.' || c.relname AS name, c.relforcerowsecurity AS forced, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname IN ('ontologia', 'acoes', 'aplicacoes', 'tess', 'transformacao') AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id')`);
  assert.ok(rows.length >= 10, `${rows.length} tables only with tenant_id in new schemas`);
  assert.deepEqual(rows.filter(row => !row.forced || !row.rls).map(row => row.name), []);
});

test('F2-SEC-09 forgotten memory: some of the recall, reading and visible history, and the tombstone is in the exclusion ledger', async () => {
  const ana = tokenOf(t, w, 'ana');
  assertProblem(await t.api.get(`/v1/memories/${w.memory!.id}`, { token: ana }), 404, 'not_found');
  const recall = await t.api.post('/v1/memories:recall', { token: ana, body: { query: w.memory!.text, scope: 'personal', binding: null, limit: 20 } });
  assert.ok(!recall.raw.includes(w.memory!.id));
  assert.equal(w.memory!.forgotten, true);
  assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [w.tenantA, w.memory!.id])).rowCount, 1);
});

test('F2-SEC-09 forgotten conversation: reading 404, deleted receipt and tombstone in ledger (Tess does not quote deleted conversation)', async () => {
  const ana = tokenOf(t, w, 'ana');
  const agent = ok(await t.api.post('/v1/agents', { token: tokenOf(t, w, 'carol'), body: agentSpec(`esquece-${w.round}`, w.provider!.policyId), headers: idem('agent-esquece') }), 201, 'agente');
  const conv = await conversation(t, ana, agent.ref?.id ?? agent.id, w.tenantA);
  const read = await t.api.get(`/v1/conversations/${conv.ref.id}`, { token: ana });
  const forgot = await t.api.post(`/v1/conversations/${conv.ref.id}/forget`, { token: ana, body: { resources: [conv.ref], reason: 'user_request' }, headers: { 'if-match': read.headers.etag!, ...idem('forget-conv') } });
  assert.ok(forgot.status === 200 || forgot.status === 201, forgot.raw);
  assertProblem(await t.api.get(`/v1/conversations/${conv.ref.id}`, { token: ana }), 404, 'not_found');
  assert.equal((await t.db.admin.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2', [w.tenantA, conv.ref.id])).rowCount, 1);
});
