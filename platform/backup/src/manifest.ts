// Backup package manifest (DAT-35, A07). The CLI writes manifest.json alongside the archive files with provenance,
// file hashes, the deletion ledger checkpoint and a logical snapshot summary used to verify the PostgreSQL restore.
// This module parses and validates the manifest. The tool runs sha256sum -c SHA256SUMS inside the installation
// to check files on disk, and ledger.ts verifies the ledger. Keep keys and secrets out of both manifest and data package.
// The manifest references a separate key archive.
import { createHash } from 'node:crypto';
import { assertValid } from '@datacube/contracts-ts';
import type { Backup, RestorePlan } from '@datacube/contracts-ts';

export const manifestSchema = 1;
export const manifestFile = 'manifest.json';

/** Components that every package has, once a time. */
export const requiredComponents = ['postgres-globals', 'postgres-datacube', 'postgres-polaris', 'seaweedfs-data', 'polaris-state', 'config'] as const;
// Optional only to read packages prior to DAT-129; new backups always save it.
export type ComponentId = (typeof requiredComponents)[number] | 'map-regions' | 'postgres-lakebase';
export type ComponentKind = 'postgres-globals' | 'postgres-dump' | 'volume-tar' | 'config-tar' | 'lakebase-dumps';

export interface ManifestComponent {
  id: ComponentId;
  kind: ComponentKind;
  /** File name inside the package folder (no path). */
  file: string;
  sha256: string;
  bytes: number;
  database?: string;
  volume?: string;
}

export interface ManifestLedger {
  /** Larger checkpoint of the delete ledger in backup (0 = empty ledger). */
  checkpoint: number;
  /** How many lines did the exported ledger have. */
  entries: number;
  bytes: number;
  /** SHA-256 hexadecimal of these exact lines: the ledger exported after PRECISA start with them (it only grows). */
  sha256: string;
}

export interface ManifestSnapshots {
  /** Datasets with current logical snapshot and the digest of the ordered `tenant|workspace|dataset|snapshot|digest` list. */
  count: number;
  digest: string;
}

export interface BackupManifest {
  schema: typeof manifestSchema;
  backupId: string;
  createdAt: string;
  installation: { id: string; version: string; profile: string };
  components: ManifestComponent[];
  ledger: ManifestLedger;
  snapshots: ManifestSnapshots;
  keys: { provider: 'local-file'; id: string; storedSeparately: true };
  retention: { days: number; retainUntil: string };
  tools: { postgres: string; format: number };
}

export class ManifestError extends Error {
  constructor(reason: string) {
    super(`invalid manifest: ${reason}`);
    this.name = 'ManifestError';
  }
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const hex64 = /^[a-f0-9]{64}$/;
const fileName = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

const record = (value: unknown, where: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ManifestError(`${where} is not an object`);
  return value as Record<string, unknown>;
};
const text = (value: unknown, where: string, pattern: RegExp = identifier): string => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new ManifestError(`${where} has an invalid format`);
  return value;
};
const count = (value: unknown, where: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new ManifestError(`${where} is not a non-negative integer`);
  return value;
};
const instant = (value: unknown, where: string): string => {
  const parsed = text(value, where, isoUtc);
  if (Number.isNaN(Date.parse(parsed))) throw new ManifestError(`${where} is not a date`);
  return parsed;
};

const kinds: Record<ComponentId, ComponentKind> = {
  'postgres-globals': 'postgres-globals',
  'postgres-datacube': 'postgres-dump',
  'postgres-polaris': 'postgres-dump',
  'seaweedfs-data': 'volume-tar',
  'polaris-state': 'volume-tar',
  'map-regions': 'volume-tar',
  'postgres-lakebase': 'lakebase-dumps',
  config: 'config-tar',
};

/** Read and check the manifest. Any field missing, more or outside the format is error: the restore does not guess. */
export function parseManifest(source: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new ManifestError('is not valid JSON');
  }
  const value = record(raw, 'manifest');
  const allowed = ['schema', 'backupId', 'createdAt', 'installation', 'components', 'ledger', 'snapshots', 'keys', 'retention', 'tools'];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new ManifestError(`unknown field: ${key}`);
  if (value.schema !== manifestSchema) throw new ManifestError('unknown schema');
  const installation = record(value.installation, 'installation');
  const components = value.components;
  if (!Array.isArray(components)) throw new ManifestError('components must be an array');
  const parsed: ManifestComponent[] = components.map((item, index) => {
    const component = record(item, `components[${index}]`);
    const id = component.id;
    if (typeof id !== 'string' || !Object.hasOwn(kinds, id)) throw new ManifestError(`components[${index}].id is unknown`);
    const componentId = id as ComponentId;
    if (component.kind !== kinds[componentId]) throw new ManifestError(`${id}: unexpected type`);
    const result: ManifestComponent = { id: componentId, kind: kinds[componentId], file: text(component.file, `${id}.file`, fileName), sha256: text(component.sha256, `${id}.sha256`, hex64), bytes: count(component.bytes, `${id}.bytes`) };
    if (component.database !== undefined) result.database = text(component.database, `${id}.database`, /^[a-z][a-z0-9_]{0,62}$/);
    if (component.volume !== undefined) result.volume = text(component.volume, `${id}.volume`, /^[a-z][a-z0-9_]{0,62}$/);
    return result;
  });
  for (const id of requiredComponents) {
    const found = parsed.filter(component => component.id === id).length;
    if (found !== 1) throw new ManifestError(`component ${id} must appear exactly once (found ${found})`);
  }
  if (parsed.filter(component => component.id === 'map-regions').length > 1) throw new ManifestError('component map-regions must appear at most once');
  if (parsed.filter(component => component.id === 'postgres-lakebase').length > 1) throw new ManifestError('component postgres-lakebase must appear at most once');
  if (new Set(parsed.map(component => component.file)).size !== parsed.length) throw new ManifestError('two components use the same file');
  const ledger = record(value.ledger, 'ledger');
  const snapshots = record(value.snapshots, 'snapshots');
  const keys = record(value.keys, 'keys');
  // Keys are in a separate domain: the manifest that says otherwise is not accepted.
  if (keys.storedSeparately !== true) throw new ManifestError('keys.storedSeparately must be true');
  if (keys.provider !== 'local-file') throw new ManifestError('unknown keys.provider');
  const retention = record(value.retention, 'retention');
  const tools = record(value.tools, 'tools');
  const manifest: BackupManifest = {
    schema: manifestSchema,
    backupId: text(value.backupId, 'backupId', /^bk-[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$/),
    createdAt: instant(value.createdAt, 'createdAt'),
    installation: { id: text(installation.id, 'installation.id'), version: text(installation.version, 'installation.version'), profile: text(installation.profile, 'installation.profile') },
    components: parsed,
    ledger: { checkpoint: count(ledger.checkpoint, 'ledger.checkpoint'), entries: count(ledger.entries, 'ledger.entries'), bytes: count(ledger.bytes, 'ledger.bytes'), sha256: text(ledger.sha256, 'ledger.sha256', hex64) },
    snapshots: { count: count(snapshots.count, 'snapshots.count'), digest: text(snapshots.digest, 'snapshots.digest', /^sha256:[a-f0-9]{64}$/) },
    keys: { provider: 'local-file', id: text(keys.id, 'keys.id', /^bk-[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}\.keys\.tar$/), storedSeparately: true },
    retention: { days: count(retention.days, 'retention.days'), retainUntil: instant(retention.retainUntil, 'retention.retainUntil') },
    tools: { postgres: text(tools.postgres, 'tools.postgres', /^[0-9]+(\.[0-9]+)*$/), format: count(tools.format, 'tools.format') },
  };
  if (manifest.keys.id !== `${manifest.backupId}.keys.tar`) throw new ManifestError('keys.id does not identify the key file for this backup');
  if (manifest.ledger.entries === 0 && manifest.ledger.checkpoint !== 0) throw new ManifestError('empty ledger with a checkpoint');
  if (manifest.ledger.entries > 0 && manifest.ledger.checkpoint < 1) throw new ManifestError('ledger has entries but no checkpoint');
  return manifest;
}

/** Manifest Digest: SHA-256 of the exact bytes of the file (what the registry and key file save). */
export function manifestDigest(source: string | Uint8Array): string {
  return `sha256:${createHash('sha256').update(source).digest('hex')}`;
}

type Scope = { tenantId: string; workspaceId: string };
const ref = (scope: Scope, kind: string, id: string, version: string) => ({ ...scope, kind, id, version });

/**
 * Version of a ResourceRef from the ledger: the hash of the file identifies the exact state. never checkpoint: it is global to the installation (counts
 * the deletions of all tenants), and the receipt is read by administrators of each tenant.
 */
export function ledgerVersion(sha256: string | null): string {
  return sha256 === null ? 'indisponivel' : `sha256:${sha256}`;
}

export interface BackupRecord {
  manifest: BackupManifest;
  manifestDigest: string;
  state: Backup['state'];
  retainUntil: Date;
  legalHold: boolean;
  createdAt: Date;
}

/** Backup of the v1 contract to the session scope (tenant and workspace). The package files have seen SnapshotRef (resource, backup id, hash). */
export function toBackup(source: BackupRecord, scope: Scope): Backup {
  const { manifest } = source;
  return assertValid<Backup>('Backup', {
    ref: ref(scope, 'backup', manifest.backupId, 'v1'),
    installation: ref(scope, 'installation', manifest.installation.id, 'v1'),
    state: source.state,
    manifestDigest: source.manifestDigest,
    resources: manifest.components.map(component => ({ resource: ref(scope, 'backup-component', component.id, 'v1'), snapshotId: manifest.backupId, digest: `sha256:${component.sha256}` })),
    keyBackup: { provider: manifest.keys.provider, id: manifest.keys.id, revision: manifest.backupId },
    keysStoredSeparately: true,
    deletionLedger: ref(scope, 'deletion-ledger', 'ledger', ledgerVersion(manifest.ledger.sha256)),
    retention: { class: 'backup', retainUntil: source.retainUntil.toISOString(), legalHold: source.legalHold, deletionLedgerRequired: true },
    createdAt: source.createdAt.toISOString(),
  });
}

export interface RestorePlanRecord {
  planId: string;
  backupId: string;
  targetInstallationId: string;
  state: RestorePlan['state'];
  /** Hash (hexadecimal) of the ledger used in restore; null if the record does not. */
  deletionLedger: { sha256: string | null };
  reappliedDeletionLedger: boolean;
  reconciliationReport: { id: string; digest: string } | null;
  trafficAllowed: boolean;
}

export function toRestorePlan(source: RestorePlanRecord, scope: Scope): RestorePlan {
  return assertValid<RestorePlan>('RestorePlan', {
    ref: ref(scope, 'restore-plan', source.planId, 'v1'),
    backup: ref(scope, 'backup', source.backupId, 'v1'),
    targetInstallation: ref(scope, 'installation', source.targetInstallationId, 'v1'),
    deletionLedger: ref(scope, 'deletion-ledger', 'ledger', ledgerVersion(source.deletionLedger.sha256)),
    reappliedDeletionLedger: source.reappliedDeletionLedger,
    reconciliationReport: source.reconciliationReport ? ref(scope, 'reconciliation-report', source.reconciliationReport.id, source.reconciliationReport.digest) : null,
    trafficAllowed: source.trafficAllowed,
    state: source.state,
  });
}
