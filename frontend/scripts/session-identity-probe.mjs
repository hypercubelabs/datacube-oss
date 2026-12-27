// Screen proof (Node with DOM minimum) from front R3G: who acts on Ontology screens is the session person, and feedback from the
// profile menu and Discover description editor goes to the server (POST /v1/feedback), without copying in the browser.
// session-identity-bodies.test.mjs; exits with code different from zero on the first failure and prints on the last line the sent bodies.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/home'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'ana@example.com', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };

const calls = [];
globalThis.fetch = async (path, init = {}) => {
  const url = String(path), method = init.method || 'GET';
  calls.push({method, url, body: init.body ? JSON.parse(init.body) : undefined});
  const reply = (body, status = 200) => ({ok: true, status, headers: new Headers({etag: '"1"'}), json: async () => body});
  if (url === '/auth/state') return reply({authenticated: false, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(40)});
  if (url === '/v1/feedback' && method === 'POST') return reply({id: 'f' + calls.length, createdAt: new Date().toISOString()}, 201);
  return reply({items: []});
};
await (await import(base + 'real/auth.js')).initializeAuth();
const posted = () => calls.filter(c => c.method === 'POST' && c.url === '/v1/feedback').map(c => c.body);

// Ontology (Foundry): The author of logs, branches, functions, analyses and executions is the person of the session.
const {ME} = await import(base + 'services/dx-data.js');
expect(ME.name === 'ana@example.com', 'ME vem da sessão: ' + ME.name);
sessionInfo.set({email: 'bruno@example.com', principal: {workspaceId: 'w', subjectId: 's2', tenantId: 't'}, logout() {}});
expect(ME.name === 'bruno@example.com', 'ME acompanha a sessão atual: ' + ME.name);
sessionInfo.set({email: 'ana@example.com', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});

// Profile menu: "Send feedback" is turned on and opens the upload to the server.
const {renderLayer} = await import(base + 'overlays/layer.js');
const {A} = await import(base + 'actions/actions.js');
S.ui.overlay = {type: 'profile', opener: null};
const html = renderLayer();
const tag = (html.match(/<button[^>]*data-a="sendFeedback"[^>]*>/) || [])[0];
expect(!!tag && !/aria-disabled="true"/.test(tag), 'Send feedback ligado no menu do perfil: ' + (tag || 'ausente'));
S.ui.overlay = null;
await A.sendFeedback(null);
expect(S.ui.overlay?.type === 'catalogFeedback', 'Send feedback abre o diálogo que envia ao servidor: ' + S.ui.overlay?.type);
S.ui.overlay.text = 'The **profile** menu works';
await (await import(base + 'actions/catalog-menus.js')).CMS.catalogFeedbackSend();
expect(posted().length === 1 && posted()[0].text === 'The **profile** menu works', 'o feedback do perfil vai ao servidor: ' + JSON.stringify(posted()));
let local = '';
try { local = localStorage.getItem('databricks.profile.local.v1') || ''; } catch { local = ''; }
expect(!local.includes('profile** menu'), 'none of the feedback stayed in the browser');

// Discover: "Send feedback with markdown" sends to the server, does not record local activity.
const {DR} = await import(base + 'actions/discover-rich.js');
S.ui.discover = {form: {saving: false, canEdit: true, draft: {descriptionDoc: ''}, child: 'richFeedback', richFeedback: 'Markdown *preview* is great'}};
const before = JSON.stringify(S.data?.activity || []);
await DR.discoverRichFeedbackSave();
expect(posted().length === 2 && posted()[1].text === 'Markdown *preview* is great', 'o feedback do Discover vai ao servidor: ' + JSON.stringify(posted()));
expect(JSON.stringify(S.data?.activity || []) === before, 'Discover feedback does not record local activity');
expect(S.ui.discover.form.child !== 'richFeedback', 'dialogue closes after upload');

// R4C: Catalog › table › Create › Query opens a new query of the server in SQL Editor, with the catalog and schema of the table;
// Nothing is born only in the browser with the local user owner.
const resourcesBefore = JSON.stringify(S.data?.resources || []);
S.ui.catalog = {...(S.ui.catalog || {}), table: {id: 'main.vendas.pedidos', fullName: 'main.vendas.pedidos'}};
location.hash = '#/catalog';
await A.catalogTableCreateItem({dataset: {value: 'Query'}});
expect(location.hash === '#/sql-editor?new=1&catalog=main&schema=vendas', 'Create › Query vai ao SQL Editor do servidor: ' + location.hash);
expect(JSON.stringify(S.data?.resources || []) === resourcesBefore, 'Create › Query does not record local resource');
// Home: The list comes from the server adapter, without the "/Users/Local user/Drafts" sample items.
const {homeService} = await import(base + 'services/home.js');
const suggested = await homeService.list('Suggested');
expect(!JSON.stringify(suggested).includes('Local user') && !suggested.some(item => /^sample-/.test(item.id)), 'Home sem itens de exemplo: ' + JSON.stringify(suggested));
// Top: Without the person of the session, the avatar label is empty instead of "Local user".
const {renderTopbar} = await import(base + 'shell/chrome.js');
expect(!renderTopbar({route: 'home'}, {}).includes('Local user'), 'top without "Local user"');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({feedback: posted()}));
process.exit(0);
