// Draws the DAT-101 job, runs and compute pieces with sample data and checks that they do not fall and show the expected texts.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/jobs-and-pipelines?id=j1'});
const base = new URL('../src/', import.meta.url).href;
const {S} = await import(base + 'core/store.js');
const {sessionInfo} = await import(base + 'core/session-info.js');
sessionInfo.set({email: 'a@b.co', principal: {workspaceId: 'w', subjectId: 's', tenantId: 't'}, logout() {}});
await import(base + 'product/boot.js');
const failures = [];
const expect = (ok, text) => { if (!ok) failures.push(text); };
const {jobDetail, jobPanelModal} = await import(base + 'components/job-detail.js');
const job = {id: 'j1', name: 'Job A', owner: 'a@b.co', runAs: 'a@b.co', tags: [], parameters: [{key: 'p', value: '1'}], tasks: [{id: 't1', name: 't1', taskType: 'Notebook', notebookPath: '/Workspace/x', parameters: [], retries: {max: 2, minIntervalSeconds: 5}, disabled: true}, {id: 't2', name: 't2', taskType: 'Pipeline', pipelineId: 'p1', parameters: []}], raw: {config: {maxConcurrentRuns: 3, health: {rules: [{metric: 'RUN_DURATION_SECONDS', op: 'GREATER_THAN', value: 60}]}, notifications: {onFailure: ['d1']}}, tasks: []}};
const ui = {tab: 'Tasks', key: 'j1', collapsed: {}, job, taskSearch: '', pipelines: [{id: 'p1', name: 'Pipe'}], editTask: true, taskDraft: {...job.tasks[0], existingId: 't1'}, selectedTaskId: 't1'};
let html = jobDetail({job, status: 'success', ui, notebooks: [], runs: null});
for (const text of ['Run task', 'Enable task', 'Edit run as', 'Edit parameters', 'Swap', 'Add tag', 'Edit metric thresholds', 'Edit notifications', 'Edit permissions', 'Edit advanced settings', 'Maximum concurrent runs: 3', 'Run now', 'Additional run options', 'Retries', 'Search tasks', 'Notebook']) expect(html.includes(text), 'job page lacks ' + text);
const runs = [{id: 'r1', state: 'failed', startTime: '2026-10-25T10:00:00Z', endTime: '2026-10-25T10:01:00Z', name: 'Job A', jobId: 'j1', type: 'Job', runAs: 'a@b.co', launched: 'Manually', duration: 60000, errorCode: 'X', parameters: 'p=1'}];
html = jobDetail({job, status: 'success', ui: {...ui, tab: 'Runs', runsStatus: 'success', editTask: false, runsColumnsOpen: true}, notebooks: [], runs});
for (const text of ['Run as', 'Launched', 'Run parameters', 'Customize columns', 'Repair run']) expect(html.includes(text), 'runs tab lacks ' + text);
const panels = {
  runAs: {query: '', suggestions: [], current: 'x'}, parameters: {rows: [{key: 'a', value: 'b'}]}, tags: {rows: [{key: 'k', value: ''}], keys: ['k']},
  thresholds: {scope: 'job', rows: [{metric: 'RUN_DURATION_SECONDS', warning: '10', timeout: '20'}]}, notifications: {scope: 'job', status: 'ready', destinations: [{id: 'd1', name: 'Mail', type: 'email'}], rows: [{dest: 'd1', events: {onFailure: true}}]},
  advanced: {max: '1', queue: true}, compute: {kind: 'pool', pools: [{id: 'c1', name: 'W'}], poolId: 'c1', status: 'ready'}, runSettings: {rows: [], tasks: [{id: 't1', name: 't1', checked: true}]}, retries: {max: '1', interval: '0'},
};
const titles = {runAs: 'Change run as', parameters: 'Job parameters', tags: 'Tags', thresholds: 'metric thresholds', notifications: 'Edit notifications', advanced: 'Advanced settings', compute: 'Swap compute', runSettings: 'Run now with different settings', retries: 'Retries'};
for (const [kind, draft] of Object.entries(panels)) {
  try { const out = jobPanelModal(job, {...ui, panel: kind, draft}); expect(out.toLowerCase().includes(titles[kind].toLowerCase()), 'panel ' + kind + ' lacks its title'); }
  catch (error) { failures.push('panel ' + kind + ' throws ' + error.message); }
}
for (const kind of ['schedule', 'description']) { try { expect(jobPanelModal(job, {...ui, panel: kind, scheduleDraft: {triggerType: 'None (manual)'}}).includes(kind === 'schedule' ? 'Schedules' : 'Description'), kind + ' modal'); } catch (error) { failures.push(kind + ' throws ' + error.message); } }
// Runs page
const {pageRunsView} = await import(base + 'components/runs-view.js');
const {runsState} = await import(base + 'actions/runs.js');
const u = runsState();
Object.assign(u, {status: 'ready', items: [{ref: {id: 'r1'}, state: 'succeeded_with_failures', attemptIds: [], createdAt: new Date().toISOString(), revision: 1, jobName: 'Job A', jobId: 'j1', type: 'job', runAs: 'a@b.co', trigger: 'scheduled', errorCode: 'E1'}], start: '', end: '', menu: 'name', options: {names: ['Job A'], runAs: [], errorCodes: ['E1']}, columnsOpen: true});
html = pageRunsView(u);
for (const text of ['Name', 'Pipelines', 'Run as', 'Run status', 'Error code', 'Succeeded with failures', 'Job A', 'Scheduled', 'Customize columns', 'Run parameters']) expect(html.includes(text), 'runs page lacks ' + text);
// Dialogs
const {objectPermissionsDialog} = await import(base + 'components/object-permissions.js');
html = objectPermissionsDialog({kind: 'job', id: 'j1', name: 'Job A', status: 'success', levels: [['view', 'Can view'], ['run', 'Can manage run'], ['manage', 'Can manage']], draft: [{kind: 'human', principalId: 's', label: 'a@b.co', level: 'owner', owner: true, locked: true}, {kind: 'group', principalId: 'g', label: 'Team', level: 'view'}]});
for (const text of ['Permission Settings for:', 'Is Owner', 'Can view', 'Select user, group or service principal', 'Cancel', 'Save']) expect(html.includes(text), 'permission dialog lacks ' + text);
const {computeWarehouseDetail} = await import(base + 'components/compute-warehouse-detail.js');
html = computeWarehouseDetail({warehouse: {id: 'w1', name: 'W', status: 'Running', capabilities: {}}, ui: {tab: 'connection', connection: {status: 'success', id: 'w1', data: {hostname: 'h', port: '443', httpPath: '/p', jdbcUrl: 'jdbc:databricks://h:443', oauthUrl: 'https://h/oidc'}}}});
for (const text of ['Server hostname', 'Port', 'HTTP path', 'JDBC URL', 'OAuth URL', 'Tableau', 'Power BI', 'dbt', 'Python', 'Java', 'Node.js', 'Go', 'More tools']) expect(html.includes(text), 'connection tab lacks ' + text);
expect(!/computeWarehouseConnectTool[^>]*disabled/.test(html), 'tool buttons are still disabled');
const {serverlessMenu} = await import(base + 'components/compute-serverless-overlays.js');
expect(!/disabled[^>]*>Edit permissions/.test(serverlessMenu({kind: 'actions', id: 'x'})), 'Edit permissions is disabled');
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('DAT-101 probe ok');
process.exit(0);
