// DAT-240: draws Data Lineage and Workflow Lineage from a graph shaped like GET /v1/lineage-graph and drives their controls.
// No demonstration data may appear; every column, counter and tab must come from the graph. Exits non-zero on the first failure.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/lineage'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
const {lineageState} = await import(base + 'actions/lineage-real.js');
const page = await import(base + 'pages/dx-lineage.js');
const {LNA, LNI} = await import(base + 'actions/dx-lineage.js');
const {gst} = await import(base + 'pages/dx-graph.js');
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const node = (kind, id, extra = {}) => ({id: kind + ':' + id, kind, resourceId: id, workspaceId: 'w', name: id, ...extra});
const graph = {
  truncated: false,
  nodes: [
    node('source', 'conn-sap', {adapter: 'postgres', lastActivityAt: '2026-11-01T10:00:00Z'}),
    node('dataset', 'ds-orders', {name: 'main.raw.orders', catalog: 'main', schema: 'raw', table: 'orders', columns: ['order_id', 'customer_id', 'total'], quality: 'passed', classification: 'internal', state: 'succeeded', lastActivityAt: '2026-11-01T11:00:00Z'}),
    node('job', 'job-clean', {name: 'Clean orders'}),
    node('dataset', 'ds-clean', {name: 'main.silver.clean_orders', catalog: 'main', schema: 'silver', table: 'clean_orders', columns: ['order_id', 'total'], quality: 'quarantined', classification: 'restricted', state: 'failed'}),
    node('type', 'pedido', {name: 'Pedido', version: '2', properties: 3}),
    node('type', 'cliente', {name: 'Cliente', version: '1', properties: 2}),
    node('action', 'ajustar-valor', {name: 'Ajustar valor', version: '1', state: 'published'}),
    node('function', 'score', {name: 'Score', version: '1'}),
    node('app', 'painel', {name: 'Painel de pedidos', state: 'published'}),
    node('automation', 'aviso', {name: 'Aviso diário', state: 'paused'})
  ],
  edges: [
    {from: 'source:conn-sap', to: 'dataset:ds-orders', relation: 'dependency'},
    {from: 'dataset:ds-orders', to: 'job:job-clean', relation: 'dependency'},
    {from: 'job:job-clean', to: 'dataset:ds-clean', relation: 'dependency'},
    {from: 'dataset:ds-clean', to: 'type:pedido', relation: 'dependency'},
    {from: 'type:pedido', to: 'type:cliente', relation: 'relation', name: 'cliente', cardinality: 'one'},
    {from: 'type:pedido', to: 'action:ajustar-valor', relation: 'dependency'},
    {from: 'type:pedido', to: 'function:score', relation: 'dependency'},
    {from: 'function:score', to: 'app:painel', relation: 'dependency'},
    {from: 'action:ajustar-valor', to: 'automation:aviso', relation: 'dependency'}
  ]
};
const once = (route, params) => { S.ui.route = route; S.ui.params = params; return route === 'lineage' ? page.pageLineage() : page.pageWorkflowLineage(); };
// The graph lays itself out after the first draw (dagre loads on demand), so draw, wait and draw again.
const draw = async (route, params = {}) => { once(route, params); await new Promise(resolve => setTimeout(resolve, 150)); return once(route, params); };
const el = (gid, value, extra = {}) => ({dataset: {g: gid, value, ...extra}, value, closest: () => null});
try {
  lineageState.status = 'loading';
  expect(once('lineage', {}).includes('dx-page ln'), 'loading state does not draw the page frame');
  Object.assign(lineageState, graph, {status: 'ready'});
  // Data Lineage: the eight columns, real build counters and focus from "Open in" (tbl:catalog.schema.table).
  let html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  for (const text of ['Sources', 'Raw data', 'Transforms', 'Datasets', 'Object types', 'clean_orders', 'orders', 'Clean orders', 'Pedido', '0 running', '1 up to date', '1 failed'])
    expect(html.includes(text), 'lineage does not show ' + text);
  expect(!/Lumina|sap_orders|delay-risk/.test(html), 'lineage shows demonstration data');
  // Bottom panel of the focused dataset: tabs only where data exists (in Code for a dataset).
  for (const text of ['Overview', 'Preview', 'History', 'Build timeline', 'Data health', 'main.silver.clean_orders'])
    expect(html.includes(text), 'dataset panel does not show ' + text);
  expect(!html.includes('>Code<'), 'dataset panel offers a Code tab');
  // Color by classification and health use the real values.
  LNI.dxLnColor(el('lineage', 'marking'));html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  expect(html.includes('Restricted') && html.includes('Internal'), 'Color by classification does not list the real markings');
  LNI.dxLnColor(el('lineage', 'health'));html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  expect(html.includes('Critical') || html.includes('Quarantined'), 'Color by health does not show the quarantined dataset');
  // Column search reads the Catalog columns of each dataset.
  LNI.dxLnFind(el('lineage', 'customer'));html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  expect(html.includes('customer_id'), 'column search does not find customer_id');
  LNI.dxLnFind(el('lineage', ''));
  // Health tab answers from the quality already in the graph; History asks the Catalog and shows loading first.
  LNA.dxLnTab(el('lineage', 'health'));html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  expect(html.includes('#/governance/data-quality-monitoring'), 'health tab does not link to data quality');
  LNA.dxLnTab(el('lineage', 'history'));html = await draw('lineage', {focus: 'tbl:main.silver.clean_orders'});
  expect(html.includes('role="status"'), 'history tab does not show loading while it reads');
  // Remove, Undo and Show all change what is on the canvas.
  const before = page.LS.lineage.shown.size;
  gst('lineage').sel = 'type:pedido';LNA.dxLnRemove(el('lineage', ''));
  expect(page.LS.lineage.shown.size === before - 1, 'Remove does not take the node off the canvas');
  LNA.dxLnUndo(el('lineage', ''));
  expect(page.LS.lineage.shown.size === before, 'Undo does not bring the node back');
  LNA.dxLnAll(el('lineage', ''));
  expect(page.LS.lineage.shown.size === 10, 'Show all does not show every node, got ' + page.LS.lineage.shown.size);
  // An unknown focus says so instead of drawing something else.
  html = await draw('lineage', {focus: 'ty:does-not-exist'});
  expect(html.includes('dxg-empty'), 'unknown focus does not show the not found state');
  // Workflow Lineage: only workflow kinds, link cardinality, counters and the Application filter.
  html = await draw('workflow-lineage');
  for (const text of ['Pedido', 'Cliente', 'Ajustar valor', 'Score', 'Painel de pedidos', 'Aviso diário', 'N:1'])
    expect(html.includes(text), 'workflow lineage does not show ' + text);
  expect(!html.includes('clean_orders'), 'workflow lineage shows datasets');
  LNI.dxLnWfApp({dataset: {}, value: 'app:painel', closest: () => null});html = await draw('workflow-lineage');
  expect(html.includes('Score') && !html.includes('Aviso diário'), 'Application filter does not keep only what the app uses');
  LNI.dxLnWfApp({dataset: {}, value: '', closest: () => null});html = await draw('workflow-lineage');
  expect(html.includes('Aviso diário'), 'clearing the Application filter does not bring every item back');
  LNI.dxLnWfColor({dataset: {g: 'wflineage'}, value: 'status', closest: () => null});html = await draw('workflow-lineage');
  expect(html.includes('Paused') && html.includes('Published'), 'Color by status does not use the real states');
  // Datasets built by a run (not an ingestion load) are derived data; a dataset fed by a source is raw data.
  const L = await import(base + 'services/dx-lineage.js');
  const model = L.dataModel({nodes: [...graph.nodes, node('dataset', 'ds-built', {state: 'succeeded'})], edges: graph.edges});
  expect(model.byId['dataset:ds-built'].cat === 'dataset', 'a dataset built by a run is not in Datasets');
  expect(model.byId['dataset:ds-orders'].cat === 'raw', 'a dataset fed by a source is not raw data');
  expect(model.byId['source:conn-sap'].sub === 'postgres', 'a source does not show its adapter');
  // Truncated graphs say so.
  lineageState.truncated = true;
  expect((await draw('workflow-lineage')).includes('dx-banner warn'), 'truncated graph has no warning');
} catch (error) { failures.push('throws ' + (error.stack || error.message)); }
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('lineage ok');
process.exit(0);
