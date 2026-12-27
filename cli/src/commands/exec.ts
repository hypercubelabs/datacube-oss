import {cliText} from '../strings.ts';
// E2 commands: jobs, runs, sql, Queries, query-history, warehouses, alerts. They only use SDK.
import { collect } from '@datacube/sdk';
import type { JobCreateRequest, ResultPage, SavedQueryRequest, TypedValue } from '@datacube/sdk';
import type { Command, Ctx } from '../types.ts';
import { UsageError, jsonOption, limitOption, limitOptions, parseDuration, printJson, printList, printObject, readJsonFlag, renderTable, str } from '../output.ts';

const etagOption = { type: 'string', description: cliText.explicitIfMatchTheCliReadsThe } as const;
const timeoutOption = { type: 'string', description: cliText.maximumWait9030s5mOr2h } as const;
const noWaitOption = { type: 'boolean', description: cliText.doNotWaitForTheFinalState } as const;
const refId = (o: { ref?: { id?: string } }): unknown => o.ref?.id;
const need = (json: Record<string, unknown> | undefined, what: string): Record<string, unknown> => {
  if (!json) throw new UsageError(`${cliText.provideABodyWithJsonJsonOr}${what})`);
  return json;
};
const done = (ctx: Ctx, text: string): void => ctx.out.stdout(ctx.globals.output === 'json' ? '{}\n' : `${text}\n`);
/** `<job-id> <run-id>` or `<run-id> --job-id <job-id>`: the server does not have GET job execution without the job. */
function jobAndRun(ctx: Ctx): [string, string] {
  const flag = str(ctx.flags['job-id']);
  if (ctx.args.length === 2) return [ctx.args[0]!, ctx.args[1]!];
  if (ctx.args.length === 1 && flag) return [flag, ctx.args[0]!];
  throw new UsageError(cliText.provideJobIdRunIdOrRun);
}
const jobIdOption = { type: 'string', description: cliText.jobIdAlternativeToTheFirstArgument } as const;
const tags = (v: string | undefined): string[] | undefined => (v === undefined ? undefined : v.split(',').map(t => t.trim()).filter(Boolean));

// --- jobs --------------------------------------------------------------------------------------
const jobFields = ['name', ['id', refId], 'description', 'tags', 'scheduleState', 'nextRunAt', 'revision', 'ownerSubjectId', 'createdAt', ['tasks', (o: { tasks: { id: string; kind: string }[] }) => o.tasks.map(t => `${t.id}:${t.kind}`).join(', ')]] as const;
const runFields = [['runId', refId], ['jobId', (o: { job: { id: string } }) => o.job.id], 'state', 'trigger', 'createdAt', 'finishedAt', 'failureCode',
  ['tasks', (o: { tasks: { taskId: string; state: string }[] }) => o.tasks.map(t => `${t.taskId}:${t.state}`).join(', ')]] as const;

/** Databricks `new_settings` is accepted: the body can come inside it. */
const settingsOf = (json: Record<string, unknown>): Record<string, unknown> => (json.newSettings && typeof json.newSettings === 'object' ? (json.newSettings as Record<string, unknown>) : json);

const jobs: Command[] = [
  {
    path: ['jobs', 'list'], summary: cliText.listJobs, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().jobs.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.name3, get: r => r.name }, { header: cliText.schedule, get: r => r.scheduleState }, { header: cliText.nextRun, get: r => r.nextRunAt }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['jobs', 'get'], summary: cliText.showAJob, usage: '<job-id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().jobs.get(ctx.args[0]!), jobFields as never); },
  },
  {
    path: ['jobs', 'create'], summary: cliText.createAJobBodyNameTasksSchedule, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) {
      const body = need(readJsonFlag(ctx.flags.json), 'name, tasks, schedule') as unknown as JobCreateRequest;
      printObject(ctx, await ctx.client().jobs.create({ ...body, schedule: body.schedule ?? null }), jobFields as never);
    },
  },
  {
    path: ['jobs', 'delete'], summary: cliText.removeAJob, usage: '<job-id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().jobs.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      done(ctx, `Job ${ctx.args[0]}${cliText.removed2}`);
    },
  },
  {
    path: ['jobs', 'reset'], summary: cliText.replaceTheEntireJobDefinitionBodyName, usage: '<job-id>', options: { json: jsonOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const body = settingsOf(need(readJsonFlag(ctx.flags.json), 'name, tasks, schedule')) as unknown as JobCreateRequest;
      printObject(ctx, await ctx.client().jobs.reset(ctx.args[0]!, { ...body, schedule: body.schedule ?? null }, { etag: str(ctx.flags.etag) }), jobFields as never);
    },
  },
  {
    path: ['jobs', 'update'], summary: cliText.partialUpdateReadTheJobMergeNew, usage: '<job-id>', options: { json: jsonOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const settings = settingsOf(need(readJsonFlag(ctx.flags.json), 'new_settings')) as Partial<JobCreateRequest>;
      printObject(ctx, await ctx.client().jobs.update(ctx.args[0]!, settings, { etag: str(ctx.flags.etag) }), jobFields as never);
    },
  },
  {
    path: ['jobs', 'run-now'], summary: cliText.startAJobAndWaitForCompletion, usage: '<job-id>',
    options: { 'no-wait': noWaitOption, timeout: timeoutOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const w = ctx.client();
      const waiter = await w.jobs.runNow(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      if (ctx.flags['no-wait'] === true) return printObject(ctx, waiter.initial, runFields as never);
      const final = await waiter.wait({ timeoutMs: parseDuration(str(ctx.flags.timeout), 20 * 60_000), onProgress: r => { if (ctx.globals.debug) ctx.out.stderr(`${cliText.debugRun}${r.ref.id}: ${r.state}\n`); } });
      printObject(ctx, final, runFields as never);
      if (final.state !== 'succeeded') throw new Error(`${cliText.run}${final.ref.id}${cliText.endedIn}${final.state}${final.failureCode ? ` (${final.failureCode})` : ''}`);
    },
  },
  {
    path: ['jobs', 'list-runs'], summary: cliText.listRunsForAJobJobId, usage: '[<job-id>]', options: { limit: limitOption, 'job-id': jobIdOption }, maxArgs: 1,
    async run(ctx) {
      const jobId = ctx.args[0] ?? str(ctx.flags['job-id']);
      if (!jobId) throw new UsageError(cliText.specifyAJobJobsListRunsJob);
      const rows = await collect(ctx.client().jobs.listRuns(jobId, limitOptions(ctx)));
      printList(ctx, rows, [{ header: cliText.run2, get: r => r.ref.id }, { header: cliText.state, get: r => r.state }, { header: cliText.trigger, get: r => r.trigger }, { header: cliText.createdAt, get: r => r.createdAt }, { header: cliText.finishedAt, get: r => r.finishedAt }]);
    },
  },
  {
    path: ['jobs', 'get-run'], summary: cliText.showAJobRunUnlikeDatabricksThe, usage: '<job-id> <run-id> | <run-id> --job-id <job-id>', options: { 'job-id': jobIdOption }, minArgs: 1, maxArgs: 2,
    async run(ctx) { const [j, r] = jobAndRun(ctx); printObject(ctx, await ctx.client().jobs.getRun(j, r), runFields as never); },
  },
  {
    path: ['jobs', 'cancel-run'], summary: cliText.requestCancellationOfAJobRun, usage: '<job-id> <run-id> | <run-id> --job-id <job-id>', options: { etag: etagOption, 'job-id': jobIdOption }, minArgs: 1, maxArgs: 2,
    async run(ctx) { const [j, r] = jobAndRun(ctx); printObject(ctx, await ctx.client().jobs.cancelRun(j, r, { etag: str(ctx.flags.etag) }), runFields as never); },
  },
  {
    path: ['jobs', 'get-run-output'], summary: cliText.getATaskResultGetV1Results, usage: '<job-id> <run-id> | <run-id> --job-id <job-id>',
    options: { task: { type: 'string', description: cliText.taskIdDefaultTheFirstTask }, limit: { type: 'string', description: cliText.rowsPerPage }, 'job-id': jobIdOption }, minArgs: 1, maxArgs: 2,
    async run(ctx) {
      const limit = str(ctx.flags.limit);
      const [j, r] = jobAndRun(ctx);
      printResult(ctx, await ctx.client().jobs.getRunOutput(j, r, { taskId: str(ctx.flags.task), ...(limit ? { limit: Number(limit) } : {}) }));
    },
  },
  {
    path: ['jobs', 'pause'], summary: cliText.pauseTheJobSchedule, usage: '<job-id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().jobs.pause(ctx.args[0]!, { etag: str(ctx.flags.etag) }), jobFields as never); },
  },
  {
    path: ['jobs', 'resume'], summary: cliText.resumeTheJobSchedule, usage: '<job-id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().jobs.resume(ctx.args[0]!, { etag: str(ctx.flags.etag) }), jobFields as never); },
  },
];

// --- runs --------------------------------------------------------------------------------------
const execFields = [['runId', refId], 'state', 'createdAt', 'revision', 'activeAttemptId', ['attempts', (o: { attemptIds: string[] }) => o.attemptIds.join(', ')], ['failure', (o: { failure?: { code: string } }) => o.failure?.code]] as const;
const runs: Command[] = [
  {
    path: ['runs', 'list'], summary: cliText.listRuns, options: { limit: limitOption, status: { type: 'string', description: cliText.filterByState } }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().runs.list({ ...limitOptions(ctx), status: str(ctx.flags.status) }));
      printList(ctx, rows, [{ header: cliText.run2, get: r => r.ref.id }, { header: cliText.state, get: r => r.state }, { header: cliText.createdAt, get: r => r.createdAt }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['runs', 'get'], summary: cliText.showARun, usage: '<run-id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().runs.get(ctx.args[0]!), execFields as never); },
  },
  {
    path: ['runs', 'cancel'], summary: cliText.cancelARun, usage: '<run-id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().runs.cancel(ctx.args[0]!, { etag: str(ctx.flags.etag) }), execFields as never); },
  },
  {
    path: ['runs', 'get-attempt'], summary: cliText.showARunAttempt, usage: '<run-id> <attempt-id>', minArgs: 2, maxArgs: 2,
    async run(ctx) { printObject(ctx, await ctx.client().runs.getAttempt(ctx.args[0]!, ctx.args[1]!), ['id', 'runId', 'number', 'state', 'startedAt']); },
  },
];

// --- sql ---------------------------------------------------------------------------------------
const cell = (v: TypedValue): string => (v.type === 'null' ? 'NULL' : String(v.value));
function printResult(ctx: Ctx, page: ResultPage): void {
  if (ctx.globals.output === 'json') return printJson(ctx, page);
  const columns = page.schema.columns.map((c, i) => ({ header: c.name, get: (row: TypedValue[]) => cell(row[i]!) }));
  ctx.out.stdout(page.rows.length ? `${renderTable(page.rows, columns)}\n` : cliText.noRows);
  if (page.page.nextCursor) ctx.out.stderr(cliText.moreRowsAreAvailableUseOJson);
}

const sql: Command[] = [
  {
    path: ['sql', 'execute'], summary: cliText.executeSqlSaveAQueryRunIt,
    usage: '[<sql>]',
    options: {
      query: { type: 'string', description: cliText.savedQueryIdInsteadOfSql },
      statement: { type: 'string', description: cliText.sqlStatementAlternativeToTheArgumentDatabricks },
      warehouse: { type: 'string', description: cliText.reservedTheServerDoesNotSupportPer },
      'warehouse-id': { type: 'string', description: cliText.sameAsWarehouseDatabricksNameUnavailableUntil },
      wait: { type: 'boolean', description: cliText.waitForCompletionAlreadyTheDefault }, 'no-wait': noWaitOption, timeout: timeoutOption,
      limit: { type: 'string', description: cliText.resultRows }, json: { type: 'string', description: cliText.jsonOptionsDatasetsInputsContextParametersBudget },
    },
    maxArgs: 1,
    async run(ctx) {
      if (str(ctx.flags.warehouse) || str(ctx.flags['warehouse-id'])) throw new UsageError(cliText.warehouseWarehouseIdIsNotSupportedYet);
      const extras = readJsonFlag(ctx.flags.json) ?? {};
      const execution = await ctx.client().sql.execute({ statement: str(ctx.flags.statement) ?? ctx.args[0], queryId: str(ctx.flags.query), ...extras });
      if (ctx.flags['no-wait'] === true) return printObject(ctx, execution.run, execFields as never);
      const run = await execution.wait({ timeoutMs: parseDuration(str(ctx.flags.timeout), 5 * 60_000) });
      if (run.state !== 'succeeded') throw new Error(`${cliText.theQueryEndedIn}${run.state}${run.failure ? ` (${run.failure.code}${run.failure.message ? `: ${run.failure.message}` : ''})` : ''}`);
      const limit = str(ctx.flags.limit);
      printResult(ctx, await execution.result(limit ? { limit: Number(limit) } : {}));
    },
  },
];
// Databricks (`statement-execution execute-statement --statement ...`) name: same command as `sql execute`.
sql.push({ ...sql[0]!, path: ['statement-execution', 'execute-statement'], summary: `${cliText.aliasForSqlExecuteDatabricksName}${sql[0]!.summary}` });

// --- queries -----------------------------------------------------------------------------------
const queryFields = [['id', refId], ['version', (o: { ref: { version: string } }) => o.ref.version], 'sql', 'dialect', 'state', 'revision', 'lastEditedBy', 'lastEditedAt'] as const;
const sqlOptions = { sql: { type: 'string', description: cliText.sqlText }, dialect: { type: 'string', description: cliText.dialectDefaultDuckdb }, json: jsonOption } as const;
const queryBody = (ctx: Ctx): Record<string, unknown> => {
  const json = readJsonFlag(ctx.flags.json) ?? {};
  const sqlText = str(ctx.flags.sql) ?? (json.sql as string | undefined);
  if (!sqlText) throw new UsageError(cliText.provideSqlWithSqlOrInJson);
  return { dialect: str(ctx.flags.dialect) ?? 'duckdb', parameters: null, datasets: [], ...json, sql: sqlText };
};
const queries: Command[] = [
  {
    path: ['queries', 'list'], summary: cliText.listSavedQueries, options: { limit: limitOption, owner: { type: 'string', description: cliText.owner }, tag: { type: 'string', description: 'Tag' } }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().queries.list({ ...limitOptions(ctx), owner: str(ctx.flags.owner), tag: str(ctx.flags.tag) }));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.version, get: r => r.ref.version }, { header: cliText.state, get: r => r.state }, { header: 'SQL', get: r => r.sql.replace(/\s+/g, ' ').slice(0, 60) }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['queries', 'get'], summary: cliText.showASavedQuery, usage: '<query-id>', options: { version: { type: 'string', description: cliText.versionDefaultCurrent } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const v = str(ctx.flags.version);
      printObject(ctx, await ctx.client().queries.get(ctx.args[0]!, v ? { version: Number(v) } : {}), queryFields as never);
    },
  },
  {
    path: ['queries', 'create'], summary: cliText.saveANewQueryVersion1, usage: '<query-id>', options: sqlOptions, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().queries.create({ ...queryBody(ctx), queryId: ctx.args[0]! } as unknown as SavedQueryRequest), queryFields as never); },
  },
  {
    path: ['queries', 'update'], summary: cliText.saveANewQueryVersion, usage: '<query-id>', options: { ...sqlOptions, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const { queryId: _ignored, ...body } = queryBody(ctx);
      printObject(ctx, await ctx.client().queries.update(ctx.args[0]!, body as never, { etag: str(ctx.flags.etag) }), queryFields as never);
    },
  },
  {
    path: ['queries', 'set-tags'], summary: cliText.setQueryTagsEmptyClearsThem, usage: '<query-id>', options: { tags: { type: 'string', description: cliText.commaSeparatedTags }, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const list = tags(str(ctx.flags.tags));
      if (list === undefined) throw new UsageError(cliText.provideTagsABEmptyClearsThem);
      printObject(ctx, await ctx.client().queries.setTags(ctx.args[0]!, list, { etag: str(ctx.flags.etag) }));
    },
  },
];

const queryHistory: Command[] = [
  {
    path: ['query-history', 'list'], summary: cliText.queryRunHistory,
    options: { limit: limitOption, status: { type: 'string', description: cliText.filterByState }, user: { type: 'string', description: cliText.meDefaultOrAll }, from: { type: 'string', description: cliText.sinceIsoDateTime }, to: { type: 'string', description: cliText.untilIsoDateTime } }, maxArgs: 0,
    async run(ctx) {
      const user = str(ctx.flags.user);
      if (user !== undefined && user !== 'me' && user !== 'all') throw new UsageError(cliText.userAcceptsMeOrAll);
      const rows = await collect(ctx.client().queryHistory.list({ ...limitOptions(ctx), status: str(ctx.flags.status), user, from: str(ctx.flags.from), to: str(ctx.flags.to) }));
      printList(ctx, rows, [{ header: cliText.run2, get: r => r.run.id }, { header: cliText.state, get: r => r.status }, { header: cliText.user, get: r => r.subjectId }, { header: cliText.durationMs, get: r => r.durationMs }, { header: cliText.rows2, get: r => r.rowCount }, { header: 'SQL', get: r => r.sql.replace(/\s+/g, ' ').slice(0, 50) }]);
    },
  },
];

// --- warehouses --------------------------------------------------------------------------------
const poolFields = [['id', refId], 'name', 'state', 'liveState', 'maxConcurrentRuns', 'maxQueuedRuns', 'autoStopMinutes', 'revision', 'startedAt'] as const;
const warehouses: Command[] = [
  {
    path: ['warehouses', 'list'], summary: cliText.listComputePools, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().warehouses.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.name3, get: r => r.name }, { header: cliText.state, get: r => r.state }, { header: cliText.live, get: r => r.liveState }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['warehouses', 'get'], summary: cliText.showAPool, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().warehouses.get(ctx.args[0]!), poolFields as never); },
  },
  {
    path: ['warehouses', 'create'], summary: cliText.createAPoolBodyEngineidNameProfile, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().warehouses.create(need(readJsonFlag(ctx.flags.json), 'engineId, name, profile...') as never), poolFields as never); },
  },
  {
    path: ['warehouses', 'edit'], summary: cliText.editAPoolNameProfileMaxconcurrentrunsMaxqueuedruns, usage: '<id>',
    options: { json: jsonOption, name: { type: 'string', description: cliText.newName }, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const body = { ...readJsonFlag(ctx.flags.json), ...(str(ctx.flags.name) ? { name: str(ctx.flags.name) } : {}) };
      if (!Object.keys(body).length) throw new UsageError(cliText.provideNameOrJsonWithFieldsTo);
      printObject(ctx, await ctx.client().warehouses.edit(ctx.args[0]!, body as never, { etag: str(ctx.flags.etag) }), poolFields as never);
    },
  },
  {
    path: ['warehouses', 'delete'], summary: cliText.removeAPool, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().warehouses.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      done(ctx, `Pool ${ctx.args[0]}${cliText.removed2}`);
    },
  },
  ...(['start', 'stop'] as const).map((action): Command => ({
    path: ['warehouses', action], summary: action === 'start' ? cliText.startAPoolAndWaitForReady : cliText.stopAPoolAndWaitForStopped, usage: '<id>',
    options: { etag: etagOption, 'no-wait': noWaitOption, timeout: { type: 'string', description: cliText.maximumWait9030s5mDefault5m } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const w = ctx.client();
      const pool = action === 'start' ? await w.warehouses.start(ctx.args[0]!, { etag: str(ctx.flags.etag) }) : await w.warehouses.stop(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      if (ctx.flags['no-wait'] === true) return printObject(ctx, pool, poolFields as never);
      const target = action === 'start' ? 'ready' : 'stopped';
      const final = await w.warehouses.waiterFor(pool, target).wait({ timeoutMs: parseDuration(str(ctx.flags.timeout), 5 * 60_000) });
      printObject(ctx, final, poolFields as never);
      if (final.state !== target) throw new Error(`${cliText.pool}${final.ref.id}${cliText.endedIn}${final.state}${cliText.expected}${target}`);
    },
  })),
];

// --- alerts ------------------------------------------------------------------------------------
const alertFields = [['id', refId], 'name', 'state', 'status', 'nextEvaluationAt', 'revision', 'ownerSubjectId', ['query', (o: { query: { id: string } }) => o.query.id]] as const;
const alerts: Command[] = [
  {
    path: ['alerts', 'list'], summary: cliText.listAlerts, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().alerts.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.name3, get: r => r.name }, { header: cliText.state, get: r => r.state }, { header: cliText.status, get: r => r.status }, { header: cliText.nextEvaluation, get: r => r.nextEvaluationAt }]);
    },
  },
  {
    path: ['alerts', 'get'], summary: cliText.showAnAlert, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().alerts.get(ctx.args[0]!), alertFields as never); },
  },
  {
    path: ['alerts', 'create'], summary: cliText.createAnAlertBodyNameQueryCondition, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().alerts.create(need(readJsonFlag(ctx.flags.json), 'name, query, condition, schedule, budget') as never), alertFields as never); },
  },
  {
    path: ['alerts', 'history'], summary: cliText.alertEvaluationHistory, usage: '<id>', options: { limit: limitOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().alerts.history(ctx.args[0]!, limitOptions(ctx)));
      printList(ctx, rows, [{ header: cliText.evaluation, get: r => JSON.stringify(r).slice(0, 110) }]);
    },
  },
  {
    path: ['alerts', 'pause'], summary: cliText.pauseAnAlert, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().alerts.pause(ctx.args[0]!, { etag: str(ctx.flags.etag) }), alertFields as never); },
  },
  {
    path: ['alerts', 'resume'], summary: cliText.resumeAnAlert, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().alerts.resume(ctx.args[0]!, { etag: str(ctx.flags.etag) }), alertFields as never); },
  },
];

export const execCommands: Command[] = [...jobs, ...runs, ...sql, ...queries, ...queryHistory, ...warehouses, ...alerts];
