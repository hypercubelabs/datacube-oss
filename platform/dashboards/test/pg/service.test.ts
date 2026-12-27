import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { DashboardDraftRequest, DashboardVersion, DashboardWidget, SnapshotCommit } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { migrate, migrationGroups } from '@datacube/db';
import { createAppsService } from '@datacube/apps';
import { adminContext, testBudget } from '@datacube/runs/testing';
import { createDashboardsService } from '../../src/index.ts';
import { parametersForFilters, project, validateDraft } from '../../src/model.ts';
import { A, B, WS, buildWorld, ctx, identityOf, ordersSchema, worker } from '../../../queries/test/pg/world.ts';

test('the image awaits the result of the subscriber himself, re-runs his run and revalidates access', async () => {
  const w = await buildWorld();
  try {
    const owner = identityOf(A, 'ana'), reader = identityOf(A, 'bia');
    await w.allow(A, []);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), {
      policyId: 'snapshot-dashboard', workspaceId: WS, subject: { kind: 'group', id: 'analysts' },
      resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'],
    }));
    const query = unwrap(await w.app.withTenant(A, s => w.queries.save(s, owner, {
      queryId: 'snapshot-total', sql: 'SELECT 73 AS total', dialect: 'duckdb', datasets: [],
    }, 'snapshot-query', ctx)));
    const policy = { versionKey: w.policyKey, now: () => w.clock.current };
    const unsupported = async (): Promise<never> => { throw new Error('unused ontology'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy, notifier: {
      check: unsupported, checkMail: async () => {}, enqueue: unsupported, mail: unsupported,
    } });
    const draft = unwrap(await w.app.withTenant(A, s => dashboards.create(s, owner, {
      title: 'Vendas por e-mail', pages: [{ id: 'p', title: 'Página', widgets: [{ id: 'total', title: 'Total', kind: 'counter', query: query.ref, mapping: { value: 'total' } }] }],
    }, 'snapshot-dashboard', ctx)));
    const id = draft.application.ref.id;
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, owner, id, 1, 'snapshot-publish', ctx)));
    const scheduled = unwrap(await w.app.withTenant(A, s => dashboards.schedule(s, owner, id, {
      cron: '*/5 * * * *', timezone: 'UTC', subscribers: [{ kind: 'user', id: 'bia' }],
    }, published.application.revision, 'snapshot-schedule', ctx)));
    const snapshot = () => w.app.withTenant(A, s => dashboards.snapshotForSubscriber(s, reader, id, 'v1', 'snapshot-delivery', async runId => {
      const result = await w.runs.runs.getRun(s, reader, runId, ctx);
      if (!result.ok) throw result.refusal;
      return result.value.state;
    }, ctx));
    assert.deepEqual(await snapshot(), { snapshotPending: true });
    assert.deepEqual(await snapshot(), { snapshotPending: true });
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.spec.principal.subjectId, 'bia');
    const runId = claim.run.ref.id;
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, runId, claim.attempt.lease));
    const attachment = { columns: [{ name: 'total', type: 'integer', nullable: false }], rows: [['73']] };
    const hash = digest(attachment);
    const commit: SnapshotCommit = { dataset: { ...claim.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id,
      metadataDigest: hash, runId, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken,
      idempotencyKey: 'commit-snapshot', validatedOutputDigest: hash };
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, runId, commit, { key: 'commit-snapshot', requestId: 'commit-snapshot', attachment }));
    const ready = await snapshot();
    assert.match(ready.snapshotHtml ?? '', /<strong>73<\/strong>/);
    assert.deepEqual(await snapshot(), ready);
    assert.equal((await w.app.withTenant(A, s => s.query('SELECT 1 FROM aplicacoes.widget_runs WHERE app_id=$1', [id]))).rowCount, 1);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), {
      policyId: 'analysts-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['execute'],
    }));
    assert.deepEqual(await snapshot(), {});
    unwrap(await w.app.withTenant(A, s => dashboards.setSubscription(s, reader, id, false, scheduled.revision, 'snapshot-leave', ctx)));
    await assert.rejects(snapshot(), (error: unknown) => error instanceof Refusal && error.status === 404);
  } finally { await w.close(); }
});

test('dashboard preserves published, fixed query, performs as reader, refuses access and erases with tombstone; RLS in new tables', async () => {
  const w = await buildWorld();
  try {
    assert.ok(migrationGroups.includes('aplicacoes_dashboards'));
    const migrated = await migrate(w.runs.testDb.adminUrl);
    assert.deepEqual(migrated.applied, []);
    assert.ok(migrated.skipped.includes('aplicacoes_dashboards/0001_dashboards.sql'));
    const orders = await w.dataset(A, 'DashboardPedidos', ordersSchema);
    await w.allow(A, [{ id: orders.id, columns: ['id', 'region', 'amount'] }]);
    const ana = identityOf(A, 'ana'); const bia = identityOf(A, 'bia'); const bob = identityOf(A, 'bob', { groups: [] });
    await w.app.withTenant(A, async s => {
      await publishPolicy(s, adminContext(A, WS), { policyId: 'dashboard-authors', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish', 'delete'] });
      await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-dashboard', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'app' }, operations: ['read'] });
    });
    const saved = unwrap(await w.app.withTenant(A, s => w.queries.save(s, ana, { queryId: 'dashboard-totals', sql: `SELECT id, region, amount FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 'save-dashboard-query', ctx)));
    const parameterSchema = {schemaVersion:'v1',columns:[{name:'selected_region',type:'string',nullable:false}]};
    const target = unwrap(await w.app.withTenant(A,s=>w.queries.save(s,ana,{queryId:'dashboard-filtered',sql:`SELECT region, amount FROM "${orders.id}" WHERE region=$selected_region`,dialect:'duckdb',parameters:{schema:parameterSchema,schemaDigest:digest(parameterSchema)},datasets:[{...orders.snapshot.resource,version:'current'}]},'save-filtered-query',ctx)));
    // Door of ontology deliberately closed: dashboard SQL never calls it.
    const unsupported = async (): Promise<never> => { throw new Error('dashboard SQL chamou ontologia'); };
    const apps = createAppsService({ catalog: w.catalog, queries: w.queries, ontology: { queryObjects: unsupported, countObjects: unsupported }, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const dashboards = createDashboardsService({ apps, queries: w.queries, catalog: w.catalog, policy: { versionKey: w.policyKey }, now: () => w.clock.current });
    const body: DashboardDraftRequest = { title: 'Vendas', filters:[{column:'selected_region',type:'string',default:{type:'string',value:'BR'}}], pages: [{ id: 'overview', title: 'Visão geral', widgets: [{ id: 'sales', title: 'Vendas', kind: 'table', query: saved.ref, mapping: { columns: ['region', 'amount'] },crossFilter:{column:'region',filter:'selected_region'} },{id:'filtered',title:'Filtered',kind:'table',query:target.ref,mapping:{columns:['region','amount']}}] }] };
    body.pages[0]!.widgets.push(...(['area','pie','scatter','histogram'] as const).map(kind=>({id:kind,title:kind,kind,query:saved.ref,mapping:kind==='histogram'?{value:'amount',bins:10}:kind==='scatter'?{x:'id',y:['amount']}:{x:'region',y:['amount']}} as DashboardWidget)));
    const created = unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, body, 'create-dashboard', ctx)));
    const id = created.application.ref.id;
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.create(s, ana, body, 'create-dashboard', ctx))), created);
    const published = unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, id, 1, 'publish-dashboard', ctx)));
    assert.equal(published.application.ref.version, 'v1');
    assert.deepEqual(published.pages[0]!.widgets.slice(2),body.pages[0]!.widgets.slice(2));
    assert.deepEqual((published.pages[0]!.widgets[0] as {crossFilter?:unknown}).crossFilter,{column:'region',filter:'selected_region'});
    const scheduled = unwrap(await w.app.withTenant(A, s => dashboards.schedule(s, ana, id, { cron: '*/5 * * * *', timezone: 'UTC' }, 2, 'schedule-dashboard', ctx)));
    assert.equal(scheduled.publishedVersion, 'v1');
    const paused = unwrap(await w.app.withTenant(A, s => dashboards.setScheduleState(s, ana, id, 'paused', scheduled.revision, 'pause-dashboard', ctx)));
    assert.equal(paused.state, 'paused');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.setScheduleState(s, ana, id, 'paused', scheduled.revision, 'pause-dashboard', ctx))), paused, 'replay returns receipt before CAS');
    const resumed = unwrap(await w.app.withTenant(A, s => dashboards.setScheduleState(s, ana, id, 'active', paused.revision, 'resume-dashboard', ctx)));
    assert.equal(resumed.state, 'active');
    const changed: DashboardDraftRequest = { ...body, title: 'Rascunho', pages: [{ ...body.pages[0]!, widgets: [{ ...body.pages[0]!.widgets[0]!, kind: 'bar', mapping: { x: 'region', y: ['amount'] } } as DashboardWidget] }] };
    const edited = unwrap(await w.app.withTenant(A, s => dashboards.edit(s, ana, id, changed, 2, 'edit-dashboard', ctx)));
    assert.equal(edited.application.revision, 3);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'published', ctx))), published);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'v1', ctx))), published);
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.edit(s, ana, id, changed, 2, 'edit-dashboard', ctx))), edited);
    const renamed = unwrap(await w.app.withTenant(A, s => dashboards.rename(s, ana, id, { title: 'Nome novo' }, 3, ctx)));
    assert.equal(renamed.application.revision, 4);
    assert.equal((await w.app.withTenant(A, s => dashboards.list(s, bob, {}, ctx))).items.length, 1);
    assert.deepEqual(await w.app.withTenant(B, s => dashboards.list(s, identityOf(B, 'ana'), {}, ctx)), { items: [], nextCursor: null });
    assert.ok(await w.app.withTenant(A, s => dashboards.get(s, identityOf(A, 'stranger', { groups: [] }), id, 'draft', ctx)) instanceof Denied);
    await assert.rejects(w.app.withTenant(A, s => dashboards.edit(s, ana, id, body, 1, 'stale', ctx)), (e: unknown) => e instanceof Refusal && e.status === 409);
    // The Query wins v2, but the publication of the dashboard remains fixed on v1.
    unwrap(await w.app.withTenant(A, s => w.queries.saveVersion(s, ana, saved.ref.id, { queryId: saved.ref.id, sql: `SELECT id FROM "${orders.id}"`, dialect: 'duckdb', parameters: null, datasets: [{ ...orders.snapshot.resource, version: 'current' }] }, 1, 'query-v2', ctx)));
    const runRequest = { version: 'published', parameters: {}, inputs: [orders.snapshot], budget: { ...testBudget, memoryBytes: 256 * 1024 ** 2, outputBytes: 65536 } };
    const started = unwrap(await w.app.withTenant(A, s => dashboards.runWidget(s, bia, id, 'sales', runRequest, 2, 'run-dashboard', ctx)));
    assert.equal(started.query.version, '1');
    const withoutOriginal = { ...body, pages: [{ ...body.pages[0]!, widgets: [{ ...body.pages[0]!.widgets[0]!, id: 'replacement' }] }] };
    unwrap(await w.app.withTenant(A, s => dashboards.edit(s, ana, id, withoutOriginal, 4, 'replace-widget', ctx)));
    unwrap(await w.app.withTenant(A, s => dashboards.publish(s, ana, id, 5, 'publish-v2', ctx)));
    const replay = unwrap(await w.app.withTenant(A, s => dashboards.runWidget(s, bia, id, 'sales', runRequest, 2, 'run-dashboard', ctx)));
    assert.deepEqual(replay, started, 'replay should use v1 even if published=v2 has already removed widget');
    assert.deepEqual(unwrap(await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'v1', ctx))), published);
    const claim = (await w.runs.claim(A, worker))!;
    assert.equal(claim.run.ref.id, started.run.ref.id);
    assert.equal(claim.spec.principal.subjectId, 'bia');
    await w.app.withTenant(A, s => w.runs.runs.heartbeat(s, worker, WS, started.run.ref.id, claim.attempt.lease));
    // Public commit Harness, without climbing motor/worker or manufacturing lines in the internal tables.
    const attachment = { columns: [{ name: 'region', type: 'string', nullable: false }, { name: 'amount', type: 'decimal', nullable: false, precision: 38, scale: 2 }], rows: [['BR', '9007199254740993.10'], ['AR', '2.00'], ['CL', '3.00']] };
    const hash = digest(attachment);
    const commit: SnapshotCommit = { dataset: { ...started.run.ref, version: '1' }, expectedSnapshotId: null, newSnapshotId: claim.attempt.id, metadataDigest: hash, runId: started.run.ref.id, attemptId: claim.attempt.id, fencingToken: claim.attempt.lease.fencingToken, idempotencyKey: 'commit-dashboard', validatedOutputDigest: hash };
    await w.app.withTenant(A, s => w.runs.runs.commit(s, worker, WS, started.run.ref.id, commit, { key: 'commit-dashboard', requestId: 'commit-dashboard', attachment }));
    const read = { version: 'v1', resultId: started.run.ref.id, cursor: null, limit: 2 };
    const first = unwrap(await w.app.withTenant(A, s => dashboards.readWidget(s, bia, id, 'sales', read, ctx)));
    assert.equal(first.kind, 'table'); assert.ok('items' in first);
    assert.equal(first.items[0]![1]!.value, '9007199254740993.10'); assert.ok(first.nextCursor);
    const last = unwrap(await w.app.withTenant(A, s => dashboards.readWidget(s, bia, id, 'sales', { ...read, cursor: first.nextCursor }, ctx)));
    assert.ok('items' in last); assert.equal(last.items.length, 1); assert.equal(last.nextCursor, null);
    const filteredRun = unwrap(await w.app.withTenant(A,s=>dashboards.runWidget(s,bia,id,'filtered',{...runRequest,version:'v1',filterValues:{selected_region:{type:'string',value:'AR'}}},2,'run-filtered',ctx)));
    const filteredClaim=(await w.runs.claim(A,worker))!;
    assert.equal(filteredClaim.run.ref.id,filteredRun.run.ref.id);
    assert.deepEqual(filteredClaim.spec.parameters,{selected_region:{type:'string',value:'AR'}});
    assert.equal(filteredClaim.spec.principal.subjectId,'bia');
    assert.ok(await w.app.withTenant(B,s=>dashboards.get(s,identityOf(B,'bia'),id,'v1',ctx)) instanceof Denied);
    const foreign = await w.app.withTenant(A, s => dashboards.readWidget(s, ana, id, 'sales', read, ctx));
    assert.ok(foreign instanceof Denied); assert.equal(foreign.refusal.status, 403);
    const forbidden = await w.app.withTenant(A, s => dashboards.runWidget(s, bob, id, 'sales', { ...runRequest, version: 'v1' }, 2, 'bob-run', ctx));
    assert.ok(forbidden instanceof Denied); assert.deepEqual([forbidden.refusal.status, forbidden.refusal.code, forbidden.refusal.details], [403, 'forbidden', [{ field: 'widget.query', reason: 'denied' }]]);
    const audit = await w.app.withTenant(A, s => s.query("SELECT count(*)::int n FROM fundacao.audit WHERE subject_id='bob' AND decision='denied' AND resource_kind='query'"));
    assert.ok(audit.rows[0]!.n > 0, 'denial must remain in audit');
    // The owner of the Query revokes reading; neither previous data nor run receipt escape in repetition.
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'analysts-queries', workspaceId: WS, subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'query' }, operations: ['execute'] }));
    for (const value of [await w.app.withTenant(A, s => dashboards.readWidget(s, bia, id, 'sales', read, ctx)), await w.app.withTenant(A, s => dashboards.runWidget(s, bia, id, 'sales', runRequest, 2, 'run-dashboard', ctx))]) {
      assert.ok(value instanceof Denied); assert.equal(value.refusal.status, 403); assert.equal(value.refusal.details[0]?.reason, 'denied');
    }
    for (const table of ['dashboard_layouts', 'dashboard_layout_versions', 'dashboard_schedules']) {
      const flags = await w.runs.testDb.admin.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass', [`aplicacoes_dashboards.${table}`]);
      assert.deepEqual(flags.rows[0], { relrowsecurity: true, relforcerowsecurity: true });
      assert.equal((await w.app.withTenant(B, s => s.query(`SELECT * FROM aplicacoes_dashboards.${table}`))).rowCount, 0);
    }
    await assert.rejects(w.app.withTenant(A, s => s.query("UPDATE aplicacoes_dashboards.dashboard_layout_versions SET layout='[]' WHERE app_id=$1", [id])));
    await w.app.withTenant(A, async s => { const removed = await dashboards.remove(s, ana, id, 6, ctx); if (removed instanceof Denied) throw removed.refusal; });
    assert.deepEqual(await w.app.withTenant(A, s => dashboards.list(s, ana, {}, ctx)), { items: [], nextCursor: null });
    assert.ok(await w.app.withTenant(A, s => dashboards.get(s, ana, id, 'v1', ctx)) instanceof Denied);
    const ledger = await w.app.withTenant(A, s => s.query('SELECT resource_id FROM fundacao.deletion_ledger WHERE resource_kind=$1 AND resource_id=$2', ['app', id]));
    assert.equal(ledger.rowCount, 1);
  } finally { await w.close(); }
});

test('table, counter and graph mappings preserve values and refuse invalid column or counter not to scale', () => {
  const query = { tenantId: A, workspaceId: WS, kind: 'query', id: 'q', version: '1' };
  const base = { id: 'w', title: 'Vendas', query };
  const result = { kind: 'saved_query_result' as const, widgetId: 'w', items: [[{ type: 'string' as const, value: 'BR' }, { type: 'decimal' as const, value: '1.20' }]], nextCursor: null, schema: { schemaVersion: 'v1', columns: [{ name: 'region', type: 'string' as const, nullable: false }, { name: 'amount', type: 'decimal' as const, precision: 38, scale: 2, nullable: false }] }, snapshot: { resource: query, snapshotId: 's', digest: `sha256:${'a'.repeat(64)}` }, expiresAt: '2026-10-23T12:00:00Z', policyVersion: 'p1' };
  for (const kind of ['bar', 'line','area','pie'] as const) {
    const chart = project({ ...base, kind, mapping: { x: 'region', y: ['amount'] } }, result);
    assert.ok('items' in chart); assert.equal(chart.items[0]![1]!.value, '1.20');
  }
  const hist=project({...base,kind:'histogram',mapping:{value:'amount',bins:10}},result);assert.ok('items'in hist);assert.equal(hist.items[0]![0]!.value,'1.20');
  const double={...result,schema:{...result.schema,columns:[{name:'x',type:'double' as const,nullable:false},{name:'y',type:'double' as const,nullable:false}]},items:[[{type:'double' as const,value:'1.25'},{type:'double' as const,value:'3.5'}]]};
  assert.equal(project({...base,kind:'scatter',mapping:{x:'x',y:['y']}},double).kind,'scatter');
  assert.throws(()=>project({...base,kind:'scatter',mapping:{x:'region',y:['amount']}},result),Refusal);
  const counter = project({ ...base, kind: 'counter', mapping: { value: 'amount' } }, result);
  assert.equal(counter.kind, 'counter'); assert.ok('value' in counter); assert.equal(counter.value.value, '1.20');
  assert.throws(() => project({ ...base, kind: 'counter', mapping: { value: 'amount' } }, { ...result, items: [...result.items, ...result.items] }), (e: unknown) => e instanceof Refusal && e.status === 422);
  assert.throws(() => project({ ...base, kind: 'table', mapping: { columns: ['secret'] } }, result), (e: unknown) => e instanceof Refusal && e.status === 422);
});

test('global filters preserve typing, set the pattern and refuse undeclared field or type', () => {
  const dashboard: DashboardVersion = { application: { ref: { tenantId: A, workspaceId: WS, kind: 'app', id: 'd', version: 'draft' }, kind: 'dashboard', title: 'D', documentDigest: `sha256:${'a'.repeat(64)}`, bindings: [], release: null, state: 'draft', revision: 1 }, pages: [], filters: [{ column: 'region', type: 'string', default: { type: 'string', value: 'BR' } }], documentDigest: `sha256:${'a'.repeat(64)}` };
  assert.deepEqual(parametersForFilters(dashboard, {}), { region: { type: 'string', value: 'BR' } });
  assert.deepEqual(parametersForFilters(dashboard, {}, { region: { type: 'string', value: 'AR' } }), { region: { type: 'string', value: 'AR' } });
  assert.throws(() => parametersForFilters(dashboard, {}, { region: { type: 'integer', value: '1' } }), Refusal);
  assert.throws(() => parametersForFilters(dashboard, { region: { type: 'string', value: 'x' } }), Refusal);
});

test('cross-filter valida binding and mapping in the public contract',()=>{
 const query={tenantId:A,workspaceId:WS,kind:'query',id:'q',version:'1'},w={id:'w',title:'W',kind:'table',query,mapping:{columns:['region']},crossFilter:{column:'region',filter:'selected_region'}},body={title:'D',filters:[{column:'selected_region',type:'string',default:{type:'string',value:''}}],pages:[{id:'p',title:'P',widgets:[w]}]};
 assert.deepEqual(validateDraft(body,A,WS),body);
 for(const crossFilter of [{column:'secret',filter:'selected_region'},{column:'region',filter:'unknown'}])assert.throws(()=>validateDraft({...body,pages:[{...body.pages[0],widgets:[{...w,crossFilter}]}]},A,WS),Refusal);
});
