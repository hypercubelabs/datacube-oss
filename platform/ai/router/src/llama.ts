// Local llama.cpp adapter: The llama.cpp server (llama-server) speaks chat completions in /v1/chat/completions. The model runs within
// the installation (Compose service or the same host), so nothing comes out of it. Output policy: Host needs to be on the installation list
// (DATACUBE_MODEL_LOCAL_HOSTS; loopback only default) and resolve for loopback or private network; public address is refused.
import { createChatTransport } from './chat.ts';
import type { ChatTransportOptions } from './chat.ts';
import { localEgress } from './egress.ts';
import type { EgressPolicy } from './egress.ts';
import type { ModelTransport } from './transport.ts';

export interface LlamaTransportOptions extends Partial<Omit<ChatTransportOptions, 'adapter' | 'egress'>> {
  /** Destinations of the local model accepted, each `host:porta`. No list, no destination is allowed (closed failure). */
  hosts?: readonly string[];
  /** Change the entire exit policy, just for testing synthetic servers. */
  egress?: EgressPolicy;
}

export function createLlamaTransport(options: LlamaTransportOptions = {}): ModelTransport {
  const { hosts, egress, ...rest } = options;
  return createChatTransport({ ...rest, adapter: 'llama-local', egress: egress ?? localEgress({ hosts: hosts ?? [] }) });
}
