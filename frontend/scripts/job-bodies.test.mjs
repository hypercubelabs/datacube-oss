// Focal check: the bodies the jobs screen sends match the v1 schemas (JobCreateRequest, JobCommand).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {jobRequest, commandBody, scheduleBody, taskId} from '../src/services/job-bodies.js';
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
const task = {id: taskId(' Atualizar Pedidos '), query, parameters: [{key: 'limite', value: '10'}]};
test('a job request is valid with and without a schedule', () => {
  valid('JobCreateRequest', jobRequest({name: ' Atualizar vendas ', task, schedule: null}));
  assert.equal(jobRequest({name: ' Atualizar vendas ', task, schedule: null}).name, 'Atualizar vendas');
  assert.equal(task.id, 'atualizar-pedidos');
  valid('JobCreateRequest', jobRequest({name: 'x', task, schedule: {scheduleType: 'Simple', interval: '5', unit: 'minutes'}}));
  valid('JobCreateRequest', jobRequest({name: 'x', task, schedule: {scheduleType: 'Advanced', cron: '0 6 * * 1-5'}}));
});
test('the simple schedule becomes a five-field UTC cron and refuses what the scheduler cannot express', () => {
  assert.deepEqual(scheduleBody({scheduleType: 'Simple', interval: '1', unit: 'minutes'}), {cron: '* * * * *', timezone: 'UTC'});
  assert.deepEqual(scheduleBody({scheduleType: 'Simple', interval: '2', unit: 'hours'}), {cron: '0 */2 * * *', timezone: 'UTC'});
  assert.deepEqual(scheduleBody({scheduleType: 'Simple', interval: '3', unit: 'days'}), {cron: '0 0 */3 * *', timezone: 'UTC'});
  assert.throws(() => scheduleBody({scheduleType: 'Simple', interval: '30', unit: 'seconds'}));
  assert.throws(() => scheduleBody({scheduleType: 'Simple', interval: '60', unit: 'minutes'}));
  assert.throws(() => scheduleBody({scheduleType: 'Advanced', cron: '0 0 * *'}));
  assert.throws(() => scheduleBody({scheduleType: 'Advanced', cron: 'a b c d e'}));
});
test('the task needs a saved query with a numeric version', () => {
  assert.equal(check('JobCreateRequest')(jobRequest({name: 'x', task: {...task, query: {...query, version: 'current'}}, schedule: null})), false);
  assert.equal(check('JobCreateRequest')({...jobRequest({name: 'x', task, schedule: null}), tasks: []}), false);
});
test('run, pause and resume send an empty command', () => {
  valid('JobCommand', commandBody());
  assert.equal(check('JobCommand')({reason: 'x'}), false);
});
// Edit, delete and cancel (DAT-55): the PUT body is a JobCreateRequest with description and tags; the new states read as the screen needs.
import {jobUpdateRequest, parseJobTags, queryTask} from '../src/services/job-bodies.js';
import {runRow, jobRow} from '../src/services/jobs-api.js';
test('the PUT body is the saved job with the patch applied and matches JobCreateRequest', () => {
  const saved = {name: 'Atualizar vendas', description: null, tags: [], tasks: [queryTask(task)], schedule: {cron: '0 6 * * *', timezone: 'UTC'}};
  valid('JobCreateRequest', jobUpdateRequest(saved));
  const edited = jobUpdateRequest(saved, {name: ' Novo nome ', description: '  texto  ', tags: ['financeiro', 'diario']});
  valid('JobCreateRequest', edited); assert.equal(edited.name, 'Novo nome'); assert.equal(edited.description, 'texto'); assert.deepEqual(edited.schedule, saved.schedule);
  assert.equal(jobUpdateRequest(saved, {description: '   '}).description, null);
  assert.equal(jobUpdateRequest(saved, {schedule: null}).schedule, null);
  valid('JobCreateRequest', jobUpdateRequest(saved, {schedule: {scheduleType: 'Simple', interval: '2', unit: 'hours'}}));
  valid('JobCreateRequest', jobUpdateRequest(saved, {tasks: [...saved.tasks, queryTask({...task, id: 'segunda'})]}));
  assert.deepEqual(parseJobTags('a, b, a'), ['a', 'b']);
  assert.throws(() => parseJobTags('com espaco, ok'.replace(',', ' ,x y,'))); assert.throws(() => parseJobTags(Array.from({length: 21}, (_, i) => 't' + i).join(',')));
});
test('job and run answers with description, tags, cancel_requested and canceled read back', () => {
  const rf = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
  const job = {ref: rf('job', 'j1'), name: 'x', description: 'd', tags: ['a'], ownerSubjectId: 'u1', tasks: [queryTask(task)], schedule: null, scheduleState: 'none', nextRunAt: null, revision: 3, createdAt: '2026-10-23T10:00:00Z'};
  valid('Job', job); const row = jobRow(job, '"3"'); assert.equal(row.description, 'd'); assert.deepEqual(row.tags, ['a']); assert.equal(row.etag, '"3"');
  for (const state of ['running', 'cancel_requested', 'canceled', 'succeeded', 'failed']) {
    const run = {ref: rf('job-run', 'r1'), job: rf('job', 'j1'), trigger: 'manual', scheduledFor: null, state, tasks: [{taskId: 'atualizar-pedidos', execution: rf('run', 'e1'), state}], failureCode: null, cancelRequestedAt: state === 'cancel_requested' || state === 'canceled' ? '2026-10-23T10:01:00Z' : null, createdAt: '2026-10-23T10:00:00Z', finishedAt: null};
    valid('JobRun', run); assert.equal(runRow(run).status, state);
  }
});

// DAT-101: settings of the job (J-A), tasks (J-B), run now and repair (J-C).
import {parameterDefs, notificationsBody, thresholdsBody, concurrencyBody, retriesBody, notebookTask, pipelineTask, runBody, repairBody, EMAIL_DESTINATION, notifyEmailsBody, notifyEmailRows} from '../src/services/job-bodies.js';
import {tagsBody} from '../src/services/job-tags.js';
test('job settings become the spec fields and are refused when out of range', () => {
  assert.deepEqual(parameterDefs([{key: 'a', value: '1'}, {key: '', value: ''}]), [{name: 'a', default: '1'}]);
  assert.throws(() => parameterDefs([{key: 'a'}, {key: 'a'}]));
  assert.equal(concurrencyBody('1000'), 1000);
  assert.throws(() => concurrencyBody('0'));
  assert.throws(() => concurrencyBody('1001'));
  assert.deepEqual(notificationsBody({onFailure: ['d1'], noAlertForSkipped: true}), {onFailure: ['d1'], noAlertForSkipped: true});
  assert.throws(() => notificationsBody({onFailure: ['a', 'b', 'c', 'd']}));
  assert.equal(notificationsBody({}), null);
  // R3B: "Email address" in the job notifications list turns the job emailNotifications (off and back).
  const rows = [{dest: EMAIL_DESTINATION, email: 'ops@example.com', events: {onFailure: true, onStart: true}}, {dest: EMAIL_DESTINATION, email: 'ana@example.com', events: {onFailure: true}}, {dest: 'd1', events: {onFailure: true}}];
  const emails = notifyEmailsBody(rows);
  assert.deepEqual(emails, {onFailure: ['ops@example.com', 'ana@example.com'], onStart: ['ops@example.com']});
  assert.deepEqual(notifyEmailRows(emails), [{dest: EMAIL_DESTINATION, email: 'ops@example.com', events: {onStart: true, onFailure: true}}, {dest: EMAIL_DESTINATION, email: 'ana@example.com', events: {onFailure: true}}]);
  assert.equal(notifyEmailsBody([{dest: 'd1', events: {onFailure: true}}]), null);
  assert.throws(() => notifyEmailsBody([{dest: EMAIL_DESTINATION, email: 'sem-arroba', events: {onFailure: true}}]), /valid email/);
  assert.throws(() => notifyEmailsBody([{dest: EMAIL_DESTINATION, email: 'a@example.com', events: {}}]), /when to notify/);
  assert.throws(() => notifyEmailsBody([{dest: EMAIL_DESTINATION, email: 'a@example.com', events: {onStreamingBacklog: true}}]), /not sent by email/);
  valid('JobCreateRequest', {...jobRequest({name: 'x', task, schedule: null}), emailNotifications: emails});
  const t = thresholdsBody([{metric: 'RUN_DURATION_SECONDS', warning: '60', timeout: '300'}, {metric: 'STREAMING_BACKLOG_FILES', warning: '10'}]);
  assert.deepEqual(t, {rules: [{metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 60}, {metric: 'STREAMING_BACKLOG_FILES', op: 'GREATER_THAN', value: 10}], warning: 60, timeoutSeconds: 300});
  assert.throws(() => thresholdsBody([{metric: 'STREAMING_BACKLOG_FILES', warning: '10', timeout: '5'}]));
  const saved = {name: 'x', tasks: [], config: {runAs: 'u1', maxConcurrentRuns: 2}};
  assert.deepEqual(jobUpdateRequest(saved, {maxConcurrentRuns: 5}).maxConcurrentRuns, 5);
  assert.equal(jobUpdateRequest(saved, {}).runAs, 'u1');
  assert.equal('queue' in jobUpdateRequest(saved, {}), false);
});
test('tasks of type notebook and pipeline, retries, run now and repair', () => {
  assert.deepEqual(notebookTask({id: 'n', path: '/Workspace/a', parameters: [{key: 'k', value: 'v'}], disabled: true, retries: {max: 1}}), {id: 'n', kind: 'notebook', notebook: {path: '/Workspace/a', parameters: {k: {type: 'string', value: 'v'}}}, retries: {max: 1}, disabled: true});
  assert.throws(() => notebookTask({id: 'n', path: 'relative'}));
  assert.deepEqual(pipelineTask({id: 'p', pipelineId: 'pl', fullRefresh: true}), {id: 'p', kind: 'pipeline', pipeline: {pipelineId: 'pl', fullRefresh: true}});
  assert.equal(retriesBody({max: 0}), null);
  assert.deepEqual(retriesBody({max: -1, minIntervalSeconds: 5, retryOnTimeout: true}), {max: -1, minIntervalSeconds: 5, retryOnTimeout: true});
  assert.deepEqual(runBody({parameters: [{key: 'a', value: '1'}], onlyTasks: ['t1']}), {parameters: {a: '1'}, onlyTasks: ['t1']});
  assert.deepEqual(runBody({}), {});
  assert.deepEqual(repairBody({tasks: 'failed'}), {tasks: 'failed'});
  assert.throws(() => repairBody({tasks: []}));
});
test('job tags: key and optional value, no duplicates, no forbidden characters', () => {
  assert.deepEqual(tagsBody([{key: 'team', value: 'data'}, {key: 'daily', value: ''}, {key: '', value: ''}]), {tags: [{key: 'team', value: 'data'}, {key: 'daily'}]});
  assert.throws(() => tagsBody([{key: 'a'}, {key: 'a'}]));
  assert.throws(() => tagsBody([{key: 'a.b'}]));
  assert.throws(() => tagsBody([{key: '', value: 'x'}]));
});

// DAT-278 (front JOB): parameters in JSON, Clone, Pipeline Schedule and screen proof of the on controls.
import {parametersJson, parametersFromJson, cloneRequest, cloneName, pipelineScheduleRequest, scheduleText} from '../src/services/job-bodies.js';
import {spawnSync} from 'node:child_process';
test('JOB-02: parameters go back and forth between UI and JSON and invalid JSON is refused with reason', () => {
  const rows = [{key: 'dia', value: '2026-11-02'}, {key: '', value: 'ignorado'}, {key: 'limite', value: '10'}];
  assert.equal(parametersJson(rows), '{\n  "dia": "2026-11-02",\n  "limite": "10"\n}');
  assert.deepEqual(parametersFromJson(parametersJson(rows)), [{key: 'dia', value: '2026-11-02'}, {key: 'limite', value: '10'}]);
  assert.deepEqual(parametersFromJson('{"n": 3, "ativo": true}'), [{key: 'n', value: '3'}, {key: 'ativo', value: 'true'}]);
  assert.deepEqual(parametersFromJson('  '), []);
  assert.throws(() => parametersFromJson('[1]'), /JSON object/);
  assert.throws(() => parametersFromJson('{"a": {"b": 1}}'), /value of a/);
  assert.throws(() => parametersFromJson('{"a b": "1"}'), /letters/);
  valid('JobCreateRequest', jobRequest({name: 'x', task: {...task, parameters: parametersFromJson('{"dia": "1"}')}, schedule: null}));
});
test('JOB-10: Clone sends the whole job with the new name and the contract accepted', () => {
  const saved = {name: 'Vendas', description: 'd', tags: ['a'], tasks: [queryTask(task)], schedule: {cron: '0 6 * * *', timezone: 'UTC'}, config: {maxConcurrentRuns: 2, parameters: [{name: 'dia', default: '1'}]}};
  assert.equal(cloneName(' Vendas '), 'Clone of Vendas');
  const body = cloneRequest(saved, cloneName(saved.name));
  valid('JobCreateRequest', body);
  assert.equal(body.name, 'Clone of Vendas'); assert.deepEqual(body.tasks, saved.tasks); assert.deepEqual(body.schedule, saved.schedule); assert.equal(body.maxConcurrentRuns, 2); assert.deepEqual(body.parameters, saved.config.parameters);
  assert.throws(() => cloneRequest(saved, '  '), /name/);
});
test('JOB-14: Pipeline schedule creates a job with pipeline task and the chosen trigger', () => {
  const body = pipelineScheduleRequest({name: 'Vendas ETL', pipelineId: 'p1', schedule: {scheduleType: 'Simple', interval: '1', unit: 'days'}});
  valid('JobCreateRequest', body);
  assert.deepEqual(body.tasks, [{id: 'vendas-etl', kind: 'pipeline', pipeline: {pipelineId: 'p1', fullRefresh: false}}]);
  assert.deepEqual(body.schedule, {cron: '0 0 * * *', timezone: 'UTC'});
  valid('JobCreateRequest', pipelineScheduleRequest({name: 'x', pipelineId: 'p1', schedule: {scheduleType: 'Advanced', cron: '0 6 * * 1-5'}}));
  assert.throws(() => pipelineScheduleRequest({name: '', pipelineId: 'p1', schedule: {scheduleType: 'Simple', interval: '1', unit: 'days'}}));
  assert.equal(scheduleText({cron: '0 */2 * * *'}), 'Every 2 hours'); assert.equal(scheduleText({cron: '5 4 * * 1'}), '5 4 * * 1 (UTC)');
});
import {triggerBodies, triggerText} from '../src/services/job-bodies.js';
test('JOB-04/05/06: File arrival, Continuous and Seconds/Weeks units have seen job trigger and contract accepted', () => {
  const weeks = triggerBodies({triggerType: 'Scheduled', scheduleType: 'Simple', interval: '2', unit: 'weeks'});
  assert.deepEqual(weeks, {schedule: null, trigger: {kind: 'periodic', interval: 2, unit: 'weeks'}});
  valid('JobTrigger', weeks.trigger);
  assert.deepEqual(triggerBodies({scheduleType: 'Simple', interval: '30', unit: 'seconds'}).trigger, {kind: 'periodic', interval: 30, unit: 'seconds'});
  assert.throws(() => triggerBodies({scheduleType: 'Simple', interval: '5', unit: 'seconds'}), /10 to 59 seconds/);
  assert.deepEqual(triggerBodies({scheduleType: 'Simple', interval: '2', unit: 'hours'}), {schedule: {cron: '0 */2 * * *', timezone: 'UTC'}, trigger: null});
  assert.deepEqual(triggerBodies({triggerType: 'Continuous'}), {schedule: null, trigger: {kind: 'continuous'}});
  const files = triggerBodies({triggerType: 'File arrival', url: ' /Volumes/main/vendas/entrada/ ', minTime: '120', waitAfter: ''});
  assert.deepEqual(files.trigger, {kind: 'file_arrival', url: '/Volumes/main/vendas/entrada/', minTimeBetweenTriggersSeconds: 120});
  valid('JobTrigger', files.trigger);
  assert.throws(() => triggerBodies({triggerType: 'File arrival', url: 's3://bucket/x'}), /volume path/);
  assert.throws(() => triggerBodies({triggerType: 'File arrival', url: '/Volumes/a/b/c', waitAfter: '30'}), /60 to 86400/);
  assert.deepEqual(triggerBodies({triggerType: 'None (manual)'}), {schedule: null, trigger: null});
  // Create, edit and pull the trigger: PUT's body takes only one of the two fields.
  const created = jobRequest({name: 'x', task, schedule: {triggerType: 'Continuous'}});
  valid('JobCreateRequest', created); assert.equal(created.schedule, null); assert.deepEqual(created.trigger, {kind: 'continuous'});
  const saved = {name: 'x', tasks: [queryTask(task)], schedule: null, trigger: {kind: 'continuous'}};
  assert.deepEqual(jobUpdateRequest(saved, {name: 'y'}).trigger, {kind: 'continuous'}, 'edit something else keeps the trigger');
  const toCron = jobUpdateRequest(saved, {schedule: {triggerType: 'Scheduled', scheduleType: 'Advanced', cron: '0 6 * * *'}});
  valid('JobCreateRequest', toCron); assert.equal('trigger' in toCron, false); assert.deepEqual(toCron.schedule, {cron: '0 6 * * *', timezone: 'UTC'});
  const removed = jobUpdateRequest(saved, {schedule: null});
  valid('JobCreateRequest', removed); assert.equal(removed.schedule, null); assert.equal('trigger' in removed, false);
  valid('JobCreateRequest', pipelineScheduleRequest({name: 'x', pipelineId: 'p1', schedule: {scheduleType: 'Simple', interval: '1', unit: 'weeks'}}));
  assert.equal(jobRow({ref: {id: 'j'}, tasks: [], revision: 1, trigger: {kind: 'continuous'}}).trigger.kind, 'continuous');
  assert.equal(triggerText({kind: 'periodic', interval: 2, unit: 'weeks'}), 'Every 2 weeks'); assert.equal(triggerText({kind: 'periodic', interval: 1, unit: 'seconds'}), 'Every second');
  assert.equal(triggerText({kind: 'file_arrival', url: '/Volumes/a/b/c'}), 'File arrival: /Volumes/a/b/c'); assert.equal(triggerText({kind: 'continuous'}), 'Continuous');
});
import {forEachBody, taskExtras} from '../src/services/job-bodies.js';
test('JOB-03: Loop over this task sends inputs and competition, invalid entry refusal and the contract accepts the task and iterations', () => {
  assert.deepEqual(forEachBody(' ["BR", "US", 3, true] ', '2'), {inputs: ['BR', 'US', '3', 'true'], concurrency: 2});
  assert.deepEqual(forEachBody('["BR"]', ''), {inputs: ['BR'], concurrency: 1});
  assert.throws(() => forEachBody('BR, US', '1'), /JSON array/);
  assert.throws(() => forEachBody('[]', '1'), /1 to 100 values/);
  assert.throws(() => forEachBody(JSON.stringify(Array.from({length: 101}, (_, i) => i)), '1'), /1 to 100 values/);
  assert.throws(() => forEachBody('[{"a": 1}]', '1'), /text, a number/);
  assert.throws(() => forEachBody('[""]', '1'), /1 to 1,000/);
  assert.throws(() => forEachBody('["a"]', '0'), /1 to 100/);
  assert.throws(() => forEachBody('["a"]', '1.5'), /whole number/);
  const looped = {...queryTask({...task, parameters: [{key: 'regiao', value: '{{input}}'}]}), ...taskExtras({forEach: forEachBody('["BR", "US"]', '2')})};
  valid('JobCreateRequest', jobRequest({name: 'Por região', task: looped, schedule: null}));
  assert.deepEqual(looped.forEach, {inputs: ['BR', 'US'], concurrency: 2});
  valid('JobCreateRequest', jobRequest({name: 'x', task: notebookTask({id: 'nb', path: '/Workspace/a', parameters: [], forEach: {inputs: ['1']}}), schedule: null}));
  assert.equal('forEach' in taskExtras({forEach: undefined}), false, 'Shut down the loop takes forEach from the body');
  valid('JobRunTask', {taskId: 'por-regiao', execution: null, state: 'running', attempt: 1, startedAt: '2026-11-02T10:00:00.000Z', finishedAt: null, nextRetryAt: null, failureCode: null,
    iterations: [{index: 0, input: 'BR', execution: {tenantId: 't', workspaceId: 'w', kind: 'run', id: 'r1', version: '1'}, state: 'succeeded', failureCode: null}, {index: 1, input: 'US', execution: null, state: 'pending', failureCode: null}]});
});
import {gitSourceBody, gitSourceText, GIT_PROVIDERS} from '../src/services/job-bodies.js';
test('JOB-07: Git settings have seen gitSource from the job, without credential in the URL, and PUT without gitSource removes', () => {
  const git = gitSourceBody({provider: 'gitLab', url: ' https://gitlab.com/org/vendas.git ', refKind: 'tag', refValue: ' v1.2 '});
  assert.deepEqual(git, {provider: 'gitLab', url: 'https://gitlab.com/org/vendas.git', reference: {kind: 'tag', value: 'v1.2'}});
  valid('JobGitSource', git);
  for (const [id] of GIT_PROVIDERS) valid('JobGitSource', {...git, provider: id});
  assert.throws(() => gitSourceBody({...git, provider: 'svn'}), /Git provider/);
  assert.throws(() => gitSourceBody({provider: 'gitHub', url: 'https://user:token@github.com/org/repo', refKind: 'branch', refValue: 'main'}), /without a user name or token/);
  assert.equal(check('JobGitSource')({...git, url: 'https://user:token@github.com/org/repo'}), false, 'the contract also refuses to pass the URL');
  assert.throws(() => gitSourceBody({provider: 'gitHub', url: 'http://github.com/org/repo', refKind: 'branch', refValue: 'main'}), /https/);
  assert.throws(() => gitSourceBody({provider: 'gitHub', url: 'https://github.com/org/repo', refKind: 'commit', refValue: 'main'}), /hexadecimal/);
  assert.throws(() => gitSourceBody({provider: 'gitHub', url: 'https://github.com/org/repo', refKind: 'branch', refValue: ' '}), /Enter the branch/);
  const saved = {name: 'x', tasks: [queryTask(task)], schedule: null, config: {gitSource: git}};
  const kept = jobUpdateRequest(saved, {name: 'y'});
  valid('JobCreateRequest', kept); assert.deepEqual(kept.gitSource, git, 'edit something else keeps Git');
  const off = jobUpdateRequest(saved, {gitSource: null});
  valid('JobCreateRequest', off); assert.equal('gitSource' in off, false);
  assert.equal(jobRow({ref: {id: 'j'}, tasks: [], revision: 1, gitSource: git}).config.gitSource.provider, 'gitLab');
  assert.equal(gitSourceText(git), 'GitLab · https://gitlab.com/org/vendas.git · tag v1.2');
});
test('screen proof: front JOB controls on (job and pipeline editor)', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./job-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
import {pythonScriptTask, scriptParameters, scriptParametersText, TASK_TYPE_OF} from '../src/services/job-bodies.js';
test('JOB-01: Python script task sends the path to .py and arguments as text list, and the contract accepts', () => {
  const script = pythonScriptTask({id: 'carga', path: ' /Workspace/Users/a@b.co/carga.py ', args: '["--dia", "{{job.parameters.dia}}", 3, true]', retries: {max: 1, minIntervalSeconds: 0, retryOnTimeout: false}});
  assert.deepEqual(script, {id: 'carga', kind: 'python_script', pythonScript: {path: '/Workspace/Users/a@b.co/carga.py', source: 'WORKSPACE', parameters: ['--dia', '{{job.parameters.dia}}', '3', 'true']}, retries: {max: 1, minIntervalSeconds: 0, retryOnTimeout: false}});
  valid('JobCreateRequest', jobRequest({name: 'Carga', task: script, schedule: null}));
  valid('JobCreateRequest', jobRequest({name: 'Carga', task: pythonScriptTask({id: 'c', path: '/a.py', args: ''}), schedule: null}));
  valid('JobCreateRequest', jobRequest({name: 'Por região', task: pythonScriptTask({id: 'c', path: '/a.py', args: '["{{input}}"]', forEach: forEachBody('["BR"]', '1')}), schedule: null}));
  assert.deepEqual(scriptParameters('  '), []);
  assert.throws(() => pythonScriptTask({id: 'c', path: 'carga.py'}), /full path of a \.py/);
  assert.throws(() => scriptParameters('--dia 1'), /JSON array/);
  assert.throws(() => scriptParameters('{"dia": 1}'), /JSON array/);
  assert.throws(() => scriptParameters('[null]'), /JSON array/);
  assert.throws(() => scriptParameters(JSON.stringify(Array.from({length: 101}, () => 'x'))), /up to 100/);
  // The saved task returns to the screen: the type appears as Python script and arguments return as the typed JSON.
  assert.equal(TASK_TYPE_OF.python_script, 'Python script');
  assert.equal(scriptParametersText(['--dia', '1']), '["--dia","1"]');
  assert.equal(scriptParametersText([]), '');
  // The contract refuses Git source without the job gitSource and a relative path.
  assert.equal(check('JobTask')({id: 'c', kind: 'python_script', pythonScript: {path: 'a.py'}}), false);
});
import {runView} from '../src/services/runs-api.js';
test('DAT-248 (M3 navigation): Physical execution opened by Recents shows name, type and who rotated, coming from server', () => {
  const run = {ref: {tenantId: 't', workspaceId: 'w', kind: 'run', id: 'd2bc4999', version: '3'}, state: 'succeeded', specDigest: 'sha256:' + 'a'.repeat(64), attemptIds: ['attempt-1'], activeAttemptId: null,
    correlation: {requestId: 'req-1', traceId: 'trace-1'}, createdAt: '2026-11-02T12:00:00Z', revision: 3, name: 'Pedidos por região', definitionKind: 'query', runAs: 'ana'};
  valid('Run', run);
  const view = runView({...run, runAsName: 'ana@example.com'});
  assert.deepEqual([view.name, view.type, view.runAs], ['Pedidos por região', 'Query', 'ana@example.com']);
  // Without reading the file, the server sends name null: the screen does not invent name (the title is back to id) and the type continues.
  const hidden = runView({...run, name: null, definitionKind: 'notebook'});
  assert.deepEqual([hidden.name, hidden.type, hidden.runAs], ['', 'Notebook', 'ana']);
  valid('Run', {...run, name: null, definitionKind: 'notebook'});
  assert.equal(runView({...run, definitionKind: 'evaluation_suite'}).type, 'Evaluation suite');
  // Job execution continues Job, with the name of the job.
  assert.deepEqual([runView({...run, type: 'job', name: 'Diária'}).type, runView({...run, type: 'job', name: 'Diária'}).name], ['Job', 'Diária']);
  assert.equal(check('Run')({...run, definitionKind: ''}), false);
});
test('JOB-07: Git provider notebook task goes with source GIT and repository root path; execution brings commit', () => {
  const git = notebookTask({id: 'carga', path: 'etl/carga', source: 'GIT', parameters: []});
  assert.deepEqual(git.notebook, {path: '/etl/carga', source: 'GIT', parameters: {}});
  valid('JobCreateRequest', {name: 'Do Git', schedule: null, gitSource: gitSourceBody({provider: 'gitHub', url: 'https://github.com/org/repo', refKind: 'branch', refValue: 'main'}), tasks: [git]});
  assert.equal('source' in notebookTask({id: 'w', path: '/Workspace/a', source: 'WORKSPACE'}).notebook, false, 'Workspace goes on without source');
  assert.throws(() => notebookTask({id: 'w', path: 'relativo', source: 'WORKSPACE'}));
  valid('JobRunTask', {taskId: 'carga', execution: null, state: 'running', gitCommit: 'a'.repeat(40)});
  assert.equal(check('JobRunTask')({taskId: 'carga', execution: null, state: 'running', gitCommit: 'main'}), false);
});
