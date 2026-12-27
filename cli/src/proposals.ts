// Proposals that Tess returns in the message (a combined contract with T3 of the Tess, DAT-175 plan):
// optional field `proposals: [{ proposalId, actionTypeId, digest, summary, status }]` in the body of the wizard message.
// CLI only shows and leads to the approval screen: approve and refuse require a person on the screen (platform/api/src/api-token-policy.ts),
// and CLI token is refused on that route by rule. Nothing here approves, refuses or executes.
import { normalizeHost } from '@datacube/sdk';
import type { ActionProposal, TypedValue, WorkspaceClient } from '@datacube/sdk';
import { stripVTControlCharacters } from 'node:util';

export interface TessProposalRef { proposalId: string; actionTypeId: string; digest: string; summary: string; status: string }
export interface ProposalEffect { target: string; property: string; value: string; mode: string }
export interface ProposalView {
  ref: TessProposalRef;
  /** current: the proposal read now has the same digest; changed: changed after the answer; unavailable: does not exist or is not visible. */
  check: 'current' | 'changed' | 'unavailable';
  state?: ActionProposal['state'] | undefined;
  actionTypeId: string;
  expiresAt?: string | undefined;
  effects: ProposalEffect[];
  effectCount: number;
  url: string;
}

export const MAX_PROPOSALS = 10;
const MAX_EFFECTS = 20;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export const proposalStrings = {
  title: 'Proposal from Tess',
  wants: 'Tess wants to run an action',
  options: { open: 'Open the approval screen', details: 'Show all changes', hideDetails: 'Hide the changes', later: 'Decide later', close: 'Close' } as const,
  keys: { open: 'enter', details: 'd', later: 'esc', close: 'esc' } as const,
  action: 'Action',
  states: { preview: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', expired: 'Expired', invalidated: 'Invalidated' } as Record<string, string>,
  expires: 'expires',
  changes: (n: number): string => `${n} ${n === 1 ? 'change' : 'changes'}`,
  changed: 'Changed after Tess replied. Review the current version on screen before deciding.',
  unavailable: 'This proposal is not available to you (removed, expired or without access).',
  onScreen: 'The decision is made by a person on the approval screen.',
  hint: (many: boolean, index: number, total: number): string => `↑↓ choose · enter confirm · esc later${many ? ` · ←→ proposal ${index + 1} of ${total}` : ''}`,
  opened: (url: string): string => `Opened the approval screen in your browser. If it did not open: ${url}`,
  later: (url: string): string => `Proposal left as is. Review it later on the approval screen: ${url}`,
  noDetails: 'No changes listed in this proposal.',
  more: (n: number): string => `… and ${n} more on the approval screen`,
  checking: 'Checking the proposal…',
  execLine: (v: ProposalView): string => {
    const status = v.check === 'unavailable' ? 'not available' : v.check === 'changed' ? 'changed after the reply' : proposalStrings.states[v.state ?? ''] ?? v.state ?? '';
    return `Proposal ${v.ref.proposalId} (${v.actionTypeId}, ${status}): ${v.ref.summary}\nReview and approve on screen: ${v.url}`;
  },
};

const clean = (text: string, max: number): string =>
  stripVTControlCharacters(text).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Reads the optional `proposals` field of the message. Inputs outside the format are ignored; no field, empty list (no card). */
export function proposalRefs(message: unknown): TessProposalRef[] {
  const list = (message as { proposals?: unknown } | null)?.proposals;
  if (!Array.isArray(list)) return [];
  const out: TessProposalRef[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (out.length >= MAX_PROPOSALS) break;
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    if (typeof p.proposalId !== 'string' || !ID.test(p.proposalId) || seen.has(p.proposalId)) continue;
    if (typeof p.digest !== 'string' || !p.digest || p.digest.length > 200) continue;
    seen.add(p.proposalId);
    out.push({
      proposalId: p.proposalId,
      actionTypeId: typeof p.actionTypeId === 'string' ? clean(p.actionTypeId, 200) : '',
      digest: p.digest,
      summary: typeof p.summary === 'string' ? clean(p.summary, 500) : '',
      status: typeof p.status === 'string' ? clean(p.status, 40) : '',
    });
  }
  return out;
}

/** Installation approval screen (the same as Tess chat in the browser opens). */
export function proposalUrl(host: string, proposalId: string): string {
  return `${normalizeHost(host)}/#/actions?p=${encodeURIComponent(proposalId)}`;
}

const valueText = (v: TypedValue | undefined): string => {
  if (!v || v.type === 'null') return 'NULL';
  const value = (v as { value?: unknown }).value;
  return clean(typeof value === 'object' ? JSON.stringify(value) : String(value), 120);
};

function view(ref: TessProposalRef, host: string, current?: ActionProposal): ProposalView {
  const url = proposalUrl(host, ref.proposalId);
  if (!current || current.ref?.id !== ref.proposalId) return { ref, check: 'unavailable', actionTypeId: ref.actionTypeId, effects: [], effectCount: 0, url };
  type Effect = { target?: { typeId?: string; objectId?: string }; property?: string; mode?: string; proposedValue?: TypedValue };
  const all: Effect[] = Array.isArray(current.effects) ? (current.effects as unknown as Effect[]) : [];
  const effects = all.slice(0, MAX_EFFECTS).map(e => ({
    target: clean(`${e.target?.typeId ?? ''} ${e.target?.objectId ?? ''}`, 200),
    property: clean(String(e.property ?? ''), 120),
    value: valueText(e.proposedValue),
    mode: clean(String(e.mode ?? ''), 20),
  }));
  return {
    ref, check: current.previewDigest === ref.digest ? 'current' : 'changed', state: current.state,
    actionTypeId: clean(current.definition?.id ?? ref.actionTypeId, 200), expiresAt: current.expiresAt,
    effects, effectCount: all.length, url,
  };
}

/**
 * * Rereads each proposal by the Proposal API (current authorization of those in CLI). What the message says is only
 * indication: state, action and changes shown come from the current reading. Reading failure does not overturn Tess's response.
 */
export async function checkProposals(w: WorkspaceClient, refs: TessProposalRef[], signal?: AbortSignal): Promise<ProposalView[]> {
  const host = w.config.host ?? '';
  const out: ProposalView[] = [];
  for (const ref of refs.slice(0, MAX_PROPOSALS)) {
    signal?.throwIfAborted();
    let current: ActionProposal | undefined;
    // Network 403/404/erro: the proposal appears as unavailable, without content; only cancellation interrupts.
    try { current = await w.actionProposals.get(ref.proposalId); } catch (e) { if (signal?.aborted) throw e; }
    out.push(view(ref, host, current));
  }
  return out;
}
