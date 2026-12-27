// Anthropic native adapter (Messages API). Same output policy and even cloud adapter safe: what changes is protocol.
// system separated from messages, `tools` tools (input_schema), `tool_use` block calls, event stream (message_start,
// content_block_*, message_delta, message_stop). The key goes ONLY in the x-api-key header. No real call in the tests:
// Canary servers mimic the format. Calling tool in stream accumulates JSON pieces and only turns call at the end of block.
import type { ConnectionOptions } from 'node:tls';
import { maxAnswerChars, parseToolArguments, sealToolCalls } from './chat.ts';
import type { EgressPolicy } from './egress.ts';
import { defaultLookup, postJson, streamed } from './http.ts';
import type { Lookup, SseSink } from './http.ts';
import { maxToolArgumentChars, maxToolCalls, TransportError } from './transport.ts';
import { sendRaw } from './raw.ts';
import type { AdapterId, AdapterSupports, ChatCall, ChatResult, ModelTransport, SendHooks, ToolInvocation } from './transport.ts';

export const anthropicVersion = '2023-06-01';
export const anthropicSupports: AdapterSupports = { tools: true, streaming: true, structuredOutput: false };

/** Is the registered endpoint from Anthropic? The protocol is chosen by the destination already registered and validated, never by the content of the request. */
export function isAnthropicEndpoint(endpoint: string, hosts: readonly string[] = ['api.anthropic.com']): boolean {
  try { const url = new URL(endpoint); return hosts.includes(url.hostname.toLowerCase()) || hosts.includes(url.host.toLowerCase()); } catch { return false; }
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;

export function messagesBody(call: ChatCall, stream = false): string {
  const system = call.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n');
  const messages = call.messages.filter(message => message.role !== 'system').map(message => ({ role: message.role, content: message.content }));
  // One tool call at a time, such as the core JSON protocol (call budget is by step).
  const toolChoice = call.toolChoice === 'required' ? { type: 'any', disable_parallel_tool_use: true } : call.toolChoice === 'none' ? { type: 'none' } : { type: 'auto', disable_parallel_tool_use: true };
  return JSON.stringify({
    model: call.model,
    max_tokens: call.maxOutputTokens,
    stream,
    ...(system.length > 0 ? { system } : {}),
    messages,
    ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
    ...(call.tools && call.tools.length > 0 ? {
      tools: call.tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
      tool_choice: toolChoice,
    } : {}),
  });
}

/** Unstreamed response: `text` blocks add up the text; `tool_use` blocks have seen calls (input is already object). */
export function parseMessages(body: unknown): ChatResult {
  const root = asRecord(body);
  const blocks = Array.isArray(root.content) ? root.content : [];
  let text = '';
  const calls: ToolInvocation[] = [];
  for (const item of blocks) {
    const block = asRecord(item);
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
    else if (block.type === 'tool_use') {
      if (typeof block.id !== 'string' || typeof block.name !== 'string') throw new TransportError('response');
      const input = block.input;
      if (typeof input !== 'object' || input === null || Array.isArray(input) || JSON.stringify(input).length > maxToolArgumentChars) throw new TransportError('response');
      calls.push({ id: block.id, name: block.name, arguments: input as Record<string, unknown> });
    }
  }
  const toolCalls = sealToolCalls(calls);
  if (text.length > maxAnswerChars || (text.length === 0 && toolCalls.length === 0)) throw new TransportError('response');
  const usage = asRecord(root.usage);
  return {
    text,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    ...(count(usage.cache_read_input_tokens) === null ? {} : { cachedInputTokens: count(usage.cache_read_input_tokens)! }),
    finishReason: typeof root.stop_reason === 'string' ? root.stop_reason.slice(0, 64) : null,
  };
}

/** Stream by events. Only `message_stop` closes the answer; cut before that is invalid response and no partial call is delivered. */
export function messagesStreamSink(onDelta: (text: string) => void): SseSink & { result(): ChatResult } {
  let text = '';
  let stopped = false;
  let finishReason: string | null = null;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  // Tool blocks per index: the JSON of arguments comes in pieces (input_json_delta).
  const blocks = new Map<number, { id: string; name: string; args: string }>();
  const sealed = (): ToolInvocation[] => sealToolCalls([...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => ({ id: block.id, name: block.name, arguments: parseToolArguments(block.args) })));
  return {
    event(data) {
      if (stopped) return;
      let parsed: unknown;
      try { parsed = JSON.parse(data); } catch { throw new TransportError('response'); }
      const event = asRecord(parsed);
      switch (event.type) {
        case 'error': throw new TransportError('response');
        case 'message_start': {
          const usage = asRecord(asRecord(event.message).usage);
          inputTokens = count(usage.input_tokens) ?? inputTokens;
          outputTokens = count(usage.output_tokens) ?? outputTokens;
          break;
        }
        case 'content_block_start': {
          const block = asRecord(event.content_block);
          const index = event.index;
          if (block.type === 'tool_use') {
            if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || blocks.size >= maxToolCalls || typeof block.id !== 'string' || typeof block.name !== 'string') throw new TransportError('response');
            blocks.set(index, { id: block.id, name: block.name, args: '' });
          }
          break;
        }
        case 'content_block_delta': {
          const delta = asRecord(event.delta);
          if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
            if (text.length + delta.text.length > maxAnswerChars) throw new TransportError('response');
            text += delta.text;
            try { onDelta(delta.text); } catch { /* the consumer of deltas does not drop the call */ }
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const block = typeof event.index === 'number' ? blocks.get(event.index) : undefined;
            if (!block) throw new TransportError('response');
            block.args += delta.partial_json;
            if (block.args.length > maxToolArgumentChars) throw new TransportError('response');
          }
          break;
        }
        case 'message_delta': {
          const delta = asRecord(event.delta);
          if (typeof delta.stop_reason === 'string') finishReason = delta.stop_reason.slice(0, 64);
          outputTokens = count(asRecord(event.usage).output_tokens) ?? outputTokens;
          break;
        }
        case 'message_stop': stopped = true; break;
        default: break; // ping, content_block_stop and future types
      }
    },
    end() {
      if (!stopped) throw new TransportError('response');
      const calls = sealed();
      if (text.length === 0 && calls.length === 0) throw new TransportError('response');
    },
    result: () => {
      const calls = sealed();
      return { text, ...(calls.length > 0 ? { toolCalls: calls } : {}), inputTokens, outputTokens, finishReason };
    },
  };
}

export interface AnthropicTransportOptions {
  egress: EgressPolicy;
  lookup?: Lookup;
  proxy?: string;
  connectTimeoutMs?: number;
  tls?: ConnectionOptions;
}

export function createAnthropicTransport(options: AnthropicTransportOptions): ModelTransport {
  return {
    adapter: 'anthropic',
    adapterFor: (): AdapterId => 'anthropic',
    supports: () => anthropicSupports,
    agentProtocols: () => ['anthropic-messages'],
    checkEndpoint(endpoint) { options.egress.check(endpoint); },
    async send(call: ChatCall, hooks: SendHooks): Promise<ChatResult> {
      if (call.raw) {
        if (call.raw.protocol !== 'anthropic-messages') throw new TransportError('response');
        return sendRaw(options, call, call.raw, hooks, '/messages', { 'anthropic-version': anthropicVersion, ...(call.raw.beta ? { 'anthropic-beta': call.raw.beta } : {}), ...(call.credential ? { 'x-api-key': call.credential } : {}) });
      }
      const sink = hooks.onDelta ? messagesStreamSink(hooks.onDelta) : undefined;
      const body = await postJson({
        endpoint: call.endpoint,
        path: '/messages',
        egress: options.egress,
        body: messagesBody(call, sink !== undefined),
        ...(sink === undefined ? {} : { sse: sink }),
        // The credentials only go in the x-api-key header (never in Authorization, URL or body).
        headers: { 'anthropic-version': anthropicVersion, ...(call.credential ? { 'x-api-key': call.credential } : {}) },
        signal: hooks.signal,
        beforeSend: hooks.beforeSend,
        lookup: options.lookup ?? defaultLookup,
        ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
        ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
        ...(options.tls === undefined ? {} : { tls: options.tls }),
      });
      if (body === streamed && sink) return sink.result();
      const parsed = parseMessages(body);
      if (hooks.onDelta && parsed.text.length > 0) { try { hooks.onDelta(parsed.text); } catch { /* idem */ } }
      return parsed;
    },
  };
}
