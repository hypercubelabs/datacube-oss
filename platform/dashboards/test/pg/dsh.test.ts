import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, ensureWorkspaceHome, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { DashboardDraftRequest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { createAppsService } from '@datacube/apps';
import { nextOccurrenceInZone } from '@datacube/jobs';
import { adminContext } from '@datacube/runs/testing';
import { createDashboardsService } from '../../src/index.ts';
import { A, WS, buildWorld, ctx, identityOf } from '../../../queries/test/pg/world.ts';

// DAT-276 (front DSH): List filters (Popular, Location), Data tab datasets, Discard changes, Unpublish and agenda spindle.
test('DSH: Popular Filter List and Location, datasets stay in draft, Discard back to published, Unpublish removes version and the schedule uses spindle', async () => {
  const w = await buildWorld();
  try {
    const ana = identityOf(A, 'ana'), bob = identityOf(A, 'bob', { groups: [] });
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'dsh-authors', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'dsh-reader', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] });
    });
    const unsupported = async (): Promise<never> => { throw new Error('ontologia fechada'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const text = { id: 'nota', title: 'Nota', kind: 'text' as const, markdown: '# Vendas' };
    const dataset = { tenantId: A, workspaceId: WS, kind: 'query', id: 'q-vendas', version: '1' };
    const body: DashboardDraftRequest = { title: 'Solto', pages: [{ id: 'p', title: 'Página', widgets: [text] }] };
    const run = <T>(fn: (s: Parameters<Parameters<typeof w.app.withTenant>[1]>[0]) => Promise<T>) => w.app.withTenant(A, fn);

    // Location: one loose dashboard and another at Home; parentId only brings what is in the folder (with subfolders).
    const loose = unwrap(await run(s => dashboards.create(s, ana, body, 'dsh-loose', ctx)));
    const home = await run(s => ensureWorkspaceHome(s, WS, { subjectId: 'ana', email: 'ana@example.invalid' }, { principal: adminContext(A, WS).actor, requestId: 'dsh-home' }));
    const inHome = unwrap(await run(s => dashboards.create(s, ana, { ...body, title: 'Na Home', datasets: [dataset] }, 'dsh-home', ctx)));
    const looseId = loose.application.ref.id, id = inHome.application.ref.id;
    const names = async (query: Parameters<typeof dashboards.list>[2], who = ana) => unwrap(await run(s => dashboards.list(s, who, query, ctx))).items.map(item => item.title);
    assert.deepEqual(await names({ parentId: home.homeId }), ['Na Home']);
    assert.deepEqual((await names({})).sort(), ['Na Home', 'Solto']);
    await assert.rejects(run(s => dashboards.list(s, ana, { parentId: 'não/válido' }, ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);

    // Popular: only what someone has opened in the last 30 days, most seen first; those who do not read do not see.
    const opened = (subject: string, app: string, at: Date) => run(s => s.query("INSERT INTO fundacao.user_activity (tenant_id,workspace_id,subject_id,activity,resource_kind,resource_id,at) VALUES ($1,$2,$3,'recent','app',$4,$5)", [A, WS, subject, app, at]));
    await opened('ana', looseId, w.clock.current); await opened('bob', looseId, w.clock.current);
    await opened('ana', id, new Date(w.clock.current.getTime() - 40 * 86_400_000));
    assert.deepEqual(await names({ popular: true }), ['Solto']);
    await opened('carol', id, w.clock.current);
    assert.deepEqual(await names({ popular: true, sort: 'name' }), ['Solto', 'Na Home']);
    await run(s => s.query("UPDATE fundacao.user_activity SET at=$1 WHERE subject_id='ana' AND resource_id=$2", [w.clock.current, id]));
    assert.deepEqual(await names({ popular: true, sort: 'name' }), ['Na Home', 'Solto']);
    assert.deepEqual(await names({ popular: true }, identityOf(A, 'ninguem', { groups: [] })), []);

    // Datasets tab Data: return in draft and do not accept query from another workspace or repeated.
    assert.deepEqual(inHome.datasets, [dataset]);
    await assert.rejects(run(s => dashboards.create(s, ana, { ...body, datasets: [{ ...dataset, workspaceId: 'outro' }] }, 'dsh-foreign', ctx)), (e: unknown) => e instanceof Refusal && e.status === 403);
    await assert.rejects(run(s => dashboards.create(s, ana, { ...body, datasets: [dataset, dataset] }, 'dsh-twice', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);

    // Discard changes: no publication there is nowhere to go back; then title, pages and datasets return to the published.
    await assert.rejects(run(s => dashboards.discard(s, ana, id, 1, 'dsh-discard-0', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409 && e.code === 'invalid_transition');
    const published = unwrap(await run(s => dashboards.publish(s, ana, id, 1, 'dsh-publish', ctx)));
    const edited = unwrap(await run(s => dashboards.edit(s, ana, id, { title: 'Mudado', pages: [{ id: 'p', title: 'Outra', widgets: [{ ...text, markdown: 'novo' }] }] }, published.application.revision, 'dsh-edit', ctx)));
    assert.equal(edited.datasets, undefined);
    const refusedDiscard = await run(s => dashboards.discard(s, bob, id, edited.application.revision, 'dsh-discard-bob', ctx));
    assert.ok(refusedDiscard instanceof Denied && refusedDiscard.refusal.status === 404);
    await assert.rejects(run(s => dashboards.discard(s, ana, id, published.application.revision, 'dsh-discard-stale', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409);
    const discarded = unwrap(await run(s => dashboards.discard(s, ana, id, edited.application.revision, 'dsh-discard', ctx)));
    assert.equal(discarded.application.title, 'Na Home'); assert.deepEqual(discarded.pages, published.pages); assert.deepEqual(discarded.datasets, [dataset]);
    assert.equal(discarded.application.revision, edited.application.revision + 1);
    assert.deepEqual(unwrap(await run(s => dashboards.discard(s, ana, id, edited.application.revision, 'dsh-discard', ctx))), discarded);

    // Schedule in the chosen spindle; invalid spindle is 400; subscriber outside of {kind,id} format is 400; no notifications on installation, subscribers are 503; non-book reader.
    const scheduleBody = { cron: '0 6 * * *', timezone: 'America/Sao_Paulo' };
    const live = unwrap(await run(s => dashboards.get(s, ana, id, 'published', ctx)));
    await assert.rejects(run(s => dashboards.schedule(s, ana, id, { ...scheduleBody, timezone: 'Lua/Base' }, live.application.revision, 'dsh-tz-bad', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(run(s => dashboards.schedule(s, ana, id, { ...scheduleBody, subscribers: ['equipe-email'] }, live.application.revision, 'dsh-subscribers-bad', ctx)), (e: unknown) => e instanceof Refusal && e.status === 400);
    await assert.rejects(run(s => dashboards.schedule(s, ana, id, { ...scheduleBody, subscribers: [{ kind: 'destination', id: 'equipe-email' }] }, live.application.revision, 'dsh-subscribers', ctx)), (e: unknown) => e instanceof Refusal && e.status === 503 && e.details[0]?.field === 'subscribers');
    const readerSchedule = await run(s => dashboards.schedule(s, bob, id, scheduleBody, live.application.revision, 'dsh-tz-bob', ctx));
    assert.ok(readerSchedule instanceof Denied && readerSchedule.refusal.status === 404);
    const scheduled = unwrap(await run(s => dashboards.schedule(s, ana, id, scheduleBody, live.application.revision, 'dsh-tz', ctx)));
    assert.equal(scheduled.timezone, 'America/Sao_Paulo');
    assert.equal(scheduled.nextRunAt, nextOccurrenceInZone('0 6 * * *', w.clock.current, 'America/Sao_Paulo').toISOString());
    assert.notEqual(scheduled.nextRunAt, nextOccurrenceInZone('0 6 * * *', w.clock.current, 'UTC').toISOString());

    // Unpublish: only who publishes; with the current revision; the published version goes away, the draft stays and the schedule is paused.
    const refusedUnpublish = await run(s => dashboards.unpublish(s, bob, id, discarded.application.revision, 'dsh-unpub-bob', ctx));
    assert.ok(refusedUnpublish instanceof Denied && refusedUnpublish.refusal.status === 404);
    await assert.rejects(run(s => dashboards.unpublish(s, ana, id, edited.application.revision, 'dsh-unpub-stale', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409);
    const unpublished = unwrap(await run(s => dashboards.unpublish(s, ana, id, discarded.application.revision, 'dsh-unpub', ctx)));
    assert.equal(unpublished.application.release, null); assert.equal(unpublished.application.title, 'Na Home');
    assert.deepEqual(unwrap(await run(s => dashboards.unpublish(s, ana, id, discarded.application.revision, 'dsh-unpub', ctx))), unpublished);
    for (const selector of ['published', 'v1']) { const gone = await run(s => dashboards.get(s, bob, id, selector, ctx)); assert.ok(gone instanceof Denied && gone.refusal.status === 404); }
    assert.deepEqual(unwrap(await run(s => dashboards.get(s, ana, id, 'draft', ctx))), unpublished);
    assert.equal((await run(s => s.query<{ state: string }>('SELECT state FROM aplicacoes_dashboards.dashboard_schedules WHERE app_id=$1', [id]))).rows[0]!.state, 'paused');
    await assert.rejects(run(s => dashboards.unpublish(s, ana, id, unpublished.application.revision, 'dsh-unpub-again', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409 && e.code === 'invalid_transition');
    await assert.rejects(run(s => dashboards.discard(s, ana, id, unpublished.application.revision, 'dsh-discard-unpub', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409);
    // Re-published creates the next version and re-serves.
    const again = unwrap(await run(s => dashboards.publish(s, ana, id, unpublished.application.revision, 'dsh-publish-2', ctx)));
    assert.equal(again.application.ref.version, 'v2');
    assert.equal(unwrap(await run(s => dashboards.get(s, bob, id, 'published', ctx))).application.ref.version, 'v2');
    assert.equal(unwrap(await run(s => dashboards.get(s, ana, id, 'draft', ctx))).application.release?.version, 'v2');
  } finally { await w.close(); }
});
