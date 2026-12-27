// Focal check: the bodies the alerts screen sends match the v1 schemas (AlertRequest, AlertUpdate,
// AlertPreviewRequest, AlertConditionTest, AlertCommand), and the list filters and the schedule dialog keep their meaning (DAT-277).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {alertRequest, commandBody, previewRequest, testRequest, thresholdValue, scheduleSpec, scheduleFields, quartzOf, browserZone, OPERATORS, AGGREGATIONS, formOf, nextOf, updateBody, notificationOf, retriggerFields, serverFilters, screenFilter, conditionOf} from '../src/services/alert-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const valid = (name, body) => assert.ok(check(name)(body), name + ': ' + JSON.stringify(check(name).errors));
const query = {tenantId: 't', workspaceId: 'w', kind: 'query', id: 'pedidos-total', version: '3'};
const base = {name: ' Pedidos altos ', sql: 'SELECT sum(valor) AS valor FROM pedidos', column: 'valor', columnType: 'decimal', operator: '>', threshold: '100.50', intervalSeconds: 300, startAt: '2026-10-24T12:00:00.000Z'};
test('an alert request is valid for every column type and operator', () => {
  valid('AlertRequest', alertRequest(base));
  for (const [columnType, threshold] of [['integer', '5'], ['decimal', '0.5'], ['double', '1.5'], ['string', 'atrasado'], ['boolean', 'true']]) valid('AlertRequest', alertRequest({...base, columnType, threshold}));
  for (const operator of ['>', '<', '=']) valid('AlertRequest', alertRequest({...base, operator}));
  const changed = alertRequest({...base, operator: 'changed', threshold: ''});
  valid('AlertRequest', changed);
  assert.equal(changed.condition.value, null, 'a changed condition has no value');
  assert.equal(alertRequest(base).name, 'Pedidos altos');
});
test('the SQL travels with the alert, never a saved query', () => {
  assert.equal(alertRequest(base).sql, base.sql);
  assert.equal('query' in alertRequest(base), false);
  assert.equal(check('AlertRequest')({...alertRequest(base), query}), false, 'a saved query is refused');
  valid('AlertPreviewRequest', previewRequest('SELECT 1 AS n'));
  assert.equal(check('AlertPreviewRequest')({sql: 'SELECT 1', query}), false);
});
test('the schedule follows the contract limits', () => {
  assert.equal(check('AlertRequest')(alertRequest({...base, intervalSeconds: 59})), false, 'under one minute is refused');
  assert.equal(check('AlertRequest')(alertRequest({...base, startAt: '2026-10-24T12:00:00-03:00'})), false, 'the start time is UTC');
  assert.equal(check('AlertRequest')(alertRequest({...base, sql: ''})), false, 'the SQL is required');
  assert.equal(thresholdValue('decimal', ' 2.5 ').value, '2.5');
});
test('pause, resume and Run now send an empty command', () => {
  valid('AlertCommand', commandBody());
  assert.equal(check('AlertCommand')({reason: 'x'}), false);
});
test('the schedule dialog of the editor becomes a valid API schedule', () => {
  const now = new Date('2026-10-23T22:31:46.000Z'), zone = browserZone();
  const five = scheduleSpec({unit: 'minute', every: 5, timezone: zone}, now);
  assert.equal(five.intervalSeconds, 300);
  assert.ok(Date.parse(five.startAt) > now.getTime());
  valid('AlertRequest', alertRequest({...base, ...five}));
  for (const spec of [{unit: 'hour', every: 2, minute: 15}, {unit: 'day', hour: 9, minute: 30}, {unit: 'week', hour: 9, minute: 0, weekday: 1}]) {
    const result = scheduleSpec({...spec, timezone: zone}, now);
    assert.ok(Date.parse(result.startAt) > now.getTime(), spec.unit + ' starts in the future');
    valid('AlertRequest', alertRequest({...base, ...result}));
  }
  assert.throws(() => scheduleSpec({unit: 'minute', every: 0, timezone: zone}, now));
  assert.deepEqual([scheduleFields(five).unit, scheduleFields(five).every, scheduleFields({intervalSeconds: 86400, startAt: five.startAt}).unit], ['minute', 5, 'day']);
});
test('Month, another time zone and the cron syntax become a Quartz cron in that zone', () => {
  const month = scheduleSpec({unit: 'month', monthDay: 15, hour: 8, minute: 30, timezone: 'America/Sao_Paulo'});
  assert.deepEqual(month, {quartzCron: '0 30 8 15 * ?', timezone: 'America/Sao_Paulo'});
  valid('AlertRequest', alertRequest({...base, schedule: month}));
  const other = browserZone() === 'Asia/Tokyo' ? 'Europe/Lisbon' : 'Asia/Tokyo';
  assert.deepEqual(scheduleSpec({unit: 'day', hour: 9, minute: 0, timezone: other}), {quartzCron: '0 0 9 * * ?', timezone: other}, 'another zone is a cron in that zone');
  const cron = scheduleSpec({cron: true, cronText: ' 0 0 9 ? * MON-FRI ', timezone: 'UTC'});
  assert.deepEqual(cron, {quartzCron: '0 0 9 ? * MON-FRI', timezone: 'UTC'});
  valid('AlertRequest', alertRequest({...base, schedule: cron}));
  assert.throws(() => scheduleSpec({cron: true, cronText: '* * *', timezone: 'UTC'}), /Quartz/);
  assert.throws(() => scheduleSpec({cron: true, cronText: '0 0 9 ? * MON; DROP', timezone: 'UTC'}), /Quartz/);
  assert.equal(quartzOf({unit: 'minute', every: 10}), '0 0/10 * * * ?');
  assert.equal(quartzOf({unit: 'hour', every: 2, minute: 5}), '0 5 0/2 * * ?');
  assert.equal(quartzOf({unit: 'week', weekday: 0, hour: 7, minute: 0}), '0 0 7 ? * 1', 'Sunday is 1 in Quartz');
  assert.throws(() => quartzOf({unit: 'month', monthDay: 32}));
  assert.throws(() => quartzOf({unit: 'minute', every: 60}));
  for (const [cronText, unit] of [['0 0/10 * * * ?', 'minute'], ['0 5 0/2 * * ?', 'hour'], ['0 30 8 * * ?', 'day'], ['0 0 7 ? * 2', 'week'], ['0 30 8 15 * ?', 'month']]) {
    const fields = scheduleFields({quartzCron: cronText, timezone: 'UTC'});
    assert.equal(fields.cron, false, cronText + ' opens as fields');
    assert.equal(fields.unit, unit);
    assert.equal(quartzOf(fields), cronText, cronText + ' goes back unchanged');
  }
  const free = scheduleFields({quartzCron: '0 0 9 ? * MON-FRI', timezone: 'Europe/Lisbon'});
  assert.deepEqual([free.cron, free.cronText, free.timezone], [true, '0 0 9 ? * MON-FRI', 'Europe/Lisbon'], 'a cron the fields cannot show opens in the cron syntax');
});
test('every operator and aggregation of the editor is enabled and valid', () => {
  assert.deepEqual(OPERATORS.map(([v]) => v), ['<', '>', '=', '!=', '>=', '<=', 'is_null', 'is_not_null', 'changed']);
  assert.ok(OPERATORS.every(([, , on]) => on));
  for (const [operator] of OPERATORS) valid('AlertRequest', alertRequest({...base, operator}));
  for (const [aggregation] of AGGREGATIONS) valid('AlertRequest', alertRequest({...base, aggregation, threshold: '100'}));
  assert.deepEqual(alertRequest({...base, aggregation: 'count', threshold: '3'}).condition, {column: 'valor', operator: '>', aggregation: 'count', value: {type: 'integer', value: '3'}}, 'Count compares with an integer');
  assert.equal('aggregation' in alertRequest(base).condition, false, 'First row is the default and is not sent');
  const column = alertRequest({...base, thresholdMode: 'avg', thresholdColumn: 'meta'}).condition;
  assert.deepEqual(column, {column: 'valor', operator: '>', value: null, threshold: {column: 'meta', aggregation: 'avg'}});
  valid('AlertRequest', alertRequest({...base, thresholdMode: 'avg', thresholdColumn: 'meta'}));
  assert.equal(alertRequest({...base, operator: 'is_null', thresholdMode: 'avg'}).condition.threshold, undefined, 'is NULL has no threshold');
});
test('the notification of the editor is valid and its errors are clear', () => {
  const notification = notificationOf({frequency: 'at_most', retriggerEvery: 2, retriggerUnit: 'hour', notifyOnOk: true, destinations: ['d1', 'd1', 'd2'], template: {subject: 'S {{ALERT_NAME}}', body: 'B'}});
  assert.deepEqual(notification, {frequency: 'at_most', notifyOnOk: true, destinations: ['d1', 'd2'], retriggerSeconds: 7200, template: {subject: 'S {{ALERT_NAME}}', body: 'B'}});
  valid('AlertRequest', alertRequest({...base, notification, emptyResultState: 'triggered'}));
  assert.equal(alertRequest({...base, emptyResultState: 'error'}).emptyResultState, undefined, 'Error is the default and is not sent');
  assert.throws(() => notificationOf({frequency: 'at_most', retriggerEvery: 31, retriggerUnit: 'day'}), /30 days/);
  assert.throws(() => notificationOf({template: {subject: ' ', body: 'x'}}), /subject/);
  assert.deepEqual(retriggerFields(7200), {retriggerEvery: 2, retriggerUnit: 'hour'});
  assert.deepEqual(retriggerFields(172800), {retriggerEvery: 2, retriggerUnit: 'day'});
});
test('DAT-248 E6-22: there is no new legacy alert; every new alert carries its own SQL', () => {
  assert.equal(schema.$defs.LegacyAlertRequest, undefined, 'the contract has no LegacyAlertRequest');
  const body = alertRequest({...base, parentId: 'pasta-1', intervalSeconds: 300});
  valid('AlertRequest', body);
  assert.equal(body.parentId, 'pasta-1', 'a native destination is preserved');
  assert.deepEqual(alertRequest({...base, parentId: 'Home'}), alertRequest(base), 'the local Home alias uses the server-owned default folder');
  assert.equal(check('AlertRequest')({...body, query}), false, 'a pinned saved query is refused on a new alert');
});
test('the form of an alert that exists edits it with only what changed', () => {
  const alert = {id: 'a1', name: 'Pedidos', sql: base.sql, legacy: false, condition: {column: 'valor', operator: '>', value: {type: 'decimal', value: '100.50'}}, schedule: {intervalSeconds: 300, startAt: '2026-10-24T12:00:00.000Z'}, parameters: {}, warehouseId: null};
  const form = formOf(alert);
  assert.deepEqual([form.column, form.columnType, form.operator, form.threshold, form.aggregation, form.thresholdMode, form.frequency, form.emptyResultState], ['valor', 'decimal', '>', '100.50', 'first', 'value', 'once', 'error']);
  assert.deepEqual(updateBody(alert, nextOf(form)), {}, 'an untouched form changes nothing, even without a saved notification');
  const changed = updateBody(alert, {...nextOf({...form, threshold: '200', notifyOnOk: true}), sql: 'SELECT 2 AS valor'});
  assert.deepEqual(Object.keys(changed).sort(), ['condition', 'notification', 'sql']);
  valid('AlertUpdate', changed);
  assert.deepEqual(updateBody({...alert, legacy: true, query}, {sql: 'SELECT 3', query: {...query, version: '4'}}), {query: {...query, version: '4'}}, 'a legacy alert never takes SQL');
  valid('AlertUpdate', updateBody(alert, {warehouseId: 'wh-1', runAs: 'user-2'}));
  const connected = updateBody(alert, nextOf({...form, warehouseId: 'wh-1'}));
  assert.deepEqual(connected, {warehouseId: 'wh-1'}, 'Connect sends the selected warehouse through the editor form');
  valid('AlertUpdate', connected);
  assert.deepEqual(updateBody({...alert, warehouseId: 'wh-1'}, nextOf({...form, warehouseId: null})), {warehouseId: null}, 'Default compute clears the warehouse through the editor form');
  valid('AlertUpdate', updateBody(alert, {schedule: {quartzCron: '0 30 8 15 * ?', timezone: 'UTC'}}));
});
test('Test condition sends the run of Run all and the condition of the panel', () => {
  const body = testRequest('run-1', conditionOf({...base, operator: '>=', aggregation: 'sum'}), 'ok');
  valid('AlertConditionTest', body);
  assert.equal(check('AlertConditionTest')({condition: body.condition}), false, 'the run is required');
});
test('the list filters go to the server or narrow the answer on the screen', () => {
  const now = new Date('2026-11-02T12:00:00.000Z');
  // One list (the Legacy alerts tab was removed): no type goes to the server, so an old alert the installer keep still shows.
  assert.deepEqual(serverFilters({}, now), {});
  assert.deepEqual(serverFilters({tab: 'legacy', mine: true, status: ['ok', 'error']}, now), {owner: 'me', status: ['ok', 'error']});
  assert.equal(serverFilters({week: true}, now).modifiedSince, '2026-10-26T12:00:00.000Z');
  assert.equal(serverFilters({week: true, modified: 1}, now).modifiedSince, '2026-11-01T12:00:00.000Z', 'the narrower window wins');
  assert.equal(serverFilters({modified: 30}, now).modifiedSince, '2026-10-03T12:00:00.000Z');
  const items = [{id: 'a', name: 'Pedidos altos', ownerId: 'u1'}, {id: 'b', name: 'Estoque baixo', ownerId: 'u2'}, {id: 'c', name: 'Pedidos zerados', ownerId: 'u2'}];
  const ids = list => list.map(x => x.id);
  assert.deepEqual(ids(screenFilter(items, {query: 'pedidos'})), ['a', 'c']);
  assert.deepEqual(ids(screenFilter(items, {favorite: true}, new Set(['alert:b']))), ['b']);
  assert.deepEqual(ids(screenFilter(items, {owners: ['u2']})), ['b', 'c']);
  assert.deepEqual(ids(screenFilter(items, {shared: true}, new Set(), 'u1')), ['b', 'c'], 'Shared with me leaves out my own alerts');
});
test('pause, resume and Run now send an empty command (kept)', () => {
  valid('AlertCommand', commandBody());
});
// R2A (DAT-277): Location of the list (ALR-03), people in Notify (ALR-10), the query result variables of the template (ALR-14)
// and the result tabs saved with the alert (ALR-15).
test('Location goes to the server as the folder id; the folder name stays on the screen', async () => {
  const {listQuery, historyRow} = await import('../src/services/alerts-api.js');
  const filters = serverFilters({parentId: 'pasta-1', parentName: '/Users/ana/Vendas'}, new Date('2026-11-02T12:00:00.000Z'));
  assert.deepEqual(filters, {parentId: 'pasta-1'});
  assert.equal(listQuery({...filters, parentId: 'pasta 1'}), 'parentId=pasta%201');
  // The history shows the people emailed next to the destinations.
  assert.deepEqual(historyRow({id: 'e1', scheduledAt: 'x', finishedAt: null, status: 'triggered', errorCode: null, notification: {recordedAt: 'x', event: 'triggered', destinations: [], users: [{subjectId: 'bia', deliveryId: 'd1', errorCode: null}]}}).users, [{subjectId: 'bia', deliveryId: 'd1', errorCode: null}]);
  const page = readFileSync(new URL('../src/pages/alerts.js', import.meta.url), 'utf8');
  assert.match(page, /data-a="alertLocationPick"/, 'the Location field opens the folder picker');
  assert.doesNotMatch(page, /alerts\.filter\.selectLocation'\)\}<\/option><\/select>/, 'the Location field is no longer a disabled select');
});
test('people in Notify are workspace users; the request and the edit keep them apart from the destinations', () => {
  const n = notificationOf({frequency: 'always', destinations: ['dest-1'], users: ['ana', 'bia', 'ana']});
  assert.deepEqual(n.users, ['ana', 'bia']);
  valid('AlertRequest', alertRequest({...base, notification: n}));
  assert.equal('users' in notificationOf({}), false, 'no users, no field (an alert saved before keeps its shape)');
  const alert = {id: 'a1', sql: 'SELECT 1', condition: {column: 'n', operator: '>', value: {type: 'integer', value: '1'}}, notification: {frequency: 'once', notifyOnOk: false, destinations: []}};
  const form = formOf({...alert, notification: {...alert.notification, users: ['bia']}});
  assert.deepEqual(form.users, ['bia']);
  const body = updateBody(alert, {notification: notificationOf({...form})});
  valid('AlertUpdate', body);
  assert.deepEqual(body.notification.users, ['bia']);
  assert.deepEqual(updateBody({...alert, notification: {...alert.notification, users: ['bia']}}, {notification: notificationOf(form)}), {}, 'nothing changed, nothing sent');
});
test('the query result variables of Datacube are template variables', async () => {
  const {TEMPLATE_VARIABLES} = await import('../src/services/alert-bodies.js');
  for (const name of ['QUERY_RESULT_VALUE', 'QUERY_RESULT_ROWS', 'QUERY_RESULT_COLS', 'QUERY_RESULT_TABLE']) assert.ok(TEMPLATE_VARIABLES.includes(name), name);
  valid('AlertRequest', alertRequest({...base, notification: notificationOf({template: {subject: '{{ALERT_NAME}}: {{QUERY_RESULT_VALUE}}', body: '{{QUERY_RESULT_TABLE}}'}})}));
});
test('result tabs travel with the new alert and with an edit, only when they changed', () => {
  const tabs = [{id: 't1', title: 'Por região', kind: 'bar', mapping: {x: 'region', y: ['n']}}, {id: 't2', title: 'Total', kind: 'counter', mapping: {value: 'n'}}];
  valid('AlertRequest', alertRequest({...base, resultTabs: tabs}));
  assert.equal('resultTabs' in alertRequest({...base, resultTabs: []}), false);
  const alert = {id: 'a1', sql: 'SELECT 1', condition: {column: 'n', operator: '>', value: {type: 'integer', value: '1'}}, resultTabs: [tabs[0]]};
  const body = updateBody(alert, {resultTabs: tabs});
  valid('AlertUpdate', body);
  assert.deepEqual(body, {resultTabs: tabs});
  assert.deepEqual(updateBody(alert, {resultTabs: [tabs[0]]}), {});
  assert.deepEqual(updateBody({...alert, resultTabs: undefined}, {resultTabs: []}), {}, 'an alert without tabs and an empty list are the same');
});
