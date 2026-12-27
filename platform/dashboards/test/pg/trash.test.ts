// Dashboard Recycle Bin (DAT-55): Move to Trash takes the dashboard from Home, GET /v1/dashboards and reading; appears in Trash with type and path of origin;
// Restore returns to the same place with the same document; Permanently delete follows the tone (ledger) and never returns. The deletion by API (remove) continues direct.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import type { DashboardDraftRequest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { createAppsService } from '@datacube/apps';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { createDashboardsService } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, identityOf, ordersSchema } from '../../../queries/test/pg/world.ts';

test('dashboard in the trash: disappear everything, appears in Trash with type and origin, restores equal and disappears once and for all when deleting', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'), bia = identityOf(A, 'bia', { groups: ['outsiders'] });
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'dashboard-authors', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] }));
    const unsupported = async (): Promise<never> => { throw new Error('ontologia fechada'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const home = await w.app.withTenant(A, s => ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: adminContext(A, WS).actor, requestId: 'seed' }));
    const text = { id: 'nota', title: 'Nota', kind: 'text' as const, markdown: '# Olá', layout: { x: 0, y: 0, w: 6, h: 2 } };
    const body: DashboardDraftRequest = { title: 'Painel lixo', pages: [{ id: 'p', title: 'Página', widgets: [text] }] };
    const one = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, body, 'k-1', ctx)));
    const two = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { ...body, title: 'Painel fica' }, 'k-2', ctx)));
    const id = one.application.ref.id;
    const names = async () => unwrap(await w.app.withTenant(A, s => w.catalog.listFolder(s, ana, home.homeId, {}, ctx))).items.map(i => i.name).filter(n => n !== 'Drafts').sort();
    assert.deepEqual(await names(), ['Painel fica', 'Painel lixo']);

    // Without writing: 404, nothing changes. Owner: goes to the dumpster, with the new revision.
    assert.ok(await w.app.withTenant(A, s => w.catalog.trashEntry(s, bia, id, undefined, ctx)) instanceof Denied);
    const trashed = unwrap(await w.app.withTenant(A, s => w.catalog.trashEntry(s, ana, id, undefined, ctx)));
    assert.deepEqual([trashed.kind, trashed.appKind, trashed.ref.id], ['app', 'dashboard', id]);
    assert.deepEqual(await names(), ['Painel fica']);
    assert.ok((await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'draft', ctx))) instanceof Denied);
    const listed = await w.app.withTenant(A, s => dashboards.list(s, ana, {}, ctx));
    assert.deepEqual(listed.items.map(item => item.ref.id), [two.application.ref.id]);
    const trash = unwrap(await w.app.withTenant(A, s => w.catalog.listTrash(s, ana, {}, ctx)));
    assert.deepEqual(trash.items.map(item => [item.kind, item.appKind, item.name, item.path, item.contains]), [['app', 'dashboard', 'Painel lixo', '/Users/ana@example.invalid', 1]]);

    // Restore: same place, same document, back to the lists.
    const back = unwrap(await w.app.withTenant(A, s => w.catalog.restoreFromTrash(s, ana, id, undefined, ctx)));
    assert.equal(back.parent?.id, home.homeId);
    assert.deepEqual(await names(), ['Painel fica', 'Painel lixo']);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'draft', ctx))).pages, one.pages);
    assert.equal((await w.app.withTenant(A, s => dashboards.list(s, ana, {}, ctx))).items.length, 2);

    // Delete for good: ledger, never comes back, and the list doesn't see it.
    unwrap(await w.app.withTenant(A, s => w.catalog.trashEntry(s, ana, id, undefined, ctx)));
    assert.equal(unwrap(await w.app.withTenant(A, s => w.catalog.purgeTrashItem(s, ana, id, ctx))).purged, 1);
    assert.ok(await w.app.withTenant(A, s => w.catalog.restoreFromTrash(s, ana, id, undefined, ctx)) instanceof Denied);
    assert.equal((await w.app.withTenant(A, s => s.query("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='app' AND resource_id=$1", [id]))).rowCount, 1);
    assert.ok((await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'draft', ctx))) instanceof Denied);
    assert.deepEqual((await w.app.withTenant(A, s => dashboards.list(s, ana, {}, ctx))).items.map(item => item.ref.id), [two.application.ref.id]);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => w.catalog.listTrash(s, ana, {}, ctx))).items, []);
  } finally { await w.close(); }
});

test('widget with query in Recycle Bin or deleted for good: the owner and the deleted person receive the reason; the others continue without permission', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'), bob = identityOf(A, 'bob', { groups: [] });
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'dashboard-authors', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] });
    });
    const orders = await w.dataset(A, 'PedidosLixo', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    const unsupported = async (): Promise<never> => { throw new Error('ontologia fechada'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'painel-lixo', sql: `SELECT region, amount FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'k-painel-lixo', ctx)));
    const body: DashboardDraftRequest = { title: 'Painel com consulta', pages: [{ id: 'p', title: 'Página', widgets: [{ id: 'vendas', title: 'Vendas', kind: 'table', query: saved.ref, mapping: { columns: ['region', 'amount'] } }] }] };
    const id = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, body, 'k-painel', ctx))).application.ref.id;
    const read = (who: typeof ana) => w.app.withTenant(A, s => dashboards.readWidget(s, who, id, 'vendas', { version: 'draft', resultId: 'sem-run', cursor: null, limit: 1 }, ctx));
    const refusal = (value: unknown) => { assert.ok(value instanceof Denied); return [value.refusal.status, value.refusal.code, value.refusal.details]; };

    unwrap(await w.app.withTenant(A, s => w.catalog.trashEntry(s, ana, 'painel-lixo', undefined, ctx)));
    assert.deepEqual(refusal(await read(ana)), [409, 'query_in_trash', [{ field: 'widget.query', reason: 'conflict' }]]);
    const runRequest = { version: 'draft', parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65536 } };
    assert.deepEqual(refusal(await w.app.withTenant(A, s => dashboards.runWidget(s, ana, id, 'vendas', runRequest, 1, 'k-run-lixo', ctx))), [409, 'query_in_trash', [{ field: 'widget.query', reason: 'conflict' }]]);
    assert.deepEqual(refusal(await read(bob)), [403, 'forbidden', [{ field: 'widget.query', reason: 'denied' }]]);

    unwrap(await w.app.withTenant(A, s => w.catalog.purgeTrashItem(s, ana, 'painel-lixo', ctx)));
    assert.deepEqual(refusal(await read(ana)), [404, 'not_found', [{ field: 'widget.query', reason: 'invalid' }]]);
    assert.deepEqual(refusal(await read(bob)), [403, 'forbidden', [{ field: 'widget.query', reason: 'denied' }]]);
  } finally { await w.close(); }
});
