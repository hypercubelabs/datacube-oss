import {cliText} from '../strings.ts';
// E4 commands, ontology: object types, groups, objects, analyzes, functions, runtimes and actions. They only use SDK.
import type { Command } from '../types.ts';
import { all, body, etagOption, flag, group, idem, idemOption, jsonOption, lim, limitOption, show, table, write } from './kit.ts';

const ref = (o: { ref: { id: string } }) => o.ref.id;
const typeFields = [['id', (v: { ref: { id: string } }) => v.ref.id], ['version', (v: { ref: { version: string } }) => v.ref.version], 'displayName', 'identifierProperty', ['properties', (v: { properties: unknown[] }) => v.properties.length], ['relations', (v: { relations: unknown[] }) => v.relations.length]] as const;
const appFields = [['id', (v: { application: { ref: { id: string } } }) => v.application.ref.id], ['title', (v: { application: { title: string } }) => v.application.title], ['state', (v: { application: { state: string } }) => v.application.state], ['revision', (v: { application: { revision: number } }) => v.application.revision]] as const;
const fnFields = ['id', 'apiName', 'displayName', 'language', 'latestVersion', 'revision', 'updatedAt'] as const;
const execFields = ['id', 'functionId', 'mode', 'version', 'state', 'runtime', 'result', 'failure'] as const;
const objectCols: [string, (o: { object: { objectId: string; typeId: string }; state: string; properties: unknown }) => unknown][] = [
  [cliText.type, o => o.object.typeId], ['Id', o => o.object.objectId], [cliText.state, o => o.state], [cliText.properties, o => JSON.stringify(o.properties).slice(0, 100)],
];
const bodyOptions = { json: jsonOption, 'idempotency-key': idemOption } as const;
const writeOptions = { json: jsonOption, etag: etagOption, 'idempotency-key': idemOption } as const;

const objectTypes = group('object-types', {
  list: {
    summary: cliText.listPublishedObjectTypes, options: { limit: limitOption, group: { type: 'string', description: cliText.onlyThisGroup }, q: { type: 'string', description: cliText.searchNames } },
    async run(ctx, w) {
      const rows = await all(w.objectTypes.list({ ...lim(ctx), group: flag(ctx, 'group'), q: flag(ctx, 'q') }));
      table(ctx, rows, [['Id', r => r.publishedVersion.ref.id], [cliText.name3, r => r.publishedVersion.displayName], [cliText.version, r => r.publishedVersion.ref.version], [cliText.objects, r => r.objectCount]]);
    },
  },
  get: {
    summary: cliText.showATypePublishedVersionObjectCount, usage: '<id>', args: [1],
    async run(ctx, w, [id]) {
      show(ctx, await w.objectTypes.get(id!), [
        ['id', t => t.publishedVersion.ref.id], ['version', t => t.publishedVersion.ref.version], ['displayName', t => t.publishedVersion.displayName],
        ['identifierProperty', t => t.publishedVersion.identifierProperty], ['objectCount', t => t.objectCount], ['versions', t => t.versions.items.map((v: { ref: { version: string } }) => v.ref.version).join(', ')],
      ]);
    },
  },
  create: {
    summary: cliText.createAnObjectTypeBodyObjecttyperequest, options: bodyOptions,
    async run(ctx, w) { show(ctx, await w.objectTypes.create(body(ctx, 'typeId, identifierProperty, properties, relations, projection'), idem(ctx)), typeFields as never); },
  },
  'create-version': {
    summary: cliText.publishANewTypeVersionBodyComplete, usage: '<id>', args: [1], options: writeOptions,
    async run(ctx, w, [id]) { show(ctx, await w.objectTypes.createVersion(id!, body(ctx, cliText.completeTypeDefinition), write(ctx)), typeFields as never); },
  },
  'get-version': {
    summary: cliText.showATypeVersionEGV2, usage: cliText.idVersion, args: [2],
    async run(ctx, w, [id, version]) { show(ctx, await w.objectTypes.getVersion(id!, version!), typeFields as never); },
  },
});

const objectTypeGroups = group('object-type-groups', {
  list: {
    summary: cliText.listObjectTypeGroups, options: { limit: limitOption },
    async run(ctx, w) { table(ctx, await all(w.objectTypeGroups.list(lim(ctx))), [['Id', ref], [cliText.name3, r => r.name], [cliText.description, r => r.description]]); },
  },
  get: { summary: cliText.showAGroup, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.objectTypeGroups.get(id!), [['id', ref], 'name', 'description']); } },
  create: {
    summary: cliText.createAGroupBodyNameDescription, options: bodyOptions,
    async run(ctx, w) { show(ctx, await w.objectTypeGroups.create(body(ctx, cliText.nameAndDescription), idem(ctx)), [['id', ref], 'name', 'description']); },
  },
});

const objects = group('objects', {
  list: {
    summary: cliText.listObjectsOfAType, usage: cliText.type2, args: [1], options: { limit: limitOption, q: { type: 'string', description: cliText.search2 } },
    async run(ctx, w, [type]) { table(ctx, await all(w.objects.list(type!, { ...lim(ctx), q: flag(ctx, 'q') })), objectCols); },
  },
  get: { summary: cliText.showAnObjectWithPropertiesYouCan, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.objects.get(id!)); } },
  'list-relations': {
    summary: cliText.objectRelations, usage: '<id>', args: [1], options: { limit: limitOption },
    async run(ctx, w, [id]) { table(ctx, await all(w.objects.listRelations(id!, lim(ctx))), [['Id', ref], [cliText.type, r => r.relationType], [cliText.source, r => r.source.objectId], [cliText.destination2, r => r.target.objectId]]); },
  },
  'get-relation': { summary: cliText.showARelation, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.objects.getRelation(id!)); } },
  query: {
    summary: cliText.queryObjectsWithAFilterBodyObjectquery, options: { json: jsonOption },
    async run(ctx, w) { const page = await w.objects.query(body(ctx, 'type, filter, limit')); if (ctx.globals.output === 'json') return show(ctx, page); table(ctx, page.items, objectCols); },
  },
  aggregate: { summary: cliText.aggregateObjectsBodyAnalysisaggregatequery, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.objects.aggregate(body(ctx, cliText.aggregationQuery))); } },
  graph: { summary: cliText.objectGraphNeighborhoodBodyObjectgraphrequest, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.objects.graph(body(ctx, cliText.graphRequest))); } },
  path: { summary: cliText.pathBetweenTwoObjectsBodyAnalysispathquery, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.objects.path(body(ctx, cliText.sourceAndDestination))); } },
  geo: { summary: cliText.objectsOnAMapBodyObjectgeorequest, options: { json: jsonOption }, async run(ctx, w) { show(ctx, await w.objects.geo(body(ctx, cliText.mapRequest))); } },
});

const analyses = group('analyses', {
  list: {
    summary: cliText.listAnalyses, options: { limit: limitOption },
    async run(ctx, w) { table(ctx, await all(w.analyses.list(lim(ctx))), [['Id', ref], [cliText.title, r => r.title], [cliText.state, r => r.state], [cliText.revision, r => r.revision]]); },
  },
  get: { summary: cliText.showAnAnalysisDraft, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.analyses.get(id!), appFields as never); } },
  'get-version': { summary: cliText.showAPublishedVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.analyses.getVersion(id!, v!), appFields as never); } },
  create: { summary: cliText.createAnAnalysisBodyAnalysisdraftrequest, options: bodyOptions, async run(ctx, w) { show(ctx, await w.analyses.create(body(ctx, cliText.analysisDraft), idem(ctx)), appFields as never); } },
  update: { summary: cliText.replaceTheDraftBodyAnalysisdraftrequest, usage: '<id>', args: [1], options: writeOptions, async run(ctx, w, [id]) { show(ctx, await w.analyses.update(id!, body(ctx, cliText.analysisDraft), write(ctx)), appFields as never); } },
  publish: { summary: cliText.publishTheDraft, usage: '<id>', args: [1], options: { etag: etagOption, 'idempotency-key': idemOption }, async run(ctx, w, [id]) { show(ctx, await w.analyses.publish(id!, write(ctx)), appFields as never); } },
});

const ontologyFunctions = group('ontology-functions', {
  list: { summary: cliText.listOntologyFunctions, async run(ctx, w) { table(ctx, await all(w.ontologyFunctions.list()), [['Id', r => r.id], [cliText.name3, r => r.apiName], [cliText.language, r => r.language], [cliText.version, r => r.latestVersion], [cliText.revision, r => r.revision]]); } },
  get: { summary: cliText.showAnOntologyFunction, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.ontologyFunctions.get(id!), fnFields as never); } },
  create: { summary: cliText.createAnOntologyFunctionBodyApinameDisplayname, options: bodyOptions, async run(ctx, w) { show(ctx, await w.ontologyFunctions.create(body(ctx, 'apiName, displayName, language'), idem(ctx)), fnFields as never); } },
  publish: {
    summary: cliText.publishAVersionBodyVersionRuntimeEntrypoint, usage: '<id>', args: [1], options: writeOptions,
    async run(ctx, w, [id]) { show(ctx, await w.ontologyFunctions.publish(id!, body(ctx, cliText.versionWithSourceCode), write(ctx)), ['functionId', 'version', 'runtime', 'language', 'entrypoint', 'publishedAt']); },
  },
  'list-versions': { summary: cliText.publishedVersions, usage: '<id>', args: [1], async run(ctx, w, [id]) { table(ctx, await all(w.ontologyFunctions.listVersions(id!)), [[cliText.version, r => r.version], ['Runtime', r => r.runtime], [cliText.publishedBy, r => r.publishedBy], [cliText.at2, r => r.publishedAt]]); } },
  'get-version': { summary: cliText.showAVersion, usage: cliText.idVersion, args: [2], async run(ctx, w, [id, v]) { show(ctx, await w.ontologyFunctions.getVersion(id!, v!)); } },
  execute: {
    summary: cliText.executeAnOntologyFunctionBodyModeTest, usage: '<id>', args: [1], options: writeOptions,
    async run(ctx, w, [id]) { show(ctx, await w.ontologyFunctions.execute(id!, body(ctx, cliText.modeVersionAndArguments), write(ctx)), execFields as never); },
  },
  'get-execution': { summary: cliText.executionStateAndResult, usage: cliText.executionId, args: [1], async run(ctx, w, [id]) { show(ctx, await w.ontologyFunctions.getExecution(id!), execFields as never); } },
});

const runtimes = group('runtimes', {
  list: { summary: cliText.availableRuntimes, async run(ctx, w) { table(ctx, await all(w.runtimes.list()), [[cliText.name3, r => r.name], [cliText.version, r => r.version], [cliText.language, r => r.language], [cliText.libraries, r => r.libraries.length]]); } },
  get: { summary: cliText.showARuntimeAndItsLibraries, usage: cliText.nameVersion, args: [2], async run(ctx, w, [name, v]) { show(ctx, await w.runtimes.get(name!, v!)); } },
});

const actionDefinitions = group('action-definitions', {
  list: { summary: cliText.listActionTypes, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.actionDefinitions.list(lim(ctx))), [['Id', ref], [cliText.version, r => r.ref.version], [cliText.approval, r => r.approval], [cliText.types, r => r.affectedTypes.map(t => t.id).join(', ')]]); } },
  get: { summary: cliText.showAnActionType, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.actionDefinitions.get(id!)); } },
  create: { summary: cliText.createOrPublishAnActionTypeRevision, options: writeOptions, async run(ctx, w) { show(ctx, await w.actionDefinitions.create(body(ctx, cliText.actionDefinition), write(ctx))); } },
});

const actionProposals = group('action-proposals', {
  list: {
    summary: cliText.listActionProposals, options: { limit: limitOption, state: { type: 'string', description: cliText.previewApprovedRejectedExpiredOrInvalidated }, mine: { type: 'boolean', description: cliText.onlyMine } },
    async run(ctx, w) { table(ctx, await all(w.actionProposals.list({ ...lim(ctx), state: flag(ctx, 'state') as never, mine: ctx.flags.mine === true ? true : undefined })), [['Id', ref], [cliText.action, r => r.definition.id], [cliText.state, r => r.state], [cliText.by, r => r.proposedBy], [cliText.expiresAt, r => r.expiresAt]]); },
  },
  get: { summary: cliText.showAProposalAndEffectPreview, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.actionProposals.get(id!)); } },
  create: {
    summary: cliText.proposeAnActionBodyActionproposalrequestAPerson, options: bodyOptions,
    async run(ctx, w) { show(ctx, await w.actionProposals.create(body(ctx, cliText.definitionAndInput), idem(ctx)), [['id', ref], 'state', 'expiresAt', 'previewDigest']); },
  },
});

const approvals = group('approvals', {
  list: { summary: cliText.proposalDecisions, options: { limit: limitOption }, async run(ctx, w) { table(ctx, await all(w.approvals.list(lim(ctx))), [['Id', ref], [cliText.proposal, r => r.proposal.id], [cliText.state, r => r.state], [cliText.by, r => r.subjectId], [cliText.at2, r => r.decidedAt]]); } },
  get: { summary: cliText.showADecision, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.approvals.get(id!)); } },
});

const actionInvocations = group('action-invocations', {
  get: { summary: cliText.actionExecutionState, usage: '<id>', args: [1], async run(ctx, w, [id]) { show(ctx, await w.actionInvocations.get(id!), [['id', ref], 'state', ['proposal', (o: { proposal: { id: string } }) => o.proposal.id], 'localReceipt']); } },
});

export const ontologyCommands: Command[] = [
  ...objectTypes, ...objectTypeGroups, ...objects, ...analyses, ...ontologyFunctions, ...runtimes, ...actionDefinitions, ...actionProposals, ...approvals, ...actionInvocations,
];
