const at = '2026-10-23T12:00:00.000Z';
const resource = (kind, id, version = '1') => ({ tenantId: 'tenant-a', workspaceId: 'ws-1', kind, id, version });
const budget = { cpuMillis: 1000, memoryBytes: 268435456, timeoutSeconds: 30, inputBytes: 1024, outputBytes: 1024, egressHosts: [], maxCalls: 0 };
const task = { id: 'consulta', kind: 'query', query: resource('query', 'consulta-1'), parameters: {}, budget };
const schedule = { cron: '*/5 * * * *', timezone: 'UTC' };
const create = { name: 'Atualizar vendas', description: 'Atualiza a visão de vendas', tags: ['vendas'], tasks: [task], schedule };
const job = { ref: resource('job', 'job-1'), ...create, ownerSubjectId: 'ana', scheduleState: 'active', nextRunAt: at, revision: 1, createdAt: at };
const link = { taskId: task.id, execution: resource('run', 'run-1'), state: 'running' };
const run = { ref: resource('job-run', 'job-run-1'), job: job.ref, trigger: 'manual', scheduledFor: null, state: 'running', tasks: [link], failureCode: null, cancelRequestedAt: null, createdAt: at, finishedAt: null };
export const jobExamples = { JobTask: task, JobSchedule: schedule, JobGitSource: { provider: 'gitHub', url: 'https://github.com/exemplo/vendas', reference: { kind: 'branch', value: 'main' } }, JobTrigger: { kind: 'file_arrival', url: '/Volumes/main/vendas/entrada/', minTimeBetweenTriggersSeconds: 60 }, JobCreateRequest: create, Job: job, JobRunTask: link, JobRun: run, JobPage: { items: [job], nextCursor: null }, JobRunPage: { items: [run], nextCursor: null }, JobCommand: {}, JobRunStartRequest:{parameters:{region:'BR'},onlyTasks:['consulta']}, JobRunRepairRequest:{tasks:'failed',parameters:{region:'BR'}} };
export const jobRejected = Object.entries(jobExamples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } }));

jobRejected.push(...[
 ['concorrência máxima',{...create,maxConcurrentRuns:1001}],
 ['destinos por evento',{...create,notifications:{onStart:['a','b','c','d']}}],
 ['destino duplicado',{...create,notifications:{onFailure:['a','a']}}],
 ['métrica indisponível',{...create,health:{rules:[{metric:'STREAMING_BACKLOG_BYTES',op:'GREATER_THAN',value:1}]}}],
 ['pool obrigatório',{...create,compute:{kind:'pool'}}],
].map(([name,data])=>({name:'JobCreateRequest: '+name,schema:'JobCreateRequest',data})));
