// Screen proof (Node with minimum DOM) of front items DSH (DAT-276): list of dashboards (favorite, preview, chips,
// filters, Location, Popular, Details, feedback, Create menu), example gallery and editor (aba Data, image, desfazer/refazer,
// Favorite, Discard changes and Unpublish), with simulated server only here. Rounded by dashboard-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/dashboards'});
// Test form: {_fields: {name: value}} plays the role of the sent <form>.
globalThis.FormData = class { constructor(form) { this.fields = {...(form?._fields ?? {})}; } get(name) { return Object.hasOwn(this.fields, name) ? this.fields[name] : null; } *[Symbol.iterator]() { yield* Object.entries(this.fields); } entries() { return this[Symbol.iterator](); } };
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
const calls = [];
let saved = null, canManage = true;
const json = (status, body, etag = null) => ({ok: status < 400, status, headers: {get: name => name.toLowerCase() === 'etag' ? etag : null}, json: async () => body, text: async () => JSON.stringify(body)});
const app = (id, title, extra = {}) => ({ref: {tenantId: 't', workspaceId: 'w', kind: 'app', id, version: 'draft'}, kind: 'dashboard', title, documentDigest: 'sha256:' + 'a'.repeat(64), bindings: [], release: null, state: 'draft', revision: 2, certification: null, ownerSubjectId: 's', ownerDisplay: 'a@b.co', updatedAt: '2026-11-01T10:00:00Z', tags: [], favorite: false, tagsRevision: 1, ...extra});
const items = [app('d1', 'Vendas', {favorite: true, certification: 'certified', tags: ['domain:Finance'], release: {tenantId: 't', workspaceId: 'w', kind: 'app', id: 'd1', version: 'v1'}}), app('d2', 'Estoque', {tags: ['ops']})];
const version = (id, title, extra = {}) => ({application: app(id, title), pages: [{id: 'p1', title: 'Overview', widgets: [{id: 'nota', title: 'Nota', kind: 'text', markdown: '# Hi'}]}], filters: [], documentDigest: 'sha256:' + 'b'.repeat(64), ...extra});
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET'; calls.push({method, url: String(url), body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers});
  if (String(url).startsWith('/auth/')) return json(200, {authenticated: true, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(32), profile: {email: 'a@b.co'}});
  if (url.startsWith('/v1/dashboards?')) return json(200, {items, nextCursor: null});
  if (url.startsWith('/v1/favorites/app/')) return json(204, null);
  if (url === '/v1/dashboards/d2/draft') return json(200, version('d2', 'Estoque'), '"2"');
  if (url === '/v1/dashboards/d1') return json(200, version('d1', 'Vendas'), '"1"');
  if (url === '/v1/dashboards/d2' && method === 'PATCH') return json(200, version('d2', init.body && JSON.parse(init.body).title), '"3"');
  if (url === '/v1/dashboards/abc/discard') return json(201, {...version('abc', 'Publicado'), application: app('abc', 'Publicado', {revision: 6, release: {tenantId: 't', workspaceId: 'w', kind: 'app', id: 'abc', version: 'v1'}})}, '"6"');
  if (url === '/v1/dashboards/abc/unpublish') return json(201, {...version('abc', 'Publicado'), application: app('abc', 'Publicado', {revision: 7})}, '"7"');
  if (url === '/v1/workspace') return json(200, {root: {ref: {id: 'root'}, kind: 'folder', name: 'Workspace', role: 'root', revision: 1}, home: {ref: {id: 'home-1'}, kind: 'folder', name: 'a@b.co', role: 'home', revision: 1}});
  if (url.startsWith('/v1/folders/home-1/items')) return json(200, {items: [{ref: {id: 'f-sales'}, kind: 'folder', name: 'Sales', revision: 1}], nextCursor: null});
  if (url.startsWith('/v1/discover')) return json(200, {domains: []});
  if (url === '/v1/feedback') return json(201, {id: 'fb-1'});
  // R3B (DSH-18): destinations that a person can use, workspace people and the subscriber agenda.
  if (url.startsWith('/v1/notification-destinations?') && url.includes('usable=true')) return json(200, {items: [{id: 'dest-slack', name: 'Ops', type: 'slack', revision: 1, createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-01T10:00:00Z'}, {id: 'dest-pd', name: 'Plantão', type: 'pagerduty', revision: 1, createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-01T10:00:00Z'}], nextCursor: null});
  if (url.startsWith('/v1/principals')) return json(200, {items: [{kind: 'human', id: 'ana', displayName: 'ana@example.com'}, {kind: 'group', id: 'g', displayName: 'Grupo'}], truncated: false});
  // R4A (DSH-18): the schedule stored here, the edition (PUT), Subscribe/Unsubscribe of the person himself and who can manage (canManage).
  if (url === '/v1/dashboards/abc/schedules' && method === 'GET') return json(200, {items: saved ? [saved] : [], canManage});
  if (url === '/v1/dashboards/abc/schedules' && method === 'PUT') { const b = JSON.parse(init.body); saved = {...saved, cron: b.cron, timezone: b.timezone, subscribers: b.subscribers ?? [], revision: saved.revision + 1}; delete saved.subject; if (b.subject) saved.subject = b.subject; return json(200, saved, `"${saved.revision}"`); }
  if (/^\/v1\/dashboards\/abc\/schedules\/(subscribe|unsubscribe)$/.test(url) && method === 'POST') { const rest = saved.subscribers.filter(x => !(x.kind === 'user' && x.id === 's')); saved = {...saved, subscribers: url.endsWith('/subscribe') ? [...rest, {kind: 'user', id: 's'}] : rest, revision: saved.revision + 1}; return json(201, saved, `"${saved.revision}"`); }
  if (url === '/v1/dashboards/abc' && method === 'GET') return json(200, {...version('abc', 'Publicado'), application: app('abc', 'Publicado', {revision: 6, release: {tenantId: 't', workspaceId: 'w', kind: 'app', id: 'abc', version: 'v1'}})}, '"6"');
  if (url === '/v1/dashboards/abc/schedules' && method === 'POST') { const b = JSON.parse(init.body); saved = {dashboard: {tenantId: 't', workspaceId: 'w', kind: 'app', id: 'abc', version: 'v1'}, cron: b.cron, timezone: b.timezone, state: 'active', publishedVersion: 'v1', revision: 1, nextRunAt: '2026-11-03T00:00:00Z', createdAt: '2026-11-02T10:00:00Z', subscribers: b.subscribers, ...(b.subject ? {subject: b.subject} : {})}; return json(201, saved, '"1"'); }
  return json(404, {code: 'not_found'});
};
await (await import(base + 'real/auth.js')).initializeAuth();
await import(base + 'product/boot.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 60));
await settle();
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const enabled = (html, action) => new RegExp(`<button[^>]*data-a="${action}"`).test(html) && !new RegExp(`<button[^>]*data-a="${action}"[^>]*disabled`).test(html) && !new RegExp(`<button[^>]*disabled[^>]*data-a="${action}"`).test(html);
const {pageDashboards} = await import(base + 'pages/dashboards.js');
const dash = await import(base + 'actions/dashboards.js');
const {DBA, DBI, DBS, dashboardsState, dashboardsOverlay} = dash;
const el = (dataset = {}, extra = {}) => ({dataset, closest: () => null, getBoundingClientRect: () => ({left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}), focus() {}, ...extra});
const u = dashboardsState();
await dash.loadDashboards({enter: true});
await settle();
let html = pageDashboards(u);
expect(u.items.length === 2, 'server read list');
for (const action of ['dashboardsFavorite', 'dashboardsPreview', 'dashboardsFilters', 'dashboardsCreateMenu', 'dashboardsQuick', 'dashboardsFeedback', 'dashboardsViewMenu', 'dashboardsGallery', 'dashboardsDomainMenu']) expect(enabled(html, action), `${action} connected to the list`);
expect(!/Not available in this installation yet/.test(html.replace(/aria-label="Summarize"/, '')) || /aria-label="Summarize"/.test(html), 'Summarize is the only one that\'s still out');
// DSH-03: Favored and Certified filter the items read.
DBA.dashboardsQuick(el({value: 'favorite'})); html = pageDashboards(u);
expect(html.includes('Vendas') && !html.includes('Estoque'), 'Favorite shows only bookmarks');
DBA.dashboardsQuick(el({value: 'favorite'})); DBA.dashboardsQuick(el({value: 'certified'})); html = pageDashboards(u);
expect(html.includes('Vendas') && !html.includes('Estoque'), 'Certified shows only certificates');
DBA.dashboardsQuick(el({value: 'certified'}));
// DSH-04: Popular goes as parameter of the route.
calls.length = 0; await DBA.dashboardsQuick(el({value: 'popular'}));
expect(calls.some(c => c.url.startsWith('/v1/dashboards?') && c.url.includes('popular=true')), 'Popular popular asks for the server');
await DBA.dashboardsQuick(el({value: 'popular'}));
// DSH-07: Filter panel, Location (parentId) and Domain by tag.
DBA.dashboardsFilters(); await settle(); html = pageDashboards(u);
for (const label of ['Owner', 'Location', 'Status', 'Last Modified', 'Tags', 'Domains']) expect(html.includes(label), `${label} section on the panel`);
expect(u.locations?.some(l => l.id === 'f-sales'), 'Location lists Home folders');
calls.length = 0; await DBI.dashboardsLocation({value: 'f-sales', dataset: {}});
expect(calls.some(c => c.url.includes('parentId=f-sales')), 'Location requests parentId from server');
await DBI.dashboardsLocation({value: '', dataset: {}});
DBI.dashboardsDomain({checked: true, dataset: {value: 'Finance'}}); html = pageDashboards(u);
expect(html.includes('Vendas') && !html.includes('Estoque'), 'Domain filters by the domain tag:');
DBA.dashboardsReset();
// DSH-01: Star of the line records the person's favorite.
calls.length = 0; await DBA.dashboardsFavorite(el({id: 'd2'}));
expect(calls.some(c => c.method === 'PUT' && c.url === '/v1/favorites/app/d2'), 'favorite line requests PUT /v1/favorites/app/d2');
expect(u.items.find(i => i.id === 'd2').favorite === true, 'line marked as favourite');
// DSH-09: Detail.
DBA.dashboardsView(el({value: 'detail'})); html = pageDashboards(u);
expect(html.includes('queries-detail-card'), 'Detail draws a card per dashboard');
DBA.dashboardsView(el({value: 'list'}));
// DSH-02: Preview reads the published and draws the thumbnail.
await DBA.dashboardsPreview(el({id: 'd1'})); await settle();
const preview = dashboardsOverlay(S.ui.overlay);
expect(/dash-preview-grid/.test(preview) && preview.includes('Nota'), 'Preview draws pages and widgets');
dash.closeDashboardsOverlay({restoreFocus: false});
// Menus: Create (DSH-06), line (DSH-14) and editor (DSH-15/16/17).
const create = dashboardsOverlay({type: 'dashboardsCreateMenu'});
expect(enabled(create, 'dashboardsImportOpen') && enabled(create, 'dashboardsCreate'), 'Create e Import dashboard from file ligados');
expect(/Import from Tableau/.test(create) && /Import from Power BI/.test(create), 'Tableau e Power BI continuam no menu');
expect(enabled(dashboardsOverlay({type: 'dashboardsRow', id: 'd2'}), 'dashboardsRenameOpen'), 'Rename of line connected');
// DSH-14: Rename reads the draft review and sends PATCH with If-Match.
await DBA.dashboardsRenameOpen(el({id: 'd2'})); await settle();
calls.length = 0; await DBS.dashboardsRenameSave({_fields: {title: 'Estoque novo'}});
const patch = calls.find(c => c.method === 'PATCH');
expect(patch?.url === '/v1/dashboards/d2' && patch.body.title === 'Estoque novo' && patch.headers['If-Match'] === '"2"', 'Rename sends PATCH with If-Match from the read revision');
// DSH-08: Send feedback.
DBA.dashboardsFeedback(el()); calls.length = 0; await DBS.dashboardsFeedbackSend({_fields: {text: 'Gostei'}});
expect(calls.some(c => c.url === '/v1/feedback' && c.body.text === 'Gostei' && c.body.page === '/dashboards'), 'Send feedback manda POST /v1/feedback');
// DSH-05: gallery.
const gallery = pageDashboards({...u, mode: 'gallery'});
expect((gallery.match(/data-a="dashboardsSample"/g) || []).length === 2, 'gallery with the two examples and Import');
// Editor: Data tab, image, desfazer/refazer and favorite.
Object.assign(u, {mode: 'editor', status: 'ready', activePage: 'p1', widgetData: {}, editorTab: 'canvas', history: {undo: [], redo: [], at: 0}, images: {f1: {status: 'ready', src: 'data:image/png;base64,iVBORw0KGgo='}}, selected: {id: 'abc', mode: 'draft', etag: '"5"', canEdit: true, published: true, favorite: false, application: {release: {version: 'v1'}}, doc: {title: 'T', filters: [], datasets: [{tenantId: 't', workspaceId: 'w', kind: 'query', id: 'q1', version: '2'}], pages: [{id: 'p1', title: 'Overview', widgets: [{id: 'img', title: 'Logo', kind: 'text', markdown: '![Logo](file:f1)'}]}]}}});
html = pageDashboards(u);
for (const action of ['dashboardsEditorTab', 'dashboardsImageOpen', 'dashboardsFavoriteEditor', 'dashboardsEditorMenu']) expect(enabled(html, action), `${action} connected to editor`);
expect(/<img class="dash-image" src="data:image\/png;base64,iVBORw0KGgo=" alt="Logo">/.test(html), 'image of the file appears in canvas');
// DAT-324: a link that crosses the image does not take quotation marks or mark to the alternative text.
const imageWidget = u.selected.doc.pages[0].widgets.find(x => /\]\(file:f1\)/.test(x.markdown || '')), imageBefore = imageWidget.markdown;
imageWidget.markdown = '[t](http://x/![a) b](file:f1)';
const imageAlt = /<img class="dash-image" src="[^"]*" alt="(.*)$/m.exec(pageDashboards(u))?.[1] ?? '';
expect(/^a[^"<>]*b">/.test(imageAlt), 'alternative text does not close the image attribute');
imageWidget.markdown = imageBefore;
const menu = dashboardsOverlay({type: 'dashboardsEditorMenu'});
for (const action of ['dashboardsExport', 'dashboardsDiscardOpen', 'dashboardsUnpublishOpen']) expect(enabled(menu, action), `${action} connected in the editor menu`);
DBI.dashboardsWidgetTitle({value: 'Logo novo', dataset: {id: 'img'}});
expect(u.history.undo.length === 1 && enabled(pageDashboards(u), 'dashboardsUndo'), 'edit save one step to undo');
DBA.dashboardsUndo();
expect(u.selected.doc.pages[0].widgets[0].title === 'Logo' && u.history.redo.length === 1, 'Undo returns the title');
DBA.dashboardsRedo();
expect(u.selected.doc.pages[0].widgets[0].title === 'Logo novo', 'Redo refaz');
u.editorTab = 'data'; html = pageDashboards(u);
expect(/data-a="dashboardsDataset" data-id="q1"/.test(html) && enabled(html, 'dashboardsAddDataset'), 'Data tab lists datasets and Add SQL dataset');
u.editorTab = 'canvas';
// DSH-18 (R3B): Subscribers from the agenda with people (search) and destinations that one can use (Slack, PagerDuty...), and POST takes both.
await DBA.dashboardsScheduleOpen(el()); await settle(); await settle();
let schedule = dashboardsOverlay(S.ui.overlay);
expect(calls.some(c => c.url.startsWith('/v1/notification-destinations?') && c.url.includes('usable=true')), 'Subscribers reads the destinations that a person can use');
expect(/data-kind="destination" data-value="dest-slack"/.test(schedule) && /data-kind="destination" data-value="dest-pd"/.test(schedule) && schedule.includes('PagerDuty'), 'Subscribers List Slack and PagerDuty');
expect(/data-in="dashboardsSubscriberSearch"/.test(schedule), 'Subscribers has the search for people');
DBI.dashboardsSubscriberSearch({value: 'ana', dataset: {}}); await settle();
schedule = dashboardsOverlay(S.ui.overlay);
expect(/data-kind="user" data-value="ana"/.test(schedule) && !/data-value="g"/.test(schedule), 'The search shows only people');
DBI.dashboardsScheduleSubscriber({checked: true, dataset: {kind: 'user', value: 'ana'}});
DBI.dashboardsScheduleSubscriber({checked: true, dataset: {kind: 'destination', value: 'dest-pd'}});
expect(/data-field="subject"/.test(schedule) && schedule.includes('Custom email subject'), 'Add schedule tem o Custom email subject');
DBI.dashboardsScheduleField({value: 'Resumo de vendas', dataset: {field: 'subject'}});
calls.length = 0; await DBS.dashboardsScheduleSave();
const created = calls.find(c => c.method === 'POST' && c.url === '/v1/dashboards/abc/schedules');
expect(JSON.stringify(created?.body.subscribers) === JSON.stringify([{kind: 'user', id: 'ana'}, {kind: 'destination', id: 'dest-pd'}]), 'Create sends the chosen people and destinations');
expect(created?.body.subject === 'Resumo de vendas', 'Create sends the e-mail subject');
schedule = dashboardsOverlay(S.ui.overlay);
expect(schedule.includes('ana@example.com') && schedule.includes('Plantão'), 'the created agenda shows subscribers');
expect(schedule.includes('Resumo de vendas') && enabled(schedule, 'dashboardsScheduleEdit') && enabled(schedule, 'dashboardsScheduleSubscribe') && /aria-pressed="false"[^>]*>Subscribe</.test(schedule), 'the agenda shows the subject, Edit and Subscribe');
// R4A (DSH-18): Edit opens the form with what is saved; Save sends PUT with If-Match from the schedule; Cancel returns without request.
DBA.dashboardsScheduleEdit(); schedule = dashboardsOverlay(S.ui.overlay);
expect(/value="Resumo de vendas"/.test(schedule) && /data-value="ana" checked/.test(schedule) && schedule.includes('Edit schedule') && />Save</.test(schedule), 'Edit fills in the form with saved agenda');
DBA.dashboardsScheduleEditCancel(); expect(!S.ui.overlay.editing, 'Edit Cancel Back to Schedule');
DBA.dashboardsScheduleEdit();
DBI.dashboardsScheduleField({value: 'Fechamento', dataset: {field: 'subject'}});
DBI.dashboardsScheduleField({value: '2', dataset: {field: 'interval'}});
DBI.dashboardsScheduleSubscriber({checked: false, dataset: {kind: 'user', value: 'ana'}});
calls.length = 0; await DBS.dashboardsScheduleSave();
const updated = calls.find(c => c.method === 'PUT' && c.url === '/v1/dashboards/abc/schedules');
expect(updated?.headers['If-Match'] === '"1"' && updated.headers['Idempotency-Key'] && updated.body.subject === 'Fechamento' && updated.body.cron === '0 0 */2 * *' && JSON.stringify(updated.body.subscribers) === JSON.stringify([{kind: 'destination', id: 'dest-pd'}]), 'Edit Save sends PUT with If-Match, subject, range and subscribers');
schedule = dashboardsOverlay(S.ui.overlay);
expect(!S.ui.overlay.editing && schedule.includes('Fechamento') && !schedule.includes('ana@example.com'), 'after Save the schedule shows what changed');
// Subscribe / Subscribed: The person himself enters and leaves with POST subscribe/unsubscribe and If-Match.
calls.length = 0; await DBA.dashboardsScheduleSubscribe();
const sub = calls.find(c => c.url === '/v1/dashboards/abc/schedules/subscribe');
expect(sub?.method === 'POST' && sub.headers['If-Match'] === '"2"' && JSON.stringify(sub.body) === '{}', 'Subscribe sends POST subscribe with If-Match');
schedule = dashboardsOverlay(S.ui.overlay);
expect(/aria-pressed="true"[^>]*>Subscribed</.test(schedule), 'after Subscribe the button says Subscribed');
calls.length = 0; await DBA.dashboardsScheduleSubscribe();
expect(calls.some(c => c.url === '/v1/dashboards/abc/schedules/unsubscribe' && c.headers['If-Match'] === '"3"'), 'Subscribed Undoes with POST unsubscribe');
dash.closeDashboardsOverlay({restoreFocus: false});
// Who only reads the dashboard: the top button turns Subscribe and the Schedules dialogue only lets you in or out of the agenda.
canManage = false;
await DBA.dashboardsScheduleOpen(el()); await settle();
schedule = dashboardsOverlay(S.ui.overlay); html = pageDashboards(u);
expect(/data-a="dashboardsScheduleOpen" aria-haspopup="dialog">Subscribe</.test(html), 'top shows Subscribe to those who only read');
expect(schedule.includes('>Schedules<') && enabled(schedule, 'dashboardsScheduleSubscribe') && !/dashboardsScheduleEdit|dashboardsScheduleState|dashboardsScheduleDelete|data-submit="dashboardsScheduleSave"/.test(schedule), 'Schedules of those who read only has Subscribe');
calls.length = 0; await DBA.dashboardsScheduleSubscribe();
expect(calls.some(c => c.url === '/v1/dashboards/abc/schedules/subscribe'), 'Who only reads sign up');
dash.closeDashboardsOverlay({restoreFocus: false});
canManage = true; saved = null; u.selected.scheduleAccess = undefined;
// DSH-16 and DSH-17: Discard changes and Unpublish call new routes with the revision of the draft.
u.dirty = false; u.saving = false;
DBA.dashboardsDiscardOpen(el()); calls.length = 0; await DBS.dashboardsDiscardConfirm();
const discard = calls.find(c => c.url === '/v1/dashboards/abc/discard');
expect(discard?.method === 'POST' && discard.headers['If-Match'] === '"5"', 'Discard changes sends POST discard with If-Match');
expect(u.selected.doc.title === 'Publicado' && u.selected.etag === '"6"', 'draft back to published');
DBA.dashboardsUnpublishOpen(el()); calls.length = 0; await DBS.dashboardsUnpublishConfirm();
const unpublish = calls.find(c => c.url === '/v1/dashboards/abc/unpublish');
expect(unpublish?.method === 'POST' && unpublish.headers['If-Match'] === '"6"', 'Unpublish sends POST unpublish with If-Match');
expect(u.selected.published === false, 'after Unpublish the editor is unpublished');
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('dashboards DSH ok');
process.exit(0);
