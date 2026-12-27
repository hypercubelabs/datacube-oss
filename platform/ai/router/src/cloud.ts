// Cloud adapter: Any provider with API compatible with chat completions (OpenAI and those copying the format). Generic for:
// what the administrator registers is the base address (https), the model name and the key (SecretRef); nothing is specific to a supplier.
// Output policy: https only on port 443, name (not IP) that is in the installation list and resolves only to public address, without redirecting or proxy of
// the environment. Without list, nothing comes out. Compact uses exclusively explicit gateway.
import { createAnthropicTransport, isAnthropicEndpoint } from './anthropic.ts';
import { createChatTransport } from './chat.ts';
import type { ChatTransportOptions } from './chat.ts';
import { publicHttpsEgress } from './egress.ts';
import type { EgressPolicy, PublicHttpsOptions } from './egress.ts';
import type { AgentProtocol, ModelTransport } from './transport.ts';
import { validateProxy } from './tunnel.ts';

export interface CloudTransportOptions extends Partial<Omit<ChatTransportOptions, 'adapter' | 'egress'>> {
  /** Hosts and accepted ports (DATACUBE_MODEL_CLOUD_HOSTS). No hosts, no destination in the cloud is allowed (closed failure). */
  allow?: PublicHttpsOptions;
  /** Change the entire output policy. Only for testing with synthetic servers; the production server never passes this. */
  egress?: EgressPolicy;
  /** Hosts using the Anthropic Messages API. Defaults to api.anthropic.com. Tests use the canary host. */
  anthropicHosts?: readonly string[];
  /** Chat completion hosts also serving the Messages API for Claude Code. Defaults to Tess. Tests use the canary host. */
  dualHosts?: readonly string[];
}

export function createCloudTransport(options: CloudTransportOptions = {}): ModelTransport {
  if (options.proxy !== undefined) validateProxy(options.proxy);
  const { allow, egress, anthropicHosts, dualHosts = ['tess.hypercubelabs.xyz'], ...rest } = options;
  const policy = egress ?? publicHttpsEgress(allow);
  const chat = createChatTransport({ ...rest, adapter: 'cloud', egress: policy });
  const anthropic = createAnthropicTransport({ ...rest, egress: policy });
  // Choose the Messages API for registered Anthropic hosts and chat completions for other cloud destinations.
  // Both transports use the same egress policy and key from the router vault.
  const pick = (endpoint: string): ModelTransport => (isAnthropicEndpoint(endpoint, anthropicHosts) ? anthropic : chat);
  // Tess supports both agent protocols and uses chat completions for chat.
  const dual = (endpoint: string): boolean => isAnthropicEndpoint(endpoint, dualHosts);
  const protocols = (endpoint: string): readonly AgentProtocol[] => [...(pick(endpoint).agentProtocols?.(endpoint) ?? []), ...(dual(endpoint) ? ['anthropic-messages' as const] : [])];
  return {
    adapter: 'cloud',
    adapterFor: endpoint => pick(endpoint).adapter,
    supports: endpoint => pick(endpoint).supports(endpoint),
    agentProtocols: protocols,
    checkEndpoint: endpoint => pick(endpoint).checkEndpoint(endpoint),
    send: (call, hooks) => (call.raw?.protocol === 'anthropic-messages' && dual(call.endpoint) ? anthropic : pick(call.endpoint)).send(call, hooks),
  };
}
