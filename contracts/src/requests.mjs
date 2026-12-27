import { ref, str, en, arr, int, bool, literal, obj, id, digest, time, nullable, decimal, uri, when } from './common.mjs';
import { interfaceRequests, implementation } from './object-interfaces.mjs';
import { fixedNeedsRules, modelPrice, providerModelName, routingRules } from './ai.mjs';
import { typeMetadata, metadataFields, ontologyMetadata, propertyDisplay, propertyDisplayFields, relationDisplay, relationDisplayFields } from './ontology-metadata.mjs';
// DTThe public do not accept principal, policy decision, receipt or status produced by the server.
const microsecondTime = {...time,pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$'};
const relationBacking = obj({ kind: literal('dataset'), dataset: ref('ResourceRef'), sourceColumn: id, targetColumn: id, properties: arr(ref('LogicalColumn'), 0, 100) });
export const requests = {
  ...interfaceRequests,
  TimeSeriesValueType: {oneOf:[obj({type:literal('integer')}),obj({type:literal('double')}),obj({type:literal('decimal'),precision:int(1,38),scale:int(0,38)})]},
  TimeSeriesDefinition: obj({name:id,displayName:{type:'string',maxLength:256},description:{type:'string',maxLength:2000},unit:{type:'string',maxLength:128},seriesIdProperty:id,dataset:ref('ResourceRef'),seriesIdColumn:id,timestampColumn:id,valueColumn:id,valueType:ref('TimeSeriesValueType')},['displayName','description','unit']),
  TimeSeriesQuery: obj({from:microsecondTime,to:microsecondTime,limit:int(1,1000),cursor:nullable(str(2048)),overview:bool},['limit','cursor','overview']),
  ObjectViewWidget: {oneOf:[
    obj({id,kind:literal('properties'),width:{type:'integer',enum:[6,12]},title:str(256),binding:obj({properties:arr(id,0,100)})},['title','binding']),
    obj({id,kind:literal('links'),width:{type:'integer',enum:[6,12]},title:str(256),binding:obj({sourceType:id,relation:id,direction:en('incoming','outgoing')})},['title','binding']),
    obj({id,kind:literal('image'),width:{type:'integer',enum:[6,12]},title:str(256),binding:obj({property:id})},['title']),
    ...['comments','series','source'].map(kind=>obj({id,kind:literal(kind),width:{type:'integer',enum:[6,12]},title:str(256)},['title']))
  ]},
  ObjectViewLayoutRequest: obj({typeVersion:ref('ResourceRef'),tabs:arr(obj({id,name:str(128),widgets:arr(ref('ObjectViewWidget'),0,30)}),1,12)}),
  ObjectWritebackRequest: obj({ destination: ref('TableDestination') }),
  ValueTypeRequest: obj({ id, name: str(256), description: { type: 'string', maxLength: 2000 }, column: ref('OntologyColumn'), constraints: ref('ValueTypeConstraint') }, ['description']),
  SharedPropertyRequest: obj({ id, column: ref('OntologyColumn'), constraints: ref('ValueTypeConstraint'), valueType: nullable(ref('ResourceRef')), displayName: str(256), description: { type: 'string', maxLength: 2000 } }, ['valueType', 'description']),
  ExecutionRequest: obj({ definition: ref('ResourceRef'), runtime: ref('ResourceRef'), inputs: arr(ref('SnapshotRef')), parameters: ref('ParameterValues'), budget: ref('Budget') }),
  // Creation of object type and new version (DAT-41). The server produces ref, source, expressionDigest, policyVersion and watermark; the client only declares the definition.
  ObjectTypeRequest: obj({
    ...typeMetadata,
    titleProperty: {...nullable(id), description: 'Missing in new version saves the current title; null clears the choice. The definition and answer never saves null.'},
    typeId: id,
    identifierProperty: id,
    properties: arr({ ...obj({ column: ref('OntologyColumn'), owner: en('source', 'operational', 'derived'), derivation: nullable(obj({ function: en('days_between', 'is_after'), arguments: arr(id, 2, 2) })), valueType: nullable(ref('ResourceRef')), sharedProperty: nullable(ref('ResourceRef')), sourceEncoding: nullable(en('json')), ...propertyDisplay }, ['valueType', 'sharedProperty', 'sourceEncoding', ...propertyDisplayFields]), allOf: [when('owner', ['source'], { properties: { sourceEncoding: nullable(en('json')) } })] }, 1, 200),
    interfaces: arr(id),
    interfaceImplementations: arr(implementation,0,50),
    timeSeries: arr(ref('TimeSeriesDefinition'),0,100),
    relations: {
      ...arr(obj({ name: id, targetType: ref('ResourceRef'), cardinality: en('one', 'many'), onDelete: en('restrict', 'unlink', 'tombstone'), sourceProperty: id, backing: relationBacking, ...relationDisplay }, ['sourceProperty', 'backing', ...relationDisplayFields]), 0, 100),
      description: 'Optional sourceProperty selects the foreign source key (one), regardless of the name used by the API; without this field, a homonymous property maintains legacy behavior. sourceProperty and backing are unique and mapping is immutable in history. A many relation can declare backing of junction dataset: the columns sourceColumn and targetColumn refer to the keys of objects, properties maps link attributes and duplicate pairs are rejected. Publication requires full reading of columns used without filter or mask; reading requires both tips and the current dataset permission, and only returns authorized attributes without mask. The mapping of a junction relationship is unchangeable in the type history; changing the origin or columns requires another relation name. Without homonymous property or backing, the relationship is manual.',
    },
    projection: obj({ dataset: ref('ResourceRef'), strategy: en('virtual', 'materialized'), sources: arr(ref('ResourceRef'), 1, 10), writeback: obj({dataset:ref('ResourceRef'),mode:literal('latest-overlay')}) }, ['sources','writeback']),
  }, [...metadataFields,'interfaceImplementations','timeSeries']),
  ...Object.fromEntries(Object.entries(ontologyMetadata).filter(([name]) => name.endsWith('Request'))),
  // Query creation saves and new version (DAT-39). The server produces ref, revision, status and executable artifact; the client only declares SQL text, parameter
  // contract (null = no parameters) and datasets that the query can read.
  SavedQueryRequest: obj({ queryId: id, sql: { type: 'string', maxLength: 100000 }, dialect: id, parameters: nullable(ref('InputContract')), parameterDefaults: ref('ParameterValues'), parameterLabels: ref('QueryParameterLabels'), visualizations: arr(ref('QueryVisualization'),0,20), datasets: arr(ref('ResourceRef'), 0, 1000), context: ref('SqlContext') }, ['parameters', 'parameterDefaults', 'parameterLabels', 'visualizations', 'datasets', 'context']),
  // Registration of providers, models and routing policies (DAT-43). The server produces ref, revision/version, credential (SecretRef) and fields in automatic mode.
  // `apiKey` only exists at the entrance: it goes straight to the secret vault and is never returned. Absent in a review = keeps the credentials; null = withdraws.
  ProviderRequest: obj({ id, kind: en('hosted', 'local'), endpoint: uri, regions: arr(id, 1, 50), retention: en('none', 'provider_policy'), allowed: bool, apiKey: { ...nullable(str(4096)), writeOnly: true } }, ['id', 'apiKey']),
  ModelRequest: {
    ...obj({ id, provider: ref('ResourceRef'), providerModelId: providerModelName, providerRevision: nullable(id), reproducibility: en('pinned', 'provider_unversioned'), capabilities: arr(en('text', 'vision', 'embedding', 'tool_call', 'structured_output'), 1, 5), contextTokens: int(1, 10000000), price: modelPrice, allowed: bool }, ['id']),
    allOf: [when('reproducibility', ['pinned'], { properties: { providerRevision: id } })],
  },
  // `automatic` mode, decision makers and `decider` mode exist in the order only to be RECUSADOS with 422 capability_unsupported while Jev, OpenAI Decisions and automatic are off.
  RoutingPolicyRequest: {
    ...obj({ id, mode: en('fixed', 'rules', 'automatic'), allowedModels: arr(ref('ResourceRef'), 1, 200), allowedDeciders: arr(ref('ResourceRef'), 0, 20), regions: arr(id, 1, 50), retention: en('none', 'provider_policy'), externalContextAllowed: bool, decider: nullable(ref('ResourceRef')), budgetUsd: decimal, rules: routingRules }, ['id', 'allowedDeciders', 'decider', 'rules']),
    allOf: [fixedNeedsRules],
  },
  // Routing decision without calling model (admin simulation). Sizes are what the administrator wants to test.
  ProviderTestRequest: obj({ policy: id }),
  RoutingRequest: obj({ policy: id, mode: en('ask', 'explain', 'act'), classification: en('public', 'internal', 'restricted'), inputTokens: int(0, 10000000), outputTokens: int(0, 10000000), hasContext: bool, endpoint: id }, ['hasContext', 'endpoint']),
  // Definition of action (DAT-50): only the `set` step of a OPERACIONAL property; external effect, writeback and approval without person do not exist and are refused (422).
  ActionDefinitionRequest: obj({
    actionId: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    input: ref('LogicalSchema'),
    step: obj({ kind: literal('set'), target: obj({ parameter: id, typeId: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' } }), property: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]{0,63}$' }, value: obj({ parameter: id }) }),
    separationOfDuties: bool,
    proposalTtlSeconds: int(60, 2592000),
    approvalTtlSeconds: int(30, 604800),
    timeoutSeconds: int(1, 30),
  }, ['separationOfDuties', 'proposalTtlSeconds', 'approvalTtlSeconds', 'timeoutSeconds']),
  ActionProposalRequest: obj({ definition: ref('ResourceRef'), input: ref('ParameterValues'), readSet: arr(ref('ObjectRef'), 1) }),
  ApprovalRequest: obj({ previewDigest: digest, inputDigest: digest, decision: en('approve', 'reject'), reason: str(500), apply: bool }, ['reason', 'apply']),
  ActionInvocationRequest: obj({ proposal: ref('ResourceRef'), approval: ref('ResourceRef'), expectedPreviewDigest: digest }),
  VersionRequest: obj({ branch: id, parent: nullable(ref('ResourceRef')), manifestDigest: digest, publish: bool }),
  WorkspaceImportRequest: obj({url:{type:'string',format:'uri',maxLength:4096}}),
  WorkspaceImportResponse: obj({items:arr(ref('WorkspaceEntry'),0,1000)}),
  AssetCloneRequest: obj({name:str(256),parentId:id,includeOutputs:bool},['includeOutputs']),
  FileCreateRequest: obj({ name: str(), parentId: id, content: { type: 'string', maxLength: 1048576 } }, ['content']),
  FileSaveRequest: obj({ content: { type: 'string', maxLength: 1048576 } }),
  AssetRequest: obj({ parent: nullable(ref('ResourceRef')), kind: en('folder', 'dataset', 'pipeline', 'query', 'notebook', 'app', 'ontology', 'agent', 'action', 'file', 'alert', 'tess_agent'), name: str(), classification: en('public', 'internal', 'restricted') }),
  FolderRequest: obj({ parent: ref('ResourceRef'), name: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^/\\\\\\u0000-\\u001f]+$' } }),
  WorkspaceChangeRequest: { ...obj({ name: { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^/\\\\\\u0000-\\u001f]+$' }, parent: ref('ResourceRef'), description: nullable({ type: 'string', maxLength: 10000 }) }, ['name', 'parent', 'description']), minProperties: 1 },
  ImportPlanRequest: obj({ sourceDigest: digest, schemaVersion: { const: 'databricks.local.v1' }, upload: ref('ResourceRef'), demo: bool }),
  ImportRequest: obj({ plan: ref('ResourceRef'), planDigest: digest }),
  DeletionCommand: obj({ resources: arr(ref('ResourceRef'), 1), reason: en('user_request', 'retention', 'administrative') }),
  MemoryRecallRequest: obj({ query: str(1000), scope: en('personal', 'project', 'workspace', 'object'), binding: nullable(ref('ResourceRef')), limit: int(1, 100) }),
  MemoryPage: obj({ items: arr(ref('Memory'), 0, 100), page: ref('PageInfo'), policyVersion: id }),
  EvaluationRequest: obj({ suite: ref('ResourceRef'), agent: ref('ResourceRef'), dataset: ref('SnapshotRef'), repetitions: int(1, 1000), budget: ref('Budget') }),
};
