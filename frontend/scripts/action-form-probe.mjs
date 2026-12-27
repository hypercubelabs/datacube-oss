// Screen proof (Node with DOM minimum) of DAT-248 in the Action editor: Writeback, Inline editing, form sections ("+ Add section"),
// "Choose location" (Workspace folder) and the cell with online editing in Object Explorer. Rounded by actions-bodies.test.mjs.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/actions?a=remarcar'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
await settle();
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const ref = (kind, id, version = 'v1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const real = await import(base + 'services/dx-real.js');
const routes = await import(base + 'pages/dx-routes.js');
const {DX} = await import(base + 'data/dx-lumina.js');
const {actionsApi, definitionRow} = await import(base + 'services/actions-api.js');
const {workspaceApi, entryRow} = await import(base + 'services/workspace-api.js');
const {hashOf} = await import(base + 'actions/workspace.js');
const {sourcesApi} = await import(base + 'services/ontology-sources-api.js');
const {ontologyApi} = await import(base + 'services/ontology-api.js');
const {interfaceState} = await import(base + 'services/ontology-interfaces-api.js');
const author = await import(base + 'actions/action-rules-author.js');
const {actionRulesEditor} = await import(base + 'pages/action-rules-editor.js');
const {DLGS} = await import(base + 'actions/dx-dialog.js');
const explorer = await import(base + 'actions/dx-explorer.js');
const {xs} = await import(base + 'services/dx-explore.js');
Object.assign(interfaceState, {status: 'ready', items: []});

const prop = (name, type, owner = 'source', extra = {}) => ({name, type, nullable: true, owner, displayName: '', ...extra});
const entrega = {id: 'Entrega', version: 'v1', ref: ref('object-type', 'Entrega'), identifier: 'codigo', titleProperty: 'titulo', interfaces: [], objectCount: 1, relations: [],
  projection: {strategy: 'materialized', dataset: 'ds', watermark: '2026-11-02T00:00:00Z', snapshot: 's1', writeback: {dataset: 'wb-entrega'}},
  properties: [prop('codigo', 'string', 'source', {nullable: false, displayName: 'Código'}), prop('titulo', 'string', 'source', {displayName: 'Título'}), prop('data_operacional', 'date', 'operational', {displayName: 'Data operacional'})], raw: {}};
real.setRealTypes([entrega]);
real.setRealObjects('Entrega', {rows: [{id: 'Entrega:E1', state: 'fresh', revision: 1, properties: {codigo: 'E1', titulo: 'Entrega 1', data_operacional: '2026-11-10'}}]});
const parameters = [{name: 'entrega', displayName: 'Entrega', kind: 'object', typeId: 'Entrega', required: true}, {name: 'novaData', displayName: 'Nova data', kind: 'value', column: {name: 'novaData', type: 'date', nullable: false}, required: true},
  {name: 'motivo', displayName: 'Motivo', kind: 'value', column: {name: 'motivo', type: 'string', nullable: true}, required: false}, {name: 'nota', displayName: 'Nota', kind: 'value', column: {name: 'nota', type: 'string', nullable: true}, required: false}];
const sections = [{id: 'quando', displayName: 'Quando', description: 'New delivery date.', parameters: ['novaData']}, {id: 'detalhes', displayName: 'Detalhes', collapsed: true, parameters: ['motivo', 'nota']}];
const apiDefinition = (id, extra = {}) => ({ref: ref('action', id, 'v2'), displayName: 'Remarcar entrega', input: {parameters, schema: {columns: [], schemaVersion: 'v1'}, schemaDigest: 'sha256:' + 'a'.repeat(64)},
  rules: [{kind: 'modifyObject', target: 'entrega', properties: {data_operacional: {parameter: 'novaData'}}}], submissionCriteria: [], approval: 'human', externalEffects: 'none', timeoutSeconds: 30, separationOfDuties: false, proposalTtlSeconds: 1800, approvalTtlSeconds: 600,
  affectedTypes: [ref('object-type', 'Entrega')], writableProperties: [{typeId: 'Entrega', property: 'data_operacional', owner: 'operational', effect: 'local'}], sections, writeback: true, inlineEdits: true, ...extra});
const row = definitionRow(apiDefinition('remarcar'));
expect(row.inlineEdits === true && row.writeback === true && row.sections.length === 2, 'definitionRow drops sections, writeback or inline editing');
real.setRealDefinitions([row]);

// Workspace: Action stored in a folder appears as "Action type" and opens the editor; rename and move stay in the Action editor.
{
  const action = entryRow({ref: ref('action', 'remarcar', 'r1'), kind: 'action', name: 'Remarcar entrega', parent: ref('folder', 'f-acervo', 'r1'), ownerSubjectId: 's', classification: 'internal', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', path: '/Users/a@b.co/Acervo/Remarcar entrega', role: null});
  expect(action.type === 'Action type' && action.canEdit === false, 'the Workspace does not list the action type: ' + JSON.stringify([action.type, action.canEdit]));
  expect(hashOf(action) === '#/actions?a=remarcar', 'the Workspace opens the action type elsewhere: ' + hashOf(action));
}

// Editor: Writeback and Inline editing linked, without "· later"; Form with sections and previously grouped; Overview with the site.
S.ui.route = 'actions'; S.ui.params = {a: 'remarcar'};
{
  const overview = actionRulesEditor(row);
  expect(overview.includes('Loading location…') && overview.includes('data-a="arLocation"'), 'the overview does not show the location while it loads');
  author.locationState.set('remarcar', {status: 'ready', value: {folder: ref('folder', 'f-acervo', 'r1'), path: '/Users/a@b.co/Acervo'}, error: ''});
  expect(actionRulesEditor(row).includes('/Users/a@b.co/Acervo'), 'the overview does not show the folder of the action type');
  author.AURA.arTab({dataset: {value: 'rules'}});
  const rules = actionRulesEditor(row);
  expect(rules.includes('data-a="arWriteback" aria-pressed="true">Writeback · On<') && rules.includes('data-a="arInline" aria-pressed="true">Inline editing · On<'), 'Writeback and Inline editing are not wired');
  expect(!rules.includes('· later') && !rules.includes('Not available in this installation yet'), 'the rules tab still shows a disabled control');
  author.AURA.arTab({dataset: {value: 'form'}});
  const form = actionRulesEditor(row);
  expect(form.includes('data-a="arSection"') && !form.includes('DAT-108'), '+ Add section is not wired');
  expect(form.includes('<details class="ar-section-preview" open><summary>Quando</summary>') && form.includes('<details class="ar-section-preview" ><summary>Detalhes</summary>'), 'the preview does not group the fields by section');
  expect(form.includes('Quando · 1 field') && form.includes('Detalhes · 2 fields'), 'the form tab does not list the sections');
}
// "+ Add section": the new section takes "note", which comes out of "Details"; the publication sends all three.
{
  author.AURA.arSection({dataset: {}});
  const g = DX.ui.dlg;
  expect(g?.title === 'Add section', 'Add section does not open its dialog');
  Object.assign(g.vals, {displayName: 'Extra', description: '', parameters: ['nota']});
  DLGS.dxDlgSubmit();
  const d = author.actionDraft(row);
  expect(d.dirty && d.sections.length === 3 && d.sections[2].id === 'section3' && JSON.stringify(d.sections[1].parameters) === '["motivo"]' && JSON.stringify(d.sections[2].parameters) === '["nota"]', 'Add section does not store the section: ' + JSON.stringify(d.sections));
  author.AURA.arSection({dataset: {index: '2'}});
  Object.assign(DX.ui.dlg.vals, {displayName: '  '});
  DLGS.dxDlgSubmit();
  expect(DX.ui.dlg?.errors?.displayName === 'Required', 'a section without title is accepted');
  DX.ui.dlg = null;
}
// Disabling inline editing updates the draft. Re-enabling it with a rule for a different type shows an error.
{
  author.AURA.arInline();
  expect(DX.ui.dlg?.fields?.[0]?.hint === 'Entrega: Data operacional.', 'the inline dialog does not name the editable properties: ' + DX.ui.dlg?.fields?.[0]?.hint);
  DX.ui.dlg.vals.inlineEdits = false; DLGS.dxDlgSubmit();
  expect(author.actionDraft(row).inlineEdits === false, 'turning inline editing off is lost');
  author.actionDraft(row).rules.push({kind: 'deleteObject', target: 'entrega'});
  author.AURA.arInline(); DX.ui.dlg.vals.inlineEdits = true; DLGS.dxDlgSubmit();
  expect(DX.ui.dlg?.error === 'Inline editing works with Modify object rules on that object only.', 'inline editing accepts a delete rule: ' + DX.ui.dlg?.error);
  DX.ui.dlg = null; author.actionDraft(row).rules.pop();
}
// Writeback: The state comes from GET /v1/object-types/{id}/writeback; type without dataset of writeback does not connect.
{
  const reads = [];
  sourcesApi.status = async id => { reads.push(id); return {state: 'published', editSequence: 5, publishedSequence: 5, snapshot: null, updatedAt: '2026-11-02T00:00:00Z', error: null}; };
  await author.AURA.arWriteback();
  expect(reads.join() === 'Entrega' && DX.ui.dlg?.fields?.some(f => f.label === 'Entrega: writeback published · 5 of 5 edits published.'), 'the writeback dialog does not show the server state');
  DX.ui.dlg.vals.writeback = false; DLGS.dxDlgSubmit();
  expect(author.actionDraft(row).writeback === false, 'turning writeback off is lost');
  const wb = entrega.projection.writeback; delete real.realState.types[0].projection.writeback;
  await author.AURA.arWriteback(); DX.ui.dlg.vals.writeback = true; DLGS.dxDlgSubmit();
  expect(/has no writeback dataset/.test(DX.ui.dlg?.error || '') && DX.ui.dlg.fields.some(f => f.type === 'button' && f.text === 'Open Entrega in Ontology'), 'writeback turns on without the dataset of the type');
  DX.ui.dlg = null; real.realState.types[0].projection.writeback = wb;
}
// "Choose location": folders come from Workspace; save does PUT /location; refuse turns the message from the screen.
const folder = (id, path, role = null) => ({ref: ref('folder', id, 'r1'), kind: 'folder', name: path.split('/').pop(), parent: null, ownerSubjectId: 's', classification: 'internal', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', path, role});
workspaceApi.roots = async () => ({root: entryRow(folder('root', '/', 'root')), home: entryRow(folder('home', '/Users/a@b.co', 'home')), shared: entryRow(folder('shared', '/Shared', 'shared'))});
workspaceApi.list = async id => id === 'home' ? [entryRow(folder('f-acervo', '/Users/a@b.co/Acervo'))] : [];
const placed = [];
actionsApi.setLocation = async (id, parent) => { placed.push([id, parent.id]); if (parent.id === 'shared') throw Object.assign(new Error('forbidden'), {status: 403}); return {folder: parent, path: '/Users/a@b.co/Acervo'}; };
{
  await author.AURA.arLocation();
  const g = DX.ui.dlg;
  expect(g?.title === 'Choose location' && JSON.stringify(g.fields[0].options.map(o => o[0])) === '["home","shared","f-acervo"]', 'Choose location does not list the Workspace folders: ' + JSON.stringify(g?.fields?.[0]?.options));
  expect(g.vals.folder === 'f-acervo', 'the dialog does not start at the current folder');
  g.vals.folder = 'shared'; DLGS.dxDlgSubmit(); await settle();
  expect(DX.ui.dlg === g && g.error === 'You cannot change the location of this action type.', 'a refused location is not explained: ' + g.error);
  g.vals.folder = 'f-acervo'; DLGS.dxDlgSubmit(); await settle();
  expect(DX.ui.dlg === null && JSON.stringify(placed.at(-1)) === '["remarcar","f-acervo"]' && author.locationState.get('remarcar').value.path === '/Users/a@b.co/Acervo', 'Choose location does not save the folder');
}
// Wizard: the folder chosen before publishing is saved shortly after POST.
{
  author.clearActionDraft(); S.ui.params = {draft: '1'};
  const d = author.actionDraft(undefined);
  author.AURA.arTab({dataset: {value: 'location'}});
  const html = actionRulesEditor(undefined);
  expect(html.includes('Not in a Workspace folder yet.') && html.includes('data-a="arLocation" >Choose location<'), 'the wizard location step is not wired: ' + html.slice(html.indexOf('Location<')));
  await author.AURA.arLocation(); DX.ui.dlg.vals.folder = 'f-acervo'; DLGS.dxDlgSubmit();
  expect(d.location?.folder?.id === 'f-acervo' && actionRulesEditor(undefined).includes('/Users/a@b.co/Acervo · saved when you publish'), 'the wizard does not keep the chosen folder');
  Object.assign(d, {actionId: 'nova', displayName: 'Nova', parameters: structuredClone(parameters), rules: structuredClone(apiDefinition('nova').rules)});
  actionsApi.create = async () => definitionRow(apiDefinition('nova'));
  actionsApi.definitions = async () => ({items: [row], nextCursor: null});
  await author.AURA.arPublish();
  expect(JSON.stringify(placed.at(-1)) === '["nova","f-acervo"]', 'publishing does not save the chosen folder: ' + JSON.stringify(placed));
}
// Object Explorer: The property cell edited by Action turns field; Apply opens Action with the object and the new value.
{
  real.setRealDefinitions([row]);
  S.ui.route = 'explorer'; S.ui.params = {t: 'Entrega'}; xs('Entrega').mode = 'results';
  let html = routes.dxPage('explorer');
  expect(html.includes('data-a="dxExInline" data-id="E1" data-prop="data_operacional"') && html.includes('aria-label="Edit Data operacional with Remarcar entrega"'), 'the Explorer cell does not offer inline editing');
  expect(!html.includes('data-prop="codigo"') && !html.includes('data-prop="titulo"'), 'a property the action does not edit offers inline editing');
  explorer.EXA.dxExInline({dataset: {id: 'E1', prop: 'data_operacional'}});
  html = routes.dxPage('explorer');
  expect(html.includes('data-submit="dxExInlineApply"') && html.includes('type="date" value="2026-11-10"'), 'the inline cell does not become a date field');
  explorer.EXI.dxExInlineVal({value: '2026-12-24'});
  const object = {id: 'Entrega:E1', typeId: 'Entrega', title: 'Entrega 1', properties: {codigo: 'E1', titulo: 'Entrega 1', data_operacional: '2026-11-10'}};
  actionsApi.definition = async () => row;
  ontologyApi.objects = async () => ({items: [object], nextCursor: null});
  ontologyApi.object = async () => object;
  await explorer.EXS.dxExInlineApply(); await settle();
  const g = DX.ui.dlg, fields = g?.fields?.(g.vals) || [];
  expect(g?.vals?.p_novaData === '2026-12-24' && g.vals.p_entrega === 'Entrega:E1', 'Apply does not open the action with the object and the new value: ' + JSON.stringify(g?.vals));
  expect(fields.some(f => f.type === 'heading' && f.label === 'Quando') && fields.some(f => f.type === 'note' && f.label === 'New delivery date.'), 'the action form does not show its sections');
  const toggle = fields.find(f => f.key === 'open_detalhes');
  expect(toggle?.text === 'Show the fields of Detalhes' && !fields.some(f => f.key === 'p_motivo'), 'a collapsed section is open');
  toggle?.onClick(g.vals);
  expect(g.fields(g.vals).some(f => f.key === 'p_motivo'), 'the collapsed section does not open');
  DX.ui.dlg = null;
  real.realState.types[0].raw = {actionsEnabled: false};
  real.setRealTypes([{...entrega, raw: {actionsEnabled: false}}]);
  expect(!routes.dxPage('explorer').includes('data-a="dxExInline"'), 'inline editing ignores the Actions capability of the type');
}
// Edit: the form opens with the current value of the object; only what the person changes goes in the proposal. Exchange the object changes the values; batch the field becomes empty.
{
  const {openRulesAction} = await import(base + 'actions/action-rules-propose.js');
  const value = (name, type, extra = {}) => ({name, displayName: name, kind: 'value', column: {name, type, nullable: true}, required: false, default: {parameter: 'entrega', property: name}, ...extra});
  const edit = definitionRow(apiDefinition('editar', {sections: [], writeback: false, inlineEdits: false, input: {parameters: [parameters[0], value('titulo', 'string'), value('data_operacional', 'date'), value('total', 'decimal'),
    value('situacao', 'string', {allowedValues: [{type: 'string', value: 'aberta'}, {type: 'string', value: 'fechada'}]})], schema: {columns: [], schemaVersion: 'v1'}, schemaDigest: 'sha256:' + 'a'.repeat(64)},
    rules: [{kind: 'modifyObject', target: 'entrega', properties: Object.fromEntries(['titulo', 'data_operacional', 'total', 'situacao'].map(n => [n, {parameter: n}]))}]}));
  const objectOf = (id, properties) => ({id, typeId: 'Entrega', revision: 1, ref: {typeId: 'Entrega', objectId: id, revision: 1}, properties});
  const items = [objectOf('Entrega:E1', {codigo: 'E1', titulo: 'Entrega 1', data_operacional: '2026-11-10', total: '120.50', situacao: 'fechada'}), objectOf('Entrega:E2', {codigo: 'E2', titulo: 'Entrega 2', data_operacional: null, total: '89.90', situacao: 'aberta'})];
  const sent = [];
  Object.assign(ontologyApi, {objects: async () => ({items, nextCursor: null}), object: async id => items.find(o => o.id === id)});
  Object.assign(actionsApi, {definition: async () => edit, propose: async body => { sent.push(body); return {id: 'p1'}; }});
  await openRulesAction(edit, ['Entrega:E1'], {typeId: 'Entrega'});
  const shown = () => { const v = DX.ui.dlg.vals; return [v.p_titulo, v.p_data_operacional, v.p_total, v.p_situacao].join('|'); };
  expect(shown() === 'Entrega 1|2026-11-10|120.50|1', 'the edit form does not open with the current values: ' + shown());
  expect(DX.ui.dlg.fields(DX.ui.dlg.vals).find(f => f.key === 'p_titulo')?.hint?.startsWith('Current value'), 'the field does not say it shows the current value');
  DX.ui.dlg.vals.p_titulo = 'Novo título'; DLGS.dxDlgSubmit(); await settle();
  expect(JSON.stringify(Object.keys(sent[0]?.inputs?.[0] || {})) === '["entrega","titulo"]', 'unchanged values are sent in the proposal: ' + JSON.stringify(sent[0]?.inputs));
  await openRulesAction(edit, [], {typeId: 'Entrega'});
  expect(shown() === '|||', 'values appear before an object is chosen: ' + shown());
  const g = DX.ui.dlg;
  g.vals.p_entrega = 'Entrega:E1'; g.onChange(g.vals, 'p_entrega'); g.vals.p_total = '7.00';
  g.vals.p_entrega = 'Entrega:E2'; g.onChange(g.vals, 'p_entrega');
  expect(shown() === 'Entrega 2||7.00|0', 'choosing another object does not refresh the values, or loses what was typed: ' + shown());
  await openRulesAction(edit, ['Entrega:E1', 'Entrega:E2'], {typeId: 'Entrega'});
  expect(shown() === '|||', 'a batch shows the values of one object: ' + shown());
  DX.ui.dlg = null;
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('action form probe: ok');
process.exit(0);
