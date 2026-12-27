import {cliText} from '../strings.ts';
// E4 commands, the rest of the API: actives, activity, search, notebooks, orchestration, IA, ingestion of files and missing
// verbs in existing groups (catalogues, schemas, jobs, runs, warehouses, queries, dashboards, apps, connections, agents). They only use SDK.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Command, Ctx } from '../types.ts';
import { UsageError } from '../output.ts';
import { all, body, bool, done, etagOption, flag, group, idem, idemOption, intFlag, jsonOption, lim, limitOption, readStdin, show, table, write } from './kit.ts';

const writeOptions = { json: jsonOption, etag: etagOption, 'idempotency-key': idemOption } as const;
const bodyOptions = { json: jsonOption, 'idempotency-key': idemOption } as const;
const guardOptions = { etag: etagOption, 'idempotency-key': idemOption } as const;
const ref = (o: { ref: { id: string } }) => o.ref.id;
const fileOption = { type: 'string', description: cliText.outputFileDefaultStandardOutput } as const;

/** Save bytes to `--file` or the default output. */
function emit(ctx: Ctx, bytes: Uint8Array): void {
  const file = flag(ctx, 'file');
  if (file) { writeFileSync(file, bytes); return done(ctx, `${cliText.savedTo3}${file} (${bytes.length} bytes).`); }
  ctx.out.stdout(Buffer.from(bytes).toString('utf8'));
}

// --- existing groups: verbs missing ---------------------------------------------------
const catalogs = group('catalogs', {
  delete: {
    summary: cliText.deleteTheCatalogForceAlsoDeletesIts, usage: cliText.catalog3, args: [1], options: { force: { type: 'boolean', description: cliText.alsoDeleteSchemasTablesAndVolumes }, etag: etagOption },
    async run(ctx, w, [name]) { await w.catalogs.delete(name!, { force: bool(ctx, 'force'), etag: flag(ctx, 'etag') }); done(ctx, `${cliText.catalog}${name}${cliText.deleted}`); },
  },
  'get-workspaces': { summary: cliText.showTheWorkspacesWhereTheCatalogIs, usage: cliText.catalog3, args: [1], async run(ctx, w, [name]) { show(ctx, await w.catalogs.getWorkspaces(name!)); } },
  'update-workspaces': { summary: cliText.changeCatalogWorkspaceVisibilityBodyCatalogworkspacesrequest, usage: cliText.catalog3, args: [1], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [name]) { show(ctx, await w.catalogs.updateWorkspaces(name!, body(ctx, 'workspaces'), { etag: flag(ctx, 'etag') })); } },
});
const schemas = group('schemas', {
  delete: {
    summary: cliText.deleteTheSchemaForceAlsoDeletesIts, usage: cliText.catalogSchema3, args: [1], options: { force: { type: 'boolean', description: cliText.alsoDeleteTablesAndVolumes }, etag: etagOption },
    async run(ctx, w, [name]) { await w.schemas.delete(name!, { force: bool(ctx, 'force'), etag: flag(ctx, 'etag') }); done(ctx, `Schema ${name}${cliText.deleted}`); },
  },
});
const jobs = group('jobs', {
  'repair-run': { summary: cliText.repairARunBodyJobrunrepairrequestEG, usage: '<job-id> <run-id>', args: [2], options: writeOptions, async run(ctx, w, [job, run]) { show(ctx, await w.jobs.repairRun(job!, run!, body(ctx, cliText.tasksToRetry), write(ctx))); } },
});
const runs = group('runs', {
  submit: { summary: cliText.submitALowLevelRunBodyExecutionrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.runs.submit(body(ctx, cliText.runRequest), idem(ctx)), [['id', ref], 'state', 'revision']); } },
});
const pipelines = group('pipelines', {
  'get-graph': { summary: cliText.pipelineGraphTablesAndDependencies, usage: '<id>', args: [1], options: { 'update-id': { type: 'string', description: cliText.nodeStatesInThisUpdate } }, async run(ctx, w, [id]) { show(ctx, await w.pipelines.getGraph(id!, { updateId: flag(ctx, 'update-id') })); } },
});
const volumes = group('volumes', {
  'get-upload': { summary: cliText.multipartUploadState, usage: cliText.volumeUpload, args: [2], async run(ctx, w, [v, u]) { show(ctx, await w.volumes.getUpload(v!, u!)); } },
});
const warehouses = group('warehouses', {
  'get-connection': { summary: cliText.sqlWarehouseJdbcOdbcConnectionDetails, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.warehouses.getConnection(id!)); } },
});
const queries = group('queries', {
  'list-versions': {
    summary: cliText.queryVersions, usage: '<id>', args: [1], options: { limit: limitOption },
    async run(ctx, w, [id]) { table(ctx, await all(w.queries.listVersions(id!, lim(ctx))), [[cliText.version, r => r.ref.version], [cliText.revision, r => r.revision], ['SQL', r => r.sql.slice(0, 80)]]); },
  },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.queries.getVersion(id!, v!), [['version', (o: { ref: { version: string } }) => o.ref.version], 'sql', 'revision']); } },
  'restore-version': { summary: cliText.createANewVersionFromAnEarlier, usage: cliText.idVersion, args: [2], options: guardOptions, async run(ctx, w, [id, v]) { show(ctx, await w.queries.restoreVersion(id!, v!, write(ctx)), [['version', (o: { ref: { version: string } }) => o.ref.version], 'sql', 'revision']); } },
});
const dashboardExtras = (name: string): Command[] => group(name, {
  'get-version': { summary: cliText.showAPublishedVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.dashboards.getVersion(id!, v!)); } },
  delete: { summary: cliText.deletePermanentlyUseTrashForRecoverableRemoval, usage: '<id>', args: [1], options: { etag: etagOption }, async run(ctx, w, [id]) { await w.dashboards.delete(id!, write(ctx)); done(ctx, `Dashboard ${id}${cliText.deleted}`); } },
  'set-tags': {
    summary: cliText.replaceTagsRepeatTagOmitItTo, usage: '<id>', args: [1], options: { tag: { type: 'string', multiple: true, description: 'Tag' }, etag: etagOption },
    async run(ctx, w, [id]) { const v = ctx.flags.tag; show(ctx, await w.dashboards.setTags(id!, (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(String), write(ctx))); },
  },
  'pause-schedule': { summary: cliText.pauseTheSchedule, usage: '<id>', args: [1], options: { etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.dashboards.pauseSchedule(id!, write(ctx))); } },
  'resume-schedule': { summary: cliText.resumeTheSchedule, usage: '<id>', args: [1], options: { etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.dashboards.resumeSchedule(id!, write(ctx))); } },
  'read-widget': { summary: cliText.readWidgetResultsBodyVersionCursorLimit, usage: '<id> <widget>', args: [2], options: { json: jsonOption }, async run(ctx, w, [id, wid]) { show(ctx, await w.dashboards.readWidget(id!, wid!, body(ctx, 'version, cursor, limit, resultId'))); } },
  'run-widget': { summary: cliText.runAWidgetQueryBodyVersionParameters, usage: '<id> <widget>', args: [2], options: writeOptions, async run(ctx, w, [id, wid]) { show(ctx, await w.dashboards.runWidget(id!, wid!, body(ctx, 'version, parameters, budget'), write(ctx))); } },
});
const appFields = [['id', (v: { application: { ref: { id: string } } }) => v.application.ref.id], ['title', (v: { application: { title: string } }) => v.application.title], ['state', (v: { application: { state: string } }) => v.application.state], ['revision', (v: { application: { revision: number } }) => v.application.revision]] as const;
const apps = group('apps', {
  'get-draft': { summary: cliText.showTheDraft, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.apps.getDraft(id!), appFields as never); } },
  'get-published': { summary: cliText.showThePublishedVersion, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.apps.getPublished(id!), appFields as never); } },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.apps.getVersion(id!, v!), appFields as never); } },
  'save-draft': { summary: cliText.saveANewDraftBodyAppdraftrequest, usage: '<id>', args: [1], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.apps.saveDraft(id!, body(ctx, cliText.draft), write(ctx)), appFields as never); } },
  'read-widget': { summary: cliText.readWidgetResults, usage: '<id> <widget>', args: [2], options: { json: jsonOption }, async run(ctx, w, [id, wid]) { show(ctx, await w.apps.readWidget(id!, wid!, body(ctx, 'version, cursor, limit, resultId'))); } },
  'run-widget': { summary: cliText.runAWidgetQuery, usage: '<id> <widget>', args: [2], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id, wid]) { show(ctx, await w.apps.runWidget(id!, wid!, body(ctx, 'version, parameters, budget'), write(ctx))); } },
  propose: { summary: cliText.proposeAWidgetFormActionBodyVersion, usage: '<id> <widget>', args: [2], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id, wid]) { show(ctx, await w.apps.proposeFromWidget(id!, wid!, body(ctx, cliText.versionAndState), write(ctx))); } },
});
const servicePrincipals = group('service-principals', {
  'list-tokens': { summary: cliText.serviceAccountTokens, usage: '<id>', args: [1], options: { limit: limitOption }, async run(ctx, w, [id]) { table(ctx, await all(w.servicePrincipals.listTokens(id!, lim(ctx))), [['Id', r => (r as { id: string }).id], [cliText.name3, r => (r as { name?: string }).name], [cliText.expiresAt, r => (r as { expiresAt?: string }).expiresAt]]); } },
});
const connections = group('connections', {
  'set-password': {
    summary: cliText.changeTheConnectionPasswordReadFromStandard, usage: '<id>', args: [1], options: { 'password-stdin': { type: 'boolean', description: cliText.readThePasswordFromStandardInput }, etag: etagOption },
    async run(ctx, w, [id]) {
      if (ctx.flags['password-stdin'] !== true) throw new UsageError(cliText.usePasswordStdinAndProvideThePassword);
      show(ctx, await w.connections.setPassword(id!, await readStdin(ctx), write(ctx)), ['id', 'name', 'revision']);
    },
  },
  'start-ingestion': { summary: cliText.copyADatabaseTableToTheCatalog, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.connections.startIngestion(id!, body(ctx, cliText.sourceAndDestination), write(ctx))); } },
  'get-ingestion': { summary: cliText.copyStatus, usage: cliText.copyId, args: [1], async run(ctx, w, [id]) { show(ctx, await w.connections.getIngestion(id!)); } },
});
const tessAgents = group('tess-agents', {
  create: { summary: cliText.createAnAgentBodyTessagentdefinition, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.tessAgents.create(body(ctx, cliText.agentDefinition))); } },
  update: { summary: cliText.updateAnAgent, usage: '<id>', args: [1], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.tessAgents.update(id!, body(ctx, cliText.agentDefinition), write(ctx))); } },
  'list-conversations': { summary: cliText.agentConversations, usage: '<id>', args: [1], options: { limit: limitOption }, async run(ctx, w, [id]) { table(ctx, await all(w.tessAgents.listConversations(id!, lim(ctx))), [[cliText.conversation, r => (r as { id: string }).id], [cliText.title, r => (r as { title?: string }).title]]); } },
  'get-message': { summary: cliText.messageState, usage: cliText.agentConversationMessage, args: [3], async run(ctx, w, [a, c, m]) { show(ctx, await w.tessAgents.getMessage(a!, c!, m!)); } },
  'get-message-result': { summary: cliText.queryResultsUsedInTheAnswer, usage: cliText.agentConversationMessage, args: [3], options: { limit: limitOption }, async run(ctx, w, [a, c, m]) { show(ctx, await w.tessAgents.getMessageResult(a!, c!, m!, { limit: intFlag(ctx, 'limit') })); } },
  feedback: { summary: cliText.rateTheResponseGoodOrBad, usage: cliText.agentConversationMessageGoodBad, args: [4], options: { etag: etagOption }, async run(ctx, w, [a, c, m, rating]) { show(ctx, await w.tessAgents.sendFeedback(a!, c!, m!, rating as 'good' | 'bad', write(ctx))); } },
});
const workspace = group('workspace', {
  'import-url': { summary: cliText.importAUrlIntoAFolderDbc, usage: cliText.folderIdUrl, args: [2], options: { 'idempotency-key': idemOption }, async run(ctx, w, [folder, url]) { show(ctx, await w.workspaceItems.importUrl(folder!, { url: url! }, idem(ctx))); } },
  'export-folder': {
    summary: cliText.exportAFolderDbcSourceZipOr, usage: cliText.folderId, args: [1], options: { format: { type: 'string', description: cliText.dbcDefaultSourceZipOrHtmlZip }, file: fileOption },
    async run(ctx, w, [folder]) { emit(ctx, await w.workspaceItems.exportFolder(folder!, (flag(ctx, 'format') ?? 'dbc') as never)); },
  },
  clone: { summary: cliText.cloneAnItemBodyAssetclonerequestEG, usage: '<id>', args: [1], options: bodyOptions, async run(ctx, w, [id]) { show(ctx, await w.workspaceItems.clone(id!, body(ctx, cliText.destination), idem(ctx))); } },
  move: { summary: cliText.renameOrMoveAnItemBodyWorkspacechangerequest, usage: '<id>', args: [1], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.workspaceItems.update(id!, body(ctx, cliText.nameOrParent), write(ctx))); } },
  'delete-folder': { summary: cliText.deleteAnEmptyFolderUseDeleteFor, usage: cliText.folderId, args: [1], options: { etag: etagOption }, async run(ctx, w, [id]) { await w.workspaceItems.deleteFolder(id!, write(ctx)); done(ctx, `${cliText.folder}${id}${cliText.deleted}`); } },
  'shared-with-me': { summary: cliText.itemsSharedWithYou, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.workspaceItems.sharedWithMe(lim(ctx))), [['Item', r => JSON.stringify(r).slice(0, 120)]]); } },
});

// --- new groups ------------------------------------------------------------------------------------
const assets = group('assets', {
  create: { summary: cliText.createAnAssetBodyAssetrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.assets.create(body(ctx, 'parent, kind, name, classification'), idem(ctx))); } },
  get: { summary: cliText.showAnAsset, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.assets.get(id!)); } },
  'create-version': { summary: cliText.saveANewVersionBodyVersionrequest, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.assets.createVersion(id!, body(ctx, cliText.version2), write(ctx))); } },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.assets.getVersion(id!, v!)); } },
});
const datasets = group('datasets', {
  'get-version': { summary: cliText.showADatasetVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.datasets.getVersion(id!, v!)); } },
  history: { summary: cliText.datasetVersionHistory, usage: '<id>', args: [1], options: { limit: limitOption }, async run(ctx, w, [id]) { table(ctx, await all(w.datasets.history(id!, lim(ctx))), [['Item', r => JSON.stringify(r).slice(0, 140)]]); } },
  insights: { summary: cliText.datasetUsageAndStatistics, usage: '<id>', args: [1], options: { catalog: { type: 'string', description: cliText.catalog2 } }, async run(ctx, w, [id]) { show(ctx, await w.datasets.insights(id!, { catalog: flag(ctx, 'catalog') })); } },
  lineage: {
    summary: cliText.lineageFromAnObject, usage: '<id>', args: [1],
    options: { direction: { type: 'string', description: cliText.upstreamDownstreamOrBoth }, type: { type: 'string', description: cliText.tableOrColumn }, columns: { type: 'string', description: cliText.columns }, 'root-kind': { type: 'string', description: cliText.objectType }, catalog: { type: 'string', description: cliText.catalog2 }, since: { type: 'string', description: cliText.sinceIso8601 } },
    async run(ctx, w, [id]) {
      const q = { direction: flag(ctx, 'direction'), type: flag(ctx, 'type'), columns: flag(ctx, 'columns'), rootKind: flag(ctx, 'root-kind'), catalog: flag(ctx, 'catalog'), since: flag(ctx, 'since') };
      show(ctx, await w.datasets.lineage(id!, Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined))));
    },
  },
});
const activityCols: [string, (r: { resource?: { kind: string; id: string }; accessedAt?: string }) => unknown][] = [[cliText.type, r => r.resource?.kind], ['Id', r => r.resource?.id], [cliText.at2, r => r.accessedAt]];
const activity = group('activity', {
  recents: { summary: cliText.recentlyOpenedItems, options: { limit: limitOption, kind: { type: 'string', description: cliText.type } }, async run(ctx, w) { table(ctx, await all(w.activity.recents({ ...lim(ctx), kind: flag(ctx, 'kind') })) as never[], activityCols); } },
  favorites: { summary: cliText.favorites, options: { limit: limitOption, kind: { type: 'string', description: cliText.type } }, async run(ctx, w) { table(ctx, await all(w.activity.favorites({ ...lim(ctx), kind: flag(ctx, 'kind') })) as never[], activityCols); } },
  summary: { summary: cliText.favoritesAndRecentsTogether, async run(ctx, w) { show(ctx, await w.activity.summary()); } },
  'record-visit': { summary: cliText.recordAVisitBodyActivityrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.activity.recordVisit(body(ctx, 'resource'), idem(ctx))); } },
  'add-favorite': { summary: cliText.addToFavorites, usage: cliText.typeId, args: [2], async run(ctx, w, [k, id]) { show(ctx, await w.activity.addFavorite(k!, id!)); } },
  'remove-favorite': { summary: cliText.removeFromFavorites, usage: cliText.typeId, args: [2], async run(ctx, w, [k, id]) { await w.activity.removeFavorite(k!, id!); done(ctx, `${k} ${id}${cliText.removedFromFavorites}`); } },
});
const feedback = group('feedback', {
  send: { summary: cliText.submitFeedbackBodyFeedbackrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.feedback.create(body(ctx, cliText.text), idem(ctx))); } },
  list: { summary: cliText.submittedFeedback, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.feedback.list(lim(ctx))), [['Item', r => JSON.stringify(r).slice(0, 140)]]); } },
});
const workspaceFiles = group('workspace-files', {
  create: { summary: cliText.createAWorkspaceTextFileBodyFilecreaterequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.workspaceFiles.create(body(ctx, 'parentId, name, content'), idem(ctx))); } },
  get: { summary: cliText.showAWorkspaceFile, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.workspaceFiles.get(id!)); } },
  save: {
    summary: cliText.saveContentsFileForTextOrJson, usage: '<id>', args: [1], options: { file: { type: 'string', description: cliText.localFileContainingTheContent }, json: jsonOption, etag: etagOption },
    async run(ctx, w, [id]) {
      const file = flag(ctx, 'file');
      const payload = file ? { content: readFileSync(file, 'utf8') } : body(ctx, 'content');
      show(ctx, await w.workspaceFiles.save(id!, payload as never, write(ctx)));
    },
  },
});
const search = group('search', {
  query: {
    summary: cliText.searchTheCatalogAndWorkspace, usage: cliText.text2, args: [0, 1],
    options: { limit: limitOption, type: { type: 'string', description: cliText.type }, catalog: { type: 'string', description: cliText.catalog2 }, schema: { type: 'string', description: 'Schema' }, owner: { type: 'string', description: cliText.owner }, tag: { type: 'string', description: 'Tag' }, certification: { type: 'string', description: cliText.certifiedOrDeprecated } },
    async run(ctx, w, [q]) {
      const r = await w.search.query({ ...(q ? { q } : {}), ...(intFlag(ctx, 'limit') ? { limit: intFlag(ctx, 'limit')! } : {}), ...Object.fromEntries(['type', 'catalog', 'schema', 'owner', 'tag', 'certification'].flatMap(k => (flag(ctx, k) ? [[k, flag(ctx, k)]] : []))) });
      if (ctx.globals.output === 'json') return show(ctx, r);
      table(ctx, r.items, [[cliText.type, i => i.resource.kind], ['Id', i => i.resource.id], [cliText.title, i => i.title], [cliText.path3, i => i.path]]);
    },
  },
});
const principals = group('principals', {
  list: { summary: cliText.peopleGroupsAndServiceAccountsForPermissions, usage: cliText.search, args: [0, 1], async run(ctx, w, [q]) { const r = await w.principals.list({ q }); if (ctx.globals.output === 'json') return show(ctx, r); table(ctx, r.items, [['Principal', p => JSON.stringify(p).slice(0, 120)]]); } },
});
const installation = group('installation', { get: { summary: cliText.installationVersionAndState, async run(ctx, w) { show(ctx, await w.installation.get()); } } });
const backups = group('backups', {
  get: { summary: cliText.showABackup, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.backups.get(id!)); } },
  'get-restore-plan': { summary: cliText.showARestorePlan, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.backups.getRestorePlan(id!)); } },
});
const engines = group('engines', {
  list: { summary: cliText.executionEngines, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.engines.list(lim(ctx))), [[cliText.engine, r => JSON.stringify(r).slice(0, 140)]]); } },
  capabilities: { summary: cliText.engineCapabilities, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.engines.capabilities(id!)); } },
});
const notificationDeliveries = group('notification-deliveries', {
  create: { summary: cliText.sendANotificationToADestinationBody, options: bodyOptions, async run(ctx, w) { show(ctx, await w.notificationDeliveries.create(body(ctx, cliText.destinationAndMessage), idem(ctx))); } },
  get: { summary: cliText.deliveryState, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.notificationDeliveries.get(id!)); } },
});
const execFields = [['id', ref], 'state', 'revision'] as const;
const notebooks = group('notebooks', {
  create: { summary: cliText.createANotebookBodyNameParentidLanguage, options: bodyOptions, async run(ctx, w) { show(ctx, await w.notebooks.create(body(ctx, 'name, parentId, language, cells'), idem(ctx)), [['id', ref], 'language', 'revision']); } },
  get: { summary: cliText.showANotebook, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.notebooks.get(id!)); } },
  save: { summary: cliText.saveCellsAndLanguageBodyNotebooksaverequest, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.notebooks.save(id!, body(ctx, cliText.cellsAndLanguage), write(ctx)), [['id', ref], 'language', 'revision']); } },
  export: {
    summary: cliText.exportIpynbSourceHtml, usage: '<id>', args: [1], options: { format: { type: 'string', description: cliText.formatDefaultSource }, file: fileOption },
    async run(ctx, w, [id]) { emit(ctx, await w.notebooks.export(id!, flag(ctx, 'format') ?? 'source')); },
  },
  'list-versions': { summary: cliText.notebookVersions, usage: '<id>', args: [1], options: { limit: limitOption }, async run(ctx, w, [id]) { table(ctx, await all(w.notebooks.listVersions(id!, lim(ctx))), [[cliText.version, r => r.ref.version], [cliText.revision, r => r.revision], [cliText.cells, r => r.cells.length]]); } },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.notebooks.getVersion(id!, v!)); } },
  execute: { summary: cliText.executeBodyVersionCellidsDatasetsParameters, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.notebooks.execute(id!, body(ctx, 'version'), write(ctx)), execFields as never); } },
  'get-execution': { summary: cliText.runState, usage: cliText.idRun, args: [2], async run(ctx, w, [id, e]) { show(ctx, await w.notebooks.getExecution(id!, e!)); } },
  advance: { summary: cliText.advanceToTheNextCell, usage: cliText.idRun, args: [2], options: guardOptions, async run(ctx, w, [id, e]) { show(ctx, await w.notebooks.advance(id!, e!, write(ctx)), execFields as never); } },
  'list-outputs': { summary: cliText.cellOutputs, usage: cliText.idRun, args: [2], options: { limit: limitOption }, async run(ctx, w, [id, e]) { table(ctx, await all(w.notebooks.listOutputs(id!, e!, lim(ctx))), [[cliText.output, r => JSON.stringify(r).slice(0, 140)]]); } },
});
const versionCols: [string, (r: { ref: { id: string; version: string }; state: string; revision?: number }) => unknown][] = [['Id', r => r.ref.id], [cliText.version, r => r.ref.version], [cliText.state, r => r.state], [cliText.revision, r => r.revision]];
const orchestration = group('orchestration', {
  list: { summary: cliText.stepPipelines, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.orchestration.list(lim(ctx))), versionCols); } },
  'list-runs': { summary: cliText.pipelineRuns, usage: '<id>', args: [1], options: { limit: limitOption }, async run(ctx, w, [id]) { table(ctx, await all(w.orchestration.listRuns(id!, lim(ctx))), [[cliText.run2, ref], [cliText.state, r => (r as { state?: string }).state]]); } },
  create: { summary: cliText.createAPipelineBodyPipelinedraftrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.orchestration.create(body(ctx, cliText.steps), idem(ctx))); } },
  'create-version': { summary: cliText.newDraftVersion, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.orchestration.createVersion(id!, body(ctx, cliText.steps), write(ctx))); } },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.orchestration.getVersion(id!, v!)); } },
  'edit-version': { summary: cliText.editADraft, usage: cliText.idVersion, args: [2], options: writeOptions, async run(ctx, w, [id, v]) { show(ctx, await w.orchestration.editVersion(id!, v!, body(ctx, cliText.steps), write(ctx))); } },
  publish: { summary: cliText.publishAVersion, usage: cliText.idVersion, args: [2], options: guardOptions, async run(ctx, w, [id, v]) { show(ctx, await w.orchestration.publish(id!, v!, write(ctx))); } },
  start: { summary: cliText.executeBodyVersionParametersBudget, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.orchestration.start(id!, body(ctx, 'version, parameters, budget'), write(ctx))); } },
  'get-execution': { summary: cliText.runState, usage: cliText.run3, args: [1], async run(ctx, w, [id]) { show(ctx, await w.orchestration.getExecution(id!)); } },
  advance: {
    summary: cliText.advanceTheRunRetryFailedRetriesFailed, usage: cliText.run3, args: [1], options: { 'retry-failed': { type: 'boolean', description: cliText.retryFailedSteps }, ...guardOptions },
    async run(ctx, w, [id]) { show(ctx, await w.orchestration.advance(id!, { retryFailed: ctx.flags['retry-failed'] === true }, write(ctx))); },
  },
});
const modelProviders = group('model-providers', {
  create: { summary: cliText.registerAModelProviderBodyProviderrequestThe, options: bodyOptions, async run(ctx, w) { show(ctx, await w.modelProviders.create(body(ctx, cliText.provider), idem(ctx))); } },
  get: { summary: cliText.showAProvider, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.modelProviders.get(id!)); } },
  update: { summary: cliText.saveANewProviderRevision, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.modelProviders.update(id!, body(ctx, cliText.provider), write(ctx))); } },
  test: { summary: cliText.testAProviderConnectionBodyProvidertestrequest, usage: '<id>', args: [1], options: { json: jsonOption }, async run(ctx, w, [id]) { show(ctx, await w.modelProviders.test(id!, body(ctx, cliText.testModel))); } },
});
const models = group('models', {
  create: { summary: cliText.registerAModelBodyModelrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.models.create(body(ctx, cliText.model), idem(ctx))); } },
  get: { summary: cliText.showAModel, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.models.get(id!)); } },
  'create-version': { summary: cliText.saveANewVersion, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.models.createVersion(id!, body(ctx, cliText.model), write(ctx))); } },
  'get-invocation': { summary: cliText.showAModelInvocation, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.models.getInvocation(id!)); } },
});
const routingPolicies = group('routing-policies', {
  create: { summary: cliText.createARoutingPolicyBodyRoutingpolicyrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.routingPolicies.create(body(ctx, cliText.policy), idem(ctx))); } },
  get: { summary: cliText.showAPolicy, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.routingPolicies.get(id!)); } },
  'create-version': { summary: cliText.saveANewVersion, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.routingPolicies.createVersion(id!, body(ctx, cliText.policy), write(ctx))); } },
  decide: { summary: cliText.showWhichModelWouldHandleARequest, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.routingPolicies.decide(body(ctx, cliText.request))); } },
});
const memories = group('memories', {
  list: {
    summary: cliText.tessMemories, options: { scope: { type: 'string', description: cliText.personalProjectWorkspaceOrObject }, state: { type: 'string', description: cliText.state }, binding: { type: 'string', description: cliText.linkedObject }, limit: limitOption },
    async run(ctx, w) { const r = await w.memories.list({ scope: flag(ctx, 'scope'), state: flag(ctx, 'state'), binding: flag(ctx, 'binding'), limit: intFlag(ctx, 'limit') }); if (ctx.globals.output === 'json') return show(ctx, r); table(ctx, r.items, [['Id', ref], [cliText.state, m => (m as { state?: string }).state], [cliText.text3, m => String((m as { content?: string }).content ?? '').slice(0, 80)]]); },
  },
  get: { summary: cliText.showAMemory, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.memories.get(id!)); } },
  history: { summary: cliText.memoryVersionsAndDecisions, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.memories.history(id!)); } },
  create: { summary: cliText.createAMemoryBodyMemoryrequestApprovalHappens, options: bodyOptions, async run(ctx, w) { show(ctx, await w.memories.create(body(ctx, cliText.memory), idem(ctx))); } },
  recall: { summary: cliText.recallMemoriesForAContextBodyMemoryrecallrequest, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.memories.recall(body(ctx, cliText.context))); } },
  forget: {
    summary: cliText.forgetAMemory, usage: '<id>', args: [1], options: { reason: { type: 'string', description: cliText.userRequestDefaultRetentionOrAdministrative }, ...guardOptions },
    async run(ctx, w, [id]) { const m = await w.memories.get(id!); show(ctx, await w.memories.forget(id!, { resources: [m.ref], reason: (flag(ctx, 'reason') ?? 'user_request') as never }, write(ctx))); },
  },
});
const tess = group('tess', {
  'default-agent': { summary: cliText.defaultTessAgent, async run(ctx, w) { show(ctx, await w.tess.defaultAgent()); } },
  'register-agent': { summary: cliText.registerAnAgentBodyTessagentspec, options: bodyOptions, async run(ctx, w) { show(ctx, await w.tess.registerAgent(body(ctx, cliText.agent), idem(ctx))); } },
  'update-agent': { summary: cliText.saveANewAgentVersionTheBody, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.tess.updateAgent(id!, body(ctx, cliText.agent), write(ctx))); } },
  'get-agent': { summary: cliText.showAnAgent, usage: '<id>', args: [1], options: { version: { type: 'string', description: cliText.version } }, async run(ctx, w, [id]) { show(ctx, await w.tess.getAgent(id!, { version: flag(ctx, 'version') })); } },
  invoke: { summary: cliText.invokeAnAgentBodyAgentrequest, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.tess.invoke(id!, body(ctx, cliText.request), write(ctx))); } },
  'get-invocation': { summary: cliText.showAnInvocation, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.tess.getInvocation(id!)); } },
  'create-document': { summary: cliText.registerAKnowledgeDocumentBodyTessdocumentrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.tess.createDocument(body(ctx, cliText.document), idem(ctx))); } },
  'update-document': { summary: cliText.saveANewDocumentVersion, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.tess.updateDocument(id!, body(ctx, cliText.document), write(ctx))); } },
  'get-document': { summary: cliText.showADocument, usage: '<id>', args: [1], options: { version: { type: 'string', description: cliText.version } }, async run(ctx, w, [id]) { show(ctx, await w.tess.getDocument(id!, { version: flag(ctx, 'version') })); } },
});
const convFields = [['id', ref], 'title', 'state', 'revision'] as const;
const conversations = group('conversations', {
  list: { summary: cliText.yourTessConversations, options: { limit: limitOption, q: { type: 'string', description: cliText.search2 } }, async run(ctx, w) { table(ctx, await all(w.conversations.list({ ...lim(ctx), q: flag(ctx, 'q') })), [['Id', r => (r as { ref?: { id: string }; id?: string }).ref?.id ?? (r as { id?: string }).id], [cliText.title, r => (r as { title?: string }).title]]); } },
  create: { summary: cliText.openAConversationBodyTessconversationrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.conversations.create(body(ctx, cliText.initialMessage), idem(ctx)), convFields as never); } },
  get: { summary: cliText.showAConversation, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.conversations.get(id!)); } },
  update: { summary: cliText.renamePinOrArchiveBodyConversationpatch, usage: '<id>', args: [1], options: { json: jsonOption, etag: etagOption }, async run(ctx, w, [id]) { show(ctx, await w.conversations.update(id!, body(ctx, cliText.change), write(ctx)), convFields as never); } },
  forget: { summary: cliText.forgetAConversationBodyDeletioncommand, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.conversations.forget(id!, body(ctx, cliText.resourcesAndReason), write(ctx))); } },
  fork: { summary: cliText.forkAConversationFromAPointBody, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.conversations.fork(id!, body(ctx, cliText.point), write(ctx)), convFields as never); } },
  cancel: { summary: cliText.cancelTheCurrentResponseBodyConversationcancelrequest, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.conversations.cancel(id!, body(ctx, cliText.reason), write(ctx))); } },
  'approve-step': { summary: cliText.approveAProposedTessStepBodyConversationsteprequest, usage: cliText.idStep, args: [2], options: writeOptions, async run(ctx, w, [id, s]) { show(ctx, await w.conversations.decideStep(id!, s!, 'approve', body(ctx, cliText.decision), write(ctx)), convFields as never); } },
  'reject-step': { summary: cliText.rejectAProposedTessStep, usage: cliText.idStep, args: [2], options: writeOptions, async run(ctx, w, [id, s]) { show(ctx, await w.conversations.decideStep(id!, s!, 'reject', body(ctx, cliText.decision), write(ctx)), convFields as never); } },
  feedback: { summary: cliText.rateAResponseBodyMessagefeedbackrequest, usage: cliText.idMessage, args: [2], options: writeOptions, async run(ctx, w, [id, m]) { show(ctx, await w.conversations.feedback(id!, m!, body(ctx, cliText.evaluation2), write(ctx)), convFields as never); } },
});
const assistantSpec = (summary: string, fn: 'generateSql' | 'explainSql' | 'fixSql' | 'generateNotebook' | 'describeCatalog' | 'askCatalog' | 'dashboardWidget' | 'describeAutomation') => ({
  summary, options: bodyOptions,
  async run(ctx: Ctx, w: import('@datacube/sdk').WorkspaceClient) { show(ctx, await w.tessAssistant[fn](body(ctx, cliText.request) as never, idem(ctx))); },
});
const tessAssistant = group('tess-assistant', {
  'generate-sql': assistantSpec(cliText.generateSqlFromAQuestionBodyTesssqlgeneraterequest, 'generateSql'),
  'explain-sql': assistantSpec(cliText.explainSqlBodyTesssqlexplainrequest, 'explainSql'),
  'fix-sql': assistantSpec(cliText.fixSqlErrorsBodyTesssqlfixrequest, 'fixSql'),
  'generate-notebook': assistantSpec(cliText.generateNotebookCellsBodyTessnotebookgeneraterequest, 'generateNotebook'),
  'describe-catalog': assistantSpec(cliText.suggestTableAndColumnDescriptionsBodyTesscatalogdescriberequest, 'describeCatalog'),
  'ask-catalog': assistantSpec(cliText.askAboutTheCatalogBodyTesscatalogaskrequest, 'askCatalog'),
  'dashboard-widget': assistantSpec(cliText.suggestADashboardWidgetBodyTessdashboardwidgetrequest, 'dashboardWidget'),
  'describe-automation': assistantSpec(cliText.turnADescriptionIntoAnAutomationBody, 'describeAutomation'),
  'get-response': { summary: cliText.responseParts, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.tessAssistant.getResponse(id!)); } },
});
const connectors = group('connectors', {
  create: { summary: cliText.createAFileConnectorBodyConnectorrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.connectors.create(body(ctx, cliText.connector), idem(ctx))); } },
  list: { summary: cliText.fileConnectors, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.connectors.list(lim(ctx))), [['Id', ref], [cliText.version, r => r.ref.version]]); } },
  get: { summary: cliText.showAConnector, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.connectors.get(id!)); } },
});
const receiptFields = [['id', ref], 'state', 'revision'] as const;
const ingestions = group('ingestions', {
  upload: {
    summary: cliText.uploadAFileToAConnectorBecomes, usage: cliText.connectorFile, args: [2], options: { name: { type: 'string', description: cliText.serverFilenameDefaultTheLocalFilename }, 'idempotency-key': idemOption },
    async run(ctx, w, [connector, file]) { show(ctx, await w.ingestions.upload(connector!, flag(ctx, 'name') ?? basename(file!), readFileSync(file!), idem(ctx)), receiptFields as never); },
  },
  list: { summary: cliText.uploads, options: { limit: limitOption, connector: { type: 'string', description: cliText.onlyThisConnector } }, async run(ctx, w) { table(ctx, await all(w.ingestions.list({ ...lim(ctx), connector: flag(ctx, 'connector') })), [['Id', ref], [cliText.state, r => (r as { state?: string }).state]]); } },
  get: { summary: cliText.showAnUpload, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.ingestions.get(id!)); } },
  'decide-drift': {
    summary: cliText.decideASchemaChangeEvolveNewVersion, usage: cliText.idDecision, args: [2], options: guardOptions,
    async run(ctx, w, [id, decision]) {
      if (!['evolve', 'new_version', 'reject'].includes(decision!)) throw new UsageError(cliText.theDecisionMustBeEvolveNewVersion);
      show(ctx, await w.ingestions.decideDrift(id!, decision as 'evolve' | 'new_version' | 'reject', write(ctx)), receiptFields as never);
    },
  },
});

export const extraCommands: Command[] = [
  ...catalogs, ...schemas, ...jobs, ...runs, ...pipelines, ...volumes, ...warehouses, ...queries, ...dashboardExtras('dashboards'), ...dashboardExtras('lakeview'), ...apps, ...servicePrincipals, ...connections, ...tessAgents, ...workspace,
  ...assets, ...datasets, ...activity, ...feedback, ...workspaceFiles, ...search, ...principals, ...installation, ...backups, ...engines, ...notificationDeliveries,
  ...notebooks, ...orchestration, ...modelProviders, ...models, ...routingPolicies, ...memories, ...tess, ...conversations, ...tessAssistant, ...connectors, ...ingestions,
];
