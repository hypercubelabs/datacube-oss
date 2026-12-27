// DAT-135: Automate request bodies match ObjectAutomationRequest of the v1 contract; friendly messages; schedule previews.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {automationBody, stepError, cronRuns, intervalRuns, schedulePreview, conditionText, effectText} from '../src/services/automate-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const now = new Date('2026-10-30T12:00:00Z');
const col = (name, type) => ({name, type});
const types = [
  {id: 'climate_reading', displayName: 'Climate reading', properties: [col('reading_id', 'string'), col('relative_humidity', 'decimal'), col('unit_id', 'string')]},
  {id: 'example-loan', displayName: 'Loan', properties: [col('loan_id', 'string'), col('status', 'string')]},
];
const actions = [
  {id: 'inspect-item', parameters: [{name: 'reading', kind: 'object', typeId: 'climate_reading', required: true}, {name: 'note', kind: 'value', column: col('note', 'string'), required: false}]},
  {id: 'legacy', inputs: [{name: 'target', type: 'string', nullable: false}, {name: 'value', type: 'integer', nullable: false}]},
];
const versions = {'ofn-x': [{version: '1.2.0', parameters: [{name: 'reading', type: 'object', objectType: 'climate_reading'}, {name: 'limit', type: 'integer'}]}]};
const ctx = {types, actions, versions, now};
const base = () => ({kind: 'objects', typeId: 'climate_reading', filters: [{property: 'relative_humidity', operator: 'gt', value: '70'}], trigger: 'entered', every: 60, mode: 'interval', amount: '1', unit: 'hours', startAt: '', cron: '0 9 * * 1', effects: [], name: 'High humidity', description: '', maxPerDay: '100'});
const valid = body => assert.ok(check('ObjectAutomationRequest')(body), JSON.stringify(check('ObjectAutomationRequest').errors));

test('humidity example: object filter, propose action, notify', () => {
  const w = base();
  w.effects = [{kind: 'action', actionId: 'inspect-item', map: {reading: {src: 'object', value: ''}, note: {src: 'static', value: ''}}}, {kind: 'notification', destinationId: 'dest-1', label: 'High humidity'}];
  const body = automationBody(w, ctx);
  valid(body);
  assert.deepEqual(body.effects[0].parameters, {reading: {object: true}});
  assert.deepEqual(body.condition.filters[0].value, {type: 'decimal', value: '70'});
});
test('loan example, function with pinned version, legacy action target', () => {
  const w = {...base(), typeId: 'example-loan', name: 'Loan approved', filters: [{property: 'status', operator: 'eq', value: 'Returned'}], effects: [
    {kind: 'function', functionId: 'ofn-x', version: '1.2.0', map: {reading: {src: 'static', value: ''}, limit: {src: 'static', value: '5'}}},
    {kind: 'action', actionId: 'legacy', map: {target: {src: 'objectId', value: ''}, value: {src: 'static', value: '3'}}}]};
  assert.match(stepError(w, 1, ctx), /Effect 1, reading|needs a climate_reading/);
  w.typeId = 'climate_reading'; w.filters = [];
  w.effects[0].map.reading = {src: 'object', value: ''};
  valid(automationBody(w, ctx));
});
test('time condition: interval and cron, only fixed values', () => {
  const w = {...base(), kind: 'time', effects: [{kind: 'notification', destinationId: 'd', label: 'Daily'}]};
  valid(automationBody(w, ctx));
  valid(automationBody({...w, mode: 'cron', cron: '*/15 8-18 * * 1-5'}, ctx));
  const withObject = {...w, effects: [{kind: 'action', actionId: 'inspect-item', map: {reading: {src: 'object', value: ''}}}]};
  assert.match(stepError(withObject, 1, ctx), /does not provide/);
});
test('friendly messages for invalid input', () => {
  assert.match(stepError({...base(), kind: 'time', mode: 'cron', cron: '99 * * * *'}, 0, ctx), /cron expression is not valid/);
  assert.match(stepError({...base(), kind: 'time', amount: '0'}, 0, ctx), /at least one minute/);
  assert.match(stepError({...base(), filters: [{property: 'relative_humidity', operator: 'gt', value: 'abc'}]}, 0, ctx), /Filter 1/);
  assert.match(stepError({...base(), typeId: ''}, 0, ctx), /Choose an object type/);
  assert.match(stepError(base(), 1, ctx), /at least one effect/);
  assert.match(stepError({...base(), name: ' '}, 2, ctx), /name/);
  assert.match(stepError({...base(), maxPerDay: '5000'}, 2, ctx), /1 to 1000/);
});
test('previews of the next runs (UTC)', () => {
  assert.deepEqual(cronRuns('0 9 * * 1', now, 2).map(d => d.toISOString()), ['2026-11-02T09:00:00.000Z', '2026-11-09T09:00:00.000Z']);
  assert.deepEqual(intervalRuns('2026-10-30T09:00:00Z', 3600, now, 2).map(d => d.toISOString()), ['2026-10-30T13:00:00.000Z', '2026-10-30T14:00:00.000Z']);
  assert.equal(schedulePreview({...base(), mode: 'cron', cron: 'nope'}, now), null);
});
test('sentences', () => {
  assert.match(conditionText({kind: 'objects', typeId: 'climate_reading', filters: [{property: 'relative_humidity', operator: 'gt', value: {type: 'decimal', value: '70'}}], trigger: 'entered'}), /relative_humidity greater than 70/);
  assert.equal(effectText({kind: 'function', functionId: 'f', version: '1.0.0'}), 'Run Function f v1.0.0');
});
