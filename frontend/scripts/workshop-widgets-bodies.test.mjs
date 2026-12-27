// Focal check (DAT-128): the documents with Metric, Timeline, Map, Form and Agent chat match AppDraftRequest, and the links between widgets are consistent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {emptyDoc, addObjectTable, addFilter, removeWidget, docBody} from '../src/services/workshop-model.js';
import {addMetric, addTimeline, addMap, addForm, addAgentChat, followSelection, unfollow, geoOf, metricText, addFunction, functionMissing, functionInputsKey, functionInputs, NEW_KINDS} from '../src/services/workshop-widgets.js';
import {widgetReadBody, functionRunBody} from '../src/services/apps-bodies.js';
import {stateOf, KIND_LABEL} from '../src/services/workshop-model.js';
import {WW} from '../src/core/workshop-strings.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8')), 'datacube');
const valid = (name, body) => { const f = ajv.getSchema('datacube#/$defs/' + name); assert.ok(f(body), name + ' ' + JSON.stringify(f.errors)); };
const mk = (id, extra = {}) => ({id, displayName: id, ref: {tenantId: 'installation', workspaceId: 'default', kind: 'object-type', id, version: 'v1'}, identifier: 'k', properties: [{name: 'k', type: 'string'}, {name: 'unit', type: 'string'}, {name: 'due', type: 'date'}, {name: 'value', type: 'decimal'}, ...(extra.geo ? [{name: 'latitude', type: 'decimal'}, {name: 'longitude', type: 'decimal'}] : [])]});
const loan = mk('loan'), unit = mk('unit', {geo: true});
const def = {tenantId: 'installation', workspaceId: 'default', kind: 'action', id: 'return-loan', version: 'v1'};

test('every new widget kind and the links validate against AppDraftRequest', () => {
  let doc = addObjectTable(emptyDoc('Loans (example)'), loan);
  doc = addFilter(doc, loan, 'unit');
  doc = addMetric(doc, loan, {op: 'sum', property: 'value'});
  doc = addMetric(doc, loan, {op: 'count'});
  doc = addTimeline(doc, loan, {property: 'due', labelProperty: 'k'});
  doc = addMap(doc, unit, {labelProperty: 'k'});
  doc = addForm(doc, loan, {definition: def, selectionVariable: 'selected_loan'});
  doc = addAgentChat(doc, {agentId: 'agent-1'});
  doc = followSelection(doc, 'w3', {variable: 'selected_loan', property: 'unit', sourceProperty: 'unit'});
  valid('AppDraftRequest', docBody(doc));
  assert.deepEqual(doc.widgets.find(w => w.id === 'w3').filterBindings, [{property: 'unit', operator: 'eq', variable: 'filter_unit'}]);
  assert.equal(doc.widgets.find(w => w.kind === 'timeline').selectionVariable, 'selected_loan');
  assert.ok(doc.variables.some(v => v.name === 'selected_unit'));
});
test('editing replaces in place; unfollow drops the link; removal keeps a followed variable', () => {
  let doc = addTimeline(addObjectTable(emptyDoc('x'), loan), loan, {property: 'due'});
  doc = addMetric(doc, loan, {op: 'count'});
  doc = followSelection(doc, 'w3', {variable: 'selected_loan', property: 'unit', sourceProperty: 'unit'});
  doc = addMetric(doc, loan, {id: 'w3', op: 'max', property: 'value'});
  assert.equal(doc.widgets.length, 3);
  assert.equal(doc.widgets[2].op, 'max'); assert.equal(doc.widgets[2].selectionBindings.length, 1);
  valid('AppDraftRequest', docBody(removeWidget(doc, 'w1')));
  assert.equal(removeWidget(doc, 'w1').variables.some(v => v.name === 'selected_loan'), true);
  assert.equal(unfollow(doc, 'w3', 'unit').widgets[2].selectionBindings, undefined);
});
test('invalid configurations are refused before the server', () => {
  const doc = emptyDoc('x');
  assert.throws(() => addMetric(doc, loan, {op: 'sum', property: 'k'}));
  assert.throws(() => addTimeline(doc, loan, {property: 'k'}));
  assert.throws(() => addMap(doc, loan));
  assert.throws(() => addForm(doc, loan, {}));
  assert.throws(() => addAgentChat(doc, {}));
  assert.throws(() => addMap(addMap(doc, unit), unit));
  assert.ok(geoOf(unit) && !geoOf(loan));
  assert.throws(() => followSelection(doc, 'w9', {variable: 'a', property: 'b', sourceProperty: 'c'}));
});
test('metric text', () => {
  assert.equal(metricText('12500.00'), '12,500'); assert.equal(metricText('-1234.5'), '-1,234.5'); assert.equal(metricText(null), 'No value');
});

// DAT-266 (ONT-18): Function widget ("Use this function" > Workshop). Objects come from a selection; other inputs are asked in the widget (a filter
// variable typed as the input), come from a variable of the same type or are fixed. The body matches AppDraftRequest and the run body the contract.
const fnScaled = {id: 'ofn-scaled', apiName: 'scaled', displayName: 'Scaled'};
const fnVersion = {version: '1.2.0', parameters: [{name: 'loan', type: 'object', objectType: 'loan'}, {name: 'base', type: 'integer'}, {name: 'factor', type: 'decimal'}, {name: 'unit', type: 'string'}, {name: 'rate', type: 'double'}], output: {type: 'decimal'}};
test('Function widget: inputs from selection, asked, variable and fixed validate against the contract', () => {
  assert.ok(NEW_KINDS.includes('function')); assert.equal(KIND_LABEL.function, 'Function');
  let doc = addFilter(addObjectTable(emptyDoc('Loans'), loan), loan, 'unit');
  doc = addFunction(doc, {fn: fnScaled, version: fnVersion, sources: {factor: {kind: 'fixed', text: '1.5'}, unit: {kind: 'variable', variable: 'filter_unit'}}});
  valid('AppDraftRequest', docBody(doc));
  const w = doc.widgets.at(-1);
  assert.deepEqual([w.kind, w.title, w.functionId, w.version], ['function', 'Scaled', 'ofn-scaled', '1.2.0']);
  assert.deepEqual(w.input, {factor: {type: 'decimal', value: '1.5'}});
  assert.deepEqual(w.inputBindings, [{parameter: 'loan', variable: 'selected_loan'}, {parameter: 'base', variable: 'fn_base'}, {parameter: 'unit', variable: 'filter_unit'}, {parameter: 'rate', variable: 'fn_rate'}]);
  assert.deepEqual(doc.variables.filter(v => v.name.startsWith('fn_')), [{name: 'fn_base', kind: 'filter', valueType: 'integer'}, {name: 'fn_rate', kind: 'filter', valueType: 'double'}]);
  assert.equal(functionInputs(doc, w).length, 5);
  // What is missing follow the viewer values; the key calls when a result no longer matches the inputs.
  assert.deepEqual(functionMissing(doc, w, {}), ['loan', 'base', 'unit', 'rate']);
  const values = {selected_loan: 'loan:1', fn_base: '2', filter_unit: 'kg', fn_rate: '0.25'};
  assert.deepEqual(functionMissing(doc, w, values), []);
  assert.notEqual(functionInputsKey(w, values), functionInputsKey(w, {...values, fn_base: '3'}));
  const state = stateOf(doc.variables, values);
  assert.deepEqual(state.fn_rate, {type: 'double', value: '0.25'});
  valid('WorkshopFunctionRunRequest', functionRunBody('draft', state));
  valid('AppWidgetReadRequest', widgetReadBody('draft', {state, limit: 100, resultId: 'ofx-1'}));
  // Editing in place keeps the id; removing the widget drops the variables only it used and keeps the selection of the table.
  doc = addFunction(doc, {id: w.id, title: 'Scaled value', fn: fnScaled, version: fnVersion, sources: {factor: {kind: 'fixed', text: '2'}}});
  assert.equal(doc.widgets.filter(x => x.kind === 'function').length, 1);
  const removed = removeWidget(doc, w.id);
  assert.ok(!removed.variables.some(v => v.name.startsWith('fn_')));
  assert.ok(removed.variables.some(v => v.name === 'selected_loan'));
  valid('AppDraftRequest', docBody(removed));
});
test('Function widget: refusals before the server', () => {
  const doc = addObjectTable(emptyDoc('Loans'), loan);
  assert.throws(() => addFunction(doc, {}), {message: WW.errors.pickFunction});
  assert.throws(() => addFunction(doc, {fn: fnScaled, version: {version: '1.0.0', parameters: [], output: {type: 'ontologyEdits'}}}), {message: WW.fn.edits});
  assert.throws(() => addFunction(emptyDoc('x'), {fn: fnScaled, version: fnVersion}), {message: WW.fn.needSelection('loan')});
  assert.throws(() => addFunction(doc, {fn: fnScaled, version: fnVersion, sources: {base: {kind: 'fixed', text: 'abc'}}}), {message: WW.fn.badValue('base')});
  assert.throws(() => addFunction(doc, {fn: fnScaled, version: fnVersion, sources: {base: {kind: 'fixed', text: ''}}}), {message: WW.fn.needValue('base')});
  assert.throws(() => addFunction(doc, {fn: fnScaled, version: fnVersion, sources: {unit: {kind: 'variable', variable: 'nope'}}}), {message: WW.fn.needValue('unit')});
});
test('Function widget page and run answer match the contract', () => {
  const execution = {id: 'ofx-1', functionId: 'ofn-scaled', mode: 'call', version: '1.2.0', runtime: 'node-22@1', subjectId: 'ana', state: 'succeeded', run: null, result: {type: 'decimal', value: {type: 'decimal', value: '3.00'}}, failure: null, logs: [], logsTruncated: false, usage: {cpuMillisLimit: 1000, memoryBytesLimit: 268435456, timeoutSeconds: 30, outputBytes: 10, durationMillis: 5}, revision: 2, createdAt: '2026-11-02T10:00:00Z', finishedAt: '2026-11-02T10:00:01Z'};
  valid('WorkshopWidgetPage', {kind: 'function', widgetId: 'w2', functionId: 'ofn-scaled', version: '1.2.0', parameters: fnVersion.parameters, output: fnVersion.output, deprecated: false, missing: [], execution});
  valid('WorkshopWidgetPage', {kind: 'function', widgetId: 'w2', functionId: 'ofn-scaled', version: '1.2.0', parameters: [], output: {type: 'integer'}, deprecated: true, missing: ['base'], execution: null});
  valid('OntologyFunctionExecution', execution);
});
