import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { DashboardDraftRequest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { createAppsService } from '@datacube/apps';
import { adminContext } from '@datacube/runs/testing';
import { backfillDashboardFiles, createDashboardsService } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, identityOf } from '../../../queries/test/pg/world.ts';

test('widget text and dashboards at Home: creation, Workspace listing, run refusal and idempotent backfill', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana');
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'dashboard-authors', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] }));
    const unsupported = async (): Promise<never> => { throw new Error('ontologia fechada'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const text = { id: 'nota', title: 'Nota', kind: 'text' as const, markdown: '# Olá\n\nTexto **livre**', layout: { x: 0, y: 0, w: 6, h: 2 } };
    const body: DashboardDraftRequest = { title: 'Só texto', pages: [{ id: 'p', title: 'Página', widgets: [text] }] };

    // Without a limit: born loose (previous behavior) and only with text.
    const loose = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, body, 'k-loose', ctx)));
    assert.deepEqual(loose.pages[0]!.widgets[0], text);
    const looseId = loose.application.ref.id;
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, looseId, 1, 'k-pub', ctx)));
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.get(s, ana, looseId, 'published', ctx))), published);
    // Text does not execute or read result.
    await assert.rejects(w.app.withTenant(A, s => dashboards.runWidget(s, ana, looseId, 'nota', { version: 'draft', parameters: {}, inputs: [], budget: { cpuMillis: 1, memoryBytes: 1, timeoutSeconds: 1, inputBytes: 0, outputBytes: 0, egressHosts: [], maxCalls: 0 } }, 2, 'k-run', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(w.app.withTenant(A, s => dashboards.readWidget(s, ana, looseId, 'nota', { version: 'draft', cursor: null, limit: 10, resultId: 'x' }, ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    // parentId only applies in creation; too long markdown is refused.
    await assert.rejects(w.app.withTenant(A, s => dashboards.edit(s, ana, looseId, { ...body, parentId: 'x' }, 2, 'k-edit', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(w.app.withTenant(A, s => dashboards.create(s, ana, { ...body, pages: [{ ...body.pages[0]!, widgets: [{ ...text, markdown: 'x'.repeat(20001) }] }] }, 'k-big', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);

    // With Home: the new dashboard enters it, repeated name wins suffix, and the listing says it is dashboard.
    const home = await w.app.withTenant(A, s => ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: adminContext(A, WS).actor, requestId: 'seed' }));
    const first = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { ...body, title: 'Painel' }, 'k-home-1', ctx)));
    const second = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, { ...body, title: 'Painel' }, 'k-home-2', ctx)));
    const page = unwrap(await w.app.withTenant(A, s => w.catalog.listFolder(s, ana, home.homeId, {}, ctx)));
    const apps_ = page.items.filter(i => i.kind === 'app');
    assert.deepEqual(apps_.map(i => [i.name, i.appKind]).sort((a, b) => a[0]!.localeCompare(b[0]!)), [['Painel', 'dashboard'], ['Painel (1)', 'dashboard']]);
    assert.deepEqual(apps_.map(i => i.ref.id).sort(), [first.application.ref.id, second.application.ref.id].sort());
    // Anyone who can't read the app doesn't see it in the folder.
    const stranger = identityOf(A, 'stranger', { groups: [] });
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'stranger-home', workspaceId: WS, subject: { kind: 'human', id: 'stranger' }, resource: { kind: 'folder', id: home.homeId }, operations: ['read'] }));
    const hidden = await w.app.withTenant(A, s => w.catalog.listFolder(s, stranger, home.homeId, {}, ctx));
    assert.ok(hidden instanceof Denied || hidden.items.every(i => i.kind !== 'app'));

    // Backfill: Take the loose dashboard to the home of the owner, once.
    const actor = { principal: adminContext(A, WS).actor, requestId: 'backfill' };
    const homes = new Map([['ana', home.homeId]]);
    assert.deepEqual(await w.app.withTenant(A, s => backfillDashboardFiles(s, WS, homes, actor)), [looseId]);
    assert.deepEqual(await w.app.withTenant(A, s => backfillDashboardFiles(s, WS, homes, actor)), []);
    assert.deepEqual(await w.app.withTenant(A, s => backfillDashboardFiles(s, WS, new Map(), actor)), []);
    const after = unwrap(await w.app.withTenant(A, s => w.catalog.listFolder(s, ana, home.homeId, {}, ctx)));
    assert.equal(after.items.filter(i => i.kind === 'app').length, 3);
  } finally { await w.close(); }
});
