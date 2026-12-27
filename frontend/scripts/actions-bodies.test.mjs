// Focal check: approval and invocation bodies match ApprovalRequest and ActionInvocationRequest.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {approvalBody, invocationBody, definitionBody, operationalProperties, targetColumnOf, proposalBody, typedValue, definitionVersionNumber} from '../src/services/actions-bodies.js';
import {rulesDefinitionBody, rulesProposalBody, definitionError, conditionError, proposalError, actionReadRequirements, readableActionRecord} from '../src/services/action-rules.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const ref = (kind, id, version) => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const digest = 'sha256:' + 'a'.repeat(64);
const proposal = {ref: ref('action_proposal', 'prop-1', '1'), previewDigest: digest, inputDigest: 'sha256:' + 'b'.repeat(64)};
const approval = {ref: ref('approval', 'appr-1', '1')};
test('approval body pins the digests the person saw', () => {
  for (const decision of ['approve', 'reject']) assert.ok(check('ApprovalRequest')(approvalBody(proposal, decision)), JSON.stringify(check('ApprovalRequest').errors));
  assert.equal(check('ApprovalRequest')(approvalBody(proposal, 'maybe')), false);
});
test('invocation body names the proposal, the approval and the previewed digest', () => {
  assert.ok(check('ActionInvocationRequest')(invocationBody(proposal, approval)), JSON.stringify(check('ActionInvocationRequest').errors));
});

const rawType = {identifierProperty: 'id', properties: [
  {owner: 'source', column: {name: 'id', type: 'string', nullable: false}},
  {owner: 'source', column: {name: 'name', type: 'string', nullable: true}},
  {owner: 'operational', column: {name: 'priority', type: 'string', nullable: true}},
  {owner: 'operational', column: {name: 'weight', type: 'decimal', nullable: true, precision: 18, scale: 2}},
  {owner: 'operational', column: {name: 'ratio', type: 'double', nullable: true}},
]};
test('only operational properties of a parameter type can be written by an action', () => {
  assert.deepEqual(operationalProperties(rawType).map(c => c.name), ['priority', 'weight']);
});
test('definition body: target first, value typed like the property, schema valid', () => {
  const [priority, weight] = operationalProperties(rawType);
  const body = definitionBody({actionId: ' set_priority ', typeId: 'order', property: priority, valueParameter: 'priority', proposalTtlSeconds: 3600, approvalTtlSeconds: 600, timeoutSeconds: 10});
  assert.equal(body.actionId, 'set_priority');
  assert.ok(check('LogicalSchema')(body.input), JSON.stringify(check('LogicalSchema').errors));
  assert.deepEqual(body.input.columns, [{name: 'target', type: 'string', nullable: false}, {name: 'priority', type: 'string', nullable: false}]);
  assert.deepEqual(body.step, {kind: 'set', target: {parameter: 'target', typeId: 'order'}, property: 'priority', value: {parameter: 'priority'}});
  assert.equal(body.separationOfDuties, false);
  const decimal = definitionBody({actionId: 'set_weight', typeId: 'order', property: weight, valueParameter: 'w', required: false, separationOfDuties: true, proposalTtlSeconds: 60, approvalTtlSeconds: 30, timeoutSeconds: 1});
  assert.ok(check('LogicalSchema')(decimal.input), JSON.stringify(check('LogicalSchema').errors));
  assert.deepEqual(decimal.input.columns[1], {name: 'w', type: 'decimal', precision: 18, scale: 2, nullable: true});
  assert.equal(targetColumnOf(decimal.input.columns).name, 'target');
  assert.equal(definitionVersionNumber('v3'), 3);
});
const objectRef = {resource: ref('object', 'order:O-1', '1'), typeId: 'order', objectId: 'order:O-1', revision: 4, sourceSnapshot: {resource: ref('dataset', 'orders', '1'), snapshotId: 's1', digest}};
const definition = {ref: ref('action', 'set_priority', 'v1'), inputs: [{name: 'target', type: 'string', nullable: false}, {name: 'priority', type: 'string', nullable: false}, {name: 'due', type: 'date', nullable: true}]};
test('proposal body names the definition version, the typed input and the object revision read', () => {
  const made = proposalBody(definition, 'target', objectRef, {priority: 'High', due: ''});
  assert.ok(check('ActionProposalRequest')(made.body), JSON.stringify(check('ActionProposalRequest').errors));
  assert.deepEqual(made.body.input, {target: {type: 'string', value: 'order:O-1'}, priority: {type: 'string', value: 'High'}});
  assert.equal(made.body.readSet[0].revision, 4);
  assert.deepEqual(proposalBody(definition, 'target', objectRef, {priority: '  '}).errors, {priority: 'Required'});
});
test('typed values follow the column type', () => {
  assert.deepEqual(typedValue({type: 'integer', nullable: false}, '12').value, {type: 'integer', value: '12'});
  assert.ok(typedValue({type: 'integer', nullable: false}, '1.5').error);
  assert.deepEqual(typedValue({type: 'boolean', nullable: false}, true).value, {type: 'boolean', value: true});
  assert.deepEqual(typedValue({type: 'date', nullable: false}, '2026-10-27').value, {type: 'date', value: '2026-10-27'});
  const stamp = typedValue({type: 'timestamp', nullable: false}, '2026-10-27T10:30', 'America/Sao_Paulo').value;
  assert.ok(check('TypedValue')(stamp), JSON.stringify(check('TypedValue').errors));
  assert.ok(check('TypedValue')(typedValue({type: 'decimal', nullable: false}, '10.50').value));
});
test('the definition body is a valid ActionDefinitionRequest when the contract has it', () => {
  const request = check('ActionDefinitionRequest');
  if (!request) return;
  const [priority] = operationalProperties(rawType);
  const body = definitionBody({actionId: 'set_priority', typeId: 'order', property: priority, valueParameter: 'priority', separationOfDuties: true, proposalTtlSeconds: 1800, approvalTtlSeconds: 600, timeoutSeconds: 30});
  assert.ok(request(body), JSON.stringify(request.errors));
});

const staticText = value => ({static: {type:'string',value}});
const complete = {
  actionId:'registrar_emprestimo',parameters:[{name:'itens',kind:'objectList',typeId:'item',required:true},{name:'exposicao',kind:'object',typeId:'exposicao',required:true},{name:'observacao',kind:'value',column:{name:'observacao',type:'string',nullable:true},required:false,default:{parameter:'exposicao',property:'titulo'}}],
  rules:[{kind:'createObject',typeId:'emprestimo',primaryKey:staticText('EMP-1'),properties:{solicitado_por:{user:'id'}},links:[{relation:'itens',target:'itens'}]},{kind:'modifyObject',target:'itens',properties:{status:staticText('Emprestado')}},{kind:'createLink',source:'exposicao',target:'itens',relation:'itens'},{kind:'deleteLink',source:'exposicao',target:'itens',relation:'itens'},{kind:'deleteObject',target:'itens'}],
  submissionCriteria:[{condition:{operator:'all',conditions:[{left:{user:'groups'},operator:'includes',right:staticText('Acervo')},{operator:'none',conditions:[{left:{parameter:'exposicao',property:'titulo'},operator:'is',right:staticText('Fechada')}]}]},failureMessage:'Só a equipe do Acervo registra.'}],
  separationOfDuties:true,proposalTtlSeconds:1800,approvalTtlSeconds:600,timeoutSeconds:30,
};
test('DAT-108 public contract: all five ordered rules, references, defaults and criteria',()=>{
  const body=rulesDefinitionBody(complete);
  assert.ok(check('RulesActionDefinitionRequest')(body),JSON.stringify(check('RulesActionDefinitionRequest').errors));
  assert.ok(check('ActionDefinitionRequest')(body));
  const types=[{id:'exposicao',properties:[{name:'titulo',type:'string'}]}];
  assert.equal(definitionError(complete,types),'');
  const invalid=structuredClone(complete);invalid.rules.unshift({kind:'deleteObject',target:'itens'});
  assert.match(definitionError(invalid,types),/Invalid order/);
});
test('DAT-108 batch is one body and preserves the read revisions; defaults resolve on the server',()=>{
  const def={...complete,ref:ref('action','registrar_emprestimo','v1')};
  const item={ref:{...objectRef,typeId:'item',objectId:'item:1',resource:ref('object','item:1','r4')}},exposicao={ref:{...objectRef,typeId:'exposicao',objectId:'exposicao:1',resource:ref('object','exposicao:1','r4')}};
  const values={itens:[item],exposicao,observacao:''};
  const made=rulesProposalBody(def,[values,values]);
  assert.ok(check('ActionProposalRequest')(made.body),JSON.stringify(check('ActionProposalRequest').errors));
  assert.equal(made.body.inputs.length,2);assert.equal(made.body.readSet.length,2);
  assert.deepEqual(made.body.input,{});assert.equal(made.body.inputs[0].itens.objects[0].revision,4);
  assert.ok(!('observacao' in made.body.inputs[0]));
  assert.match(rulesProposalBody(def,Array(101).fill(values)).error,/100/);
  assert.match(rulesProposalBody(def,[{...values,itens:[{ref:{...item.ref,typeId:'other'}}]}]).error,/reload/);
});
test('negative group membership is refused through nested groups and either operand',()=>{
  const c={operator:'none',conditions:[{operator:'any',conditions:[{left:staticText('Acervo'),operator:'is included in',right:{user:'groups'}}]}]};
  assert.match(conditionError(c),/Negative/);
  assert.match(conditionError({left:{user:'groups'},operator:'each is not',right:staticText('Acervo')}),/positive/);
});
test('only authorized submission-criterion messages are shown; 404 never leaks server text',()=>{
  const serverMessage='Há item já emprestado ou em estado crítico.';
  assert.equal(proposalError({status:422,details:[{field:'submissionCriteria'}],serverMessage}),serverMessage);
  assert.equal(proposalError({status:404,details:[{field:'submissionCriteria'}],serverMessage}),'This action or its objects are not available to you.');
  assert.match(proposalError({status:400,details:[{field:'condition',reason:'invalid'}],serverMessage:'private payload'}),/Check condition/);
  assert.equal(proposalError({status:403,details:[{field:'private_parameter',reason:'required'}]}),'This action or its objects are not available to you.');
  const deniedArgument=proposalError({status:404,details:[{field:'arguments.loan',reason:'denied'}],serverMessage:'private-object-marker'});
  assert.match(deniedArgument,/object selected for loan/);assert.ok(!deniedArgument.includes('private-object-marker'));
  const requirements=actionReadRequirements(complete);
  assert.equal(readableActionRecord(requirements,'itens',{properties:{id:'1'}}),false);
  assert.equal(readableActionRecord(requirements,'itens',{properties:{status:'Disponível'}}),true);
  assert.equal(readableActionRecord(requirements,'exposicao',{properties:{}}),false);
});

test('Clear value is explicit null; blank continues omission and mandatory field refusal',()=>{
 const nil={type:'null',value:null};assert.deepEqual(typedValue({type:'string',nullable:true},nil).value,nil);assert.ok(typedValue({type:'string',nullable:false},nil).error);
 const made=proposalBody(definition,'target',objectRef,{priority:'High',due:nil},'UTC');assert.deepEqual(made.body.input.due,nil);
 assert.equal('due' in proposalBody(definition,'target',objectRef,{priority:'High',due:''},'UTC').body.input,false);
});

test('Rules separates mandatory nullable presence and null omission',()=>{
 const parameter={name:'note',kind:'value',column:{name:'note',type:'string',nullable:true},required:true},def={ref:ref('action','clear_note','v1'),parameters:[parameter]},nil={type:'null',value:null};
 assert.deepEqual(rulesProposalBody(def,[{note:nil}]).body.inputs[0].note,nil);assert.match(rulesProposalBody(def,[{note:''}]).error,/Required/);
 parameter.required=false;parameter.column.nullable=false;assert.ok(!('note' in rulesProposalBody(def,[{}]).body.inputs[0]));assert.match(rulesProposalBody(def,[{note:nil}]).error,/Required/);
});

// DAT-245 (pilot validation): approve applies, server executions and source properties editable by Action.
import {executionRow, executionsPath, proposalRow} from '../src/services/actions-api.js';
import {actionWritableProperties} from '../src/services/action-rules.js';
import {monthlyCounts, usageWindow} from '../src/services/type-usage.js';
const fixtures = JSON.parse(readFileSync(new URL('../../contracts/fixtures/valid.json', import.meta.url), 'utf8'));
test('approve asks apply (like Approvals box); reject no', () => {
  assert.equal(approvalBody(proposal, 'approve').apply, true);
  assert.equal('apply' in approvalBody(proposal, 'reject'), false);
});
test('execution history shows the proposer, approver and before and after values', () => {
  const raw = fixtures.ActionExecution;
  assert.ok(check('ActionExecution')(raw), JSON.stringify(check('ActionExecution').errors));
  const row = executionRow(raw);
  assert.deepEqual([row.proposal, row.definition, row.proposedBy, row.proposerSubjectId, row.approverSubjectId, row.appliedAt], ['prop-1', 'registrar_emprestimo', 'person', 'user-1', 'user-2', raw.appliedAt]);
  assert.deepEqual(row.changes[0], {kind: 'modifyObject', typeId: 'order', objectId: 'order:PED-1', property: 'status', relation: null, targetId: null, before: 'Aberto', after: 'Emprestado', beforeRecorded: true});
  assert.equal(executionRow({...raw, changes: [{...raw.changes[0], beforeRecorded: false, before: null}]}).changes[0].before, undefined);
  assert.equal(executionsPath({object: 'order:PED-1', since: '2026-06-01T00:00:00.000Z', limit: 20}), '/v1/action-invocations?limit=20&object=order%3APED-1&since=2026-06-01T00%3A00%3A00.000Z');
  assert.equal(executionsPath({action: 'a', cursor: 'c'}), '/v1/action-invocations?limit=100&cursor=c&action=a');
});
test('proposal brings who originated it and when (same source of Approvals box)', () => {
  const row = proposalRow({ref: ref('action-proposal', 'p', 'r1'), definition: ref('action', 'a', 'v1'), state: 'preview', proposedBy: 'human', proposerSubjectId: 'user-1', createdAt: '2026-11-02T10:00:00.000Z', expiresAt: '2026-11-02T10:30:00.000Z', readSet: [], effects: []});
  assert.deepEqual([row.proposerSubjectId, row.createdAt], ['user-1', '2026-11-02T10:00:00.000Z']);
});
test('rule can write origin (out key, FK of projected link and media) and operational; derivative never', () => {
  const type = {identifier: 'id', relations: [{name: 'cliente', sourceProperty: 'customerId', backing: null}, {name: 'pares', backing: {kind: 'dataset'}}], properties: [
    {name: 'id', owner: 'source', column: {name: 'id', type: 'string'}}, {name: 'status', owner: 'source', column: {name: 'status', type: 'string'}},
    {name: 'customerId', owner: 'source', column: {name: 'customerId', type: 'string'}}, {name: 'foto', owner: 'source', column: {name: 'foto', type: 'media'}},
    {name: 'nota', owner: 'operational', column: {name: 'nota', type: 'string'}}, {name: 'atraso', owner: 'derived', column: {name: 'atraso', type: 'integer'}}]};
  assert.deepEqual(actionWritableProperties(type).map(p => p.name), ['status', 'nota']);
  assert.deepEqual(actionWritableProperties(null), []);
});
test('Use counts executions per month in the last 6 months', () => {
  const window = usageWindow(new Date(2026, 10, 15));
  assert.deepEqual(window.months, [5, 6, 7, 8, 9, 10]);
  const at = (m, d) => new Date(2026, m, d, 12).toISOString();
  assert.deepEqual(monthlyCounts([{appliedAt: at(10, 2)}, {appliedAt: at(10, 3)}, {appliedAt: at(5, 1)}, {appliedAt: at(4, 30)}], window), [1, 0, 0, 0, 0, 2]);
});

import {actionApiName, parameterApiName} from '../src/services/action-labels.js';
import {LIMITS} from '../src/services/actions-bodies.js';
import {money, formatted, dtFull} from '../src/pages/dx-kit.js';
test('Pilot validation: Action display name and parameters go in the body; API name exits the display name', () => {
  const draft = {...structuredClone(complete), displayName: '  Registrar empréstimo ', parameters: complete.parameters.map((p, i) => i ? p : {...p, displayName: 'Itens do acervo'})};
  const body = rulesDefinitionBody(draft);
  assert.equal(body.displayName, 'Registrar empréstimo');
  assert.equal(body.parameters[0].displayName, 'Itens do acervo');
  assert.ok(check('RulesActionDefinitionRequest')(body), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  assert.equal(rulesDefinitionBody({...draft, displayName: '   '}).displayName, undefined);
  assert.equal(check('RulesActionDefinitionRequest')({...body, displayName: 'x'.repeat(257)}), false);
  assert.equal(actionApiName('Registrar empréstimo'), 'registrar-emprestimo');
  assert.equal(parameterApiName('Data de saída'), 'dataDeSaida');
  assert.match(actionApiName('2º Empréstimo / Saída'), /^[a-z][a-z0-9-]*$/);
  assert.match(parameterApiName('1 Observação'), /^[A-Za-z][A-Za-z0-9_]*$/);
});
test('pilot validation: longer timeframes (proposed up to 30 days, approval up to 7) and 7 days standard for the proposal', () => {
  assert.deepEqual([LIMITS.proposalTtl.def, LIMITS.proposalTtl.max, LIMITS.approvalTtl.max], [604800, 2592000, 604800]);
  const ok = rulesDefinitionBody({...complete, proposalTtlSeconds: LIMITS.proposalTtl.max, approvalTtlSeconds: LIMITS.approvalTtl.max});
  assert.ok(check('RulesActionDefinitionRequest')(ok), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  for (const over of [{proposalTtlSeconds: LIMITS.proposalTtl.max + 1}, {approvalTtlSeconds: LIMITS.approvalTtl.max + 1}]) assert.equal(check('RulesActionDefinitionRequest')(rulesDefinitionBody({...complete, ...over})), false);
});
test('Pilot validation: date with year and currency of ownership (no currency guessed)', () => {
  assert.equal(dtFull('1920-01-15'), 'Jan 15, 1920');
  assert.equal(formatted({name: 'valor_seguro'}, '15000'), null, 'no format defined, no currency');
  assert.match(formatted({valueFormatting: {kind: 'currency', currencyCode: 'BRL', notation: 'standard'}}, '15000'), /R\$\s?15,000\.00/);
  assert.equal(money({currencyCode: 'BRL', notation: 'standard'}, '12345678901234567.25'), 'R$12,345,678,901,234,567.25');
});
test('Pilot validation: list of options of the parameter goes in the definition and the proposal takes the exact value chosen', async () => {
  const {optionText, optionIndex, optionValue, sameOption, OPTION_TYPES} = await import('../src/services/action-rules.js');
  const at = {type: 'timestamp', value: '2026-11-02T13:00:00.000Z', timezone: 'America/Sao_Paulo'};
  const estado = {name: 'estado', kind: 'value', column: {name: 'estado', type: 'string', nullable: false}, required: true, allowedValues: [{type: 'string', value: 'Bom'}, {type: 'string', value: 'Regular'}]};
  const saida = {name: 'saida', kind: 'value', column: {name: 'saida', type: 'timestamp', timezone: 'UTC', nullable: true}, required: false, allowedValues: [at]};
  const draft = {...structuredClone(complete), parameters: [...structuredClone(complete.parameters), estado, saida]};
  const body = rulesDefinitionBody(draft);
  assert.deepEqual(body.parameters.find(p => p.name === 'estado').allowedValues, estado.allowedValues);
  assert.ok(check('RulesActionDefinitionRequest')(body), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  assert.equal(check('RulesActionDefinitionRequest')({...body, parameters: [{...estado, allowedValues: []}]}), false, 'an empty list is not a list');
  assert.equal(check('RulesActionDefinitionRequest')({...body, parameters: [{name: 'itens', kind: 'objectList', typeId: 'item', required: true, allowedValues: estado.allowedValues}]}), false, 'object parameters have no options');
  assert.deepEqual(OPTION_TYPES, ['string', 'integer', 'decimal', 'date', 'timestamp']);
  assert.equal(optionText(at), at.value);
  assert.equal(optionIndex(estado, {type: 'string', value: 'Regular'}), '1');
  assert.equal(optionIndex(estado, 'Bom'), '0');
  assert.equal(optionIndex(estado, {type: 'string', value: 'Ruim'}), '');
  assert.equal(optionValue(estado, ''), undefined);
  assert.ok(sameOption(optionValue(saida, '0'), at));
  assert.equal(sameOption({...at, timezone: 'UTC'}, at), false, 'another time zone is another value');
  // The proposal takes the value of the definition as it is (included fuse), not a text reinterpreted in the spindle of the filler.
  const def = {...draft, ref: ref('action', 'registrar_emprestimo', 'v2')};
  const item = {ref: {typeId: 'item', objectId: 'item:1', revision: 4, resource: ref('object', 'item:1', 'r4')}}, exposicao = {ref: {typeId: 'exposicao', objectId: 'exposicao:1', revision: 4, resource: ref('object', 'exposicao:1', 'r4')}};
  const made = rulesProposalBody(def, [{itens: [item], exposicao, observacao: '', estado: optionValue(estado, '1'), saida: optionValue(saida, '0')}], 'Europe/Lisbon');
  assert.ok(!made.error, made.error);
  assert.deepEqual(made.body.inputs[0].estado, {type: 'string', value: 'Regular'});
  assert.deepEqual(made.body.inputs[0].saida, at);
  assert.match(rulesProposalBody(def, [{itens: [item], exposicao, estado: optionValue(estado, '')}]).error, /estado: Required/);
});

test('Pilot validation: "Show when" goes in the definition; the form hides the field and the proposal does not send or require it', async () => {
  const {visibleParameters, visibilityControls, sameValue, visibilityText} = await import('../src/services/action-rules.js');
  const situacao = {name: 'situacao', displayName: 'Situação', kind: 'value', column: {name: 'situacao', type: 'string', nullable: false}, required: true, allowedValues: [{type: 'string', value: 'Bom'}, {type: 'string', value: 'Danificado'}], default: {static: {type: 'string', value: 'Bom'}}};
  const dano = {name: 'dano', kind: 'value', column: {name: 'dano', type: 'string', nullable: false}, required: true, visibleWhen: {parameter: 'situacao', operator: 'is', value: {type: 'string', value: 'Danificado'}}};
  const laudo = {name: 'laudo', kind: 'object', typeId: 'laudo', required: true, visibleWhen: {parameter: 'situacao', operator: 'is not', value: {type: 'string', value: 'Bom'}}};
  const draft = {...structuredClone(complete), parameters: [...structuredClone(complete.parameters), situacao, dano, laudo]};
  const body = rulesDefinitionBody(draft);
  assert.deepEqual(body.parameters.find(p => p.name === 'dano').visibleWhen, dano.visibleWhen);
  assert.ok(check('RulesActionDefinitionRequest')(body), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  assert.equal(check('RulesActionDefinitionRequest')({...body, parameters: [situacao, {...dano, visibleWhen: {...dano.visibleWhen, operator: 'includes'}}]}), false, 'only is / is not');
  const types = [{id: 'exposicao', properties: [{name: 'titulo', type: 'string'}]}];
  assert.equal(definitionError(draft, types), '');
  assert.match(definitionError({...draft, parameters: [...complete.parameters, dano, situacao]}, types), /Show when/, 'the controlling parameter comes before');
  assert.match(definitionError({...draft, parameters: [...complete.parameters, situacao, {...dano, visibleWhen: {...dano.visibleWhen, value: {type: 'string', value: 'Perdido'}}}]}, types), /Show when/, 'one of the options');
  assert.deepEqual(visibilityControls(draft.parameters, draft.parameters.length).map(p => p.name), ['situacao', 'dano'], 'observacao (default from an object property) and object parameters cannot control');
  assert.equal(visibilityText(dano, draft.parameters), 'Situação is Danificado');
  assert.deepEqual([...visibleParameters(draft, {})], ['itens', 'exposicao', 'observacao', 'situacao'], 'the fixed default decides when the field is empty');
  assert.deepEqual([...visibleParameters(draft, {situacao: {type: 'string', value: 'Danificado'}})].slice(-3), ['situacao', 'dano', 'laudo']);
  assert.ok(sameValue({type: 'decimal', value: '1.50'}, {type: 'decimal', value: '1.5'}));
  assert.ok(sameValue({type: 'timestamp', value: '2026-11-02T13:00:00Z'}, {type: 'timestamp', value: '2026-11-02T10:00:00-03:00'}));
  assert.equal(sameValue({type: 'integer', value: '1'}, {type: 'decimal', value: '1'}), false, 'same type, as the server');
  const def = {...draft, ref: ref('action', 'registrar_emprestimo', 'v3')};
  const item = {ref: {typeId: 'item', objectId: 'item:1', revision: 4, resource: ref('object', 'item:1', 'r4')}}, exposicao = {ref: {typeId: 'exposicao', objectId: 'exposicao:1', revision: 4, resource: ref('object', 'exposicao:1', 'r4')}};
  const report = {ref: {typeId: 'laudo', objectId: 'laudo:1', revision: 2, resource: ref('object', 'laudo:1', 'r2')}};
  const hidden = rulesProposalBody(def, [{itens: [item], exposicao, dano: 'riscado', laudo: report}]);
  assert.ok(!hidden.error, hidden.error);
  assert.equal('dano' in hidden.body.inputs[0], false, 'a hidden field is not sent');
  assert.equal('laudo' in hidden.body.inputs[0], false);
  assert.deepEqual(hidden.body.readSet.map(r => r.objectId), ['item:1', 'exposicao:1'], 'a hidden object is not read');
  assert.match(rulesProposalBody(def, [{itens: [item], exposicao, situacao: {type: 'string', value: 'Danificado'}}]).error, /dano: Required/, 'visible again, required again');
  const shown = rulesProposalBody(def, [{itens: [item], exposicao, situacao: {type: 'string', value: 'Danificado'}, dano: 'riscado', laudo: report}]);
  assert.ok(!shown.error, shown.error);
  assert.deepEqual(shown.body.inputs[0].dano, {type: 'string', value: 'riscado'});
  assert.equal(shown.body.inputs[0].laudo.object.objectId, 'laudo:1');
});

// Actions on interfaces (like in Palantir Foundry): an interface parameter accepts objects of all types that implement it.
import {parameterTypes, selectionParameters, isInterfaceParameter} from '../src/services/action-rules.js';
import {writtenTypes, realState} from '../src/services/dx-real.js';
import {executionChanges} from '../src/pages/action-preview.js';
const acervo = {name: 'itens', displayName: 'Itens do acervo', kind: 'objectList', interfaceId: 'itemAcervo', interfaceVersion: 'v1', required: true};
const implementing = (id, properties) => ({id, displayName: id === 'livro' ? 'Livro' : 'Obra', properties: Object.keys(properties).map(name => ({name, type: 'string'})), interfaceImplementations: [{interface: ref('interface', 'itemAcervo', 'v1'), properties}]});
const livro = implementing('livro', {codigo: 'isbn', situacao: 'estado'}), obra = implementing('obra', {codigo: 'tombo', situacao: 'status'});
const face = {ref: ref('interface', 'itemAcervo', 'v1'), properties: [{column: {name: 'codigo', type: 'string', nullable: false}, required: true}, {column: {name: 'situacao', type: 'string', nullable: true}, required: false}]};
const onInterface = {actionId: 'emprestar-itens', displayName: 'Emprestar itens', parameters: [acervo], rules: [{kind: 'modifyObject', target: 'itens', properties: {situacao: staticText('Emprestado')}}],
  submissionCriteria: [{condition: {left: {parameter: 'itens', property: 'codigo'}, operator: 'each is not', right: staticText('RARO-1')}, failureMessage: 'Item raro não sai.'}], separationOfDuties: true, proposalTtlSeconds: 1800, approvalTtlSeconds: 600, timeoutSeconds: 30};
test('Actions on interfaces: definition body with interface parameter (fixed version) follows contract', () => {
  const body = rulesDefinitionBody(onInterface);
  assert.ok(check('RulesActionDefinitionRequest')(body), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  assert.deepEqual(body.parameters[0], acervo);
  assert.equal(check('RulesActionDefinitionRequest')({...body, parameters: [{...acervo, interfaceVersion: '1'}]}), false, 'fixed version is vN');
  assert.equal(check('RulesActionDefinitionRequest')({...body, parameters: [{...acervo, typeId: 'livro'}]}), false, 'type or interface, never both');
  assert.ok(isInterfaceParameter(acervo));
  assert.equal(definitionError(onInterface, [livro, obra], [face]), '');
  assert.equal(definitionError(onInterface, [livro, obra]), '', 'without the interface read, the server checks properties when publishing');
});
test('Actions on interfaces: the screen refuses property outside the interface, link rule and Function', () => {
  const outside = {...onInterface, rules: [{kind: 'modifyObject', target: 'itens', properties: {estado: staticText('x')}}]};
  assert.match(definitionError(outside, [livro, obra], [face]), /properties of the interface/);
  const linked = {...onInterface, parameters: [acervo, {name: 'mostra', kind: 'object', typeId: 'exposicao', required: true}], rules: [{kind: 'createLink', source: 'mostra', target: 'itens', relation: 'itens'}]};
  assert.match(definitionError(linked, [livro, obra, {id: 'exposicao', properties: []}], [face]), /Link rules cannot use an interface parameter/);
  const computed = {...onInterface, rules: [...onInterface.rules, {kind: 'function', functionId: 'f', version: '1.0.0', arguments: {}}]};
  assert.match(definitionError(computed, [livro, obra], [face]), /Functions/);
  const wrongCriterion = {...onInterface, submissionCriteria: [{condition: {left: {parameter: 'itens', property: 'isbn'}, operator: 'each is not', right: staticText('x')}, failureMessage: 'x'}]};
  assert.match(definitionError(wrongCriterion, [livro, obra], [face]), /readable object property/);
});
test('Actions on interfaces: Accepted types come from the definition (affectedTypes) and implementations that the person reads', () => {
  const definition = {parameters: [acervo, {name: 'mostra', kind: 'object', typeId: 'exposicao'}], affectedTypes: ['livro', 'obra', 'exposicao']};
  assert.deepEqual(parameterTypes(acervo, definition, [livro, obra, {id: 'exposicao'}]), ['livro', 'obra']);
  assert.deepEqual(parameterTypes(acervo, definition, [{id: 'livro'}]), ['livro', 'obra', 'exposicao'], 'without reading the interface, is worth the definition list; the server checks each object');
  assert.deepEqual(parameterTypes(definition.parameters[1], definition), ['exposicao']);
  assert.deepEqual(selectionParameters(definition, 'obra', [livro, obra]).map(p => p.name), ['itens']);
  assert.deepEqual(selectionParameters(definition, 'exposicao', [livro, obra]).map(p => p.name), ['mostra']);
});
test('Actions on interfaces: a proposal takes objects of two types in the same parameter; type outside the interface is rejected', () => {
  const def = {...onInterface, ref: ref('action', 'emprestar-itens', 'v1'), affectedTypes: ['livro', 'obra']};
  const record = (typeId, id) => ({ref: {...objectRef, typeId, objectId: id, resource: ref('object', id, 'r2')}});
  const made = rulesProposalBody(def, [{itens: [record('livro', 'livro:1'), record('obra', 'obra:7')]}]);
  assert.ok(check('ActionProposalRequest')(made.body), JSON.stringify(check('ActionProposalRequest').errors));
  assert.deepEqual(made.body.inputs[0].itens.objects.map(o => o.typeId), ['livro', 'obra']);
  assert.deepEqual(made.body.readSet.map(o => o.objectId), ['livro:1', 'obra:7']);
  assert.match(rulesProposalBody(def, [{itens: [record('fornecedor', 'fornecedor:1')]}]).error, /reload/);
});
test('Actions on interfaces: Action writes on each type it implements; Log shows the concrete type and title', () => {
  realState.types = [livro, obra];
  try {
    assert.deepEqual(writtenTypes([acervo], onInterface.rules, ['livro', 'obra']), ['livro', 'obra']);
    const html = executionChanges([{kind: 'modifyObject', typeId: 'livro', objectId: 'livro:1', property: 'estado', before: 'Livre', after: 'Emprestado', beforeRecorded: true}, {kind: 'modifyObject', typeId: 'obra', objectId: 'obra:7', property: 'status', before: null, after: 'Emprestado', beforeRecorded: false}], {'livro:1': 'Dom Casmurro', 'obra:7': 'Abaporu'});
    for (const text of ['Dom Casmurro', 'Livro', 'Abaporu', 'Obra']) assert.ok(html.includes(text), text);
  } finally { realState.types = []; }
});

// Pilot validation (test 2): technical texts that remained on Actions screens and the track.
import {ruleLabel, sourceLabel, relationLabel, valueText} from '../src/services/action-labels.js';
import {actionPreview} from '../src/pages/action-preview.js';
import {typeToDx} from '../src/services/dx-real.js';
import {formatCurrency, setLocale} from '../src/core/i18n.js';
const fotografia = {id: 'Fotografia', displayName: 'Fotografia', identifier: 'numero_registro', raw: {},
  properties: [
    {name: 'numero_registro', displayName: 'Número de registro', type: 'string', owner: 'source', column: {name: 'numero_registro', type: 'string'}},
    {name: 'status', displayName: 'Status', type: 'string', owner: 'source', column: {name: 'status', type: 'string'}},
    {name: 'unidade_retratada', displayName: 'Unidade retratada', type: 'string', owner: 'source', column: {name: 'unidade_retratada', type: 'string'}},
    {name: 'emprestimo_saida', displayName: 'Data de saída', type: 'date', owner: 'operational', column: {name: 'emprestimo_saida', type: 'date'}},
    {name: 'emprestimo_seguro', displayName: 'Valor do seguro', type: 'decimal', owner: 'operational', column: {name: 'emprestimo_seguro', type: 'decimal'}, valueFormatting: {kind: 'currency', currencyCode: 'BRL', notation: 'standard'}},
  ],
  relations: [{name: 'fotografia_unidade_retratada', target: 'Unidade', sourceProperty: 'unidade_retratada', displayName: 'Unidade retratada', inverseDisplayName: 'Fotografias que retratam'},
    {name: 'emprestimo_origem', target: 'Unidade', backing: null, displayName: 'Origem do empréstimo', inverseDisplayName: 'Fotografias emprestadas (origem)'}]};
const unidade = {id: 'Unidade', displayName: 'Unidade', identifier: 'codigo', properties: [{name: 'codigo', type: 'string', owner: 'source', column: {name: 'codigo', type: 'string'}}], relations: []};
const emprestimo = [{name: 'target', displayName: 'Fotografias', kind: 'objectList', typeId: 'Fotografia', required: true}, {name: 'origem', displayName: 'Unidade de origem', kind: 'object', typeId: 'Unidade', required: true}, {name: 'data_saida', displayName: 'Data de saída', kind: 'value', column: {name: 'data_saida', type: 'date', nullable: false}, required: true}];
test('test 2: rule, value source and link by display name (aba Rules, Overview and Actions list)', () => {
  realState.types = [fotografia, unidade];
  try {
    assert.equal(ruleLabel({kind: 'createLink', source: 'target', target: 'origem', relation: 'emprestimo_origem'}, emprestimo), 'Create link(s) Fotografia › Origem do empréstimo');
    assert.equal(ruleLabel({kind: 'modifyObject', target: 'target', properties: {}}, emprestimo), 'Modify object(s) Fotografia');
    assert.equal(sourceLabel({parameter: 'data_saida'}, emprestimo), 'Parameter Data de saída');
    assert.equal(sourceLabel({parameter: 'target', property: 'emprestimo_seguro'}, emprestimo), 'Parameter Fotografias › Valor do seguro');
    assert.equal(relationLabel('Fotografia', 'emprestimo_origem'), 'Origem do empréstimo');
    assert.equal(relationLabel('Fotografia', 'emprestimo_origem', true), 'Fotografias emprestadas (origem)', 'destination visa, the inverse name');
    assert.equal(relationLabel('Fotografia', 'sem_nome'), 'sem_nome', 'no display name, API name');
    assert.equal(definitionToDx({id: 'registrar_emprestimo', displayName: 'Registrar empréstimo', parameters: emprestimo, rules: [{kind: 'modifyObject', target: 'target', properties: {}}, {kind: 'createLink', source: 'target', target: 'origem', relation: 'emprestimo_origem'}], affectedTypes: ['Fotografia']}).rule, 'Modify object(s) Fotografia + Create link(s) Fotografia › Origem do empréstimo');
  } finally { realState.types = []; }
});
test('test 2: value with the currency of the property in the language of the interface (en-US today; pt-BR when the language exists)', () => {
  realState.types = [fotografia];
  try {
    assert.equal(valueText('Fotografia', 'emprestimo_seguro', '18000.00'), 'R$18,000.00');
    assert.equal(valueText('Fotografia', 'emprestimo_seguro', null), null, 'empty remains empty');
    assert.equal(valueText('Fotografia', 'emprestimo_saida', '2027-01-10'), '2027-01-10', 'without formatting, the value as it came');
    setLocale('pt-BR');
    assert.equal(formatCurrency('18000.00', {currencyCode: 'BRL'}).replace(/\s/g, ' '), 'R$ 18.000,00', 'the same location as dates and numbers');
  } finally { setLocale('en'); realState.types = []; }
});
import {definitionToDx} from '../src/services/dx-real.js';
test('test 2: pre-test and log show the link by display name, other object by title and value with currency', () => {
  realState.types = [fotografia, unidade];
  try {
    const titles = {'Fotografia:FES-FOT-0002': 'Fotografia da casa de máquinas', 'Unidade:UN-JUN': 'Unidade Jundiaí'};
    const log = executionChanges([
      {kind: 'modifyObject', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'emprestimo_seguro', before: '15000.00', after: '18000.00', beforeRecorded: true},
      {kind: 'modifyObject', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', property: 'emprestimo_saida', before: null, after: '2027-01-10', beforeRecorded: true},
      {kind: 'createLink', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', relation: 'emprestimo_origem', targetId: 'Unidade:UN-JUN'},
      {kind: 'createLink', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', relation: 'emprestimo_origem', targetId: 'Unidade:UN-SP'},
    ], titles);
    for (const text of ['R$15,000.00', 'R$18,000.00', 'No value', 'Origem do empréstimo', 'Unidade Jundiaí', 'Unidade · UN-SP']) assert.ok(log.includes(text), text);
    for (const text of ['emprestimo_origem', 'Unidade:UN-JUN', '>null<']) assert.ok(!log.includes(text), 'técnico: ' + text);
    const preview = actionPreview({edits: [
      {kind: 'modifyObject', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', properties: {emprestimo_seguro: {type: 'decimal', value: '18000.00'}}},
      {kind: 'createLink', typeId: 'Fotografia', objectId: 'Fotografia:FES-FOT-0002', relation: 'emprestimo_origem', targetId: 'Unidade:UN-JUN'},
    ]}, {'Fotografia:FES-FOT-0002': {emprestimo_seguro: null}}, titles);
    for (const text of ['R$18,000.00', 'No value', 'Origem do empréstimo', 'Unidade Jundiaí']) assert.ok(preview.includes(text), text);
    assert.ok(!preview.includes('emprestimo_origem') && !preview.includes('>null<'), 'prior without technical name');
    // Edit sends everything: the equal value exits the table and is said in a row; without the value of before, or if nothing changes, the line stays.
    const id = 'Fotografia:FES-FOT-0002', edit = {kind: 'modifyObject', typeId: 'Fotografia', objectId: id, properties: {emprestimo_seguro: {type: 'decimal', value: '18000.00'}, emprestimo_saida: {type: 'null', value: null}}};
    const lines = html => html.split('class="dx-tr"').length - 1;
    const partial = actionPreview({edits: [edit]}, {[id]: {emprestimo_seguro: '15000.00', emprestimo_saida: null}}, titles);
    assert.equal(lines(partial), 1); assert.match(partial, /Not changed: [^<]+<\/p>/);
    assert.equal(lines(actionPreview({edits: [edit]}, {}, titles)), 2);
    assert.equal(lines(actionPreview({edits: [edit]}, {[id]: {emprestimo_seguro: '18000.00', emprestimo_saida: null}}, titles)), 2);
    const applied = executionChanges([{kind: 'modifyObject', typeId: 'Fotografia', objectId: id, property: 'emprestimo_seguro', before: '1.00', after: '2.00', beforeRecorded: true}, {kind: 'modifyObject', typeId: 'Fotografia', objectId: id, property: 'emprestimo_saida', before: null, after: null, beforeRecorded: true}], titles);
    assert.equal(lines(applied), 1); assert.match(applied, /Not changed: /);
  } finally { realState.types = []; }
});
test('test 2: "Users can edit through actions" comes from the server rule (editable origin, key and FK not; Capabilities shut down)', () => {
  const editable = t => Object.fromEntries(typeToDx(t).props.map(p => [p.key, `${p.editable}:${p.editNote}`]));
  assert.deepEqual(editable(fotografia), {numero_registro: 'false:key', status: 'true:source', unidade_retratada: 'false:link', emprestimo_saida: 'true:operational', emprestimo_seguro: 'true:operational'});
  assert.deepEqual(Object.values(editable({...fotografia, raw: {editsEnabled: false}})), Array(5).fill('false:edits'));
  assert.deepEqual(Object.values(editable({...fotografia, raw: {actionsEnabled: false}})), Array(5).fill('false:actions'));
});

// DAT-248 (Action editor): Form sections, writeback and online editing go in the definition by contract; the screen checks in action-form-probe.mjs.
import {spawnSync} from 'node:child_process';
import {formGroups, sectionOpens, inlineEditing, writebackTypes} from '../src/services/action-rules.js';
import {definitionRow, locationRow} from '../src/services/actions-api.js';
const inlineDraft = () => ({actionId: 'remarcar', displayName: 'Remarcar entrega', parameters: [{name: 'entrega', kind: 'object', typeId: 'entrega', required: true}, {name: 'novaData', kind: 'value', column: {name: 'novaData', type: 'date', nullable: false}, required: true}, {name: 'motivo', kind: 'value', column: {name: 'motivo', type: 'string', nullable: true}, required: false}],
  rules: [{kind: 'modifyObject', target: 'entrega', properties: {data_operacional: {parameter: 'novaData'}}}], submissionCriteria: [], separationOfDuties: false, proposalTtlSeconds: 1800, approvalTtlSeconds: 600, timeoutSeconds: 30,
  sections: [{id: 'quando', displayName: 'Quando', description: 'Nova data.', parameters: ['novaData']}, {id: 'porque', displayName: 'Por quê', collapsed: true, parameters: ['motivo']}], writeback: true, inlineEdits: true});
const entregaType = [{id: 'entrega', properties: [{name: 'codigo', type: 'string', owner: 'source'}, {name: 'data_operacional', type: 'date', owner: 'operational'}], identifierProperty: 'codigo'}];
test('DAT-248: sections, writeback and online editing follow the definition contract and return in reading', () => {
  const body = rulesDefinitionBody(inlineDraft());
  assert.deepEqual([body.sections.map(s => s.id), body.writeback, body.inlineEdits], [['quando', 'porque'], true, true]);
  assert.ok(check('RulesActionDefinitionRequest')(body), JSON.stringify(check('RulesActionDefinitionRequest').errors));
  const plain = rulesDefinitionBody({...inlineDraft(), sections: [], writeback: false, inlineEdits: false});
  assert.equal(['sections', 'writeback', 'inlineEdits'].some(k => k in plain), false, 'off stays out of the body');
  assert.equal(check('RulesActionDefinitionRequest')({...body, sections: [{id: 'x', displayName: '', parameters: []}]}), false, 'a section needs a title');
  const read = definitionRow({ref: ref('action', 'remarcar', 'v1'), input: {parameters: body.parameters}, rules: body.rules, sections: body.sections, writeback: true, inlineEdits: true});
  assert.deepEqual([read.sections, read.writeback, read.inlineEdits], [body.sections, true, true]);
  assert.deepEqual(definitionRow({ref: ref('action', 'velha', 'v1')}).sections, [], 'older definitions have no sections');
  assert.ok(check('ActionLocationRequest')({parent: ref('folder', 'f1', 'r1')}));
  assert.ok(check('ActionLocation')({folder: ref('folder', 'f1', 'r1'), path: '/Users/a@b.co/Acervo'}));
  assert.deepEqual(locationRow({folder: null, path: null}), {folder: null, path: null});
});
test('DAT-248: The screen gives sections, online editing and writeback before publishing (the server checks again)', () => {
  const d = inlineDraft();
  assert.equal(definitionError(d, entregaType), '');
  const [loose, quando, porque] = formGroups(d);
  assert.deepEqual([loose.parameters.map(p => p.name), quando.parameters.map(p => p.name), porque.parameters.map(p => p.name)], [['entrega'], ['novaData'], ['motivo']]);
  assert.deepEqual(formGroups(d, new Set(['entrega', 'novaData']))[2].parameters, [], 'hidden fields leave the section');
  assert.equal(sectionOpens(d.sections[1], porque.parameters), false, 'collapsed without required fields');
  assert.equal(sectionOpens({...d.sections[1]}, [{name: 'x', required: true}]), true, 'a required field without default keeps the section open');
  assert.match(definitionError({...d, sections: [...d.sections, {id: 'dup', displayName: 'Dup', parameters: ['motivo']}]}, entregaType), /Section Dup/);
  assert.match(definitionError({...d, sections: [{id: 'v', displayName: ' ', parameters: []}]}, entregaType), /title/);
  assert.deepEqual(inlineEditing(d), {target: 'entrega', typeId: 'entrega', properties: {data_operacional: 'novaData'}});
  assert.equal(inlineEditing({...d, parameters: [{...d.parameters[0], kind: 'objectList'}, ...d.parameters.slice(1)]}).error, 'Inline editing needs exactly one parameter that takes one object of an object type.');
  assert.equal(inlineEditing({...d, rules: [...d.rules, {kind: 'deleteObject', target: 'entrega'}]}).error, 'Inline editing works with Modify object rules on that object only.');
  assert.equal(inlineEditing({...d, rules: [{kind: 'modifyObject', target: 'entrega', properties: {data_operacional: staticText('2026-12-01')}}]}).error, 'Inline editing needs a property whose new value comes from a value parameter.');
  assert.deepEqual(writebackTypes(d, entregaType), ['entrega']);
  assert.equal(definitionError({...d, inlineEdits: false, rules: [...d.rules, {kind: 'deleteObject', target: 'entrega'}]}, entregaType), 'Writeback works with Modify object rules only. Remove the other rules or turn writeback off.');
});
test('DAT-248: Editor screen (Writeback, Inline editing, + Add section, Choose location) and cell with online editing in Explorer', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./action-form-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
// DAT-270 (ANL-03): Vertex Process tab reads GET /v1/action-process and draws the process without inventing step.
import {processPath} from '../src/services/actions-api.js';
import {processGraph, variantsThrough, durationUnit, PROCESS_START, PROCESS_END} from '../src/services/action-process.js';
test('Vertex Process: path and graph of steps, start, end and variants from the server ActionProcess', () => {
  assert.equal(processPath({type: 'Emprestimo'}), '/v1/action-process?type=Emprestimo');
  assert.equal(processPath({type: 'delivery', since: '2026-06-01T00:00:00.000Z'}), '/v1/action-process?type=delivery&since=2026-06-01T00%3A00%3A00.000Z');
  const raw = fixtures.ActionProcess;
  assert.ok(check('ActionProcess')(raw), JSON.stringify(check('ActionProcess').errors));
  const m = processGraph(raw);
  assert.deepEqual(m.edges.map(e => [e.from, e.to, e.cases, e.avgSeconds]), [[PROCESS_START, 'registrar-emprestimo', 2, null], ['registrar-emprestimo', 'devolver', 1, 86400], ['registrar-emprestimo', PROCESS_END, 1, null], ['devolver', PROCESS_END, 1, null]]);
  assert.deepEqual(m.variants.map(v => [v.names.join(' › '), v.share, v.cases]), [['Registrar empréstimo', 0.5, 1], ['Registrar empréstimo › Devolver', 0.5, 1]]);
  assert.deepEqual(variantsThrough(m.variants, 'devolver').map(v => v.path), [['registrar-emprestimo', 'devolver']]);
  assert.equal(m.more, 0);
  // Repeating the same Action is in the panel, not as an arrow for itself; variants beyond those listed are counted.
  const loop = processGraph({...raw, transitions: [...raw.transitions, {from: 'devolver', to: 'devolver', count: 3, cases: 1, avgSeconds: 10}], variantCount: 5});
  assert.ok(!loop.edges.some(e => e.from === e.to));
  assert.deepEqual([loop.repeats, loop.more], [{devolver: 3}, 3]);
  // No execution: nothing drawn.
  assert.deepEqual(processGraph({...raw, executions: 0, events: 0, cases: 0, firstAt: null, lastAt: null, steps: [], transitions: [], variants: [], variantCount: 0}).edges, []);
  assert.deepEqual([durationUnit(45), durationUnit(600), durationUnit(5400), durationUnit(86400 * 1.5)], [{unit: 'seconds', value: 45}, {unit: 'minutes', value: 10}, {unit: 'hours', value: 1.5}, {unit: 'days', value: 1.5}]);
});
