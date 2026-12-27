// AI Gateway configuration of an endpoint (SRV-05/06/07/09): lives in rules.gateway of the policy (versioned together without own table).
// Pure and synchronous, such as served.ts. No input = reservation turned on, use tracking on, no limits and no pedido/resposta record.
import type { RoutingPolicy } from '@datacube/contracts-ts';

export type GatewayConfig = NonNullable<NonNullable<RoutingPolicy['rules']>['gateway']>[string];
export type PiiAction = 'none' | 'block' | 'mask';
/** AI Guardrails (SRV-08). No input = all off. */
export interface ResolvedGuardrails { inputPii: PiiAction; outputPii: PiiAction; inputSafety: boolean; outputSafety: boolean; safetyModel: string | null }
export interface ResolvedGateway { rateLimits: NonNullable<GatewayConfig['rateLimits']>; fallbackEnabled: boolean; usageTracking: boolean; inferenceTable: boolean; routeOptimized: boolean; guardrails: ResolvedGuardrails }

export const guardrailsOff: ResolvedGuardrails = { inputPii: 'none', outputPii: 'none', inputSafety: false, outputSafety: false, safetyModel: null };
export const guardsInput = (g: ResolvedGuardrails): boolean => g.inputPii !== 'none' || g.inputSafety;
export const guardsOutput = (g: ResolvedGuardrails): boolean => g.outputPii !== 'none' || g.outputSafety;

export function gatewayOf(rules: RoutingPolicy['rules'] | null | undefined, endpoint: string): ResolvedGateway {
  const found = rules?.gateway?.[endpoint];
  return { rateLimits: found?.rateLimits ?? [], fallbackEnabled: found?.fallbackEnabled ?? true, usageTracking: found?.usageTracking ?? true, inferenceTable: found?.inferenceTable ?? false, routeOptimized: found?.routeOptimized ?? false, guardrails: { ...guardrailsOff, ...(found?.guardrails ?? {}), safetyModel: found?.guardrails?.safetyModel ?? null } };
}

/** Closed error: maximum one limit per key (`endpoint`, `user`) and each limit with calls, tokens or both. */
export function gatewayProblem(config: GatewayConfig, endpoint?: string): string | null {
  const guard = config.guardrails;
  // Safety filtering connects with a classifier: a AI Gateway model (confirmed against policy in gatewayModelsProblem), never the endpoint itself.
  if (guard && (guard.inputSafety === true || guard.outputSafety === true) && guard.safetyModel === undefined) return 'safety_model_missing';
  if (guard?.safetyModel !== undefined && guard.safetyModel === endpoint) return 'safety_model_self';
  const limits = config.rateLimits ?? [];
  if (new Set(limits.map(l => l.key)).size !== limits.length) return 'duplicate_key';
  if (!limits.every(l => l.calls !== undefined || l.tokens !== undefined)) return 'empty_limit';
  return null;
}

export const windowMillis = 60_000;
/** Start of the fixed one-minute window containing `nowMs`. */
export const windowStart = (nowMs: number): number => Math.floor(nowMs / windowMillis) * windowMillis;
/** Seconds until window is finished (Retry-After), at least 1. */
export const retryAfterSeconds = (nowMs: number): number => Math.max(1, Math.ceil((windowStart(nowMs) + windowMillis - nowMs) / 1000));
