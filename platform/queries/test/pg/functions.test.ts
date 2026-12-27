// DAT-102b: c.s.fn() in common queries: EXECUTE, expression embedded in executable text, deleted function and nested groups.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { QueryRequest, SnapshotRef } from '@datacube/contracts-ts';
import { createFunctionsService, unwrap } from '@datacube/catalog';
import { identityWorkspace } from '@datacube/identity';
import { expandFunctionCalls } from '../../src/index.ts';
import { getArtifact, registerArtifact } from '@datacube/runs';
import { publishPolicy } from '@datacube/policy';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema } from './world.ts';
import type { QueriesWorld } from './world.ts';

let w: QueriesWorld;
let orders: { id: string; snapshot: SnapshotRef };
const ana = () => identityOf(A, 'ana', { groups: ['analysts'] });
const bia = () => identityOf(A, 'bia', { groups: ['analysts'] });
const as = <T>(fn: Parameters<typeof w.app.withTenant<T>>[1]) => w.app.withTenant(A, fn);
const register = (s: Parameters<typeof registerArtifact>[0], input: { actor: Parameters<typeof registerArtifact>[1]['actor']; requestId: string; manifest: Parameters<typeof registerArtifact>[2]['manifest']; content: string }) => registerArtifact(s, { actor: input.actor, requestId: input.requestId }, { manifest: input.manifest, content: input.content });
const fns = () => createFunctionsService({ policy: { versionKey: w.policyKey, now: () => w.clock.current }, register });
const body = (queryId: string, expr: string) => ({ queryId, sql: `SELECT ${expr} AS m FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ tenantId: A, workspaceId: WS, kind: 'dataset', id: orders.id, version: 'current' }] });
const refusal = async (p: Promise<unknown>) => { try { const v = await p as { refusal?: Refusal }; return v.refusal ?? null; } catch (e) { if (e instanceof Refusal) return e; throw e; } };
const savedSql = async (id: string) => JSON.parse((await as(s => getArtifact(s, WS, 'query', id, '1')))!.content!).sql as string;

before(async () => {
  w = await buildWorld();
  orders = await w.dataset(A, 'Pedidos', ordersSchema);
  await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
  await as(async s => {
    await w.catalog.ensureDefaultNamespaces(s, WS, { principal: ana().principal, requestId: ctx.requestId });
    const admin = adminContext(A, WS);
    for (const [kind, id] of [['catalog', 'workspace'], ['schema', 'workspace.default']]) await publishPolicy(s, admin, { policyId: 'ana-' + kind, workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: kind!, id: id! }, operations: ['read', kind === 'catalog' ? 'use_catalog' : 'use_schema', 'create_function'] });
  });
  await as(s => fns().save(s, ana(), 'workspace', 'default', 'mascara', { parameters: [{ name: 'v', type: 'string' }], returnType: 'string', language: 'sql', body: "CASE WHEN is_account_group_member('chefes') THEN v ELSE '***' END" }, null, 'fn-1', ctx));
});
after(async () => { await w.close(); });

test('c.s.fn() in query: the owner executes; who does not have EXECUTE receives ROUTINE_NOT_FOUND; the expression goes in executable text', async () => {
  unwrap(await as(s => w.queries.save(s, ana(), body('q-fn', 'workspace.default.mascara(region)'), 'k-q-fn', ctx)));
  const sql = await savedSql('q-fn');
  assert.equal(sql, 'SELECT workspace.default.mascara(region) AS m FROM "' + orders.id + '"'); // the call stays in saved text: the execution is the solver
  const expanded = await expandFunctionCalls(sql, name => as(s => w.catalog.functionForCall(s, ana(), name, ctx)), { subject: 'ana', groups: [] });
  assert.match(expanded.sql, /CASE WHEN FALSE THEN CAST\(\(region\) AS VARCHAR\) ELSE '\*\*\*' END/);
  const denied = await refusal(as(s => w.queries.save(s, bia(), body('q-fn-bia', 'workspace.default.mascara(region)'), 'k-q-fn-bia', ctx)));
  assert.equal(denied?.status, 404);
  assert.match(denied?.extras?.message ?? '', /^\[ROUTINE_NOT_FOUND\]/);
  const missing = await refusal(as(s => w.queries.save(s, ana(), body('q-fn-x', 'workspace.default.nada(region)'), 'k-q-fn-x', ctx)));
  assert.equal(missing?.extras?.message, denied?.extras?.message?.replace('mascara', 'nada'));
});

test('nested groups: member of the child group passes in is_account_group_member of the parent', async () => {
  await as(async s => { await identityWorkspace(s, WS); await s.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES($1,$2,'chefes','chefes','t'),($1,$2,'diretoria','diretoria','t') ON CONFLICT DO NOTHING", [s.tenantId, WS]); });
  const { setGroupNesting } = await import('@datacube/catalog');
  await as(s => setGroupNesting(s, WS, 'ana', true, 'chefes', 'diretoria', true));
  await assert.rejects(as(s => setGroupNesting(s, WS, 'ana', true, 'diretoria', 'chefes', true)), (e: Refusal) => e.status === 409);
  const diretor = identityOf(A, 'dora', { groups: ['analysts', 'diretoria'] });
  await as(s => publishPolicy(s, adminContext(A, WS), { policyId: 'dora-exec', workspaceId: WS, subject: { kind: 'human', id: 'dora' }, resource: { kind: 'function', id: 'workspace.default.mascara' }, operations: ['read', 'execute'] }));
  unwrap(await as(s => w.queries.save(s, diretor, body('q-fn-dora', 'workspace.default.mascara(region)'), 'k-q-fn-dora', ctx)));
  const groups = await as(s => w.catalog.nestedGroups(s, WS, diretor.principal.groups));
  assert.ok(groups.includes('chefes'));
  const expanded = await expandFunctionCalls(await savedSql('q-fn-dora'), name => as(s => w.catalog.functionForCall(s, diretor, name, ctx)), { subject: 'dora', groups });
  assert.match(expanded.sql, /CASE WHEN TRUE THEN/); // the same query saved, executed by those in the nested group
});

test('function deleted after saving: perform gives UC_DEPENDENCY_DOES_NOT_EXIST', async () => {
  const dora = identityOf(A, 'ana', { groups: ['analysts'] });
  const current = await as(s => fns().get(s, dora, 'workspace', 'default', 'mascara', ctx));
  await as(s => fns().remove(s, dora, 'workspace', 'default', 'mascara', current.revision, 'fn-del', ctx));
  const out = await as(s => w.queries.run(s, ana(), { query: { tenantId: A, workspaceId: WS, kind: 'query', id: 'q-fn', version: '1' }, parameters: {}, budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2 } } satisfies QueryRequest, 'run-q-fn', ctx));
  assert.equal(out.ok, false);
  assert.match(!out.ok ? out.refusal.extras?.message ?? '' : '', /^UC_DEPENDENCY_DOES_NOT_EXIST: \[ROUTINE_NOT_FOUND\]/);
});
