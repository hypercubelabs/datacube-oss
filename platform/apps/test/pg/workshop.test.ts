import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { AppDraftRequest, ParameterValues } from '@datacube/contracts-ts';
import { createQueriesService } from '@datacube/queries';
import { createRunsService } from '@datacube/runs';
import { createAppsService } from '../../src/index.ts';
import type { AppsService } from '../../src/index.ts';
import { A, B, WS, buildWorld, ctx, human, modeler } from '../../../actions/test/pg/world.ts';
import type { World } from '../../../actions/test/pg/world.ts';
let w: World, apps: AppsService;
const type = { tenantId: A, workspaceId: WS, kind: 'object-type', id: 'delivery', version: 'current' };
const draft = (title = 'Entregas'): AppDraftRequest => ({ kind: 'operational', title,
  variables: [{ name: 'selected', kind: 'selection', objectType: type }, { name: 'carrier', kind: 'filter', valueType: 'string' }, { name: 'newDate', kind: 'filter', valueType: 'date' }],
  pages: [{ id: 'triage', title: 'Triagem', sections: [{ id: 'main', title: 'Principal', widgets: ['table', 'property', 'filter', 'chart', 'action'] }] }],
  widgets: [
    { id: 'table', title: 'Entregas', kind: 'object_table', query: { type, filters: [], select: ['deliveryId', 'carrier'], orderBy: [{ property: 'deliveryId', direction: 'asc' }], cursor: null, limit: 20 }, selectionVariable: 'selected', filterBindings: [{ property: 'carrier', operator: 'eq', variable: 'carrier' }] },
    { id: 'property', title: 'Data', kind: 'property', query: { type }, property: 'operationalDate', selectionVariable: 'selected' },
    { id: 'filter', title: 'Transportadora', kind: 'filter', query: { type, filters: [] }, property: 'carrier', variable: 'carrier' },
    { id: 'chart', title: 'Por transportadora', kind: 'chart', query: { type, filters: [] }, property: 'carrier', chartType: 'bar', filterBindings: [{ property: 'carrier', operator: 'eq', variable: 'carrier' }] },
    { id: 'action', title: 'Propor data', kind: 'action_button', query: { type }, definition: { ...type, kind: 'action', id: 'alterar-data-entrega', version: 'v1' }, selectionVariable: 'selected', input: {}, inputBindings: [{ parameter: 'delivery', variable: 'selected' }, { parameter: 'newDate', variable: 'newDate' }] },
  ] });
const ana = () => human('ana', A, ['planners']);
const read = (id: string, widget: string, state: ParameterValues = {}, who = ana()) => w.run(A, s => apps.readWidget(s, who, id, widget, { version: 'published', cursor: null, limit: 100, resultId: null, state }, ctx));
const create = (key: string) => w.run(A, async s => unwrap(await apps.create(s, modeler(), draft(), key, ctx)));
before(async () => {
  w = await buildWorld(); await w.seed(A); await w.register(A);
  const policy = { versionKey: w.policyKey };
  apps = createAppsService({ policy, catalog: w.catalog, ontology: w.ontology, workshopOntology: w.ontology, actions: w.actions, queries: createQueriesService({ policy, catalog: w.catalog, runs: createRunsService({ policy }) }) });
  await w.rule(A, { policyId: 'workshop-authors', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'app' }, operations: ['create', 'read', 'write', 'publish'] });
  for (const subject of ['ana', 'lia', 'blind']) await w.rule(A, { policyId: `${subject}-apps`, subject: { kind: 'human', id: subject }, resource: { kind: 'app' }, operations: ['read'] });
});
after(async () => { await w?.close(); });

test('Table, filter, chart and property widgets respect reader identity, isolated state, pages and immutable version 1', async () => {
  const app = await create('widgets'), id = app.application.ref.id;
  const pub = unwrap(await w.run(A, s => apps.publish(s, modeler(), id, 1, 'widgets-pub', ctx)));
  const table = unwrap(await read(id, 'table')); assert.equal(table.kind, 'object_table');
  if (table.kind !== 'object_table') return;
  assert.ok(table.items.length > 1);
  const first = table.items[0]!;
  const selected: ParameterValues = { selected: { type: 'string', value: first.object.objectId } };
  const prop = unwrap(await read(id, 'property', selected)); assert.equal(prop.kind, 'property');
  assert.ok(prop.kind === 'property' && prop.object?.objectId === first.object.objectId);
  const filter = unwrap(await read(id, 'filter')); assert.ok(filter.kind === 'filter' && filter.values.length);
  const state = { carrier: first.properties.carrier! };
  const filtered = unwrap(await read(id, 'table', state));
  assert.ok(filtered.kind === 'object_table' && filtered.items.every(i => i.properties.carrier?.value === state.carrier.value));
  const chart = unwrap(await read(id, 'chart', state));
  assert.ok(chart.kind === 'chart' && chart.values.length === 1 && chart.values[0]!.count === (filtered.kind === 'object_table' ? filtered.count : -1));
  assert.deepEqual(await read(id, 'table'), table);
  assert.ok(await read(id, 'table', {}, human('blind')) instanceof Denied);
  assert.ok(await read(id, 'property', selected, human('blind')) instanceof Denied);
  await assert.rejects(read(id, 'property', { selected: { type: 'string', value: 'order:PED-1001' } }), Refusal);
  await assert.rejects(read(id, 'table', { injected: { type: 'string', value: 'x' } }), Refusal);
  await w.rule(A, { policyId: 'limited-delivery', subject: { kind: 'human', id: 'limited' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read'], allowedColumns: ['deliveryId'] });
  await w.rule(A, { policyId: 'limited-app', subject: { kind: 'human', id: 'limited' }, resource: { kind: 'app', id }, operations: ['read'] });
  assert.ok(await read(id, 'property', selected, human('limited')) instanceof Denied);
  await assert.rejects(read(id, 'chart', {}, human('limited')), Refusal);
  await w.run(A, s => apps.edit(s, modeler(), id, draft('Editado'), 2, 'widgets-edit', ctx));
  assert.deepEqual(unwrap(await w.run(A, s => apps.get(s, ana(), id, 'v1', ctx))), pub);
  assert.ok(await w.run(B, s => apps.get(s, human('ana', B), id, 'draft', ctx)) instanceof Denied);
});

// DAT-128: metric, timeline, form and conversation; one widget follows the selected object in another.
const extra = (): AppDraftRequest => {
  const base = draft('Entregas 2');
  const follow = [{ property: 'carrier', variable: 'selected', sourceProperty: 'carrier' }];
  return { ...base,
    pages: [{ id: 'p', title: 'P', sections: [{ id: 's', title: 'S', widgets: [...base.widgets.map(x => x.id), 'metric', 'count', 'timeline', 'form', 'chat'] }] }],
    widgets: [...base.widgets,
      { id: 'metric', title: 'Atraso', kind: 'metric', query: { type, filters: [] }, op: 'sum', property: 'delayDays', selectionBindings: follow },
      { id: 'count', title: 'Total', kind: 'metric', query: { type, filters: [] }, op: 'count' },
      { id: 'timeline', title: 'Promessas', kind: 'timeline', query: { type, filters: [] }, property: 'promisedDate', labelProperty: 'deliveryId', direction: 'asc', selectionBindings: follow },
      { id: 'form', title: 'Registrar', kind: 'form', query: { type }, definition: { ...type, kind: 'action', id: 'alterar-data-entrega', version: 'v1' }, selectionVariable: 'selected' },
      { id: 'chat', title: 'Assistente', kind: 'agent_chat', agentId: 'agent-1' },
    ] };
};
test('new widgets read with the identity of those who see and react to selection; invalid config is refused', async () => {
  const app = unwrap(await w.run(A, async s => apps.create(s, modeler(), extra(), 'extra', ctx))), id = app.application.ref.id;
  await w.run(A, s => apps.publish(s, modeler(), id, 1, 'extra-pub', ctx));
  const all = unwrap(await read(id, 'count')); assert.ok(all.kind === 'metric' && Number(all.value) > 1 && all.exact);
  const table = unwrap(await read(id, 'table')); assert.ok(table.kind === 'object_table');
  const first = table.items[0]!, carrier = first.properties.carrier!.value;
  const selected: ParameterValues = { selected: { type: 'string', value: first.object.objectId } };
  const sum = unwrap(await read(id, 'metric')); const sumFollowed = unwrap(await read(id, 'metric', selected));
  assert.ok(sum.kind === 'metric' && sumFollowed.kind === 'metric' && Number(sumFollowed.value) <= Number(sum.value));
  const line = unwrap(await read(id, 'timeline')); const lineFollowed = unwrap(await read(id, 'timeline', selected));
  assert.ok(line.kind === 'timeline' && lineFollowed.kind === 'timeline' && lineFollowed.count <= line.count && lineFollowed.items.every(i => i.properties.carrier?.value === carrier || i.properties.carrier === undefined));
  const dates = line.kind === 'timeline' ? line.items.map(i => String(i.properties.promisedDate?.value)) : [];
  assert.deepEqual(dates, [...dates].sort());
  assert.ok((unwrap(await read(id, 'form'))).kind === 'form');
  assert.ok((unwrap(await read(id, 'chat'))).kind === 'agent_chat');
  assert.ok(await read(id, 'count', {}, human('blind')) instanceof Denied);
  const bad = extra(); (bad.widgets.find(x => x.id === 'metric') as { selectionBindings: { variable: string }[] }).selectionBindings[0]!.variable = 'carrier';
  await assert.rejects(w.run(A, async s => apps.create(s, modeler(), bad, 'extra-bad', ctx)), Refusal);
  const noProp = extra(); delete (noProp.widgets.find(x => x.id === 'metric') as { property?: string }).property;
  await assert.rejects(w.run(A, async s => apps.create(s, modeler(), noProp, 'extra-noprop', ctx)), Refusal);
});

test('button only proposes, refuses action without right, replay reauthorized and serializes CAS against editing', async () => {
  const app = await create('proposal'), id = app.application.ref.id;
  await w.run(A, s => apps.publish(s, modeler(), id, 1, 'proposal-pub', ctx));
  const table = unwrap(await read(id, 'table')); assert.ok(table.kind === 'object_table');
  const objectId = table.items[0]!.object.objectId;
  const body = { version: 'published', state: { selected: { type: 'string' as const, value: objectId }, newDate: { type: 'date' as const, value: '2026-11-10' } } };
  const before = unwrap(await w.run(A, s => w.ontology.getObject(s, ana(), objectId, ctx)));
  const proposal = unwrap(await w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', body, 2, 'proposal-first', ctx)));
  assert.equal(proposal.value.state, 'preview');
  assert.deepEqual(unwrap(await w.run(A, s => w.ontology.getObject(s, ana(), objectId, ctx))), before);
  const counts = await w.testDb.admin.query('SELECT (SELECT count(*) FROM acoes.approvals)::int AS approvals, (SELECT count(*) FROM acoes.invocations)::int AS invocations');
  assert.deepEqual(counts.rows[0], { approvals: 0, invocations: 0 });
  assert.equal(unwrap(await w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', body, 2, 'proposal-first', ctx))).value.ref.id, proposal.value.ref.id);
  assert.ok(await w.run(A, s => apps.proposeWidget(s, human('lia', A, ['readers']), id, 'action', body, 2, 'proposal-denied', ctx)) instanceof Denied);
  await assert.rejects(w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', body, 1, 'proposal-stale', ctx)), (e: unknown) => e instanceof Refusal && e.code === 'revision_conflict');
  await w.run(A, s => apps.edit(s, modeler(), id, draft('Outro draft'), 2, 'proposal-edit', ctx));
  assert.equal(unwrap(await w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', body, 2, 'proposal-first', ctx))).value.ref.id, proposal.value.ref.id);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = new Promise<void>(resolve => { entered = resolve; });
  const edit = w.run(A, async s => { const result = await apps.edit(s, modeler(), id, draft('Concorrente'), 3, 'concurrent-edit', ctx); entered(); await gate; return result; });
  await held;
  const pending = w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', { ...body, version: 'draft' }, 3, 'concurrent-proposal', ctx));
  release(); await edit;
  await assert.rejects(pending, (e: unknown) => e instanceof Refusal && e.code === 'revision_conflict');
  await w.rule(A, { policyId: 'ana-apps', subject: { kind: 'human', id: 'ana' }, resource: { kind: 'app' }, operations: ['read'], expiresAt: new Date(0) });
  assert.ok(await w.run(A, s => apps.proposeWidget(s, ana(), id, 'action', body, 2, 'proposal-first', ctx)) instanceof Denied);
});

test('creator with only create reads own document analysis, never app others; versioned cards', async () => {
  await w.rule(A, { policyId: 'creator-apps', subject: { kind: 'human', id: 'creator' }, resource: { kind: 'app' }, operations: ['create'] });
  const body = { kind: 'analysis', title: 'Análise', widgets: [], cards: [{ id: 'count', title: 'Contagem', kind: 'aggregate', query: { type, filters: [], measures: [{ op: 'count' }] } }] };
  const app = unwrap(await w.run(A, s => apps.create(s, human('creator'), body, 'creator', ctx)));
  assert.deepEqual(unwrap(await w.run(A, s => apps.get(s, human('creator'), app.application.ref.id, 'draft', ctx))).cards, body.cards);
  const other = await create('other-owner');
  assert.ok(await w.run(A, s => apps.get(s, human('creator'), other.application.ref.id, 'draft', ctx)) instanceof Denied);
  await w.rule(A, { policyId: 'creator-publish', subject: { kind: 'human', id: 'creator' }, resource: { kind: 'app', id: app.application.ref.id }, operations: ['publish', 'write'] });
  const published = unwrap(await w.run(A, s => apps.publish(s, human('creator'), app.application.ref.id, 1, 'analysis-pub', ctx)));
  await w.run(A, s => apps.edit(s, human('creator'), app.application.ref.id, { ...body, cards: [] }, 2, 'analysis-edit', ctx));
  assert.deepEqual(unwrap(await w.run(A, s => apps.get(s, human('creator'), app.application.ref.id, 'v1', ctx))), published);
});

// DAT-270 (ANL-01): The Quiver panel in the Workshop ("Create dashboard" of the analysis) reads the publication of the analysis with the identity of the one who sees.
test('Quiver panel returns the published cards only to those who read the analysis; it only points to workspace analysis', async () => {
  const cards = [{ id: 'count', title: 'Contagem', kind: 'aggregate' as const, query: { type, filters: [], measures: [{ op: 'count' as const }] } }];
  const analysis = unwrap(await w.run(A, s => apps.create(s, modeler(), { kind: 'analysis', title: 'Atrasos', widgets: [], cards }, 'quiver-analysis', ctx)));
  const analysisId = analysis.application.ref.id, ref = { tenantId: A, workspaceId: WS, kind: 'app', id: analysisId, version: 'published' };
  const board = (analysisRef: typeof ref): AppDraftRequest => ({ kind: 'operational', title: 'Painel de atrasos', widgets: [{ id: 'board', title: 'Atrasos', kind: 'quiver_dashboard', analysis: analysisRef }],
    pages: [{ id: 'p1', title: 'Page 1', sections: [{ id: 's1', title: 'Main', widgets: ['board'] }] }] });
  const module = unwrap(await w.run(A, s => apps.create(s, modeler(), board(ref), 'quiver-board', ctx))), id = module.application.ref.id;
  assert.ok(module.application.bindings.some(b => b.kind === 'app' && b.id === analysisId));
  await w.run(A, s => apps.publish(s, modeler(), id, 1, 'quiver-board-pub', ctx));
  const readAs = (who: ReturnType<typeof human>, appId = id) => w.run(A, s => apps.readWidget(s, who, appId, 'board', { version: 'published', cursor: null, limit: 100, resultId: null, state: {} }, ctx));
  // The analysis has not yet been published: there is nothing to show.
  assert.ok(await readAs(modeler()) instanceof Denied);
  await w.run(A, s => apps.publish(s, modeler(), analysisId, 1, 'quiver-analysis-pub', ctx));
  const page = unwrap(await readAs(modeler()));
  assert.ok(page.kind === 'quiver_dashboard' && page.analysis.id === analysisId && page.analysis.version === 'v1' && page.title === 'Atrasos');
  assert.ok(page.kind === 'quiver_dashboard' && page.cards.length === 1 && page.cards[0]!.id === 'count');
  // Reading the module does not allow analysis: without analysis reading, permission denied (404).
  await w.rule(A, { policyId: 'vera-board', subject: { kind: 'human', id: 'vera' }, resource: { kind: 'app', id }, operations: ['read'] });
  assert.ok(await readAs(human('vera')) instanceof Denied);
  await w.rule(A, { policyId: 'vera-analysis', subject: { kind: 'human', id: 'vera' }, resource: { kind: 'app', id: analysisId }, operations: ['read'] });
  assert.equal(unwrap(await readAs(human('vera'))).kind, 'quiver_dashboard');
  // New publication of the analysis appears in the panel without touching the module.
  await w.run(A, s => apps.edit(s, modeler(), analysisId, { kind: 'analysis', title: 'Atrasos', widgets: [], cards: [...cards, { ...cards[0]!, id: 'again', title: 'De novo' }] }, 2, 'quiver-analysis-edit', ctx));
  await w.run(A, s => apps.publish(s, modeler(), analysisId, 3, 'quiver-analysis-pub2', ctx));
  const next = unwrap(await readAs(modeler()));
  assert.ok(next.kind === 'quiver_dashboard' && next.analysis.version === 'v2' && next.cards.length === 2);
  // Only analysis: point to an operating module is 404; analysis of another workspace is refused when recording.
  const other = await create('quiver-not-analysis');
  await w.run(A, s => apps.publish(s, modeler(), other.application.ref.id, 1, 'quiver-not-analysis-pub', ctx));
  const wrong = unwrap(await w.run(A, s => apps.create(s, modeler(), board({ ...ref, id: other.application.ref.id }), 'quiver-board-wrong', ctx)));
  await w.run(A, s => apps.publish(s, modeler(), wrong.application.ref.id, 1, 'quiver-board-wrong-pub', ctx));
  assert.ok(await readAs(modeler(), wrong.application.ref.id) instanceof Denied);
  await assert.rejects(w.run(A, s => apps.create(s, modeler(), board({ ...ref, workspaceId: 'outro' }), 'quiver-board-other-ws', ctx)), Refusal);
  await assert.rejects(w.run(A, s => apps.create(s, modeler(), board({ ...ref, kind: 'query' }), 'quiver-board-kind', ctx)), Refusal);
});
