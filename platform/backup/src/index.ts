// Backup and restore (DAT-35, A07). This package defines the manifest, exported deletion ledger, traffic gate,
// API registry reads and restore completion steps (replay, reconcile, open). The CLI and shell tool in distribution/
// stop writes, take a cold backup and verify it.
export { manifestFile, manifestSchema, manifestDigest, ManifestError, parseManifest, requiredComponents, toBackup, toRestorePlan, ledgerVersion } from './manifest.ts';
export type { BackupManifest, BackupRecord, ComponentId, ManifestComponent, ManifestLedger, ManifestSnapshots, RestorePlanRecord } from './manifest.ts';
export { ledgerFile, ledgerMetaFile, LedgerError, newerThan, parseLedger, parseLedgerMeta, verifyLedger } from './ledger.ts';
export type { LedgerEntry, LedgerExpectation, LedgerFault, LedgerMeta, ParsedLedger } from './ledger.ts';
export { closedGate, defaultGatePath, fileGate, GateError, gatePathFromEnvironment, openGate, parseGate, pendingDetails, readGate, resolvePending, serializeGate, writeGate } from './gate.ts';
export type { FileGateOptions, GateDecision, GatePending, GateState, PendingReason, TrafficGate } from './gate.ts';
export { getBackup, getRestorePlan } from './registry.ts';
export type { Scope } from './registry.ts';
export { accessSections, accessSql, parseAccess, readAccess, reapplyAccess } from './access.ts';
export type { AccessResult, AccessSection, AccessState } from './access.ts';
export { reconcile } from './reconcile.ts';
export type { DatasetKey, Finding, FindingKind, LogicalDataset, PhysicalSnapshot, PhysicalStore, PhysicalTable, Purged, ReconcileInput, ReconcileReport, Reverted, RevertedSnapshot } from './reconcile.ts';
export { storagePhysical } from './physical.ts';
export { auditReverted, auditRestore, deletedDatasets, knownTenants, liveDatasets, reapplyLedger, saveBackup, savePlan, snapshotSummary, snapshotsSql } from './restore.ts';
export type { PlanWrite, Queryable, ReapplyResult } from './restore.ts';
export { finishRestore, reportFile } from './finish.ts';
export type { FinishOptions, FinishResult } from './finish.ts';
