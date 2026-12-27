// Model transport port. Each adapter (cloud, local llama.cpp) meets this interface; the router never speaks direct HTTP.
// Jev, OpenAI Decisions and Auto Mode DO NOT have transport: there is no code that can reach them, and there is no record by configuration.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** What the adapter states it knows how to do. Unique source: the transport code; `adapters/models/<id>/adapter.json` repeats the same and a test checks out. */
export interface AdapterSupports {
  /** Native calling tool (order tools, structured response calls). Without this Tess uses the JSON protocol in the prompt. */
  tools: boolean;
  streaming: boolean;
  structuredOutput: boolean;
}

/** Neutral format tool; each adapter translates it to its protocol. */
export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema's arguments. */
  parameters: Record<string, unknown>;
}

/** Call tool requested by the template. Only exists whole: partial stream argument never gets here. */
export interface ToolInvocation {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export const maxToolCalls = 16;
export const maxToolArgumentChars = 64_000;
export const toolNamePattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/**
 * * Programming program protocols (Claude Code, Codex). The request and response pass as they came, without translation to
 * ChatMessage: program's reasoning, images, tools, and prompt cache continue to work.
 */
export type AgentProtocol = 'anthropic-messages' | 'openai-responses';

/** Native request already checked and cleaned by caller; the adapter only changes the model name and puts the key. */
export interface RawCall {
  protocol: AgentProtocol;
  body: Record<string, unknown>;
  stream: boolean;
  /** Header anthropic-beta already cleaned. */
  beta?: string;
}

/** What the adapter delivers a native response. */
export interface RawResult {
  /** Reply without stream, as the provider sent it; null when it came in stream. */
  body: Record<string, unknown> | null;
}

export interface ChatCall {
  /** Native request for a programming program: `messages`, `tools` and parameters are ignored. Only the adapter that speaks protocol. */
  raw?: RawCall;
  /** Registered and validated provider base URL, for example https://api.example.com/v1. */
  endpoint: string;
  /** Model name as the provider knows it (Model.providerModelId). */
  model: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
  temperature?: number;
  topP?: number;
  seed?: number;
  /** Provider key (opened from the vault for this call only); null = no credentials. It only goes in the Authorization header. */
  credential: string | null;
  /** Native tools. Only go to adapters with `supports.tools`; the router never sends them to those who do not declare them. */
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'required' | 'none';
}

export interface ChatResult {
  raw?: RawResult;
  /** Only in the native request: the text passed from the reading limit and `text` is incomplete (the exit guardrail refuses). */
  overflow?: boolean;
  /** Empty when the answer is just tool calls. */
  text: string;
  toolCalls?: ToolInvocation[];
  /** Tokens that PROVEDOR reported; null when it did not report ("not measured"). Never estimated here. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** DAT-177: part of the input served from the provider's prompt cache (when informed); absent = not informed. */
  cachedInputTokens?: number | null;
  finishReason: string | null;
}

export interface SendHooks {
  signal: AbortSignal;
  /**
   * * Called after the connection is open and IMEDIATAMENTE before the first byte of the request: reconfigures the authorization. If launched, the
   * connection is closed without sending anything. It is the last barrier (repeal during the wait, destination or model that changed).
   */
  beforeSend(): Promise<void>;
  /**
   * * Present = the answer comes in stream (stream:true) and each piece of text arrives here as soon as the provider sends it. Deltas are
   * ephemeral: callers decide what to do with them. The final result (full text, use) remains that of ChatResult. A glitch here never breaks the call.
   */
  onDelta?(text: string): void;
  /** Only in the native request in stream: each event of the provider, whole and in order. */
  onEvent?(type: string, data: Record<string, unknown>): void;
}

export type TransportFailure = 'destination' | 'network' | 'timeout' | 'aborted' | 'status' | 'response';

/** Transport failure. Message and fields never load header, body, key or prompt: only class and, if any, HTTP status. */
export class TransportError extends Error {
  readonly kind: TransportFailure;
  readonly status: number | null;
  /** Only in the native request rejected by the provider: the text of the error, already written, for the person's own program. Never goes on log or track. */
  readonly providerMessage: string | null;
  constructor(kind: TransportFailure, status: number | null = null, providerMessage: string | null = null) {
    super(status === null ? kind : `${kind}_${status}`);
    this.name = 'TransportError';
    this.kind = kind;
    this.status = status;
    this.providerMessage = providerMessage;
  }
}

export type AdapterId = 'cloud' | 'llama-local' | 'anthropic';

export interface ModelTransport {
  readonly adapter: AdapterId;
  /** Adapter that meets this endpoint (cloud transport chooses protocol by registered destination). */
  adapterFor(endpoint: string): AdapterId;
  /** Adapter capabilities that meets this endpoint. */
  supports(endpoint: string): AdapterSupports;
  /** Native protocols that fate speaks to programming programs; empty (or absent) = does not attend. */
  agentProtocols?(endpoint: string): readonly AgentProtocol[];
  /** Checks the networkless endpoint (provider registration). Launches RouteRefusal('destination_denied'). */
  checkEndpoint(endpoint: string): void;
  send(call: ChatCall, hooks: SendHooks): Promise<ChatResult>;
}
