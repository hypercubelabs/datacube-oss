// Screen proof (Node with minimum DOM) of SQL front items (DAT-275): SQL menus Connected Editor, Info panel, notebook
// and file share, Add to dashboard, Create alert, tree menu, and Rename/Copy link/Send feedback from Queries list.
// Rounded by sql-editor-bodies.test.mjs; it comes out with code different from zero on the first failure and prints on the last line the bodies
// that the screen would send, for testing to check against the contract.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/sql-editor'});
const base = new URL('../src/', import.meta.url).href;
const {S, OWNER} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {editorOverlay} = await import(base + 'overlays/editor.js');
const {pageEditor} = await import(base + 'pages/editor.js');
const {EU} = await import(base + 'core/editor-state.js');
const {resources} = await import(base + 'services/resources.js');
const {authoring} = await import(base + 'services/authoring.js');
const {workspaceApi} = await import(base + 'services/workspace-api.js');
const {dashboardsApi} = await import(base + 'services/dashboards-api.js');
const {draftBody} = await import(base + 'services/dashboard-bodies.js');
const {addQueryToDashboard} = await import(base + 'actions/dashboards.js');
const {editorInfoBody} = await import(base + 'components/editor-info.js');
const {loadEditorInfo, assetIdOf} = await import(base + 'services/editor-info.js');
const {queriesOverlay, queriesState, queryLink} = await import(base + 'actions/queries.js');
const {pageQueries} = await import(base + 'pages/queries.js');
const {KINDS} = await import(base + 'services/permissions-api.js');

const button = (html, attrs) => { const m = html.match(new RegExp(`<button[^>]*${attrs}[^>]*>`)); return m ? m[0] : null; };
const enabled = (html, attrs) => { const tag = button(html, attrs); return !!tag && !/\sdisabled|aria-disabled="true"/.test(tag); };
const menu = name => editorOverlay({type: 'editorMenu', menu: name});

// An open query saved in the editor (the server already has version 2).
const ref = {tenantId: 't', workspaceId: 'w', kind: 'query', id: 'orders-q', version: '2'};
const now = new Date().toISOString();
resources.adoptRemote({id: 'orders-q', type: 'Query', name: 'Orders', folder: 'Home', owner: OWNER, language: 'SQL', content: 'SELECT * FROM workspace.default.orders', createdAt: now, updatedAt: now, cells: [], parameters: [], comments: [], versions: [], queryOptions: {runAllStatements: true, limit1000: true, parametersPanel: true, topNavigation: true, lineNumbers: true}, remote: {queryId: 'orders-q', version: '2', ref, etag: '"e2"', context: {catalog: 'workspace', schema: 'default'}, parameterColumns: [], lastEditedAt: '2026-11-01T10:00:00.000Z'}});
EU.tabs = ['orders-q']; EU.activeId = 'orders-q'; EU.focusedId = 'orders-q';
authoring.open('orders-q');
const page = pageEditor();
// SQL-03, SQL-04, SQL-01: Open menu, Run arrow and Info on.
expect(enabled(page, 'data-menu="queryRoot"'), 'SQL-03 Open menu on');
expect(enabled(page, 'data-menu="queryRun"'), 'SQL-04 Run arrow on');
expect(enabled(page, 'data-a="editorPanel"[^>]*data-value="info"'), 'SQL-01 Info ligado');
expect(enabled(page, 'data-a="editorShare"'), 'Share of saved query');
// SQL-02: Command palette on the track opens the command palette.
expect(enabled(page, 'data-a="editorPalette"'), 'SQL-02 Command palette ligado');
// SQL-04: Run menu options are connected with an open query.
const run = menu('queryRun');
for (const value of ['queryOption:runAllStatements', 'queryOption:limit1000', 'submenu:queryDownload']) expect(enabled(run, `data-value="${value}"`), `SQL-04 ${value} ligado`);
// SQL-08: Send feedback in the root menu.
expect(enabled(menu('queryRoot'), 'data-value="feedback"'), 'SQL-08 Send feedback ligado');
// SQL-10, SQL-11, SQL-12: File › Create or modify table, Add date, Add to dashboard, Create alert. SQL-09 (Commit to Git) is the only one that keeps going.
const file = menu('queryFile');
for (const value of ['createTable', 'addData', 'addToDashboard', 'createAlert']) expect(enabled(file, `data-value="${value}"`), `File › ${value} on`);
expect(!enabled(file, 'data-value="unavailable"'), 'Commit to Git goes on without Git provider');
// SQL-13: Help.
for (const value of ['help:whatsNew', 'ideas', 'help:community', 'help:support']) expect(enabled(menu('queryHelp'), `data-value="${value}"`), `Help › ${value} ligado`);
// SET-19: Request or vote for a feature opens the Ideas Portal; offline in Settings, exits the menu, like the Help Center.
sessionInfo.setWorkspaceDefaults({ideasPortal: false, helpCenter: false});
expect(!menu('queryHelp').includes('data-value="ideas"') && !menu('queryHelp').includes('data-value="help:support"') && enabled(menu('queryHelp'), 'data-value="help:community"'), 'Help without Ideas Portal and Help Center off');
sessionInfo.setWorkspaceDefaults({});
// SQL-14: Create › Notebook, File, Visual data prep, Alert.
for (const value of ['newNotebook', 'newFile', 'newVisualPrep', 'newAlert']) expect(enabled(menu('editorCreate'), `data-value="${value}"`), `Create › ${value} on`);
// SQL-16: table menu in the tree.
const tree = editorOverlay({type: 'editorTreeMenu', id: 'workspace.default.orders', kind: 'Table'});
expect(enabled(tree, 'data-a="editorTreeCreateQuery"'), 'SQL-16 Create query ligado');
expect(enabled(tree, 'data-a="editorTreeShare"'), 'SQL-16 Share (Permissions) ligado');

// SQL-01: Info panel reads Workspace file (GET /v1/assets/{id}).
expect(assetIdOf('orders-q') === 'orders-q', 'Info uses query asset id');
EU.rightPanel = 'info';
const asked = [];
workspaceApi.entry = async id => { asked.push(id); return {id, name: 'Orders', owner: 'ana@example.com', path: '/Users/ana@example.com/Orders', updatedAt: '2026-10-30T10:00:00.000Z'}; };
expect(/role="status"/.test(editorInfoBody(resources.get('orders-q'), null)), 'Info shows loading before reading');
await loadEditorInfo('orders-q');
const info = editorInfoBody(resources.get('orders-q'), EU.info);
expect(asked.join() === 'orders-q', 'Info leu o ativo certo: ' + asked.join());
expect(info.includes('ana@example.com') && info.includes('/Users/ana@example.com/Orders'), 'Info shows owner and server path');
workspaceApi.entry = async () => { throw new Error('403 · permission_denied'); };
await loadEditorInfo('orders-q');
const failed = editorInfoBody(resources.get('orders-q'), EU.info);
expect(/role="alert"/.test(failed) && failed.includes('permission_denied') && enabled(failed, 'data-a="editorInfoRetry"'), 'Info shows server error and Try again');

// SQL-06: Server notebook and server file share.
resources.adoptRemote({id: 'nb-n1', type: 'Notebook', name: 'Analysis', folder: 'Home', owner: OWNER, language: 'Python', content: '', createdAt: now, updatedAt: now, cells: [{id: 'c1', language: 'Python', content: 'print(1)'}], parameters: [], comments: [], versions: [], remote: {notebookId: 'n1', ref: {...ref, kind: 'notebook', id: 'n1'}, version: '1', etag: '"n"'}});
EU.tabs = ['orders-q', 'nb-n1']; EU.activeId = 'nb-n1'; EU.focusedId = 'nb-n1';
authoring.open('nb-n1');
expect(enabled(pageEditor(), 'data-a="editorShare"'), 'SQL-06 Share on laptop');
expect(KINDS.includes('file') && KINDS.includes('notebook'), 'permissions accept notebook and file');

// SQL-15: Add vertical split view opens the second stacked tab; Add split view splits back to split side by side.
const {E} = await import(base + 'actions/editor.js');
expect(enabled(menu('tabActions'), 'data-value="splitVertical"'), 'SQL-15 Add vertical split view ligado');
EU.activeId = 'orders-q'; EU.focusedId = 'orders-q'; EU.splitId = null;
E.editorSplit(null, true);
expect(EU.splitId === 'nb-n1' && /authoring-panes is-split is-vertical/.test(pageEditor()), 'SQL-15 vertical split open');
E.editorSplit(null, false);
expect(EU.splitId === 'nb-n1' && /authoring-panes is-split"/.test(pageEditor()), 'SQL-15 switches side by side without closing');
E.editorSplit(null, false);
expect(EU.splitId === null, 'SQL-15 closes the division');

// SQL-11: Add to dashboard — on a new dashboard and in the draft of an existing one.
const sent = {};
dashboardsApi.create = async (title, pages) => { sent.create = draftBody({title, pages}); return {value: {application: {ref: {id: 'd-new'}, title}, pages}, etag: '"1"'}; };
dashboardsApi.open = async () => ({value: {application: {ref: {id: 'd1'}, title: 'Sales'}, pages: [{id: 'p1', title: 'Page 1', widgets: []}], filters: []}, etag: '"3"'});
dashboardsApi.saveDraft = async (id, etag, doc) => { sent.draft = {id, etag, body: draftBody(doc)}; return {value: {}, etag: '"4"'}; };
const columns = [{name: 'id', type: 'integer'}, {name: 'total', type: 'double'}];
await addQueryToDashboard(null, {id: 'orders-q', name: 'Orders', ref}, columns);
await addQueryToDashboard('d1', {id: 'orders-q', name: 'Orders', ref}, columns);
expect(sent.create?.title === 'Orders dashboard', 'new dashboard with the name of the query');
expect(sent.draft?.etag === '"3"' && sent.draft.body.pages[0].widgets.length === 1, 'existing draft receives widget with read revision');

// SQL-21, SQL-22: Queries list.
const u = queriesState(); Object.assign(u, {status: 'success', items: [{id: 'orders-q', name: 'Orders', owner: 'ana@example.com', tags: []}]});
const list = pageQueries(u);
expect(enabled(list, 'data-a="catalogFeedbackOpen"'), 'SQL-21 Send feedback ligado');
const row = queriesOverlay({type: 'queriesRow', id: 'orders-q'});
expect(enabled(row, 'data-a="queriesRenameOpen"'), 'SQL-22 Rename ligado');
expect(enabled(row, 'data-a="queriesCopyLink"'), 'SQL-22 Copy link ligado');
expect(queryLink('orders-q').endsWith('#/editor?id=orders-q'), 'Copy link usa o endereço único da consulta: ' + queryLink('orders-q'));
const rename = queriesOverlay({type: 'queriesRename', id: 'orders-q'});
expect(/data-submit="queriesRenameSave"/.test(rename) && rename.includes('value="Orders"'), 'Rename opens with current name');

// SQL-19, SQL-20: Search and Show all filters (Location, Status, Last Modified) from Queries' list.
const {Q, QI} = await import(base + 'actions/queries.js');
const {workspaceOverlay} = await import(base + 'overlays/workspace.js');
const {W} = await import(base + 'actions/workspace.js');
const {S: store} = await import(base + 'core/store.js');
expect(/<input data-in="queriesSearch"/.test(list) && !/queries-search[^]*disabled/.test(list.split('queries-quick-controls')[0]), 'SQL-19 busca ligada');
expect(enabled(list, 'data-a="queriesFilters"'), 'SQL-20 Show all filters ligado');
Object.assign(u, {filtersOpen: true, favoriteOnly: true, shared: true, days: 7, parentId: 'f-reports', parentName: '/Users/ana/Reports', q: 'receita'});
const panel = pageQueries(u);
expect(/class="queries-filters"/.test(panel), 'SQL-20 filter panel open');
expect(/<input type="text" readonly data-a="queriesLocationPick"[^>]*value="\/Users\/ana\/Reports"/.test(panel), 'Location shows the chosen folder');
expect(/data-in="queriesStatus" data-value="favorite" checked/.test(panel) && /data-in="queriesStatus" data-value="shared" checked/.test(panel), 'Status › Favorited e Shared with me');
expect(/data-in="queriesDays" data-value="7" checked/.test(panel) && /data-value="1"/.test(panel) && /data-value="30"/.test(panel), 'Last Modified with 24 hours, 7 and 30 days');
expect(enabled(panel, 'data-a="queriesClearSearch"'), 'Clear search appears with text');
// The upload sends the filters to the server.
const urls = [];
globalThis.fetch = async url => { urls.push(String(url)); return {ok: true, status: 200, headers: {get: () => null}, json: async () => String(url).startsWith('/v1/queries') ? {items: [], nextCursor: null} : {items: []}}; };
store.ui.route = 'queries';
const {loadQueries} = await import(base + 'actions/queries.js');
await loadQueries();
const listed = urls.find(url => url.startsWith('/v1/queries?'));
expect(!!listed, 'a lista foi pedida ao servidor: ' + urls.join(' '));
// Location: The choice uses the Workspace folder dialog, which accepts any readable folder.
workspaceApi.roots = async () => ({root: {id: 'root', kind: 'folder', name: 'Workspace', canCreate: false}, home: {id: 'home-ana', kind: 'folder', name: 'ana', canCreate: true}});
workspaceApi.get = async id => ({id, kind: 'folder', name: id, canCreate: false});
workspaceApi.list = async () => [{id: 'f-shared', kind: 'folder', name: 'Shared reports', type: 'Folder', parent: 'root', canCreate: false}];
Object.assign(u, {parentId: null, parentName: ''});
await Q.queriesLocationPick({dataset: {}});
await new Promise(resolve => setTimeout(resolve, 20));
const pick = workspaceOverlay(store.ui.overlay);
expect(store.ui.overlay?.operation === 'pick' && store.ui.overlay.anyFolder === true, 'Location opens folder choice');
expect(/data-a="closeOverlay">/.test(pick) && enabled(pick, 'data-a="moveSubmit"'), 'Cancel closes and Select goes for read-only folder');
await W.moveEnter({dataset: {id: 'f-shared'}});
await W.moveSubmit();
expect(u.parentId === 'f-shared' && !store.ui.overlay, 'Location guarda a pasta escolhida e fecha: ' + u.parentId);

// SQL-04: Run selected, cursor instruction and Run all states run snippets of saved text; LIMIT 1000 off reads all pages.
const {queryStatements} = await import(base + 'ui/code-editor.js');
const {editorRemote} = await import(base + 'services/editor-remote.js');
expect(JSON.stringify(queryStatements('nada:c', {allStatements: true}, 'SELECT 1;')) === '[null]', 'one instruction runs the whole query save');
expect(JSON.stringify(queryStatements('nada:c', {allStatements: true}, 'SELECT 1;\n-- dois\nSELECT 2;')) === JSON.stringify(['SELECT 1', '-- dois\nSELECT 2']), 'Run all states runs each instruction, with comments');
const posted = [], pages = [];
globalThis.fetch = async (path, init = {}) => {
  const url = String(path);
  if (url === '/auth/state') return {ok: true, status: 200, headers: new Headers(), json: async () => ({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)})};
  const reply = body => ({ok: true, status: url === '/v1/queries' ? 202 : 200, headers: new Headers(), json: async () => body});
  const run = {kind: 'run', tenantId: 't', workspaceId: 'w', id: 'run-1'};
  if (url === '/v1/queries') { posted.push(JSON.parse(init.body)); return reply({ref: run, state: 'succeeded'}); }
  if (url.startsWith('/v1/results/run-1')) {
    pages.push(url);
    const cursor = new URL(url, 'http://x').searchParams.get('cursor');
    return reply({run, schema: {columns: [{name: 'n', type: 'integer', nullable: false}]}, rows: [[{type: 'integer', value: cursor ? '2' : '1'}]], page: {nextCursor: cursor ? null : 'p2', partial: false}, policyVersion: 'p', expiresAt: '2026-11-03T00:00:00.000Z'});
  }
  return reply({items: []});
};
await (await import(base + 'real/auth.js')).initializeAuth();
const firstPage = await editorRemote.run('orders-q', undefined, null, {statement: 'SELECT count(*) AS n FROM workspace.default.orders'});
expect(firstPage.rows.length === 1 && /first page only/.test(firstPage.note) && pages.length === 1, 'LIMIT 1000 on reads the first page');
// SQL-18: The query computer menu lists SQL warehouses and the choice is valid for the session; run sends the chosen pool.
const {computePools} = await import(base + 'services/compute-pools-api.js');
const {sessionCompute} = await import(base + 'services/session-compute.js');
computePools.cachedList = () => [{id: 'pool-a', name: 'Starter', status: 'Running'}, {id: 'pool-b', name: 'Reports', status: 'Stopped'}];
const computeMenu = editorOverlay({type: 'editorCompute'});
expect(enabled(computeMenu, 'data-a="editorComputePick"[^>]*data-value="pool-b"'), 'SQL-18 o menu de compute troca o SQL warehouse: ' + computeMenu);
E.editorComputePick({dataset: {value: 'pool-b'}});
expect(sessionCompute.poolId() === 'pool-b', 'the choice is in session');
expect(/tb-compute[^>]*aria-label="Compute: Reports"/.test(pageEditor()), 'the bar shows the chosen SQL warehouse');
const everything = await editorRemote.run('orders-q', undefined, null, {allRows: true});
expect(everything.rows.map(row => row.n).join() === '1,2' && everything.note === '' && everything.allRows === true, 'LIMIT 1000 desligado e Run and download all rows leem todas as páginas: ' + JSON.stringify(everything.rows));
expect(pages.at(-1).includes('cursor=p2'), 'the second page uses the server cursor');
const refreshed = await editorRemote.refreshResult({runId: 'run-1', queryRef: ref, allRows: true});
expect(refreshed.rows.length === 2, 'the reread result follows the LIMIT 1000 of execution');
expect(posted[0].statement?.sql === 'SELECT count(*) AS n FROM workspace.default.orders' && posted[0].statement.context.catalog === 'workspace' && posted[1].statement === undefined, 'the passage goes in statement; the entire text runs without it');

// SQL-05: Schedule of the query saves lists jobs that run it, creates the job with the task of query, pauses and deletes by the Jobs API.
const jobCalls = [];
const job = (id, cron, state = 'active', queryId = 'orders-q') => ({ref: {tenantId: 't', workspaceId: 'w', kind: 'job', id, version: '1'}, name: 'Orders ' + id, ownerSubjectId: 's', tasks: [{id: 'q', kind: 'query', query: {...ref, id: queryId}, parameters: {}, budget: {}}], schedule: {cron, timezone: 'UTC'}, scheduleState: state, nextRunAt: null, revision: 1, createdAt: now});
globalThis.fetch = async (path, init = {}) => {
  const url = String(path), method = init.method || 'GET';
  jobCalls.push({method, url, body: init.body ? JSON.parse(init.body) : undefined, ifMatch: init.headers?.['If-Match']});
  const reply = (body, status = 200) => ({ok: true, status, headers: new Headers({etag: '"1"'}), json: async () => body});
  if (url.startsWith('/v1/jobs?')) return reply({items: [job('j1', '0 6 * * *'), job('j2', '0 7 * * *', 'active', 'other-q')], nextCursor: null});
  if (url === '/v1/jobs' && method === 'POST') return reply({...job('j3', jobCalls.at(-1).body.schedule.cron), name: jobCalls.at(-1).body.name}, 201);
  if (url === '/v1/jobs/j1/pause') return reply(job('j1', '0 6 * * *', 'paused'));
  if (url === '/v1/jobs/j1' && method === 'DELETE') return reply(job('j1', '0 6 * * *'));
  return reply({items: []});
};
expect(enabled(pageEditor(), 'data-a="editorSchedule"'), 'SQL-05 Schedule connected to the query bar');
await E.editorSchedule();
const scheduleOverlay = store.ui.overlay;
expect(scheduleOverlay?.kind === 'schedule' && scheduleOverlay.server === true && scheduleOverlay.items?.length === 1 && scheduleOverlay.view === 'list', 'Schedule lista só os jobs que rodam a consulta: ' + JSON.stringify(scheduleOverlay?.items?.map(i => i.id)));
const scheduleList = editorOverlay(scheduleOverlay);
expect(/Cron 0 6 \* \* \* \(UTC\)/.test(scheduleList) && enabled(scheduleList, 'data-a="editorScheduleToggle"') && enabled(scheduleList, 'data-a="editorScheduleDelete"'), 'list shows schedule in UTC, Pause and Delete');
await E.editorScheduleToggle({dataset: {id: 'j1'}});
expect(jobCalls.some(c => c.method === 'POST' && c.url === '/v1/jobs/j1/pause' && c.ifMatch === '"1"') && scheduleOverlay.items[0].enabled === false, 'Pause pausa o job no servidor');
E.editorScheduleNew();
expect(scheduleOverlay.view === 'form' && scheduleOverlay.form.notifications.length === 0 && /data-op="computeToggle"/.test(editorOverlay(scheduleOverlay)), 'Add schedule opens job form');
scheduleOverlay.form.computeOpen = true;
expect(/data-value="pool-b"/.test(editorOverlay(scheduleOverlay)) && /data-value="Serverless"/.test(editorOverlay(scheduleOverlay)), 'Compute Serverless list and person\'s SQL warehouses');
const {querySchedules} = await import(base + 'services/query-schedules.js');
await querySchedules.create('orders-q', {...scheduleOverlay.form, name: 'Orders daily', mode: 'cron', cronUnit: 'Day', time: '09:30', timezone: 'America/Sao_Paulo', compute: 'pool-b', parameters: [{key: 'region', value: 'south'}]}, new Date('2026-11-02T12:00:00Z'));
const scheduleCreate = jobCalls.find(c => c.url === '/v1/jobs' && c.method === 'POST')?.body;
expect(scheduleCreate?.schedule?.cron === '30 9 * * *' && scheduleCreate.schedule.timezone === 'America/Sao_Paulo' && scheduleCreate.tasks[0].query.id === 'orders-q' && scheduleCreate.tasks[0].latestVersion === true, '09:30 no fuso de São Paulo, na última versão salva: ' + JSON.stringify(scheduleCreate?.schedule));
await E.editorScheduleDelete({dataset: {id: 'j1'}});
expect(jobCalls.some(c => c.method === 'DELETE' && c.url === '/v1/jobs/j1') && !scheduleOverlay.items.some(i => i.id === 'j1'), 'Delete deletes job on server');

// SQL-24: The exported profile takes what the server measured from the run; the import shows this record in the detail panel.
const {queryHistory, historyRow, readProfile} = await import(base + 'services/query-history.js');
const {renderHistoryDetails} = await import(base + 'components/query-history-details.js');
const historyItem = (id, status) => ({run: {...ref, kind: 'run', id}, query: ref, sql: 'SELECT count(*) FROM orders', subjectId: 's', status, createdAt: now, startedAt: now, finishedAt: now, durationMs: 120, queueDurationMs: 20, compileDurationMs: 10, executionDurationMs: 80, resultReadDurationMs: 10, rowsRead: 5000, bytesRead: 40960, rowCount: 1, error: null, statementType: 'SELECT', computePoolId: 'pool-b'});
globalThis.fetch = async url => ({ok: true, status: 200, headers: new Headers(), json: async () => ({items: String(url).includes('run-done') || !String(url).includes('query=') ? [historyItem('run-done', 'succeeded'), historyItem('run-live', 'running')] : [], nextCursor: null})});
await queryHistory.list({});
const profileDoc = await queryHistory.exportProfile('run-done');
expect(profileDoc.format === 'datacube.query-profile' && profileDoc.metrics.executionMs === 80 && profileDoc.metrics.bytesRead === 40960 && !('operators' in profileDoc), 'Download profile exporta as medidas do servidor: ' + JSON.stringify(profileDoc));
expect(/data-a="historyDownloadProfile">/.test(renderHistoryDetails({detailStatus: 'success', details: queryHistory.getCurrent('run-done')})), 'Download profile connected to run finished');
let liveRefused = false; try { await queryHistory.exportProfile('run-live'); } catch { liveRefused = true; }
expect(liveRefused, 'Run in progress yet has no profile');
const imported = queryHistory.importProfile(JSON.stringify(profileDoc));
expect(imported.executionDuration === 80 && imported.rowsRead === 5000 && imported.statementText === 'SELECT count(*) FROM orders' && /Imported record/.test(renderHistoryDetails({detailStatus: 'success', details: imported, detailImported: true, detailMode: 'summary'})), 'Import shows imported log');
let badRefused = 0; for (const bad of ['{', JSON.stringify({...profileDoc, format: 'x'}), JSON.stringify({...profileDoc, metrics: {...profileDoc.metrics, rowsRead: -1}})]) { try { readProfile(bad); } catch { badRefused++; } }
expect(badRefused === 3, 'JSON that is not exported profile is refused');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({dashboardCreate: sent.create, dashboardDraft: sent.draft.body, queriesList: listed, queryRuns: posted, scheduleCreate}));
process.exit(0);
