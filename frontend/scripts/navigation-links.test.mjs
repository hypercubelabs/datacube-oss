// Release Gate (navigation): the addresses they take from one screen to another. Pure functions, no server.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {tableHref, rowSql, rowSqlHref, typeSourceNodes, nodeTableName} from '../src/services/source-links.js';
import {withParams} from '../src/services/url-params.js';
import {mapOpenHref, vertexOpenHref} from '../src/services/open-in-links.js';
import {hrefOf} from '../src/services/dx-lineage.js';
import {knownRoute} from '../src/components/capability-state.js';
import {destination} from '../src/services/activity-api.js';

test('the source table opens in the Catalog by full name and the line opens in SQL Editor', () => {
  assert.equal(tableHref('lumina.vendas.pedidos'), '#/catalog?table=lumina.vendas.pedidos');
  assert.equal(tableHref(''), '', 'no table, no link');
  assert.equal(rowSql('lumina.vendas.pedidos', 'id', '42', 'long'), 'SELECT * FROM lumina.vendas.pedidos WHERE id = 42');
  assert.equal(rowSql('lumina.vendas.pedidos', 'código', "D'Ávila", 'string'), `SELECT * FROM lumina.vendas.pedidos WHERE "código" = 'D''Ávila'`);
  const href = rowSqlHref('lumina.vendas.pedidos', 'id', '42', 'long'), params = new URLSearchParams(href.split('?')[1]);
  assert.ok(href.startsWith('#/sql-editor?new=1&'));
  assert.equal(params.get('catalog'), 'lumina');
  assert.equal(params.get('schema'), 'vendas');
  assert.equal(params.get('sql'), 'SELECT * FROM lumina.vendas.pedidos WHERE id = 42');
  assert.equal(rowSqlHref('pedidos', 'id', '42'), '', 'without full name, no link');
  assert.equal(rowSqlHref('a.b.c', 'id', ''), '', 'without the value of the key, without link');
});

test('the table that feeds the type and who writes it comes from the lineage graph', () => {
  const graph = {status: 'ready', nodes: [
    {id: 'ty', kind: 'type', resourceId: 'Pedido'},
    {id: 'ds', kind: 'dataset', resourceId: 'd1', catalog: 'lumina', schema: 'vendas', table: 'pedidos'},
    {id: 'src', kind: 'source', resourceId: 'c1', lastActivityAt: '2026-11-01T00:00:00Z'},
    {id: 'pl', kind: 'pipeline', resourceId: 'p1'},
    {id: 'jb', kind: 'job', resourceId: 'j1'},
  ], edges: [{from: 'ds', to: 'ty'}, {from: 'src', to: 'ds'}, {from: 'pl', to: 'ds'}, {from: 'jb', to: 'ds'}]};
  const found = typeSourceNodes(graph, 'Pedido');
  assert.equal(nodeTableName(found.table), 'lumina.vendas.pedidos');
  assert.equal(found.producer.kind, 'job', 'job comes before pipeline and font');
  assert.deepEqual(typeSourceNodes(graph, 'Outro'), {table: null, producer: null});
  assert.deepEqual(typeSourceNodes({status: 'loading'}, 'Pedido'), {table: null, producer: null});
});

test('Lineage opens the table in the format of the Catalog and each item on your screen', () => {
  assert.equal(hrefOf({kind: 'dataset', resourceId: 'd1', catalog: 'lumina', schema: 'vendas', table: 'pedidos'}), '#/catalog?table=lumina.vendas.pedidos');
  assert.equal(hrefOf({kind: 'dataset', resourceId: 'd1'}), '#/catalog');
  assert.equal(hrefOf({kind: 'job', resourceId: 'j1'}), '#/jobs-and-pipelines?id=j1');
  assert.equal(hrefOf({kind: 'pipeline', resourceId: 'p1'}), '#/jobs-and-pipelines?pipeline=p1');
  assert.equal(hrefOf({kind: 'app', resourceId: 'm1'}), '#/workshop?mode=app&id=m1');
  assert.equal(hrefOf({kind: 'analysis', resourceId: 'a1'}), '#/quiver?open=a1');
  assert.equal(hrefOf({kind: 'query', resourceId: 'q1'}), '#/editor?id=q1');
});

test('screen status at address: swap and remove parameters without touching others', () => {
  assert.equal(withParams('#/actions?a=x', {tab: 'history'}), '#/actions?a=x&tab=history');
  assert.equal(withParams('#/actions?a=x&tab=history', {tab: ''}), '#/actions?a=x');
  assert.equal(withParams('#/map', {sel: 'Livro/1', bbox: null}), '#/map?sel=Livro%2F1');
  assert.equal(withParams('', {q: 'a b'}), '#/?q=a+b');
});

test('"Open in Map" for latitude and longitude; "Open in Vertex" for type and object only', () => {
  const isGeo = type => type === 'Loja';
  assert.equal(mapOpenHref('type', 'Loja', isGeo), '#/map?t=Loja');
  assert.equal(mapOpenHref('type', 'Pedido', isGeo), null);
  assert.equal(mapOpenHref('object', 'Loja/42', isGeo), '#/map?t=Loja&id=42');
  assert.equal(mapOpenHref('object', 'Loja', isGeo), null);
  assert.equal(vertexOpenHref('type', 'Pedido'), '#/vertex?t=Pedido');
  assert.equal(vertexOpenHref('object', 'Pedido/7'), '#/vertex?t=Pedido&id=7');
  assert.equal(vertexOpenHref('app', 'x'), null);
});

test('unknown route is "not found"; known route remains known', () => {
  for (const route of ['catalog', 'explorer', 'object', 'jobs-and-pipelines', 'map', 'vertex', 'sql-editor', 'editor']) assert.ok(knownRoute(route), route);
  for (const route of ['nao-existe', 'catalogo', '']) assert.equal(knownRoute(route), false, route);
});

test('the query opens in a single address (#/editor?id=), come from Recents, Home, Queries, search or Lineage', () => {
  assert.equal(destination({kind: 'query', resource: {id: 'query-1'}, title: 'q'}), '#/editor?id=query-1');
});

test('menu active item: Object brand object Explorer, Data Classification Catalog brand, Job execution brand Jobs & Pipelines', () => {
  const probe = `import {renderSidebar} from ${JSON.stringify(new URL('../src/shell/chrome.js', import.meta.url).href)};
const active = (route, params = {}) => renderSidebar({route, params}, {groups: {}}).match(/class="nav-item active"[^>]*title="([^"]*)"/)?.[1] ?? '';
console.log(JSON.stringify([active('object'), active('data-classification'), active('jobs-and-pipelines', {id: 'j', run: 'r'}), active('lineage')]));`;
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', probe], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim().split('\n').pop()), ['Object Explorer', 'Catalog', 'Jobs &amp; Pipelines', 'Lineage']);
});

// DAT-248, step 6 (front R5C): an address per screen only and the active menu item between Ontology Manager and Actions.
const {routeRedirect, approvalsHref} = await import('../src/core/route-redirects.js');
const {actionTypeHref, objectTypeHref, navOwner, actionsBack, ONTOLOGY_ACTION_TYPES} = await import('../src/services/ontology-action-links.js');

test('E6-13: query opens only in #/editor?id=; SQL Editor without id and new query continue', () => {
  assert.equal(routeRedirect('#/sql-editor?id=q-1'), '#/editor?id=q-1');
  assert.equal(routeRedirect('#/sql-editor'), null, 'menu item reopens last query or creates a new already saved');
  assert.equal(routeRedirect('#/sql-editor?new=1&catalog=a&schema=b'), null);
  assert.equal(routeRedirect('#/editor?id=q-1'), null);
});

test('old creation links open Gateway or Catalog log', () => {
  for (const hash of ['#/serving?create=1', '#/serving?mode=create', '#/ai-gateway?tab=models&create=1']) {
    assert.equal(routeRedirect(hash), '#/ai-gateway?create=model');
  }
  assert.equal(routeRedirect('#/serving?id=endpoint&create=1'), '#/ai-gateway?tab=endpoints&id=endpoint');
  assert.equal(routeRedirect('#/serving'), '#/ai-gateway?tab=endpoints');
  assert.equal(routeRedirect('#/serving?id=a%2Fb&panel=configuration'), '#/ai-gateway?tab=endpoints&id=a%2Fb&panel=configuration');
  assert.equal(routeRedirect('#/developer-console'), '#/settings?section=developer&view=access-tokens');
  assert.equal(routeRedirect('#/sql-warehouses'), '#/compute?tab=sql-warehouses');
  assert.equal(routeRedirect('#/ai-gateway?tab=endpoints&id=model-a'), null);
  assert.equal(routeRedirect('#/models?registry=workspace&new=1'), '#/models?new=1');
  assert.equal(routeRedirect('#/models?registry=workspace&id=model-1&version=2'), '#/models?id=model-1&version=2');
});

test('E6-11: the old Jobs & Pipelines Runs tab redirects to #/runs with type and execution', () => {
  assert.equal(routeRedirect('#/jobs-and-pipelines?tab=jobs-recent-runs'), '#/runs?asset_type=jobs');
  assert.equal(routeRedirect('#/jobs-and-pipelines?tab=jobs-recent-runs&asset_type=pipelines&run=r-9&names=a'), '#/runs?asset_type=pipelines&id=r-9');
  assert.equal(routeRedirect('#/jobs-and-pipelines?tab=jobs-recent-runs&asset_type=xyz'), '#/runs?asset_type=jobs');
  assert.equal(routeRedirect('#/jobs-and-pipelines'), null);
  assert.equal(routeRedirect('#/jobs-and-pipelines?id=j-1&tab=Runs'), null, 'Job Runs tab continues in the job');
});

test('E6-06: To approve and Actions Approvals have seen shortcuts from the Single Approvals Box', () => {
  assert.equal(approvalsHref('pending'), '#/approvals?origin=action');
  assert.equal(approvalsHref('approvals'), '#/approvals?tab=approved&origin=action');
  assert.equal(approvalsHref('mine'), null, 'My proposals is in Actions');
  assert.equal(routeRedirect('#/actions?tab=pending'), '#/approvals?origin=action');
  assert.equal(routeRedirect('#/actions?tab=approvals'), '#/approvals?tab=approved&origin=action');
  assert.equal(routeRedirect('#/actions?tab=mine'), null);
  assert.equal(routeRedirect('#/actions?a=x&tab=pending'), null, 'Action editor tab is not shortcut');
});

test('E6-29: Between Ontology Manager and Actions, the active menu item and the back track follow source', () => {
  assert.equal(actionTypeHref('registrar emprestimo', 'ontology'), '#/actions?a=registrar%20emprestimo&from=ontology');
  assert.equal(actionTypeHref('x'), '#/actions?a=x');
  assert.equal(actionTypeHref('x', 'qualquer'), '#/actions?a=x', 'only known origins enter the address');
  assert.equal(objectTypeHref('Item', 'actions'), '#/ontology?view=type&t=Item&from=actions');
  assert.equal(navOwner('actions', {a: 'x', from: 'ontology'}), 'ontology');
  assert.equal(navOwner('ontology', {view: 'type', t: 'Item', from: 'actions'}), 'actions');
  assert.equal(navOwner('actions', {a: 'x'}), 'actions');
  assert.equal(navOwner('ontology', {}), 'ontology');
  assert.deepEqual(actionsBack({a: 'x', from: 'ontology'}, 'Back to Actions'), {href: ONTOLOGY_ACTION_TYPES, label: 'Back to Action types'});
  assert.deepEqual(actionsBack({a: 'x'}, 'Back to Actions'), {href: '#/actions', label: 'Back to Actions'});
});

test('E6-09: The old list of connectors redirects to Jobs & Pipelines in Pipelines; the connector and deleted ones continue', () => {
  assert.equal(routeRedirect('#/data-ingestion?connectors=true'), '#/jobs-and-pipelines?asset_type=pipelines');
  assert.equal(routeRedirect('#/data-ingestion?connectors=true&id=c-1'), null, 'Connector page continues in Data Ingestion');
  assert.equal(routeRedirect('#/data-ingestion?connectors=true&archived=true'), null, 'the list of deleted, where it is restored, continues');
  assert.equal(routeRedirect('#/data-ingestion'), null);
});

test('E6-09: The connector appears in Jobs & Pipelines as "Ingestion pipeline" and opens the page itself', () => {
  const probe = `import {installDom} from ${JSON.stringify(new URL('./loader/dom-stub.mjs', import.meta.url).href)}; installDom();
const {jobsList} = await import(${JSON.stringify(new URL('../src/components/jobs-list.js', import.meta.url).href)});
const html = jobsList({status: 'success', items: [{id: 'c-1', name: 'Carga', type: 'Ingestion pipeline', typeLabel: 'Ingestion pipeline', canStart: true, tags: [], runAs: '—', trigger: 'Manual', recentRunsLabel: '—'}], ui: {}});
const row = html.match(/<tr>(?:(?!<\\/tr>).)*data-id="c-1"(?:(?!<\\/tr>).)*<\\/tr>/s)?.[0] || '';
console.log(JSON.stringify({kind: /data-a="jobsOpen" data-kind="ingestion" data-id="c-1"/.test(row), type: row.includes('Ingestion pipeline'), disabled: (row.match(/disabled aria-disabled="true"/g) || []).length}));`;
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', probe], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  const seen = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.equal(seen.kind, true, 'name opens connector');
  assert.equal(seen.type, true);
  assert.equal(seen.disabled, 0, 'Favorite and Start are available for the connector with supported origin');
});
