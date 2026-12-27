// Boots the app against the Node browser with a fake server and walks Data Classification: page states, Manage catalogs, Review,
// custom classifiers and the catalog dialog. Run: node --import ./scripts/loader/register.mjs scripts/data-classification-probe.mjs
import {installDom} from './loader/dom-stub.mjs';
const dom = installDom({hash: '#/data-classification?catalog=lake'});
const base = new URL('../src/', import.meta.url).href;
const state = {enabled: true, scan: 'complete'};
const day = new Date().toISOString().slice(0, 10);
const answers = [
  [/\/v1\/session$/, () => ({authentication: 'oidc', principal: {workspaceId: 'w', subjectId: 's'}})],
  [/\/v1\/data-classification\/catalogs$/, () => ({items: [{catalog: 'lake', enabled: state.enabled, scope: 'all', canConfigure: true, schemas: ['raw', 'gold'], selectedSchemas: [], excludedSchemas: []}]})],
  [/\/v1\/data-classification\/results\/class\.email_address/, () => ({classKey: 'class.email_address', name: 'Email', kind: 'builtin', frameworks: ['PII'], autoTagging: 'inactive', columns: [{id: 'd1', catalog: 'lake', schema: 'raw', table: 'c', column: 'email', firstDetectedAt: new Date().toISOString(), reviewStatus: null, samples: ['***25', '**ab']}], detectionsByDay: [{day, count: 1}], userAccess: [], policies: []})],
  [/\/v1\/data-classification\/results/, () => ({items: state.enabled ? [{classKey: 'class.email_address', name: 'Email', kind: 'builtin', frameworks: ['PII', 'GDPR'], detectedColumns: 1, autoTagging: 'inactive', unmaskedUsers: 0}] : [], suspended: [], enabledCatalogs: state.enabled ? 1 : 0, tablesScanned: 3, scanState: state.scan, tablesScannedByDay: [{day, count: 3}]})],
  [/\/v1\/data-classification\/scans/, () => ({items: []})],
  [/\/v1\/data-classification\/classifiers$/, () => ({items: [{id: 'k1', tagKey: 'dept', tagValue: 'emp', state: 'active', revision: 1}]})],
  [/\/v1\/catalogs\/lake\/schemas$/, () => ({items: [{name: 'raw'}, {name: 'gold'}, {name: 'information_schema'}]})],
  [/\/v1\/catalogs\/lake\/data-classification$/,() => ({enabled: true, scope: 'all', schemas: [], excludedSchemas: ['gold'], revision: 2, scanInProgress: false, estimatedMinutes: 15})],
];
globalThis.fetch = async (path) => {
  const hit = answers.find(([re]) => re.test(String(path).split('?')[0]));
  if (!hit) return {ok: false, status: 404, headers: {get: () => null}, json: async () => ({code: 'not_found'})};
  return {ok: true, status: 200, headers: {get: () => '"2"'}, json: async () => hit[1]()};
};
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
const settle = (ms = 120) => new Promise(resolve => setTimeout(resolve, ms));
await settle();
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const layer = () => [...dom.writes].reverse().find(w => w.includes('data-modal-root')) || '';
expect(dom.page() === 'data-classification', 'page is ' + dom.page());
let html = dom.html();
for (const text of ['Data Classification', 'Manage custom classifiers', 'Manage catalogs', 'Trigger Full Scan', 'Tables scanned', 'Classified tags', 'Compliance framework', 'Review']) expect(html.includes(text), 'page misses: ' + text);
const {A, IN} = await import(base + 'actions/actions.js');
A.dcManageOpen({dataset: {}}); await settle();
expect(layer().includes('Available catalogs to enable (1)') && layer().includes('Enabling 0 catalogs'), 'manage panel: ' + layer().slice(0, 200));
S.ui.overlay = null;
A.dcReviewOpen({dataset: {id: 'class.email_address'}}); await settle();
expect(layer().includes('Detected Columns') && layer().includes('Activate auto-tagging') && layer().includes('Tag detection'), 'review panel');
S.ui.overlay = null;
A.dcClassifiersOpen({dataset: {}}); await settle();
expect(layer().includes('Add classifier') && layer().includes('Search custom classifiers'), 'classifiers panel');
A.dcClassifierAdd({dataset: {}}); await settle();
expect(layer().includes('Add Custom Classifier') && layer().includes('Tag to apply'), 'classifier form');
S.ui.overlay = null;
A.dcCatalogOpen({dataset: {id: 'lake'}}); await settle();
expect(layer().includes('Schemas to scan') && layer().includes('All selected and future schemas'), 'catalog dialog: ' + layer().slice(layer().indexOf('dc-dialog-body'), layer().indexOf('dc-dialog-body') + 300));
state.enabled = false;
location.hash = '#/data-classification'; for (const fn of dom.handlers.hashchange || []) fn(); await settle(200);
expect(dom.html().includes('Get started with Data Classification'), 'empty state');
state.enabled = true; state.scan = 'in_progress';
location.hash = '#/data-classification?catalog=lake'; for (const fn of dom.handlers.hashchange || []) fn(); await settle(200);
const cc = await import(base + 'components/data-classification-catalog.js');
cc.dcAside({name: 'lake'}); cc.dcDetailsRow({name: 'lake'}); await settle();
const row = cc.dcDetailsRow({name: 'lake'}), aside = cc.dcAside({name: 'lake'});
expect(row.includes('View results') && row.includes('Edit lake Data Classification settings') && aside.includes('Enabled'), 'catalog rows: ' + row.slice(0, 200));
console.log(failures.length ? failures.join('\n') : 'data classification probe ok');
process.exit(failures.length ? 1 : 0);
