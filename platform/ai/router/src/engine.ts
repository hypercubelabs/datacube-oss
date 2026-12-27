// Orchestration of decision and call with fallback. No database and no network of its own: everything passes through two doors.
//   StateSource gives a FRESCO portrait of the state and authorization (in production, a short transaction with identity and policy
//                 reconfered; in the tests, a state in memory). Each portrait is read again before each candidate, each
//                 fallback, immediately before the first byte and after waiting: revocation at any point invalidates the choice.
//   ModelTransport (transport.ts) speaks to the provider; only calls `beforeSend` with open connection and no byte sent.
// Adapted from `invoke` of the F0 (spikes/routing/router.mjs) test. Outside what the proof had: Jev, OpenAI Decisions and the automatic have
// no transport here; a state that declares them falls under the rules (rules.ts).
import { performance } from 'node:perf_hooks';
import { uid } from '@datacube/contracts-ts';
import type { Model, Provider, ResourceRef, RoutingDecision } from '@datacube/contracts-ts';
import { RouteRefusal } from './errors.ts';
import { gatewayOf, guardrailsOff, guardsInput, guardsOutput } from './gateway-config.ts';
import type { ResolvedGuardrails } from './gateway-config.ts';
import { guardInput, guardOutput, maskToolCalls } from './guardrails.ts';
import type { ClassifyPort, GuardEvent } from './guardrails.ts';
import type { Limiter } from './limiter.ts';
import { scaledCost, usd } from './money.ts';
import { sameRef } from './refs.ts';
import { candidates, choose, validateRequest } from './rules.ts';
import type { Choice, ProviderKind, RouteRequest, RouterState } from './rules.ts';
import { rejectedStatuses } from './raw.ts';
import { TransportError } from './transport.ts';
import type { AgentProtocol, ChatMessage, ChatResult, ModelTransport, ToolDefinition, ToolInvocation } from './transport.ts';

export interface AttemptRecord {
  model: ResourceRef;
  provider: ResourceRef;
  state: 'succeeded' | 'failed' | 'timeout';
  /** Measured by the router clock, from the beginning of the attempt to the end (response or failure). */
  latencyMillis: number;
  /** Failure class (`network`, `status_503`, `timeout`...). Never body, header or provider text. */
  failure: string | null;
}

export interface Usage {
  /** Tokens the provider informed; null = not measured. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Model price times informed tokens; null with `not_measured` when the provider did not inform. */
  costUsd: string | null;
  costKind: 'observed' | 'not_measured';
  /** DAT-177: input tokens the provider served on the prompt cache; omitted when not informed. */
  cachedInputTokens?: number;
}

export const notMeasured: Usage = { inputTokens: null, outputTokens: null, costUsd: null, costKind: 'not_measured' };

export interface AuditEntry {
  operation: string;
  decision: 'allowed' | 'denied';
  payload: unknown;
}

export interface Scope {
  state: RouterState;
  /** Opens the provider key (null = provider without credentials). Launches RouteRefusal('secret_unavailable'). Only goes within this reading. */
  credential(provider: Provider): Promise<string | null>;
  /** Does the review of the provider's credentials' secret exist and not revoked? Without deciphering. Checked on the gate and after waiting. */
  credentialLive(provider: Provider): Promise<boolean>;
  /** Save the call (1st time) or the next candidate's choice. No byte has been sent. */
  accepted(entry: { invocationId: string; first: boolean; decision: RoutingDecision; model: Model; provider: Provider }): Promise<void>;
  /** Early registration: attempt will come out AGORA (`running` state). In the same transaction as last conference. */
  sending(entry: { invocationId: string; model: Model; provider: Provider; previous: AttemptRecord[] }): Promise<void>;
  audit(entry: AuditEntry): Promise<void>;
  /** AI Gateway (SRV-07) rate limit counter; without it the configured limits are not applied (only states in memory without counting). */
  limiter?: Limiter;
  /** Who called (subjectId): limit key per user. */
  subject?: string;
}

/** Request and response of a bem-sucedida call, for the Endpoint's Inference table (SRV-06). Recorders cut the size and take secrets. */
export interface InferenceEntry { invocationId: string; endpoint: string; model: ResourceRef; messages: ChatMessage[]; answer: string; usage: Usage; latencyMillis: number }

export interface FinishEntry {
  invocationId: string;
  state: 'succeeded' | 'failed' | 'running';
  attempts: AttemptRecord[];
  usage: Usage;
  answer: string | null;
  failures: string[];
  /** The answer came, but the authorization fell during the wait: the answer is discarded, the use is recorded. */
  withheld: boolean;
  /** Code of refusal that terminated the invocation (policy_unavailable, policy_changed, no_allowed_candidate, attempts_exhausted...); null if not refused. */
  refusal: string | null;
}

export interface StateSource {
  /** Execute `fn` with a fresh portrait. What `fn` record (auditory, record) confirms together if `fn` returns. */
  read<T>(fn: (scope: Scope) => Promise<T>): Promise<T>;
  /** Close the invocation. It depends on the identity: what was sent must be registered even if the authorization has fallen. */
  finish(entry: FinishEntry): Promise<void>;
  /** Saves pedido/resposta in the Endpoint Inference table. Optional; fails here never drop the call. */
  inference?(entry: InferenceEntry): Promise<void>;
}

export interface EngineOptions {
  /** Transport by type of provider. Type without transport = provider is not candidate. */
  transports: Partial<Record<ProviderKind, ModelTransport>>;
  /** Invocation attempts (1-8). Pattern 3. */
  maxAttempts?: number;
  /** Limit of each attempt, in ms. Standard 60 s. */
  attemptTimeoutMs?: number;
  clock?: () => number;
  /** Wall clock (ms since the time) of the windows of the rate limits. Standard Date.now. */
  wallClock?: () => number;
  /** Operation events: only labels and numbers, never input values. */
  log?: (event: string, fields: Record<string, string | number | null>) => void;
}

/**
 * * Native tools offered to the call. Only valid if the ESCOLHIDO model adapter declares supports.tools: in this case the router changes the
 * first system prompt by system (which does not describe the JSON protocol of tools) and sends tools. Otherwise the call follows with
 * messages as they are (JSON protocol in the prompt). The decision is by attempt: a fallback for local model returns to JSON.
 */
export interface NativeTools {
  tools: ToolDefinition[];
  toolChoice?: 'auto' | 'required' | 'none';
  system: string;
}

export interface EngineCall {
  native?: NativeTools;
  route: RouteRequest;
  messages: ChatMessage[];
  maxOutputTokens: number;
  temperature?: number;
  topP?: number;
  seed?: number;
  /** Agent Budget.maxCalls: limit of attempts of this invocation. */
  maxCalls?: number;
  /** Budget.timeoutSeconds: full summons time. */
  timeoutSeconds?: number;
}

export interface InvokeOutcome {
  invocationId: string;
  decision: RoutingDecision;
  provider: Provider;
  model: Model;
  text: string;
  /** Calls of native tool, already whole. Absent = JSON protocol (or final response in text). */
  toolCalls?: ToolInvocation[];
  /** A tentativa que respondeu usou tool calling nativo? */
  native: boolean;
  attempts: AttemptRecord[];
  usage: Usage;
}

type Refused = { refusal: RouteRefusal };

export function usageOf(model: Model, result: { inputTokens: number | null; outputTokens: number | null; cachedInputTokens?: number | null }): Usage {
  const cached = typeof result.cachedInputTokens === 'number' && result.cachedInputTokens >= 0 ? { cachedInputTokens: result.cachedInputTokens } : {};
  if (model.price.inputPerMillion === null || result.inputTokens === null || result.outputTokens === null) return { inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: null, costKind: 'not_measured', ...cached };
  return { inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: usd(scaledCost(model.price, result.inputTokens, result.outputTokens)), costKind: 'observed', ...cached };
}

/** Is the choice still valid with the state of now? Model, provider, destination, accreditation and version of the policy equal, and still candidate. */
export function stillValid(state: RouterState, route: RouteRequest, excluded: readonly string[], choice: Choice, available: ReadonlySet<ProviderKind>): void {
  const current = candidates(state, route, excluded, available);
  const model = current.find(m => sameRef(m.ref, choice.selected.ref));
  const provider = state.providers.find(p => sameRef(p.ref, choice.selected.provider));
  if (!model || !provider
      || state.policy.ref.version !== choice.decision.policyVersion
      || model.providerModelId !== choice.selected.providerModelId
      || provider.endpoint !== choice.provider.endpoint
      || provider.revision !== choice.provider.revision
      || JSON.stringify(provider.credential) !== JSON.stringify(choice.provider.credential)) throw new RouteRefusal('policy_changed');
}

/** The receipt of a native application does not keep the answer (code and files of the person): the text only exists in the Inference table if connected. */
export const rawAnswer = '[not stored]';

const clip = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

/**
 * * Native request for a programming program (coding-agents.ts). `messages` of the call is the text view that the guardrails read; the body that
 * goes to the provider leaves `render`, with the text that the guards returned in the same place.
 */
export interface RawExchange {
  protocol: AgentProtocol;
  stream: boolean;
  beta?: string;
  render(messages: readonly ChatMessage[]): Record<string, unknown>;
  /** Stream events, in order. With exit guardrail only arrive after the entire response checked. */
  onEvent(type: string, data: Record<string, unknown>): void;
  /** No stream response, check. */
  onBody(body: Record<string, unknown>): void;
}

/** Messages that Inference table guard a native request: the last one, because the request repeats the entire conversation. */
const rawLogged = (messages: readonly ChatMessage[]): ChatMessage[] => messages.slice(-10).map(m => ({ role: m.role, content: m.content.slice(-4000) }));

/** Execution options for an invocation. With `onDelta`, the transport asks for the stream response and delivers the text as it arrives (ephemeral). */
export interface InvokeExecution {
  /** Only the programming program channel; it never comes from a public DTO. */
  raw?: RawExchange;
  /** Digest keyed from the documentary channel; internal, never received from public DTO. */
  promptDigest?:string;
  /** Stable internal correlation of Playground requests; never comes from a public DTO. */
  invocationId?: string;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
  /** Called before every model attempt (the first and fallback): the previous deltas are no longer worth. */
  onAttemptStart?: () => void;
  /** AI Guardrails: Call the gateway security classifier model. Without it, an endpoint with safety filtering refusal (fail-closed). */
  classify?: ClassifyPort;
  /** Call from the classifier itself: without guardrails (avoids recursion) and without Inference table (the evaluated text is from the origin endpoint). */
  internal?: boolean;
}

/** Each block or mask becomes an invocation audit record: side, type and action, never content. Failed to save does not change decision. */
async function recordGuard(source: StateSource, invocationId: string, events: GuardEvent[]): Promise<void> {
  if (events.length === 0) return;
  await source.read(async scope => {
    for (const event of events) await scope.audit({ operation: 'model.guardrail', decision: event.action === 'blocked' ? 'denied' : 'allowed', payload: { invocationId, side: event.side, kind: event.kind, action: event.action, ...(event.types ? { types: event.types.join(',') } : {}) } });
  }).catch(() => {});
}

export function createEngine(options: EngineOptions) {
  const clock = options.clock ?? (() => performance.now());
  const maxAttempts = clip(Math.trunc(options.maxAttempts ?? 3), 1, 8);
  const attemptTimeoutMs = clip(Math.trunc(options.attemptTimeoutMs ?? 60_000), 1, 600_000);
  const available = new Set<ProviderKind>((Object.keys(options.transports) as ProviderKind[]).filter(kind => options.transports[kind] !== undefined));
  const log = options.log ?? (() => {});
  const wall = options.wallClock ?? (() => Date.now());

  /** The choice still holds true with the state of now, and the review of the secrecy of the credentials remains alive? */
  async function confirm(scope: Scope, route: RouteRequest, excluded: readonly string[], choice: Choice): Promise<void> {
    stillValid(scope.state, route, excluded, choice, available);
    if (choice.provider.credential && !(await scope.credentialLive(choice.provider))) throw new RouteRefusal('policy_changed', 'secret');
  }

  const denial = (error: RouteRefusal): AuditEntry => ({ operation: 'model.route', decision: 'denied', payload: { reason: error.code } });

  /** Decision without calling model: the administrator simulation and the first step of all invocation. */
  async function decide(source: StateSource, route: RouteRequest): Promise<RoutingDecision> {
    validateRequest(route);
    const outcome = await source.read<{ decision: RoutingDecision } | Refused>(async scope => {
      try {
        const choice = choose(scope.state, route, [], available);
        await scope.audit({ operation: 'model.route', decision: 'allowed', payload: { dryRun: true, mode: route.mode, classification: route.classification, selected: choice.selected.ref.id, reason: choice.decision.reason, candidates: choice.list.length, policyVersion: choice.decision.policyVersion } });
        return { decision: choice.decision };
      } catch (error) {
        if (!(error instanceof RouteRefusal)) throw error;
        await scope.audit(denial(error));
        return { refusal: error };
      }
    });
    if ('refusal' in outcome) throw outcome.refusal;
    return outcome.decision;
  }

  async function invoke(source: StateSource, input: EngineCall, execution: InvokeExecution = {}): Promise<InvokeOutcome> {
    execution.signal?.throwIfAborted();
    // The request is frozen: whoever called cannot change it while a decision waits.
    const call = structuredClone(input);
    validateRequest(call.route);
    if (!Number.isSafeInteger(call.maxOutputTokens) || call.maxOutputTokens < 1 || call.maxOutputTokens !== call.route.outputTokens) throw new RouteRefusal('invalid_request', 'outputTokens');
    if (!Array.isArray(call.messages) || call.messages.length < 1) throw new RouteRefusal('invalid_request', 'messages');
    const limit = Math.min(maxAttempts, call.maxCalls ?? maxAttempts);
    if (limit < 1) throw new RouteRefusal('invalid_request', 'maxCalls');
    const wallDeadline = call.timeoutSeconds ? Date.now() + call.timeoutSeconds * 1000 : null;
    if(execution.invocationId!==undefined&&!/^(?:pg|da)-[a-f0-9]{64}$/.test(execution.invocationId))throw new RouteRefusal('invalid_request','invocationId');
    const invocationId = execution.invocationId??uid();
    const tried: string[] = [];
    const attempts: AttemptRecord[] = [];
    const failures: string[] = [];
    let recorded = false;
    let inputChecked = false;

    const giveUp = async (refusal: RouteRefusal, usage: Usage = notMeasured): Promise<never> => {
      if (recorded) await source.finish({ invocationId, state: 'failed', attempts, usage, answer: null, failures, withheld: false, refusal: refusal.code }).catch(() => {});
      throw refusal;
    };

    const cancel = async (usage:Usage=notMeasured):Promise<never> => {
      if(recorded)await source.finish({invocationId,state:'failed',attempts,usage,answer:null,failures:[...failures,'aborted'],withheld:true,refusal:null}).catch(()=>{});
      throw execution.signal?.reason ?? new DOMException('Interrupted','AbortError');
    };
    for (let round = 0; round < limit; round++) {
      if(execution.signal?.aborted)return cancel();
      const remaining = wallDeadline === null ? Infinity : wallDeadline - Date.now();
      if (remaining <= 0) return giveUp(new RouteRefusal('attempts_exhausted', 'deadline'));
      const excludedBefore = [...tried];
      // 1. Choose, key and record in a fresh reading.
      let picked: { choice: Choice; credential: string | null; inference: boolean; guards: ResolvedGuardrails } | Refused;
      try {
        picked = await source.read(async scope => {
          let choice: Choice;
          try {
            choice = choose(scope.state, call.route, excludedBefore, available);
          } catch (error) {
            if (!(error instanceof RouteRefusal)) throw error;
            await scope.audit(denial(error));
            return { refusal: error };
          }
          // Rate endpoint limits (SRV-07): counted in the first attempt of the call, before key and any byte; at the limit, 429 with Retry-After.
          const gateway = call.route.endpoint === undefined ? null : gatewayOf(scope.state.policy.rules, call.route.endpoint);
          if (round === 0 && gateway !== null && gateway.rateLimits.length > 0 && scope.limiter) {
            const admitted = await scope.limiter.consume({ endpoint: call.route.endpoint!, subject: scope.subject ?? 'anonymous', tokens: call.route.inputTokens + call.route.outputTokens, limits: gateway.rateLimits, nowMs: wall() });
            if (!admitted.ok) {
              const refusal = new RouteRefusal('rate_limited', undefined, admitted.retryAfterSeconds);
              await scope.audit(denial(refusal));
              return { refusal };
            }
          }
          let credential: string | null = null;
          if (choice.provider.credential) {
            try {
              credential = await scope.credential(choice.provider);
            } catch (error) {
              if (!(error instanceof RouteRefusal)) throw error;
              await scope.audit(denial(error));
              return { refusal: error };
            }
          }
          await scope.accepted({ invocationId, first: !recorded, decision: choice.decision, model: choice.selected, provider: choice.provider });
          await scope.audit({ operation: 'model.route', decision: 'allowed', payload: { mode: call.route.mode, classification: call.route.classification, selected: choice.selected.ref.id, provider: choice.provider.ref.id, reason: choice.decision.reason, candidates: choice.list.length, attempt: round + 1, policyVersion: choice.decision.policyVersion } });
          return { choice, credential, inference: gateway?.inferenceTable === true && execution.internal !== true, guards: gateway === null || execution.internal === true ? guardrailsOff : gateway.guardrails };
        });
      } catch (error) {
        if (error instanceof RouteRefusal) return giveUp(error);
        // Infrastructure failure (database out of the air): the already recorded invocation cannot be in progress forever.
        if (recorded) await source.finish({ invocationId, state: 'failed', attempts, usage: notMeasured, answer: null, failures: [...failures, 'internal'], withheld: false, refusal: null }).catch(() => {});
        throw error;
      }
      if ('refusal' in picked) {
        // Without candidate after failure is "out of date": all allowed have been tried.
        return giveUp(attempts.length > 0 && picked.refusal.code === 'no_allowed_candidate' ? new RouteRefusal('attempts_exhausted') : picked.refusal);
      }
      recorded = true;
      const { choice, credential, inference, guards } = picked;
      // AI Guardrails, input: once by invocation, after registration and before any byte. Lock closes the invocation with the motive; mask changes the following text (and what the Inference table records).
      if (!inputChecked) {
        inputChecked = true;
        if (guardsInput(guards)) {
          const events: GuardEvent[] = [];
          try {
            call.messages = await guardInput(call.messages, guards, execution.classify, events);
          } catch (error) {
            await recordGuard(source, invocationId, events);
            if (error instanceof RouteRefusal) return giveUp(error);
            throw error;
          }
          await recordGuard(source, invocationId, events);
        }
      }
      // With output guardrail the text only comes out whole and checked: nothing stream live (a piece already delivered does not withdraw).
      const live = execution.onDelta !== undefined && !guardsOutput(guards) ? execution.onDelta : undefined;
      const raw = execution.raw;
      const held: Array<[string, Record<string, unknown>]> = [];
      let delivered = false;
      tried.push(choice.selected.ref.id);
      const transport = options.transports[choice.provider.kind]!;

      // 2. Call, with the last conference with the connection open and before the first byte.
      const transportRemaining = wallDeadline === null ? Infinity : wallDeadline - Date.now();
      if (transportRemaining <= 0) return giveUp(new RouteRefusal('attempts_exhausted', 'deadline'));
      if(execution.signal?.aborted)return cancel();
      const controller = new AbortController();
      const signal=execution.signal?AbortSignal.any([controller.signal,execution.signal]):controller.signal;
      let timedOut = false;
      // In stream the limit of the attempt is the total budget time: the transport already cuts by inactivity (60 s without chunk). Without stream, it is worth the limit by try.
      const attemptLimit = live || raw ? transportRemaining : Math.min(attemptTimeoutMs, transportRemaining);
      const timer = Number.isFinite(attemptLimit) ? setTimeout(() => { timedOut = true; controller.abort(); }, attemptLimit) : undefined;
      const began = clock();
      const nativeNow = call.native !== undefined && transport.supports(choice.provider.endpoint).tools;
      const sentMessages: ChatMessage[] = nativeNow && call.messages[0]?.role === 'system' ? [{ role: 'system', content: call.native!.system }, ...call.messages.slice(1)] : call.messages;
      let result: ChatResult;
      try {
        if (live) { try { execution.onAttemptStart?.(); } catch { /* idem */ } }
        result = await transport.send({
          endpoint: choice.provider.endpoint,
          model: choice.selected.providerModelId,
          messages: sentMessages,
          ...(nativeNow ? { tools: call.native!.tools, toolChoice: call.native!.toolChoice ?? 'auto' } : {}),
          maxOutputTokens: call.maxOutputTokens,
          ...(call.temperature === undefined ? {} : { temperature: call.temperature }),
          ...(call.topP === undefined ? {} : { topP: call.topP }),
          ...(call.seed === undefined ? {} : { seed: call.seed }),
          credential,
          ...(raw === undefined ? {} : { raw: { protocol: raw.protocol, stream: raw.stream, body: raw.render(call.messages), ...(raw.beta === undefined ? {} : { beta: raw.beta }) } }),
        }, {
          signal,
          ...(raw === undefined ? {} : {
            onEvent: (type: string, data: Record<string, unknown>) => {
              if (guardsOutput(guards)) { held.push([type, data]); return; }
              delivered = true;
              raw.onEvent(type, data);
            },
          }),
          ...(live === undefined ? {} : {
            // Each attempt (including fallback for another model) restarts the text: whoever consumes deltas will zero what he has accumulated.
            onDelta: (text: string) => { try { live(text); } catch { /* the consumer does not drop the call */ } },
          }),
          beforeSend: async () => {
            execution.signal?.throwIfAborted();
            const gate = await source.read<{ ok: true } | Refused>(async scope => {
              try {
                await confirm(scope, call.route, excludedBefore, choice);
              } catch (error) {
                if (!(error instanceof RouteRefusal)) throw error;
                await scope.audit({ operation: 'model.send', decision: 'denied', payload: { reason: error.code, selected: choice.selected.ref.id } });
                return { refusal: error };
              }
              await scope.sending({ invocationId, model: choice.selected, provider: choice.provider, previous: [...attempts] });
              await scope.audit({ operation: 'model.send', decision: 'allowed', payload: { selected: choice.selected.ref.id, provider: choice.provider.ref.id, adapter: transport.adapterFor(choice.provider.endpoint), attempt: round + 1 } });
              return { ok: true };
            });
            if ('refusal' in gate) throw gate.refusal;
            execution.signal?.throwIfAborted();
          },
        });
      } catch (error) {
        clearTimeout(timer);
        const latencyMillis = Math.ceil(clock() - began);
        if(execution.signal?.aborted){
          attempts.push({model:choice.selected.ref,provider:choice.provider.ref,state:'failed',latencyMillis,failure:'aborted'});
          return cancel();
        }
        if (error instanceof TransportError) {
          const state: AttemptRecord['state'] = timedOut || error.kind === 'timeout' ? 'timeout' : 'failed';
          const failure = timedOut ? 'timeout' : error.message;
          attempts.push({ model: choice.selected.ref, provider: choice.provider.ref, state, latencyMillis, failure });
          failures.push(failure);
          log('model.attempt', { adapter: transport.adapterFor(choice.provider.endpoint), provider: choice.provider.ref.id, model: choice.selected.ref.id, state, latencyMillis, failure });
          // Native request refused by what it brings: another model would refuse the same, and the provider's text tells what to change.
          if (raw && error.kind === 'status' && error.status !== null && rejectedStatuses.includes(error.status)) return giveUp(new RouteRefusal('provider_rejected', undefined, undefined, { status: error.status, message: error.providerMessage }));
          // Part of the answer is already out: resuming another model would mix two answers.
          if (delivered) return giveUp(new RouteRefusal('attempts_exhausted', 'partial'));
          continue;
        }
        if (error instanceof RouteRefusal) {
          // Destination outside what the installation allows: this candidate does not serve, but no byte has left and the next one is still refiltered.
          if (error.code === 'destination_denied' || error.code === 'adapter_unavailable') {
            failures.push(error.code);
            log('model.attempt', { adapter: transport.adapterFor(choice.provider.endpoint), provider: choice.provider.ref.id, model: choice.selected.ref.id, state: 'failed', latencyMillis, failure: error.code });
            continue;
          }
          // Fallen authorization or invalidated choice: it ends here without trying another (fallback is also checked, and politics has changed).
          return giveUp(error);
        }
        await source.finish({ invocationId, state: 'failed', attempts, usage: notMeasured, answer: null, failures: [...failures, 'internal'], withheld: false, refusal: null }).catch(() => {});
        throw error;
      }
      clearTimeout(timer);
      const latencyMillis = Math.ceil(clock() - began);
      attempts.push({ model: choice.selected.ref, provider: choice.provider.ref, state: 'succeeded', latencyMillis, failure: null });
      // The native call becomes the same text as the JSON protocol ({"toolCalls":[...]}): the receipt and validation of the core are one.
      const answerText = result.toolCalls && result.toolCalls.length > 0 ? JSON.stringify({ toolCalls: result.toolCalls.map(item => ({ name: item.name, arguments: item.arguments })) }) : result.text;
      const usage = usageOf(choice.selected, result);
      if(execution.signal?.aborted)return cancel(usage);
      // AI Guardrails, exit: before the last conference. Blocking discards the answer (use is registered); mask delivers the treated text.
      let finalText = answerText;
      let finalCalls = result.toolCalls;
      if (guardsOutput(guards)) {
        const events: GuardEvent[] = [];
        try {
          if (raw && result.overflow) throw new RouteRefusal('guardrail_unavailable', 'too_large');
          finalText = await guardOutput(answerText, guards, execution.classify, events);
          // The native response is delivered as it came or not delivered: changing a snippet would break events and tool calls.
          if (raw && finalText !== answerText) throw new RouteRefusal('guardrail_blocked', 'pii');
          if (finalText !== answerText && finalCalls && finalCalls.length > 0) finalCalls = maskToolCalls(finalCalls);
        } catch (error) {
          await recordGuard(source, invocationId, events);
          if (!(error instanceof RouteRefusal)) throw error;
          await source.finish({ invocationId, state: 'failed', attempts, usage, answer: null, failures: [...failures, 'guardrail'], withheld: true, refusal: error.code }).catch(() => {});
          throw error;
        }
        await recordGuard(source, invocationId, events);
      }
      log('model.attempt', { adapter: transport.adapterFor(choice.provider.endpoint), provider: choice.provider.ref.id, model: choice.selected.ref.id, state: 'succeeded', latencyMillis, failure: null });

      // 3. After waiting: an old authorization response never survives an await.
      let after: { ok: true } | Refused;
      try {
        after = await source.read<{ ok: true } | Refused>(async scope => {
          try {
            await confirm(scope, call.route, excludedBefore, choice);
          } catch (error) {
            if (!(error instanceof RouteRefusal)) throw error;
            await scope.audit({ operation: 'model.receive', decision: 'denied', payload: { reason: error.code, selected: choice.selected.ref.id } });
            return { refusal: error };
          }
          return { ok: true };
        });
      } catch (error) {
        if (!(error instanceof RouteRefusal)) {
          // The answer came, but the re-conference failed by infrastructure: nothing is delivered, use is recorded.
          await source.finish({ invocationId, state: 'failed', attempts, usage, answer: null, failures: [...failures, 'internal'], withheld: true, refusal: null }).catch(() => {});
          throw error;
        }
        after = { refusal: error };
      }
      if ('refusal' in after) {
        await source.finish({ invocationId, state: 'failed', attempts, usage, answer: null, failures: [...failures, 'withheld'], withheld: true, refusal: after.refusal.code }).catch(() => {});
        throw after.refusal;
      }
      try {
        await source.finish({ invocationId, state: call.route.mode === 'act' ? 'running' : 'succeeded', attempts, usage, answer: raw ? rawAnswer : finalText, failures, withheld: false, refusal: null });
      } catch (error) {
        // Closing the successful path failed (database): nothing is delivered and the invocation cannot be in progress. It tries to close as a failure, with use.
        await source.finish({ invocationId, state: 'failed', attempts, usage, answer: null, failures: [...failures, 'internal'], withheld: true, refusal: null }).catch(() => {});
        throw error;
      }
      if (raw) {
        for (const [type, data] of held) raw.onEvent(type, data);
        if (result.raw?.body) raw.onBody(result.raw.body);
      }
      if (inference && call.route.endpoint !== undefined && source.inference) {
        await source.inference({ invocationId, endpoint: call.route.endpoint, model: choice.selected.ref, messages: raw ? rawLogged(call.messages) : sentMessages, answer: raw ? finalText.slice(0, 100_000) : finalText, usage, latencyMillis }).catch(error => log('inference.failed', { reason: error instanceof Error ? error.name : 'unknown' }));
      }
      return { invocationId, decision: choice.decision, provider: choice.provider, model: choice.selected, text: finalText, ...(finalCalls && finalCalls.length > 0 ? { toolCalls: finalCalls } : {}), native: nativeNow, attempts, usage };
    }
    return giveUp(new RouteRefusal('attempts_exhausted'));
  }

  return { decide, invoke };
}

export type Engine = ReturnType<typeof createEngine>;
