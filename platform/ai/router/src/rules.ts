// Router rules core. Copyed and adapted from spikes/routing/router.mjs (F0 proof, DAT-22): never imports from spikes/.
// Pure and synchronous: receives a state portrait (current policy, providers, templates, caller access) and returns candidates and
// decision. Nothing here calls network or database; who orchestra (engine.ts) remakes the portrait before each candidate, each fallback and
// before sending the bytes.
//
// Fixed order of rules (atlas table, 11-roteamento-modelos):
//   1. policy commands: tenant/workspace, list allowed, caller access, region, retention, ranking/offline, destination,
//      capacity, context window and budget are FILTROS, applied to every candidate (including fallback);
//   2. model set for the type of application (RoutingPolicy.rules.pinnedByMode);
//   3. context window (filter above: the request that does not fit next to the list with larger window);
//   4. Draw for the cheapest; tied, the first in the administrator's list (order of allowedModels).
// `fixed` mode: the model set for the type comes first; the reserve is rules.fallbackOrder (without it, no other). `automatic` mode
// (Auto, ADR-27): local and pure sorting by task type and cost range (auto.ts); no decision maker and no model call.
import { performance } from 'node:perf_hooks';
import { isValid } from '@datacube/contracts-ts';
import type { Model, Provider, RoutingDecision, RoutingPolicy } from '@datacube/contracts-ts';
import { RouteRefusal, contextDetail } from './errors.ts';
import { money, scaledCost, usd, withinBudget } from './money.ts';
import { routingChoice } from './protocols.ts';
import { sameRef } from './refs.ts';
import { gatewayOf, gatewayProblem } from './gateway-config.ts';
import { entityOrder, hasServedEndpoint, servedEndpoint, servedProblem } from './served.ts';
import { autoOrder, costTiers, fixedWithReserve, taskTypes } from './auto.ts';
import type { CostTier, TaskType, WantedTier } from './auto.ts';

export type Mode = 'ask' | 'explain' | 'act';
export type Classification = 'public' | 'internal' | 'restricted';
export type ProviderKind = Provider['kind'];

export const modes: readonly Mode[] = ['ask', 'explain', 'act'];
export const classifications: readonly Classification[] = ['public', 'internal', 'restricted'];
const maxTokens = 10_000_000;

export interface RouteRequest {
  mode: Mode;
  classification: Classification;
  /** Conservative reserve of input tokens (higher limit), never customer label. */
  inputTokens: number;
  outputTokens: number;
  /** Does the request take context of Datacube data (sources, memories)? Without `externalContextAllowed` in politics, only local provider. */
  hasContext?: boolean;
  /** Low effort (Global Tess): ignores the fixed model of `rules` mode and gets the cheapest allowed. In `fixed` mode the administrator model remains unique. */
  cheapest?: boolean;
  /**
   * * Hosts that the agent's budget allows (Budget.egressHosts). Informed and VAZIA = no permitted destination (closed failure, as in
   * F1); absent = the caller does not impose list (admin simulation). The production router always informs it.
   */
  egressHosts?: readonly string[];
  /** Auto (ADR-27): Type of step task, returned by Tess classifier. Without type, Auto goes to strong level. */
  task?: TaskType;
  /** Auto: cost range requested (effort of invocation). Without it it is worth the policy (rules.costTier) and without this, `balanced`. */
  costTier?: CostTier;
  /** Auto: Remakes the step with strong level (upgrade after verifiable failure). */
  escalate?: boolean;
  /** Auto and fixed: model used before. Go ahead only if you are a candidate (and, in Auto, you are among the preferred level, except `stickyForce`). Never enlarge the list. */
  sticky?: string;
  stickyForce?: boolean;
  /** Auto: preferred level of the previous step (stability within run). */
  stickyTier?: WantedTier;
  /** Serving endpoint (model id that the display lists): with entities in rules.servedEndpoints, only their models are candidates and the choice follows traffic in %. */
  endpoint?: string;
  /** Slice 0.99 of the traffic division, drawn by SERVIDOR once per request (served.ts randomSlice). Without it it is worth 0 (the first entity); the client never chooses it. */
  draw?: number;
}

/** Portrait of the state at the moment of a decision. In production it is mounted within a short transaction (state-sql.ts). */
export interface RouterState {
  principal: { tenantId: string; workspaceId: string };
  /** Identity and access policy of the caller now in effect (repealed, expired or of another scope = false). */
  authorized: boolean;
  /** End of authorization, ms since the time. */
  expiresAt: number;
  /** Offline installation/workspace: local template only. */
  offline: boolean;
  policy: RoutingPolicy;
  providers: Provider[];
  models: Model[];
  /** Model ids that the caller can invoke (`model`/`invoke` policy rule). null = the state does not control by model. */
  accessible: ReadonlySet<string> | null;
  /** Only for the memory state of the auto mode (off): the set decision maker. It is never called. */
  decider?: Provider | null;
}

export interface Choice {
  selected: Model;
  provider: Provider;
  /** Candidates in order of preference (the first is the selected). */
  list: Model[];
  decision: RoutingDecision;
}

const sameScope = (a: { tenantId: string; workspaceId: string }, b: { tenantId: string; workspaceId: string }): boolean => a.tenantId === b.tenantId && a.workspaceId === b.workspaceId;

/** Validates the entire portrait before any filter: invalid configuration refuses before bytes, without permissive pattern. */
export function validateState(state: RouterState): void {
  const invalid = (detail: string): never => { throw new RouteRefusal('invalid_configuration', detail); };
  if (typeof state.authorized !== 'boolean' || typeof state.offline !== 'boolean' || !Number.isSafeInteger(state.expiresAt)) invalid('state');
  if (!state.principal || typeof state.principal.tenantId !== 'string' || typeof state.principal.workspaceId !== 'string') invalid('principal');
  if (!isValid('RoutingPolicy', state.policy)) invalid('policy');
  if (!Array.isArray(state.providers) || state.providers.length < 1 || state.providers.length > 1000 || !state.providers.every(p => isValid('Provider', p))) invalid('providers');
  if (!Array.isArray(state.models) || state.models.length < 1 || state.models.length > 1000 || !state.models.every(m => isValid('Model', m))) invalid('models');
  if (state.decider != null && !isValid('Provider', state.decider)) invalid('decider');
  if (new Set(state.models.map(m => m.ref.id)).size !== state.models.length || new Set(state.providers.map(p => p.ref.id)).size !== state.providers.length) invalid('duplicate');
  const pinned = state.policy.rules?.pinnedByMode ?? {};
  if (!Object.entries(pinned).every(([mode, id]) => (modes as readonly string[]).includes(mode) && typeof id === 'string')) invalid('rules');
  for (const [endpoint, served] of Object.entries(state.policy.rules?.servedEndpoints ?? {})) {
    if (servedProblem(served.entities) !== null || !state.policy.allowedModels.some(ref => ref.id === endpoint) || !served.entities.every(e => state.policy.allowedModels.some(ref => ref.id === e.model))) invalid('rules');
  }
  for (const [endpoint, config] of Object.entries(state.policy.rules?.gateway ?? {})) {
    if (gatewayProblem(config, endpoint) !== null || !state.policy.allowedModels.some(ref => ref.id === endpoint) || (config.guardrails?.safetyModel !== undefined && !state.policy.allowedModels.some(ref => ref.id === config.guardrails!.safetyModel))) invalid('rules');
  }
  money(state.policy.budgetUsd);
  for (const model of state.models) {
    if (model.price.inputPerMillion === null) continue;
    money(model.price.inputPerMillion);
    money(model.price.outputPerMillion);
  }
}

export function validateRequest(request: RouteRequest): void {
  if (!modes.includes(request.mode) || !classifications.includes(request.classification)
      || ![request.inputTokens, request.outputTokens].every(v => Number.isSafeInteger(v) && v >= 0)
      || request.inputTokens + request.outputTokens > maxTokens
      || (request.hasContext !== undefined && typeof request.hasContext !== 'boolean') || (request.cheapest !== undefined && typeof request.cheapest !== 'boolean') || (request.task !== undefined && !(taskTypes as readonly string[]).includes(request.task)) || (request.costTier !== undefined && !costTiers.includes(request.costTier))
      || (request.escalate !== undefined && typeof request.escalate !== 'boolean') || (request.stickyForce !== undefined && typeof request.stickyForce !== 'boolean') || (request.stickyTier !== undefined && !['fast', 'strong', 'largest'].includes(request.stickyTier))
      || (request.sticky !== undefined && !(typeof request.sticky === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(request.sticky)))
      || (request.endpoint !== undefined && !(typeof request.endpoint === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(request.endpoint))) || (request.draw !== undefined && !(Number.isInteger(request.draw) && request.draw >= 0 && request.draw <= 99))
      || (request.egressHosts !== undefined && !(Array.isArray(request.egressHosts) && request.egressHosts.length <= 100 && request.egressHosts.every(h => typeof h === 'string' && h.length > 0 && h.length <= 253)))) {
    throw new RouteRefusal('invalid_request');
  }
}

/** Host of an endpoint in tiny ones. */
export function hostOf(endpoint: string): string {
  return new URL(endpoint).hostname.toLowerCase();
}

/** Refusal without candidate. If any model would pass through all other filters and only the context window baroque, the detail is `context`: the person does not need access, but a smaller question or a larger model. */
function noCandidate(state: RouterState, request: RouteRequest, excluded: readonly string[], available?: ReadonlySet<ProviderKind>): RouteRefusal {
  const tooSmall = excluded.length === 0 && candidates(state, request, excluded, available, true).length > 0;
  return new RouteRefusal('no_allowed_candidate', tooSmall ? contextDetail : undefined);
}

/** Models that pass through all policy filters for this request, in the order of the state. `available`: types of provider with transport. `anyContext` only serves to explain refusal, never to choose. */
export function candidates(state: RouterState, request: RouteRequest, excluded: readonly string[] = [], available?: ReadonlySet<ProviderKind>, anyContext = false): Model[] {
  validateState(state);
  validateRequest(request);
  const { policy } = state;
  if (!state.authorized || state.expiresAt <= Date.now() || !sameScope(policy.ref, state.principal)) throw new RouteRefusal('policy_unavailable');
  const localOnly = state.offline || request.classification === 'restricted' || (request.hasContext === true && !policy.externalContextAllowed);
  const restrictHosts = request.egressHosts !== undefined;
  const hosts = (request.egressHosts ?? []).map(h => h.toLowerCase());
  return state.models.filter(model => {
    const provider = state.providers.find(p => sameRef(p.ref, model.provider));
    return !excluded.includes(model.ref.id) && model.allowed && provider?.allowed === true
      && sameScope(model.ref, policy.ref) && sameScope(provider.ref, policy.ref)
      && policy.allowedModels.some(ref => sameRef(ref, model.ref))
      && (state.accessible === null || state.accessible.has(model.ref.id))
      && model.capabilities.includes('text')
      && (!localOnly || provider.kind === 'local')
      && (available === undefined || available.has(provider.kind))
      && (!restrictHosts || hosts.includes(hostOf(provider.endpoint)))
      && provider.regions.every(region => policy.regions.includes(region))
      && (policy.retention !== 'none' || provider.retention === 'none')
      && (anyContext || model.contextTokens >= request.inputTokens + request.outputTokens)
      && (model.price.inputPerMillion === null
        ? policy.mode === 'fixed' && policy.rules?.providerManagedModel === model.ref.id && policy.rules.pinnedByMode[request.mode] === model.ref.id
        : withinBudget(scaledCost(model.price, request.inputTokens, request.outputTokens), policy.budgetUsd));
  });
}

/** Candidates in order of rules (fixed, cheaper, order of administrator; Auto, by level). Empty is explicit refusal. */
export function ordered(state: RouterState, request: RouteRequest, excluded: readonly string[] = [], available?: ReadonlySet<ProviderKind>): Model[] {
  return arranged(state, request, excluded, available).list;
}

export interface Arranged { list: Model[]; tier: WantedTier | null; costTier: CostTier | null; servedEntity: string | null }

export function arranged(state: RouterState, request: RouteRequest, excluded: readonly string[] = [], available?: ReadonlySet<ProviderKind>): Arranged {
  let list = candidates(state, request, excluded, available);
  if (!list.length) throw noCandidate(state, request, excluded, available);
  const { policy } = state;
  let tier: WantedTier | null = null;
  let costTier: CostTier | null = null;
  let servedEntity: string | null = null;
  if (request.endpoint !== undefined && hasServedEndpoint(policy.rules, request.endpoint)) {
    // Serving endpoint (SRV-02/03): Only the models of the entities served; the one drawn by traffic in % goes first and the others, by percentage, are the reserve.
    const order = entityOrder(servedEndpoint(policy.rules, request.endpoint).entities, request.draw ?? 0);
    const rank = new Map(order.map((entity, index) => [entity.model, index]));
    list = list.filter(model => rank.has(model.ref.id)).sort((a, b) => rank.get(a.ref.id)! - rank.get(b.ref.id)!);
    // Reserve off on the endpoint AI Gateway: only the selected entity serves. If it is not a candidate (already tried, outside of politics), the request is refused.
    if (gatewayOf(policy.rules, request.endpoint).fallbackEnabled === false) {
      if (list[0]?.ref.id !== order[0]!.model) throw new RouteRefusal('no_allowed_candidate');
      list = [list[0]!];
    }
    if (!list.length) throw new RouteRefusal('no_allowed_candidate');
    servedEntity = order.find(entity => entity.model === list[0]!.ref.id)!.name;
  } else if (policy.mode === 'automatic') {
    // Auto: preferred level first, the rest becomes reserve. Just reorder what the filters have already authorized.
    const auto = autoOrder(policy, state.models, list, { ...(request.task === undefined ? {} : { task: request.task }), ...(request.costTier === undefined ? {} : { costTier: request.costTier }), ...(request.escalate === undefined ? {} : { escalate: request.escalate }), ...(request.sticky === undefined ? {} : { sticky: request.sticky }), ...(request.stickyForce === undefined ? {} : { stickyForce: request.stickyForce }), ...(request.stickyTier === undefined ? {} : { stickyTier: request.stickyTier }), inputTokens: request.inputTokens, outputTokens: request.outputTokens });
    list = auto.list;
    tier = auto.tier;
    costTier = auto.costTier;
  } else {
    const pinnedMode = policy.rules?.pinnedByMode?.[request.mode];
    const pinned = request.cheapest && policy.mode !== 'fixed' ? undefined : pinnedMode;
    // Fixed mode: the administrator model first and then the reservation he listed (rules.fallbackOrder). Without reservation, it is the template or nothing.
    if (policy.mode === 'fixed') list = fixedWithReserve(policy, list, pinnedMode);
    else list.sort((a, b) => {
      if (a.ref.id === pinned && b.ref.id !== pinned) return -1;
      if (b.ref.id === pinned && a.ref.id !== pinned) return 1;
      const delta = scaledCost(a.price, request.inputTokens, request.outputTokens) - scaledCost(b.price, request.inputTokens, request.outputTokens);
      if (delta) return delta < 0n ? -1 : 1;
      return policy.allowedModels.findIndex(ref => sameRef(ref, a.ref)) - policy.allowedModels.findIndex(ref => sameRef(ref, b.ref));
    });
    // Stability (the same model of the previous step) is also valid outside the Auto, but never before the administrator's fixed.
    if (policy.mode === 'rules' && request.sticky !== undefined && !request.cheapest) {
      const at = list.findIndex(model => model.ref.id === request.sticky);
      if (at > 0 && request.stickyForce === true) list.unshift(...list.splice(at, 1));
    }
  }
  if (!list.length) throw new RouteRefusal('no_allowed_candidate');
  return { list, tier, costTier, servedEntity };
}

/** Decide. The decision maker is always the rule table of this policy (fixed mode or rules); the automatic mode falls on them without calling anyone. */
export function choose(state: RouterState, request: RouteRequest, excluded: readonly string[] = [], available?: ReadonlySet<ProviderKind>): Choice {
  const start = performance.now();
  const { list, tier, costTier, servedEntity } = arranged(state, request, excluded, available);
  const selected = list[0]!;
  const provider = state.providers.find(p => sameRef(p.ref, selected.provider))!;
  const { policy } = state;
  // Auto is a set of local rules (without external decision-making): the reason for the contract is `rules`, and `trace.routing` says `auto`.
  const reason: RoutingDecision['reason'] = policy.mode === 'fixed' ? 'fixed' : 'rules';
  const trace: NonNullable<RoutingDecision['trace']> = {
    routing: policy.mode === 'automatic' ? 'auto' : 'fixed',
    taskType: policy.mode === 'automatic' ? (request.task ?? null) : null,
    tier,
    costTier: costTier ?? request.costTier ?? policy.rules?.costTier ?? 'balanced',
    ...(request.escalate === true ? { escalated: true } : {}),
    ...(excluded.length > 0 ? { fallbackFrom: excluded[0]! } : {}),
    ...(servedEntity === null ? {} : { servedEntity }),
    // Use tracking off on the endpoint AI Gateway: the invocation follows on the receipt, but stays out of system.ai.gateway_usage.
    ...(request.endpoint !== undefined && !gatewayOf(policy.rules, request.endpoint).usageTracking ? { usageTracked: false } : {}),
  };
  const decision: RoutingDecision = {
    selected: selected.ref,
    candidates: list.map(model => ({ model: model.ref, score: model === selected ? 1 : 0, confidence: model === selected ? 1 : 0 })),
    decider: { tenantId: policy.ref.tenantId, workspaceId: policy.ref.workspaceId, kind: 'decider', id: policy.mode === 'fixed' ? 'fixed-model' : policy.mode === 'automatic' ? 'local-auto' : 'local-rules', version: policy.ref.version },
    reason,
    trace,
    policyVersion: policy.ref.version,
    // Deciding by rules costs nothing: it's a local account, without calling service.
    costUsd: usd(0n),
    latencyMillis: Math.ceil(performance.now() - start),
  };
  // The contract protocol confers the decision itself: deviation of the core becomes refusal, never choice.
  const verdict = routingChoice({ decision, policy, model: selected, provider });
  if (!verdict.accepted) throw new RouteRefusal('invalid_configuration', verdict.code);
  return { selected, provider, list, decision };
}
