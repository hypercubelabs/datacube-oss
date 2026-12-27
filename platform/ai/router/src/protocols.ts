// Contract RoutingChoice Protocol (contracts/src/protocols.mjs): the choice only applies if the model is in the policy list, the model
// provider is registered, both are connected, the region and the provider retention fit in the policy and, when the reason is `automatic`, the
// decision maker is on the list of allowed decision makers. It is the actual implementation: `choose` confers its own decision with it (a deviation
// of the core of rules turns refusal, not choice), and the contracts/fixtures/protocols.json vectors run against this function.
import type { Model, Provider, RoutingDecision, RoutingPolicy } from '@datacube/contracts-ts';
import { sameRef } from './refs.ts';

export type RoutingChoiceCode = 'accepted' | 'model_not_allowed' | 'provider_policy' | 'decider_not_allowed';

export interface RoutingChoiceInput {
  decision: RoutingDecision;
  policy: RoutingPolicy;
  model: Model;
  provider: Provider;
}

export interface RoutingChoiceVerdict {
  accepted: boolean;
  code: RoutingChoiceCode;
}

export function routingChoice(input: RoutingChoiceInput): RoutingChoiceVerdict {
  const { decision, policy, model, provider } = input;
  if (!policy.allowedModels.some(ref => sameRef(ref, decision.selected)) || !sameRef(model.ref, decision.selected) || !sameRef(model.provider, provider.ref) || !model.allowed || !provider.allowed) return { accepted: false, code: 'model_not_allowed' };
  if (!provider.regions.some(region => policy.regions.includes(region)) || (policy.retention === 'none' && provider.retention !== 'none')) return { accepted: false, code: 'provider_policy' };
  if (decision.reason === 'automatic' && (!policy.automaticEnabled || !policy.allowedDeciders.some(ref => sameRef(ref, decision.decider)))) return { accepted: false, code: 'decider_not_allowed' };
  return { accepted: true, code: 'accepted' };
}
