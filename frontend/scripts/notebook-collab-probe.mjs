// Screen proof (Node with the DOM minimum) front R3G: The notebook schedule turns job from the server with the notebook task, Share
// and comments only exist on the server and no person is fixed in the code. Rounded by notebook-collab-bodies.test.mjs; exits with code
// unlike zero in the first failure and prints on the last line the bodies that the screen would send, for testing to check against the contract.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/editor'});
const base = new URL('../src/', import.meta.url).href;
const {S, OWNER} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'ana@example.com', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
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
const {notebookComments} = await import(base + 'services/notebook-collab.js');
const {scheduleDefaults} = await import(base + 'components/notebook-collab.js');
const {E} = await import(base + 'actions/editor.js');

const button = (html, attrs) => { const m = html.match(new RegExp(`<button[^>]*${attrs}[^>]*>`)); return m ? m[0] : null; };
const enabled = (html, attrs) => { const tag = button(html, attrs); return !!tag && !/\sdisabled|aria-disabled="true"/.test(tag); };

// An open server notebook in the editor (it has been on the server since creation).
const ref = {tenantId: 't', workspaceId: 'w', kind: 'notebook', id: 'n1', version: '1'};
const now = new Date().toISOString();
const PATH = '/Users/ana@example.com/Analysis';
resources.adoptRemote({id: 'nb-n1', type: 'Notebook', name: 'Analysis', folder: 'Home', owner: OWNER, language: 'Python', content: '', createdAt: now, updatedAt: now, cells: [{id: 'c1', language: 'Python', content: 'print(1)'}], parameters: [], comments: [], versions: [], remote: {notebookId: 'n1', ref, version: '1', etag: '"n"'}});
EU.tabs = ['nb-n1']; EU.activeId = 'nb-n1'; EU.focusedId = 'nb-n1';
authoring.open('nb-n1');
const asked = [];
workspaceApi.entry = async id => { asked.push(id); return {id, name: 'Analysis', path: PATH}; };

const calls = [];
const job = (id, task, state = 'active') => ({ref: {tenantId: 't', workspaceId: 'w', kind: 'job', id, version: '1'}, name: 'Analysis ' + id, ownerSubjectId: 's', tasks: [task], schedule: {cron: '0 6 * * *', timezone: 'UTC'}, scheduleState: state, nextRunAt: null, revision: 1, createdAt: now});
const notebookTask = (path, source) => ({id: 'nb', kind: 'notebook', notebook: {path, ...(source ? {source} : {}), parameters: {}}});
globalThis.fetch = async (path, init = {}) => {
  const url = String(path), method = init.method || 'GET';
  calls.push({method, url, body: init.body ? JSON.parse(init.body) : undefined, ifMatch: init.headers?.['If-Match']});
  const reply = (body, status = 200) => ({ok: true, status, headers: new Headers({etag: '"1"'}), json: async () => body});
  if (url === '/auth/state') return reply({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)});
  if (url.startsWith('/v1/jobs?')) return reply({items: [job('j1', notebookTask(PATH)), job('j2', notebookTask('/Users/ana@example.com/Other')), job('j3', notebookTask(PATH, 'GIT'))], nextCursor: null});
  if (url === '/v1/jobs' && method === 'POST') { const sent = calls.at(-1).body; return reply({...job('j4', sent.tasks[0]), name: sent.name, schedule: sent.schedule}, 201); }
  if (url === '/v1/jobs/j1/pause') return reply(job('j1', notebookTask(PATH), 'paused'));
  if (url === '/v1/jobs/j1' && method === 'DELETE') return reply(job('j1', notebookTask(PATH)));
  if (url.startsWith('/v1/notification-destinations')) return reply({items: [{id: 'd1', name: 'Ops channel', type: 'slack', revision: 1}], nextCursor: null});
  return reply({items: []});
};

await (await import(base + 'real/auth.js')).initializeAuth();
calls.length = 0;
// notebook schedule: the button is turned on, lists only jobs running this notebook along the way to workspace and creates the job through Jobs API.
expect(enabled(pageEditor(), 'data-a="editorSchedule"'), 'R3G Schedule connected to the laptop bar');
await E.editorSchedule();
const o = S.ui.overlay;
expect(o?.kind === 'schedule' && o.server === true && o.view === 'list', 'Schedule do notebook abre a lista dos jobs do servidor: ' + JSON.stringify(o && {kind: o.kind, view: o.view}));
expect(o?.items?.map(i => i.id).join() === 'j1', 'só o job da tarefa de notebook neste caminho (nem outro caminho, nem Git): ' + JSON.stringify(o?.items?.map(i => i.id)));
expect(asked.includes('n1'), 'notebook path comes from server (GET /v1/assets/{id})');
expect(calls.some(c => c.url.startsWith('/v1/notification-destinations') && c.url.includes('usable=true')), 'Notifications offers usable destinations');
const list = editorOverlay(o);
expect(enabled(list, 'data-a="editorScheduleToggle"') && enabled(list, 'data-a="editorScheduleDelete"'), 'list shows Pause and Delete');
await E.editorScheduleToggle({dataset: {id: 'j1'}});
expect(calls.some(c => c.method === 'POST' && c.url === '/v1/jobs/j1/pause' && c.ifMatch === '"1"') && o.items[0].enabled === false, 'Pause pausa o job no servidor');
E.editorScheduleNew();
expect(o.view === 'form' && o.form.notifications.length === 0, 'Add schedule opens the form without fixed person');
const form = editorOverlay(o);
expect(!/@(gmail|hotmail|outlook|yahoo|icloud)\./i.test(form) && !/Serverless GPU/.test(form), 'the form does not bring fixed e-mail or compute that the server does not have');
const {querySchedules} = await import(base + 'services/query-schedules.js');
await querySchedules.create('nb-n1', {...o.form, name: 'Analysis daily', mode: 'cron', cronUnit: 'Day', time: '07:15', timezone: 'America/Sao_Paulo', compute: 'Serverless', notifications: [{email: 'ana@example.com', events: ['On failure']}, {dest: 'd1', email: '', events: ['On success']}], parameters: [{key: 'region', value: 'south'}]}, new Date('2026-11-02T12:00:00Z'));
const scheduleCreate = calls.find(c => c.url === '/v1/jobs' && c.method === 'POST')?.body;
expect(scheduleCreate?.tasks?.[0]?.kind === 'notebook' && scheduleCreate.tasks[0].notebook.path === PATH && scheduleCreate.schedule?.cron === '15 7 * * *', 'o job roda o notebook pelo caminho, 07:15 no fuso escolhido: ' + JSON.stringify(scheduleCreate));
expect(querySchedules.list('nb-n1').some(i => i.id === 'j4'), 'created job enters list');
await E.editorScheduleDelete({dataset: {id: 'j1'}});
expect(calls.some(c => c.method === 'DELETE' && c.url === '/v1/jobs/j1') && !o.items.some(i => i.id === 'j1'), 'Delete deletes job on server');
expect(scheduleDefaults({name: 'x'}).notifications.length === 0, 'the form pattern does not bring any person');

// Server notebook share opens server permissions; an item that only exists in the browser does not open any local dialog.
S.ui.overlay = null;
E.editorShare(null);
expect(S.ui.overlay?.type !== 'editorDialog' || S.ui.overlay?.kind !== 'share', 'Share of notebook does not open local dialogue');
resources.adoptRemote({id: 'local-only', type: 'Notebook', name: 'Local', folder: 'Home', owner: OWNER, language: 'Python', content: 'x', createdAt: now, updatedAt: now, cells: [], parameters: [], comments: [], versions: []});
EU.tabs = ['nb-n1', 'local-only']; EU.activeId = 'local-only'; EU.focusedId = 'local-only';
authoring.open('local-only');
S.ui.overlay = null;
E.editorShare(null);
expect(S.ui.overlay === null, 'Share de item sem servidor não abre diálogo: ' + JSON.stringify(S.ui.overlay));
await E.editorSchedule();
expect(S.ui.overlay === null, 'Schedule de item sem servidor não abre agenda local: ' + JSON.stringify(S.ui.overlay));
expect(!enabled(pageEditor(), 'data-a="editorSchedule"'), 'without server, notebook Schedule is turned off');

// Comments: Only those on the server; item without server do not save comment on the browser.
expect(notebookComments.canComment('local-only') === false && notebookComments.canComment('nb-n1') === true, 'comment only on server item');
let refused = '';
try { await notebookComments.add('local-only', {text: 'x', cell: 'c1'}); } catch (error) { refused = error.message; }
expect(/Save this item/.test(refused), 'comentário em item sem servidor é recusado: ' + refused);
expect(notebookComments.counts('local-only').open === 0, 'nothing was saved in the browser');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({scheduleCreate}));
process.exit(0);
