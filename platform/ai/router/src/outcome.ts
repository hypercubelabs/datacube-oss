// What Tess receives from an invocation. Ask and Explain return the answer; Act returns only a proposal in preview that requires human
// approval, with zero effects: the text of the model, including "approved", never sees Approval or executes anything (SEC-08).
import type { RoutingDecision } from '@datacube/contracts-ts';
import type { AttemptRecord, InvokeOutcome, Usage } from './engine.ts';
import type { ToolInvocation } from './transport.ts';
import type { Mode } from './rules.ts';

export interface InvokeBase {
  /** Recorded ModelInvocation identifier (GET /v1/model-invocations/{id}). */
  invocationId: string;
  decision: RoutingDecision;
  usage: Usage;
  attempts: AttemptRecord[];
  effects: 0;
  /** Entire native tool calls (the text of the answer already brings them in the format of the JSON protocol). */
  toolCalls?: ToolInvocation[];
  /** Did the answer come from a native tool calling? */
  native: boolean;
  /** The model that responded (the one of the last attempt): the collection and receipt of Tess follow it (ADR-27). */
  answeredBy: { id: string; providerModelId: string };
}

export type InvokeResult =
  | (InvokeBase & { state: 'answer'; answer: string; sources: [] })
  | (InvokeBase & { state: 'proposal_only'; proposal: { state: 'preview'; text: string; requiresHumanApproval: true } });

export function present(mode: Mode, outcome: InvokeOutcome): InvokeResult {
  const base: InvokeBase = { invocationId: outcome.invocationId, decision: outcome.decision, usage: outcome.usage, attempts: outcome.attempts, effects: 0, native: outcome.native, answeredBy: { id: outcome.model.ref.id, providerModelId: outcome.model.providerModelId }, ...(outcome.toolCalls ? { toolCalls: outcome.toolCalls } : {}) };
  // Empty `sources` means the router has not recovered any source; the sources of the context are Tess and go on ModelInvocation.
  if (mode === 'act') return { ...base, state: 'proposal_only', proposal: { state: 'preview', text: outcome.text, requiresHumanApproval: true } };
  return { ...base, state: 'answer', answer: outcome.text, sources: [] };
}
