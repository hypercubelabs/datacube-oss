// Screen Test (Node with DOM minimum) from front R3G: Notification destination selectors outside Settings read the list of usable
// destinations (GET /v1/notification-destinations?usable=true, #429), not the administrator list. Round by notification-pickers-bodies.test.mjs.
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
const asked = [];
globalThis.fetch = async (path, init = {}) => {
  const url = String(path);
  asked.push(url);
  const reply = body => ({ok: true, status: 200, headers: new Headers({etag: '"1"'}), json: async () => body});
  if (url.startsWith('/v1/notification-destinations')) return reply({items: [{id: 'd1', name: 'Ops channel', type: 'slack', revision: 1}], nextCursor: null});
  return reply({items: [], nextCursor: null});
};
const destinationCalls = () => asked.filter(url => url.startsWith('/v1/notification-destinations'));

// "Send now" for alert and job notifications (actions/notify.js).
const {loadNotify} = await import(base + 'actions/notify.js');
await loadNotify('alert', 'a1', {force: true});
expect(destinationCalls().length === 1 && destinationCalls()[0].includes('usable=true'), 'Send now lê os destinos usáveis: ' + destinationCalls().join());
expect(S.ui.notify?.status === 'ready' && S.ui.notify.destinations.map(d => d.id).join() === 'd1', 'the selector shows the destination that the person can use');

// Catalog › Create schema › Access requests (actions/catalog-menus.js).
asked.length = 0;
const {CMA} = await import(base + 'actions/catalog-menus.js');
S.ui.catalog.object = {id: 'c1', type: 'Catalog', name: 'main'};
CMA.catalogSchemaCreateOpen(null);
await new Promise(resolve => setTimeout(resolve, 30));
expect(destinationCalls().length === 1 && destinationCalls()[0].includes('usable=true'), 'Create schema lê os destinos usáveis: ' + destinationCalls().join());
expect(S.ui.overlay?.destinations?.status === 'ready' && S.ui.overlay.destinations.items.length === 1, 'the form shows usable destination');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(JSON.stringify({ok: true}));
process.exit(0);
