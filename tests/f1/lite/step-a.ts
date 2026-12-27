// Step (a) of the script: Ana (tenant A) reads the dataset of A; the tenant B, by ID, search and cursor, receives nothing; revoke Ana denies the next reading.
// Synthetic data of the gate (the sown world of the gate) and the actual API by gateway. Criteria: F1-SEC-01, 02 and 03.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { revoke } from '../../../platform/identity/src/index.ts';
import { assertProblem, shape } from '../support/http.ts';
import { Tools, WS1, loadFixture } from '../support/world.ts';
import { check, runStep } from './steps.ts';

export async function stepA(t: Tools) {
  const f = loadFixture();
  return runStep('a', 'Passo (a): quem pode ler o quê (tenants, busca, cursor e revogação)', ['F1-SEC-01', 'F1-SEC-02', 'F1-SEC-03'], async checks => {
    const ana = t.token('ana', f.tenantA);
    const zed = t.token('zed', f.tenantB);

    await check(checks, 'Ana lê o dataset de A e só vê as colunas e linhas que a regra permite (4 linhas, sem a coluna "margem")', async () => {
      const reply = await t.api.get(`/v1/results/${f.sales.resultId}`, { token: ana });
      assert.equal(reply.status, 200, `Ana's reading answered ${reply.status}`);
      assert.deepEqual(reply.body.schema.columns.map((column: { name: string }) => column.name), ['regiao', 'valor'], 'visible columns');
      assert.equal(reply.body.rows.length, 4, 'visible lines');
      assert.ok(!reply.raw.includes('margem') && !reply.raw.includes('leste'), 'nothing that is private in the answer');
    });

    await check(checks, 'o tenant B, pelo ID do dataset de A, não recebe nada (a recusa é igual à de um ID que não existe)', async () => {
      const nothing = shape(assertProblem(await t.api.get(`/v1/results/${randomUUID()}`, { token: zed }), 404, 'not_found'));
      for (const path of [`/v1/results/${f.sales.resultId}`, `/v1/assets/${f.sales.id}`, `/v1/datasets/${f.sales.id}/versions/${f.sales.snapshot.snapshotId}`]) {
        assert.deepEqual(shape(assertProblem(await t.api.get(path, { token: zed }), 404, 'not_found')), nothing, `${path}: equals "does not exist"`);
      }
    });

    await check(checks, 'o tenant B, na busca, vê só o que é dele (nenhum item de A)', async () => {
      const reply = await t.api.get(`/v1/search?q=F1%20${f.round}`, { token: zed });
      assert.equal(reply.status, 200, `the search answered ${reply.status}`);
      assert.deepEqual(reply.body.items.map((item: { resource: { id: string } }) => item.resource.id), [f.tenantBSales.id], 'only the dataset of B');
      for (const own of [f.sales.id, f.alfa.id, f.secret.id]) assert.ok(!reply.raw.includes(own), 'no A id in search of B');
    });

    await check(checks, 'o cursor de Ana não serve para o tenant B (recusado, sem nenhuma linha)', async () => {
      const first = await t.api.get(`/v1/search?q=F1%20${f.round}&limit=1`, { token: ana });
      const cursor = first.body.page.nextCursor as string;
      assert.ok(cursor, 'Ana received a cursor');
      const stolen = await t.api.get(`/v1/search?q=F1%20${f.round}&limit=1&cursor=${encodeURIComponent(cursor)}`, { token: zed });
      assertProblem(stolen, 400, 'invalid_schema');
      assert.ok(!('items' in stolen.body), 'no items in refusal');
    });

    await check(checks, 'revogar Ana nega a próxima leitura: a regra revogada, o token revogado e o membro revogado', async () => {
      const mine = await t.mini('lite-a');
      const jti = randomUUID();
      const token = mine.token(mine.reader, { jti });
      const path = `/v1/results/${mine.dataset.resultId}`;
      assert.equal((await t.api.get(path, { token })).status, 200, 'before: read');
      await t.db.app.withTenant(mine.tenant, session => revoke(session, { actor: t.installer(mine.tenant), requestId: 'lite-a' }, { subjectId: mine.reader, refs: [{ kind: 'jti', value: jti }], reason: 'security', expiresAt: new Date(Date.now() + 600_000) }));
      assertProblem(await t.api.get(path, { token }), 401, 'unauthenticated');
      const other = mine.token(mine.reader);
      assert.equal((await t.api.get(path, { token: other })).status, 200, 'another token of the same person still reads');
      await mine.revokeRead();
      assertProblem(await t.api.get(path, { token: other }), 404, 'not_found');
      await t.revokeMember(mine.tenant, WS1, mine.reader);
      assertProblem(await t.api.get(path, { token: other }), 403, 'forbidden');
    });
  });
}
