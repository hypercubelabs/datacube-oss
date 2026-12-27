// Front SQL (DAT-275): SQL Editor, Queries list and Query History send to the server what the v1 contract accepts.
// Screen proof (sql-editor-probe.mjs) checks the controls on and returns the bodies that this suite validates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const openapi = JSON.parse(readFileSync(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const check = name => ajv.getSchema('datacube#/$defs/' + name);
const valid = (name, body) => { const fn = check(name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };
const probe = file => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL(file, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 90000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
};

test('screen: SQL Editor, Info, Share, Add to dashboard and Queries list connected', () => {
  const {dashboardCreate, dashboardDraft, queriesList, queryRuns, scheduleCreate} = probe('./sql-editor-probe.mjs');
  // Schedule of the query (SQL-05): the job created by the editor passes by POST /v1/jobs contract.
  valid('JobCreateRequest', scheduleCreate);
  assert.deepEqual(scheduleCreate.compute, {kind: 'pool', poolId: 'pool-b'});
  assert.deepEqual(scheduleCreate.parameters, [{name: 'region', default: 'south'}]);
  // Run selected / cursor instruction / Run all states (SQL-04): the excerpt goes in QueryRequest.statement, with the editor's catalog and schema.
  assert.equal(queryRuns.length, 2);
  for (const body of queryRuns) valid('QueryRequest', body);
  assert.deepEqual(queryRuns[0].statement, {sql: 'SELECT count(*) AS n FROM workspace.default.orders', context: {catalog: 'workspace', schema: 'default'}});
  // Session compute (SQL-18): no choice for the server to decide; with choice, run names the pool.
  assert.equal(queryRuns[0].computePoolId, undefined);
  assert.equal(queryRuns[1].computePoolId, 'pool-b');
  // Queries list search and filters: each parameter exists in the GET /v1/queries contract and respects its scheme.
  const params = openapi.paths['/v1/queries'].get.parameters.map(p => p.$ref ? openapi.components.parameters[p.$ref.split('/').at(-1)] : p).filter(p => p.in === 'query');
  const sent = new URL(queriesList, 'http://x').searchParams;
  for (const name of ['q', 'favorite', 'shared', 'parentId', 'modifiedSince', 'sort']) assert.ok(sent.has(name), name + ' enviado');
  for (const [name, value] of sent) {
    const param = params.find(p => p.name === name);
    assert.ok(param, name + ' no contrato');
    const typed = param.schema.type === 'boolean' ? value === 'true' : param.schema.type === 'integer' ? Number(value) : value;
    assert.ok(ajv.compile(param.schema)(typed), `${name}=${value}`);
  }
  // Add to dashboard: the new dashboard and the draft of the existing one pass through the same contract (DashboardDraftRequest).
  valid('DashboardDraftRequest', dashboardCreate);
  valid('DashboardDraftRequest', dashboardDraft);
  assert.equal(dashboardDraft.pages[0].widgets[0].kind, 'table');
  assert.equal(dashboardDraft.pages[0].widgets[0].query.version, '2', 'widget points to saved version of query');
});

test('routes that screens use exist in the contract', () => {
  assert.ok(openapi.paths['/v1/assets/{id}'].get, 'Info reads GET /v1/assets/{id}');
  assert.ok(openapi.paths['/v1/assets/{id}'].patch, 'Rename e Move usam PATCH /v1/assets/{id}');
  assert.ok(openapi.paths['/v1/feedback'].post, 'Send feedback usa POST /v1/feedback');
  const kinds = openapi.paths['/v1/permissions/{kind}/{id}'].get.parameters.find(p => p.name === 'kind').schema.enum;
  for (const kind of ['query', 'notebook', 'file', 'dataset']) assert.ok(kinds.includes(kind), 'permissões de ' + kind);
});

test('Schedule of the query (R2A, SQL-05): cron in the chosen spindle, including with daylight saving time; days and weeks turned periodic trigger; the latest saved version; e-mails', async () => {
  const {queryScheduleTiming, queryScheduleRequest, scheduleEmailNotifications} = await import('../src/services/job-bodies.js');
  const now = new Date('2026-11-02T12:34:00Z');
  const cron = form => queryScheduleTiming({mode: 'cron', time: '09:30', timezone: 'America/Sao_Paulo', weekday: 'Monday', monthDay: 1, ...form}, now);
  assert.deepEqual(cron({cronUnit: 'Day'}), {schedule: {cron: '30 9 * * *', timezone: 'America/Sao_Paulo'}, trigger: null});
  assert.deepEqual(cron({cronUnit: 'Day', timezone: 'America/New_York'}).schedule, {cron: '30 9 * * *', timezone: 'America/New_York'}, 'summer time zone: server calculates in spindle');
  assert.equal(cron({cronUnit: 'Week', time: '23:00'}).schedule.cron, '0 23 * * 1');
  assert.equal(cron({cronUnit: 'Hour'}).schedule.cron, '30 * * * *');
  assert.equal(cron({cronUnit: 'Month', monthDay: 31, time: '23:00'}).schedule.cron, '0 23 31 * *');
  assert.throws(() => cron({cronUnit: 'Day', timezone: 'Mars/Olympus'}), /time zone/);
  const every = (unit, n) => queryScheduleTiming({mode: 'interval', unit, every: n}, now);
  assert.deepEqual(every('Minute', 15).schedule, {cron: '*/15 * * * *', timezone: 'UTC'});
  assert.equal(every('Hour', 1).schedule.cron, '34 * * * *');
  assert.deepEqual(every('Day', 2), {schedule: null, trigger: {kind: 'periodic', interval: 2, unit: 'days'}});
  assert.deepEqual(every('Week', 3), {schedule: null, trigger: {kind: 'periodic', interval: 3, unit: 'weeks'}}, 'more than a week');
  assert.equal(every('Month', 2).schedule.cron, '34 12 2 */2 *');
  const query = {tenantId: 't', workspaceId: 'w', kind: 'query', id: 'q1', version: '3'};
  const body = queryScheduleRequest({name: 'Diário', mode: 'interval', unit: 'Day', every: 1, compute: 'Serverless', performance: true, notifications: [], parameters: []}, {query, now});
  valid('JobCreateRequest', body);
  // JOB-09: Optimized performance does not exist in this installation (the server refuses with 422); the box is turned off and the order goes without it.
  assert.deepEqual(body.compute, {kind: 'serverless', performanceOptimized: false});
  assert.equal(body.tasks[0].latestVersion, true, 'job runs the latest saved version');
  assert.equal(body.schedule, null);
  const zoned = queryScheduleRequest({name: 'NY', mode: 'cron', cronUnit: 'Day', time: '09:00', timezone: 'America/New_York', notifications: [{email: 'ops@example.com', events: ['On failure']}, {email: 'ana@example.com', events: ['On success']}, {email: '', events: ['On start']}]}, {query, now});
  valid('JobCreateRequest', zoned);
  assert.deepEqual(zoned.emailNotifications, {onFailure: ['ops@example.com'], onSuccess: ['ana@example.com']});
  assert.equal(scheduleEmailNotifications([]), null);
  assert.throws(() => queryScheduleRequest({name: 'x', mode: 'interval', unit: 'Day', every: 1, notifications: [{email: 'sem-arroba', events: ['On failure']}]}, {query, now}), /valid email/);
  // R3B: The notification also goes to a notification destination (Slack, Teams, PagerDuty, webhook), as in the reference: up to 3 per event.
  const mixed = queryScheduleRequest({name: 'Misto', mode: 'interval', unit: 'Day', every: 1, notifications: [{email: 'ops@example.com', events: ['On failure']}, {dest: 'slack-1', email: '', events: ['On failure']}, {dest: 'pd-1', events: ['On start']}]}, {query, now});
  valid('JobCreateRequest', mixed);
  assert.deepEqual(mixed.emailNotifications, {onFailure: ['ops@example.com']});
  assert.deepEqual(mixed.notifications, {onFailure: ['slack-1'], onStart: ['pd-1']});
  assert.throws(() => queryScheduleRequest({name: 'x', mode: 'interval', unit: 'Day', every: 1, notifications: ['a', 'b', 'c', 'd'].map(dest => ({dest, events: ['On failure']}))}, {query, now}), /up to 3 destinations/);
});

test('File Run (SQL-07): Run body, routes and result panel follow FileExecution contract', async () => {
  const {fileRunBody, isTerminal} = await import('../src/services/file-executions.js');
  const {fileRunOutput} = await import('../src/components/file-run-output.js');
  // The editor sends the revision showing (409 if the saved file changed) and, when there are, .py arguments.
  valid('FileExecuteRequest', fileRunBody({revision: 3}));
  valid('FileExecuteRequest', fileRunBody({revision: 3, parameters: ['--day', 7]}));
  assert.deepEqual(fileRunBody({revision: 3, parameters: ['--day', 7]}), {revision: 3, parameters: ['--day', '7']});
  assert.deepEqual(fileRunBody({revision: 0, parameters: []}), {});
  const runs = openapi.paths['/v1/files/{id}/executions'];
  assert.ok(runs?.post, 'Run usa POST /v1/files/{id}/executions');
  assert.ok(openapi.paths['/v1/files/{id}/executions/{executionId}']?.get, 'the panel follows GET .../executions/{executionId}');
  assert.ok(openapi.paths['/v1/files/{id}/executions/{executionId}/cancel']?.post, 'Stop usa POST .../cancel');
  assert.ok(runs.post.responses['202'], 'Run responds 202 with monitor');
  for (const state of ['succeeded', 'failed', 'canceled', 'expired']) assert.ok(isTerminal(state), state);
  assert.ok(!isTerminal('running'));
  // The example of the contract appears in the panel: status, text output and no Stop after the end.
  const example = JSON.parse(readFileSync(new URL('../../contracts/fixtures/valid.json', import.meta.url), 'utf8')).FileExecution;
  valid('FileExecution', example);
  const done = fileRunOutput({status: 'done', execution: example});
  assert.match(done, /class="file-run-output"/);
  assert.match(done, /Succeeded/);
  assert.match(done, /<pre class="file-run-text">ok\n<\/pre>/);
  assert.doesNotMatch(done, /editorFileStop/);
  // Running: Stop appears; table of a .sql with nulls and cut; script error; API error (403, 409) instead of result.
  const running = fileRunOutput({status: 'running', execution: {...example, state: 'running', outputs: []}});
  assert.match(running, /data-a="editorFileStop"/);
  assert.match(running, /aria-busy="true"/);
  const table = {...example, language: 'sql', state: 'succeeded', outputs: [{kind: 'table', columns: ['n', '<b>'], rows: [[1, null]], truncated: true}]};
  valid('FileExecution', table);
  const tableHtml = fileRunOutput({status: 'done', execution: table});
  assert.match(tableHtml, /<th scope="col">&lt;b&gt;<\/th>/, 'escaped column names');
  assert.match(tableHtml, /<td>1<\/td><td><span class="muted">null<\/span><\/td>/);
  assert.match(tableHtml, /cut at the size limit/);
  const failed = {...example, state: 'failed', failureCode: 'script_error', outputs: [{kind: 'error', text: 'Traceback: ValueError: x', truncated: false}]};
  valid('FileExecution', failed);
  assert.match(fileRunOutput({status: 'done', execution: failed}), /file-run-text is-error">Traceback: ValueError: x/);
  assert.match(fileRunOutput({status: 'error', execution: null, error: 'The file changed since this revision.'}), /role="alert">The file changed since this revision\./);
  assert.equal(fileRunOutput(undefined), '');
  // The Run button of the file editor is no longer a control off.
  const page = readFileSync(new URL('../src/pages/editor.js', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /Not available in this installation yet" data-testid="file-run"/);
  assert.match(page, /data-a="editorFileRun" data-testid="file-run"/);
  const actions = readFileSync(new URL('../src/actions/editor.js', import.meta.url), 'utf8');
  for (const name of ['editorFileRun', 'editorFileStop', 'editorFileRunClose']) assert.match(actions, new RegExp(`\\b${name}\\(`), name);
});
