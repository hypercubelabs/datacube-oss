import {sdkText} from '../strings.ts';
import { createHash } from 'node:crypto';
import type {
  AgentRequest, ConnectorRequest, ConnectorSpec, Conversation, ConversationCancelReceipt, ConversationCancelRequest, ConversationForgetReceipt,
  ConversationForkRequest, ConversationPatch, ConversationStepRequest, ConversationSummary, DeletionCommand, DriftDecisionRequest, IngestionReceipt, Memory,
  MemoryForgetReceipt, MemoryHistory, MemoryPage, MemoryRecallRequest, MemoryRequest, MessageFeedbackRequest, Model, ModelInvocation, ModelRequest, Provider,
  ProviderRequest, ProviderTestRequest, ProviderTestResult, RoutingDecision, RoutingPolicy, RoutingPolicyRequest, RoutingRequest, TessAgentSpec, TessAgentVersion,
  TessAssistantResponse, TessAutomationDescribeRequest, TessCatalogAskRequest, TessCatalogDescribeRequest, TessConversationRequest, TessDashboardWidgetRequest,
  TessDefaultAgent, TessDocument, TessDocumentRequest, TessInvocation, TessInvocationReceipt, TessNotebookGenerateRequest, TessSqlExplainRequest, TessSqlFixRequest, TessSqlGenerateRequest,
} from '../generated/types.ts';
import { ConfigError } from '../errors.ts';
import { Waiter } from '../waiter.ts';
import type { ListOptions } from '../pagination.ts';
import { Service, seg } from './base.ts';
import type { WriteOptions } from './base.ts';

type IdempotencyOption = { idempotencyKey?: string | undefined };

export interface WatchInvocationOptions {
  /** seq of the last event already received (Last-Event-ID); the stream continues on the following. */
  lastEventId?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Faults followed before giving up (default 3). */
  maxReconnects?: number | undefined;
  baseDelayMs?: number | undefined;
  maxDelayMs?: number | undefined;
}
/** `id` (seq) only in durable events; `delta`, `snapshot`, `reset`, `end` and `revoked` do not. */
export interface InvocationStreamEvent { event: string; id?: number; data: unknown }
const INVOCATION_STOPPED: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled', 'effect_uncertain', 'awaiting_approval']);

/**
 * * `w.modelProviders`, `w.models` and `w.routingPolicies`: the IA model router (keyed providers in the vault, models
 * and routing policies). Each change records a new If-Match revision of the current one.
 */
export class ModelProvidersService extends Service {
  async create(body: ProviderRequest, options: IdempotencyOption = {}): Promise<Provider> {
    return this.call<Provider>('POST', '/v1/providers', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<Provider> {
    return this.call<Provider>('GET', `/v1/providers/${seg(id)}`);
  }

  async update(id: string, body: ProviderRequest, options: WriteOptions = {}): Promise<Provider> {
    return this.guarded<Provider>('POST', `/v1/providers/${seg(id)}/revisions`, `/v1/providers/${seg(id)}`, { ...options, body });
  }

  /** Test the connection to the provider (do not record). */
  async test(id: string, body: ProviderTestRequest): Promise<ProviderTestResult> {
    return this.call<ProviderTestResult>('POST', `/v1/providers/${seg(id)}/test`, { body });
  }
}

export class ModelsService extends Service {
  async create(body: ModelRequest, options: IdempotencyOption = {}): Promise<Model> {
    return this.call<Model>('POST', '/v1/models', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<Model> {
    return this.call<Model>('GET', `/v1/models/${seg(id)}`);
  }

  async createVersion(id: string, body: ModelRequest, options: WriteOptions = {}): Promise<Model> {
    return this.guarded<Model>('POST', `/v1/models/${seg(id)}/versions`, `/v1/models/${seg(id)}`, { ...options, body });
  }

  async getInvocation(id: string): Promise<ModelInvocation> {
    return this.call<ModelInvocation>('GET', `/v1/model-invocations/${seg(id)}`);
  }
}

export class RoutingPoliciesService extends Service {
  async create(body: RoutingPolicyRequest, options: IdempotencyOption = {}): Promise<RoutingPolicy> {
    return this.call<RoutingPolicy>('POST', '/v1/routing-policies', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<RoutingPolicy> {
    return this.call<RoutingPolicy>('GET', `/v1/routing-policies/${seg(id)}`);
  }

  async createVersion(id: string, body: RoutingPolicyRequest, options: WriteOptions = {}): Promise<RoutingPolicy> {
    return this.guarded<RoutingPolicy>('POST', `/v1/routing-policies/${seg(id)}/versions`, `/v1/routing-policies/${seg(id)}`, { ...options, body });
  }

  /** Which model would meet the request without calling him. */
  async decide(body: RoutingRequest): Promise<RoutingDecision> {
    return this.call<RoutingDecision>('POST', '/v1/routing-decisions', { body });
  }
}

/** `w.memories`: Tess memories (persons, project, workspace or object). Approving and rejecting stay on screen. */
export class MemoriesService extends Service {
  async list(filter: { scope?: string | undefined; state?: string | undefined; binding?: string | undefined; limit?: number | undefined } = {}): Promise<MemoryPage> {
    return this.call<MemoryPage>('GET', '/v1/memories', { query: filter });
  }

  async get(id: string): Promise<Memory> {
    return this.call<Memory>('GET', `/v1/memories/${seg(id)}`);
  }

  async history(id: string): Promise<MemoryHistory> {
    return this.call<MemoryHistory>('GET', `/v1/memories/${seg(id)}/history`);
  }

  async create(body: MemoryRequest, options: IdempotencyOption = {}): Promise<Memory> {
    return this.call<Memory>('POST', '/v1/memories', { body, idempotencyKey: options.idempotencyKey });
  }

  /** Memories relevant to a context (reading). */
  async recall(body: MemoryRecallRequest): Promise<MemoryPage> {
    return this.call<MemoryPage>('POST', '/v1/memories:recall', { body });
  }

  async forget(id: string, body: DeletionCommand, options: WriteOptions = {}): Promise<MemoryForgetReceipt> {
    return this.guarded<MemoryForgetReceipt>('POST', `/v1/memories/${seg(id)}/forget`, `/v1/memories/${seg(id)}`, { ...options, body });
  }
}

/** `w.tess`: registered agents, knowledge documents, invocations and the standard Tess agent. */
export class TessService extends Service {
  async defaultAgent(): Promise<TessDefaultAgent> {
    return this.call<TessDefaultAgent>('GET', '/v1/tess/agent');
  }

  async registerAgent(body: TessAgentSpec, options: IdempotencyOption = {}): Promise<TessAgentVersion> {
    return this.call<TessAgentVersion>('POST', '/v1/agents', { body, idempotencyKey: options.idempotencyKey });
  }

  /** The body needs to repeat the agent's `id`. */
  async updateAgent(id: string, body: TessAgentSpec, options: WriteOptions = {}): Promise<TessAgentVersion> {
    return this.guarded<TessAgentVersion>('POST', `/v1/agents/${seg(id)}/versions`, `/v1/agents/${seg(id)}`, { ...options, body });
  }

  async getAgent(id: string, options: { version?: string | undefined } = {}): Promise<TessAgentVersion> {
    return this.call<TessAgentVersion>('GET', `/v1/agents/${seg(id)}`, { query: { version: options.version } });
  }

  /** Calls for an agent; If-Match is the agent's version. The answer is the durable receipt (202); follow by getInvocation. */
  async invoke(id: string, body: AgentRequest, options: WriteOptions = {}): Promise<TessInvocation | TessInvocationReceipt> {
    return this.guarded<TessInvocation | TessInvocationReceipt>('POST', `/v1/agents/${seg(id)}/invocations`, `/v1/agents/${seg(id)}`, { ...options, body });
  }

  /** Durable invocation receipt in any state; `result` only exists when there is response. */
  async getInvocation(id: string): Promise<TessInvocationReceipt> {
    return this.call<TessInvocationReceipt>('GET', `/v1/agent-invocations/${seg(id)}`);
  }

  /**
   * * Real-time invocation events (GET /v1/agent-invocations/{id}/events). Each durable event comes once, in order of seq (`id` =
   * seq); `delta`/`snapshot`/`reset` are the live text without id. Reconects alone from the last sec (Last-Event-ID), discarding repeated, and
   * ends in `end`. After `maxReconnects` failures then, launches the last error: the caller returns to polling (`getInvocation`).
   */
  async *watchInvocation(id: string, options: WatchInvocationOptions = {}): AsyncGenerator<InvocationStreamEvent> {
    const maxReconnects = options.maxReconnects ?? 3;
    let last = options.lastEventId === undefined ? 0 : Number(options.lastEventId);
    if (!Number.isSafeInteger(last) || last < 0) throw new ConfigError(sdkText.invalidLastEventId);
    let failures = 0;
    for (;;) {
      options.signal?.throwIfAborted();
      let progressed = false;
      try {
        for await (const item of this.client.events({ path: `/v1/agent-invocations/${seg(id)}/events`, lastEventId: last > 0 ? String(last) : undefined, signal: options.signal })) {
          progressed = true;
          const kind = item.event ?? 'message';
          if (kind === 'end' || kind === 'revoked') { yield { event: kind, data: item.data }; return; }
          if (kind === 'error') throw new Error('events_error');
          if (item.id === undefined) { yield { event: kind, data: item.data }; continue; }
          const seq = Number(item.id);
          if (!Number.isSafeInteger(seq) || seq <= last) continue;
          last = seq;
          yield { event: kind, id: seq, data: item.data };
        }
        failures = progressed ? 0 : failures + 1;
      } catch (error) {
        if (options.signal?.aborted) throw error;
        // Server refusal (401, 403, 404) does not improve with another attempt; network failure or stream cut, yes.
        if (error instanceof Error && 'status' in error && typeof (error as { status?: unknown }).status === 'number') throw error;
        failures = progressed ? 1 : failures + 1;
        if (failures > maxReconnects) throw error;
      }
      if (failures > maxReconnects) throw new Error('events_unavailable');
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(options.maxDelayMs ?? 5000, (options.baseDelayMs ?? 250) * 2 ** Math.max(0, failures - 1))));
    }
  }

  /**
   * * Expects the invocation to stop (succeeded, failed, cancelled, effect_uncertain or awaiting_approval) using events: each durable event wakes up a
   * reading of the receipt. If the stream fails, it falls to the Waiter's reserve polling, on the same durable state.
   */
  invocationWaiter(receipt: TessInvocationReceipt): Waiter<TessInvocationReceipt> {
    const id = receipt.ref.id;
    let events: AsyncGenerator<InvocationStreamEvent> | null = null, broken = false, cursor = 0;
    const poll = async (): Promise<TessInvocationReceipt> => {
      if (!broken) {
        try {
          events ??= this.watchInvocation(id, { lastEventId: cursor > 0 ? String(cursor) : undefined });
          // Only durable events wake up reading; live text is ignored here.
          for (;;) {
            const next = await events.next();
            if (next.done || next.value.event === 'end') { events = null; break; }
            if (next.value.id !== undefined) { cursor = next.value.id; break; }
          }
        } catch { broken = true; events = null; }
      }
      return this.getInvocation(id);
    };
    return new Waiter<TessInvocationReceipt>({
      initial: receipt, poll, isTerminal: r => INVOCATION_STOPPED.has(r.state),
      sleep: ms => (broken || events === null ? new Promise<void>(resolve => setTimeout(resolve, ms)) : Promise.resolve()),
    });
  }

  async createDocument(body: TessDocumentRequest, options: IdempotencyOption = {}): Promise<TessDocument> {
    return this.call<TessDocument>('POST', '/v1/tess-documents', { body, idempotencyKey: options.idempotencyKey });
  }

  async updateDocument(id: string, body: TessDocumentRequest, options: WriteOptions = {}): Promise<TessDocument> {
    return this.guarded<TessDocument>('POST', `/v1/tess-documents/${seg(id)}/versions`, `/v1/tess-documents/${seg(id)}`, { ...options, body });
  }

  async getDocument(id: string, options: { version?: string | undefined } = {}): Promise<TessDocument> {
    return this.call<TessDocument>('GET', `/v1/tess-documents/${seg(id)}`, { query: { version: options.version } });
  }
}

/** `w.conversations`: Tess conversations (the product panel). Every change uses the current review of the conversation as If-Match. */
export class ConversationsService extends Service {
  list(options: ListOptions & { q?: string | undefined } = {}): AsyncGenerator<ConversationSummary, void, undefined> {
    return this.paged<ConversationSummary>('/v1/conversations', options, { q: options.q });
  }

  async create(body: TessConversationRequest, options: IdempotencyOption = {}): Promise<Conversation> {
    return this.call<Conversation>('POST', '/v1/conversations', { body, idempotencyKey: options.idempotencyKey });
  }

  async get(id: string): Promise<Conversation> {
    return this.call<Conversation>('GET', `/v1/conversations/${seg(id)}`);
  }

  /** Rename, fix or file. */
  async update(id: string, body: ConversationPatch, options: WriteOptions = {}): Promise<Conversation> {
    return this.guarded<Conversation>('PATCH', `/v1/conversations/${seg(id)}`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }

  async forget(id: string, body: DeletionCommand, options: WriteOptions = {}): Promise<ConversationForgetReceipt> {
    return this.guarded<ConversationForgetReceipt>('POST', `/v1/conversations/${seg(id)}/forget`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }

  async fork(id: string, body: ConversationForkRequest, options: WriteOptions = {}): Promise<Conversation> {
    return this.guarded<Conversation>('POST', `/v1/conversations/${seg(id)}/fork`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }

  async cancel(id: string, body: ConversationCancelRequest, options: WriteOptions = {}): Promise<ConversationCancelReceipt> {
    return this.guarded<ConversationCancelReceipt>('POST', `/v1/conversations/${seg(id)}/cancel`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }

  /** Approves or rejects a step that Tess proposed. */
  async decideStep(id: string, stepId: string, decision: 'approve' | 'reject', body: ConversationStepRequest, options: WriteOptions = {}): Promise<Conversation> {
    if (decision !== 'approve' && decision !== 'reject') throw new ConfigError(`${sdkText.invalidDecision}${String(decision)}${sdkText.useApproveOrReject}`);
    return this.guarded<Conversation>('POST', `/v1/conversations/${seg(id)}/steps/${seg(stepId)}/${decision}`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }

  async feedback(id: string, messageId: string, body: MessageFeedbackRequest, options: WriteOptions = {}): Promise<Conversation> {
    return this.guarded<Conversation>('PUT', `/v1/conversations/${seg(id)}/messages/${seg(messageId)}/feedback`, `/v1/conversations/${seg(id)}`, { ...options, body });
  }
}

/** `w.tessAssistant`: Tess specific aids (generate, explain and fix SQL, generate notebook, describe catalog, widget and automation). */
export class TessAssistantService extends Service {
  #ask<B>(path: string, body: B, options: IdempotencyOption): Promise<TessAssistantResponse> {
    return this.call<TessAssistantResponse>('POST', path, { body, idempotencyKey: options.idempotencyKey });
  }

  generateSql(body: TessSqlGenerateRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/sql/generate', body, options);
  }

  explainSql(body: TessSqlExplainRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/sql/explain', body, options);
  }

  fixSql(body: TessSqlFixRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/sql/fix', body, options);
  }

  generateNotebook(body: TessNotebookGenerateRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/notebook/generate', body, options);
  }

  describeCatalog(body: TessCatalogDescribeRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/catalog/describe', body, options);
  }

  askCatalog(body: TessCatalogAskRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/catalog/ask', body, options);
  }

  dashboardWidget(body: TessDashboardWidgetRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/dashboard/widget', body, options);
  }

  describeAutomation(body: TessAutomationDescribeRequest, options: IdempotencyOption = {}): Promise<TessAssistantResponse> {
    return this.#ask('/v1/tess/automation/describe', body, options);
  }

  /** The parts of a response (the text comes in by parts while Tess writes). */
  async getResponse(id: string, options: { cursor?: string | undefined; limit?: number | undefined } = {}): Promise<TessAssistantResponse[]> {
    return (await this.call<{ items: TessAssistantResponse[] }>('GET', `/v1/tess/assistant-responses/${seg(id)}`, { query: { cursor: options.cursor, limit: options.limit } })).items;
  }
}

/** `w.connectors` and `w.ingestions`: sending files (CSV, Parquet, ...) to turn table, with schema change decision. */
export class ConnectorsService extends Service {
  async create(body: ConnectorRequest, options: IdempotencyOption = {}): Promise<ConnectorSpec> {
    return this.call<ConnectorSpec>('POST', '/v1/connectors', { body, idempotencyKey: options.idempotencyKey });
  }

  list(options?: ListOptions): AsyncGenerator<ConnectorSpec, void, undefined> {
    return this.paged<ConnectorSpec>('/v1/connectors', options);
  }

  async get(id: string): Promise<ConnectorSpec> {
    return this.call<ConnectorSpec>('GET', `/v1/connectors/${seg(id)}`);
  }
}

export class IngestionsService extends Service {
  /** Send the entire file at once, with SHA-256 to the server to check. */
  async upload(connectorId: string, name: string, bytes: Uint8Array, options: IdempotencyOption = {}): Promise<IngestionReceipt> {
    const sha = createHash('sha256').update(bytes).digest('hex');
    return (await this.client.request<IngestionReceipt>({
      method: 'POST', path: '/v1/ingestions', query: { connector: connectorId, name }, rawBody: bytes, headers: { 'X-Content-SHA256': sha }, idempotencyKey: options.idempotencyKey,
    })).data;
  }

  list(options: ListOptions & { connector?: string | undefined } = {}): AsyncGenerator<IngestionReceipt, void, undefined> {
    return this.paged<IngestionReceipt>('/v1/ingestions', options, { connector: options.connector });
  }

  async get(id: string): Promise<IngestionReceipt> {
    return this.call<IngestionReceipt>('GET', `/v1/ingestions/${seg(id)}`);
  }

  /** What to do when the file schema changed: `evolve`, `new_version` or `reject`. */
  async decideDrift(id: string, decision: DriftDecisionRequest['decision'], options: WriteOptions = {}): Promise<IngestionReceipt> {
    return this.guarded<IngestionReceipt>('POST', `/v1/ingestions/${seg(id)}/drift-decision`, `/v1/ingestions/${seg(id)}`, { ...options, body: { decision } });
  }
}
