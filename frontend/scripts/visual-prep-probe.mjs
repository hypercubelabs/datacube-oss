// Screen Test (Node with the minimum DOM) of Visual data prep (DAT-281, VDP): Import file › Visual data prep, Export, Schedule,
// favorite and the Join / Combine / Code menu connected to the server without control off. APIs are exchanged for fakes that store what
// they received. Rounded by visual-prep-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/visual-data-prep'});
const base = new URL('../src/', import.meta.url).href;
const {S, store} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 'ana', tenantId: 't'}, logout() {}});
const {pageVisualDataPrep} = await import(base + 'pages/visual-data-prep.js');
const {VPA, VPI, visualPrepState, loadVisualPrep} = await import(base + 'actions/visual-data-prep.js');
const {visualDataPrepApi} = await import(base + 'services/visual-prep-api.js');
const {jobsApi} = await import(base + 'services/jobs-api.js');
const {ingestionApi} = await import(base + 'services/ingestion-api.js');
const {t} = await import(base + 'core/i18n.js');
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const calls = [];
const at = '2026-11-02T00:00:00.000Z';
const document = {nodes: [{id: 'source', type: 'source', name: 'Source', config: {sample: 'local-sample'}, position: {x: 0, y: 0}}], edges: []};
const recipe = (id, extra = {}) => ({id, name: 'Vendas', revision: 1, version: 'v1', document, updatedAt: at, owner: 'ana', owned: true, history: [], receipts: [], canEdit: true, canRun: true, canFavorite: true, favorite: false, type: 'Visual data prep', folder: '', ...extra});
let favorite = false;
Object.assign(visualDataPrepApi, {
  async list() { return {items: [recipe('r1', {favorite})], canCreate: true}; },
  async get(id) { return recipe(id); },
  getCurrent: id => recipe(id),
  asset: id => recipe(id, {favorite}),
  readDraft: () => ({signature: 'absent:0', value: null}),
  async favorite(id, body) { calls.push(['favorite', id, body]); favorite = body.favorite; },
  async importFile(body) { calls.push(['import', body]); return recipe('imported'); },
  async exportFile(id) { calls.push(['export', id]); return {blob: 'notebook', filename: 'Vendas.designer.ipynb'}; },
});
const jobs = [
  {id: 'job-1', name: 'Vendas diário', tasks: [{id: 'vendas', kind: 'visual_preparation', visualPreparation: {id: 'r1'}}], schedule: null, trigger: {kind: 'periodic', interval: 1, unit: 'days'}, scheduleState: 'active'},
  {id: 'job-2', name: 'Outra', tasks: [{id: 'q', kind: 'visual_preparation', visualPreparation: {id: 'r2'}}], schedule: null, trigger: null, scheduleState: 'none'},
  {id: 'job-3', name: 'Consulta', tasks: [{id: 'q', kind: 'query', query: {id: 'r1'}}], schedule: null, trigger: null, scheduleState: 'none'},
];
Object.assign(jobsApi, {
  async list() { calls.push(['jobs']); return jobs.map(j => ({...j})); },
  async scheduleVisualPrep(form) { calls.push(['schedule', form]); jobs.push({id: 'job-9', name: form.name, tasks: [{id: 'x', kind: 'visual_preparation', visualPreparation: {id: form.visualPreparationId}}], schedule: {cron: '0 */2 * * *', timezone: 'UTC'}, trigger: null, scheduleState: 'active'}); return {id: 'job-9'}; },
});
globalThis.URL.createObjectURL = () => 'blob:vp';
globalThis.URL.revokeObjectURL = () => {};
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
S.ui.route = 'visual-data-prep';
store.get().preferences ??= {};

// Home: New › Import file opens "As visual data prep" with the file selector; nothing turned off due to lack of server.
S.ui.params = {};
await loadVisualPrep({enter: true});
const u = visualPrepState();
VPA.vpNewMenu();
let html = pageVisualDataPrep(u);
expect(html.includes('a@b.co') && !/<span>ana<\/span>/.test(html), 'Owner shows the internal id instead of the person');
expect(html.includes('data-a="vpImportMenu"'), 'Import file is not an action');
expect(!/requires backend support/i.test(html), 'Import file still says it requires backend support');
VPA.vpImportMenu();
html = pageVisualDataPrep(u);
expect(/<input type="file"[^>]*accept="\.ipynb[^"]*"[^>]*data-in="vpImportFile"/.test(html), 'As visual data prep has no file input');
expect(html.includes(t('visualPrep.import.asPrep')), 'As visual data prep label missing');
// The file is read and sent as text; the preparation created opens.
await VPI.vpImportFile({files: [{name: 'Vendas.designer.ipynb', size: 120, text: async () => '{"nbformat":4}'}], value: 'x'});
expect(JSON.stringify(calls.at(-1)) === JSON.stringify(['import', {fileName: 'Vendas.designer.ipynb', content: '{"nbformat":4}'}]), 'import body: ' + JSON.stringify(calls.at(-1)));
expect(location.hash === '#/visual-data-prep?id=imported', 'imported prep did not open: ' + location.hash);
const refused = async (file, message) => { const before = calls.length; try { await VPI.vpImportFile({files: [file], value: 'x'}); expect(false, 'accepted ' + file.name); } catch (error) { expect(error.message === message, error.message); } expect(calls.length === before, 'sent a refused file'); };
await refused({name: 'vendas.csv', size: 10, text: async () => 'a'}, t('visualPrep.import.type'));
await refused({name: 'big.designer.ipynb', size: 655361, text: async () => 'a'}, t('visualPrep.import.tooLarge'));

// Import file › As source: various files (CSV, JSON or Excel); each one turns a table by sending the Create table, no destination chosen
// (the server uses workspace.default and gives suffix to the used name), and the new preparation opens with a Source per table.
VPA.vpNewMenu();VPA.vpImportMenu();
html = pageVisualDataPrep(u);
expect(/<input type="file"[^>]*multiple accept="\.csv[^"]*\.json[^"]*\.xlsx[^"]*"[^>]*data-in="vpImportSources"/.test(html), 'As source has no multiple file input');
expect(html.includes(t('visualPrep.import.asSource')), 'As source label missing');
const csv = name => new File(['id,city\n1,Recife\n2,Natal\n'], name, {type: 'text/csv'});
const states = new Map();
Object.assign(ingestionApi, {
  async createConnector(spec) { calls.push(['connector', spec]); const table = spec.name === 'vendas' ? 'vendas_2' : spec.name; return {ref: {id: 'c-' + table, version: '1'}, destination: {catalog: 'workspace', schema: 'default', table}}; },
  async upload(connector, file) { calls.push(['upload', connector.ref.id, file.name]); states.set('r-' + connector.ref.id, 0); return {value: {ref: {id: 'r-' + connector.ref.id}, state: 'validating'}}; },
  async receipt(id) { const n = states.get(id) + 1; states.set(id, n); return {value: {ref: {id}, state: n > 1 ? 'published' : 'publishing'}}; },
});
let created = null;
visualDataPrepApi.create = async body => { calls.push(['create', body]); created = body; return recipe('from-files', {document: body.document}); };
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, Math.min(ms, 1), ...rest);
const importing = VPI.vpImportSources({files: [csv('Vendas.csv'), csv('clientes.csv')], value: 'x'});
await settle();
expect(/role="status"/.test(pageVisualDataPrep(u)), 'no progress while the files upload');
await importing;
globalThis.setTimeout = realTimeout;
const specs = calls.filter(c => c[0] === 'connector').map(c => c[1]);
expect(specs.length === 2 && specs.every(s => !('destination' in s) && s.adapter === 'file' && s.file.format === 'csv' && s.file.columns.map(c => c.column.name).join() === 'id,city'), 'connector specs: ' + JSON.stringify(specs));
expect(specs.map(s => s.name).join() === 'vendas,clientes', 'table names: ' + specs.map(s => s.name));
expect(calls.filter(c => c[0] === 'upload').map(c => c[2]).join() === 'Vendas.csv,clientes.csv', 'uploads: ' + JSON.stringify(calls.filter(c => c[0] === 'upload')));
expect(JSON.stringify(created?.document.nodes.map(n => [n.type, n.config.sample, n.name])) === JSON.stringify([['source', 'workspace.default.vendas_2', 'vendas_2'], ['source', 'workspace.default.clientes', 'clientes']]), 'created document: ' + JSON.stringify(created));
expect(location.hash === '#/visual-data-prep?id=from-files', 'prep from files did not open: ' + location.hash);
expect(!u.importing, 'progress left on screen');
// PDF and other formats are refused before any upload, with the reason.
for (const [file, key] of [[new File(['%PDF'], 'contrato.pdf'), 'visualPrep.sources.pdf'], [new File(['<a/>'], 'dados.xml'), 'visualPrep.sources.type']]) {
  const before = calls.length;
  try { await VPI.vpImportSources({files: [csv('ok.csv'), file], value: 'x'}); expect(false, 'accepted ' + file.name); } catch (error) { expect(error.message === t(key, {file: file.name}), error.message); }
  expect(calls.length === before, 'sent files before refusing ' + file.name);
}
// Send refused by server: stop the reason and do not create the preparation.
ingestionApi.receipt = async id => ({value: {ref: {id}, state: 'rejected', reason: 'cabecalho_invalido'}});
const creates = calls.filter(c => c[0] === 'create').length;
try { await VPI.vpImportSources({files: [csv('ruim.csv')], value: 'x'}); expect(false, 'rejected upload accepted'); } catch (error) { expect(error.message === t('visualPrep.sources.failed', {file: 'ruim.csv', reason: 'cabecalho_invalido'}), error.message); }
expect(calls.filter(c => c[0] === 'create').length === creates, 'created a prep after a rejected upload');

// Favorite: the star saves to the server and the reread list shows the new state.
await VPA.vpFavorite({dataset: {id: 'r1'}});
expect(JSON.stringify(calls.find(c => c[0] === 'favorite')) === JSON.stringify(['favorite', 'r1', {favorite: true}]), 'favorite not sent');
expect(u.items?.[0]?.favorite === true, 'favorite not shown after reload');

// Editor: Schedule and Export connected; Join / Combine / Code in menu.
S.ui.params = {id: 'r1'};
await loadVisualPrep({enter: true});
html = pageVisualDataPrep(u);
expect(/data-a="vpSchedule"/.test(html) && !/Requires a backend scheduler/.test(html), 'Schedule still disabled');
expect(/data-a="vpExport"/.test(html), 'Export missing');
VPA.vpOperatorMenu();
html = pageVisualDataPrep(u);
for (const type of ['join', 'combine', 'sql']) expect(html.includes(`data-a="vpAddNode" data-value="${type}"`), `operator ${type} missing`);
u.menu = null;
const createElement = globalThis.document.createElement;
globalThis.document.createElement = () => { const link = createElement(); link.click = () => calls.push(['download', link.download, link.href]); return link; };
await VPA.vpExport();
expect(calls.some(c => c[0] === 'export' && c[1] === 'r1'), 'export not requested');
expect(JSON.stringify(calls.find(c => c[0] === 'download')) === JSON.stringify(['download', 'Vendas.designer.ipynb', 'blob:vp']), 'export did not download the file');

// Schedule: List only jobs running this preparation; Add schedule creates the job with the task and trigger of the form.
await VPA.vpSchedule({dataset: {focus: 'vp-schedule'}});
html = pageVisualDataPrep(u);
expect(u.dialog?.kind === 'schedule' && u.dialog.jobs.length === 1 && u.dialog.jobs[0].id === 'job-1', 'schedule list: ' + JSON.stringify(u.dialog?.jobs));
expect(html.includes('#/jobs-and-pipelines?id=job-1') && !html.includes('job-2') && !html.includes('job-3'), 'schedule list shows other jobs');
VPA.vpScheduleAdd();
VPI.vpScheduleField({dataset: {field: 'interval'}, value: '2'});
VPI.vpScheduleField({dataset: {field: 'unit'}, value: 'hours'});
html = pageVisualDataPrep(u);
expect(html.includes('data-a="vpScheduleCreate"') && html.includes('data-in="vpScheduleField"'), 'schedule form missing');
await VPA.vpScheduleCreate();
const sent = calls.find(c => c[0] === 'schedule')?.[1];
expect(sent?.visualPreparationId === 'r1' && sent.name === 'Vendas' && sent.schedule?.scheduleType === 'Simple' && sent.schedule.interval === '2' && sent.schedule.unit === 'hours', 'schedule form: ' + JSON.stringify(sent));
expect(u.dialog?.form === null && u.dialog.jobs.length === 2, 'new schedule not listed');
// Without permission to execute, Add schedule is turned off and the form does not open.
u.dialog.canRun = false;
html = pageVisualDataPrep(u);
expect(/data-a="vpScheduleAdd" disabled/.test(html), 'Add schedule enabled without run permission');
VPA.vpScheduleAdd();
expect(u.dialog.form === null, 'form opened without run permission');

// R4D: Code without columns detected (imported file) is detected by the same Preview, one by one in the graph order, without manual step:
// on import (and preparation is saved with columns), in the Preview of an operator after it and in the Run all of the saved version.
const codeDoc = {nodes: [
  {id: 's', type: 'source', name: 'Source', config: {sample: 'local-sample'}, position: {x: 40, y: 40}},
  {id: 'c1', type: 'sql', name: 'Code', config: {sql: 'SELECT id, region FROM source'}, position: {x: 200, y: 40}},
  {id: 'f', type: 'filter', name: 'Filter', config: {column: 'id', operator: 'gt', value: 1}, position: {x: 360, y: 40}},
  {id: 'c2', type: 'sql', name: 'Code 2', config: {sql: 'SELECT id FROM filter'}, position: {x: 520, y: 40}},
  {id: 'o', type: 'output', name: 'Output', config: {destination: 'workspace.default.saida'}, position: {x: 680, y: 40}}],
 edges: [{id: 'e1', source: 's', target: 'c1'}, {id: 'e2', source: 'c1', target: 'f'}, {id: 'e3', source: 'f', target: 'c2'}, {id: 'e4', source: 'c2', target: 'o'}]};
const docs = new Map(), revisions = new Map(), previews = [];
const stored = id => recipe(id, {document: structuredClone(docs.get(id) ?? document), revision: revisions.get(id) ?? 1});
const c1Columns = [{name: 'id', type: 'integer'}, {name: 'region', type: 'string'}], c2Columns = [{name: 'id', type: 'integer'}];
let previewFails = false;
Object.assign(visualDataPrepApi, {
  async get(id) { return stored(id); },
  getCurrent: id => stored(id),
  async importFile(body) { calls.push(['import', body]); docs.set(body.fileName, codeDoc); return stored(body.fileName); },
  async preview(id, {document: sent, nodeId}) {
    previews.push([id, nodeId, sent.nodes.find(n => n.id === 'c1')?.config.columns ?? null]);
    if (previewFails) throw Error('Table workspace.default.vendas was not found.');
    return {nodes: [{id: nodeId, columns: [], rows: [], schema: nodeId === 'c1' ? [{name: 'id', type: 'integer', nullable: false}, {name: 'region', type: 'string', nullable: true}] : [{name: 'id', type: 'integer', nullable: false}]}]};
  },
  async save(id, body) { calls.push(['save', id, body]); docs.set(id, body.document); revisions.set(id, (revisions.get(id) ?? 1) + 1); return stored(id); },
  async run(id, {expectedRevision}) { calls.push(['run', id, expectedRevision]); return {...stored(id), run: {state: 'succeeded'}}; },
});
const codeOf = (doc, id) => doc?.nodes.find(n => n.id === id)?.config.columns;
S.ui.params = {};
await loadVisualPrep({enter: true});
await VPI.vpImportFile({files: [{name: 'Codigo.designer.ipynb', size: 200, text: async () => '{}'}], value: 'x'});
expect(previews.map(p => p[0] + ':' + p[1]).join() === 'Codigo.designer.ipynb:c1,Codigo.designer.ipynb:c2', 'import previews: ' + JSON.stringify(previews));
expect(JSON.stringify(previews[1]?.[2]) === JSON.stringify(c1Columns), 'Code 2 was previewed without the columns of Code');
const importSave = calls.filter(c => c[0] === 'save').at(-1);
expect(importSave?.[2].expectedRevision === 1 && JSON.stringify(codeOf(importSave[2].document, 'c1')) === JSON.stringify(c1Columns) && JSON.stringify(codeOf(importSave[2].document, 'c2')) === JSON.stringify(c2Columns), 'import save: ' + JSON.stringify(importSave));
expect(location.hash === '#/visual-data-prep?id=Codigo.designer.ipynb' && !u.importing, 'imported prep with Code did not open: ' + location.hash);
// Without how to detect (the missing table), the imported preparation opens anyway and nothing is saved.
previewFails = true;
const savesBefore = calls.filter(c => c[0] === 'save').length;
await VPI.vpImportFile({files: [{name: 'Outro.designer.ipynb', size: 200, text: async () => '{}'}], value: 'x'});
expect(calls.filter(c => c[0] === 'save').length === savesBefore && location.hash === '#/visual-data-prep?id=Outro.designer.ipynb' && !u.importing, 'failed detection saved or did not open');
previewFails = false;
// Filter preview after a Code without columns: Code is detected before (comes draft), without touching Code 2 that comes after.
docs.set('editar', codeDoc);previews.length = 0;
S.ui.params = {id: 'editar'};
await loadVisualPrep({enter: true});
u.selected = 'f';
await VPA.vpPreview();
expect(previews.map(p => p[1]).join() === 'c1,f', 'preview previews: ' + JSON.stringify(previews));
expect(JSON.stringify(codeOf(u.document, 'c1')) === JSON.stringify(c1Columns) && codeOf(u.document, 'c2') === undefined && u.dirty === true, 'preview did not detect Code: ' + JSON.stringify(u.document?.nodes));
expect(u.notice === t('visualPrep.code.detected') && !u.error, 'preview notice: ' + u.notice + ' ' + u.error);
// Run all of the version saved with Code without columns: detects, saves as Save and runs the new version.
docs.set('rodar', codeDoc);previews.length = 0;
S.ui.params = {id: 'rodar'};
await loadVisualPrep({enter: true});
await VPA.vpRun();
const runSave = calls.filter(c => c[0] === 'save').at(-1);
expect(previews.map(p => p[1]).join() === 'c1,c2', 'run previews: ' + JSON.stringify(previews));
expect(runSave?.[1] === 'rodar' && runSave[2].expectedRevision === 1 && JSON.stringify(codeOf(runSave[2].document, 'c2')) === JSON.stringify(c2Columns), 'run save: ' + JSON.stringify(runSave));
expect(JSON.stringify(calls.at(-1)) === JSON.stringify(['run', 'rodar', 2]) && !u.error, 'run: ' + JSON.stringify(calls.at(-1)) + ' ' + u.error);

// DAT-344: New Source is born without a table (no sample) and the table is chosen in the Catalog; without it, Preview tells what is missing.
const {catalogApi} = await import(base + 'services/catalog-api.js');
Object.assign(catalogApi, {
  async listCatalogs() { return [{name: 'system'}, {name: 'vendas'}]; },
  async listSchemas(catalog) { return catalog === 'vendas' ? [{name: 'loja'}] : []; },
  async listTables(catalog, schema) { return schema === 'loja' ? [{name: 'pedidos'}, {name: 'Nome Livre'}] : []; },
});
Object.assign(visualDataPrepApi, {persistDraft: () => ({signature: 'draft:1'})});
docs.set('novo', {nodes: [], edges: []});previews.length = 0;
S.ui.params = {id: 'novo'};
await loadVisualPrep({enter: true});
const choose = (field, value) => VPI.vpNodeField({dataset: {field}, value});
VPA.vpAddNode({dataset: {value: 'source'}});
await settle();
expect(u.document.nodes[0].config.sample === '', 'new source is not blank: ' + JSON.stringify(u.document.nodes[0].config));
html = pageVisualDataPrep(u);
expect(html.includes(t('visualPrep.node.noTable')) && html.includes('value="vendas"') && !html.includes('value="system"') && !html.includes('local-sample'), 'source picker missing');
const refusal = await VPA.vpPreview().then(() => '', error => error.message);
expect(refusal === t('visualPrep.error.table', {name: 'Source'}) && !previews.length, 'preview without table: ' + refusal);
choose('catalog', 'vendas');await settle();choose('schema', 'loja');await settle();
html = pageVisualDataPrep(u);
expect(html.includes('value="pedidos"') && !html.includes('Nome Livre'), 'tables not listed');
choose('table', 'pedidos');
VPA.vpApplyNode();await settle();
expect(u.document.nodes[0].config.sample === 'vendas.loja.pedidos' && u.picker.table === 'pedidos', 'table not applied: ' + JSON.stringify(u.document.nodes[0].config));
for (const type of ['filter', 'select', 'rename', 'sort', 'aggregate', 'join']) {
  VPA.vpAddNode({dataset: {value: type}});
  expect(!/amount|category|segment/.test(JSON.stringify(u.document.nodes.at(-1).config)), type + ' starts with sample columns');
}
expect(pageVisualDataPrep(u).includes(t('visualPrep.node.noColumns')), 'unfinished operator not marked');
// Recipe saved with sample keeps opening, with the warning to switch.
docs.set('antiga', document);
S.ui.params = {id: 'antiga'};
await loadVisualPrep({enter: true});
VPA.vpSelectNode({dataset: {id: 'source'}});await settle();
expect(u.document.nodes[0].config.sample === 'local-sample' && pageVisualDataPrep(u).includes(t('visualPrep.source.legacy')), 'saved sample recipe did not open with the notice');
await settle();
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('visual data prep: ok');
process.exit(0);
