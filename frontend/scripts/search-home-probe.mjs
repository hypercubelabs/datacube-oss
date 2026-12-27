// Screen Test (Node with minimum DOM) of Search items, Recents and Home connected in DAT-248 (front SRH): Certified and Deprecated
// Search filters, new More types of More types and Recent Type filter, Datacube AI Gateway and Good / Bad Suggestion category from Home.
// The patch is replaced by a call log: what the screen asks the server is checked here. Rounded by search-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/search?q=pedidos&certification=certified'});
const calls = [];
const reply = (status, body) => ({ok: status < 400, status, headers: {get: () => null}, json: async () => body});
globalThis.fetch = async (path, init = {}) => {
  calls.push({path: String(path), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined});
  if (String(path) === '/auth/state') return reply(200, {authenticated: true, setupRequired: false, recoveryRequired: false, csrfToken: 'c'.repeat(32), profile: {email: 'a@b.co'}});
  if (String(path).startsWith('/v1/feedback')) return reply(201, {id: 'fb1', workspaceId: 'w', subjectId: 's', page: '/home', text: 'x', rating: 5, mayContact: false, screenshot: null, createdAt: '2026-11-02T10:00:00.000Z'});
  if (String(path).startsWith('/v1/ai-gateway/registry')) return reply(200, {models: [{ref: {tenantId: 't', workspaceId: 'w', kind: 'model', id: 'chat-servico', version: 'v1'}, providerModelId: 'modelo-do-provedor'}], providers: [], policies: [], sources: [], canCreateProvider: false, canCreateModel: false});
  if (String(path).startsWith('/v1/search')) return reply(200, {items: [], page: {nextCursor: null}, policyVersion: 'p1'});
  return reply(404, {code: 'not_found'});
};
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await (await import(base + 'real/auth.js')).initializeAuth();
await new Promise(resolve => setTimeout(resolve, 80));
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {G, loadSearch} = await import(base + 'actions/global-search.js');
const {searchUi} = await import(base + 'core/search-state.js');
const {pageSearch} = await import(base + 'pages/search.js');
const {renderHome} = await import(base + 'pages/home-view.js');
const {resourceList} = await import(base + 'components/resource-list.js');
const {homeService} = await import(base + 'services/home.js');
const {SUPPORTED_TYPES, RECENT_TYPES} = await import(base + 'services/activity-api.js');
const {supportedType} = await import(base + 'services/search-api.js');
const {MORE_TYPES} = await import(base + 'services/search-filters.js');

// Search: the certification parameter reaches the server; the Pill and Certified check are marked; Deprecated changes the filter.
S.ui.route = 'search'; S.ui.params = {q: 'pedidos', certification: 'certified'};
calls.length = 0;
await loadSearch();
const asked = calls.find(call => call.path.startsWith('/v1/search?'));
expect(asked && new URLSearchParams(asked.path.split('?')[1]).get('certification') === 'certified', 'a busca pede certification=certified');
searchUi().panel = true;
const html = pageSearch();
expect(/aria-pressed="true"[^>]*data-a="searchPageCertified"|data-a="searchPageCertified"[^>]*aria-pressed="true"/.test(html), 'pill Certified marcado');
expect(/role="checkbox"[^>]*aria-checked="true"[^>]*data-a="searchPageCertified"|data-a="searchPageCertified"[^>]*(checked|aria-checked="true")/.test(html), 'Certified check marked on the panel');
expect(!/No deprecated assets exist/.test(html), 'without the notice of local prior');
G.searchPageDeprecated();
expect(/certification=deprecated/.test(location.hash), 'Precated changes filter to carefree');
G.searchPageDeprecated();
expect(!/certification=/.test(location.hash), 'Precapted again takes out the filter');

// More types: only the types with screen and index are turned on; the ones without screen on Datacube remain off.
for (const type of ['File', 'Function', 'Pipeline', 'Visual data prep', 'Tess Agent', 'Git folder', 'Metric view', 'App']) expect(supportedType(type), `More types › ${type} on`);
for (const type of ['Connection', 'Endpoint', 'Library']) expect(!supportedType(type), `More types › ${type} still without screen`);
expect(supportedType('Model'), 'More types › Connected Model');
expect(MORE_TYPES.some(([, type]) => type === 'Visual data prep'), 'Visual data prep is in More types');

// Recents: Apps hospedados, Experiments, Models, Functions e Endpoints (Serving endpoint) ligados; Libraries continua desligada.
for (const type of ['App', 'Experiment', 'Model', 'Function', 'Serving endpoint']) expect(SUPPORTED_TYPES.includes(type) && RECENT_TYPES.some(([, t]) => t === type), `Recents › ${type} on`);
for (const type of ['Library']) expect(!SUPPORTED_TYPES.includes(type), `Recents › ${type} remains offline`);

// Home › Datacube AI Gateway: category connected, lists the AI Gateway model services and opens on AI Gateway.
const home = renderHome({homeCategory: 'Datacube AI Gateway', homeStatus: 'ready', homeItems: []}, {}, '', '', '');
expect(/data-a="homeCategory" data-value="Datacube AI Gateway"/.test(home) && !/Datacube AI Gateway[^<]*Not available/.test(home), 'Datacube AI Gateway category on');
calls.length = 0;
const gateway = await homeService.list('Datacube AI Gateway');
expect(calls[0]?.path.startsWith('/v1/ai-gateway/registry'), 'Datacube AI Gateway reads the AI Gateway log');
expect(gateway.length === 1 && gateway[0].href === '#/ai-gateway?tab=models&id=chat-servico' && gateway[0].viewed === null, 'gateway service opens on AI Gateway without "You viewed"');
expect(!/You viewed/.test(resourceList(gateway)), 'gateway item without "You viewed"');

// Home › Good / Bad suggestion: saves to the server (POST /v1/feedback), marks the answer and does not resend it.
S.ui.homeItems = [{id: 'q1', name: 'Vendas', type: 'Query', folder: '/Users/a', viewed: '1 hour ago', href: '#/editor?id=q1', resourceKind: 'query'}];
let list = resourceList(S.ui.homeItems, {feedback: true});
expect(/data-a="feedback" data-id="q1" data-value="Good"/.test(list) && !/aria-disabled="true"[^>]*data-a="feedback"/.test(list), 'Good suggestion ligado');
calls.length = 0;
await homeService.feedback('q1', 'Good');
const sent = calls.find(call => call.path === '/v1/feedback');
expect(sent && sent.method === 'POST' && sent.body.page === '/home' && sent.body.rating === 5 && /Good suggestion: Query "Vendas"/.test(sent.body.text), 'Good suggestion saves on server');
list = resourceList(S.ui.homeItems, {feedback: true});
expect(/aria-pressed="true"[^>]*data-value="Good"|data-value="Good"[^>]*aria-pressed="true"/.test(list), 'Good gets marked');
calls.length = 0;
await homeService.feedback('q1', 'Good');
expect(!calls.length, 'the same answer is not sent back');
await homeService.feedback('q1', 'Bad');
expect(calls.find(call => call.path === '/v1/feedback')?.body.rating === 1, 'Bad suggestion grava nota 1');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('search home ok');
process.exit(0);
