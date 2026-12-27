import { arr, bool, common, en, id, int, literal, nullable, obj, ref, resource, str, time } from './common.mjs';
const fixed = (kind, pattern) => obj({ tenantId: id, workspaceId: id, kind: literal(kind), id, version: { type: 'string', pattern } });
const destinations = { ...arr(id,0,3), uniqueItems: true };
const runParameters={type:'object',maxProperties:100,propertyNames:{pattern:'^[A-Za-z0-9_.-]{1,128}$'},additionalProperties:{type:'string',maxLength:100000}};
const taskSelection={...arr(id,1,50),uniqueItems:true};
const notify = { onStart: destinations, onSuccess: destinations, onFailure: destinations, onDurationWarning: destinations, noAlertForSkipped: bool, noAlertForCanceled: bool };
// R2A (SQL-05): e-mails warned at each execution event (Schedule Notifications and Reference email_notifications). The shipment goes through SMTP of a
// e-mail destination that savers can use, such as Notify with alert people; Without that fate the rescue refuses with motive.
const emails = { ...arr({ type: 'string', format: 'email', maxLength: 254 }, 0, 20), uniqueItems: true };
const emailNotify = { onStart: emails, onSuccess: emails, onFailure: emails, onDurationWarning: emails };
const settings = {
  runAs: id, parameters: arr(obj({name: {type:'string',pattern:'^[A-Za-z0-9_.-]{1,128}$'}, default: {type:'string',maxLength:100000}}),0,100),
  notifications: obj(notify,Object.keys(notify)),
  emailNotifications: obj(emailNotify,Object.keys(emailNotify)),
  health: obj({rules: arr(obj({metric:literal('RUN_DURATION_SECONDS'),op:literal('GREATER_THAN'),value:int(1,2147483647)}),0,1),durationWarningSeconds:int(1,2147483647)},['rules','durationWarningSeconds']),
  timeoutSeconds:int(0,2147483647), maxConcurrentRuns:int(0,1000), queue:obj({enabled:bool}),
  compute:{oneOf:[obj({kind:literal('serverless'),performanceOptimized:bool},['performanceOptimized']),obj({kind:literal('pool'),poolId:id})]},
  // DAT-278 (JOB-07): Job Git settings. Only configuration; bringing provider code depends on Git (WSP-01) folders.
  gitSource:ref('JobGitSource'),
};
const taskSettings = {
  runtime:ref('RuntimeSelection'),
  disabled: bool, timeoutSeconds: int(0,2147483647),
  retries: obj({max:int(-1,100),minIntervalSeconds:int(0,86400),retryOnTimeout:bool},['minIntervalSeconds','retryOnTimeout']),
  notifications: obj({onStart:destinations,onSuccess:destinations,onFailure:destinations,onDurationWarning:destinations,alertOnLastAttempt:bool},['onStart','onSuccess','onFailure','onDurationWarning','alertOnLastAttempt']),
  metricThresholds: obj({rules:arr(obj({metric:literal('RUN_DURATION_SECONDS'),op:literal('GREATER_THAN'),value:int(1,2147483647)}),0,1),timeoutSeconds:nullable(int(0,2147483647))},['timeoutSeconds']),
  // DAT-278 (JOB-03): Loop over this task. An execution by input value, with {{input}}} swapped in the parameters, up to concurrency at the same time.
  forEach: obj({inputs:arr(str(1000),1,100),concurrency:int(1,100)},['concurrency']),
};
export const jobs = {
  JobTask: { oneOf: [
    // R2A (SQL-05): latestVersion runs the latest saved version of the query on each run (Schedule SQL Editor); without it, the fixed version.
    obj({ id, kind: literal('query'), query: fixed('query', '^[1-9][0-9]{0,8}$'), latestVersion: bool, parameters: ref('ParameterValues'), budget: ref('Budget'), ...taskSettings }, ['latestVersion', ...Object.keys(taskSettings)]),
    obj({ id, kind: literal('pipeline'), pipeline: fixed('pipeline', '^v[1-9][0-9]{0,8}$'), parameters: ref('ParameterValues'), budget: ref('Budget'), ...taskSettings }, Object.keys(taskSettings)),
    obj({id,kind:literal('notebook'),notebook:obj({path:{type:'string',pattern:'^/',maxLength:1024},source:en('WORKSPACE','GIT'),parameters:ref('ParameterValues')},['source','parameters']),...taskSettings},Object.keys(taskSettings)),
    obj({id,kind:literal('pipeline'),pipeline:obj({pipelineId:id,fullRefresh:bool}),...taskSettings},Object.keys(taskSettings)),
    // DAT-248 (JOB-01): Python script, such as the reference spark_python_task: a .py file of workspace with command line parameters (sys.argv).
    obj({id,kind:literal('python_script'),pythonScript:obj({path:{type:'string',pattern:'^/',maxLength:1024},source:en('WORKSPACE','GIT'),parameters:arr({type:'string',maxLength:10000},0,100)},['source','parameters']),...taskSettings},Object.keys(taskSettings)),
    // DAT-281 (VDP-02): Visual date prep schedule. Each run runs the newest save version of the preparation (Run all), like the job owner.
    obj({id,kind:literal('visual_preparation'),visualPreparation:obj({id}),...taskSettings},Object.keys(taskSettings)),
  ] },
  // R2A (SQL-05): five-field cron in the IANA zone chosen (with daylight saving time), such as the reference Schedule Timezone.
  JobSchedule: obj({ cron: str(128), timezone: { type: 'string', minLength: 1, maxLength: 64, pattern: '^(UTC|[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2})$' } }),
  // DAT-278 (JOB-04/05/06): Uncroned triggers: range (includes seconds and weeks), continuous and file arrival in a volume.
  // URL https without a user or password: the provider's credentials never stay in the job.
  JobGitSource: obj({ provider: en('gitHub', 'gitHubEnterprise', 'bitbucketCloud', 'bitbucketServer', 'azureDevOpsServices', 'gitLab', 'gitLabEnterpriseEdition', 'awsCodeCommit'),
    url: { type: 'string', pattern: '^https://[^\\s/@]+/[^\\s@]+$', maxLength: 2048 }, reference: obj({ kind: en('branch', 'tag', 'commit'), value: str(255) }) }),
  JobTrigger: { oneOf: [
    obj({ kind: literal('periodic'), interval: int(1, 1000), unit: en('seconds', 'minutes', 'hours', 'days', 'weeks') }),
    obj({ kind: literal('continuous') }),
    obj({ kind: literal('file_arrival'), url: { type: 'string', pattern: '^/Volumes/[^/]+/[^/]+/[^/]+(/[^/]+)*/?$', maxLength: 1100 }, minTimeBetweenTriggersSeconds: int(60, 86400), waitAfterLastChangeSeconds: int(60, 86400) }, ['minTimeBetweenTriggersSeconds', 'waitAfterLastChangeSeconds']),
  ] },
  JobCreateRequest: obj({ name: str(4096), description: nullable(str(27700)), ...settings, tags: arr(str(256), 0, 50), tasks: arr(ref('JobTask'), 1, 50), schedule: nullable(ref('JobSchedule')), trigger: nullable(ref('JobTrigger')) }, ['description', 'tags', 'trigger',...Object.keys(settings)]),
  Job: resource({ name: str(4096), description: nullable(str(27700)), ...settings, tags: arr(str(256), 0, 50), ownerSubjectId: id, tasks: arr(ref('JobTask'), 1, 50), schedule: nullable(ref('JobSchedule')), trigger: nullable(ref('JobTrigger')), scheduleState: en('active', 'paused', 'none'), nextRunAt: nullable(time), revision: int(1), createdAt: time }, ['description', 'tags', 'trigger',...Object.keys(settings)]),
  JobRunTask: obj({ taskId: id, execution: nullable(ref('ResourceRef')), state: en('running', 'cancel_requested', 'succeeded', 'failed', 'canceled','skipped','retry_wait','timed_out'), attempt:int(1),startedAt:time,finishedAt:nullable(time),nextRetryAt:nullable(time),failureCode:nullable(common.Problem.properties.code),
    iterations: arr(obj({ index: int(0, 99), input: str(1000), execution: nullable(ref('ResourceRef')), state: en('pending', 'running', 'cancel_requested', 'succeeded', 'failed', 'canceled', 'timed_out'), failureCode: nullable(common.Problem.properties.code) }), 0, 100),
    // DAT-248 (JOB-07): Git commit from where the task code came from (Task run details › Git from reference).
    gitCommit: { type: 'string', pattern: '^[0-9a-f]{40}$' } }, ['attempt','startedAt','finishedAt','nextRetryAt','failureCode','iterations','gitCommit']),
  JobRun: resource({ job: ref('ResourceRef'), trigger: en('manual', 'cron', 'api', 'periodic', 'continuous', 'file_arrival'), scheduledFor: nullable(time), state: en('queued', 'skipped', 'running', 'cancel_requested', 'succeeded', 'succeeded_with_failures', 'failed', 'canceled', 'timed_out'), repairCount:int(0),jobRevision:int(1),runAs:id, startedAt:nullable(time), parameters:{type:'object',maxProperties:100,additionalProperties:{type:'string',maxLength:100000}}, tasks: arr(ref('JobRunTask'), 0, 50), failureCode: nullable(common.Problem.properties.code), cancelRequestedAt: nullable(time), createdAt: time, finishedAt: nullable(time) }, ['cancelRequestedAt','runAs','startedAt','parameters','repairCount','jobRevision']),
  JobPage: obj({ items: arr(ref('Job'), 0, 100), nextCursor: nullable(str(2048)) }),
  JobRunPage: obj({ items: arr(ref('JobRun'), 0, 100), nextCursor: nullable(str(2048)) }),
  JobCommand: obj({}),
  JobRunStartRequest:obj({parameters:runParameters,onlyTasks:taskSelection,performanceOptimized:bool},['parameters','onlyTasks','performanceOptimized']),
  JobRunRepairRequest:{oneOf:[obj({tasks:{oneOf:[literal('failed'),taskSelection]},parameters:runParameters},['parameters']),obj({rerunTasks:taskSelection,parameters:runParameters},['rerunTasks','parameters'])]},
};
