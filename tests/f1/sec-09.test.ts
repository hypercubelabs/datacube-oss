// F1-SEC-09 · exclusion, ledger and replay (the part running on the installation in use). The isolated restor, the reapplication of the ledger and reconciliation
// with the physicist are proved by the script `datacube gate f1 --lite` (step c, which calls datacube backup/restore) and by backup.yml; the gate report joins the two
// Here: the excluded disappears from search, catalog and result, the replay of event or reindexing does not resurrect it, the cursor issued before does not bring it
// back and the trail of exclusion (ledger and audit) is not rewrited by the role of the application.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { indexUpsert } from '../../platform/search/src/index.ts';
import { unwrap } from '../../platform/catalog/src/index.ts';
import { assertProblem } from './support/http.ts';
import { Tools, WS1, identityOf, principalOf } from './support/world.ts';

let t: Tools;
before(() => { t = Tools.open(); });
after(async () => { await t.close(); });

const ids = (reply: { body: { items: Array<{ resource: { id: string } }> } }): string[] => reply.body.items.map(item => item.resource.id);

test('F1-SEC-09 the deleted item goes missing from search, catalog and result; event replay, reindexing and old cursor do not resurrect it', async () => {
  const mine = await t.mini('sec09-replay');
  const token = mine.token(mine.reader);
  const target = mine.dataset.id;
  const witness = await t.dataset(mine.tenant, WS1, `Testemunha sec09 ${t.cfg.round}`);
  await t.rule(mine.tenant, WS1, { policyId: 'readers-read-witness', subject: { kind: 'group', id: 'readers' }, resource: { kind: 'dataset', id: witness }, operations: ['read'], allowedColumns: ['regiao'] });
  // Publishing the above rule changed the policy version: the result sown by the small world is true for the old version, then grava-se another.
  const resultId = await t.result(mine.key, mine.dataset.snapshot);
  const query = encodeURIComponent(`sec09 ${t.cfg.round}`);
  // Before: the two appear; a search cursor is issued with the two still alive.
  const first = await t.api.get(`/v1/search?q=${query}&limit=1`, { token });
  assert.equal(first.status, 200, first.raw);
  assert.ok(first.body.page.nextCursor, 'there\'s more than one page');
  const all = await t.api.get(`/v1/search?q=${query}`, { token });
  assert.deepEqual(ids(all).sort(), [target, witness].sort());
  assert.equal((await t.api.get(`/v1/results/${resultId}`, { token })).status, 200);

  // The exclusion (tombstone with entry in the ledger) occurs by the catalog, with the rule of `delete`.
  const admin = identityOf(principalOf(mine.tenant, WS1, 'admin', 'human', ['admins']));
  await t.db.app.withTenant(mine.tenant, async session => unwrap(await t.catalog.tombstoneAsset(session, admin, target, 'user_request', { requestId: 'f1-sec09' })));
  const ledger = await t.db.admin.query("SELECT checkpoint FROM fundacao.deletion_ledger WHERE tenant_id = $1 AND resource_id = $2", [mine.tenant, target]);
  assert.equal(ledger.rowCount, 1, 'exclusion is in ledger');

  const gone = async (when: string) => {
    assert.deepEqual(ids(await t.api.get(`/v1/search?q=${query}`, { token })), [witness], `${when}: Out of search`);
    assertProblem(await t.api.get(`/v1/assets/${target}`, { token }), 404, 'not_found');
    assertProblem(await t.api.get(`/v1/results/${resultId}`, { token }), 404, 'not_found');
  };
  await gone('depois da exclusão');
  // The cursor issued before does not bring the deleted back (continues to be valid for the living, or is refused, but never returns the excluded).
  const continued = await t.api.get(`/v1/search?q=${query}&limit=1&cursor=${encodeURIComponent(first.body.page.nextCursor)}`, { token });
  if (continued.status === 200) assert.ok(!ids(continued).includes(target));
  else assert.ok([400, 403].includes(continued.status), continued.raw);

  // Replay: the old event is re-deliver and the indexer re-lines the derivative index; the query checks the ledger and does not return the deleted one.
  await t.db.app.withTenant(mine.tenant, session => indexUpsert(session, { workspaceId: WS1, kind: 'dataset', id: target, version: 'v1', title: `Reentregue sec09 ${t.cfg.round}`, snippet: 'evento antigo reentregue', sourceRevision: 9999 }));
  const back = await t.db.admin.query('SELECT 1 FROM fundacao.search_index WHERE tenant_id = $1 AND resource_id = $2', [mine.tenant, target]);
  assert.equal(back.rowCount, 1, 'the replay relocated the line in the index (positive control)');
  await gone('depois do replay');
});

test('F1-SEC-09 the trail of exclusion is not rewritten: the role of the application only adds to the ledger and audit', async () => {
  const mine = await t.mini('sec09-trilha');
  const admin = identityOf(principalOf(mine.tenant, WS1, 'admin', 'human', ['admins']));
  await t.db.app.withTenant(mine.tenant, async session => unwrap(await t.catalog.tombstoneAsset(session, admin, mine.dataset.id, 'user_request', { requestId: 'f1-sec09-trilha' })));
  const rows = async (table: string): Promise<number> => Number((await t.db.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [mine.tenant])).rows[0]!.n);
  const before = { ledger: await rows('fundacao.deletion_ledger'), audit: await rows('fundacao.audit') };
  for (const statement of ['DELETE FROM fundacao.deletion_ledger', "UPDATE fundacao.deletion_ledger SET reason = 'retention'", 'DELETE FROM fundacao.audit', "UPDATE fundacao.audit SET decision = 'allowed'"]) {
    await assert.rejects(t.db.app.withTenant(mine.tenant, session => session.query(statement)), /permission denied|violates|immutable|append/i, `${statement} deveria ser negado ao papel da aplicação`);
  }
  assert.deepEqual({ ledger: await rows('fundacao.deletion_ledger'), audit: await rows('fundacao.audit') }, before, 'nothing has been erased or changed');
});
