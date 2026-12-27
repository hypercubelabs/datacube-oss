// Example Manifest and ledger, built as the backup tool builds them (fields, hashes and real lines).
import { createHash } from 'node:crypto';
import type { BackupManifest } from '../../src/manifest.ts';
import type { LedgerEntry } from '../../src/ledger.ts';

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

export function ledgerLine(entry: LedgerEntry): string {
  return `${JSON.stringify(entry)}\n`;
}

export function ledgerEntry(checkpoint: number, resourceId: string, extra: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    checkpoint,
    ledgerId: `00000000-0000-4000-8000-${String(checkpoint).padStart(12, '0')}`,
    tenantId: 'tenant-a',
    workspaceId: 'ws',
    resourceKind: 'dataset',
    resourceId,
    reason: 'user_request',
    deletionRequestId: null,
    recordedAt: `2026-10-22T12:00:0${checkpoint % 10}.123456Z`,
    ...extra,
  };
}

export const ledgerText = (entries: LedgerEntry[]): string => entries.map(ledgerLine).join('');

type Component = BackupManifest['components'][number];

export function sampleManifest(overrides: { ledgerEntries?: LedgerEntry[]; snapshots?: { count: number; digest: string }; backupId?: string } = {}): BackupManifest {
  const backupId = overrides.backupId ?? 'bk-20261022T120000Z-ab12';
  const entries = overrides.ledgerEntries ?? [ledgerEntry(1, 'ds-antes')];
  const text = ledgerText(entries);
  const component = (id: Component['id'], kind: Component['kind'], file: string, extra: Record<string, string> = {}): Component => ({ id, kind, file, sha256: sha(file), bytes: 1024, ...extra });
  return {
    schema: 1,
    backupId,
    createdAt: '2026-10-22T12:00:00Z',
    installation: { id: 'inst-0123456789abcdef', version: '0.0.0-abc1234', profile: 'compact' },
    components: [
      component('postgres-globals', 'postgres-globals', 'postgres-globals.sql'),
      component('postgres-datacube', 'postgres-dump', 'postgres-datacube.dump', { database: 'datacube' }),
      component('postgres-polaris', 'postgres-dump', 'postgres-polaris.dump', { database: 'polaris' }),
      component('seaweedfs-data', 'volume-tar', 'seaweedfs-data.tar', { volume: 'seaweedfs_data' }),
      component('polaris-state', 'volume-tar', 'polaris-state.tar', { volume: 'polaris_state' }),
      component('config', 'config-tar', 'config.tar'),
    ],
    ledger: { checkpoint: entries.at(-1)?.checkpoint ?? 0, entries: entries.length, bytes: Buffer.byteLength(text), sha256: sha(text) },
    snapshots: overrides.snapshots ?? { count: 0, digest: `sha256:${sha('')}` },
    keys: { provider: 'local-file', id: `${backupId}.keys.tar`, storedSeparately: true },
    retention: { days: 30, retainUntil: '2026-11-21T12:00:00Z' },
    tools: { postgres: '18.0', format: 1 },
  };
}
