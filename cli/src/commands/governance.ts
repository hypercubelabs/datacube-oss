import {cliText} from '../strings.ts';
// E4 Commands, Governance: Data Quality, Data Classification, policies, tags, SQL functions, automations, certification,
// access request destinations, audit, preferences, comments and presence. They only use SDK.
import type { CommentTarget } from '@datacube/sdk';
import type { Command, Ctx } from '../types.ts';
import { UsageError } from '../output.ts';
import { all, body, bool, done, etagOption, flag, group, idem, idemOption, jsonOption, lim, limitOption, optionalBody, show, table, write } from './kit.ts';

const writeOptions = { json: jsonOption, etag: etagOption, 'idempotency-key': idemOption } as const;
const bodyOptions = { json: jsonOption, 'idempotency-key': idemOption } as const;
const scopeOptions = { catalog: { type: 'string', description: cliText.onlyThisCatalog }, schema: { type: 'string', description: cliText.onlyThisSchema } } as const;
const scope = (ctx: Ctx) => ({ catalog: flag(ctx, 'catalog'), schema: flag(ctx, 'schema') });
const incidentCols: [string, (r: { table: string; status: string; reasons: string[]; firstDetectedAt: string | null }) => unknown][] = [
  [cliText.table2, r => r.table], [cliText.state, r => r.status], [cliText.reasons, r => r.reasons.join(', ')], [cliText.since, r => r.firstDetectedAt],
];

const dataQuality = group('data-quality', {
  'get-schema': { summary: cliText.schemaQualityMonitor, usage: cliText.catalogSchema3, args: [1], async run(ctx, w, [s]) { show(ctx, await w.dataQuality.getSchemaMonitor(s!)); } },
  'enable-schema': {
    summary: cliText.enableOrUpdateSchemaMonitoringBodyAnomalydetection, usage: cliText.catalogSchema3, args: [1], options: writeOptions,
    async run(ctx, w, [s]) { show(ctx, await w.dataQuality.setSchemaMonitor(s!, body(ctx, cliText.monitorConfiguration), write(ctx))); },
  },
  'disable-schema': {
    summary: cliText.disableSchemaMonitoring, usage: cliText.catalogSchema3, args: [1], options: { etag: etagOption, 'idempotency-key': idemOption },
    async run(ctx, w, [s]) { await w.dataQuality.deleteSchemaMonitor(s!, write(ctx)); done(ctx, `${cliText.monitorFor}${s}${cliText.disabled}`); },
  },
  'list-schemas': {
    summary: cliText.catalogSchemasAndMonitoringStatus, usage: cliText.catalog3, args: [1],
    async run(ctx, w, [c]) { table(ctx, await w.dataQuality.listCatalogSchemas(c!), [['Schema', r => `${r.catalog}.${r.schema}`], [cliText.enabled, r => r.enabled], [cliText.tables, r => r.monitoredTables], [cliText.unhealthy, r => r.unhealthyTables]]); },
  },
  'enable-schemas': {
    summary: cliText.applyMonitoringConfigurationToMultipleSchemasBody, usage: cliText.catalog3, args: [1], options: bodyOptions,
    async run(ctx, w, [c]) { show(ctx, await w.dataQuality.setCatalogSchemas(c!, body(ctx, cliText.schemasAndConfig), idem(ctx))); },
  },
  overview: { summary: cliText.tableHealthOverview, options: scopeOptions, async run(ctx, w) { show(ctx, await w.dataQuality.overview(scope(ctx))); } },
  incidents: {
    summary: cliText.openIncidents, options: { ...scopeOptions, status: { type: 'string', description: cliText.unhealthyHealthyOrError } },
    async run(ctx, w) { table(ctx, await w.dataQuality.listIncidents({ ...scope(ctx), status: flag(ctx, 'status') as never }), incidentCols); },
  },
  'resolved-incidents': { summary: cliText.resolvedIncidents, options: scopeOptions, async run(ctx, w) { table(ctx, await w.dataQuality.listResolvedIncidents(scope(ctx)), incidentCols); } },
  'assign-incident': { summary: cliText.acknowledgeATableIncident, usage: cliText.tableId, args: [1], options: { 'idempotency-key': idemOption }, async run(ctx, w, [id]) { show(ctx, await w.dataQuality.assignIncident(id!, idem(ctx))); } },
  'dismiss-incident': { summary: cliText.dismissATableIncident, usage: cliText.tableId, args: [1], options: { 'idempotency-key': idemOption }, async run(ctx, w, [id]) { show(ctx, await w.dataQuality.dismissIncident(id!, idem(ctx))); } },
  'get-table': { summary: cliText.tableHealthAndHistory, usage: cliText.catalogSchemaTable2, args: [1], async run(ctx, w, [t]) { show(ctx, await w.dataQuality.getTable(t!)); } },
  health: {
    summary: cliText.healthOfMultipleTables, usage: cliText.catalogSchemaTable3, args: [1, 100],
    async run(ctx, w, tables) { show(ctx, await w.dataQuality.health({ tables })); },
  },
  'job-output-tables': {
    summary: cliText.tablesWrittenByAJobAndTheir, usage: '<job-id>', args: [1],
    async run(ctx, w, [id]) { table(ctx, await w.dataQuality.jobOutputTables(id!), [[cliText.table2, r => (r as { table?: string }).table ?? JSON.stringify(r)]]); },
  },
});

const qualityMonitors = group('quality-monitors', {
  get: { summary: cliText.tableProfileMonitor, usage: cliText.catalogSchemaTable2, args: [1], async run(ctx, w, [t]) { show(ctx, await w.qualityMonitors.get(t!)); } },
  create: { summary: cliText.createAMonitorBodyProfiletypeGranularitiesTimestampcolumn, usage: cliText.catalogSchemaTable2, args: [1], options: bodyOptions, async run(ctx, w, [t]) { show(ctx, await w.qualityMonitors.create(t!, body(ctx, cliText.monitorConfiguration), idem(ctx))); } },
  update: { summary: cliText.updateAMonitorCompleteBody, usage: cliText.catalogSchemaTable2, args: [1], options: writeOptions, async run(ctx, w, [t]) { show(ctx, await w.qualityMonitors.update(t!, body(ctx, cliText.monitorConfiguration), write(ctx))); } },
  delete: { summary: cliText.removeAMonitor, usage: cliText.catalogSchemaTable2, args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [t]) { await w.qualityMonitors.delete(t!, write(ctx)); done(ctx, `${cliText.monitorFor}${t}${cliText.removed2}`); } },
  'run-refresh': { summary: cliText.refreshTheProfileNow, usage: cliText.catalogSchemaTable2, args: [1], options: { 'idempotency-key': idemOption }, async run(ctx, w, [t]) { show(ctx, await w.qualityMonitors.runRefresh(t!, idem(ctx))); } },
  'list-refreshes': {
    summary: cliText.profileRefreshes, usage: cliText.catalogSchemaTable2, args: [1],
    async run(ctx, w, [t]) { table(ctx, await w.qualityMonitors.listRefreshes(t!), [['Id', r => r.id], [cliText.state, r => r.state], [cliText.source, r => r.trigger], [cliText.start, r => r.startedAt], [cliText.end, r => r.finishedAt]]); },
  },
  'get-metrics': {
    summary: cliText.profileOrDriftMetrics, usage: cliText.catalogSchemaTable2, args: [1], options: { kind: { type: 'string', description: cliText.profileDefaultOrDrift }, refresh: { type: 'string', description: cliText.refreshId } },
    async run(ctx, w, [t]) { show(ctx, await w.qualityMonitors.getMetrics(t!, { kind: flag(ctx, 'kind') as never, refresh: flag(ctx, 'refresh') })); },
  },
});

const dataClassification = group('data-classification', {
  'get-config': { summary: cliText.catalogClassificationSettings, usage: cliText.catalog3, args: [1], async run(ctx, w, [c]) { show(ctx, await w.dataClassification.getCatalogConfig(c!)); } },
  'update-config': { summary: cliText.enableDisableOrChangeScopeBodyEnabled, usage: cliText.catalog3, args: [1], options: writeOptions, async run(ctx, w, [c]) { show(ctx, await w.dataClassification.updateCatalogConfig(c!, body(ctx, cliText.enabledAndScope), write(ctx))); } },
  'list-catalogs': {
    summary: cliText.catalogsAndClassificationStatus,
    async run(ctx, w) { table(ctx, await w.dataClassification.listCatalogs(), [[cliText.catalog2, r => r.catalog], [cliText.enabled, r => r.enabled], [cliText.scope, r => r.scope], ['Schemas', r => r.selectedSchemas.join(', ')]]); },
  },
  'set-catalogs': { summary: cliText.enableOrDisableMultipleCatalogsBodyCatalogs, options: bodyOptions, async run(ctx, w) { show(ctx, await w.dataClassification.setCatalogs(body(ctx, 'catalogs'), idem(ctx))); } },
  results: {
    summary: cliText.detectedClasses, options: { catalog: scopeOptions.catalog, framework: { type: 'string', description: cliText.eGLgpdGdpr } },
    async run(ctx, w) {
      const r = await w.dataClassification.results({ catalog: flag(ctx, 'catalog'), framework: flag(ctx, 'framework') });
      if (ctx.globals.output === 'json') return show(ctx, r);
      table(ctx, r.items, [[cliText.class, x => x.classKey], [cliText.name3, x => x.name], [cliText.columns, x => x.detectedColumns], [cliText.automaticTagging, x => x.autoTagging]]);
    },
  },
  'get-class': { summary: cliText.detectedColumnsForAClass, usage: cliText.class2, args: [1], options: { catalog: scopeOptions.catalog }, async run(ctx, w, [k]) { show(ctx, await w.dataClassification.getClass(k!, { catalog: flag(ctx, 'catalog') })); } },
  'set-auto-tagging': {
    summary: cliText.classAutomaticTaggingDefaultActiveOrInactive, usage: cliText.classState, args: [2], options: { catalog: scopeOptions.catalog, 'idempotency-key': idemOption },
    async run(ctx, w, [k, state]) { show(ctx, await w.dataClassification.setAutoTagging(k!, { state: state as never, ...(flag(ctx, 'catalog') ? { catalog: flag(ctx, 'catalog')! } : {}) }, idem(ctx))); },
  },
  exclude: { summary: cliText.excludeADetectionFalsePositive, usage: cliText.detection, args: [1], options: { 'idempotency-key': idemOption }, async run(ctx, w, [id]) { show(ctx, await w.dataClassification.excludeDetection(id!, idem(ctx))); } },
  review: {
    summary: cliText.reviewADetectionTaggedExcludedOrNone, usage: cliText.detectionDecision, args: [2], options: { 'idempotency-key': idemOption },
    async run(ctx, w, [id, status]) { show(ctx, await w.dataClassification.reviewDetection(id!, status === 'none' ? null : status as never, idem(ctx))); },
  },
  scan: { summary: cliText.scanNowAllEnabledCatalogsOrCatalog, options: { catalog: scopeOptions.catalog, 'idempotency-key': idemOption }, async run(ctx, w) { show(ctx, await w.dataClassification.startScan(flag(ctx, 'catalog') ? { catalog: flag(ctx, 'catalog')! } : {}, idem(ctx))); } },
  'list-scans': {
    summary: cliText.scans, options: { catalog: scopeOptions.catalog, status: { type: 'string', description: cliText.queuedRunningSucceededFailedOrError } },
    async run(ctx, w) { table(ctx, await w.dataClassification.listScans({ catalog: flag(ctx, 'catalog'), status: flag(ctx, 'status') as never }), [['Id', r => r.id], [cliText.catalog2, r => r.catalog], [cliText.state, r => r.state], [cliText.tables, r => r.tablesScanned], [cliText.start, r => r.startedAt]]); },
  },
});

const classifierCols: [string, (r: { id: string; tagKey: string; tagValue: string | null; summary: string }) => unknown][] = [['Id', r => r.id], ['Tag', r => (r.tagValue ? `${r.tagKey}=${r.tagValue}` : r.tagKey)], [cliText.summary, r => r.summary]];
const dataClassifiers = group('data-classifiers', {
  list: { summary: cliText.customClassifiers, options: { tag: { type: 'string', description: cliText.onlyThisTag } }, async run(ctx, w) { table(ctx, await w.dataClassifiers.list({ tag: flag(ctx, 'tag') }), classifierCols); } },
  get: { summary: cliText.showAClassifier, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.dataClassifiers.get(id!)); } },
  preview: { summary: cliText.previewClassifierDetectionsBodyDataclassifierrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.dataClassifiers.preview(body(ctx, cliText.tagkeyAndRules), idem(ctx))); } },
  create: { summary: cliText.createAClassifierBodyDataclassifierrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.dataClassifiers.create(body(ctx, cliText.tagkeyAndRules), idem(ctx))); } },
  update: { summary: cliText.updateAClassifier, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.dataClassifiers.update(id!, body(ctx, cliText.tagkeyAndRules), write(ctx))); } },
  delete: { summary: cliText.removeAClassifier, usage: '<id>', args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [id]) { await w.dataClassifiers.delete(id!, write(ctx)); done(ctx, `${cliText.classifier}${id}${cliText.removed2}`); } },
});

const policies = group('policies', {
  list: {
    summary: cliText.dataPoliciesForASecurableEG, usage: '<securable>', args: [1],
    options: { 'include-inherited': { type: 'boolean', description: cliText.includeInheritedEntries }, type: { type: 'string', description: cliText.rowFilterColumnMaskGrantOrDeny } },
    async run(ctx, w, [s]) { table(ctx, await w.policies.list(s!, { includeInherited: bool(ctx, 'include-inherited'), type: flag(ctx, 'type') as never }), [['Id', r => (r as { id?: string }).id], [cliText.name3, r => r.name], [cliText.type, r => r.type], ['Securable', r => r.securable]]); },
  },
  create: { summary: cliText.createAPolicyBodyDatapolicyrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.policies.create(body(ctx, 'name, type, securable, ...'), idem(ctx))); } },
  update: { summary: cliText.updateAPolicyCompleteBody, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.policies.update(id!, body(ctx, cliText.completePolicy), write(ctx))); } },
  delete: {
    summary: cliText.removeAPolicyEtagRequiredRevisionFrom, usage: '<id>', args: [1], options: { etag: etagOption, 'idempotency-key': idemOption },
    async run(ctx, w, [id]) {
      const etag = flag(ctx, 'etag');
      if (!etag) throw new UsageError(cliText.provideEtagRevisionTheServerCannotRead);
      await w.policies.delete(id!, { ...write(ctx), etag });
      done(ctx, `${cliText.policy2}${id}${cliText.removed2}`);
    },
  },
  'preview-sql': { summary: cliText.previewEquivalentPolicySqlWithoutSaving, options: bodyOptions, async run(ctx, w) { const r = await w.policies.previewSql(body(ctx, cliText.policy), idem(ctx)); if (ctx.globals.output === 'json') return show(ctx, r); ctx.out.stdout(`${r.sql}\n`); } },
});

const governedTags = group('governed-tags', {
  list: {
    summary: cliText.governedTags, options: { type: { type: 'string', description: cliText.allSystemOrUser }, q: { type: 'string', description: cliText.search2 } },
    async run(ctx, w) { table(ctx, await w.governedTags.list({ type: flag(ctx, 'type') as never, q: flag(ctx, 'q') }), [['Id', r => r.id], [cliText.key, r => r.key], [cliText.values, r => r.allowedValues?.join(', ')], [cliText.system, r => r.system]]); },
  },
  get: { summary: cliText.showATagAndTaggedAssets, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.governedTags.get(id!)); } },
  create: { summary: cliText.createAGovernedTagBodyKeyDescription, options: bodyOptions, async run(ctx, w) { show(ctx, await w.governedTags.create(body(ctx, 'key'), idem(ctx))); } },
  update: { summary: cliText.updateAGovernedTag, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.governedTags.update(id!, body(ctx, cliText.keyAndTheRemainingDefinition), write(ctx))); } },
  delete: { summary: cliText.removeAGovernedTag, usage: '<id>', args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [id]) { await w.governedTags.delete(id!, write(ctx)); done(ctx, `Tag ${id}${cliText.removed2}`); } },
});

const functions = group('functions', {
  list: {
    summary: cliText.sqlFunctionsInASchema, usage: cliText.catalogSchema3, args: [1],
    async run(ctx, w, [s]) {
      const [catalog, schema] = s!.split('.');
      if (!catalog || !schema) throw new UsageError(cliText.useCatalogSchema);
      table(ctx, await w.functions.list(catalog, schema), [[cliText.name3, r => `${r.catalog}.${r.schema}.${r.name}`], [cliText.language, r => r.language], [cliText.returnType, r => r.returnType], [cliText.owner, r => r.owner]]);
    },
  },
  get: { summary: cliText.showAFunction, usage: cliText.catalogSchemaFunction, args: [1], async run(ctx, w, [n]) { show(ctx, await w.functions.get(n!)); } },
  create: { summary: cliText.createAFunctionBodyParametersReturntypeLanguage, usage: cliText.catalogSchemaFunction, args: [1], options: bodyOptions, async run(ctx, w, [n]) { show(ctx, await w.functions.create(n!, body(ctx, cliText.functionDefinition), idem(ctx))); } },
  update: { summary: cliText.updateAFunction, usage: cliText.catalogSchemaFunction, args: [1], options: writeOptions, async run(ctx, w, [n]) { show(ctx, await w.functions.update(n!, body(ctx, cliText.functionDefinition), write(ctx))); } },
  delete: { summary: cliText.removeAFunction, usage: cliText.catalogSchemaFunction, args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [n]) { await w.functions.delete(n!, write(ctx)); done(ctx, `${cliText.function}${n}${cliText.removed2}`); } },
});

const governance = group('governance', {
  run: {
    summary: cliText.runAGovernanceSqlCommandGrantRevoke, usage: '"<sql>"', args: [1], options: { catalog: scopeOptions.catalog, schema: scopeOptions.schema, 'idempotency-key': idemOption },
    async run(ctx, w, [statement]) { show(ctx, await w.sqlCommands.run({ statement: statement!, ...(flag(ctx, 'catalog') ? { catalog: flag(ctx, 'catalog')! } : {}), ...(flag(ctx, 'schema') ? { schema: flag(ctx, 'schema')! } : {}) }, idem(ctx))); },
  },
});

const groupNesting = group('group-nesting', {
  list: { summary: cliText.nestedGroups, async run(ctx, w) { table(ctx, await w.groupNesting.list(), [[cliText.parent, r => r.parent], [cliText.child, r => r.child], [cliText.by, r => r.createdBy]]); } },
  add: { summary: cliText.addAGroupToAnotherGroupAdmin, usage: cliText.parentChild, args: [2], options: { 'idempotency-key': idemOption }, async run(ctx, w, [p, c]) { show(ctx, await w.groupNesting.add(p!, c!, idem(ctx))); } },
  remove: { summary: cliText.removeAGroupFromAnotherGroup, usage: cliText.parentChild, args: [2], options: { 'idempotency-key': idemOption }, async run(ctx, w, [p, c]) { await w.groupNesting.remove(p!, c!, idem(ctx)); done(ctx, `${c}${cliText.removedFrom}${p}.`); } },
});

const tagAutomations = group('tag-automations', {
  list: { summary: cliText.tagAutomations, async run(ctx, w) { table(ctx, await w.tagAutomations.list(), [['Id', r => r.id], [cliText.name3, r => r.name], [cliText.catalog2, r => r.scope.catalog], [cliText.revision, r => r.revision]]); } },
  create: { summary: cliText.createAnAutomationBodyNameScopeConditions, options: bodyOptions, async run(ctx, w) { show(ctx, await w.tagAutomations.create(body(ctx, cliText.automation), idem(ctx))); } },
  update: { summary: cliText.updateAnAutomation, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.tagAutomations.update(id!, body(ctx, cliText.completeAutomation), write(ctx))); } },
  delete: { summary: cliText.removeAnAutomation, usage: '<id>', args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [id]) { await w.tagAutomations.delete(id!, write(ctx)); done(ctx, `${cliText.automation2}${id}${cliText.removed2}`); } },
  run: { summary: cliText.runNow, usage: '<id>', args: [1], options: { 'idempotency-key': idemOption }, async run(ctx, w, [id]) { show(ctx, await w.tagAutomations.run(id!, idem(ctx))); } },
  describe: {
    summary: cliText.askTessForAnAutomationDraftFrom, usage: cliText.description2, args: [1], options: { catalog: scopeOptions.catalog, 'idempotency-key': idemOption },
    async run(ctx, w, [text]) { show(ctx, await w.tagAutomations.describe({ text: text!, ...(flag(ctx, 'catalog') ? { catalog: flag(ctx, 'catalog')! } : {}) }, idem(ctx))); },
  },
});

/** Use `--tag key=value` once per tag. */
const parseTags = (values: unknown): { key: string; value?: string }[] => (Array.isArray(values) ? values : values === undefined ? [] : [values]).map(v => {
  const text = String(v);
  const i = text.indexOf('=');
  return i < 0 ? { key: text } : { key: text.slice(0, i), value: text.slice(i + 1) };
});
const tags = group('tags', {
  'list-keys': { summary: cliText.tagKeysInUse, options: { prefix: { type: 'string', description: cliText.keyPrefix } }, async run(ctx, w) { table(ctx, await w.tags.listKeys({ prefix: flag(ctx, 'prefix') }), [[cliText.key, r => r.key], [cliText.values, r => r.values.join(', ')]]); } },
  get: {
    summary: cliText.objectTags, usage: cliText.typeId, args: [2], options: { 'include-inherited': { type: 'boolean', description: cliText.includeInheritedEntries } },
    async run(ctx, w, [k, id]) { const r = await w.tags.get(k!, id!, { includeInherited: bool(ctx, 'include-inherited') }); if (ctx.globals.output === 'json') return show(ctx, r); table(ctx, r.tags, [[cliText.key, t => t.key], [cliText.value, t => t.value], [cliText.governed, t => t.governed], [cliText.inheritedFrom, t => t.inheritedFrom?.id]]); },
  },
  set: {
    summary: cliText.replaceObjectTagsRepeatTagKeyValue, usage: cliText.typeId, args: [2], options: { tag: { type: 'string', multiple: true, description: cliText.keyOrKeyValue }, etag: etagOption, 'idempotency-key': idemOption },
    async run(ctx, w, [k, id]) { show(ctx, await w.tags.set(k!, id!, parseTags(ctx.flags.tag), write(ctx))); },
  },
});

const certification = group('certification', {
  get: { summary: cliText.objectEndorsement, usage: cliText.typeId, args: [2], async run(ctx, w, [k, id]) { show(ctx, await w.certification.get(k!, id!)); } },
  set: {
    summary: cliText.setCertifiedDeprecatedOrNone, usage: cliText.typeIdEndorsement, args: [3], options: { etag: etagOption, 'idempotency-key': idemOption },
    async run(ctx, w, [k, id, value]) {
      if (!['certified', 'deprecated', 'none'].includes(value!)) throw new UsageError(cliText.theEndorsementMustBeCertifiedDeprecatedOr);
      show(ctx, await w.certification.set(k!, id!, value === 'none' ? null : value as 'certified' | 'deprecated', write(ctx)));
    },
  },
});

const accessRequestDestinations = group('access-request-destinations', {
  get: { summary: cliText.accessRequestDestinationsForAnObject, usage: cliText.typeId, args: [2], async run(ctx, w, [k, id]) { show(ctx, await w.accessRequestDestinations.get(k!, id!)); } },
  update: { summary: cliText.updateDestinationsBodyDestinationsSendtoowners, usage: cliText.typeId, args: [2], options: writeOptions, async run(ctx, w, [k, id]) { show(ctx, await w.accessRequestDestinations.update(k!, id!, body(ctx, 'destinations'), write(ctx))); } },
});

const audit = group('audit', {
  get: { summary: cliText.anAuditTrailEvent, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.audit.get(id!)); } },
});

const preferences = group('preferences', {
  get: { summary: cliText.yourPreferencesThemeLanguageTimeZone, async run(ctx, w) { show(ctx, await w.preferences.get()); } },
  update: { summary: cliText.updateYourPreferencesBodyThemeLocaleTimezone, options: { json: jsonOption, etag: etagOption }, async run(ctx, w) { show(ctx, await w.preferences.update(body(ctx, cliText.preferences), write(ctx))); } },
});

const workspaceSettings = group('workspace-settings', {
  get: { summary: cliText.workspaceSettingsAdminOnly, async run(ctx, w) { show(ctx, await w.workspaceSettings.get()); } },
  update: { summary: cliText.updateWorkspaceSettings, options: { json: jsonOption, etag: etagOption }, async run(ctx, w) { show(ctx, await w.workspaceSettings.update(body(ctx, cliText.settings), write(ctx))); } },
});

const target = (kind: string): CommentTarget => {
  if (kind !== 'query' && kind !== 'notebook') throw new UsageError(cliText.theTargetMustBeQueryOrNotebook);
  return kind;
};
const threadFields = ['id', 'state', 'resolvedBy', 'createdBy', 'createdAt', ['comments', (t: { comments: { author?: string; text: string }[] }) => t.comments.map(c => c.text).join(' | ')]] as const;
const comments = group('comments', {
  list: {
    summary: cliText.commentThreads, usage: '<query|notebook> <id>', args: [2], options: { limit: limitOption, state: { type: 'string', description: cliText.openOrResolved } },
    async run(ctx, w, [k, id]) { table(ctx, await all(w.comments.listThreads(target(k!), id!, { ...lim(ctx), state: flag(ctx, 'state') as never })), [[cliText.conversation, t => t.id], [cliText.state, t => t.state], [cliText.by, t => t.createdBy], [cliText.comments, t => t.comments.length], [cliText.first, t => t.comments[0]?.text]]); },
  },
  get: { summary: cliText.showAConversation, usage: cliText.queryNotebookIdThread, args: [3], async run(ctx, w, [k, id, t]) { show(ctx, await w.comments.getThread(target(k!), id!, t!), threadFields as never); } },
  create: {
    summary: cliText.openAThread, usage: cliText.queryNotebookIdText, args: [3], options: { json: { type: 'string', description: cliText.extrasEGAnchor }, 'idempotency-key': idemOption },
    async run(ctx, w, [k, id, text]) { show(ctx, await w.comments.createThread(target(k!), id!, { ...optionalBody<object>(ctx), text: text! }, idem(ctx)), threadFields as never); },
  },
  reply: { summary: cliText.replyToAThread, usage: cliText.queryNotebookIdThreadText, args: [4], options: { 'idempotency-key': idemOption }, async run(ctx, w, [k, id, t, text]) { show(ctx, await w.comments.reply(target(k!), id!, t!, text!, idem(ctx)), threadFields as never); } },
  edit: { summary: cliText.editYourComment, usage: cliText.queryNotebookIdThreadCommentText, args: [5], async run(ctx, w, [k, id, t, c, text]) { show(ctx, await w.comments.editComment(target(k!), id!, t!, c!, text!), threadFields as never); } },
  delete: { summary: cliText.deleteYourComment, usage: cliText.queryNotebookIdThreadComment, args: [4], async run(ctx, w, [k, id, t, c]) { show(ctx, await w.comments.deleteComment(target(k!), id!, t!, c!), threadFields as never); } },
  resolve: { summary: cliText.resolveAThread, usage: cliText.queryNotebookIdThread, args: [3], async run(ctx, w, [k, id, t]) { show(ctx, await w.comments.resolve(target(k!), id!, t!), threadFields as never); } },
  reopen: { summary: cliText.reopenAThread, usage: cliText.queryNotebookIdThread, args: [3], async run(ctx, w, [k, id, t]) { show(ctx, await w.comments.reopen(target(k!), id!, t!), threadFields as never); } },
});

const presence = group('presence', {
  list: { summary: cliText.peopleViewingTheQueryOrNotebook, usage: '<query|notebook> <id>', args: [2], async run(ctx, w, [k, id]) { const r = await w.presence.list(target(k!), id!); if (ctx.globals.output === 'json') return show(ctx, r); table(ctx, r.items, [[cliText.by, p => (p as { subjectId?: string }).subjectId ?? JSON.stringify(p)]]); } },
  heartbeat: { summary: cliText.recordPresenceFor45Seconds, usage: '<query|notebook> <id>', args: [2], async run(ctx, w, [k, id]) { show(ctx, await w.presence.heartbeat(target(k!), id!)); } },
});

export const governanceCommands: Command[] = [
  ...dataQuality, ...qualityMonitors, ...dataClassification, ...dataClassifiers, ...policies, ...governedTags, ...functions, ...governance, ...groupNesting, ...tagAutomations,
  ...tags, ...certification, ...accessRequestDestinations, ...audit, ...preferences, ...workspaceSettings, ...comments, ...presence,
];
