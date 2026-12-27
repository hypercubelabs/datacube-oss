// Native request for programming programs (Claude Code by Messages API, Codex by API Responses). Body goes back and forth as it came:
// here only the model name enters the provider, key and limits. The answer is read to measure the use and join the text that the guards
// and the Inference table evaluate; nothing is rewritten.
import type { ConnectionOptions } from 'node:tls';
import { redactContent } from '@datacube/telemetry';
import type { EgressPolicy } from './egress.ts';
import { defaultLookup, postJson, streamed } from './http.ts';
import type { Lookup, SseSink } from './http.ts';
import { TransportError } from './transport.ts';
import type { AgentProtocol, ChatCall, ChatResult, RawCall, SendHooks } from './transport.ts';

/** Text joined from answer to guardrails and record. Above that `overflow` gets turned on and the exit guardrail closes. */
export const maxCollectedChars = 1_000_000;
const maxResponseBytes = 16 * 1024 * 1024;
const maxEventChars = 16 * 1024 * 1024;
const maxStreamBytes = 64 * 1024 * 1024;
/** The model can think for minutes without texting; the provider sends ping in the meantime. */
const idleTimeoutMs = 300_000;
/** Refusals of the request itself: the provider text explains what to change (full window, field not accepted) and returns to those who asked. */
export const rejectedStatuses: readonly number[] = [400, 404, 405, 413, 422];
const maxProviderMessage = 2000;

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}) as Json;
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Could not close temporary folder: %s */
export function providerMessage(body: string): string | null {
  const message = asRecord(asRecord(JSON.parse(body)).error).message;
  return typeof message === 'string' && message.length > 0 ? redactContent(message.slice(0, maxProviderMessage)) : null;
}

export interface Collected { text: string; overflow: boolean }

class Collector {
  readonly #parts: string[] = [];
  #size = 0;
  overflow = false;
  add(text: unknown): void {
    if (typeof text !== 'string' || text === '' || this.overflow) return;
    this.#size += text.length;
    if (this.#size > maxCollectedChars) { this.overflow = true; return; }
    this.#parts.push(text);
  }
  get text(): string { return this.#parts.join(''); }
}

const opaque = new Set(['id', 'type', 'status', 'call_id', 'role', 'encrypted_content', 'signature', 'namespace', 'data', 'phase']);
/** All text from a response item, minus identifiers and encrypted content. */
function itemText(value: unknown, add: (text: string) => void): void {
  if (typeof value === 'string') { add(`${value}\n`); return; }
  if (Array.isArray(value)) { for (const entry of value) itemText(entry, add); return; }
  if (typeof value === 'object' && value !== null) for (const [key, entry] of Object.entries(value)) if (!opaque.has(key)) itemText(entry, add);
}

interface Tokens { inputTokens: number | null; outputTokens: number | null; cachedInputTokens?: number }

/** Messages API tells aside what went to the cache and what came from it: the receipt entry is the sum. */
function anthropicTokens(usage: Json, before: Tokens): Tokens {
  const fresh = count(usage.input_tokens);
  const created = count(usage.cache_creation_input_tokens) ?? 0;
  const read = count(usage.cache_read_input_tokens);
  return {
    inputTokens: fresh === null ? before.inputTokens : fresh + created + (read ?? 0),
    outputTokens: count(usage.output_tokens) ?? before.outputTokens,
    ...(fresh === null ? (before.cachedInputTokens === undefined ? {} : { cachedInputTokens: before.cachedInputTokens }) : read === null ? {} : { cachedInputTokens: read }),
  };
}

function responsesTokens(usage: Json): Tokens {
  const cached = count(asRecord(usage.input_tokens_details).cached_tokens);
  return { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens), ...(cached === null ? {} : { cachedInputTokens: cached }) };
}

const unmeasured: Tokens = { inputTokens: null, outputTokens: null };

/** Read the native stream: it checks that each event is JSON with `type`, delivery in order and only accepts the answer that has come to an end. */
export function rawStreamSink(protocol: AgentProtocol, onEvent: (type: string, data: Json) => void): SseSink & { result(): ChatResult } {
  const collected = new Collector();
  let tokens: Tokens = unmeasured;
  let finishReason: string | null = null;
  let ended = false;
  let delivered = false;
  const deliver = (type: string, data: Json): void => { delivered = true; onEvent(type, data); };
  const anthropic = (type: string, data: Json): void => {
    if (type === 'message_start') tokens = anthropicTokens(asRecord(asRecord(data.message).usage), tokens);
    else if (type === 'content_block_start') { const block = asRecord(data.content_block); collected.add('\n'); if (typeof block.name === 'string') collected.add(`${block.name} `); collected.add(block.text); }
    else if (type === 'content_block_delta') { const delta = asRecord(data.delta); collected.add(delta.text); collected.add(delta.thinking); collected.add(delta.partial_json); }
    else if (type === 'message_delta') {
      const reason = asRecord(data.delta).stop_reason;
      if (typeof reason === 'string') finishReason = reason.slice(0, 64);
      tokens = anthropicTokens(asRecord(data.usage), tokens);
    } else if (type === 'message_stop') ended = true;
  };
  const responses = (type: string, data: Json): void => {
    if (type === 'response.output_item.done') itemText(data.item, text => collected.add(text));
    else if (type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed') {
      const response = asRecord(data.response);
      tokens = responsesTokens(asRecord(response.usage));
      finishReason = typeof response.status === 'string' ? response.status.slice(0, 64) : null;
      ended = true;
    }
  };
  return {
    idleTimeoutMs, maxEventChars, maxTotalBytes: maxStreamBytes,
    event(raw) {
      if (ended) return;
      if (raw.trim() === '[DONE]') return;
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw new TransportError('response'); }
      const data = asRecord(parsed);
      const type = data.type;
      if (typeof type !== 'string' || !/^[A-Za-z0-9_.-]{1,96}$/.test(type)) throw new TransportError('response');
      if (type === 'error' || type === 'response.failed') {
        // Before any event another candidate can still respond; after that the provider error goes to the program.
        if (delivered) deliver(type, data);
        throw new TransportError('response');
      }
      if (protocol === 'anthropic-messages') anthropic(type, data); else responses(type, data);
      deliver(type, data);
    },
    end() { if (!ended) throw new TransportError('response'); },
    result: () => ({ text: collected.text, raw: { body: null }, ...tokens, finishReason, ...(collected.overflow ? { overflow: true } : {}) }),
  };
}

/** No stream response. */
export function parseRaw(protocol: AgentProtocol, value: unknown): ChatResult {
  const body = asRecord(value);
  const collected = new Collector();
  itemText(protocol === 'anthropic-messages' ? body.content : body.output, text => collected.add(text));
  if (!Array.isArray(protocol === 'anthropic-messages' ? body.content : body.output)) throw new TransportError('response');
  const usage = asRecord(body.usage);
  const reason = protocol === 'anthropic-messages' ? body.stop_reason : body.status;
  return {
    text: collected.text, raw: { body }, ...(protocol === 'anthropic-messages' ? anthropicTokens(usage, unmeasured) : responsesTokens(usage)),
    finishReason: typeof reason === 'string' ? reason.slice(0, 64) : null, ...(collected.overflow ? { overflow: true } : {}),
  };
}

export interface RawTransportOptions { egress: EgressPolicy; lookup?: Lookup; proxy?: string; connectTimeoutMs?: number; tls?: ConnectionOptions }

export async function sendRaw(options: RawTransportOptions, call: ChatCall, raw: RawCall, hooks: SendHooks, path: string, headers: Record<string, string>): Promise<ChatResult> {
  const sink = raw.stream ? rawStreamSink(raw.protocol, (type, data) => hooks.onEvent?.(type, data)) : undefined;
  const body = await postJson({
    endpoint: call.endpoint, path, egress: options.egress, headers,
    body: JSON.stringify({ ...raw.body, model: call.model, stream: raw.stream }),
    ...(sink === undefined ? {} : { sse: sink }),
    maxResponseBytes, rejectedStatuses, onRejected: providerMessage,
    signal: hooks.signal, beforeSend: hooks.beforeSend, lookup: options.lookup ?? defaultLookup,
    ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
    ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
    ...(options.tls === undefined ? {} : { tls: options.tls }),
  });
  if (body === streamed && sink) return sink.result();
  // Request in stream answered in JSON: the program expects events, so there is no way to deliver.
  if (sink) throw new TransportError('response');
  return parseRaw(raw.protocol, body);
}
