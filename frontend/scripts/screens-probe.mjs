// Boots the app against the Node browser and walks the screens by changing only the hash; exits non-zero on the first failure.
import {installDom} from './loader/dom-stub.mjs';
const dom = installDom({hash: '#/dashboards?id=abc'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 80));
await settle();
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
expect(dom.page() === 'dashboards', 'boot renders the dashboards page, got ' + dom.page());
const dash = await import(base + 'actions/dashboards.js');
Object.assign(dash.dashboardsState(), {mode: 'editor', status: 'ready', dirty: true, activePage: 'p1', widgetData: {}, selected: {id: 'abc', mode: 'draft', etag: '1', canEdit: true, published: false, application: {}, doc: {title: 'T', pages: [{id: 'p1', title: 'Page 1', widgets: []}]}}});
const walk = [['#/ontology', 'ontology'], ['#/dashboards?id=abc', 'dashboards'], ['#/ontology?view=wizard', 'ontology'], ['#/explorer', 'explorer'], ['#/actions', 'actions'], ['#/alerts', 'alerts'], ['#/query-history', 'query-history'], ['#/workspace', 'workspace'], ['#/recents', 'recents'], ['#/catalog', 'catalog'], ['#/ontology', 'ontology']];
for (const [hash, page] of walk) {
  location.hash = hash; dom.writes.length = 0;
  for (const fn of dom.handlers.hashchange || []) fn();
  await settle();
  expect(S.ui.route === page, `${hash}: route is ${S.ui.route}`);
  expect(dom.page() === page, `${hash}: page shown is ${dom.page()}, expected ${page}`);
}
// The approved Ontology, Explorer and Actions screens draw real data without throwing.
const real = await import(base + 'services/dx-real.js');
const routes = await import(base + 'pages/dx-routes.js');
const {DX} = await import(base + 'data/dx-lumina.js');
real.setRealTypes([{id: 'pedido', version: '2', identifier: 'pedido_id', interfaces: [], objectCount: 2, relations: [{name: 'cliente', target: 'cliente', cardinality: 'one', onDelete: 'restrict'}], projection: {strategy: 'virtual', dataset: 'ds-1', watermark: null, snapshot: 's1'}, properties: [{name: 'pedido_id', type: 'integer', nullable: false, owner: 'source'}, {name: 'cliente', type: 'string', nullable: true, owner: 'source'}, {name: 'valor', type: 'decimal', precision: 18, scale: 2, nullable: false, owner: 'source'}]}]);
real.setRealObjects('pedido', {rows: [{id: 'pedido:1', state: 'fresh', revision: 1, properties: {pedido_id: 1, cliente: 'ana', valor: '125.50'}}]});
const objectViewState=await import(base+'services/object-view-state.js');
const originalObjectViewGet=objectViewState.objectViewApi.get;
objectViewState.objectViewApi.get=async()=>({revision:0,canEdit:true,isDefault:true,layout:{typeVersion:{tenantId:'t',workspaceId:'w',kind:'object-type',id:'pedido',version:'v2'},tabs:[{id:'overview',name:'Overview',widgets:[{id:'properties',kind:'properties',width:12}]}]}});
objectViewState.beginObjectView(real.realState.types[0],{id:'pedido:1',properties:{pedido_id:1,cliente:'ana',valor:'125.50'}});
await objectViewState.loadObjectLayout();objectViewState.objectViewApi.get=originalObjectViewGet;
real.setRealDefinitions([{id: 'ajustar-valor', version: '1', approval: 'human', externalEffects: 'none', timeoutSeconds: 60, affectedTypes: ['pedido'], writable: [{typeId: 'pedido', property: 'valor', owner: 'operational', effect: 'local'}], inputs: [{name: 'valor', type: 'decimal', nullable: false}]}]);
real.setRealTables(['workspace.default.pedidos']);
DX.ontology.wizard = {table: 'workspace.default.pedidos', name: 'pedido', plural: '', pk: 'id', title: 'id', cols: ['id', 'valor'], gen: false, group: ''}; DX.ontology.wizardStep = 1;
for (const [route, params, text] of [['ontology', {}, 'pedido'], ['ontology', {view: 'type', t: 'pedido'}, 'pedido_id'], ['ontology', {view: 'wizard'}, 'workspace.default.pedidos'], ['explorer', {}, 'pedido'], ['explorer', {t: 'pedido'}, 'ana'], ['object', {t: 'pedido', id: '1'}, 'ana'], ['object', {t:'pedido',id:'pedido:1'}, 'ana'], ['actions', {}, 'ajustar-valor'], ['actions', {a: 'ajustar-valor'}, 'Published']]) {
  S.ui.route = route; S.ui.params = params;
  try { const html = routes.dxPage(route); expect(html.includes(text), route + ' ' + JSON.stringify(params) + ' does not show ' + text); expect(!html.includes('Lumina'), route + ' shows demonstration data'); }
  catch (error) { failures.push(route + ' ' + JSON.stringify(params) + ' throws ' + error.message); }
}
// Object Explorer: the search for the home page shows objects of all types, grouped by type, and interfaces; the interface opens the search and
// table of objects of all types that implement it.
{
  const {interfaceState} = await import(base + 'services/ontology-interfaces-api.js');
  const iref = {tenantId: 't', workspaceId: 'w', kind: 'object-interface', id: 'item-acervo', version: 'v1'};
  const item = {ref: iref, displayName: 'Item do acervo', description: '', properties: [{column: {name: 'titulo', type: 'string', nullable: false}, required: true}], links: [], actions: []};
  Object.assign(interfaceState, {status: 'ready', items: [item]});
  const typeRow = real.realState.types[0], kept = {ref: typeRow.ref, raw: typeRow.raw};
  Object.assign(typeRow, {ref: {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v2'}, raw: {interfaceImplementations: [{interface: iref, properties: {titulo: 'cliente'}, links: {}, actions: {}}]}});
  DX.explorer.hq = 'acervo';
  DX.explorer.found = {q: 'acervo', status: 'ready', items: [{resourceId: 'pedido:1', name: 'Fotografia do acervo – Usina Corumbataí', href: '#/object/pedido/1', description: 'pedido'}], nextCursor: 'c1', error: ''};
  S.ui.route = 'explorer'; S.ui.params = {};
  try {
    const html = routes.dxPage('explorer');
    expect(html.includes('Fotografia do acervo – Usina Corumbataí') && html.includes('href="#/object/pedido/1"') && html.includes('data-a="dxExFoundMore"'), 'explorer home does not show the objects found by the search');
    expect(html.includes('Item do acervo') && html.includes('href="#/explorer?i=item-acervo&version=v1"'), 'explorer home does not list the interface');
    DX.explorer.found = {q: 'outra', status: 'loading', items: [], nextCursor: null, error: ''};
    expect(!routes.dxPage('explorer').includes('Usina Corumbataí'), 'explorer home shows objects of an older search');
    Object.assign(interfaceState, {selected: item, selectedStatus: 'ready', objects: {...interfaceState.objects, status: 'ready', q: 'corumbatai', items: [{object: {typeId: 'pedido', objectId: 'pedido:1'}, properties: {titulo: {type: 'string', value: 'Usina Corumbataí'}}, implementation: {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v2'}}], nextCursor: null}});
    S.ui.params = {i: 'item-acervo', version: 'v1'};
    const view = routes.dxPage('explorer');
    expect(view.includes('Usina Corumbataí') && view.includes('data-in="dxExInterfaceQ"') && view.includes('value="corumbatai"') && view.includes('href="#/explorer?t=pedido"'), 'explorer does not open the interface objects with the search');
  } catch (error) { failures.push('explorer search ' + error.message); }
  Object.assign(typeRow, kept);
  DX.explorer.hq = ''; DX.explorer.found = undefined;
  Object.assign(interfaceState, {status: 'idle', items: [], selected: null, selectedStatus: 'idle', objects: {...interfaceState.objects, status: 'idle', q: '', items: []}});
}
// Actions on interfaces: Action with interface parameter opens in the editor (the Form tab shows the interface and fixed version) and Log shows the
// title and concrete type of each changed object.
{
  const {actionDraft} = await import(base + 'actions/action-rules-author.js'), {actionsState} = await import(base + 'actions/action-queue.js');
  const iref = {tenantId: 't', workspaceId: 'w', kind: 'object-interface', id: 'item-acervo', version: 'v1'}, typeRow = real.realState.types[0], kept = typeRow.interfaceImplementations, before = real.realState.definitions;
  typeRow.interfaceImplementations = [{interface: iref, properties: {titulo: 'cliente'}, links: {}, actions: {}}];
  const onInterface = {id: 'emprestar', displayName: 'Emprestar itens', version: 'v1', approval: 'human', externalEffects: 'none', timeoutSeconds: 30, affectedTypes: ['pedido'], writable: [{typeId: 'pedido', property: 'cliente'}],
    parameters: [{name: 'itens', displayName: 'Itens do acervo', kind: 'objectList', interfaceId: 'item-acervo', interfaceVersion: 'v1', required: true}], rules: [{kind: 'modifyObject', target: 'itens', properties: {titulo: {static: {type: 'string', value: 'Emprestado'}}}}], submissionCriteria: [], separationOfDuties: true, proposalTtlSeconds: 1800, approvalTtlSeconds: 600};
  real.setRealDefinitions([...before, onInterface]);
  S.ui.route = 'actions'; S.ui.params = {a: 'emprestar'};
  try {
    const d = actionDraft(onInterface);
    d.tab = 'form';
    expect(routes.dxPage('actions').includes('interface item-acervo v1'), 'actions editor does not show the interface parameter');
    d.tab = 'log';
    actionsState().receipts = {status: 'ready', actionId: 'emprestar', nextCursor: null, titles: {'pedido:1': 'Fotografia do acervo'}, items: [{proposal: 'p1', proposedBy: 'person', proposerSubjectId: 's', approverSubjectId: 's2', approvedAt: '2026-11-02T10:00:00.000Z', appliedAt: '2026-11-02T10:01:00.000Z', definitionVersion: 'v1',
      changes: [{kind: 'modifyObject', typeId: 'pedido', objectId: 'pedido:1', property: 'cliente', before: 'ana', after: 'Emprestado', beforeRecorded: true}]}]};
    const log = routes.dxPage('actions');
    expect(log.includes('Fotografia do acervo') && log.includes('href="#/object/pedido/'), 'action log does not show the object title with its concrete type');
  } catch (error) { failures.push('actions on interfaces ' + error.message); }
  typeRow.interfaceImplementations = kept; real.setRealDefinitions(before); actionsState().receipts = null;
}
// Pilot Test 2: Display names on Actions screens (aba Rules, Log, map button, Approvals summary), real status of "Users
// can edit through actions" and object history (who applied, who proposed and approved; link by display name and value with currency).
{
  const {actionDraft} = await import(base + 'actions/action-rules-author.js'), {actionsState} = await import(base + 'actions/action-queue.js');
  const mpMod = await import(base + 'actions/map-real.js'), mapPage = await import(base + 'pages/map-real.js');
  const {objectHistory} = await import(base + 'pages/object-view-content.js');
  const apr = await import(base + 'actions/approvals.js'), aprPage = await import(base + 'pages/approvals-real.js');
  const beforeTypes = real.realState.types, beforeDefs = real.realState.definitions;
  const column = (name, type) => ({name, type, nullable: true});
  const prop = (name, displayName, type, owner, extra = {}) => ({name, displayName, type, owner, nullable: true, column: column(name, type), ...extra});
  const foto = {id: 'Fotografia', version: 'v15', displayName: 'Fotografia', identifier: 'numero_registro', titleProperty: 'titulo', interfaces: [], raw: {}, objectCount: 14,
    properties: [prop('numero_registro', 'Número de registro', 'string', 'source'), prop('titulo', 'Título', 'string', 'source'), prop('status', 'Status', 'string', 'source'), prop('emprestimo_saida', 'Data de saída', 'date', 'operational'),
      prop('emprestimo_seguro', 'Valor do seguro', 'decimal', 'operational', {valueFormatting: {kind: 'currency', currencyCode: 'BRL', notation: 'standard'}})],
    relations: [{name: 'emprestimo_origem', target: 'Unidade', cardinality: 'many', backing: null, displayName: 'Origem do empréstimo', inverseDisplayName: 'Fotografias emprestadas (origem)'}]};
  const unidade = {id: 'Unidade', version: 'v3', displayName: 'Unidade', identifier: 'codigo', titleProperty: 'nome', interfaces: [], raw: {}, objectCount: 7, properties: [prop('codigo', 'Código', 'string', 'source'), prop('nome', 'Nome', 'string', 'source')], relations: []};
  const params = [{name: 'target', displayName: 'Fotografias', kind: 'objectList', typeId: 'Fotografia', required: true}, {name: 'origem', displayName: 'Unidade de origem', kind: 'object', typeId: 'Unidade', required: true}, {name: 'data_saida', displayName: 'Data de saída', kind: 'value', column: {name: 'data_saida', type: 'date', nullable: false}, required: true}];
  const rules = [{kind: 'modifyObject', target: 'target', properties: {status: {static: {type: 'string', value: 'Reservado para empréstimo'}}, emprestimo_saida: {parameter: 'data_saida'}}}, {kind: 'createLink', source: 'target', target: 'origem', relation: 'emprestimo_origem'}];
  const def = {id: 'registrar_emprestimo', displayName: 'Registrar empréstimo', version: 'v5', approval: 'human', externalEffects: 'none', timeoutSeconds: 30, affectedTypes: ['Fotografia', 'Unidade'], writable: [], parameters: params, rules, submissionCriteria: [{condition: {left: {parameter: 'target', property: 'status'}, operator: 'each is not', right: {static: {type: 'string', value: 'Crítico'}}}, failureMessage: 'Crítico não sai.'}], separationOfDuties: true, proposalTtlSeconds: 1209600, approvalTtlSeconds: 259200};
  real.setRealTypes([...beforeTypes, foto, unidade]); real.setRealDefinitions([...beforeDefs, def]);
  try {
    // Aba Properties: Status comes from the spreadsheet and Action edits it; the state comes from the server rule and, since DAT-248 (ONT-07), the box is the choice saved in the version.
    S.ui.route = 'ontology'; S.ui.params = {view: 'type', t: 'Fotografia'}; DX.ontology.tab = 'properties'; DX.ontology.propSel = 'Fotografia.status';
    let html = routes.dxPage('ontology');
    expect(html.includes('Users can edit through actions') && html.includes('An action edit stays on the object') && /<input type="checkbox" name="editable" checked >/.test(html), 'property panel does not show the real "Users can edit through actions" state');
    DX.ontology.propSel = 'Fotografia.numero_registro';
    const keyPanel = routes.dxPage('ontology');
    expect(keyPanel.includes('The primary key identifies the object') && /<input type="checkbox" name="editable"\s+disabled>/.test(keyPanel), 'property panel shows the key as editable through actions');
    // DAT-248 (ONT-05): The current key is checked and locked (troca-se marking another); font text property can turn the key; operating not.
    expect(/<input type="checkbox" name="pk" checked disabled aria-disabled="true" title="This is the primary key/.test(keyPanel), 'the current primary key can be unmarked');
    DX.ontology.propSel = 'Fotografia.status';
    real.realState.sourceColumns = {Fotografia: [column('numero_registro', 'string'), column('titulo', 'string'), column('status', 'string')]};
    html = routes.dxPage('ontology');
    expect(/<input type="checkbox" name="pk" >/.test(html), 'a String source property cannot be chosen as the primary key');
    // DAT-248 (ONT-04): the source base type lists only what the column converts (text only turns text).
    { const sel = /<select class="dx-input" name="type"[^>]*>.*?<\/select>/.exec(html)?.[0] ?? ''; expect(sel.includes('data-current="String"') && sel.includes('The source column is String') && sel.includes('<option selected>String</option></select>') && !sel.includes('disabled'), 'source base type does not list the conversions of its column: ' + sel); }
    DX.ontology.propSel = 'Fotografia.emprestimo_saida';
    html = routes.dxPage('ontology');
    expect(/<input type="checkbox" name="pk"\s+disabled aria-disabled="true" title="Only a String or Integer property from the source table/.test(html), 'an operational property can be chosen as the primary key');
    delete real.realState.sourceColumns;
    DX.ontology.tab = 'overview'; DX.ontology.propSel = null;
    // Rules and Overview tab: type, link, property and parameter by display name.
    S.ui.route = 'actions'; S.ui.params = {a: 'registrar_emprestimo'};
    const d = actionDraft(def);
    d.tab = 'rules'; html = routes.dxPage('actions');
    expect(html.includes('Create link(s) Fotografia › Origem do empréstimo') && html.includes('<strong>Data de saída</strong>') && html.includes('Parameter Data de saída') && html.includes('Origem do empréstimo</dd>'), 'Rules tab does not show display names');
    expect(!html.includes('› emprestimo_origem') && !html.includes('<strong>emprestimo_saida</strong>') && !html.includes('Parameter data_saida'), 'Rules tab still shows API names');
    d.tab = 'criteria'; expect(routes.dxPage('actions').includes('Parameter Fotografias › Status each is not'), 'submission criteria of not show display names');
    d.tab = 'overview'; expect(routes.dxPage('actions').includes('Modify object(s) Fotografia + Create link(s) Fotografia › Origem do empréstimo'), 'Overview rules of not show display names');
    // Log: who applied, link by display name, other object by title and currency.
    d.tab = 'log';
    actionsState().receipts = {status: 'ready', actionId: 'registrar_emprestimo', nextCursor: null, titles: {'Fotografia:FES-FOT-0002': 'Fotografia da casa de máquinas', 'Unidade:UN-JUN': 'Unidade Jundiaí'}, items: [{proposal: 'p1', proposedBy: 'person', proposerSubjectId: 's9', approverSubjectId: 's', approvedAt: '2026-11-02T09:22:00.000Z', appliedBy: 's', appliedAt: '2026-11-02T09:22:00.000Z', definitionVersion: 'v5',
      changes: [{kind: 'modifyObject', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'emprestimo_seguro', before: '15000.00', after: '18000.00', beforeRecorded: true}, {kind: 'createLink', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: null, relation: 'emprestimo_origem', targetId: 'Unidade:UN-JUN', beforeRecorded: false}]}]};
    html = routes.dxPage('actions');
    expect(html.includes('Applied by') && html.includes('R$18,000.00') && html.includes('Origem do empréstimo') && html.includes('Unidade Jundiaí') && !html.includes('Unidade:UN-JUN<'), 'Action log does not show who applied, the link name, the linked object title or the currency');
    actionsState().receipts = null;
    // Map: The selection Action button has the display name.
    const u = mpMod.mapState();
    Object.assign(u, {definitions: [{ref: {id: 'registrar_emprestimo', version: 'v5'}, displayName: 'Registrar empréstimo', rules, input: {parameters: params}, affectedTypes: ['Fotografia', 'Unidade']}], selected: ['Fotografia:FES-FOT-0002'], tab: 'details', sel: {oid: 'Fotografia:FES-FOT-0002', status: 'ready', rec: {typeId: 'Fotografia', state: 'fresh', properties: {numero_registro: 'FES-FOT-0002', titulo: 'Fotografia da casa de máquinas'}}, linked: []}});
    S.ui.route = 'map'; S.ui.params = {};
    html = mapPage.pageMapReal();
    expect(/data-a="mrAction" data-value="registrar_emprestimo"[^>]*>.*?<span>Registrar empréstimo<\/span>/.test(html), 'map action button does not show the display name');
    Object.assign(u, {definitions: [], selected: [], sel: null});
    // History of the object: who applied (who approved and applied), who proposed, who approved, bond and currency.
    const execution = {proposal: 'p1', definition: 'registrar_emprestimo', proposedBy: 'person', proposerSubjectId: 's9', approverSubjectId: 's', appliedBy: 's', appliedAt: '2026-11-02T09:22:00.000Z',
      changes: [{kind: 'modifyObject', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'emprestimo_seguro', before: '15000.00', after: '18000.00', beforeRecorded: true}, {kind: 'createLink', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: null, relation: 'emprestimo_origem', targetId: 'Unidade:UN-JUN', beforeRecorded: false}]};
    const view = objectViewState.beginObjectView(foto, {id: 'Fotografia:FES-FOT-0002', properties: {numero_registro: 'FES-FOT-0002'}});
    view.history = {status: 'ready', items: [execution], nextCursor: null, error: '', titles: {'Unidade:UN-JUN': 'Unidade Jundiaí'}};
    html = objectHistory();
    expect(html.includes('<strong>a@b.co</strong> applied') && html.includes('Proposed by Unknown user · Approved by a@b.co'), 'object history does not say who applied, proposed and approved');
    expect(html.includes('Valor do seguro: R$15,000.00 → R$18,000.00') && html.includes('Origem do empréstimo: linked to Unidade Jundiaí'), 'object history does not show the currency or the link by display name');
    const target = objectViewState.beginObjectView(unidade, {id: 'Unidade:UN-JUN', properties: {codigo: 'UN-JUN'}});
    target.history = {status: 'ready', items: [execution], nextCursor: null, error: '', titles: {'Fotografia:FES-FOT-0002': 'Fotografia da casa de máquinas'}};
    expect(objectHistory().includes('Fotografias emprestadas (origem): linked to Fotografia da casa de máquinas'), 'object history of the link target does not use the inverse name');
    objectViewState.clearObjectView();
    // Approvals: the card summary uses the property's display name and currency, not "emprestimo_seguro: 18000.00".
    const a = apr.aprState();
    a.list = {status: 'ready', counts: {action: 1, memory: 0, total: 1}, nextCursor: null, partial: false, items: [{origin: 'action', ref: {id: 'prop-1'}, revision: 1, state: 'pending', title: 'Registrar empréstimo', summary: 'status: Reserved for loan, emprestimo_seguro: 18000.00',
      changes: [{typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'status', proposed: {type: 'string', value: 'Reservado para empréstimo'}, text: null}, {typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'emprestimo_seguro', proposed: {type: 'decimal', value: '18000.00'}, text: null}],
      requestedBy: {kind: 'person', subjectId: 's9', automation: null}, requestedAt: '2026-11-02T09:21:00.000Z', expiresAt: null, objects: [], canDecide: true, decision: null, application: null}]};
    html = aprPage.pageApprovalsReal();
    expect(html.includes('Status: Reservado para empréstimo, Valor do seguro: R$18,000.00') && !html.includes('emprestimo_seguro:'), 'Approvals card summary still shows API names or a value without currency');
    a.list = {status: 'idle', items: [], counts: {action: 0, memory: 0, total: 0}, nextCursor: null, partial: false};
  } catch (error) { failures.push('ensaio 2 (textos das Actions) ' + (error?.stack || error)); }
  real.setRealTypes(beforeTypes); real.setRealDefinitions(beforeDefs);
}
// Workshop, Quiver, Vertex, Map and Developer Console draw real states without simulated data (Lumina) and without throwing.
{
  const refType = {tenantId: 't', workspaceId: 'w', kind: 'object-type', id: 'pedido', version: 'v1'};
  const types = real.realState.types;
  const wsMod = await import(base + 'actions/workshop-real.js'), qvMod = await import(base + 'actions/quiver-real.js'), vxMod = await import(base + 'actions/vertex-real.js'), mpMod = await import(base + 'actions/map-real.js');
  const pg = {workshop: await import(base + 'pages/workshop-real.js'), quiver: await import(base + 'pages/quiver-real.js'), vertex: await import(base + 'pages/vertex-real.js'), map: await import(base + 'pages/map-real.js'), console: await import(base + 'pages/console-real.js')};
  const item = ref => ({ref, title: 'teste-', state: 'draft', revision: 2, kind: 'operational'});
  const appRef = {tenantId: 't', workspaceId: 'w', kind: 'app', id: 'a1', version: 'draft'};
  wsMod.workshopState().list = {status: 'ready', items: [item(appRef)], error: ''};
  qvMod.quiverState().list = {status: 'ready', items: [item(appRef)], error: ''};
  const widgets = [{id: 'w1', title: 'Pedidos', kind: 'object_table', query: {type: refType, filters: [], select: ['pedido_id', 'cliente'], orderBy: [], cursor: null, limit: 50}, selectionVariable: 'sel'}];
  const app = {ref: appRef, kind: 'operational', title: 'teste-', state: 'draft', revision: 2};
  wsMod.workshopState().cur = {status: 'ready', id: 'a1', mode: 'edit', app, doc: {title: 'teste-', widgets, variables: [{name: 'sel', kind: 'selection', objectType: refType}]}, values: {}, data: {w1: {status: 'ready', page: {kind: 'object_table', widgetId: 'w1', count: 1, nextCursor: null, items: [{object: {objectId: 'pedido:1'}, properties: {pedido_id: {type: 'string', value: '1'}, cliente: {type: 'string', value: 'ana'}}}]}}}, dirty: false, sel: ''};
  const cards = [{id: 'c1', title: 'Soma por cliente', kind: 'aggregate', query: {type: refType, filters: [], measures: [{op: 'sum', property: 'valor'}], groupBy: ['cliente']}}];
  qvMod.quiverState().cur = {status: 'ready', id: 'a1', title: 'teste-', doc: {application: app, widgets: []}, cards, results: {c1: {status: 'ready', data: {groups: [{keys: ['ana'], timeBucket: null, values: ['125.50']}], exact: true}}}, dirty: false};
  vxMod.vertexState().graph = {start: 'pedido:1', status: 'ready', nodes: [{objectId: 'pedido:1', typeId: 'pedido', revision: 1}], edges: [], records: {}, hops: 2, max: 50};
  mpMod.mapState();
  for (const [route, params, text, forbidden] of [['workshop', {}, 'teste-'], ['workshop', {mode: 'edit', id: 'a1'}, 'Pedidos'], ['quiver', {}, 'teste-'], ['quiver', {open: 'a1'}, 'Soma por cliente'], ['vertex', {}, 'Vertex'], ['map', {}, 'No object type has latitude']]) {
    S.ui.route = route; S.ui.params = params;
    try { const html = routes.dxPage(route); expect(html.includes(text), route + ' ' + JSON.stringify(params) + ' does not show ' + text); expect(!/Lumina|Late Orders Queue|LUM-2026/.test(html), route + ' shows demonstration data'); }
    catch (error) { failures.push(route + ' ' + JSON.stringify(params) + ' throws ' + error.message); }
  }
  // ANL-02: Graph mode draws the cards and the type each reads, with the card panel.
  {
    S.ui.route = 'quiver'; S.ui.params = {open: 'a1'}; qvMod.quiverState().mode = 'graph';
    const {gst} = await import(base + 'pages/dx-graph.js'); gst('qv-a1').ready = true;
    try {
      const html = routes.dxPage('quiver');
      expect(html.includes('data-a="rqMode" data-value="graph"') && !/<button[^>]*disabled[^>]*>Graph</.test(html), 'Quiver: the Graph mode is not a working control');
      expect(html.includes('Soma por cliente') && html.includes('Object types') && html.includes('type:pedido'), 'Quiver: Graph mode does not draw the cards and the object types they read');
    } catch (error) { failures.push('quiver graph throws ' + error.message); }
    qvMod.quiverState().mode = 'canvas';
  }
  // ANL-01: Create dashboard saves and publishes the analysis when needed and creates on the server the Workshop module with the Quiver panel;
  // the Workshop draws the published cards, calculated for those who see.
  {
    const {appsApi} = await import(base + 'services/apps-api.js'), {DX: dx} = await import(base + 'data/dx-lumina.js');
    const keep = {...appsApi}, calls = [];
    const qc = qvMod.quiverState().cur;
    Object.assign(qc, {etag: '"2"', doc: {application: {...app, kind: 'analysis', release: null, documentDigest: 'sha256:' + 'a'.repeat(64)}, widgets: [], cards}});
    appsApi.saveAnalysis = async () => { calls.push('save'); return {doc: qc.doc, etag: '"3"'}; };
    appsApi.analysisVersion = async () => { calls.push('version'); throw new Error('no version'); };
    appsApi.publishAnalysis = async (id, etag) => { calls.push('publish ' + etag); return {doc: {...qc.doc, application: {...qc.doc.application, state: 'published', ref: {...appRef, version: 'v1'}}}, etag: '"3"'}; };
    appsApi.create = async body => { calls.push(body); return {doc: {application: {ref: {...appRef, id: 'm9'}, kind: 'operational', title: body.title, state: 'draft', revision: 1}, widgets: body.widgets}, etag: '"1"'}; };
    S.ui.route = 'quiver'; S.ui.params = {open: 'a1'};
    expect(/data-a="rqDashboard"/.test(routes.dxPage('quiver')) && !/data-a="rqDashboard"[^>]*disabled/.test(routes.dxPage('quiver')), 'Quiver: Create dashboard is not a working control');
    qvMod.QRA.rqDashboard();
    const dlg = dx.ui.dlg;
    expect(dlg?.title === 'Create dashboard' && dlg.vals.name === 'teste- dashboard', 'Quiver: Create dashboard does not ask for the name');
    const err = await dlg.run({name: 'Painel'});
    const made = calls.find(c => typeof c === 'object');
    expect(!err && calls[0] === 'publish "2"' && made?.widgets?.[0]?.kind === 'quiver_dashboard' && made.widgets[0].analysis.id === 'a1' && made.widgets[0].analysis.version === 'published', 'Quiver: Create dashboard does not publish and create the Workshop module: ' + JSON.stringify([err, calls]));
    expect(routes.dxPage('quiver').includes('#/workshop?mode=edit&amp;id=m9') || routes.dxPage('quiver').includes('#/workshop?mode=edit&id=m9'), 'Quiver: no link to the new dashboard in Workshop');
    dx.ui.dlg = null; Object.assign(appsApi, keep); qc.dashboard = null;
    const wc = wsMod.workshopState().cur;
    const board = {id: 'w2', title: 'Atrasos', kind: 'quiver_dashboard', analysis: {...appRef, version: 'published'}};
    wc.doc = {...wc.doc, widgets: [...wc.doc.widgets, board]};
    wc.data.w2 = {status: 'ready', page: {kind: 'quiver_dashboard', widgetId: 'w2', analysis: {...appRef, version: 'v1'}, title: 'Atrasos', cards}, results: {c1: {status: 'ready', data: {groups: [{keys: ['ana'], timeBucket: null, values: ['125.50']}], exact: true}}}};
    S.ui.route = 'workshop'; S.ui.params = {mode: 'edit', id: 'a1'};
    const html = routes.dxPage('workshop');
    expect(html.includes('Quiver dashboard') && html.includes('Soma por cliente') && html.includes('#/quiver?open=a1'), 'Workshop: the Quiver dashboard widget does not show the cards of the analysis');
    wc.doc = {...wc.doc, widgets: wc.doc.widgets.filter(x => x.id !== 'w2')}; delete wc.data.w2;
  }
  // ANL-04: Undo undoes the last draft change; returns to "no changes" when it arrives to what the server has saved.
  {
    const w = wsMod.workshopState().cur, before = w.doc, M = await import(base + 'services/workshop-model.js');
    S.ui.route = 'workshop'; S.ui.params = {mode: 'edit', id: 'a1'};
    expect(/data-a="wrUndo"[^>]*disabled/.test(routes.dxPage('workshop')), 'Workshop: Undo is enabled with nothing to undo');
    w.base = JSON.stringify(M.docBody(before)); w.history = [before]; w.doc = M.renameWidget(before, 'w1', 'Pedidos novos'); w.dirty = true;
    expect(!/data-a="wrUndo"[^>]*disabled/.test(routes.dxPage('workshop')), 'Workshop: Undo stays disabled after a change');
    wsMod.WRA.wrUndo();
    expect(w.doc === before && !w.history.length && w.dirty === false, 'Workshop: Undo does not bring back the saved draft');
  }
  // ANL-03: Vertex Process tab reads the action process of the type on the server; no execution, honest empty state; error appears.
  {
    const {actionsApi} = await import(base + 'services/actions-api.js'), {gst} = await import(base + 'pages/dx-graph.js');
    const keep = actionsApi.process, asked = [], u = vxMod.vertexState();
    const data = {type: 'pedido', since: null, executions: 3, events: 3, cases: 2, truncated: false, firstAt: '2026-11-01T10:00:00Z', lastAt: '2026-11-02T10:00:00Z',
      steps: [{action: 'registrar', name: 'Registrar pedido', events: 2, cases: 2, starts: 2, ends: 1, avgSecondsFromPrevious: null}, {action: 'faturar', name: 'Faturar', events: 1, cases: 1, starts: 0, ends: 1, avgSecondsFromPrevious: 7200}],
      transitions: [{from: 'registrar', to: 'faturar', count: 1, cases: 1, avgSeconds: 7200}], variants: [{path: ['registrar'], cases: 1, avgSeconds: 0}, {path: ['registrar', 'faturar'], cases: 1, avgSeconds: 7200}], variantCount: 2};
    actionsApi.process = async ({type}) => { asked.push(type); return data; };
    S.ui.route = 'vertex'; S.ui.params = {}; u.view = 'process'; u.procType = 'pedido'; u.process = null;
    try {
      let html = routes.dxPage('vertex');
      expect(/data-a="vrTab" data-value="process"/.test(html) && !/<button[^>]*disabled[^>]*>Process</.test(html), 'Vertex: the Process tab is not a working control');
      await vxMod.VRI.vrProcType({value: 'pedido'});
      expect(asked[0] === 'pedido' && u.process?.status === 'ready', 'Vertex: Process does not read the process of the type from the server');
      gst('vx-proc').ready = true;
      html = routes.dxPage('vertex');
      expect(html.includes('Registrar pedido') && html.includes('Faturar') && html.includes('Registrar pedido › Faturar') && html.includes('2 h') && html.includes('Variants'), 'Vertex: Process does not draw the steps, the time between them and the variants');
      u.process = {status: 'ready', type: 'pedido', data: {...data, executions: 0, events: 0, cases: 0, firstAt: null, lastAt: null, steps: [], transitions: [], variants: [], variantCount: 0}};
      html = routes.dxPage('vertex');
      expect(html.includes('No process yet') && !html.includes('Registrar pedido'), 'Vertex: Process without executions is not an honest empty state');
      actionsApi.process = async () => { throw new Error('Leitura recusada'); };
      await vxMod.VRI.vrProcType({value: 'pedido'});
      expect(u.process?.status === 'error' && routes.dxPage('vertex').includes('data-a="vrProcRead"'), 'Vertex: a Process read error is not shown with a way to try again');
    } catch (error) { failures.push('vertex process throws ' + (error?.stack || error)); }
    actionsApi.process = keep; u.view = 'graph'; u.process = null;
  }
  // DAT-266 (ONT-18): Function widget in the editor and in the app (inputs asked in the widget, run button, result), and the handoff from "Use this function".
  {
    const fnWidget = {id: 'w2', title: 'Valor ajustado', kind: 'function', functionId: 'ofn-scaled', version: '1.0.0', input: {factor: {type: 'integer', value: '3'}}, inputBindings: [{parameter: 'pedido', variable: 'sel'}, {parameter: 'base', variable: 'fn_base'}]};
    const execution = {id: 'ofx-1', functionId: 'ofn-scaled', mode: 'call', version: '1.0.0', state: 'succeeded', result: {type: 'integer', value: {type: 'integer', value: '4217'}}, failure: null};
    const fnPage = {kind: 'function', widgetId: 'w2', functionId: 'ofn-scaled', version: '1.0.0', parameters: [], output: {type: 'integer'}, deprecated: false, missing: [], execution};
    const cur = wsMod.workshopState().cur, before = {doc: cur.doc, data: cur.data, values: cur.values};
    Object.assign(cur, {doc: {title: 'teste-', widgets: [...widgets, fnWidget], variables: [{name: 'sel', kind: 'selection', objectType: refType}, {name: 'fn_base', kind: 'filter', valueType: 'integer'}]}, data: {...cur.data, w2: {status: 'ready', page: fnPage}}, values: {}, fnRuns: {w2: {status: 'ready', executionId: 'ofx-1', key: '[]'}}});
    S.ui.route = 'workshop'; S.ui.params = {mode: 'edit', id: 'a1'};
    let html = routes.dxPage('workshop');
    expect(html.includes('data-a="wwFnRun"') && /data-a="wwFnRun"[^>]*disabled/.test(html), 'the Function widget does not block Run while an input is empty');
    expect(html.includes('data-in="wwFnInput"') && html.includes('data-var="fn_base"'), 'the Function widget does not ask its input');
    expect(html.includes('4217') && html.includes('ofn-scaled v1.0.0'), 'the Function widget does not show the result of the run');
    expect(html.includes('>Function<') || html.includes('· Function'), 'the Function widget kind is not labelled');
    cur.values = {sel: 'pedido:1', fn_base: '2'}; cur.fnRuns.w2.key = JSON.stringify([['pedido', 'pedido:1'], ['base', '2']]);
    html = routes.dxPage('workshop');
    expect(!/data-a="wwFnRun"[^>]*disabled/.test(html), 'the Function widget keeps Run blocked with every input filled');
    expect(!html.includes('The inputs changed after the last run'), 'the Function widget says the inputs changed when they did not');
    cur.values = {sel: 'pedido:1', fn_base: '5'};
    expect(routes.dxPage('workshop').includes('The inputs changed after the last run'), 'the Function widget does not say the result is for other inputs');
    cur.picker = true;
    expect(routes.dxPage('workshop').includes('data-a="wrAdd" data-value="function"'), 'the widget picker does not offer Function');
    cur.picker = false;
    Object.assign(cur, before); delete cur.fnRuns;
    S.ui.params = {fn: 'ofn-scaled', fv: '1.0.0'};
    html = routes.dxPage('workshop');
    expect(html.includes('Choose the module where the Function') && html.includes('mode=edit&id=a1&fn=ofn-scaled&fv=1.0.0'), 'the Workshop list does not carry the Function from "Use this function"');
  }
  // The Workshop button of "Use this function" works for a published version that does not return ontology edits.
  {
    const fnState = (await import(base + 'services/ontology-functions.js')).functionsState, fnPages = await import(base + 'pages/ontology-functions.js');
    const saved = {...fnState};
    Object.assign(fnState, {status: 'ready', id: 'ofn-scaled', fn: {id: 'ofn-scaled', apiName: 'scaled', displayName: 'Scaled', language: 'typescript', latestVersion: '1.0.0', status: 'active', revision: 2}, versions: [{version: '1.0.0', runtime: 'node-22@1', parameters: [], output: {type: 'integer'}, publishedBy: 'ana', publishedAt: '2026-11-02T10:00:00Z'}], insights: null});
    S.ui.params = {view: 'function', f: 'ofn-scaled', tab: 'overview'};
    let html = fnPages.functionPage();
    expect(/<button class="btn" data-a="ofUseInWorkshop" data-version="1\.0\.0" title="[^"]+">Workshop<\/button>/.test(html), 'the Workshop button of "Use this function" is not enabled');
    fnState.versions = [{...fnState.versions[0], output: {type: 'ontologyEdits'}}];
    html = fnPages.functionPage();
    expect(/data-a="ofUseInWorkshop"[^>]*disabled[^>]*title="This Function returns ontology edits/.test(html), 'the Workshop button allows a Function that returns ontology edits');
    Object.assign(fnState, saved);
  }
  void types; void pg;
}
// Selects keep their value when the screen is drawn again (the choice lives in state, not in the DOM).
expect(dash.dashboardsOverlay({type: 'dashboardsCreate', queries: [{id: 'q1'}, {id: 'q2'}], query: 'q2', title: 'T'}).includes('value="q2" selected'), 'the dashboard dialog forgets the chosen query');
// Dashboard global filters and schedule dialogs draw from state (no demonstration data).
{
  const filtersHtml = dash.dashboardsOverlay({type: 'dashboardsFilters', error: null, known: [{name: 'minimo', type: 'decimal'}], draft: [{column: 'minimo', type: 'decimal', text: '10'}]});
  expect(filtersHtml.includes('Global filters') && filtersHtml.includes('value="minimo"') && filtersHtml.includes('dashboardsFiltersSave'), 'the Global filters dialog does not list the filter');
  const scheduleHtml = dash.dashboardsOverlay({type: 'dashboardsSchedule', loading: false, error: null, saving: false, form: {scheduleType: 'Simple', interval: '1', unit: 'days', cron: ''}, schedule: {cron: '0 0 */1 * *', state: 'paused', publishedVersion: 'v2', nextRunAt: '2026-10-24T00:00:00Z', revision: 2, etag: '"2"'}});
  expect(scheduleHtml.includes('Resume') && scheduleHtml.includes('Delete schedule') && scheduleHtml.includes('v2'), 'the Schedule dialog does not show the paused schedule');
  const createHtml = dash.dashboardsOverlay({type: 'dashboardsSchedule', loading: false, error: null, saving: false, form: {scheduleType: 'Simple', interval: '1', unit: 'days', cron: ''}, schedule: null});
  expect(createHtml.includes('Add schedule') && createHtml.includes('dashboardsScheduleSave'), 'the Add schedule form is missing');
}
// Query History detail: the duration bar and the insights show measured phases and a dash for null.
{
  const {renderHistoryDetails} = await import(base + 'components/query-history-details.js');
  const html = renderHistoryDetails({detailStatus: 'ready', details: {id: 'r1', name: 'select 1', statementText: 'select 1', statusLabel: 'Finished', duration: 900, queueDuration: 100, compileDuration: null, executionDuration: 600, resultReadDuration: 200, rowsRead: 1000, bytesRead: 2048, rowCount: 1}});
  expect(html.includes('history-duration-bar') && html.includes('Waiting in queue') && html.includes('600 ms') && html.includes('2.0 KB') && html.includes('1000'), 'history detail does not show the phases and insights');
  expect(html.includes('Compilation</dt><dd>—</dd>'), 'a null phase is not shown as a dash');
  const bare = renderHistoryDetails({detailStatus: 'ready', details: {id: 'r2', name: 'x', statementText: 'x', duration: null, queueDuration: null, compileDuration: null, executionDuration: null, resultReadDuration: null, rowsRead: null, bytesRead: null, rowCount: null}});
  expect(bare.includes('Rows read</dt><dd>—') && bare.includes('Bytes read</dt><dd>—'), 'null insights are not dashes');
}
// Job page: an existing job can be renamed, described, tagged, triggered, extended, cancelled and deleted (no control left disabled for these).
{
  const {jobDetail} = await import(base + 'components/job-detail.js'), jobs = await import(base + 'actions/job-details.js');
  const job = {id: 'j1', name: 'Atualizar vendas', owner: 'a@b.co', runAs: 'a@b.co', description: 'Vendas diarias', tags: ['financeiro'], scheduleState: 'active', schedule: 'Every day', tasks: [{id: 't1', name: 't1', taskType: 'Query', queryId: 'q', parameters: []}, {id: 't2', name: 't2', taskType: 'Query', queryId: 'q', parameters: []}], parameters: [], raw: {}};
  const html = jobDetail({job, status: 'success', ui: {isNew: false, tab: 'Tasks', runningRunId: 'r1', nameDraft: job.name}, notebooks: [{id: 'q', name: 'q'}], runs: []});
  for (const action of ['jobDetailMenu', 'jobDetailCancelRun', 'jobDetailAddTask', 'jobDetailRemoveSchedule']) expect(new RegExp('data-a="' + action + '"[^>]*>').test(html) && !new RegExp('data-a="' + action + '"[^>]*disabled').test(html), 'job page: ' + action + ' is missing or disabled');
  expect(html.includes('data-value="tags"') && html.includes('financeiro') && html.includes('Vendas diarias'), 'job page does not show description and tags');
  const editor = jobDetail({job, status: 'success', ui: {isNew: false, tab: 'Tasks', editTask: true, taskDraft: {id: 't1', existingId: 't1', name: 't1', taskType: 'Query', queryId: 'q', parameters: []}}, notebooks: [{id: 'q', name: 'q'}], runs: []});
  expect(editor.includes('jobDetailDeleteTask') && editor.includes('Save task'), 'task editor of an existing job misses delete or save');
  expect(jobs.jobDetailOverlay({type: 'jobDetailDelete', saving: false, error: null}).includes('jobDetailDeleteConfirm'), 'delete confirmation is missing');
  expect(jobs.jobDetailOverlay({type: 'jobDetailMenu'}).includes('jobDetailDeleteOpen'), 'job menu has no delete');
}
// Compute and SQL warehouses draw the real pools and engines; what has no backend is disabled.
{
  const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
  const pool = {ref: ref('compute-pool', 'pool-default'), engine: ref('engine', 'duckdb'), state: 'ready', liveState: 'unavailable', name: 'pool-default', maxConcurrentRuns: 4, maxQueuedRuns: 8, fairness: 'tenant_weighted', budget: {}, profile: {memoryBytes: 2147483648, cpuMillis: 2000, timeoutSeconds: 600}, runningRuns: 0, queuedRuns: 0, lastHeartbeatAt: null};
  const python = {...pool, ref: ref('compute-pool', 'compact-python'), engine: ref('engine', 'python-sandbox'), name: 'compact-python'};
  const answers = {'/v1/compute-pools': {items: [python, pool], nextCursor: null}, '/v1/compute-pools/pool-default': {...pool, recentRuns: {items: [{ref: ref('run', 'run-1'), state: 'succeeded', createdAt: '2026-10-23T10:00:00Z'}], nextCursor: null}}, '/v1/engines': {items: [{engine: {ref: ref('engine', 'python-sandbox'), dialect: 'python', methods: [], types: [], tableOperations: [], streaming: false, gpu: false, udf: false, isolation: 'sandbox', runtimeDigest: 'sha256:' + 'b'.repeat(64)}, state: 'enabled', revision: 1}, {engine: {ref: ref('engine', 'duckdb'), dialect: 'duckdb', methods: [], types: [], tableOperations: [], streaming: false, gpu: false, udf: false, isolation: 'sandbox', runtimeDigest: 'sha256:' + 'a'.repeat(64)}, state: 'enabled', revision: 1}], nextCursor: null}};
  globalThis.fetch = async url => { const body = answers[String(url).split('?')[0]]; return body ? {ok: true, status: 200, headers: {get: () => null}, json: async () => body} : {ok: false, status: 404, headers: {get: () => null}, json: async () => ({code: 'not_found'})}; };
  const compute = await import(base + 'pages/compute.js'), cstate = await import(base + 'actions/compute.js'), wstate = await import(base + 'actions/compute-warehouses.js'), info = await import(base + 'services/compute-api.js'), editorOverlays = await import(base + 'overlays/editor.js');
  const show = async (hash, route = 'compute') => { S.ui.route = route; location.hash = hash; S.ui.params = Object.fromEntries(new URLSearchParams(hash.split('?')[1] || '')); await cstate.loadCompute(); await settle(); return compute.pageCompute(); };
  try {
    let html = await show('#/compute?tab=sql-warehouses');
    expect(html.includes('pool-default') && html.includes('0 / 4') && html.includes('Serverless') && !/>duckdb</.test(html), 'SQL warehouses list does not show the real pool');
    expect(html.includes('computeWarehouseCreate')&&!/data-a="computeWarehouseCreate"[^>]*disabled|disabled[^>]*data-a="computeWarehouseCreate"/.test(html), 'Create SQL warehouse is not enabled');
    expect(html.includes('Stopped') || html.includes('compute-warehouse-status'), 'pool without live state is not shown as stopped');
    expect(!/Serverless Starter/.test(html), 'demonstration warehouse shown');
    expect(!html.includes('compact-python'), 'a pool of a non-SQL engine is listed as a SQL warehouse');
    expect(html.includes('Medium') && !html.includes('vCPU') && !html.includes('DCU'), 'size is not shown as the warehouse size of its memory');
    html = await show('#/compute?warehouse=pool-default&section=monitoring');
    expect(html.includes('Max concurrent') && html.includes('run-1') && html.includes('CPU budget per run'), 'warehouse detail does not show the pool facts and recent runs');
    html = await show('#/compute?tab=serverless');
    expect(html.includes('compact-python') && !html.includes('duckdb') && !html.includes('python-sandbox') && /data-a="computeActions" data-id="compact-python"/.test(html), 'Serverless tab does not list the real pools (or shows an engine)');
    // Apps and Datacube Database have their own destinations in the app selector.
    expect(!/data-a="computeTab" data-value="(apps|lakebase)"/.test(html), 'Compute still renders a moved app tab');
    expect(!/disabled[^>]*data-a="computeTab" data-value="ai-search"/.test(html) && /data-a="computeTab" data-value="ai-search"/.test(html), 'AI Search tab is not enabled');
    await info.computeInfo.refresh();
    expect(info.computeInfo.label() === 'pool-default', 'SQL Editor compute label is ' + info.computeInfo.label());
    // Only the query chooses the warehouse; the notebook uses the automatic computer.
    const {authoring} = await import(base + 'services/authoring.js'), realGet = authoring.get;
    try {
      authoring.get = () => ({resource: {type: 'Query'}});
      expect(editorOverlays.editorOverlay({type: 'editorCompute'}).includes('data-value="pool-default"'), 'compute selector does not list the real pool');
      authoring.get = () => ({resource: {type: 'Notebook'}});
      expect(!editorOverlays.editorOverlay({type: 'editorCompute'}).includes('pool-default'), 'a notebook offers a SQL warehouse');
    } finally { authoring.get = realGet; }
  } catch (error) { failures.push('compute throws ' + error.stack); }
}
// Alerts keep the approved layout (New Alert page with side panel, original detail with history) on real data.
{
  try {
    const alerts = await import(base + 'actions/alerts.js'), editor = await import(base + 'pages/alert-editor.js'), version = await import(base + 'services/front-version.js');
    const u = alerts.alertsState();
    Object.assign(u, {mode: 'new', status: 'ready', selected: null});
    Object.assign(u.form, {name: 'New Alert 2026-10-23 14:29:21', column: 'total', sql: 'SELECT 10 AS total'});
    u.run = {status: 'idle', columns: [], rows: [], ms: null, at: null, error: null};
    let html = editor.pageAlertEditor(u);
    for (const part of ['alert-authoring', 'Run all (1000)', 'Output', '2. Configure the alert', 'View alert', 'Run alert', 'Write and run a query']) expect(html.includes(part), 'New Alert page misses ' + part);
    u.run = {status: 'ready', columns: [{name: 'total', type: 'integer'}], rows: [[10]], ms: 1200, at: Date.now(), error: null, runId: 'run-1'};
    u.advanced = true;
    html = editor.pageAlertEditor(u);
    for (const part of ['Alert configuration form', 'Trigger alert when', 'Test condition', 'Notify', 'Search to add users or destinations', 'Customize template', 'alert-ic-schedule', 'Table', 'data-a="alertResultTabAdd"', 'data-a="alertAddParameter"']) expect(html.includes(part), 'New Alert page (configured) misses ' + part);
    for (const action of ['alertTest', 'alertDestinations', 'alertTemplate', 'alertFrequency', 'alertEmpty', 'alertNotifyOnOk', 'alertAggregation', 'alertThresholdMode']) expect(html.includes('data-a="' + action + '"') || html.includes('data-in="' + action + '"'), 'New Alert page does not wire ' + action);
    for (const menu of ['create', 'tab', 'run', 'connect', 'open']) expect(html.includes('data-a="alertMenu" data-menu="' + menu + '"') || new RegExp('data-a="alertMenu"[^>]*data-menu="' + menu + '"').test(html), 'New Alert page does not wire the ' + menu + ' menu');
    for (const [off] of html.matchAll(/<[^<]*Not available in this installation yet[^>]*>[^<]{0,20}/g)) expect(/Suggest a title|Tess Code|generate/i.test(off), 'only the AI controls stay off in the alert editor: ' + off.slice(0, 160));
    expect(!/aria-label="Source column aggregation"[^>]*disabled/.test(html), 'aggregation is disabled');
    for (const operator of ['≠', '≥', '≤', 'is NULL', 'Value changed']) expect(html.includes(operator), 'operator missing ' + operator);
    Object.assign(u, {mode: 'editor', status: 'ready', view: '', sql: 'SELECT 10 AS total', history: {status: 'ready', items: [], nextCursor: null, error: null}, selected: {id: 'a1', name: 'Total', query: {id: 'vendas', version: '1'}, condition: {column: 'total', operator: '>', value: {type: 'integer', value: 5}}, schedule: {intervalSeconds: 300, startAt: '2026-10-23T10:00:00Z'}, state: 'active', status: 'ok', owner: 'a@b.co', nextEvaluationAt: null}});
    html = editor.pageAlertEditor(u);
    for (const part of ['alert-view-card', 'alert-view-about', 'Condition', 'History', 'No runs yet', 'SELECT 10 AS total']) expect(html.includes(part), 'Alert view page misses ' + part);
    for (const part of ['data-a="alertFavorite"', 'data-a="alertRunAs"', 'data-in="alertHistoryStatus"', 'data-in="alertHistoryFrom"', 'Notified destinations']) expect(html.includes(part), 'Alert view page misses ' + part);
    u.view = 'edit'; html = editor.pageAlertEditor(u);
    for (const part of ['alert-authoring', 'Alert configuration form', 'Source column', 'alert-panel', 'data-a="alertSide" data-value="versions"', 'data-a="alertSide" data-value="comments"']) expect(html.includes(part), 'Alert editor misses ' + part);
    for (const side of ['versions', 'info', 'comments']) { u.side = side; html = editor.pageAlertEditor(u); expect(html.includes('alert-side-panel'), 'Alert editor misses the ' + side + ' panel'); }
    const list = await import(base + 'pages/alerts.js');
    const listState = {...alerts.alertsState(), real: true, status: 'ready', items: [{id: 'a1', name: 'Total', ownerId: 'u1', owner: 'a@b.co', status: 'ok', state: 'active', schedule: {intervalSeconds: 300, startAt: '2026-10-23T10:00:00Z'}, createdAt: '2026-10-23T10:00:00Z'}]};
    html = list.pageAlerts(listState);
    for (const gone of ['Legacy alerts', 'data-a="alertTab"']) expect(!html.includes(gone), 'Alerts list still shows ' + gone);
    for (const part of ['data-a="alertQuick" data-value="favorite"', 'data-a="alertStatusMenu"', 'data-a="alertFavorite"', 'Every 5 minutes']) expect(html.includes(part), 'Alerts list misses ' + part);
    html = list.pageAlerts({...listState, filtersOpen: true, sections: {owner: true, status: true, modified: true}});
    for (const part of ['data-in="alertOwnerFilter"', 'data-in="alertDaysFilter"', 'data-in="alertFlagFilter"', 'data-in="alertStatusFilter"', 'data-a="alertFiltersClear"']) expect(html.includes(part), 'Alerts filters miss ' + part);
    expect(version._entry('<script type="module" crossorigin src="/assets/index-abc.js"></script>') === '/assets/index-abc.js', 'front version does not read the entry script');
  } catch (error) { failures.push('alerts throws ' + error.stack); }
}
// The side menu keeps the item of the page selected when its tabs change (Compute stays selected on every Compute tab).
{
  const chrome = await import(base + 'shell/chrome.js');
  const prefs = {collapsed: false, groups: {}};
  const active = (route, params) => { const html = chrome.renderSidebar({route, params, overlay: null}, prefs); return [...html.matchAll(/<a class="nav-item active" [^>]*title="([^"]+)"[^>]*aria-current="page"/g)].map(m => m[1].replace(/&amp;/g, '&')); };
  for (const [route, tabs, item] of [['catalog', [{}, {tab: 'overview'}, {tab: 'history'}], 'Catalog'], ['compute', [{}, {tab: 'serverless'}, {tab: 'ai-search'}, {tab: 'sql-warehouses'}, {warehouse: 'pool-default'}], 'Compute'], ['jobs-and-pipelines', [{}, {tab: 'jobs'}, {tab: 'pipelines'}], 'Jobs & Pipelines'], ['query-history', [{}, {tab: 'queries'}], 'Query History'], ['dashboards', [{}, {tab: 'shared'}], 'Dashboards'], ['alerts', [{}, {tab: 'mine'}], 'Alerts'], ['workspace', [{}, {tab: 'recents'}], 'Workspace'], ['ontology', [{}, {view: 'type', t: 'pedido'}], 'Ontology Manager']])
    for (const params of tabs) { const got = active(route, params); expect(got.length === 1 && got[0] === item, route + ' ' + JSON.stringify(params) + ' selects ' + JSON.stringify(got) + ', expected ' + item); }
}
// Security tab of a real type: the roles read from /v1/permissions/object-type/{id} (Viewer, Editor, Owner), never the demonstration groups.
{
  const sec = await import(base + 'services/ontology-security.js');
  const {permissionsApi} = await import(base + 'services/permissions-api.js');
  const {get, principals} = permissionsApi;
  const row = (policyId, id, displayName, level, extra = {}) => ({policyId, principal: {kind: 'human', id, displayName}, level, operations: ['read'], allowedColumns: ['pedido_id'], rowFilterDigest: null, purpose: null, inheritedFrom: null, owner: false, editable: true, ...extra});
  permissionsApi.get = async () => ({kind: 'object-type', id: 'pedido', ownerSubjectId: 's', etag: '"' + 'a'.repeat(64) + '"', grants: [row('owner-read-type-pedido', 's', 'a@b.co', 'manage', {owner: true, editable: false}), row('share-uma', 'uma', 'uma@x.co', 'edit')]});
  permissionsApi.principals = async () => ({items: [{kind: 'group', id: 'curadores', displayName: 'curadores'}, {kind: 'group', id: 'users', displayName: 'users'}], truncated: false});
  S.ui.route = 'ontology'; S.ui.params = {view: 'type', t: 'pedido'}; DX.ontology.tab = 'sec';
  await sec.loadSecurity('pedido', {force: true});
  try {
    const html = routes.dxPage('ontology');
    expect(html.includes('uma@x.co') && html.includes('Editor') && html.includes('Owner') && html.includes('data-a="dxSecAdd"'), 'Security tab does not show the roles read from the server');
    expect(!/Logistics|Analysts|Finance/.test(html), 'Security tab shows demonstration groups');
    expect(!html.includes('value="group:users"'), 'the group users is the access policy, not a row to add');
  } catch (error) { failures.push('Security tab: ' + (error?.stack || error)); }
  Object.assign(permissionsApi, {get, principals}); sec.forgetSecurity('pedido'); DX.ontology.tab = 'overview';
}
// Users list: an invitation not used yet shows as a pending user, as in the reference product.
{
  const {identityContent} = await import(base + 'components/identity.js');
  const html = identityContent({status: 'ready', view: 'users', admin: true, users: [{id: 's', email: 'a@b.co', displayName: 'a@b.co', active: true, workspaceAdmin: true, groups: ['admin', 'users']}], groups: [], invitations: [{id: 'inv-1', email: 'curador@x.co', expiresAt: '2026-11-05T00:00:00.000Z', workspaceAdmin: false}, {id: 'inv-2', email: 'a@b.co', expiresAt: '2026-11-05T00:00:00.000Z', workspaceAdmin: false}], query: ''});
  expect(html.includes('curador@x.co') && html.includes('Invitation pending'), 'users list does not show the pending invitation');
  expect(html.split('a@b.co').length === 2, 'an invitation of someone already in the list is shown twice');
}
// DAT-263: Reference standards. Runs opens in the Jobs filter (asset_type=jobs); Empty experiments shows the empty state of there, and the MLflow track continues (nothing leaves the screen; MLflow Tracing is DAT-283).
{
  location.hash = '#/runs'; for (const fn of dom.handlers.hashchange || []) fn(); await settle();
  expect(S.ui.route === 'runs' && S.ui.params?.asset_type === 'jobs', 'Runs does not open on the Jobs filter, params: ' + JSON.stringify(S.ui.params));
  const {renderExperimentsLive} = await import(base + 'components/experiments-live.js');
  const empty = renderExperimentsLive({status: 'ready', items: [], query: '', scope: 'all', trash: false, page: 1, nextCursor: null, canCreate: true, columns: [], menu: '', banner: true});
  expect(empty.includes('There are no experiments created yet.') && empty.includes('Create experiment'), 'Experiments empty state differs from Datacube');
  expect(empty.includes('Improve your agents') && empty.includes('Explore agent experiments'), 'Experiments shows the agent introduction with product-neutral labels');
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('screens ok: ' + walk.length + ' hash changes');
process.exit(0);
