// "Chat completions" protocol: the most common format between providers (OpenAI and compatible, vLLM, llama.cpp server, Ollama). The
// two adapters (cloud and local llama.cpp) speak this protocol and differ in output policy and accreditation. Streaming (optional, onDelta only),
// native tools (only in the adapter declaring `supports.tools`) and images: a request, a e/ou text response of tool calls.
import type { ConnectionOptions } from 'node:tls';
import type { EgressPolicy } from './egress.ts';
import { defaultLookup, postJson, streamed } from './http.ts';
import type { Lookup, SseSink } from './http.ts';
import { maxToolArgumentChars, maxToolCalls, toolNamePattern, TransportError } from './transport.ts';
import { sendRaw } from './raw.ts';
import type { AdapterId, AdapterSupports, ChatCall, ChatResult, ModelTransport, SendHooks, ToolInvocation } from './transport.ts';

/** Text of the answer: the contract (ModelInvocation.answer). */
export const maxAnswerChars = 200_000;

/** The OpenAI API refuses `max_tokens` in current models and requires `max_completion_tokens`; the other providers are compatible with `max_tokens`. */
export function tokensField(endpoint: string): 'max_tokens' | 'max_completion_tokens' {
  try { return new URL(endpoint).hostname.toLowerCase() === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens'; } catch { return 'max_tokens'; }
}

/** The OpenAI API rejects /chat/completions function tools in reasoning models unless reasoning_effort is 'none' (checked with gpt-6.1-terra). */
export const isOpenAI = (endpoint: string): boolean => tokensField(endpoint) === 'max_completion_tokens';

export function chatBody(call: ChatCall, stream = false): string {
  return JSON.stringify({
    model: call.model,
    messages: call.messages,
    [tokensField(call.endpoint)]: call.maxOutputTokens,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
    ...(call.topP === undefined ? {} : { top_p: call.topP }),
    ...(call.seed === undefined ? {} : { seed: call.seed }),
    ...(call.tools && call.tools.length > 0 ? {
      tools: call.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
      tool_choice: call.toolChoice ?? 'auto',
      ...(isOpenAI(call.endpoint) ? { reasoning_effort: 'none', parallel_tool_calls: false } : {}),
    } : {}),
  });
}

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Arguments of a call: whole JSON and object. Anything else (JSON cut, list, text) is invalid response; nothing is fixed. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length > maxToolArgumentChars) throw new TransportError('response');
  let value: unknown;
  try { value = raw.trim() === '' ? {} : JSON.parse(raw); } catch { throw new TransportError('response'); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TransportError('response');
  return value as Record<string, unknown>;
}

/** Validates the final batch of calls (name, id, quantity). Called only when the reply is finished. */
export function sealToolCalls(calls: ToolInvocation[]): ToolInvocation[] {
  if (calls.length > maxToolCalls) throw new TransportError('response');
  for (const call of calls) if (!toolNamePattern.test(call.name) || typeof call.id !== 'string' || call.id.length === 0 || call.id.length > 128) throw new TransportError('response');
  return calls;
}

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;

/** Read the answer. What the provider did not report (use) is null; missing, empty or too large text is invalid response (except call-only response). */
export function parseChat(body: unknown): ChatResult {
  const root = asRecord(body);
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = asRecord(choices[0]);
  const message = asRecord(first.message);
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls = sealToolCalls(rawCalls.map((item): ToolInvocation => {
    const entry = asRecord(item);
    const fn = asRecord(entry.function);
    if (typeof fn.name !== 'string' || typeof entry.id !== 'string') throw new TransportError('response');
    return { id: entry.id, name: fn.name, arguments: parseToolArguments(fn.arguments) };
  }));
  const text = toolCalls.length > 0 && (message.content === null || message.content === undefined || message.content === '') ? '' : message.content;
  if (typeof text !== 'string' || (text.length === 0 && toolCalls.length === 0) || text.length > maxAnswerChars) throw new TransportError('response');
  const usage = asRecord(root.usage);
  return {
    text,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    inputTokens: count(usage.prompt_tokens),
    outputTokens: count(usage.completion_tokens),
    ...cachedOf(usage),
    finishReason: typeof first.finish_reason === 'string' ? first.finish_reason.slice(0, 64) : null,
  };
}

/**
 * * Accumulates the stream of chat completions: `data:` with JSON up to `[DONE]`. Soma delta.content, calls onDelta, reads the use of the last
 * piece and returns the same ChatResult in the no-stream mode. Reply without text, above the limit or cut before the end is invalid
 * response. Tool calls come in pieces (name and arguments per index): accumulate and only see call at the end, with the entire JSON valid. There
 * is never partial call, nor for onDelta (which receives only text).
 */
export function chatStreamSink(onDelta: (text: string) => void): SseSink & { result(): ChatResult } {
  let text = '';
  let done = false;
  let finishReason: string | null = null;
  let usage: Record<string, unknown> = {};
  const pending = new Map<number, { id: string; name: string; args: string }>();
  const sealed = (): ToolInvocation[] => sealToolCalls([...pending.entries()].sort((a, b) => a[0] - b[0]).map(([, part]) => ({ id: part.id, name: part.name, arguments: parseToolArguments(part.args) })));
  return {
    event(data) {
      if (done) return;
      if (data.trim() === '[DONE]') { done = true; return; }
      let chunk: unknown;
      try { chunk = JSON.parse(data); } catch { throw new TransportError('response'); }
      const root = asRecord(chunk);
      if (root.error !== undefined) throw new TransportError('response');
      if (typeof root.usage === 'object' && root.usage !== null) usage = root.usage as Record<string, unknown>;
      const choices = Array.isArray(root.choices) ? root.choices : [];
      const first = (typeof choices[0] === 'object' && choices[0] !== null ? choices[0] : null) as Record<string, unknown> | null;
      if (!first) return;
      if (typeof first.finish_reason === 'string') finishReason = first.finish_reason.slice(0, 64);
      const delta = asRecord(first.delta);
      if (Array.isArray(delta.tool_calls)) {
        for (const item of delta.tool_calls) {
          const part = asRecord(item);
          const fn = asRecord(part.function);
          const index = typeof part.index === 'number' && Number.isSafeInteger(part.index) && part.index >= 0 && part.index < maxToolCalls ? part.index : null;
          if (index === null) throw new TransportError('response');
          const current = pending.get(index) ?? { id: '', name: '', args: '' };
          if (typeof part.id === 'string') current.id = part.id;
          if (typeof fn.name === 'string') current.name += fn.name;
          if (typeof fn.arguments === 'string') current.args += fn.arguments;
          if (current.args.length > maxToolArgumentChars) throw new TransportError('response');
          pending.set(index, current);
        }
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (text.length + delta.content.length > maxAnswerChars) throw new TransportError('response');
        text += delta.content;
        try { onDelta(delta.content); } catch { /* the consumer of deltas does not drop the call */ }
      }
    },
    end() {
      if (!done && finishReason === null) throw new TransportError('response');
      const calls = sealed();
      if (text.length === 0 && calls.length === 0) throw new TransportError('response');
    },
    result: () => {
      const calls = sealed();
      return { text, ...(calls.length > 0 ? { toolCalls: calls } : {}), inputTokens: count(usage.prompt_tokens), outputTokens: count(usage.completion_tokens), ...cachedOf(usage), finishReason };
    },
  };
}

/** Capabilities that the chat completions protocol code meets. The local llama.cpp follows in the JSON protocol of the prompt (no native tools). */
export const chatSupports: Record<'cloud' | 'llama-local', AdapterSupports> = {
  cloud: { tools: true, streaming: true, structuredOutput: true },
  'llama-local': { tools: false, streaming: true, structuredOutput: false },
};

export interface ChatTransportOptions {
  adapter: 'cloud' | 'llama-local';
  egress: EgressPolicy;
  /** Default: System DNS. */
  lookup?: Lookup;
  /** Explicit doorman; no direct fallback. Only cloud transport uses it. */
  proxy?: string;
  /** Time to open connection. Default 10 seconds. */
  connectTimeoutMs?: number;
  /** Extra TLS options (e.g. `ca` from a test server). */
  tls?: ConnectionOptions;
}

export function createChatTransport(options: ChatTransportOptions): ModelTransport {
  const supports = chatSupports[options.adapter];
  return {
    adapter: options.adapter,
    adapterFor: (): AdapterId => options.adapter,
    supports: () => supports,
    // The API Responses is from the cloud; local llama.cpp does not meet the programming programs.
    agentProtocols: () => (options.adapter === 'cloud' ? ['openai-responses'] : []),
    checkEndpoint(endpoint) {
      options.egress.check(endpoint);
    },
    async send(call: ChatCall, hooks: SendHooks): Promise<ChatResult> {
      if (call.raw) {
        if (options.adapter !== 'cloud' || call.raw.protocol !== 'openai-responses') throw new TransportError('response');
        return sendRaw(options, call, call.raw, hooks, '/responses', call.credential ? { authorization: `Bearer ${call.credential}` } : {});
      }
      // Those who do not declare tools never receive tools: the router already removes them, and here is the second barrier.
      if (call.tools && call.tools.length > 0 && !supports.tools) throw new TransportError('response');
      const sink = hooks.onDelta ? chatStreamSink(hooks.onDelta) : undefined;
      const body = await postJson({
        endpoint: call.endpoint,
        path: '/chat/completions',
        egress: options.egress,
        body: chatBody(call, sink !== undefined),
        ...(sink === undefined ? {} : { sse: sink }),
        headers: call.credential ? { authorization: `Bearer ${call.credential}` } : {},
        signal: hooks.signal,
        beforeSend: hooks.beforeSend,
        lookup: options.lookup ?? defaultLookup,
        ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
        ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
        ...(options.tls === undefined ? {} : { tls: options.tls }),
      });
      if (body === streamed && sink) return sink.result();
      const parsed = parseChat(body);
      // Provider who ignored the stream and replied JSON: the whole text becomes a single delta.
      if (hooks.onDelta && parsed.text.length > 0) { try { hooks.onDelta(parsed.text); } catch { /* idem */ } }
      return parsed;
    },
  };
}

/** DAT-177: Input tokens served from the prompt cache (OpenAI: prompt_tokens_details.cached_tokens). Absent when the provider does not inform. */
function cachedOf(usage: Record<string, unknown>): { cachedInputTokens?: number } {
  const n = count(asRecord(usage.prompt_tokens_details).cached_tokens);
  return n === null ? {} : { cachedInputTokens: n };
}
