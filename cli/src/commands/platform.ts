import {cliText} from '../strings.ts';
// E3 commands: workspace, Trash, fs, pipelines, dashboards (lakeview), apps, permissions, tokens, service-principals,
// notification-destinations, connections, tess-agents. They only use SDK.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { collect, isVolumeUri, PermissionDenied } from '@datacube/sdk';
import type { MetricView, MetricViewRequest, NotebookCell } from '@datacube/sdk';
import type { Command, Ctx } from '../types.ts';
import { UsageError, jsonOption, limitOption, limitOptions, parseDuration, printJson, printList, printObject, readJsonFlag, str } from '../output.ts';

const etagOption = { type: 'string', description: cliText.explicitIfMatchTheCliReadsThe } as const;
const timeoutOption = { type: 'string', description: cliText.maximumWait9030s5mOr2h } as const;
const noWaitOption = { type: 'boolean', description: cliText.doNotWaitForTheFinalState } as const;
const need = (json: Record<string, unknown> | undefined, what: string): Record<string, unknown> => {
  if (!json) throw new UsageError(`${cliText.provideABodyWithJsonJsonOr}${what})`);
  return json;
};
const done = (ctx: Ctx, text: string): void => ctx.out.stdout(ctx.globals.output === 'json' ? '{}\n' : `${text}\n`);
const idOf = (o: { ref?: { id?: string }; id?: string }): unknown => o.ref?.id ?? o.id;

// --- metric views -----------------------------------------------------------------------------
const metricViewFields = [['id', (view: MetricView) => view.ref.id], 'name', 'state', 'revision', 'publishedVersion', 'ownerSubjectId'] as const;
const metricViews: Command[] = [
  {
    path: ['metric-views', 'list'], summary: cliText.listAuthorizedSemanticMetrics, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().metricViews.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: view => view.ref.id }, { header: cliText.name3, get: view => view.name }, { header: cliText.state, get: view => view.state }, { header: cliText.published, get: view => view.publishedVersion }, { header: cliText.revision, get: view => view.revision }]);
    },
  },
  {
    path: ['metric-views', 'get'], summary: cliText.showASemanticMetric, usage: '<id>', options: { version: { type: 'string', description: cliText.immutablePublishedVersion } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const raw = str(ctx.flags.version);
      let version: number | undefined;
      if (raw !== undefined) {
        const parsed = Number(raw);
        if (!Number.isSafeInteger(parsed) || parsed < 1) throw new UsageError(cliText.versionMustBeAPositiveInteger);
        version = parsed;
      }
      printObject(ctx, await ctx.client().metricViews.get(ctx.args[0]!, { version }), metricViewFields as never);
    },
  },
  {
    path: ['metric-views', 'create'], summary: cliText.createASemanticMetricBodyMetricidName, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().metricViews.create(need(readJsonFlag(ctx.flags.json), cliText.metricidNameAndDefinition) as unknown as MetricViewRequest), metricViewFields as never); },
  },
  {
    path: ['metric-views', 'update'], summary: cliText.replaceTheEntireDraftBodyNameDefinition, usage: '<id>', options: { json: jsonOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().metricViews.update(ctx.args[0]!, need(readJsonFlag(ctx.flags.json), cliText.nameAndDefinition) as unknown as Omit<MetricViewRequest, 'metricId'>, { etag: str(ctx.flags.etag) }), metricViewFields as never); },
  },
  {
    path: ['metric-views', 'publish'], summary: cliText.publishTheCurrentRevisionAsAnImmutable, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().metricViews.publish(ctx.args[0]!, { etag: str(ctx.flags.etag) }), metricViewFields as never); },
  },
  {
    path: ['metric-views', 'delete'], summary: cliText.removeASemanticMetricFromTheCatalog, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().metricViews.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) }), metricViewFields as never); },
  },
];

// --- workspace ---------------------------------------------------------------------------------
const entryColumns = [
  { header: cliText.path3, get: (r: { path: string }) => r.path }, { header: cliText.type, get: (r: { kind: string }) => r.kind },
  { header: 'Id', get: (r: { ref: { id: string } }) => r.ref.id }, { header: cliText.owner, get: (r: { ownerSubjectId: string }) => r.ownerSubjectId },
  { header: cliText.updatedAt, get: (r: { updatedAt: string }) => r.updatedAt },
];
const entryFields = ['path', 'kind', ['id', idOf], 'ownerSubjectId', 'classification', 'revision', 'createdAt', 'updatedAt'] as const;

const sourceCells = (text: string, language: 'python' | 'sql'): NotebookCell[] => [{ id: 'cell-1', kind: 'code', language, source: text } as NotebookCell];

const workspace: Command[] = [
  {
    path: ['workspace', 'list'], summary: cliText.listAWorkspaceFolderResolveThePath, usage: cliText.path, maxArgs: 1,
    async run(ctx) { printList(ctx, await ctx.client().workspace.list(ctx.args[0] ?? '/'), entryColumns); },
  },
  {
    path: ['workspace', 'get-status'], summary: cliText.showAWorkspaceEntry, usage: cliText.path2, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().workspace.getStatus(ctx.args[0]!), entryFields as never); },
  },
  {
    path: ['workspace', 'mkdirs'], summary: cliText.createAFolderAndMissingParents, usage: cliText.path2, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().workspace.mkdirs(ctx.args[0]!), entryFields as never); },
  },
  {
    path: ['workspace', 'delete'], summary: cliText.moveAQueryNotebookAppOrFolder, usage: cliText.path2, options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const entry = await ctx.client().workspace.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      if (ctx.globals.output === 'json') return printJson(ctx, entry);
      ctx.out.stdout(`${ctx.args[0]}${cliText.movedToTrashId}${entry.ref.id}).\n`);
    },
  },
  {
    path: ['workspace', 'export'], summary: cliText.exportANotebookOrQueryJsonFormat, usage: cliText.path2,
    options: { file: { type: 'string', description: cliText.outputFileDefaultStandardOutput }, format: { type: 'string', description: cliText.jsonDefaultOrSource } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const item = await ctx.client().workspace.export(ctx.args[0]!);
      const format = (str(ctx.flags.format) ?? 'JSON').toUpperCase();
      if (format !== 'JSON' && format !== 'SOURCE') throw new UsageError(cliText.formatAcceptsJsonOrSource);
      const text = format === 'SOURCE'
        ? item.kind === 'query' ? item.document.sql : item.document.cells.map(c => c.source).join('\n\n')
        : JSON.stringify(item.document, null, 2);
      const file = str(ctx.flags.file);
      if (file) {
        writeFileSync(file, `${text}\n`);
        return done(ctx, `${cliText.exportedTo}${file}.`);
      }
      ctx.out.stdout(`${text}\n`);
    },
  },
  {
    path: ['workspace', 'import'], summary: cliText.importANotebookOrKindQueryFrom, usage: cliText.path2,
    options: {
      file: { type: 'string', description: cliText.inputFile }, kind: { type: 'string', description: cliText.notebookDefaultOrQuery }, language: { type: 'string', description: cliText.pythonOrSqlDefaultBasedOnExtension },
      overwrite: { type: 'boolean', description: cliText.overwriteIfItExists }, json: { type: 'string', description: cliText.queryOptionsDatasets },
    }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const file = str(ctx.flags.file);
      if (!file) throw new UsageError(cliText.provideFileWithTheContentToImport);
      const text = readFileSync(file, 'utf8');
      const ext = extname(file).toLowerCase();
      const kind = str(ctx.flags.kind) ?? 'notebook';
      const w = ctx.client();
      if (kind === 'query') {
        const body = { queryId: basename(ctx.args[0]!), sql: ext === '.json' ? (JSON.parse(text) as { sql: string }).sql : text, dialect: 'duckdb', parameters: null, datasets: [], ...readJsonFlag(ctx.flags.json) };
        return printObject(ctx, await w.queries.create(body as never), ['sql', 'state', 'revision']);
      }
      if (kind !== 'notebook') throw new UsageError(cliText.kindAcceptsNotebookOrQuery);
      let language = (str(ctx.flags.language) ?? (ext === '.sql' ? 'sql' : 'python')) as 'python' | 'sql';
      let cells: NotebookCell[];
      if (ext === '.json') {
        const doc = JSON.parse(text) as { language?: 'python' | 'sql'; cells: NotebookCell[] };
        language = (str(ctx.flags.language) as 'python' | 'sql' | undefined) ?? doc.language ?? 'python';
        cells = doc.cells;
      } else cells = sourceCells(text, language);
      const result = await w.workspace.importNotebook(ctx.args[0]!, { language, cells, overwrite: ctx.flags.overwrite === true });
      printObject(ctx, result, [['id', (o: { ref: { id: string } }) => o.ref.id], 'language', 'revision', ['cells', (o: { cells: unknown[] }) => o.cells.length]]);
    },
  },
];

const trash: Command[] = [
  {
    path: ['trash', 'list'], summary: cliText.listTrash, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().trash.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.resource.id }, { header: cliText.type, get: r => r.kind }, { header: cliText.name3, get: r => r.name }, { header: cliText.path3, get: r => r.path }, { header: cliText.deletedAt, get: r => r.deletedAt }]);
    },
  },
  {
    path: ['trash', 'restore'], summary: cliText.restoreATrashItem, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().trash.restore(ctx.args[0]!), entryFields as never); },
  },
  {
    path: ['trash', 'delete'], summary: cliText.permanentlyDeleteATrashItemOrAll, usage: '[<id>]', options: { all: { type: 'boolean', description: cliText.emptyAllTrash } }, maxArgs: 1,
    async run(ctx) {
      if (ctx.flags.all === true) {
        await ctx.client().trash.empty();
        return done(ctx, cliText.trashEmptied);
      }
      if (!ctx.args[0]) throw new UsageError(cliText.provideTheItemIdOrUseAll);
      await ctx.client().trash.delete(ctx.args[0]);
      done(ctx, `Item ${ctx.args[0]}${cliText.permanentlyDeleted}`);
    },
  },
];

// --- fs ----------------------------------------------------------------------------------------
const fs: Command[] = [
  {
    path: ['fs', 'ls'], summary: cliText.listCatalogsSchemasVolumesOrFiles, usage: cliText.dcVolumesCatalogSchemaVolumeFolder, maxArgs: 1,
    async run(ctx) {
      const rows = await ctx.client().files.ls(ctx.args[0] ?? 'dc:/Volumes');
      printList(ctx, rows, [{ header: cliText.name3, get: r => r.name }, { header: cliText.type, get: r => r.kind }, { header: cliText.size, get: r => r.sizeBytes }, { header: cliText.updatedAt, get: r => r.updatedAt }]);
    },
  },
  {
    path: ['fs', 'cat'], summary: cliText.writeVolumeFileContentsToStandardOutput, usage: cliText.dcVolumesCatalogSchemaVolumeFile, minArgs: 1, maxArgs: 1,
    async run(ctx) { ctx.out.stdout(Buffer.from(await ctx.client().files.download(ctx.args[0]!)).toString('utf8')); },
  },
  {
    path: ['fs', 'cp'], summary: cliText.copyALocalFileToAVolume, usage: cliText.sourceDestinationOneMustBeDcVolumes, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const [from, to] = ctx.args as [string, string];
      const w = ctx.client();
      if (!isVolumeUri(from) && isVolumeUri(to)) {
        const bytes = readFileSync(from);
        const entry = await w.files.upload(to, bytes);
        if (ctx.globals.output === 'json') return printJson(ctx, entry);
        return ctx.out.stdout(`${from} -> ${to} (${entry.sizeBytes ?? bytes.length} bytes)\n`);
      }
      if (isVolumeUri(from) && !isVolumeUri(to)) {
        const bytes = await w.files.download(from);
        writeFileSync(to, bytes);
        if (ctx.globals.output === 'json') return printJson(ctx, { path: to, sizeBytes: bytes.length });
        return ctx.out.stdout(`${from} -> ${to} (${bytes.length} bytes)\n`);
      }
      throw new UsageError(cliText.onePathMustBeDcVolumesAnd);
    },
  },
  {
    path: ['fs', 'rm'], summary: cliText.removeAVolumeFileOrFolder, usage: cliText.dcVolumesCatalogSchemaVolumePath, options: { recursive: { type: 'boolean', short: 'r', description: cliText.alsoRemoveContents } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().files.rm(ctx.args[0]!, { recursive: ctx.flags.recursive === true });
      done(ctx, `${ctx.args[0]}${cliText.removed2}`);
    },
  },
  {
    path: ['fs', 'mkdir'], summary: cliText.createAVolumeFolderAndMissingParents, usage: cliText.dcVolumesCatalogSchemaVolumeFolder2, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().files.mkdir(ctx.args[0]!);
      done(ctx, `${ctx.args[0]}${cliText.created}`);
    },
  },
];

// --- pipelines ---------------------------------------------------------------------------------
const updateFields = ['id', 'pipelineId', 'state', 'fullRefresh', 'revision', 'createdAt', 'finishedAt', 'failureCode', ['nodes', (o: { nodes: { name: string; state: string }[] }) => o.nodes.map(n => `${n.name}:${n.state}`).join(', ')]] as const;
const pipelineFields = ['id', ['name', (o: { definition: { name: string } }) => o.definition.name], ['mode', (o: { definition: { mode: string } }) => o.definition.mode], 'revision', 'createdBy', 'updatedAt'] as const;
const pipelines: Command[] = [
  {
    path: ['pipelines', 'list'], summary: cliText.listDeclarativePipelines, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().pipelines.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.id }, { header: cliText.name3, get: r => r.definition.name }, { header: cliText.mode, get: r => r.definition.mode }, { header: cliText.revision, get: r => r.revision }, { header: cliText.updatedAt, get: r => r.updatedAt }]);
    },
  },
  {
    path: ['pipelines', 'get'], summary: cliText.showAPipeline, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const p = await ctx.client().pipelines.get(ctx.args[0]!);
      if (ctx.globals.output === 'json') return printJson(ctx, p);
      printObject(ctx, p, pipelineFields as never);
    },
  },
  {
    path: ['pipelines', 'create'], summary: cliText.createAPipelineBodyNameCatalogSchema, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().pipelines.create(need(readJsonFlag(ctx.flags.json), cliText.pipelineDefinition) as never), pipelineFields as never); },
  },
  {
    path: ['pipelines', 'update'], summary: cliText.updateTheDefinitionMergeJsonFieldsInto, usage: '<id>', options: { json: jsonOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().pipelines.update(ctx.args[0]!, need(readJsonFlag(ctx.flags.json), cliText.fieldsToUpdate) as never, { etag: str(ctx.flags.etag) }), pipelineFields as never); },
  },
  {
    path: ['pipelines', 'delete'], summary: cliText.removeAPipeline, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().pipelines.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      done(ctx, `Pipeline ${ctx.args[0]}${cliText.removed2}`);
    },
  },
  {
    path: ['pipelines', 'start-update'], summary: cliText.startAnUpdateAndWaitForCompletion, usage: '<id>',
    options: { 'full-refresh': { type: 'boolean', description: cliText.fullRefresh }, 'no-wait': noWaitOption, timeout: timeoutOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const waiter = await ctx.client().pipelines.startUpdate(ctx.args[0]!, { etag: str(ctx.flags.etag), fullRefresh: ctx.flags['full-refresh'] === true });
      if (ctx.flags['no-wait'] === true) return printObject(ctx, waiter.initial, updateFields as never);
      const final = await waiter.wait({ timeoutMs: parseDuration(str(ctx.flags.timeout), 20 * 60_000) });
      printObject(ctx, final, updateFields as never);
      if (final.state !== 'completed') throw new Error(`${cliText.update}${final.id}${cliText.endedIn}${final.state}${final.failureCode ? ` (${final.failureCode})` : ''}`);
    },
  },
  {
    path: ['pipelines', 'stop'], summary: cliText.stopAnUpdateWithoutUpdateIdStop, usage: '<id> [update-id]', options: { etag: etagOption }, minArgs: 1, maxArgs: 2,
    async run(ctx) { printObject(ctx, await ctx.client().pipelines.stop(ctx.args[0]!, ctx.args[1], { etag: str(ctx.flags.etag) }), updateFields as never); },
  },
  {
    path: ['pipelines', 'list-updates'], summary: cliText.listPipelineUpdates, usage: '<id>', options: { limit: limitOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().pipelines.listUpdates(ctx.args[0]!, limitOptions(ctx)));
      printList(ctx, rows, [{ header: cliText.update2, get: r => r.id }, { header: cliText.state, get: r => r.state }, { header: cliText.fullRefresh, get: r => r.fullRefresh }, { header: cliText.createdAt, get: r => r.createdAt }, { header: cliText.finishedAt, get: r => r.finishedAt }]);
    },
  },
  {
    path: ['pipelines', 'get-update'], summary: cliText.showAnUpdate, usage: '<id> <update-id>', minArgs: 2, maxArgs: 2,
    async run(ctx) { printObject(ctx, await ctx.client().pipelines.getUpdate(ctx.args[0]!, ctx.args[1]!), updateFields as never); },
  },
  {
    path: ['pipelines', 'list-pipeline-events'], summary: cliText.pipelineEvents, usage: '<id>', options: { limit: limitOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().pipelines.listPipelineEvents(ctx.args[0]!, limitOptions(ctx)));
      printList(ctx, rows, [{ header: cliText.event, get: r => JSON.stringify(r).slice(0, 120) }]);
    },
  },
];

// --- dashboards (alias lakeview) ---------------------------------------------------------------
const dashFields = [['id', (o: { application: { ref: { id: string } } }) => o.application.ref.id], ['title', (o: { application: { title: string } }) => o.application.title], ['state', (o: { application: { state: string } }) => o.application.state], ['revision', (o: { application: { revision: number } }) => o.application.revision], ['pages', (o: { pages: unknown[] }) => o.pages.length]] as const;
const dashboardCommands = (group: string): Command[] => [
  {
    path: [group, 'list'], summary: cliText.listDashboards, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().dashboards.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.title, get: r => r.title }, { header: cliText.state, get: r => r.state }, { header: cliText.owner, get: r => r.ownerSubjectId }, { header: cliText.updatedAt, get: r => r.updatedAt }]);
    },
  },
  {
    path: [group, 'get'], summary: cliText.showADashboardDraft, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().dashboards.get(ctx.args[0]!), dashFields as never); },
  },
  {
    path: [group, 'get-published'], summary: cliText.showThePublishedDashboardVersion, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().dashboards.getPublished(ctx.args[0]!), dashFields as never); },
  },
  {
    path: [group, 'create'], summary: cliText.createADashboardBodyDraft, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().dashboards.create(need(readJsonFlag(ctx.flags.json), cliText.dashboardDraft) as never), dashFields as never); },
  },
  {
    path: [group, 'update'], summary: cliText.saveANewDraftJsonOrRename, usage: '<id>', options: { json: jsonOption, title: { type: 'string', description: cliText.newTitle }, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const w = ctx.client();
      const json = readJsonFlag(ctx.flags.json);
      if (json) return printObject(ctx, await w.dashboards.update(ctx.args[0]!, json as never, { etag: str(ctx.flags.etag) }), dashFields as never);
      if (!str(ctx.flags.title)) throw new UsageError(cliText.provideJsonNewDraftOrTitleRename);
      printObject(ctx, await w.dashboards.rename(ctx.args[0]!, str(ctx.flags.title)!, { etag: str(ctx.flags.etag) }), dashFields as never);
    },
  },
  {
    path: [group, 'trash'], summary: cliText.moveADashboardToTrash, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().dashboards.trash(ctx.args[0]!, { etag: str(ctx.flags.etag) }), entryFields as never); },
  },
  {
    path: [group, 'publish'], summary: cliText.publishTheDraft, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().dashboards.publish(ctx.args[0]!, { etag: str(ctx.flags.etag) }), dashFields as never); },
  },
  {
    path: [group, 'create-schedule'], summary: cliText.createAScheduleCronUtc, usage: '<id>', options: { cron: { type: 'string', description: cliText.cronExpression }, etag: etagOption, json: jsonOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const body = { ...readJsonFlag(ctx.flags.json), ...(str(ctx.flags.cron) ? { cron: str(ctx.flags.cron) } : {}) } as { cron?: string };
      if (!body.cron) throw new UsageError(cliText.provideCron15);
      printObject(ctx, await ctx.client().dashboards.createSchedule(ctx.args[0]!, body as { cron: string }, { etag: str(ctx.flags.etag) }));
    },
  },
  {
    path: [group, 'list-schedules'], summary: cliText.listTheDashboardScheduleAtMostOne, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await ctx.client().dashboards.listSchedules(ctx.args[0]!);
      printList(ctx, rows, [{ header: 'Cron', get: r => (r as { cron?: string }).cron }, { header: cliText.state, get: r => (r as { state?: string }).state }, { header: cliText.revision, get: r => (r as { revision?: number }).revision }]);
    },
  },
  {
    path: [group, 'delete-schedule'], summary: cliText.removeASchedule, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().dashboards.deleteSchedule(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      done(ctx, `${cliText.dashboardSchedule}${ctx.args[0]}${cliText.removed2}`);
    },
  },
];

// --- apps --------------------------------------------------------------------------------------
const appFields = [['id', idOf], 'title', 'kind', 'state', 'revision', 'ownerSubjectId', 'updatedAt'] as const;
const apps: Command[] = [
  {
    path: ['apps', 'list'], summary: cliText.listApplications, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().apps.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.title, get: r => (r as { title?: string }).title }, { header: cliText.type, get: r => (r as { kind?: string }).kind }, { header: cliText.state, get: r => r.state }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['apps', 'get'], summary: cliText.showAnApplication, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().apps.get(ctx.args[0]!), appFields as never); },
  },
  {
    path: ['apps', 'create'], summary: cliText.createAnApplicationBodyDraft, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) {
      const v = await ctx.client().apps.create(need(readJsonFlag(ctx.flags.json), cliText.applicationDraft) as never);
      printObject(ctx, v.application, appFields as never);
    },
  },
  {
    path: ['apps', 'deploy'], summary: cliText.publishTheDraftVersionDatacubeAppsAre, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, (await ctx.client().apps.deploy(ctx.args[0]!, { etag: str(ctx.flags.etag) })).application, appFields as never); },
  },
];

// --- permissions, tokens, service principals ---------------------------------------------------
const permissions: Command[] = [
  {
    path: ['permissions', 'get'], summary: cliText.showItemPermissions, usage: cliText.typeIdTypesQueryAppAlertFolder, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const p = await ctx.client().permissions.get(ctx.args[0] as never, ctx.args[1]!);
      if (ctx.globals.output === 'json') return printJson(ctx, p);
      ctx.out.stdout(`${cliText.owner2}${p.ownerSubjectId ?? '-'}  etag ${p.etag}\n`);
      printList(ctx, p.grants, [{ header: cliText.by, get: g => JSON.stringify((g as { principal?: unknown }).principal) }, { header: cliText.level, get: g => (g as { level?: string }).level }, { header: cliText.policy3, get: g => (g as { policyId?: string }).policyId }]);
    },
  },
  {
    path: ['permissions', 'set'], summary: cliText.changePermissionsBodyChangesPrincipalKindHuman, usage: cliText.typeId, options: { json: jsonOption, etag: etagOption }, minArgs: 2, maxArgs: 2,
    async run(ctx) { printJson(ctx, await ctx.client().permissions.set(ctx.args[0] as never, ctx.args[1]!, need(readJsonFlag(ctx.flags.json), 'changes') as never, { etag: str(ctx.flags.etag) })); },
  },
];

const tokenHint = (e: unknown): never => {
  if (e instanceof PermissionDenied) throw new Error(`${e.message}${cliText.theServerDoesNotAllowCreatingOr}`);
  throw e;
};
const tokens: Command[] = [
  {
    path: ['tokens', 'list'], summary: cliText.listYourTokensWithoutSecrets, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().tokens.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => (r as { id?: string }).id }, { header: cliText.name3, get: r => (r as { name?: string }).name }, { header: cliText.createdAt, get: r => (r as { createdAt?: string }).createdAt }, { header: cliText.expiresAt, get: r => (r as { expiresAt?: string }).expiresAt }]);
    },
  },
  {
    path: ['tokens', 'create'], summary: cliText.showServerRefusalAnApiTokenCannot, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { await ctx.client().tokens.create((readJsonFlag(ctx.flags.json) ?? {}) as never).catch(tokenHint); },
  },
  {
    path: ['tokens', 'delete'], summary: cliText.showServerRefusalAnApiTokenCannot2, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { await ctx.client().tokens.delete(ctx.args[0]!).catch(tokenHint); },
  },
];

const servicePrincipals: Command[] = [
  {
    path: ['service-principals', 'list'], summary: cliText.listServiceAccounts, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().servicePrincipals.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.id }, { header: cliText.name3, get: r => (r as { name?: string }).name }, { header: cliText.createdAt, get: r => (r as { createdAt?: string }).createdAt }]);
    },
  },
  {
    path: ['service-principals', 'get'], summary: cliText.showAServiceAccount, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().servicePrincipals.get(ctx.args[0]!)); },
  },
];

// --- notification-destinations -----------------------------------------------------------------
const destinations: Command[] = [
  {
    path: ['notification-destinations', 'list'], summary: cliText.listNotificationDestinations, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().notificationDestinations.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.id }, { header: cliText.name3, get: r => r.name }, { header: cliText.type, get: r => r.type }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['notification-destinations', 'get'], summary: cliText.showADestination, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().notificationDestinations.get(ctx.args[0]!)); },
  },
  {
    path: ['notification-destinations', 'create'], summary: cliText.createADestinationBodyNameTypeConfig, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().notificationDestinations.create(need(readJsonFlag(ctx.flags.json), 'name, type, config') as never)); },
  },
  {
    path: ['notification-destinations', 'update'], summary: cliText.updateADestination, usage: '<id>', options: { json: jsonOption, etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().notificationDestinations.update(ctx.args[0]!, need(readJsonFlag(ctx.flags.json), cliText.destinationFields) as never, { etag: str(ctx.flags.etag) })); },
  },
  {
    path: ['notification-destinations', 'delete'], summary: cliText.removeADestination, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      await ctx.client().notificationDestinations.delete(ctx.args[0]!, { etag: str(ctx.flags.etag) });
      done(ctx, `${cliText.destination3}${ctx.args[0]}${cliText.removed2}`);
    },
  },
  {
    path: ['notification-destinations', 'test'], summary: cliText.sendATestNotification, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().notificationDestinations.test(ctx.args[0]!, { etag: str(ctx.flags.etag) })); },
  },
];

// --- connections -------------------------------------------------------------------------------
const connections: Command[] = [
  {
    path: ['connections', 'list'], summary: cliText.listDatabaseConnections, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().connections.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => (r as { id?: string }).id }, { header: cliText.name3, get: r => (r as { name?: string }).name }, { header: 'Driver', get: r => (r as { driver?: string }).driver }, { header: 'Host', get: r => (r as { host?: string }).host }]);
    },
  },
  {
    path: ['connections', 'get'], summary: cliText.showAConnection, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().connections.get(ctx.args[0]!)); },
  },
  {
    path: ['connections', 'create'], summary: cliText.createAConnectionBodyNameDriverHost, options: { json: jsonOption }, maxArgs: 0,
    async run(ctx) { printObject(ctx, await ctx.client().connections.create(need(readJsonFlag(ctx.flags.json), 'name, driver, host, port, database, username, password') as never)); },
  },
  {
    path: ['connections', 'test'], summary: cliText.testAConnectionAsyncShowTheAccepted, usage: '<id>', options: { etag: etagOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().connections.test(ctx.args[0]!, { etag: str(ctx.flags.etag) })); },
  },
  {
    path: ['connections', 'list-schemas'], summary: cliText.listDatabaseSchemas, usage: '<id>', options: { limit: limitOption }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().connections.listSchemas(ctx.args[0]!, limitOptions(ctx)));
      printList(ctx, rows, [{ header: cliText.schema, get: r => (r as { name?: string }).name ?? JSON.stringify(r) }]);
    },
  },
  {
    path: ['connections', 'list-tables'], summary: cliText.listDatabaseTables, usage: '<id>', options: { limit: limitOption, schema: { type: 'string', description: cliText.databaseSchema } }, minArgs: 1, maxArgs: 1,
    async run(ctx) {
      const rows = await collect(ctx.client().connections.listTables(ctx.args[0]!, { ...limitOptions(ctx), schema: str(ctx.flags.schema) }));
      printList(ctx, rows, [{ header: cliText.table2, get: r => (r as { name?: string }).name ?? JSON.stringify(r) }, { header: cliText.schema, get: r => (r as { schema?: string }).schema }]);
    },
  },
];

// --- tess-agents -------------------------------------------------------------------------------
const tess: Command[] = [
  {
    path: ['tess-agents', 'list'], summary: cliText.listTessAgents, options: { limit: limitOption }, maxArgs: 0,
    async run(ctx) {
      const rows = await collect(ctx.client().tessAgents.list(limitOptions(ctx)));
      printList(ctx, rows, [{ header: 'Id', get: r => r.ref.id }, { header: cliText.name3, get: r => (r.definition as { name?: string }).name }, { header: cliText.owner, get: r => r.ownerSubjectId }, { header: cliText.revision, get: r => r.revision }]);
    },
  },
  {
    path: ['tess-agents', 'get'], summary: cliText.showAnAgent, usage: '<id>', minArgs: 1, maxArgs: 1,
    async run(ctx) { printObject(ctx, await ctx.client().tessAgents.get(ctx.args[0]!)); },
  },
  {
    path: ['tess-agents', 'chat'], summary: cliText.chatWithAnAgentOpenAConversation, usage: cliText.idQuestion,
    options: { conversation: { type: 'string', description: cliText.existingConversationId }, title: { type: 'string', description: cliText.newConversationTitle } }, minArgs: 2, maxArgs: 2,
    async run(ctx) {
      const w = ctx.client();
      const [agentId, prompt] = ctx.args as [string, string];
      const conversationId = str(ctx.flags.conversation) ?? (await w.tessAgents.createConversation(agentId, str(ctx.flags.title) ?? prompt.slice(0, 60))).id;
      const message = await w.tessAgents.sendMessage(agentId, conversationId, prompt);
      if (ctx.globals.output === 'json') return printJson(ctx, { conversationId, message });
      printObject(ctx, { conversationId, answer: message.answer, sql: message.sql, runId: message.run?.id });
    },
  },
];

export const platformCommands: Command[] = [
  ...metricViews, ...workspace, ...trash, ...fs, ...pipelines, ...dashboardCommands('dashboards'), ...dashboardCommands('lakeview'), ...apps,
  ...permissions, ...tokens, ...servicePrincipals, ...destinations, ...connections, ...tess,
];
