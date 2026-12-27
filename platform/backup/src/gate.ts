// Traffic gate for restored installations (DAT-35, A07). The API returns a 503 Problem for every route except
// /healthz until the tool reapplies the deletion ledger and reconciles the logical catalog with physical storage.
// The restore tool writes JSON to a volume the API mounts read-only (DATACUBE_RESTORE_GATE_FILE).
// Fail closed if the file is missing, unreadable, stale or malformed. Normal installations leave the variable unset
// and run without a gate. Compose and the load balancer can still check process health during a restore.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { requestIdPattern } from '../../contracts-ts/src/patterns.ts';
import type { ProblemDetail } from '@datacube/contracts-ts';

export const gateSchema = 1;
/** Where the gate is in volume `restore_gate` (the API mounts it read only). */
export const defaultGatePath = '/var/lib/datacube/restore/gate.json';
export type PendingReason = 'required' | 'invalid' | 'conflict' | 'expired';

/** One reason why the traffic is still closed. `field` and `reason` go to the customer (Problem.details); `message` is only for the operator. */
export interface GatePending {
  field: string;
  reason: PendingReason;
  message: string;
}

export interface GateState {
  schema: typeof gateSchema;
  open: boolean;
  pending: GatePending[];
  updatedAt: string;
  planId?: string;
}

export class GateError extends Error {
  constructor(reason: string) {
    super(`invalid gate: ${reason}`);
    this.name = 'GateError';
  }
}

export function closedGate(pending: GatePending[], options: { planId?: string; now?: Date } = {}): GateState {
  if (pending.length === 0) throw new GateError('closed without pending items');
  return { schema: gateSchema, open: false, pending, updatedAt: (options.now ?? new Date()).toISOString(), ...(options.planId ? { planId: options.planId } : {}) };
}

export function openGate(options: { planId?: string; now?: Date } = {}): GateState {
  return { schema: gateSchema, open: true, pending: [], updatedAt: (options.now ?? new Date()).toISOString(), ...(options.planId ? { planId: options.planId } : {}) };
}

const reasons: PendingReason[] = ['required', 'invalid', 'conflict', 'expired'];

export function parseGate(source: string): GateState {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw new GateError('is not valid JSON');
  }
  const value = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (value.schema !== gateSchema || typeof value.open !== 'boolean' || !Array.isArray(value.pending) || typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) throw new GateError('unknown format');
  const pending: GatePending[] = value.pending.map(item => {
    const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    if (typeof entry.field !== 'string' || !requestIdPattern.test(entry.field) || !reasons.includes(entry.reason as PendingReason) || typeof entry.message !== 'string') throw new GateError('invalid pending item format');
    return { field: entry.field, reason: entry.reason as PendingReason, message: entry.message };
  });
  // Opened pending, or closed without pending, is inconsistent file: worth the most restrictive (closed).
  if (value.open && pending.length > 0) throw new GateError('open with pending items');
  if (!value.open && pending.length === 0) throw new GateError('closed without pending items');
  if (value.planId !== undefined && (typeof value.planId !== 'string' || !requestIdPattern.test(value.planId))) throw new GateError('planId has an invalid format');
  return { schema: gateSchema, open: value.open, pending, updatedAt: value.updatedAt, ...(typeof value.planId === 'string' ? { planId: value.planId } : {}) };
}

export const serializeGate = (state: GateState): string => `${JSON.stringify(state)}\n`;

/** Writes the gate atomically (temporary file + rename): API never reads a file in half. */
export function writeGate(path: string, state: GateState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, serializeGate(state), { mode: 0o644 });
  renameSync(temporary, path);
}

export function readGate(path: string): GateState {
  return parseGate(readFileSync(path, 'utf8'));
}

/** Resolve the specified fields. Only openGate can open traffic after the final check. */
export function resolvePending(state: GateState, fields: string[]): GateState {
  const remaining = state.pending.filter(item => !fields.includes(item.field));
  if (remaining.length === 0) throw new GateError('resolving the last pending item cannot open traffic: use openGate');
  return { ...state, pending: remaining, updatedAt: new Date().toISOString() };
}

/** The details of the Problem from the to-dos (only field and reason: the operator message does not exit through the API). */
export function pendingDetails(pending: GatePending[]): ProblemDetail[] {
  return pending.map(item => ({ field: item.field, reason: item.reason }));
}

/**
 * Where the API looks for the gate. The gate is owned by restored INSTALLATION, not the command that raised it: it is worth the path
 * of DATACUBE_RESTORE_GATE_FILE and without it the default file if it exists in volume. Thus a later `datacube up` in the restored project (which
 * does not repeat the variable) does not open traffic before time; normal installation does not have the file and has no gate.
 */
export function gatePathFromEnvironment(env: Record<string, string | undefined>, exists: (path: string) => boolean = path => existsSync(path)): string | undefined {
  if (env.DATACUBE_RESTORE_GATE_FILE) return env.DATACUBE_RESTORE_GATE_FILE;
  return exists(defaultGatePath) ? defaultGatePath : undefined;
}

export type GateDecision = { open: true } | { open: false; details: ProblemDetail[] };

export interface TrafficGate {
  check(): Promise<GateDecision>;
}

export interface FileGateOptions {
  /** How long a reading is worth (ms). Standard 1000: the gate opens or closes in up to 1 s without costing a read per request. */
  ttlMs?: number;
  now?: () => number;
  read?: (path: string) => string;
}

const unreadable: GateDecision = { open: false, details: [{ field: 'gate', reason: 'required' }] };

/** Gate by file, for API. Fail-closed in any doubt (missing, inconsistent, unreadable file). */
export function fileGate(path: string, options: FileGateOptions = {}): TrafficGate {
  const ttl = options.ttlMs ?? 1000;
  const now = options.now ?? (() => Date.now());
  const read = options.read ?? ((file: string) => readFileSync(file, 'utf8'));
  let cached: { at: number; decision: GateDecision } | null = null;
  return {
    async check() {
      const current = now();
      if (cached && current - cached.at < ttl && current >= cached.at) return cached.decision;
      let decision: GateDecision;
      try {
        const state = parseGate(read(path));
        decision = state.open ? { open: true } : { open: false, details: pendingDetails(state.pending) };
      } catch {
        decision = unreadable;
      }
      cached = { at: current, decision };
      return decision;
    },
  };
}
