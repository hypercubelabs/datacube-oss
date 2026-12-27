// Auto routing (ADR-27): PURA sorting of candidates that policy and filters have already authorized. No network, database or model call.
// Input: the task type (the Tess classifier, without model call), the cost range and stability requested by the caller.
// Output: same list, reordered: the preferred level models first, the rest becomes reserve. Never enlarges the list.
import type { Model, RoutingPolicy } from '@datacube/contracts-ts';
import { scaledCost } from './money.ts';
import { sameRef } from './refs.ts';

export const taskTypes = ['chat', 'explain', 'describe', 'sql_simple', 'sql_complex', 'sql_fix', 'act', 'long_context', 'internal'] as const;
export type TaskType = (typeof taskTypes)[number];
export type Tier = 'fast' | 'strong';
export type WantedTier = Tier | 'largest';
export type CostTier = 'low' | 'balanced' | 'high';
export const costTiers: readonly CostTier[] = ['low', 'balanced', 'high'];

/** Default table (policy can change lines in rules.taskTiers). */
export const defaultTaskTiers: Readonly<Record<TaskType, WantedTier>> = {
  chat: 'fast', explain: 'fast', describe: 'fast', sql_simple: 'fast', internal: 'fast',
  sql_complex: 'strong', sql_fix: 'strong', act: 'strong',
  long_context: 'largest',
};

export interface AutoRequest {
  task?: TaskType;
  costTier?: CostTier;
  /** Up level: remakes the step with the strong level. */
  escalate?: boolean;
  /** Model used before for the same type: go ahead if it is still among the preferred level. */
  sticky?: string;
  /** Model that does not change (large context, cache) or chosen by the person: it goes ahead if you are still a candidate. */
  stickyForce?: boolean;
  /** Favorite level of the step in which `sticky` was used: if it is the same as now, the model remains; if it has changed, it can change. */
  stickyTier?: WantedTier;
  inputTokens: number;
  outputTokens: number;
}

const blended = (model: Model): bigint => scaledCost(model.price, 1_000_000, 1_000_000);

/**
 * * Level of each model of policy. Explicit value (rules.modelTiers) commands; valueless, deducts by price between the allowed models: to the
 * midpoint between the cheapest and the most expensive is fast, above is strong. A single model (or all at the same price) is strong and fast at the same time, so
 * it counts as strong (the level does not decide anything when there is no choice).
 */
export function tiersOf(policy: RoutingPolicy, models: readonly Model[]): Map<string, Tier> {
  const allowed = models.filter(model => model.price.inputPerMillion !== null && policy.allowedModels.some(ref => sameRef(ref, model.ref)));
  const explicit = policy.rules?.modelTiers ?? {};
  const prices = allowed.map(blended);
  const low = prices.length ? prices.reduce((a, b) => (a < b ? a : b)) : 0n;
  const high = prices.length ? prices.reduce((a, b) => (a > b ? a : b)) : 0n;
  const result = new Map<string, Tier>();
  for (const model of allowed) {
    const given = explicit[model.ref.id];
    if (given === 'fast' || given === 'strong') { result.set(model.ref.id, given); continue; }
    result.set(model.ref.id, high === low ? 'strong' : blended(model) * 2n <= low + high ? 'fast' : 'strong');
  }
  return result;
}

/** The level the task asks for, after setting the cost range. No type (doubt): strong, saved in the low range. */
export function wantedTier(policy: RoutingPolicy, request: Pick<AutoRequest, 'task' | 'costTier' | 'escalate'>): { tier: WantedTier; costTier: CostTier } {
  const costTier = request.costTier ?? policy.rules?.costTier ?? 'balanced';
  const table = { ...defaultTaskTiers, ...(policy.rules?.taskTiers ?? {}) } as Record<TaskType, WantedTier>;
  const task = request.task;
  let tier: WantedTier = task === undefined ? 'strong' : table[task];
  if (tier !== 'largest') {
    if (costTier === 'low') tier = task === 'act' ? table.act : 'fast';
    else if (costTier === 'high') tier = task === 'internal' ? table.internal : 'strong';
  }
  if (request.escalate && tier === 'fast') tier = 'strong';
  return { tier, costTier };
}

/** Reorders the authorized list. Reservation order follows rules.fallbackOrder; what it does not quote comes later, from the cheapest to the most expensive. */
export function autoOrder(policy: RoutingPolicy, models: readonly Model[], list: readonly Model[], request: AutoRequest): { list: Model[]; tier: WantedTier; costTier: CostTier } {
  const { tier, costTier } = wantedTier(policy, request);
  const tiers = tiersOf(policy, models);
  const total = (model: Model): bigint => scaledCost(model.price, request.inputTokens, request.outputTokens);
  const byPrice = (a: Model, b: Model): number => {
    const delta = total(a) - total(b);
    if (delta) return delta < 0n ? -1 : 1;
    return policy.allowedModels.findIndex(ref => sameRef(ref, a.ref)) - policy.allowedModels.findIndex(ref => sameRef(ref, b.ref));
  };
  const reserve = policy.rules?.fallbackOrder ?? [];
  const rank = (model: Model): number => { const at = reserve.indexOf(model.ref.id); return at < 0 ? reserve.length : at; };
  const inPreferred = (model: Model): boolean => tier === 'largest' ? true : (tiers.get(model.ref.id) ?? 'strong') === tier;
  const sorted = [...list].sort((a, b) => {
    if (tier === 'largest') {
      if (a.contextTokens !== b.contextTokens) return b.contextTokens - a.contextTokens;
      return byPrice(a, b);
    }
    const pa = inPreferred(a), pb = inPreferred(b);
    if (pa !== pb) return pa ? -1 : 1;
    if (pa) return byPrice(a, b);
    // Reserve: the order of the administrator first; what she does not quote, the cheapest.
    return rank(a) - rank(b) || byPrice(a, b);
  });
  if (request.sticky !== undefined) {
    const at = sorted.findIndex(model => model.ref.id === request.sticky);
    const keep = request.stickyForce === true || (request.stickyTier !== undefined ? request.stickyTier === tier : inPreferred(sorted[at]!));
    if (at > 0 && keep) sorted.unshift(...sorted.splice(at, 1));
  }
  return { list: sorted, tier, costTier };
}

/** `fixed` mode: the model set first; the reserve (rules.fallbackOrder) then, only what the filters missed. */
export function fixedWithReserve(policy: RoutingPolicy, list: readonly Model[], pinned: string | undefined): Model[] {
  const head = list.filter(model => model.ref.id === pinned);
  const reserve = policy.rules?.fallbackOrder ?? [];
  const tail = reserve.flatMap(id => list.filter(model => model.ref.id === id && model.ref.id !== pinned));
  return [...head, ...tail.filter((model, index) => tail.indexOf(model) === index)];
}
