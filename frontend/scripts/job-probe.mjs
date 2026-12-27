// Screen test (Node with minimum DOM) of front items JOB (DAT-278): Job page controls and pipeline editor linked to the
// server. Rounded by job-bodies.test.mjs; prints the list of failures and exits with code different from zero if any.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/jobs-and-pipelines'});
const base = new URL('../src/', import.meta.url).href;
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
await new Promise(resolve => setTimeout(resolve, 80));
const {jobDetail, jobPanelModal} = await import(base + 'components/job-detail.js');
const {jobDetailOverlay} = await import(base + 'actions/job-details.js');
const {pagePipeline} = await import(base + 'pages/pipeline.js');
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
// On = the button calls an action and is not turned off.
const enabled = (html, action) => new RegExp(`<button(?![^>]*\\bdisabled\\b)[^>]*data-a="${action}"`).test(html);
const ref = (kind, id) => ({tenantId: 't', workspaceId: 'w', kind, id, version: '1'});
const job = {id: 'j1', name: 'Vendas', owner: 'a@b.co', runAs: 'a@b.co', tasks: [{id: 'carga', name: 'carga', taskType: 'Query', queryId: 'q1', parameters: [{key: 'dia', value: '1'}]}], parameters: [], raw: {config: {}, tasks: []}};

// DAT-342: The refusal to save brings the reason of the server; revision conflict continues asking to reload.
const {jobConflict} = await import(base + 'actions/job-details.js');
const {ApiError} = await import(base + 'real/api.js');
expect(jobConflict(new ApiError(403, {code: 'forbidden', message: 'This job runs as an identity that you cannot use.'})) === 'This job runs as an identity that you cannot use.', 'server reason in job refusal');
expect(jobConflict(new ApiError(404, {code: 'not_found'})) === 'This item was not found or is not available to you.', 'without reason, the phrase of the status');
expect(/Reload it/.test(jobConflict(new ApiError(412, {code: 'precondition_failed'}))), 'conflict asks to recharge');

// JOB-02: UI JSON of the task parameters.
const ui = {tab: 'Tasks', editTask: true, taskDraft: {name: 'carga', taskType: 'Query', existingId: 'carga', parameters: [{key: 'dia', value: '1'}]}, selectedTaskId: 'carga', collapsed: {}};
const tasks = jobDetail({job, status: 'success', ui});
expect(enabled(tasks, 'jobDetailParamsMode'), 'JSON of connected parameters');
const json = jobDetail({job, status: 'success', ui: {...ui, taskDraft: {...ui.taskDraft, paramsMode: 'json', paramsJson: '{"dia": "1"}'}}});
expect(/data-in="jobDetailParamsJson"[^>]*>\{&quot;dia&quot;: &quot;1&quot;\}<\/textarea>/.test(json), 'JSON mode shows the object in a text area');
// JOB-08: Collapse sidebar recolhe e reabre o painel.
expect(enabled(tasks, 'jobDetailSidebar'), 'Collapse sidebar ligado');
const folded = jobDetail({job, status: 'success', ui: {...ui, sidebarCollapsed: true}});
expect(/job-detail-layout is-sidebar-collapsed/.test(folded) && /aria-expanded="false"[^>]*aria-label="Expand sidebar"/.test(folded) && !/Job parameters/.test(folded), 'panel collected shows only the button that reopens');
// JOB-10: Clone in the job menu, with the name dialog.
expect(enabled(jobDetailOverlay({type: 'jobDetailMenu'}), 'jobDetailCloneOpen'), 'Menu clone on');
const clone = jobDetailOverlay({type: 'jobDetailClone', name: 'Clone of Vendas'});
expect(/data-submit="jobDetailCloneConfirm"/.test(clone) && /value="Clone of Vendas"/.test(clone), 'Clone job dialogue with copy name');

// Python script tasks use a .py path and a JSON array of arguments.
expect(/<option value="Python script" >Python script<\/option>/.test(tasks) && !/<option disabled[^>]*>Python script/.test(tasks), 'Python script is a linked choice');
const script = jobDetail({job, status: 'success', ui: {...ui, taskDraft: {name: 'carga', taskType: 'Python script', scriptPath: '/Workspace/carga.py', scriptArgs: '["--dia", "1"]', parameters: []}}});
expect(/<option value="Python script" selected>/.test(script) && /name="scriptPath"[^>]*value="\/Workspace\/carga.py"/.test(script) && /<textarea\b[^>]*name="scriptArgs"[^>]*>\[&quot;--dia&quot;, &quot;1&quot;\]<\/textarea>/.test(script), 'Python script asks for the path and arguments');
expect(!/data-a="jobDetailParamsMode"/.test(script), 'Python script tasks take an argument list without a key/value toggle');

// JOB-04/05/06: On the trigger, File start, Continuous, Seconds and Weeks are choices linked, with the fields of each type.
const panel = type => jobPanelModal(job, {...ui, panel: 'schedule', scheduleDraft: {triggerType: type, scheduleType: 'Simple', interval: '2', unit: 'weeks', url: '/Volumes/a/b/c/'}});
const scheduled = panel('Scheduled');
for (const option of ['File arrival', 'Continuous']) expect(new RegExp(`<option (?:selected)?>${option}</option>`).test(scheduled), `${option} is a connected choice`);
for (const unit of ['seconds', 'weeks']) expect(new RegExp(`<option value="${unit}" (?:selected)?>`).test(scheduled), `unidade ${unit} ligada`);
expect(!/<option[^>]*disabled/.test(scheduled.slice(scheduled.indexOf('jobDetailSaveSchedule'))), 'no trigger option is turned off');
const files = panel('File arrival');
expect(/name="url"[^>]*value="\/Volumes\/a\/b\/c\/"/.test(files) && /name="minTime"/.test(files) && /name="waitAfter"/.test(files) && !/name="interval"/.test(files), 'File start asks for volume folder and times');
expect(!/name="interval"/.test(panel('Continuous')), 'Continued doesn\'t ask for a break');

// JOB-03: Loop over this task connects the task loop, with Inputs and Concurrency in the editor; in executions, each value appears below the task.
expect(enabled(tasks, 'jobDetailLoopTask') && /data-a="jobDetailLoopTask" aria-pressed="false"/.test(tasks) && !/name="loopInputs"/.test(tasks), 'Loop over this task connected and unscheduled');
const looping = jobDetail({job, status: 'success', ui: {...ui, taskDraft: {...ui.taskDraft, loop: true, loopInputs: '["BR", "US"]', loopConcurrency: '2'}}});
expect(/aria-pressed="true"/.test(looping) && /<textarea\b[^>]*name="loopInputs" data-in="jobDetailField" data-field="loopInputs"[^>]*>\[&quot;BR&quot;, &quot;US&quot;\]<\/textarea>/.test(looping) && /name="loopConcurrency"[^>]*value="2"/.test(looping), 'loop shows Inputs and Concurrency');
const pipelineTaskUi = jobDetail({job, status: 'success', ui: {...ui, taskDraft: {...ui.taskDraft, taskType: 'Pipeline'}}});
expect(/data-a="jobDetailLoopTask" aria-pressed="false" disabled title="A pipeline task/.test(pipelineTaskUi), 'Pipeline task tells why not loop');
const {pageRunsView} = await import(base + 'components/runs-view.js');
const loopRun = {ref: ref('run', 'jr1'), type: 'job', jobId: 'j1', name: 'Vendas', state: 'running', revision: 1, attemptIds: [], activeAttemptId: null, createdAt: '2026-11-02T10:00:00.000Z', tasks: [{taskId: 'carga', execution: null, state: 'running', attempt: 1, iterations: [{index: 0, input: 'BR', execution: ref('run', 'it-0'), state: 'succeeded', failureCode: null}, {index: 1, input: 'US', execution: null, state: 'pending', failureCode: null}]}]};
const runDetail = pageRunsView({status: 'success', items: [], columns: [], detail: {status: 'success', id: 'jr1', run: loopRun}});
expect(/<tr class="run-iteration"><td>Iteration 1: BR<\/td><td>Succeeded<\/td><td><\/td><td><button class="btn" data-a="runsResult" data-run="it-0"/.test(runDetail) && /Iteration 2: US<\/td><td>Pending/.test(runDetail), 'execution shows each iteration with the result of which finished');

// Navigation (#394): the run open in the job Runs tab turns the run page inside the job, with loop iterations.
const {S} = await import(base + 'core/store.js');
const {runsState} = await import(base + 'actions/runs.js');
const {pageJobs} = await import(base + 'pages/jobs.js');
const {JC} = await import(base + 'actions/job-config.js');
location.hash = '#/jobs-and-pipelines?id=j1&tab=Runs';
S.ui.jobDetail = {...(S.ui.jobDetail || {}), job: {id: 'j1', name: 'Vendas'}};
JC.jobDetailRunOpen({dataset: {id: 'jr1'}});
expect(location.hash === '#/jobs-and-pipelines?id=j1&run=jr1', `Job runs opens execution inside job (${location.hash})`);
const savedRoute = [S.ui.route, S.ui.params];
S.ui.route = 'jobs-and-pipelines'; S.ui.params = {id: 'j1', run: 'jr1'}; runsState().detail = {status: 'success', id: 'jr1', run: loopRun};
const jobRun = pageJobs();
expect(/job-run-page/.test(jobRun) && /run-details-page/.test(jobRun) && /Iteration 2: US/.test(jobRun), 'job execution page shows iterations');
[S.ui.route, S.ui.params] = savedRoute; runsState().detail = null;

// JOB-07: Add Git settings opens the Git information; with Git saved, the panel displays the repository and offers Edit and Remove.
expect(/data-a="jobDetailPanel" data-value="git"[^>]*>Add Git settings</.test(tasks) && enabled(tasks, 'jobDetailPanel" data-value="git'), 'Add Git settings ligado');
const gitSource = {provider: 'gitHub', url: 'https://github.com/org/vendas', reference: {kind: 'branch', value: 'main'}};
const gitJob = {...job, raw: {...job.raw, config: {gitSource}}};
const gitPanel = jobPanelModal(gitJob, {...ui, panel: 'git', draft: {provider: 'gitHub', url: gitSource.url, refKind: 'commit', refValue: ''}});
expect(/data-submit="jobDetailSavePanel"/.test(gitPanel) && /<select\b[^>]*name="provider"[^>]*>.*<option value="awsCodeCommit"/.test(gitPanel) && /name="url"[^>]*value="https:\/\/github.com\/org\/vendas"/.test(gitPanel) && /<option value="commit" selected>/.test(gitPanel) && /<span>Commit<\/span><input\b[^>]*name="refValue"/.test(gitPanel), 'Git information pede provedor, URL e branch/tag/commit');
expect(enabled(gitPanel, 'jobDetailGitRemove'), 'Remove Git settings on when Git is saved');
const gitSide = jobDetail({job: gitJob, status: 'success', ui});
expect(/GitHub · https:\/\/github.com\/org\/vendas · branch main/.test(gitSide) && /data-value="git"[^>]*>Edit Git settings</.test(gitSide), 'job panel shows repository');

// JOB-14/15/16: Schedule, Share and Favorite in the pipeline editor.
const draft = {name: 'Vendas ETL', catalog: 'workspace', schema: 'default', sources: [{id: 'a', name: 'a', sql: 'SELECT 1 AS n', columns: [{name: 'n', type: 'integer', nullable: false}]}]};
const pipeline = {status: 'ready', id: 'p1', isNew: false, draft, fileId: 'a', tab: 'editor', updates: [], events: [], favorite: true};
const page = pagePipeline(pipeline);
for (const action of ['plFavorite', 'plShare', 'plSchedule']) expect(enabled(page, action), `${action} connected to editor`);
expect(/data-a="plFavorite" aria-pressed="true"/.test(page), 'bookmark marked comes from server');
const fresh = pagePipeline({...pipeline, id: '', isNew: true});
const button = (html, cls) => html.match(new RegExp('<button[^>]*class="[^"]*' + cls + '"[^>]*>'))?.[0] ?? '';
for (const cls of ['pl-run-main', 'pl-dry']) {
  expect(/disabled/.test(button(fresh, cls)) && /title="Save the pipeline \(Ctrl\+S\)/.test(button(fresh, cls)), cls + ': pipeline nova desabilita e diz que falta salvar');
  expect(/title="Save your changes/.test(button(pagePipeline({...pipeline, dirty: true}), cls)), cls + ': com alteração pendente diz que falta salvar');
}
for (const action of ['plFavorite', 'plShare', 'plSchedule']) expect(!enabled(fresh, action), `${action} waits for the pipeline to be created`);
const schedules = pagePipeline({...pipeline, dialog: {kind: 'schedule', status: 'ready', pipelineName: 'Vendas ETL', jobs: [{id: 'j9', name: 'Vendas ETL', label: 'Every day'}], form: {name: 'Vendas ETL', scheduleType: 'Simple', interval: '1', unit: 'days', cron: ''}}});
expect(/href="#\/jobs-and-pipelines\?id=j9"/.test(schedules) && /data-submit="plScheduleForm"/.test(schedules), 'Schedule lists the jobs of the pipeline and creates another');

// JOB-13: Editor controls (file tabs, split, menus, bottom panel, navigation bar, palette, pipeline code).
const two = {...draft, sources: [...draft.sources, {id: 'b', name: 'b', sql: 'SELECT n FROM a', columns: [{name: 'n', type: 'integer', nullable: false}]}]};
const editor = pagePipeline({...pipeline, draft: two, tabs: ['a', 'b']});
for (const action of ['plCloseFile', 'plSplit', 'plTabMenu', 'plBottomMenu', 'plHideNav', 'plPalette']) expect(enabled(editor, action), `${action} connected to editor`);
expect(/data-a="plTab" aria-label="Pipeline code" data-value="code"/.test(editor), 'Pipeline code opens pipeline code');
expect((editor.match(/data-a="plCloseFile"/g) || []).length === 2, 'a Close file tab by open file');
const split = pagePipeline({...pipeline, draft: two, tabs: ['a', 'b'], splitId: 'b'});
expect((split.match(/data-editor-key="pipeline:p1:/g) || []).length === 2 && /pl-panes is-split/.test(split), 'Add split view shows the second file next door');
expect(/pl-no-file/.test(pagePipeline({...pipeline, tabs: []})), 'without tab open editor is empty');
expect(/data-a="plTabAction" data-value="others"/.test(pagePipeline({...pipeline, draft: two, tabs: ['a', 'b'], tabMenu: true})), 'Tab actions opens tab menu');
const bottomPanel = pagePipeline({...pipeline, tab: 'tables', bottomMenu: true});
expect(enabled(bottomPanel, 'plBottom') && /data-a="plBottom" data-value="close"/.test(bottomPanel), 'Expand e Close agem no painel aberto');
expect(/pl-bottom-expanded/.test(pagePipeline({...pipeline, tab: 'updates', bottomExpanded: true})), 'Expand bottom panel amplia o painel');
const palette = pagePipeline({...pipeline, dialog: {kind: 'palette', query: 'dry'}});
expect(/data-a="plPaletteRun" data-cmd="plDryRun"/.test(palette) && !/data-cmd="plSave"/.test(palette), 'palette filters actions by text');
expect(/pl-code-json/.test(pagePipeline({...pipeline, tab: 'code', saved: {id: 'p1', definition: {name: 'Vendas ETL'}}})), 'Pipeline code shows the saved definition');
// JOB-20: Tab Table with pipeline tables and state of the last update.
expect(/data-a="plTab" data-value="tables"/.test(page) && !/<button[^>]*disabled[^>]*>Tables</.test(page), 'aba Tables ligada');
const tables = pagePipeline({...pipeline, tab: 'tables', graph: {updateId: 'u1', nodes: [{name: 'a', state: 'completed', rowsWritten: 3, durationMs: 1200}]}});
expect(/href="#\/catalog\?table=workspace\.default\.a"/.test(tables) && />3</.test(tables), 'Tables lists the table with the catalog link and lines');
// JOB-17/18/21/22: Connect, Dry run, Run file, table selection and compute.
for (const action of ['plConnect', 'plDryRun', 'plRunFile']) expect(enabled(page, action), `${action} ligado`);
expect(enabled(pagePipeline({...pipeline, runMenu: true}), 'plSelectTables'), 'Run pipeline with table selection ligado');
expect(!enabled(pagePipeline({...pipeline, dirty: true}), 'plDryRun'), 'Dry run espera salvar');
const choose = pagePipeline({...pipeline, dialog: {kind: 'selection', names: ['a']}});
expect(/data-in="plSelectionField" data-name="a" checked/.test(choose) && enabled(choose, 'plSelectionRun'), 'selection of tables with Refresh selection');
const connect = pagePipeline({...pipeline, connectMenu: true, pools: [{id: 'pool-1', name: 'Python'}], draft: {...draft, compute: {kind: 'pool', poolId: 'pool-1'}}});
expect(/data-a="plCompute" data-value="pool:pool-1"/.test(connect) && /aria-checked="true" data-a="plCompute" data-value="pool:pool-1"/.test(connect), 'Connect lists the computer and marks the chosen one');
const set = pagePipeline({...pipeline, tab: 'settings', pools: [{id: 'pool-1', name: 'Python'}]});
expect(/<select data-in="plField" data-field="compute"[^>]*>/.test(set) && /value="pool:pool-1"/.test(set), 'Settings > Compute ligado');

// JOB-07: notebook task with Source Workspace or Git provider; without Git settings, the screen tells what is missing and opens the Git panel.
const notebookUi = source => ({...ui, taskDraft: {name: 'carga', taskType: 'Notebook', notebookPath: '/etl/carga', notebookSource: source, parameters: []}});
const workspaceTask = jobDetail({job, status: 'success', ui: notebookUi('WORKSPACE')});
expect(/<select\b[^>]*name="notebookSource" data-in="jobDetailField" data-field="notebookSource" ><option value="WORKSPACE" selected>Workspace<\/option><option value="GIT" >Git provider<\/option><\/select>/.test(workspaceTask), 'Powered-up laptop source in Workspace');
const noGit = jobDetail({job, status: 'success', ui: notebookUi('GIT')});
expect(/<option value="GIT" selected>Git provider/.test(noGit) && /Add the job&#39;s Git settings|Add the job's Git settings/.test(noGit) && enabled(noGit, 'jobDetailPanel') && /data-a="jobDetailPanel" data-value="git"/.test(noGit), 'Git provider without Git settings leads to Git panel');
const withGit = jobDetail({job: {...job, raw: {...job.raw, config: {gitSource: {provider: 'gitHub', url: 'https://github.com/org/repo', reference: {kind: 'branch', value: 'main'}}}}}, status: 'success', ui: notebookUi('GIT')});
expect(/placeholder="\/notebooks\/etl"/.test(withGit) && /root of the repository/.test(withGit) && !/Add the job/.test(withGit), 'with Git settings the path is from the root of the repository');
const gitRun = {ref: ref('run', 'jr2'), type: 'job', jobId: 'j1', name: 'Vendas', state: 'running', revision: 1, attemptIds: [], activeAttemptId: null, createdAt: '2026-11-02T10:00:00.000Z', tasks: [{taskId: 'carga', execution: ref('notebook-execution', 'e1'), state: 'running', attempt: 1, gitCommit: '0123456789abcdef0123456789abcdef01234567'}]};
const gitRunDetail = pageRunsView({status: 'success', items: [], columns: [], detail: {status: 'success', id: 'jr2', run: gitRun}});
expect(/<small class="run-git-commit" title="0123456789abcdef0123456789abcdef01234567">Git commit 0123456<\/small>/.test(gitRunDetail), 'execution shows Git commit for each task');
// JOB-19: File language (SQL ? Python) linked; .py appears with table name and without Detect columns.
expect(enabled(page, 'plLanguage') && /data-a="plLanguage"[^>]*>SQL</.test(page), 'file language on');
const pyDraft = {...draft, sources: [{id: 'a', name: 'a', language: 'python', sql: '@dp.table\ndef a():\n    return []', columns: [{name: 'n', type: 'integer', nullable: false}]}]};
const pyPage = pagePipeline({...pipeline, draft: pyDraft});
expect(/<span>a\.py<\/span>/.test(pyPage) && /data-a="plLanguage"[^>]*>Python</.test(pyPage) && !/data-a="plDetect"/.test(pyPage), 'Python file in editor');
const newFile = pagePipeline({...pipeline, dialog: {kind: 'file', name: 'b', language: 'python'}});
expect(/data-field="language"/.test(newFile) && /<option value="python" selected>Python<\/option>/.test(newFile), 'New file chooses language');
// JOB-22: Mode is a connected choice; continuous pipeline saved non-book (says why) and continuous update is checked.
const modes = pagePipeline({...pipeline, tab: 'settings', draft: {...draft, mode: 'continuous'}});
expect(/<select data-in="plField" data-field="mode"(?![^>]*disabled)[^>]*>/.test(modes) && /<option value="continuous" selected>/.test(modes), 'Mode continuous ligado');
const live = pagePipeline({...pipeline, saved: {id: 'p1', definition: {...draft, mode: 'continuous'}}, running: true, tab: 'updates', updates: [{id: 'u1', state: 'running', continuous: true, fullRefresh: false, createdAt: '2026-11-02T10:00:00.000Z', finishedAt: null, nodes: []}]});
expect(/data-a="plSchedule"[^>]*disabled title="A continuous pipeline/.test(live) && /Running continuously/.test(live) && /Refresh · Continuous/.test(live), 'continuous: Schedule explains, status and type');

// R3B: Job notifications offers "Email address" (emailNotifications from the job) and the destinations that one can use (Slack, Teams, PagerDuty...).
const destinations = [{id: 'pd-1', name: 'Plantão', type: 'pagerduty'}, {id: 'teams-1', name: 'Canal', type: 'teams'}];
const notifyPanel = jobPanelModal(job, {...ui, panel: 'notifications', draft: {scope: 'job', status: 'ready', destinations, rows: [{dest: '@email', email: 'ops@example.com', events: {onFailure: true}}, {dest: 'pd-1', events: {onStart: true}}]}});
expect(/<option value="@email" selected>Email address<\/option>/.test(notifyPanel) && /<input\b[^>]*type="email" name="email"[^>]*value="ops@example.com"/.test(notifyPanel), 'Email address with address field');
expect(/Plantão · PagerDuty/.test(notifyPanel) && /Canal · Microsoft Teams/.test(notifyPanel), 'PagerDuty and Microsoft Teams destinations in the list');
const noDestinations = jobPanelModal(job, {...ui, panel: 'notifications', draft: {scope: 'job', status: 'ready', destinations: [], rows: []}});
expect(enabled(noDestinations, 'jobDetailNotifyAdd'), 'Add notification connected even without destination (Email address)');
const taskNotify = jobPanelModal(job, {...ui, panel: 'notifications', draft: {scope: 'task', status: 'ready', destinations, rows: [{dest: '', events: {}}]}});
expect(!/value="@email"/.test(taskNotify), 'notification of the task gets the system destinations');

// DAT-248 (WSP-02): job implanted by a bundle, as in reference. Locked (UI_LOCKED): warning with YAML, Disconnect from source in
// header, Edit trigger, Pause, Delete and the rest of editing turned off; run continues. Development of the person himself: on edition and the
// Warning says it goes to YAML. Disconnect asks for confirmation with the red button.
const timed = {...job, scheduleState: 'active', raw: {config: {}, tasks: [], schedule: {cron: '0 6 * * *', timezone: 'UTC'}}};
const link = (extra = {}) => ({folderId: 'b1', name: 'vendas_etl', target: 'prod', mode: 'production', resourceKey: 'carga', file: 'resources/carga.job.yml', fileId: 'f-carga', editMode: 'UI_LOCKED', writesYaml: false, deployedAt: '2026-11-02T12:00:00Z', ...extra});
const lockedUi = {tab: 'Tasks', collapsed: {}, bundle: link()};
const locked = jobDetail({job: timed, status: 'success', ui: lockedUi});
expect(/class="job-detail-bundle" role="note"><p>This job was deployed by the bundle vendas_etl to prod\./.test(locked) && /href="#\/editor\?id=file-f-carga">Open resources\/carga\.job\.yml<\/a>/.test(locked), 'bundle warning with YAML link');
expect(enabled(locked, 'jobDetailDisconnectOpen'), 'Discrect from source connected to header');
for (const action of ['jobDetailSchedule', 'jobDetailAddTask', 'jobDetailRemoveSchedule']) expect(!enabled(locked, action), `${action} off on locked job`);
expect(!/data-a="jobDetailEditName"/.test(locked), 'locked job name does not open edit');
expect(/<button(?![^>]*\bdisabled\b)[^>]*data-a="jobDetailRunNow"|data-a="jobDetailRun"(?![^>]*disabled)/.test(locked), 'Run now continua ligado');
const lockedTask = jobDetail({job: timed, status: 'success', ui: {...lockedUi, editTask: true, selectedTaskId: 'carga', taskDraft: {...job.tasks[0], existingId: 'carga', readOnly: true}}});
expect(/This task was deployed as part of a bundle, avoid editing this copy, instead edit the source and redeploy the bundle\./.test(lockedTask), 'warning of reference in task');
expect(enabled(lockedTask, 'jobDetailCancelTask') && enabled(lockedTask, 'jobDetailRunTask') && !enabled(lockedTask, 'jobDetailCloneTask'), 'task locked: closes and rotates, does not change');
S.ui.jobDetail = {...lockedUi, job: timed};
expect(!enabled(jobDetailOverlay({type: 'jobDetailMenu'}), 'jobDetailDeleteOpen') && enabled(jobDetailOverlay({type: 'jobDetailMenu'}), 'jobDetailCloneOpen'), 'Delete Job Off and Clone On in the Locked Job');
const confirm = jobDetailOverlay({type: 'jobDetailDisconnect'});
expect(/data-submit="jobDetailDisconnect"/.test(confirm) && /class="btn danger" type="submit" >Disconnect</.test(confirm) && /next deploy of the bundle to prod overwrites your changes/.test(confirm), 'Disconnect dialog with red button');
const dev = jobDetail({job: timed, status: 'success', ui: {...lockedUi, bundle: link({target: 'dev', mode: 'development', writesYaml: true})}});
expect(enabled(dev, 'jobDetailSchedule') && /data-a="jobDetailEditName"/.test(dev) && /also written to resources\/carga\.job\.yml/.test(dev), 'person development: editing on and the warning says it goes to YAML');
const loose = jobDetail({job: timed, status: 'success', ui: {...lockedUi, bundle: link({editMode: 'EDITABLE'})}});
expect(enabled(loose, 'jobDetailSchedule') && !/data-a="jobDetailDisconnectOpen"/.test(loose) && /job-detail-bundle is-editable/.test(loose), 'disconnected: edit on, without button');
S.ui.jobDetail = null;

// E6-09: Start tabular opens the returned Run. File opens the connector selector.
const {JA,jobsState}=await import(base+'actions/jobs.js');
const {ingestionApi}=await import(base+'services/ingestion-api.js');
const originalConnector=ingestionApi.connector,originalStart=ingestionApi.start,originalRestart=ingestionApi.restartObjects;
const jobRows=jobsState().items;
try{
 S.ui.route='jobs-and-pipelines';S.ui.params={};location.hash='#/jobs-and-pipelines';
 const c={id:'connector-proof',type:'Ingestion pipeline',canStart:true};
 jobsState().items=[c];
 let adapter='odata',sent;
 ingestionApi.connector=async id=>({ref:ref('connector',id),adapter});
 ingestionApi.start=async connector=>{sent=connector;return {ref:ref('run','run-from-connector')};};
 await JA.jobsStart({dataset:{kind:'ingestion',id:c.id}});
 expect(sent?.ref.id===c.id&&location.hash==='#/runs?id=run-from-connector&kind=run','Start OData opens server run');
 ingestionApi.restartObjects=async()=>null;
 adapter='file';location.hash='#/jobs-and-pipelines';sent=null;
 await JA.jobsStart({dataset:{kind:'ingestion',id:c.id}});
 expect(!sent&&location.hash==='#/data-ingestion?connectors=true&id=connector-proof&start=true','File start opens the choice for the existing connector');
 ingestionApi.restartObjects=async()=>({ref:ref('object-storage-ingestion','batch-proof')});
 location.hash='#/jobs-and-pipelines';
 await JA.jobsStart({dataset:{kind:'ingestion',id:c.id}});
 expect(location.hash==='#/data-ingestion?connectors=true&id=connector-proof&batch=batch-proof','Start S3 opens the read progress on the same connector');
}finally{
 ingestionApi.connector=originalConnector;ingestionApi.start=originalStart;ingestionApi.restartObjects=originalRestart;
 jobsState().items=jobRows;
}

console.log(JSON.stringify({failures}));
process.exit(failures.length ? 1 : 0);
