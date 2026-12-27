// Exported deletion ledger (DAT-35, A07). Before opening traffic after restoring an old backup, replay
// fundacao.deletion_ledger so that data deleted since the backup stays deleted. The CLI exports ledger.ndjson
// to a separate volume that the restore never overwrites. Each line is a JSON deletion record in checkpoint order.
// The file is append-only. Verify that it exists, is intact and starts with the exact bytes recorded at backup time.
import { createHash } from 'node:crypto';
import { parseAccess } from './access.ts';
import type { AccessState } from './access.ts';

export const ledgerFile = 'ledger.ndjson';
/** Next to the ledger: when it was exported (the tool records at each export). */
export const ledgerMetaFile = 'ledger.meta.json';

export interface LedgerMeta {
  exportedAt: string;
  entries: number;
  checkpoint: number;
  /** Access that was valid at the origin at that time (DAT-324, see access.ts); null in export prior to it or outside of format. */
  access: AccessState | null;
}

/** The date of export, or null if the file does not exist or does not have the format (ledger before this function, or tampered with). */
export function parseLedgerMeta(source: string | null): LedgerMeta | null {
  if (source === null) return null;
  try {
    const value = JSON.parse(source) as Record<string, unknown>;
    const { exportedAt, entries, checkpoint } = value;
    if (typeof exportedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(exportedAt) || Number.isNaN(Date.parse(exportedAt))) return null;
    if (typeof entries !== 'number' || typeof checkpoint !== 'number') return null;
    return { exportedAt, entries, checkpoint, access: parseAccess(value.access) };
  } catch {
    return null;
  }
}

export interface LedgerEntry {
  checkpoint: number;
  ledgerId: string;
  tenantId: string;
  workspaceId: string;
  resourceKind: string;
  resourceId: string;
  reason: 'user_request' | 'retention' | 'administrative';
  deletionRequestId: string | null;
  recordedAt: string;
}

/** `missing`: there is no ledger; `invalid`: illegible or out of order; `behind`: shorter than backup; `diverged`: another story. */
export type LedgerFault = 'missing' | 'invalid' | 'behind' | 'diverged';

export class LedgerError extends Error {
  readonly fault: LedgerFault;
  constructor(fault: LedgerFault, message: string) {
    super(message);
    this.name = 'LedgerError';
    this.fault = fault;
  }
  /** The detail of the Problem (field and reason for the contract) that the API shows while the traffic is closed. */
  get detail(): { field: string; reason: 'required' | 'invalid' | 'conflict' } {
    return { field: 'deletionLedger', reason: this.fault === 'missing' ? 'required' : this.fault === 'diverged' ? 'conflict' : 'invalid' };
  }
}

const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const reasons = ['user_request', 'retention', 'administrative'];

function entryOf(line: string, number: number): LedgerEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new LedgerError('invalid', `ledger: line ${number} is not valid JSON`);
  }
  const value = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const { checkpoint, ledgerId, tenantId, workspaceId, resourceKind, resourceId, reason, deletionRequestId, recordedAt } = value;
  const ok = typeof checkpoint === 'number' && Number.isSafeInteger(checkpoint) && checkpoint >= 1
    && typeof ledgerId === 'string' && uuid.test(ledgerId)
    && [tenantId, workspaceId, resourceKind, resourceId].every(item => typeof item === 'string' && identifier.test(item))
    && typeof reason === 'string' && reasons.includes(reason)
    && (deletionRequestId === null || (typeof deletionRequestId === 'string' && identifier.test(deletionRequestId)))
    && typeof recordedAt === 'string' && !Number.isNaN(Date.parse(recordedAt));
  if (!ok) throw new LedgerError('invalid', `ledger: line ${number} has an invalid format`);
  return value as unknown as LedgerEntry;
}

export interface ParsedLedger {
  entries: LedgerEntry[];
  /** Greater checkpoint (0 = empty). */
  checkpoint: number;
  bytes: number;
  /** SHA-256 hexadecimal from the entire file. */
  sha256: string;
}

const sha256 = (data: string): string => createHash('sha256').update(data, 'utf8').digest('hex');

/** Read the entire file. Checkpoints need to grow strictly and the file needs to end in line break (or be empty). */
export function parseLedger(source: string): ParsedLedger {
  if (source.length > 0 && !source.endsWith('\n')) throw new LedgerError('invalid', 'ledger: truncated file (missing trailing newline)');
  const lines = source.length === 0 ? [] : source.slice(0, -1).split('\n');
  const entries = lines.map((line, index) => entryOf(line, index + 1));
  const seen = new Set<string>();
  entries.forEach((entry, index) => {
    if (index > 0 && entry.checkpoint <= entries[index - 1]!.checkpoint) throw new LedgerError('invalid', `ledger: out-of-order checkpoint on line ${index + 1}`);
    const key = `${entry.tenantId}\u0000${entry.workspaceId}\u0000${entry.resourceKind}\u0000${entry.resourceId}`;
    if (seen.has(key)) throw new LedgerError('invalid', `ledger: duplicate resource on line ${index + 1}`);
    seen.add(key);
  });
  return { entries, checkpoint: entries.at(-1)?.checkpoint ?? 0, bytes: Buffer.byteLength(source, 'utf8'), sha256: sha256(source) };
}

/** What the backup manifest saved from the ledger at the time of backup. */
export interface LedgerExpectation {
  checkpoint: number;
  entries: number;
  sha256: string;
}

/**
 * Exported ledger serves to backup if (1) exists and is readable; (2) is not ATRASADO: has at least the lines that the backup saw; and (3)
 * is DESCENDENTE: the first N lines are exactly those of the backup (even hash). A non-passing ledger (2) was lost or remade from scratch; one
 * that does not pass (3) is from another installation or was tampered with. In both cases the restore does not open the traffic.
 */
export function verifyLedger(source: string | null, expected: LedgerExpectation): ParsedLedger {
  if (source === null) throw new LedgerError('missing', 'missing deletion ledger: the ledger volume is empty or missing');
  const parsed = parseLedger(source);
  if (parsed.entries.length < expected.entries || parsed.checkpoint < expected.checkpoint) {
    throw new LedgerError('behind', `ledger is behind: backup recorded ${expected.entries} deletions through checkpoint ${expected.checkpoint}, exported ledger contains ${parsed.entries.length} through ${parsed.checkpoint}`);
  }
  const lines = source.length === 0 ? [] : source.slice(0, -1).split('\n');
  const prefix = lines.slice(0, expected.entries).map(line => `${line}\n`).join('');
  if (sha256(prefix) !== expected.sha256) throw new LedgerError('diverged', 'ledger mismatch: backup deletions do not match the start of the exported ledger (different installation or modified file)');
  return parsed;
}

/** Inputs that the backup didn't know yet (checkpoint above his). */
export function newerThan(ledger: ParsedLedger, checkpoint: number): LedgerEntry[] {
  return ledger.entries.filter(entry => entry.checkpoint > checkpoint);
}
