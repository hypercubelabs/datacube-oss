// Data entirely synthetic and independent of the definition of schemas.
// Schema is not read to invent values; contract changes need to update these cases.
import { alertFixtures } from './alerts.mjs';
import { approvalInboxFixtures } from './approval-inbox.mjs';
import { ontologyBranchFixtures } from './ontology-branches.mjs';
import { automateFixtures } from './automate.mjs';
import { computeFixtures } from './compute.mjs';
export const D = `sha256:${'1'.repeat(64)}`;
export const T = '2026-10-21T12:00:00Z';
export const L = '2026-10-22T12:00:00Z';
export const R = (kind = 'dataset', id = 'synthetic-001', version = 'v1') => ({ tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', kind, id, version });
export const examples = {};
const e = examples;
e.MediaExtractionRequest={expectedDigest:D,mode:'auto',language:'pt'};
e.MediaExtraction={id:'extraction-001',objectId:'document:EX-D001',property:'file',sourceDigest:D,mode:'auto',language:'pt',state:'succeeded',createdAt:T,updatedAt:T,completedAt:T,extractorVersion:'media-v1',error:null};
e.DocumentParsingRequest={volume:'volume-001',paths:['contratos/exemplo.pdf'],destination:{catalog:'workspace',schema:'default',table:'contratos_parsed',mode:'create'},mode:'auto',language:'pt'};
e.DocumentParsingFile={path:'contratos/exemplo.pdf',state:'parsed',elements:1,error:null,incomplete:null};
e.DocumentParsingJob={id:'parse-001',volume:'volume-001',destination:e.DocumentParsingRequest.destination,mode:'auto',language:'pt',state:'succeeded',files:[e.DocumentParsingFile],rows:1,connectorId:'connector-001',importId:'import-001',error:null,createdAt:T,updatedAt:T,completedAt:T};
e.DocumentParsingJobPage={items:[e.DocumentParsingJob],nextCursor:null};
e.MediaExtractionPage={items:[e.MediaExtraction],nextCursor:null};
e.MediaExtractionSegment={index:0,text:'Exemplo ficticio: medidor de agua.',method:'embedded',page:1};
e.MediaExtractionSegmentPage={items:[e.MediaExtractionSegment],nextCursor:null};
e.QueryResultCache = { ref: R('query-result-cache'), query: R('query', 'cached-query', '1'), fingerprint: D, originStatementId: 'origin-run', state: 'ready', createdAt: T, expiresAt: L, byteCount: 64 };
e.ComputeConnection={protocol:'hive-server2-http',serverHostname:'localhost',port:8470,httpPath:'/v1/compute-pools/pool/sql',jdbcUrl:'jdbc:hive2://localhost:8470/default;transportMode=http;httpPath=v1/compute-pools/pool/sql;cookieAuth=false',odbcUrl:null,oauthUrl:null,authentication:['personal_access_token'],canConnect:true};
e.AssetTagsRequest = { tags: ['financeiro', 'mensal'] };
e.AssetTags = { tags: ['financeiro', 'mensal'], revision: 2, updatedAt: T };
e.ResourceRef = R();
e.SecretRef = { provider: 'synthetic-vault', id: 'secret-reference-only', revision: 'r1' };
e.SnapshotRef = { resource: R(), snapshotId: 'snapshot-001', digest: D };
e.Principal = { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', subjectId: 'synthetic-subject', subjectKind: 'human', groups: ['fixture-readers'], purpose: 'contract-validation', sessionExpiresAt: L };
e.Correlation = { requestId: 'req-001', traceId: 'trace-001', runId: 'run-001', attemptId: 'attempt-001' };
e.Retention = { class: 'snapshot', retainUntil: L, legalHold: false, deletionLedgerRequired: true };
e.Budget = { cpuMillis: 1000, memoryBytes: 1048576, timeoutSeconds: 30, inputBytes: 1024, outputBytes: 1024, egressHosts: [], maxCalls: 3 };
e.TypedValue = { type: 'decimal', value: '12345678901234567890.25' };
e.ParameterValues = { amount: e.TypedValue };
e.LogicalColumn = { name: 'amount', type: 'decimal', nullable: false, precision: 24, scale: 2 };
e.OntologyElementType = { type: 'string' };
e.OntologyColumn = { name: 'details', type: 'struct', nullable: true, fields: [{ name: 'label', type: e.OntologyElementType, nullable: false }] };
e.ValueTypeConstraint = { minimum: '0', maximum: '100', minLength: 0, maxLength: 100, minItems: 0, maxItems: 10, pattern: '^[A-Z]+$', allowedValues: [] };
e.ValueType = { ref: R('value-type', 'foundation-code', 'v1'), id: 'foundation-code', name: 'Foundation code', description: 'Fixture only.', column: e.OntologyColumn, constraints: e.ValueTypeConstraint, revision: 1, createdAt: T, updatedAt: T };
e.ValueTypeRequest = { id: e.ValueType.id, name: e.ValueType.name, description: e.ValueType.description, column: e.ValueType.column, constraints: e.ValueType.constraints };
e.SharedProperty = { ref: R('shared-property', 'acquisition-details', 'v1'), id: 'acquisition-details', column: e.OntologyColumn, constraints: e.ValueTypeConstraint, valueType: e.ValueType.ref, displayName: 'Acquisition details', description: 'Fixture only.', revision: 1, createdAt: T, updatedAt: T };
e.SharedPropertyRequest = { id: e.SharedProperty.id, column: e.SharedProperty.column, constraints: e.SharedProperty.constraints, valueType: e.SharedProperty.valueType, displayName: e.SharedProperty.displayName, description: e.SharedProperty.description };
e.ValueTypePage = { items: [e.ValueType], nextCursor: null };
e.SharedPropertyPage = { items: [e.SharedProperty], nextCursor: null };
e.LogicalSchema = { columns: [e.LogicalColumn], schemaVersion: 'v1' };
e.PageInfo = { nextCursor: null, filterDigest: D, order: 'id:asc', expiresAt: L, limit: 100, partial: false };
e.Problem = { type: 'https://datacube.example.invalid/problems/forbidden', title: 'Operação recusada', status: 403, code: 'forbidden', requestId: 'req-001', retryable: false, details: [{ field: 'resource', reason: 'denied' }] };
e.IdempotencyReceipt = { tenantId: 'tenant-fixture', subjectId: 'synthetic-subject', operation: 'create-run', key: 'fixture-key-001', payloadDigest: D, result: R('run','run-001'), committedAt: T, expiresAt: L };
e.InputContract = { schema: e.LogicalSchema, schemaDigest: D };
e.Session = { principal: e.Principal, policyVersion: 'policy-v1', authentication: 'oidc', issuer: 'https://identity.example.invalid' };
e.PolicyCheck = { resource: R(), operation: 'read', purpose: 'contract-validation' };
e.PolicyDecision = { allow: true, policyVersion: 'policy-v1', evaluatedAt: T, expiresAt: L, rowFilterDigest: D, allowedColumns: ['amount'], purpose: 'contract-validation', obligations: ['audit'], reason: 'allowed' };
e.WorkspaceAsset = { ref: R('asset'), parent: null, kind: 'dataset', name: 'Synthetic measurements', ownerSubjectId: 'synthetic-subject', classification: 'internal', revision: 1 };
e.Version = { ref: R('version'), state: 'published', branch: 'main', parent: null, digest: D, publishedAt: T };
e.Schedule = { ref: R('schedule'), target: R('pipeline'), trigger: { kind: 'cron', expression: '0 0 * * *', timezone: 'UTC' }, state: 'enabled', concurrency: 'queue', catchUp: false, revision: 1 };
e.ExecutionSpec = { ref: R('execution-spec'), definitionDigest: D, runtime: R('runtime'), runtimeDigest: D, engineCapability: 'sql-read-v1', inputs: [e.SnapshotRef], outputs: [{ resource: R(), schema: e.LogicalSchema, expectedSnapshot: 'snapshot-001' }], parameters: e.ParameterValues, principal: e.Principal, policyVersion: 'policy-v1', budget: e.Budget, secrets: [e.SecretRef], retention: e.Retention, idempotencyKey: 'fixture-key-001', externalEffects: 'forbidden' };
e.EngineAdapter = { ref: R('engine'), methods: ['capabilities','validate','submit','status','cancel','collect'], dialect: 'ansi-sql', types: ['decimal'], tableOperations: ['read'], streaming: false, gpu: false, udf: false, isolation: 'sandbox', runtimeDigest: D };
e.Lease = { runId: 'run-001', attemptId: 'attempt-001', workerId: 'worker-fixture', fencingToken: 2, issuedAt: T, expiresAt: L, heartbeatAt: T };
e.Run = { ref: R('run','run-001'), state: 'running', specDigest: D, attemptIds: ['attempt-001'], activeAttemptId: 'attempt-001', correlation: e.Correlation, createdAt: T, revision: 1 };
e.Attempt = { id: 'attempt-001', runId: 'run-001', number: 1, state: 'running', lease: e.Lease, startedAt: T, partialArtifacts: [] };
e.CommitReceipt = { id: 'commit-001', runId: 'run-001', attemptId: 'attempt-001', fencingToken: 2, outputs: [e.SnapshotRef], outputChecksums: [D], committedAt: T, lineageEventId: 'lineage-event-001', idempotencyKey: 'fixture-key-001' };
e.CancelRequest = { reason: 'user', expectedRevision: 1 };
e.ComputePool = { ref: R('compute'), engine: R('engine'), state: 'ready', maxConcurrentRuns: 2, maxQueuedRuns: 10, budget: e.Budget, fairness: 'tenant_weighted' };
e.SearchPage = { items: [{ resource: R(), title: 'Synthetic dataset', snippet: 'Fixture only' }], page: e.PageInfo, policyVersion: 'policy-v1' };
e.FavoritesRecents = { subjectId: 'synthetic-subject', favorites: [R()], recents: [{ resource: R(), accessedAt: T }], revision: 1 };
e.Preferences = { subjectId: 'synthetic-subject', theme: 'system', locale: 'pt-BR', timezone: 'UTC', revision: 1 };
e.LocalDocument = { schemaVersion: 'databricks.local.v1', sourceDigest: D, demo: true, documents: [R()], importRequired: true };
e.AuditEvent = { id: 'audit-001', tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', principal: e.Principal, operation: 'read', resource: R(), decision: 'allowed', policyVersion: 'policy-v1', occurredAt: T, correlation: e.Correlation, payloadDigest: D, retention: e.Retention };
e.ArtifactManifest = { ref: R('artifact'), kind: 'pipeline', semver: '1.0.0', state: 'published', digest: D, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: ['dataset.read'], sbomDigest: D, provenanceDigest: D, signature: { keyId: 'synthetic-key-reference', algorithm: 'ed25519', value: 'synthetic-signature-not-valid-cryptography' } };
e.DomainEvent = { eventId: 'event-001', tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', aggregateId: 'synthetic-001', aggregateVersion: 1, eventType: 'dataset.published', eventVersion: 1, occurredAt: T, causationId: 'req-001', correlationId: 'trace-001', payload: { resource: R(), change: 'published', digest: D } };
e.DeletionRequest = { ref: R('deletion'), scope: [R()], policyVersion: 'policy-v1', reason: 'user_request', dependencies: [], purgeAfter: L, backupRetainUntil: L, state: 'planned', ledgerId: 'ledger-001', receipts: [{ system: 'catalog', state: 'pending', completedAt: null }] };
e.PromotionPlan = { ref: R('promotion'), artifacts: [{ resource: R('artifact'), digest: D }], sourceEnvironment: 'dev', targetEnvironment: 'test', dependencyDigests: [], schemaDiffDigest: D, testReportDigest: D, approvals: [R('approval')], bindings: [{ name: 'dataset', resource: R() }], secretsCopied: false, state: 'validated', rollbackAlias: R('artifact','previous') };
e.DatasetVersion = { ref: R(), schema: e.LogicalSchema, format: 'iceberg', snapshot: e.SnapshotRef, producerRun: R('run','run-001'), classification: 'internal', ownerSubjectId: 'synthetic-subject', quality: 'passed', lineage: R('lineage'), retention: e.Retention, physicalBinding: R('binding') };
e.DatasetHistoryItem = { version: 1, committedAt: T, operation: 'create', actor: 'synthetic-subject', snapshot: e.SnapshotRef, rowCount: null, byteCount: null, producerRun: R('run', 'run-001') };
e.DatasetHistoryPage = { items: [e.DatasetHistoryItem], nextCursor: null };
e.DatasetInsightQuery = { run: R('run', 'run-001'), query: R('query', 'query-001'), subjectId: 'synthetic-subject', createdAt: T };
e.DatasetInsightUser = { subjectId: 'synthetic-subject', reads: 1 };
e.DatasetInsightCount = { resource:R('query','query-001'), name:'Consulta',queries:1 };
e.DatasetInsightDay = { date: '2026-10-21', reads: 1 };
e.DatasetInsights = { recentQueries: [e.DatasetInsightQuery], frequentUsers: [e.DatasetInsightUser], dailyReads: [e.DatasetInsightDay], popularity: 1 };
e.IcebergBinding = { ref: R('binding'), catalog: R('physical-catalog'), namespace: ['synthetic'], tableId: 'table-001', formatVersion: 2, snapshotId: '9223372036854775807', metadataDigest: D, capabilities: ['read','snapshot_cas'], engine: R('engine'), certification: 'unverified' };
e.SnapshotCommit = { dataset: R(), expectedSnapshotId: 'snapshot-001', newSnapshotId: 'snapshot-002', metadataDigest: D, runId: 'run-001', attemptId: 'attempt-001', fencingToken: 2, idempotencyKey: 'fixture-key-001', validatedOutputDigest: D };
e.ConnectorSpec = { ref: R('connector'), adapter: 'synthetic-adapter', mode: 'incremental', source: 'https://source.example.invalid', secret: e.SecretRef, cursor: null, offset: '000001', watermark: T, deletePolicy: 'tombstone', dedupeKeys: ['id'], schemaDrift: 'nullable_addition', delivery: 'at_least_once', stableOffsets: false, permissions: ['read'] };
e.FileColumnRule = { column: { name: 'order_id', type: 'string', nullable: false }, source: 'Número do Pedido', sensitive: false, pattern: '^P-[0-9]{5}$', allowed: ['P-00001', 'P-00002'], min: '0', max: '100000', exclusiveMin: '0' };
e.FileConnectorParams = { format: 'csv', encoding: 'utf-8', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy', multilineFields: false, columns: [e.FileColumnRule, { column: { name: 'amount', type: 'decimal', nullable: false, precision: 12, scale: 2 }, sensitive: true }] };
e.TableDestination = { catalog: 'workspace', schema: 'default', table: 'pedidos', mode: 'create' };
e.ConnectorRequest = { name: 'Pedidos', adapter: 'file', classification: 'internal', dedupeKeys: ['order_id'], schemaDrift: 'new_version', file: e.FileConnectorParams, destination: e.TableDestination };
e.Catalog = { ref: R('catalog', 'workspace'), name: 'workspace', ownerSubjectId: 'synthetic-subject', createdAt: T, description: null, metadataRevision: 1 };
e.CatalogRequest = { name: 'workspace' };
e.NamespaceMetadataRequest = { description: 'Dados do workspace.' };
e.CatalogPage = { items: [e.Catalog], nextCursor: null };
e.CatalogSchema = { ref: R('schema', 'workspace.default'), catalog: 'workspace', name: 'default', ownerSubjectId: 'synthetic-subject', createdAt: T, description: null, metadataRevision: 1 };
e.CatalogSchemaRequest = { name: 'default' };
e.CatalogWorkspaceBinding = { id: 'ws-1', name: 'Workspace', access: 'read_write' };
e.CatalogWorkspacesRequest = { mode: 'isolated', workspaces: [e.CatalogWorkspaceBinding] };
e.CatalogWorkspaces = { catalogId: 'cat:00000000000000000000000000000001', ...e.CatalogWorkspacesRequest, revision: 1 };
e.CatalogSchemaPage = { items: [e.CatalogSchema], nextCursor: null };
e.TableSummary = { catalog: 'workspace', schema: 'default', name: 'pedidos', dataset: R('dataset', 'dataset-001', 'v1'), version: 1, ownerSubjectId: 'synthetic-subject', updatedAt: T };
e.TablePage = { items: [e.TableSummary], nextCursor: null };
e.DroppedTable = { dataset: R('dataset', 'dataset-001', 'v1'), catalog: 'workspace', schema: 'default', name: 'pedidos', ownerSubjectId: 'synthetic-subject', droppedBy: 'synthetic-subject', droppedAt: T, restorableUntil: T };
e.DroppedTablePage = { items: [e.DroppedTable], nextCursor: null };
e.ConnectorStartRequest = {};
e.ConnectorPage = { items: [e.ConnectorSpec], nextCursor: null };
e.IngestionReceipt = { ref: R('ingestion', 'ing-001', '1'), connector: R('connector'), dataset: R('dataset'), fileName: 'pedidos.csv', size: 2048, format: 'csv', digest: D, state: 'drift_pending', reason: null, note: 'Nada foi publicado: escolha entre evoluir o schema, criar uma nova versão ou descartar.', createdAt: T, updatedAt: T, subjectId: 'synthetic-subject', rows: { total: 10, accepted: 9, quarantined: 1 }, quarantine: [{ line: 4, reasons: [{ column: 'amount', code: 'valor_invalido', message: 'amount: número inválido' }], sample: { order_id: 'P-00004', amount: '***' } }], datasetVersion: null, schemaVersion: null, drift: { changes: [{ column: 'notes', kind: 'coluna_nova', before: null, after: 'string', compatible: true }], options: { evolve: true, newVersion: true, reject: true } }, decision: null, duplicateOf: null, validationRun: R('run', 'run-001'), publishRun: null, snapshot: null, lineage: null, revision: 1 };
e.IngestionPage = { items: [e.IngestionReceipt], nextCursor: null };
e.IngestionUploadRequest = { connector: 'conn-001', name: 'acervo.csv', size: 15999988, sha256: 'a'.repeat(64) };
e.IngestionUpload = { ref: R('ingestion-upload', 'upl-001', '3'), connector: R('connector'), fileName: 'acervo.csv', size: 15999988, receivedBytes: 1048576, chunkBytes: 524288, maxBytes: 16777216, state: 'open', ingestion: null, revision: 3, expiresAt: T, createdAt: T };
e.DriftDecisionRequest = { decision: 'new_version' };
e.ResultPage = { run: R('run','run-001'), schema: e.LogicalSchema, rows: [[e.TypedValue]], page: e.PageInfo, policyVersion: 'policy-v1', snapshot: e.SnapshotRef, expiresAt: L, byteLimit: 1024 };
e.RowFilter = { column: 'region', operator: 'in', values: [{ type: 'string', value: 'BR' }] };
e.Lineage = { ref: R('lineage'), run: R('run','run-001'), attemptId: 'attempt-001', transformationDigest: D, inputs: [e.SnapshotRef], outputs: [e.SnapshotRef], columns: [], completeness: 'partial', observedAt: T, policyVersion: 'policy-v1' };
e.Discovery = { ref: R('discovery'), origin: 'internal', asset: R(), title: 'Synthetic listing', publisher: 'fixture-publisher', license: 'fixture-only', state: 'available', policyVersion: 'policy-v1' };
e.Lakebase = { ref: R('lakebase'), databaseId: 'db-001', branchId: 'branch-001', parentBranchId: null, state: 'ready', connectionSecret: e.SecretRef, revision: 1, backupPolicy: e.Retention };
e.ImportPlan = { ref: R('import-plan'), sourceDigest: D, schemaVersion: 'databricks.local.v1', targetWorkspace: 'workspace-fixture', idMapping: [{ sourceId: 'legacy-001', targetId: 'imported-001' }], warnings: ['demo_data'], counts: { accepted: 1, rejected: 0, quarantined: 0 }, policyVersion: 'policy-v1', demo: true, excluded: ['sessions','tokens','permissions','costs','eval_results','simulated_receipts'], state: 'preview' };
e.ImportRun = { ref: R('import-run'), plan: R('import-plan'), planDigest: D, idempotencyKey: 'fixture-key-001', run: R('run','run-001'), receipts: [{ sourceId: 'legacy-001', target: R(), state: 'imported', reason: 'valid' }], sourcePreserved: true };
e.MigrationProject = { ref: R('migration'), sources: [R('connector')], target: R(), importPlan: R('import-plan'), run: null, state: 'planned', revision: 1 };
e.IndexDefinition = { ref: R('index'), source: e.SnapshotRef, kind: 'text', state: 'building', policyVersion: 'policy-v1', watermark: null, replaces: null };
e.PipelineVersion = { ref: R('pipeline'), digest: D, steps: [{ id: 'step-001', kind: 'sql', definition: R('query'), dependsOn: [], inputs: [e.SnapshotRef], outputSchema: e.LogicalSchema }], schedule: null, runtime: R('runtime'), state: 'published' };
e.PipelineInputBinding = { fromStep: 'step-001', dataset: 'synthetic-output' };
e.PipelineMaterialization = { operation: 'replace_snapshot', keyColumns: ['id'], digestVersion: 'typed-rows-v1' };
e.PipelineQualityRule = { id: 'has-orders', check: 'min_rows', threshold: 1, mode: 'block' };
e.PipelineStep = { id: 'step-002', kind: 'notebook', definition: R('pipeline', 'synthetic-function'), dependsOn: ['step-001'], inputs: [], bindings: [e.PipelineInputBinding], outputSchema: e.LogicalSchema, runtime: R('runtime') };
e.PipelineDraftRequest = { pipelineId: 'synthetic-pipeline', steps: [...e.PipelineVersion.steps, e.PipelineStep], runtime: R('runtime') };
e.PipelineStartRequest = { version: 'v1', parameters: {}, budget: e.Budget };
e.PipelineAdvanceRequest = { retryFailed: false };
e.PipelineExecution = { ref: R('pipeline-execution'), pipeline: R('pipeline'), definitionDigest: D, state: 'running', revision: 1, steps: [{ stepId: 'step-001', run: R('run'), receiptId: null, submission: 1 }], createdAt: T };
e.PipelinePage = { items: [e.PipelineVersion], nextCursor: null };
e.PipelineRunPage = { items: [e.PipelineExecution], nextCursor: null };
e.SavedQuery = { ref: R('query'), sql: 'SELECT amount FROM synthetic_measurements', dialect: 'ansi-sql', parameters: e.InputContract, datasets: [R()], revision: 1, state: 'draft' };
e.TableColumnMetadata = { name: 'order_id', comment: 'Identificador único do pedido.', tags: ['chave'], revision: 1 };
e.TableMetadataRequest = { description: 'Pedidos recebidos.', tags: ['financeiro'] };
e.TableColumnMetadataRequest = { comment: 'Identificador único do pedido.', tags: ['chave'] };
e.TableDetail = { catalog: 'workspace', schema: 'default', name: 'pedidos', dataset: R('dataset', 'dataset-001', 'v1'), version: 1, columns: [e.LogicalColumn], schemaVersion: 'v1', format: 'iceberg', classification: 'internal', quality: 'passed', ownerSubjectId: 'synthetic-subject', createdAt: T, updatedAt: T, snapshot: e.SnapshotRef, producerRun: R('run', 'run-001', 'v1'), description: 'Pedidos recebidos.', tags: ['financeiro'], metadataRevision: 1, columnMetadata: [e.TableColumnMetadata], dedupeKeys: [] };
e.ActivityRequest = { resource: R('dataset', 'dataset-001', 'current') };
e.ActivityItem = { resource: R('dataset', 'dataset-001', 'current'), kind: 'table', title: 'workspace.default.pedidos', name: 'pedidos', path: 'workspace.default', favorite: false, at: T };
e.ActivityPage = { items: [e.ActivityItem], nextCursor: null };
e.TrashItem = { resource: R('folder', 'folder-001', 'r2'), kind: 'folder', name: 'Projetos', path: '/Users/ana@example.invalid', ownerSubjectId: 'synthetic-subject', createdAt: T, deletedAt: T, contains: 3 };
e.TrashPage = { items: [e.TrashItem], nextCursor: null, trashRetentionDays: 30 };
e.SharedWithMeItem = { resource: R('query', 'query-001', 'r1'), kind: 'query', name: 'Consulta', path: '/Users/bob@example.invalid', ownerSubjectId: 'synthetic-subject', sharedAt: T };
e.SharedWithMePage = { items: [e.SharedWithMeItem], nextCursor: null };
e.SavedQueryListItem = { ...e.SavedQuery, name: 'Vendas por região', ownerSubjectId: 'synthetic-subject', ownerDisplay: null, updatedAt: T, tags: [], favorite: false, tagsRevision: 1 };
e.SavedQueryPage = { items: [e.SavedQueryListItem], nextCursor: null };
e.RunPage = { items: [e.Run], nextCursor: null };
e.WorkflowRun = {ref:R('job-run','job-run-001'),state:'succeeded_with_failures',type:'job',name:'Synthetic job',jobId:'job-001',runAs:'synthetic-subject',runAsName:'Synthetic person',trigger:'manual',createdAt:T,startedAt:T,finishedAt:L,errorCode:'lease_expired',parameters:{marker:'synthetic'},revision:2,attemptIds:[],activeAttemptId:null,repairCount:1,canCancel:false};
e.RunListingItem=e.WorkflowRun;
e.RunListingPage={items:[e.Run,e.WorkflowRun],nextCursor:null};
e.SavedQueryRequest = { queryId: 'orders-by-region', sql: 'SELECT amount FROM synthetic_measurements WHERE amount > $minimum', dialect: 'duckdb', parameters: { schema: { columns: [{ name: 'minimum', type: 'integer', nullable: false }], schemaVersion: 'v1' }, schemaDigest: D }, datasets: [R('dataset')] };
e.SqlContext = { catalog: 'workspace', schema: 'default' };
e.QueryRequest = { query: R('query'), parameters: e.ParameterValues, inputs: [e.SnapshotRef], budget: e.Budget };
e.Notebook = { ref: R('notebook'), cells: [{ id: 'cell-001', kind: 'markdown', source: 'Synthetic notebook', output: null }], kernelRuntime: R('runtime'), dependencyDigest: D, idleTimeoutSeconds: 300, revision: 1, state: 'draft' };
e.ObjectRef = { resource: R('object'), typeId: 'measurement', objectId: 'synthetic-001', revision: 1, sourceSnapshot: e.SnapshotRef };
e.ObjectTypeVersion = { ref: R('object-type'), identifierProperty: 'amount', properties: [{ column: e.LogicalColumn, owner: 'source', source: R(), expressionDigest: null }], interfaces: [], relations: [], policyVersion: 'policy-v1', projection: { source: e.SnapshotRef, strategy: 'materialized', watermark: T } };
e.ObjectRecord = { object: e.ObjectRef, properties: e.ParameterValues, state: 'fresh', policyVersion: 'policy-v1' };
e.Relation = { ref: R('relation'), source: e.ObjectRef, target: { ...e.ObjectRef, resource: R('object','synthetic-002'), objectId: 'synthetic-002' }, relationType: 'related', revision: 1, onDelete: 'restrict', tombstone: false, policyVersion: 'policy-v1' };
e.ObjectQuery = { type: R('object-type'), filters: [{ property: 'amount', operator: 'gt', value: e.TypedValue }], select: ['amount'], orderBy: [{ property: 'amount', direction: 'asc' }], cursor: null, limit: 100 };
e.ObjectPage = { items: [e.ObjectRecord], page: e.PageInfo, policyVersion: 'policy-v1' };
e.GraphQuery = { start: e.ObjectRef, relationTypes: ['related'], maxDepth: 2, maxNodes: 100, timeoutMillis: 1000, cursor: null };
e.GraphPage = { nodes: [e.ObjectRecord], edges: [e.Relation], page: e.PageInfo, policyVersion: 'policy-v1' };
e.GeoQuery = { type: R('object-type'), crs: 'EPSG:4326', bbox: [-10,-10,10,10], crossesAntimeridian: false, distanceUnit: 'meters', limit: 100, cursor: null, provider: null, egressAllowed: false };
e.ActionDefinition = { ref: R('action'), input: e.InputContract, affectedTypes: [R('object-type')], writableProperties: [{ typeId: 'measurement', property: 'amount', owner: 'source', effect: 'writeback' }], preconditionsDigest: D, policyVersion: 'policy-v1', approval: 'human', functionDigest: D, invariantsDigest: D, externalEffects: 'idempotent_adapter', compensation: null, timeoutSeconds: 30, separationOfDuties: false, proposalTtlSeconds: 1800, approvalTtlSeconds: 600 };
e.ActionProposal = { ref: R('action-proposal'), definition: R('action'), input: e.ParameterValues, inputDigest: D, readSet: [e.ObjectRef], effects: [{ target: e.ObjectRef, property: 'amount', owner: 'source', mode: 'writeback', proposedValue: e.TypedValue }], proposedBy: 'tess', state: 'preview', policyVersion: 'policy-v1', expiresAt: L, previewDigest: D };
e.Approval = { ref: R('approval'), proposal: R('action-proposal'), previewDigest: D, inputDigest: D, definitionVersion: 'v1', readSetDigest: D, subjectId: 'synthetic-subject', subjectKind: 'human', state: 'approved', policyVersion: 'policy-v1', decidedAt: T, expiresAt: L };
e.ActionDefinitionPage = { items: [e.ActionDefinition], nextCursor: null };
e.ActionProposalPage = { items: [e.ActionProposal], nextCursor: null };
e.ApprovalPage = { items: [e.Approval], nextCursor: null };
e.ActionInvocation = { ref: R('action-invocation'), proposal: R('action-proposal'), approval: R('approval'), expectedPreviewDigest: D, idempotencyKey: 'fixture-key-001', policyVersion: 'policy-v1', state: 'accepted', externalEffects: [] };
e.ActionReceipt = { id: 'receipt-001', invocation: R('action-invocation'), transactionId: 'tx-001', committedAt: T, changedObjects: [e.ObjectRef], auditEventId: 'audit-001', outboxEventIds: ['event-001'], idempotencyKey: 'fixture-key-001' };
e.Writeback = { ref: R('writeback'), invocation: R('action-invocation'), target: e.ObjectRef, connector: R('connector'), idempotencyKey: 'fixture-key-001', state: 'pending', sourceConfirmed: false, attempts: 0, nextAttemptAt: null };
e.Automation = { ref: R('automation'), kind: 'alert', condition: R('query'), schedule: R('schedule'), effect: R('action'), state: 'enabled', approvalPolicy: 'human_each_effect', revision: 1 };
e.Application = { ref: R('app'), kind: 'dashboard', title: 'Synthetic application', documentDigest: D, bindings: [R()], release: null, state: 'draft', revision: 1 };
e.GraphView = { ref: R('graph-view'), application: R('app'), query: e.GraphQuery, layout: 'force', positions: [], revision: 1 };
e.SemanticMetric = { ref: R('metric'), dataset: e.SnapshotRef, grain: ['measurement'], aggregation: 'sum', measure: 'amount', unit: 'units', timezone: 'UTC', calendar: 'gregorian', filterDigest: D, policyVersion: 'policy-v1' };
e.OAuthClient = { ref: R('oauth-client'), clientId: 'fixture-client', redirectUris: ['https://client.example.invalid/callback'], scopes: ['object.read'], consent: 'required', pkce: 'S256', expiresAt: L, state: 'active' };
e.ApiCredential = { ref: R('credential'), client: R('oauth-client'), subjectId: 'synthetic-service', scopes: ['object.read'], secret: e.SecretRef, expiresAt: L, state: 'active', displayOnce: true, auditEventId: 'audit-001' };
e.Webhook = { ref: R('webhook'), destination: 'https://client.example.invalid/events', eventTypes: ['dataset.published'], signingSecret: e.SecretRef, previousSigningSecret: null, algorithm: 'hmac-sha256', replayWindowSeconds: 300, delivery: 'at_least_once', state: 'active', retention: e.Retention };
e.WebhookDelivery = { id: 'delivery-001', webhook: R('webhook'), event: e.DomainEvent, timestamp: T, signature: D, idempotencyKey: 'fixture-key-001', state: 'pending', attempts: 0, reason: 'queued' };
e.ReplayRequest = { deliveryId: 'delivery-001', approval: R('approval'), reason: 'Synthetic retry', expectedRevision: 1 };
e.Provider = { ref: R('provider'), kind: 'local', endpoint: 'http://model.example.invalid', credential: null, regions: ['local'], retention: 'none', allowed: true, revision: 1 };
e.Model = { ref: R('model'), provider: R('provider'), providerModelId: 'synthetic-model', providerRevision: 'synthetic-v1', reproducibility: 'pinned', capabilities: ['text','tool_call'], contextTokens: 4096, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: T }, allowed: true };
e.RoutingPolicy = { ref: R('routing-policy'), mode: 'rules', automaticEnabled: false, allowedModels: [R('model')], allowedDeciders: [], regions: ['local'], retention: 'none', externalContextAllowed: false, decider: null, minimumConfidence: 0.8, fallback: 'local_rules', decisionTimeoutMillis: 3000, budgetUsd: '0' };
e.RoutingDecision = { selected: R('model'), candidates: [{ model: R('model'), score: 1, confidence: 1 }], decider: R('decider','local-rules'), reason: 'rules', policyVersion: 'policy-v1', costUsd: '0', latencyMillis: 1 };
e.RoutingTrace = { routing: 'auto', taskType: 'sql_complex', tier: 'strong', costTier: 'balanced', fallbackFrom: 'haiku', escalated: true };
e.ProviderRequest = { id: 'synthetic-provider', kind: 'hosted', endpoint: 'https://models.example.invalid/v1', regions: ['eu'], retention: 'none', allowed: true, apiKey: 'synthetic-key-never-real' };
e.ProviderTestRequest = { policy: 'default' };
e.ProviderTestResult = { ok: false, provider: { tenantId: 'tenant-a', workspaceId: 'workspace-a', kind: 'provider', id: 'synthetic-provider', version: 'v1' }, latencyMillis: null, reason: 'no_key' };
e.ModelRequest = { id: 'synthetic-model', provider: R('provider'), providerModelId: 'vendor/synthetic-model', providerRevision: 'synthetic-v1', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 8192, price: { currency: 'USD', inputPerMillion: '0.5', outputPerMillion: '1.5', observedAt: T }, allowed: true };
e.RoutingPolicyRequest = { id: 'synthetic-policy', mode: 'rules', allowedModels: [R('model')], regions: ['eu'], retention: 'none', externalContextAllowed: false, budgetUsd: '1', rules: { pinnedByMode: { ask: 'model' } } };
e.RoutingRequest = { policy: 'synthetic-policy', mode: 'ask', classification: 'internal', inputTokens: 120, outputTokens: 256 };
e.Source = { resource: R(), snapshot: e.SnapshotRef, citationId: 'source-001', locator: 'row:synthetic-001', policyVersion: 'policy-v1', kind: 'dataset', contentDigest: D };
e.Conversation = { ref: R('conversation'), agent: R('agent'), subjectId: 'synthetic-subject', instructionVersion: 'v1', messages: [{ id: 'message-001', role: 'assistant', content: 'Synthetic response', invocation: R('model-invocation'), sources: [e.Source] }], state: 'active', revision: 1 };
e.Agent = { ref: R('agent'), instructionsDigest: D, modelPolicy: R('routing-policy'), tools: [R('tool')], logic: [{ id: 'step-001', kind: 'prompt', next: [], definitionDigest: D }], output: e.InputContract, maxSteps: 3, state: 'published' };
e.ToolDefinition = { ref: R('tool'), action: null, capability: 'read', input: e.InputContract, output: e.InputContract, adapter: 'internal', server: null, allowedOperations: ['dataset.read'], maxCalls: 3, description: 'Read synthetic measurements' };
e.AgentRequest = { mode: 'ask', conversation: R('conversation'), prompt: 'Summarize synthetic measurements', sources: [R()], budget: e.Budget };
e.ModelInvocation = { ref: R('model-invocation'), agent: R('agent'), conversation: R('conversation'), mode: 'ask', provider: R('provider'), model: R('model'), modelRevision: 'synthetic-v1', reproducibility: 'pinned', parameters: e.ParameterValues, promptTemplate: R('template'), sources: [e.Source], memoryIds: [], policyVersion: 'policy-v1', routing: e.RoutingDecision, budget: e.Budget, attempts: [{ model: R('model'), provider: R('provider'), state: 'succeeded', latencyMillis: 1 }], usage: { inputTokens: 10, outputTokens: 5, costUsd: '0', costKind: 'observed' }, state: 'succeeded', answer: 'Synthetic amount [source-001]', stepsRead: [R()] };
e.ToolInvocation = { ref: R('tool-invocation'), tool: R('tool'), contractDigest: D, arguments: e.ParameterValues, principal: e.Principal, policyVersion: 'policy-v1', callIndex: 1, invocation: R('model-invocation'), state: 'accepted' };
e.Evaluation = { ref: R('evaluation'), suite: R('evaluation-suite'), agent: R('agent'), model: R('model'), evaluator: R('evaluator'), dataset: e.SnapshotRef, split: 'test', corpus: [e.SnapshotRef], parameters: e.ParameterValues, repetitions: 2, seeds: [1,2], state: 'queued', metrics: [], criticalFailures: 0, report: null };
e.KnowledgeChunk = { ref: R('chunk'), source: e.Source, documentDigest: D, chunkDigest: D, parser: R('parser'), text: 'Synthetic measurement', embeddingModel: null, embeddingDimensions: null, index: R('index'), policyVersion: 'policy-v1' };
e.Memory = { ref: R('memory'), scope: 'personal', ownerSubjectId: 'synthetic-subject', binding: null, text: 'Prefer synthetic tables', reason: 'Explicit fixture request', kind: 'preference', confidence: 1, sources: [e.Source], sourceKind: 'manual', state: 'active', previousVersions: [], createdAt: T, lastUsedAt: null, useCount: 0, policyVersion: 'policy-v1' };
e.MemoryRequest = { scope: 'personal', binding: null, text: 'Prefer synthetic tables', reason: 'Explicit request', kind: 'preference', sources: [R('conversation')], explicitRequest: true };
e.ImprovementProposal = { ref: R('improvement'), targetKind: 'routing_rules', baseline: R('artifact','baseline'), candidate: R('artifact','candidate'), diffDigest: D, evaluation: R('evaluation'), heldOutDataset: e.SnapshotRef, criticalFailures: 0, purposePreserved: true, budgetUsd: '0', learningConsent: true, state: 'proposed', appliesTo: 'new_conversations', rollback: R('artifact','baseline') };
e.MlExperiment = { ref: R('experiment'), training: { ...e.SnapshotRef, resource: R('dataset','training') }, validation: { ...e.SnapshotRef, resource: R('dataset','validation') }, test: { ...e.SnapshotRef, resource: R('dataset','test') }, featureSet: R('features'), label: 'amount', pointInTime: T, trainingRun: R('run','run-001'), modelArtifact: R('artifact'), metrics: { error: '0.1' }, state: 'draft' };
e.ModelEndpoint = { ref: R('endpoint'), model: R('model'), artifactDigest: D, runtime: R('runtime'), state: 'ready', policyVersion: 'policy-v1', budget: e.Budget, driftMonitor: R('evaluation'), rollback: R('model','previous') };
e.Installation = { ref: R('installation'), release: R('release'), profile: 'compact', state: 'ready', components: [{ name: 'api', version: '1.0.0', digest: D, health: 'healthy' }], installedAt: T };
e.SignedRelease = { ref: R('release'), manifest: { ...e.ArtifactManifest, kind: 'release' }, license: 'license-pending-decision', compatibilityReport: R('report'), migrationDigests: [], state: 'candidate' };
e.UpgradePlan = { ref: R('upgrade'), installation: R('installation'), fromRelease: R('release','old'), toRelease: R('release','new'), migrationDigests: [], preflightReport: R('report'), backup: R('backup'), rollbackSupported: false, rollbackPlan: null, state: 'planned', approval: null };
e.Backup = { ref: R('backup'), installation: R('installation'), state: 'verified', manifestDigest: D, resources: [e.SnapshotRef], keyBackup: e.SecretRef, keysStoredSeparately: true, deletionLedger: R('ledger'), retention: e.Retention, createdAt: T };
e.RestorePlan = { ref: R('restore'), backup: R('backup'), targetInstallation: R('installation'), deletionLedger: R('ledger'), reappliedDeletionLedger: false, reconciliationReport: null, trafficAllowed: false, state: 'planned' };
e.Metering = { tenantId: 'tenant-fixture', workspaceId: 'workspace-fixture', runId: 'run-001', engineMillis: 1, cpuMillis: 1, gpuMillis: null, inputBytes: 100, outputBytes: 10, storageBytes: 100, tokens: 0, observedAt: T, correlation: e.Correlation };
e.UsageDay = { date: '2026-11-01', queries: 3, queryMillis: 1200, computeHours: 0.5, jobRuns: 1, tessCalls: 2, tessInputTokens: 900, tessOutputTokens: 300, tessCostUsd: 0.0123 };
e.UsageReport = { from: '2026-11-01', to: '2026-11-01', days: [e.UsageDay] };
e.ExecutionRequest = { definition: R('pipeline'), runtime: R('runtime'), inputs: [e.SnapshotRef], parameters: e.ParameterValues, budget: e.Budget };
e.ObjectTypeRequest = { typeId: 'order', identifierProperty: 'id', properties: [{ column: { name: 'id', type: 'string', nullable: false }, owner: 'source', derivation: null }, { column: { name: 'priority', type: 'integer', nullable: true }, owner: 'operational', derivation: null }, { column: { name: 'late', type: 'boolean', nullable: true }, owner: 'derived', derivation: { function: 'is_after', arguments: ['operationalDate', 'promisedDate'] } }], interfaces: [], relations: [{ name: 'customer', sourceProperty: 'customerId', targetType: R('object-type', 'customer'), cardinality: 'one', onDelete: 'restrict' }], projection: { dataset: R('dataset'), strategy: 'materialized' } };
e.ActionDefinitionRequest = { actionId: 'set_priority', input: { schemaVersion: 'v1', columns: [{ name: 'order', type: 'string', nullable: false }, { name: 'priority', type: 'string', nullable: true }] }, step: { kind: 'set', target: { parameter: 'order', typeId: 'order' }, property: 'priority', value: { parameter: 'priority' } }, separationOfDuties: false };
e.ActionProposalRequest = { definition: R('action'), input: e.ParameterValues, readSet: [e.ObjectRef] };
e.ApprovalRequest = { previewDigest: D, inputDigest: D, decision: 'approve' };
e.ActionInvocationRequest = { proposal: R('action-proposal'), approval: R('approval'), expectedPreviewDigest: D };
e.VersionRequest = { branch: 'main', parent: null, manifestDigest: D, publish: false };
e.AssetRequest = { parent: null, kind: 'dataset', name: 'Synthetic asset', classification: 'internal' };
e.WorkspaceEntry = { ...e.WorkspaceAsset, createdAt: T, updatedAt: T, path: '/Shared/Synthetic asset', role: null };
e.WorkspaceTree = { root: { ...e.WorkspaceEntry, kind: 'folder', name: 'Workspace', path: '/', role: 'root', parent: null }, home: null, shared: null };
e.FolderPage = { items: [e.WorkspaceEntry], nextCursor: null };
e.FolderRequest = { parent: R('folder'), name: 'Pasta' };
e.WorkspaceChangeRequest = { parent: R('folder'), name: 'Renomeada' };
e.ImportPlanRequest = { sourceDigest: D, schemaVersion: 'databricks.local.v1', upload: R('upload'), demo: true };
e.ImportRequest = { plan: R('import-plan'), planDigest: D };
e.DeletionCommand = { resources: [R()], reason: 'user_request' };
e.MemoryRecallRequest = { query: 'synthetic', scope: 'personal', binding: null, limit: 10 };
e.MemoryPage = { items: [e.Memory], page: e.PageInfo, policyVersion: 'policy-v1' };
e.MemoryHistory = { items: [e.Memory], decisions: [], policyVersion: 'policy-v1' };
e.MemoryDecisionRequest = {};
e.MemoryForgetReceipt = { memory: R('memory'), ledgerId: 'ledger-1', state: 'deleted', forgottenAt: T };
e.EvaluationRequest = { suite: R('evaluation-suite'), agent: R('agent'), dataset: e.SnapshotRef, repetitions: 2, budget: e.Budget };

// An attempt to overpost in each contract. Tipped maps also need to refuse it.
Object.assign(e, {
  "TessAgentSpec": {
    "id": "tess",
    "instructions": "Cite fontes autorizadas.",
    "modelPolicy": "default",
    "tools": [
      {
        "name": "object",
        "maxCalls": 1
      }
    ],
    "maxSteps": 3,
    "maxOutputTokens": 256,
    "classification": "internal",
    "policyDocuments": [],
    "memoryExtraction": false
  },
  "TessAgentVersion": {
    "ref": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "agent",
      "id": "tess",
      "version": "r1"
    },
    "spec": {
      "id": "tess",
      "instructions": "Cite fontes autorizadas.",
      "modelPolicy": "default",
      "tools": [
        {
          "name": "object",
          "maxCalls": 1
        }
      ],
      "maxSteps": 3,
      "maxOutputTokens": 256,
      "classification": "internal",
      "policyDocuments": [],
      "memoryExtraction": false
    },
    "instructionsDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "TessConversationRequest": {
    "agent": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "agent",
      "id": "tess",
      "version": "r1"
    }
  },
  "TessDocumentRequest": {
    "id": "policy",
    "title": "Atendimento",
    "text": "Consultar a fonte.",
    "classification": "internal"
  },
  "TessDocument": {
    "ref": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "knowledge-chunk",
      "id": "policy",
      "version": "r1"
    },
    "document": {
      "id": "policy",
      "title": "Atendimento",
      "text": "Consultar a fonte.",
      "classification": "internal"
    }
  },
  "TessStep": {
    "kind": "read",
    "name": "object",
    "inputDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "TessInvocation": {
    "ref": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "agent-invocation",
      "id": "tess",
      "version": "r1"
    },
    "agent": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "agent",
      "id": "tess",
      "version": "r1"
    },
    "conversation": {
      "tenantId": "tenant-001",
      "workspaceId": "workspace-001",
      "kind": "conversation",
      "id": "tess",
      "version": "r1"
    },
    "mode": "ask",
    "state": "succeeded",
    "answer": "Sem fontes disponíveis.",
    "sources": [],
    "steps": [],
    "modelInvocations": [],
    "proposal": null,
    "requiresHumanApproval": true,
    "effects": 0,
    "memoryExtraction": "disabled"
  }
});
e.TessInvocation.citations = [];
e.QueryHistoryItem = { run: R('run', 'run-001', '1'), query: R('query', 'query-001', '1'), queryName: 'Vendas por região', sql: 'SELECT amount FROM synthetic_measurements', subjectId: 'synthetic-subject', status: 'succeeded', createdAt: T, startedAt: T, finishedAt: L, durationMs: 86400000, rowCount: 3, error: null };
e.QueryHistoryPage = { items: [e.QueryHistoryItem], nextCursor: null };
export const rejected = Object.entries(e).map(([schema, value]) => ({ name: `${schema}: privilege injection`, schema, expected: 'schema', data: { ...value, privileges: ['admin'] } }));
function reject(schema, name, edit) { const data = structuredClone(e[schema]); edit(data); rejected.push({ name, schema, expected: 'schema', data }); }
reject('ResourceRef', 'Tenant ausente', v => delete v.tenantId);
reject('TypedValue', 'Decimal convertido a float', v => v.value = 123.25);
reject('LogicalColumn', 'Decimal sem escala', v => delete v.scale);
reject('LogicalColumn', 'Timestamp sem timezone', v => { v.type = 'timestamp'; delete v.precision; delete v.scale; });
reject('SecretRef', 'Segredo bruto no contrato', v => v.value = 'synthetic-secret-do-not-store');
reject('PolicyDecision', 'Recusa expondo colunas', v => v.allow = false);
reject('EngineAdapter', 'Adapter sem cancelamento', v => v.methods = v.methods.filter(x => x !== 'cancel'));
reject('Lease', 'Fencing zero', v => v.fencingToken = 0);
reject('Run', 'Estado inexistente', v => v.state = 'done');
reject('ExecutionRequest', 'Cliente escolhe privilégio delegado', v => v.principal = e.Principal);
reject('IcebergBinding', 'Snapshot int64 como número', v => v.snapshotId = 9223372036854775807);
reject('IcebergBinding', 'Certificação sem relatório', v => v.certification = 'certified');
reject('ConnectorSpec', 'Exactly once sem offsets estáveis', v => v.delivery = 'exactly_once_certified');
reject('ConnectorSpec', 'Conector sem segredo declarado (nem nulo)', v => delete v.secret);
reject('ConnectorSpec', 'Segredo nulo num adaptador que não é de arquivo', v => v.secret = null);
reject('ConnectorRequest', 'Conector que não é de arquivo', v => v.adapter = 'jdbc');
reject('ActivityItem', 'Atividade de tipo desconhecido', v => v.kind = 'unsupported');
reject('TrashItem', 'Lixeira sem data', v => delete v.deletedAt);
reject('TrashItem', 'Lixeira com tipo que não se restaura', v => v.kind = 'dataset');
reject('SharedWithMeItem', 'Compartilhado sem dono', v => delete v.ownerSubjectId);
reject('SqlContext', 'Contexto com nome em maiúsculas', v => v.schema = 'Default');
reject('SqlContext', 'Contexto com campo extra', v => v.database = 'x');
reject('ActivityItem', 'Atividade sem nome curto', v => delete v.name);
reject('ActivityItem', 'Atividade sem título', v => delete v.title);
reject('ActivityRequest', 'Atividade sem recurso', v => delete v.resource);
reject('ConnectorRequest', 'Chave de deduplicação com nove colunas', v => v.dedupeKeys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
reject('ConnectorRequest', 'Destino com nome em maiúsculas', v => v.destination.table = 'Pedidos');
reject('TableDestination', 'Destino sem esquema', v => delete v.schema);
reject('TableDestination', 'Modo de destino desconhecido', v => v.mode = 'merge');
reject('Catalog', 'Catálogo com nome inválido', v => v.name = 'meu catálogo');
reject('CatalogRequest', 'Catálogo sem nome', v => delete v.name);
reject('NamespaceMetadataRequest', 'Descrição grande demais', v => v.description = 'x'.repeat(2001));
reject('CatalogSchemaRequest', 'Esquema com hífen', v => v.name = 'meu-esquema');
reject('TableSummary', 'Tabela sem versão', v => delete v.version);
reject('DroppedTable', 'Tabela apagada sem prazo de restauração', v => delete v.restorableUntil);
reject('TableDetail', 'Tabela sem colunas', v => v.columns = []);
reject('TableMetadataRequest', 'Tags demais na tabela', v => v.tags = Array.from({ length: 51 }, (_, i) => `tag${i}`));
reject('TableColumnMetadata', 'Metadado de coluna sem revisão', v => delete v.revision);
reject('TableColumnMetadataRequest', 'Tag de coluna longa demais', v => v.tags = ['x'.repeat(257)]);
reject('FileConnectorParams', 'Separador de duas letras', v => v.separator = ';;');
reject('FileConnectorParams', 'Formato de data livre', v => v.dateFormat = 'dd.mm.yy');
reject('FileConnectorParams', 'Arquivo sem colunas esperadas', v => v.columns = []);
reject('FileColumnRule', 'Limite numérico como número JSON', v => v.max = 100000);
reject('IngestionReceipt', 'Estado inexistente', v => v.state = 'done');
reject('IngestionReceipt', 'Amostra com valor que não é texto', v => v.quarantine[0].sample.amount = 12.5);
reject('IngestionReceipt', 'Quarentena sem motivo', v => v.quarantine[0].reasons = []);
reject('IngestionReceipt', 'Decisão inexistente', v => v.decision = 'ignore');
reject('IngestionUploadRequest', 'Arquivo acima do teto de 16 MiB', v => v.size = 16777217);
reject('IngestionUploadRequest', 'Arquivo vazio', v => v.size = 0);
reject('IngestionUpload', 'Estado inexistente', v => v.state = 'uploading');
reject('DriftDecisionRequest', 'Decisão vazia', v => v.decision = '');
reject('ResultPage', 'Página ilimitada', v => v.page.limit = 1001);
reject('RowFilter', 'Filtro sem valores', v => v.values = []);
reject('RowFilter', 'Operador inexistente', v => v.operator = 'like');
reject('ImportPlan', 'Importação de tokens simulados', v => v.excluded = v.excluded.filter(x => x !== 'tokens'));
reject('ImportRun', 'Apagar origem automaticamente', v => v.sourcePreserved = false);
reject('IndexDefinition', 'Vetor sem modelo e dimensão', v => v.kind = 'vector');
reject('IndexDefinition', 'Índice ativo sem validação', v => v.state = 'active');
reject('PipelineStep', 'Python usa kind notebook no enum público v1', v => v.kind = 'python');
reject('PipelineMaterialization', 'Merge não versionado não é substituição completa', v => v.operation = 'merge');
reject('PipelineMaterialization', 'Substituição sem chave explícita', v => v.keyColumns = []);
reject('PipelineQualityRule', 'Regra de coluna sem coluna', v => { v.check = 'not_null'; delete v.column; });
reject('PipelinePage', 'Envelope page não pertence à lista plana', v => { v.page = { nextCursor: null }; delete v.nextCursor; });
reject('PipelineVersion', 'Versão v1 não emite enum python desconhecido por leitores antigos', v => v.steps[0].kind = 'python');
reject('ActionDefinition', 'Ação escreve campo derivado', v => v.writableProperties[0].owner = 'derived');
reject('Approval', 'Modelo aprova a própria ação', v => v.subjectKind = 'service');
reject('ActionInvocation', 'Commit sem recibo local', v => v.state = 'committed');
reject('Writeback', 'Entrega sem confirmação', v => v.state = 'delivered');
reject('Writeback', 'Pendência fingindo alteração na origem', v => v.sourceConfirmed = true);
reject('OAuthClient', 'Callback inseguro', v => v.redirectUris = ['http://client.example.invalid']);
reject('Webhook', 'Janela de replay ilimitada', v => v.replayWindowSeconds = 86400);
reject('Model', 'Modelo dito fixo sem versão', v => v.providerRevision = null);
reject('RoutingPolicy', 'Automático ativado implicitamente', v => v.mode = 'automatic');
reject('RoutingPolicy', 'Modo fixo sem modelo fixado para algum tipo', v => { v.mode = 'fixed'; v.rules = { pinnedByMode: { ask: 'model', explain: 'model' } }; });
reject('ProviderRequest', 'Credencial como SecretRef no pedido (a chave entra por apiKey, nunca como referência escolhida pelo cliente)', v => v.credential = { provider: 'local', id: 'x', revision: '1' });
reject('ProviderRequest', 'Provedor sem região', v => v.regions = []);
reject('ProviderTestResult', 'Motivo fora da lista', v => v.reason = 'texto-livre-do-provedor');
reject('ProviderTestRequest', 'Política com caminho', v => v.policy = '../default');
reject('ModelRequest', 'Modelo dito fixo sem versão', v => v.providerRevision = null);
reject('ModelRequest', 'Preço com moeda diferente', v => v.price.currency = 'EUR');
reject('RoutingPolicyRequest', 'Modo fixo sem regras', v => { v.mode = 'fixed'; delete v.rules; });
reject('RoutingPolicyRequest', 'Política sem modelo permitido', v => v.allowedModels = []);
reject('RoutingRequest', 'Tamanho acima do limite', v => v.inputTokens = 10000001);
reject('RoutingTrace', 'Nível inexistente', v => { v.tier = 'medium'; });
reject('RoutingTrace', 'Tipo de tarefa inexistente', v => { v.taskType = 'poetry'; });
reject('ModelInvocation', 'Custo não medido com valor', v => { v.usage = { inputTokens: null, outputTokens: null, costUsd: '0', costKind: 'not_measured' }; });
reject('ModelInvocation', 'Custo observado sem valor', v => { v.usage = { inputTokens: 1, outputTokens: 1, costUsd: null, costKind: 'observed' }; });
reject('ModelInvocation', 'Ask sem fontes declaradas', v => delete v.sources);
reject('ModelInvocation', 'Act sem proposta', v => v.mode = 'act');
reject('Memory', 'Memória compartilhada sem aprovação', v => v.scope = 'workspace');
reject('Memory', 'Memória maior que300 caracteres', v => v.text = 'x'.repeat(301));
reject('Memory', 'Memória apagada sem ledger', v => v.state = 'deleted');
reject('ImprovementProposal', 'Auto-melhoria de código', v => v.targetKind = 'code');
reject('ImprovementProposal', 'Regressão crítica', v => v.criticalFailures = 1);
reject('ImprovementProposal', 'Aplicação sem Approve', v => v.state = 'applied');
reject('PromotionPlan', 'Copiar segredos implicitamente', v => v.secretsCopied = true);
reject('Backup', 'Backup inclui suas chaves', v => v.keysStoredSeparately = false);
reject('GraphQuery', 'Consulta baixa grafo inteiro', v => v.maxNodes = 1000000);
reject('ActionDefinition', 'Definição escreve origem localmente', v => v.writableProperties[0].effect = 'local');
reject('ActionProposal', 'Preview finge escrita na origem', v => v.effects[0].mode = 'local');
reject('ModelInvocation', 'Sucesso Ask sem resposta', v => delete v.answer);
reject('Version', 'Versão publicada sem digest', v => v.digest = null);
reject('Version', 'Versão publicada sem data', v => delete v.publishedAt);
// Additive vectors of DAT-45 (Application/ObjectPage).
e.AppWidget = { id: 'queue', title: 'Fila', kind: 'object_list', query: { ...e.ObjectQuery, cursor: null } };
e.AppDraftRequest = { kind: 'operational', title: 'Triagem', widgets: [e.AppWidget] };
e.ApplicationVersion = { application: e.Application, widgets: [e.AppWidget] };
e.ApplicationPage = { items: [e.Application], nextCursor: null };
e.AppWidgetReadRequest = { version: 'published', cursor: null, limit: 20, resultId: null };
e.AppWidgetRunRequest = { version: 'published', parameters: {}, inputs: [], budget: e.Budget };
e.AppWidgetRun = { application: R('application'), widgetId: 'sql', query: R('query', 'query-001', '1'), run: e.Run };
e.AppWidgetPage = { kind: 'object_list', widgetId: 'queue', items: e.ObjectPage.items, nextCursor: null, count: 1, policyVersion: 'policy-v1' };
for (const schema of ['AppWidget','AppDraftRequest','ApplicationVersion','ApplicationPage','AppWidgetReadRequest','AppWidgetRunRequest','AppWidgetRun','AppWidgetPage']) reject(schema, 'Campo interno recusado: ' + schema, v => v.internalTable = 'ontologia.objects');
reject('AppWidget', 'Binding de tabela interna recusado', v => v.query.type.kind = 'table');
reject('AppWidget', 'Cursor persistido recusado', v => v.query.cursor = 'cursor-antigo');
rejected.push({ schema: 'AppWidget', name: 'Consulta salva com tabela interna recusada', data: { id: 'sql', title: 'SQL', kind: 'saved_query_result', query: R('table', 'ontologia.objects', '1') } });
rejected.push({ schema: 'AppWidget', name: 'Consulta salva sem versão fixa recusada', data: { id: 'sql', title: 'SQL', kind: 'saved_query_result', query: R('query', 'q', 'current') } });
// Ontology reading lists (DAT-59).
e.ObjectTypeSummary = { publishedVersion: e.ObjectTypeVersion, objectCount: 1 };
e.ObjectTypeList = { items: [e.ObjectTypeSummary], nextCursor: null };
e.ObjectTypeVersionList = { items: [e.ObjectTypeVersion], nextCursor: null };
e.ObjectTypeDetail = { ...e.ObjectTypeSummary, versions: e.ObjectTypeVersionList };
e.ObjectList = { items: [e.ObjectRecord], nextCursor: null };
e.ObjectRelationList = { items: [e.Relation], nextCursor: null };
for (const schema of ['ObjectTypeSummary', 'ObjectTypeList', 'ObjectTypeVersionList', 'ObjectTypeDetail', 'ObjectList', 'ObjectRelationList']) reject(schema, 'Campo interno recusado: ' + schema, v => v.internalTable = 'ontologia.objects');
e.DashboardWidget = { id: 'sales', title: 'Vendas', kind: 'table', query: R('query', 'sales', '1'), mapping: { columns: ['region', 'amount'] } };
e.DashboardCanvasPage = { id: 'overview', title: 'Visão geral', widgets: [e.DashboardWidget] };
e.DashboardFilter = { column: 'region', type: 'string', default: { type: 'string', value: 'BR' } };
e.DashboardDraftRequest = { title: 'Vendas', pages: [e.DashboardCanvasPage], filters: [e.DashboardFilter] };
e.DashboardRenameRequest = { title: 'Vendas por região' };
e.DashboardVersion = { application: { ...e.Application, kind: 'dashboard' }, pages: [e.DashboardCanvasPage], filters: [e.DashboardFilter], documentDigest: D };
e.DashboardScheduleRequest = { cron: '*/5 * * * *', timezone: 'UTC' };
e.DashboardScheduleCommand = {};
e.DashboardSchedule = { dashboard: { ...e.Application.ref, kind: 'app', version: 'v1' }, cron: '*/5 * * * *', timezone: 'UTC', state: 'active', publishedVersion: 'v1', revision: 1, nextRunAt: T, createdAt: T };
e.DashboardSchedulePage = { items: [e.DashboardSchedule] };
e.DashboardListItem = { ...e.DashboardVersion.application, ownerSubjectId: 'synthetic-subject', ownerDisplay: null, updatedAt: T, tags: [], favorite: false, tagsRevision: 1 };
e.DashboardPage = { items: [e.DashboardListItem], nextCursor: null };
e.DashboardWidgetPage = { widgetId: 'sales', kind: 'table', columns: [{ name: 'amount', type: 'integer', nullable: false }], items: [[{ type: 'integer', value: '12' }]], nextCursor: null, expiresAt: L, policyVersion: 'policy-v1' };
for (const schema of ['DashboardFilter', 'DashboardWidget', 'DashboardCanvasPage', 'DashboardDraftRequest', 'DashboardRenameRequest', 'DashboardVersion', 'DashboardScheduleRequest', 'DashboardScheduleCommand', 'DashboardSchedule', 'DashboardSchedulePage', 'DashboardPage', 'DashboardWidgetPage']) reject(schema, 'Dashboard recusa estado interno: ' + schema, v => v.sql = 'SELECT 1');
reject('DashboardWidget', 'Dashboard exige versão fixa', v => v.query.version = 'current');
reject('DashboardWidget', 'Dashboard recusa tabela interna', v => v.query.kind = 'table');
alertFixtures(e, reject);
automateFixtures(e, reject);
approvalInboxFixtures(e, reject);
ontologyBranchFixtures(e, reject);
computeFixtures(e, reject);
reject('AssetTagsRequest', 'Mais de 50 tags', v => v.tags = Array.from({ length: 51 }, (_, i) => `tag-${i}`));
reject('AssetTags', 'Tag longa', v => v.tags = ['a'.repeat(257)]);
reject('SavedQueryListItem', 'Lista exige metadados', v => delete v.favorite);
reject('SavedQueryListItem', 'Lista exige o nome do arquivo', v => delete v.name);
reject('DashboardListItem', 'Lista exige metadados', v => delete v.tags);
export const acceptedVariants = [
  { name: 'Dashboard contador', schema: 'DashboardWidget', data: { ...e.DashboardWidget, kind: 'counter', mapping: { value: 'amount' } } },
  ...['bar', 'line'].map(kind => ({ name: 'Dashboard gráfico ' + kind, schema: 'DashboardWidget', data: { ...e.DashboardWidget, kind, mapping: { x: 'region', y: ['amount'] } } })),
  { name: 'Ingestão: substituir explicitamente a tabela existente', schema: 'ConnectorRequest', data: { ...e.ConnectorRequest, destination: { ...e.TableDestination, mode: 'replace' }, dedupeKeys: [] } },
  { name: 'Execução: saída com substituição completa explícita', schema: 'ExecutionSpec', data: { ...e.ExecutionSpec, outputs: [{ ...e.ExecutionSpec.outputs[0], operation: 'replace_snapshot' }] } },
  { name: 'Conector de arquivo: sem credencial, com parâmetros brasileiros e destino', schema: 'ConnectorSpec', data: { ...e.ConnectorSpec, adapter: 'file', mode: 'incremental', source: 'upload:file', secret: null, offset: null, watermark: null, name: 'Pedidos', dataset: R('dataset', 'dataset-001', '1'), file: e.FileConnectorParams } },
  { name: 'Recibo publicado: sem amostra, com snapshot e linhagem', schema: 'IngestionReceipt', data: { ...e.IngestionReceipt, state: 'published', note: '9 linhas publicadas; 1 foi para a quarentena.', drift: null, quarantine: [], datasetVersion: 'v1', schemaVersion: '1.0', validationRun: R('run', 'run-001'), publishRun: R('run', 'run-002'), snapshot: e.SnapshotRef, lineage: R('lineage', 'lin-001', '1') } },
  { name: 'Recibo duplicado: aponta o recibo anterior, sem contagem', schema: 'IngestionReceipt', data: { ...e.IngestionReceipt, state: 'duplicate', note: 'Arquivo idêntico a um envio anterior; nada foi duplicado.', rows: { total: null, accepted: null, quarantined: null }, drift: null, quarantine: [], duplicateOf: R('ingestion', 'ing-000', '1'), validationRun: null } },
  { name: 'Política em modo fixo com um modelo por tipo', schema: 'RoutingPolicy', data: { ...e.RoutingPolicy, mode: 'fixed', rules: { pinnedByMode: { ask: 'model', explain: 'model', act: 'model' } } } },
  { name: 'Invocação com uso que o provedor não informou: não medido, nada estimado', schema: 'ModelInvocation', data: { ...e.ModelInvocation, usage: { inputTokens: null, outputTokens: null, costUsd: null, costKind: 'not_measured' } } },
  { name: 'Invocação aceita sem tentativa ou resposta inventada', schema: 'ModelInvocation', data: Object.fromEntries(Object.entries({ ...e.ModelInvocation, state: 'accepted', attempts: [], usage: { inputTokens: 0, outputTokens: 0, costUsd: '0', costKind: 'observed' } }).filter(([k]) => k !== 'answer')) },
  { name: 'Double como texto repr', schema: 'TypedValue', data: { type: 'double', value: '1.5e-07' } },
  { name: 'Problem de consulta com a mensagem do motor', schema: 'Problem', data: { ...e.Problem, status: 422, code: 'invalid_schema', details: [{ field: 'run.function', reason: 'invalid' }], errorClass: 'binder', message: 'Binder Error: Referenced column "x" not found in FROM clause!' } },
  { name: 'Data civil', schema: 'TypedValue', data: { type: 'date', value: '2026-10-21' } },
  { name: 'Binário base64', schema: 'TypedValue', data: { type: 'binary', encoding: 'base64', value: 'AQID' } },
  { name: 'Geometria WKT com CRS explícito', schema: 'TypedValue', data: { type: 'geometry', encoding: 'wkt', crs: 'EPSG:4326', value: 'POINT (0 0)' } },
];

// DAT-66: old forms remain accepted; new fields have public limits.
e.ObjectTypeGroupRequest = { name: 'Logística', description: 'Operação de entregas' };
e.ObjectTypeGroup = { ref: R('object-type-group', 'logistics'), ...e.ObjectTypeGroupRequest };
e.ObjectTypeGroupList = { items: [e.ObjectTypeGroup], nextCursor: null };
for (const schema of ['ObjectTypeGroupRequest', 'ObjectTypeGroup', 'ObjectTypeGroupList']) reject(schema, 'Campo interno recusado: ' + schema, v => v.internal = true);
const typeMetadata = { displayName: 'Pedido', pluralName: 'Pedidos', description: 'x'.repeat(2000), icon: 'cube', color: '#6366F1', groups: ['logistics'] };
for (const schema of ['ObjectTypeRequest', 'ObjectTypeVersion']) {
  acceptedVariants.push({ name: schema + ': metadados opcionais', schema, data: { ...e[schema], ...typeMetadata } });
  for (const [field, value] of [['description', 'x'.repeat(2001)], ['icon', 'unknown'], ['color', 'red'], ['groups', ['logistics', 'logistics']]]) reject(schema, schema + ': ' + field + ' inválido', v => Object.assign(v, typeMetadata, { [field]: value }));
}

// DAT-248 (ONT-06 to ONT-15): property and type keys, health and cleaning of Ontology Manager.
const propertySettings = { visibility: 'prominent', editable: false, searchable: false, required: true, sensitive: true };
const typeSwitches = { searchEnabled: false, objectViewsEnabled: false, timeSeriesEnabled: false, geoEnabled: true, geoProperties: { latitude: 'lat', longitude: 'lon' }, sourceSync: 'manual' };
for (const schema of ['ObjectTypeRequest', 'ObjectTypeVersion']) {
  const withSettings = v => ({ ...v, properties: v.properties.map((p, i) => i === 0 ? { ...p, ...propertySettings } : p) });
  acceptedVariants.push({ name: schema + ': chaves da propriedade', schema, data: withSettings(e[schema]) });
  acceptedVariants.push({ name: schema + ': chaves do tipo', schema, data: { ...e[schema], ...typeSwitches } });
  acceptedVariants.push({ name: schema + ': porcentagem e link', schema, data: { ...e[schema], properties: e[schema].properties.map((p, i) => i === 0 ? { ...p, valueFormatting: { kind: 'percent' } } : p) } });
  reject(schema, schema + ': visibilidade fechada', v => { v.properties[0].visibility = 'secret'; });
  reject(schema, schema + ': sincronização fechada', v => { v.sourceSync = 'hourly'; });
  reject(schema, schema + ': geo exige latitude e longitude', v => { v.geoProperties = { latitude: 'lat' }; });
  reject(schema, schema + ': link sem campos extras', v => { v.properties[0].valueFormatting = { kind: 'link', currencyCode: 'BRL' }; });
}
e.OntologyHealthIssue = { severity: 'error', code: 'source_column_missing', typeId: 'order', property: 'amount' };
e.OntologyHealthReport = { items: [e.OntologyHealthIssue, { severity: 'warning', code: 'required_values_missing', typeId: 'order', property: 'amount', count: 3 }], checkedAt: T };
e.OntologyCleanupCandidate = { kind: 'property', typeId: 'order', property: 'note', reason: 'property_empty', version: 'v2' };
e.OntologyCleanupList = { items: [e.OntologyCleanupCandidate, { kind: 'object-type', typeId: 'draft', reason: 'type_unused', version: 'v1' }], checkedAt: T };
for (const schema of ['OntologyHealthIssue', 'OntologyHealthReport', 'OntologyCleanupCandidate', 'OntologyCleanupList']) reject(schema, schema + ': objeto fechado', v => { v.message = 'texto livre'; });
reject('OntologyHealthIssue', 'OntologyHealthIssue: código fechado', v => { v.code = 'raw database content'; });

Object.assign(examples, {
  FeedbackRequest: { page: '/workspace', text: 'Melhorar a navegação', rating: 4 },
  Feedback: { id: 'feedback-1', workspaceId: 'ws-1', subjectId: 'ana', page: '/workspace', text: 'Melhorar a navegação', rating: 4, createdAt: '2026-10-25T00:00:00.000Z' },
  FeedbackPage: { items: [], nextCursor: null },
});

for (const schema of ['FeedbackRequest', 'Feedback', 'FeedbackPage']) rejected.push({ schema, name: schema + ': objeto fechado', data: { ...examples[schema], untrusted: true } });

Object.assign(examples, {
 WorkspaceFile: {ref:examples.WorkspaceAsset.ref,asset:{...examples.WorkspaceAsset,kind:'file'},name:'exemplo.py',content:'print(1)',language:'python',sizeBytes:8,revision:1},
 FileCommentThreadRequest: { anchor: { cellId: 'primary', version: 2 }, text: 'Conferir a saída.' },
 WorkspaceFileVersionSummary: { revision: 2, createdAt: T, createdBy: 'ana' },
 WorkspaceFileVersionPage: { items: [{ revision: 2, createdAt: T, createdBy: 'ana' }], nextBefore: 2 },
 WorkspaceFileVersion: { revision: 2, createdAt: T, createdBy: 'ana', content: 'print(2)' },
 FileCreateRequest:{name:'exemplo.py',parentId:'folder-1',content:''}, FileSaveRequest:{content:'print(2)'},
 AssetCloneRequest:{name:'Cópia',parentId:'folder-1',includeOutputs:true},
 WorkspaceImportRequest:{url:'https://allowed.example.invalid/notebook.ipynb'},WorkspaceImportResponse:{items:[]},
});
rejected.push(
 {schema:'FileCommentThreadRequest',name:'Arquivo sem revisão',data:{anchor:{cellId:'primary'},text:'Conferir a saída.'}},
 {schema:'FileCommentThreadRequest',name:'Célula inexistente no arquivo',data:{anchor:{cellId:'cell-1',version:2},text:'Conferir a saída.'}},
);
for(const schema of ['WorkspaceFile','WorkspaceFileVersionSummary','WorkspaceFileVersionPage','WorkspaceFileVersion','FileCommentThreadRequest','FileCreateRequest','FileSaveRequest','AssetCloneRequest','WorkspaceImportRequest','WorkspaceImportResponse'])rejected.push({schema,name:schema+': objeto fechado',data:{...examples[schema],untrusted:true}});

// DAT-92: Reading metadata are additives and never client commands.
for (const schema of ['Run', 'ResultPage', 'QueryHistoryItem']) {
  acceptedVariants.push({ name: `${schema}: resultado do cache`, schema, data: { ...e[schema], from_result_cache: true, cache_origin_statement_id: 'origin-run' } });
  reject(schema, `${schema}: flag de cache exige boolean`, value => value.from_result_cache = 'true');
}
// DAT-248 (M3 navigation): Physical execution read by Runs screen tells what it ran and who asked for; without file reading, the name is null.
acceptedVariants.push({ name: 'Run: nome, tipo e quem rodou', schema: 'Run', data: { ...e.Run, name: 'Pedidos por região', definitionKind: 'query', runAs: 'synthetic-subject' } });
acceptedVariants.push({ name: 'Run: arquivo sem leitura', schema: 'Run', data: { ...e.Run, name: null, definitionKind: 'notebook', runAs: 'synthetic-subject' } });
reject('Run', 'Run: tipo vazio', value => value.definitionKind = '');
acceptedVariants.push({ name: 'QueryHistoryItem: consulta sem arquivo e run de outra pessoa', schema: 'QueryHistoryItem', data: { ...e.QueryHistoryItem, queryName: null, rowCount: null } });
// DAT-275 (SQL-24): Query profile measured by the engine, flat list in preorder; the Query History item says if the run has profile.
e.QueryProfileOperator = { id: 1, parent: 0, name: 'SEQ_SCAN', timeUs: 120, rows: 3, rowsScanned: 3, details: [{ key: 'Table', value: 'synthetic_measurements' }] };
e.QueryProfile = { runId: 'run-001', measuredAt: T, totalTimeUs: 900, cpuTimeUs: 400, rowsReturned: 3, rowsScanned: 3, peakMemoryBytes: 262144, truncated: false,
  operators: [{ ...e.QueryProfileOperator, id: 0, parent: null, name: 'PROJECTION', rowsScanned: 0, details: [] }, e.QueryProfileOperator] };
acceptedVariants.push({ name: 'QueryHistoryItem: run com Query profile', schema: 'QueryHistoryItem', data: { ...e.QueryHistoryItem, hasProfile: true } });
// DAT-275 (SQL-04): SQL Editor snippet in Query History, with the query saved from where it came out.
acceptedVariants.push({ name: 'QueryHistoryItem: trecho do SQL Editor', schema: 'QueryHistoryItem', data: { ...e.QueryHistoryItem, query: R('query', 'sample-editor-0123456789abcdef', '1'), originQuery: R('query', 'query-001', '1') } });
reject('QueryHistoryItem', 'QueryHistoryItem: origem do trecho exige referência', value => value.originQuery = 'query-001');
for (const schema of ['QueryProfile', 'QueryProfileOperator']) rejected.push({ schema, name: `${schema}: objeto fechado`, expected: 'schema', data: { ...e[schema], privileges: ['admin'] } });
reject('QueryProfile', 'QueryProfile: tempo negativo recusado', value => value.totalTimeUs = -1);
reject('QueryProfile', 'QueryProfile: sem operadores recusado', value => value.operators = []);
reject('QueryProfileOperator', 'QueryProfileOperator: detalhe vazio recusado', value => value.details = [{ key: 'Table', value: '' }]);
reject('QueryHistoryItem', 'QueryHistoryItem: hasProfile exige boolean', value => value.hasProfile = 'true');
acceptedVariants.push({ name: 'QueryRequest: cache desabilitado', schema: 'QueryRequest', data: { ...e.QueryRequest, use_cached_result: false } });
reject('QueryRequest', 'QueryRequest: cache exige boolean', value => value.use_cached_result = 'false');
reject('QueryRequest', 'QueryRequest: cliente não declara cache hit', value => value.from_result_cache = true);

// DAT-113: public contracts for interfaces and concrete identity, without actual records.
e.InterfaceLifecycleCommand = {archived:true,expectedRevision:1,expectedLifecycleRevision:1};
rejected.push({schema:'InterfaceLifecycleCommand',name:'no-zero-lifecycle-revision',data:{...e.InterfaceLifecycleCommand,expectedLifecycleRevision:0}});
e.ObjectInterfaceRequest = { id: 'collection_item', displayName: 'Collection item (example)', description: 'Fictional interface contract.', properties: [{ column: { name: 'code', type: 'string', nullable: false }, required: true }], links: [], actions: [{ name: 'update_priority', parameters: [{ column: { name: 'priority', type: 'integer', nullable: false }, required: true }], required: false }] };
e.ObjectInterface = { ...e.ObjectInterfaceRequest, ref: R('object-interface', 'collection_item'), revision: 1, createdAt: T, updatedAt: T };
e.ObjectInterfacePage = { items: [e.ObjectInterface], nextCursor: null };
e.InterfaceQueryRequest = { interface: e.ObjectInterface.ref, filters: [{ property: 'code', operator: 'contains', value: { type: 'string', value: 'EX-' } }], orderBy: [{ property: 'code', direction: 'asc' }], limit: 50, cursor: null };
e.InterfaceObjectPage = { items: [{ object: e.ObjectRef, properties: { code: { type: 'string', value: 'EX-001' } }, implementation: R('object-type', 'order', 'v2') }], nextCursor: null, matchedCount: 1 };
e.InterfaceActionProposalRequest = { interface: e.ObjectInterface.ref, action: 'update_priority', object: e.ObjectRef, implementationVersion: 'v2', input: { priority: { type: 'integer', value: '2' } } };
const sampleImplementation = { interface: e.ObjectInterface.ref, properties: { code: 'id' }, links: {}, actions: { update_priority: { definition: R('action', 'update-priority'), receiverParameter: 'target', parameters: { priority: 'new_priority' } } } };
for (const schema of ['ObjectInterfaceRequest', 'ObjectInterface', 'ObjectInterfacePage', 'InterfaceQueryRequest', 'InterfaceObjectPage', 'InterfaceActionProposalRequest']) reject(schema, schema + ': sem campo interno de privilégio', value => value.principal = { subjectId: 'admin' });
for (const schema of ['ObjectTypeRequest', 'ObjectTypeVersion']) acceptedVariants.push({ schema, name: schema + ': implementação pinada', data: { ...e[schema], interfaceImplementations: [sampleImplementation] } });
reject('InterfaceQueryRequest', 'InterfaceQueryRequest: limite positivo obrigatório', value => value.limit = 0);
reject('InterfaceQueryRequest', 'InterfaceQueryRequest: limite máximo de uma página', value => value.limit = 101);
reject('InterfaceActionProposalRequest', 'InterfaceActionProposalRequest: versão da implementação obrigatória', value => delete value.implementationVersion);
reject('ObjectInterfaceRequest', 'ObjectInterfaceRequest: required é booleano', value => value.properties[0].required = 'true');
reject('ObjectInterfaceRequest', 'ObjectInterfaceRequest: ID com hífen não é aceito pelo domínio', value => value.id = 'collection-item');
reject('ObjectInterfaceRequest', 'ObjectInterfaceRequest: ID deve começar com letra', value => value.id = '1collection_item');
acceptedVariants.push({schema:'ObjectTypeVersion',name:'ObjectTypeVersion: falha de projeção sem conteúdo privado',data:{...e.ObjectTypeVersion,projection:{...e.ObjectTypeVersion.projection,failure:{code:'duplicate_key',attempts:1,failedAt:T,nextAttemptAt:T}}}});
reject('ObjectTypeVersion', 'ObjectTypeVersion: falha de projeção usa código fechado', value => value.projection.failure = {code:'raw database content',attempts:1,failedAt:T,nextAttemptAt:T});
reject('ObjectTypeRequest', 'ObjectTypeRequest: binding exige receptor concreto', value => { value.interfaceImplementations = [structuredClone(sampleImplementation)]; delete value.interfaceImplementations[0].actions.update_priority.receiverParameter; });

e.ObjectWritebackRequest = {destination:{catalog:'workspace',schema:'default',table:'object_overlay',mode:'create'}};
e.ObjectWritebackStatus = {state:'pending',editSequence:2,publishedSequence:1,snapshot:null,updatedAt:T,error:null};
reject('ObjectWritebackRequest','Destino obrigatório',v=>delete v.destination);
reject('ObjectWritebackStatus','Estado inválido',v=>v.state='complete');

e.TimeSeriesValueType={type:'double'};
e.TimeSeriesDefinition={name:'humidity',seriesIdProperty:'unit_id',dataset:R('dataset'),seriesIdColumn:'unit_id',timestampColumn:'observed_at',valueColumn:'relative_humidity',valueType:{type:'double'}};
e.TimeSeriesQuery={from:'2026-10-29T09:00:00Z',to:'2026-10-29T17:00:00Z',limit:100};
e.TimeSeriesPage={points:[{timestamp:'2026-10-29T09:00:00Z',value:{type:'double',value:'72'}}],nextCursor:null,sourceSnapshot:e.SnapshotRef,projectedTypeVersion:'v1',state:'fresh',watermark:T};
e.TimeSeriesNumericValue={type:'integer',value:'72'};
reject('TimeSeriesValueType','Série rejeita texto',v=>v.type='string');
reject('TimeSeriesDefinition','Série exige coluna de instante',v=>delete v.timestampColumn);
reject('TimeSeriesPage','Total resumido inválido',v=>v.sampledFrom=0);
reject('TimeSeriesQuery','Limite inválido',v=>v.limit=0);
reject('TimeSeriesPage','Estado inválido',v=>v.state='ready');
reject('TimeSeriesNumericValue','Valor textual não é numérico',v=>v.type='string');
reject('TimeSeriesQuery','Instante com precisão acima de microssegundos',v=>v.from='2026-10-29T09:00:00.0000011Z');

e.ObjectViewWidget={id:'properties',kind:'properties',width:12};
e.ObjectViewLayoutRequest={typeVersion:R('object-type','order','v1'),tabs:[{id:'overview',name:'Overview',widgets:[e.ObjectViewWidget]}]};
e.ObjectViewLayout={revision:0,layout:e.ObjectViewLayoutRequest,canEdit:true,isDefault:true};
reject('ObjectViewWidget','Largura inválida',v=>v.width=3);
reject('ObjectViewLayoutRequest','Abas ausentes',v=>v.tabs=[]);
reject('ObjectViewLayout','Revisão inválida',v=>v.revision=-1);

e.ConnectorLifecycleCommand={archived:true};
rejected.push({schema:"ConnectorLifecycleCommand",name:"archive-not-boolean",data:{archived:"true"}});

e.ProposalLifecycleCommand={archived:true,expectedProposalRevision:1};
rejected.push({schema:'ProposalLifecycleCommand',name:'positive-proposal-revision',data:{archived:true,expectedProposalRevision:0}});

e.ActionLifecycleCommand={archived:true,expectedDefinitionVersion:1};
rejected.push({schema:'ActionLifecycleCommand',name:'definition-version-positive',data:{archived:true,expectedDefinitionVersion:0}});
// DAT-248: Form sections and Action location in Workspace.
e.ActionFormSection={id:'loan',displayName:'Empréstimo',description:'Dados do empréstimo.',collapsed:false,parameters:['borrower','dueDate']};
rejected.push({schema:'ActionFormSection',name:'seção sem título recusada',data:{id:'loan',parameters:[]}});
e.ActionLocation={folder:R('folder','folder-001','r1'),path:'/Workspace/Users/synthetic-subject/Acervo'};
acceptedVariants.push({schema:'ActionLocation',name:'Action ainda fora de pastas',data:{folder:null,path:null}});
rejected.push({schema:'ActionLocation',name:'local sem caminho recusado',data:{folder:null}});
e.ActionLocationRequest={parent:R('folder','folder-001','r1')};
rejected.push({schema:'ActionLocationRequest',name:'local sem pasta recusado',data:{}});

e.QueryParameterLabels={minimum:"Minimum amount"};
rejected.push({schema:'QueryParameterLabels',name:'labels-must-be-text',data:{minimum:7}});

e.QueryVisualization={id:'by-region',title:'Amount by region',kind:'bar',mapping:{x:'region',y:['amount']}};
rejected.push({schema:'QueryVisualization',name:'numeric-series-required',data:{id:'bad',title:'Bad',kind:'bar',mapping:{x:'region',y:[]}}});

e.DashboardCrossFilter={column:'region',filter:'selected_region'};
rejected.push({schema:'DashboardCrossFilter',name:'filter-required',data:{column:'region'}});
