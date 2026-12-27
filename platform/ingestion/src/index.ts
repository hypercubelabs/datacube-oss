// File Ingestion Data Group (DAT-38, A08): File connector (CSV and Parquet), sending with staging and quarantine, schema change by explicit decision and load
// by the python-sandbox intake run, which it publishes along the path of DAT-36. Each operation runs in the tenant transaction, with the main server.
export { createIngestionService, defaultRuntimeRef } from './service.ts';
export { createIngestionWorker } from './worker.ts';
export type { IngestionService, IngestionServiceOptions } from './service.ts';
export { FileRefused, ResultRejected } from './hooks.ts';
export type { HookOptions, IngestionHooks, ParquetRowsFn, RunScope } from './hooks.ts';
export { defaultLimits, limitsFromEnv, resolveLimits, objectBudget, normalizeConnectorRequest, workerConfig, bumpSchemaVersion, quarantineCodes, quarantineMessages, terminalImportStates } from './model.ts';
export type { ConnectorRow, DriftDecision, FileFormat, ImportReason, ImportRow, ImportState, IngestionLimits, StoredReport } from './model.ts';
export { matchesFormat, sniffFile, sniffWindow } from './sniff.ts';
export type { Sniffed } from './sniff.ts';
export { parseReport, ReportRejected, fatalCodes } from './report.ts';
export { assertFileName } from './upload.ts';
export { CHUNK_BYTES, MAX_OPEN_UPLOADS, UPLOAD_TTL_MS, uploadScope } from './chunked.ts';
export type { UploadInput } from './upload.ts';
export { definitionBody, definitionKind, ensureDefinition } from './definitions.ts';
export { fileFunctionDigest, fileFunctionSource } from './generated/function-source.ts';
export { rowVisible } from './view.ts';
export { createForeignCatalogService, federatedQueriesOf, foreignCatalogRow, unityName } from './foreign-catalog-service.ts';
export type { ForeignCatalogService, ForeignCatalogOptions } from './foreign-catalog-service.ts';
export { parseFederatedSelect, renderFederatedSql, statementVerb, FEDERATED_MAX_ROWS, WRITE_VERBS } from './federated-sql.ts';
export type { FederatedPlan, FederatedDriver } from './federated-sql.ts';
export { resolveDestination, saasDestination, saasHostAllowed, saasAuthorities, snowflakeHost, isSaasDriver, SAAS_DRIVERS } from './database-egress.ts';
export { normalizeConnectionRequest, assertCredentialShape, connectionDestination, databaseWorkerConfig, databaseFailureCode } from './database-service.ts';
export { createObjectStorageBatch, formatOfKey } from './object-storage-batch.ts';
export type { ObjectStorageBatch } from './object-storage-batch.ts';
export { createExternalVolumeFiles, externalVolumeOperationOfRun, externalVolumeDefinition, volumeFunctionConfig, EXTERNAL_VOLUME_MAX_READ, EXTERNAL_VOLUME_MAX_WRITE } from './external-volume-files.ts';
export type { ExternalVolumeFiles, ExternalVolumeOperationRow } from './external-volume-files.ts';
