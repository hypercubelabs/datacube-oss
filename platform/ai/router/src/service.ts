// Model router service (DAT-43, A10): registration of providers, models and policies; decision without calling model; invocation
// with fallback; invocation reading. Two ways to call:
//   - Registration and readings: `(session, identity, ...)` within the tenant transaction that the API has already opened, like the rest of the platform;
//   - decision and invocation: receive `auth`, a function that opens a short transaction with the identity RECONFERIDA (repeal, membership,
//     The invocation calls it several times (before each candidate, each fallback, before the bytes and after the wait) and never
//     holds an open transaction during the call to the provider.
import { createHash } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { Budget, ModelInvocation, ParameterValues, Principal, ResourceRef, RoutingDecision, SecretRef, Source } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import { AccessDenied, TokenRejected } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { ProviderVault } from '@datacube/secrets';
import { registerSecret } from '@datacube/telemetry';
import { createCloudTransport } from './cloud.ts';
import { createEngine } from './engine.ts';
import type { InvokeExecution, NativeTools, Scope, StateSource } from './engine.ts';
import { RouteRefusal, contextDetail } from './errors.ts';
import { attachProposal, finishInvocation, insertInvocation, loadInvocation, markSending, toInvocation, updateChoice } from './ledger.ts';
import type { InvocationMeta } from './ledger.ts';
import { classifierOutputTokens } from './guardrails.ts';
import type { ClassifyPort } from './guardrails.ts';
import { createLlamaTransport } from './llama.ts';
import { present } from './outcome.ts';
import type { InvokeResult } from './outcome.ts';
import * as registry from './registry.ts';
import {createPlaygroundPort} from './playground.ts';
import {createGatewayPort} from './gateway.ts';
import {createCodingAgentsPort} from './coding-agents.ts';
import type { RegistryContext, RegistryRuntime } from './registry.ts';
import { classifications, hostOf, modes } from './rules.ts';
import { hasServedEndpoint, randomSlice } from './served.ts';
import { sqlLimiter } from './limiter.ts';
import { recordInference } from './inference.ts';
import type { Classification, Mode, ProviderKind, RouteRequest } from './rules.ts';
import type { TaskType, WantedTier } from './auto.ts';
import { loadState } from './state.ts';
import { toolNamePattern } from './transport.ts';
import type { AdapterSupports, AgentProtocol, ChatMessage, ModelTransport } from './transport.ts';

export type RouterContext = RegistryContext;

/** Opens a short tenant transaction with the reconfirmed identity. Caller provides (the API, Tess). */
export type WithScope = <T>(fn: (scope: { session: TenantSession; identity: ResolvedIdentity }) => Promise<T>) => Promise<T>;

/** Role of platform configuration (DAT-179 T7): `tess` = Tess model; `decision` = Decision API. Without role, only the registration of providers and models is worth. */
export type PlatformRole = 'tess' | 'decision';
/**
 * * What the platform configuration changes in the hosted provider chosen by the policy: address, model name and key (`platform.*` safe). It does not
 * extend anything: region, retention, ranking, access and list of destinations continue to apply to the candidate. Absent key with changed address = no key (the
 * registration key never goes to another destination).
 */
export interface PlatformModelOverride {
  baseUrl: string | null;
  model: string | null;
  secret: SecretRef | null;
  open(ref: SecretRef): Promise<string | null>;
  live(ref: SecretRef): Promise<boolean>;
}
export type PlatformModelResolver = (session: TenantSession, principal: Principal, requestId: string, role: PlatformRole) => Promise<PlatformModelOverride | null>;

export interface InvokeInput {
  /** Platform configuration that is valid for this call (see PlatformModelOverride). */
  platformRole?: PlatformRole;
  /** Native request for a programming program: only models whose destination speaks the protocol, and the estimate of tokens already made by those who set up the request. */
  nativeRequest?: { protocol: AgentProtocol; inputTokens: number };
  /** Additional Playground restriction; does not change permissions or policy. */
  model?: ResourceRef;
  promptProvenance?: Array<{id:string;version:number;digest:string}>;
  /** Route policy identifier; always worth the current version (the agent's version does not hold a revoked policy). */
  policy: string;
  mode: Mode;
  /** Prompt content class, derived from Tess of the resources used. `restricted` only goes to local model. */
  classification: Classification;
  messages: ChatMessage[];
  maxOutputTokens: number;
  /** Does the request take context of Datacube data? It is also true when there are sources or memories. */
  hasContext?: boolean;
  /** `low` asks for the cheapest model allowed (low cost band); `high`, the high range; `auto` follows the policy range (`balanced` standard). */
  effort?: 'auto' | 'low' | 'high';
  /** Auto Mode (ADR-27): type of step task and stability. Ignored outside the Auto, where the order is that of the policy. */
  task?: { type?: TaskType; escalate?: boolean; sticky?: string; stickyForce?: boolean; stickyTier?: WantedTier };
  // TODO(DAT-44): tying agent, conversation, template, sources and memories to the tenant/workspace of whom you call (today only the format is checked; Tess is the one who mounts them).
  agent: ResourceRef;
  conversation: ResourceRef;
  promptTemplate: ResourceRef;
  sources?: Source[];
  memoryIds?: string[];
  budget: Budget;
  /** Native tools (see NativeTools): only valid if the model adapter of the chosen model declares them. */
  native?: NativeTools;
  /** Only `temperature` (decimal or integer, 0 to 2) and `seed` (integer) reach the provider; another name is requested invalid. */
  parameters?: ParameterValues;
}

export interface ModelRouterOptions {
  /** Reading the platform configuration (.env > record > today's standard). Absent: the router only uses the registration. */
  platformModel?: PlatformModelResolver;
  /** Key to the version of the policy on access and clock decisions (the same as in the session). */
  policy: DecideOptions;
  /** Required to invoke: closing the invocation is recorded outside of identity (what was sent is registered even if the authorization fell). */
  db?: Database;
  /** Close door of the vault (`providerVault(secrets)`: `provider.*` only secrets). Without it (or closed) provider with key does not record or is called. */
  secrets?: ProviderVault | null;
  /** Transport by provider type. Default: cloud (public https) and local llama.cpp (loopback). Type without transport = refusal in creation. */
  transports?: Partial<Record<ProviderKind, ModelTransport>>;
  /** Offline installation: local model only. */
  offline?: boolean | (() => boolean);
  now?: () => Date;
  /** Traffic division draw source (integer 0.99, once per request). Pattern: random cryptographic server; tests inject a fixed source. */
  drawSlice?: () => number;
  maxAttempts?: number;
  attemptTimeoutMs?: number;
  log?: (event: string, fields: Record<string, string | number | null>) => void;
}

/** Refusals that are denial of access (the trail records `denied`); the others (exhausted attempts, destination, key) are failure of what was allowed. */
const deniedRefusals: ReadonlySet<string> = new Set(['policy_unavailable', 'policy_changed', 'no_allowed_candidate']);

const maxMessages = 1000;
const maxPromptBytes = 4 * 1024 * 1024;
// The conversation of a programming program returns whole to each request, with files and command outputs.
const nativeLimits = { messages: 50_000, bytes: 32 * 1024 * 1024, outputTokens: 200_000 };
const maxOutputTokensLimit = 100_000;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** Top limit of input tokens, without tokenizer: a token covers at least one byte, and each message has a small fixed cost. */
export function estimateInputTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((total, message) => total + Buffer.byteLength(message.content, 'utf8') + 8, 16);
}

interface Normalized {
  route: RouteRequest;
  temperature?: number;
  topP?: number;
  seed?: number;
  parameters: ParameterValues;
  sources: Source[];
  memoryIds: string[];
  promptDigest: string;
}

function normalize(input: InvokeInput): Normalized {
  const bad = (detail: string): never => { throw new RouteRefusal('invalid_request', detail); };
  if (typeof input !== 'object' || input === null) return bad('input');
  if (typeof input.policy !== 'string' || !idPattern.test(input.policy)) bad('policy');
  if(input.model!==undefined&&(!isValid('ResourceRef',input.model)||input.model.kind!=='model'))bad('model');
  if (!modes.includes(input.mode)) bad('mode');
  if (!classifications.includes(input.classification)) bad('classification');
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > (input.nativeRequest ? nativeLimits.messages : maxMessages)
      || !input.messages.every(m => typeof m === 'object' && m !== null && ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.length > 0)) bad('messages');
  if (!Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens < 1 || input.maxOutputTokens > (input.nativeRequest ? nativeLimits.outputTokens : maxOutputTokensLimit)) bad('maxOutputTokens');
  if (![input.agent, input.conversation, input.promptTemplate].every(ref => isValid('ResourceRef', ref))) bad('refs');
  const sources = input.sources ?? [];
  const memoryIds = input.memoryIds ?? [];
  if (!sources.every(source => isValid('Source', source)) || sources.length > 1000) bad('sources');
  if (!Array.isArray(memoryIds) || memoryIds.length > 1000 || !memoryIds.every(id => typeof id === 'string' && idPattern.test(id))) bad('memoryIds');
  if (!isValid('Budget', input.budget)) bad('budget');
  if (input.native !== undefined) {
    const native = input.native;
    if (typeof native.system !== 'string' || native.system.length === 0 || !Array.isArray(native.tools) || native.tools.length > 64
        || !native.tools.every(tool => typeof tool.name === 'string' && toolNamePattern.test(tool.name) && typeof tool.description === 'string' && typeof tool.parameters === 'object' && tool.parameters !== null)
        || new Set(native.tools.map(tool => tool.name)).size !== native.tools.length) bad('native');
  }
  const parameters = input.parameters ?? {};
  if (!isValid('ParameterValues', parameters)) bad('parameters');
  let temperature: number | undefined;
  let topP: number | undefined;
  let seed: number | undefined;
  for (const [name, value] of Object.entries(parameters)) {
    if (name === 'temperature' && ['decimal','integer','double'].includes(value.type)) {
      temperature = Number(value.value);
      if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) bad('temperature');
    } else if(name==='topP'&&['decimal','integer','double'].includes(value.type)){
      topP=Number(value.value);if(!Number.isFinite(topP)||topP<0||topP>1)bad('topP');
    } else if (name === 'seed' && value.type === 'integer') {
      seed = Number(value.value);
      if (!Number.isSafeInteger(seed)) bad('seed');
    } else bad('parameters');
  }
  const bytes = input.messages.reduce((total, message) => total + Buffer.byteLength(message.content, 'utf8'), 0);
  if (bytes > (input.nativeRequest ? nativeLimits.bytes : maxPromptBytes)) bad('messages');
  const route: RouteRequest = {
    mode: input.mode,
    classification: input.classification,
    inputTokens: input.nativeRequest?.inputTokens ?? estimateInputTokens(input.messages),
    outputTokens: input.maxOutputTokens,
    hasContext: input.hasContext === true || sources.length > 0 || memoryIds.length > 0,
    egressHosts: input.budget.egressHosts,
    ...(input.effort === 'low' ? { cheapest: true, costTier: 'low' as const } : input.effort === 'high' ? { costTier: 'high' as const } : {}),
    ...(input.task?.type === undefined ? {} : { task: input.task.type }),
    ...(input.task?.escalate === true ? { escalate: true } : {}),
    ...(input.task?.sticky === undefined ? {} : { sticky: input.task.sticky }),
    ...(input.task?.stickyForce === true ? { stickyForce: true } : {}),
    ...(input.task?.stickyTier === undefined ? {} : { stickyTier: input.task.stickyTier }),
  };
  return {
    route,
    ...(temperature === undefined ? {} : { temperature }),
    ...(topP === undefined ? {} : { topP }),
    ...(seed === undefined ? {} : { seed }),
    parameters,
    sources,
    memoryIds,
    promptDigest: digest(input.messages),
  };
}

export function createModelRouter(options: ModelRouterOptions) {
  const now = options.now ?? (() => new Date());
  const offline = typeof options.offline === 'function' ? options.offline : () => options.offline === true;
  const transports = options.transports ?? { hosted: createCloudTransport(), local: createLlamaTransport() };
  const secrets = options.secrets ?? null;
  const runtime: RegistryRuntime = { policy: options.policy, secrets, transports, now };
  const engine = createEngine({ transports, ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }), ...(options.attemptTimeoutMs === undefined ? {} : { attemptTimeoutMs: options.attemptTimeoutMs }), ...(options.log ? { log: options.log } : {}), wallClock: () => now().getTime() });
  const drawSlice = options.drawSlice ?? randomSlice;
  const decideOptions: DecideOptions = { ...options.policy, now };

  /** Source of production state: each reading is a short transaction with the identity reconfered; the closing of the invocation is independent of it. */
  function sourceFor(auth: WithScope, policyId: string, context: RouterContext, metaFor: ((principal: Principal, accessVersion: string) => InvocationMeta) | null,selectedModel?:ResourceRef,platformRole?:PlatformRole,onPlatformHost?:(host:string)=>void,onlyModelId?:string,protocol?:AgentProtocol): StateSource {
    let captured: { tenantId: string; principal: Principal } | null = null;
    return {
      async read(fn) {
        try {
          return await auth(async ({ session, identity }) => {
            const { principal } = identity;
            captured = { tenantId: session.tenantId, principal };
            const state = await loadState({ policy: decideOptions, offline }, session, identity, policyId);
            if(selectedModel){
              // Tenant, workspace and version of the chosen template are always valid. Endpoint served: the other entities are on the list (it is traffic), but the endpoint itself has to exist in the requested version.
              const served=hasServedEndpoint(state.policy.rules,selectedModel.id),inScope=selectedModel.tenantId===session.tenantId&&selectedModel.workspaceId===principal.workspaceId;
              const exact=(model:{ref:ResourceRef})=>model.ref.id===selectedModel.id&&model.ref.version===selectedModel.version;
              state.models=!inScope||(served&&!state.models.some(exact))?[]:state.models.filter(model=>served||exact(model));
            }
            // AI Guardrails security rating: Only the chosen template (or entities in his endpoint) is included in the list.
            if (onlyModelId !== undefined && !hasServedEndpoint(state.policy.rules, onlyModelId)) state.models = state.models.filter(model => model.ref.id === onlyModelId);
            // Program programming: the destination needs to speak his protocol, including in the endpoint reserve entities.
            if (protocol !== undefined) state.models = state.models.filter(model => { const provider = state.providers.find(p => p.ref.id === model.provider.id); return provider !== undefined && transports[provider.kind]?.agentProtocols?.(provider.endpoint).includes(protocol) === true; });
            const platformRaw = platformRole && options.platformModel ? await options.platformModel(session, principal, context.requestId, platformRole) : null;
            // DAT-303: The platform key is only valid next to the platform address. No address would go to every hosted workspace provider, including those a
            // workspace admin registered with its own address. No address the key is ignored (each provider follows with its own credentials) and the log warns.
            const platform = platformRaw && platformRaw.secret && !platformRaw.baseUrl ? { ...platformRaw, secret: null } : platformRaw;
            if (platformRaw && platformRaw.secret && !platformRaw.baseUrl) options.log?.('platform.key_ignored', { role: platformRole ?? null, reason: 'no_endpoint' });
            if (platform && (platform.baseUrl || platform.model || platform.secret)) {
              const hosted = new Set(state.providers.filter(p => p.kind === 'hosted').map(p => p.ref.id));
              state.providers = state.providers.map(p => p.kind !== 'hosted' ? p : { ...p, ...(platform.baseUrl ? { endpoint: platform.baseUrl } : {}), credential: platform.secret ?? (platform.baseUrl ? null : p.credential) });
              // With Auto policy, changing the model would cancel the choice between models: only address and key are valid (ADR-27). In fixed mode it follows as always.
              if (platform.model && state.policy.mode === 'automatic') options.log?.('platform.model_ignored', { policy: policyId, reason: 'auto_routing' });
              else if (platform.model) state.models = state.models.map(m => hosted.has(m.provider.id) ? { ...m, providerModelId: platform.model! } : m);
              if (platform.baseUrl && onPlatformHost) { try { onPlatformHost(hostOf(platform.baseUrl)); } catch { /* address already validated in the recording */ } }
            }
            const platformRef = (ref: SecretRef): boolean => platform !== null && ref.id.startsWith('platform.');
            const accessVersion = await currentPolicyVersion(session, principal.workspaceId, options.policy.versionKey);
            const scope: Scope = {
              state,
              async credential(provider) {
                const ref = provider.credential;
                if (!ref) return null;
                if (platform && platformRef(ref)) {
                  const text = await platform.open(ref);
                  if (text === null) throw new RouteRefusal('secret_unavailable', 'revoked');
                  if (!registerSecret(text, { ttlMs: registry.secretRedactionMillis })) throw new RouteRefusal('secret_unavailable', 'redaction_full');
                  return text;
                }
                if (!secrets) throw new RouteRefusal('secret_unavailable', 'no_vault');
                const opened = await secrets.openForService(session, principal, context.requestId, ref);
                if (!opened.granted) throw new RouteRefusal('secret_unavailable', opened.reason);
                const key = opened.value.toString('utf8');
                opened.value.fill(0);
                // The key becomes known of the process: any log, error or span containing it is written. Full record = refusal.
                if (!registerSecret(key, { ttlMs: registry.secretRedactionMillis })) throw new RouteRefusal('secret_unavailable', 'redaction_full');
                return key;
              },
              async credentialLive(provider) {
                const ref = provider.credential;
                if (!ref) return true;
                if (platform && platformRef(ref)) return platform.live(ref);
                return secrets !== null && (await secrets.exists(session, principal.workspaceId, ref));
              },
              async accepted(entry) {
                if (!metaFor) throw new RouteRefusal('invalid_request', 'ledger');
                if (entry.first) await insertInvocation(session, principal.workspaceId, entry.invocationId, metaFor(principal, accessVersion), entry);
                else await updateChoice(session, principal.workspaceId, entry.invocationId, entry);
              },
              async sending(entry) {
                await markSending(session, principal.workspaceId, entry.invocationId, entry);
              },
              limiter: sqlLimiter(session, principal.workspaceId),
              subject: principal.subjectId,
              async audit(entry) {
                await record(session, {
                  principal, operation: entry.operation, resource: { kind: 'routing-policy', id: policyId, version: state.policy.ref.version }, decision: entry.decision, policyVersion: accessVersion,
                  requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: entry.payload,
                });
              },
            };
            return await fn(scope);
          });
        } catch (error) {
          // Repealed or expired session, membership removed or out of scope: the choice ceases to be valid.
          if (error instanceof AccessDenied || error instanceof TokenRejected) throw new RouteRefusal('policy_unavailable');
          throw error;
        }
      },
      async inference(entry) {
        if (!captured || !options.db) return;
        const { tenantId, principal } = captured;
        await options.db.withTenant(tenantId, session => recordInference(session, principal.workspaceId, principal.subjectId, entry, now()), { subject: principal.subjectId });
      },
      async finish(entry) {
        if (!captured || !options.db) return;
        const { tenantId, principal } = captured;
        await options.db.withTenant(tenantId, async session => {
          await finishInvocation(session, principal.workspaceId, entry);
          await record(session, {
            // Failure by default authorization (revocation of identity or rule, invalid choice, without allowed candidate) is NEGATION on the trail, not system failure.
            principal, operation: 'model.invoke', resource: { kind: 'model-invocation', id: entry.invocationId, version: 'v1' }, decision: entry.withheld || (entry.refusal !== null && deniedRefusals.has(entry.refusal)) ? 'denied' : 'allowed',
            policyVersion: await currentPolicyVersion(session, principal.workspaceId, options.policy.versionKey), requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}),
            payload: { state: entry.state, attempts: entry.attempts.length, failures: entry.failures, withheld: entry.withheld, refusal: entry.refusal, usage: entry.usage },
          });
        }, { subject: principal.subjectId });
      },
    };
  }

  const router={
    /** What the provider adapter declares (tools, streaming, structured output): derived from the transport code, never from the configuration. */
    supportsOf(provider: { kind: ProviderKind; endpoint: string }): AdapterSupports | null {
      return transports[provider.kind]?.supports(provider.endpoint) ?? null;
    },

    // --- Registration (within the transaction that the API opened) ---
    createProvider: (session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: RouterContext) => registry.createProvider(runtime, session, identity, request, idempotencyKey, context),
    reviseProvider: (session: TenantSession, identity: ResolvedIdentity, providerId: string, request: unknown, expectedRevision: number, idempotencyKey: string, context: RouterContext) => registry.reviseProvider(runtime, session, identity, providerId, request, expectedRevision, idempotencyKey, context),
    getProvider: (session: TenantSession, identity: ResolvedIdentity, providerId: string, context: RouterContext) => registry.getProvider(runtime, session, identity, providerId, context),
    createModel: (session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: RouterContext) => registry.createModel(runtime, session, identity, request, idempotencyKey, context),
    reviseModel: (session: TenantSession, identity: ResolvedIdentity, modelId: string, request: unknown, expectedVersion: number, idempotencyKey: string, context: RouterContext) => registry.reviseModel(runtime, session, identity, modelId, request, expectedVersion, idempotencyKey, context),
    getModel: (session: TenantSession, identity: ResolvedIdentity, modelId: string, context: RouterContext) => registry.getModel(runtime, session, identity, modelId, context),
    createRoutingPolicy: (session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: RouterContext) => registry.createRoutingPolicy(runtime, session, identity, request, idempotencyKey, context),
    reviseRoutingPolicy: (session: TenantSession, identity: ResolvedIdentity, policyId: string, request: unknown, expectedVersion: number, idempotencyKey: string, context: RouterContext) => registry.reviseRoutingPolicy(runtime, session, identity, policyId, request, expectedVersion, idempotencyKey, context),
    getRoutingPolicy: (session: TenantSession, identity: ResolvedIdentity, policyId: string, context: RouterContext) => registry.getRoutingPolicy(runtime, session, identity, policyId, context),

    /** POST /v1/routing-decisions: the decision that the rules would now make, without calling any model. Launch RouteRefusal. */
    async decide(auth: WithScope, request: unknown, context: RouterContext): Promise<RoutingDecision> {
      if (!isValid('RoutingRequest', request)) throw new RouteRefusal('invalid_request', 'body');
      const body = request as { policy: string; mode: Mode; classification: Classification; inputTokens: number; outputTokens: number; hasContext?: boolean; endpoint?: string };
      return engine.decide(sourceFor(auth, body.policy, context, null), {
        mode: body.mode, classification: body.classification, inputTokens: body.inputTokens, outputTokens: body.outputTokens, ...(body.hasContext === undefined ? {} : { hasContext: body.hasContext }),
        ...(body.endpoint === undefined ? {} : { endpoint: body.endpoint, draw: drawSlice() }),
      });
    },

    /**
     * * Route and call the model. Ask and Explain return the answer; Act returns only one proposal in preview (no effect).
     * Launch RouteRefusal: no candidate, down authorization, invalid choice during the wait, exhausted attempts.
     */
    async invoke(auth: WithScope, input: InvokeInput, context: RouterContext, execution: InvokeExecution = {}): Promise<InvokeResult> {
      execution.signal?.throwIfAborted();
      if (!options.db) throw new RouteRefusal('invalid_configuration', 'db');
      const normalized = normalize(input);
      // Playground/Serving: The chosen model is an endpoint with served entities; the traffic division uses the id of this request.
      if (input.model !== undefined) { normalized.route.endpoint = input.model.id; normalized.route.draw = drawSlice(); }
      const metaFor = (principal: Principal, accessVersion: string): InvocationMeta => ({
        mode: input.mode,
        requesterId: principal.subjectId,
        requestId: context.requestId,
        agent: input.agent,
        conversation: input.conversation,
        promptTemplate: input.promptTemplate,
        promptDigest: execution.promptDigest??normalized.promptDigest,
        promptProvenance: input.promptProvenance ?? [],
        parameters: normalized.parameters,
        sources: normalized.sources,
        memoryIds: normalized.memoryIds,
        policyVersion: accessVersion,
        budget: input.budget,
      });
      const source = sourceFor(auth, input.policy, context, metaFor, input.model, input.platformRole, host => { if (normalized.route.egressHosts !== undefined && normalized.route.egressHosts.length > 0 && !normalized.route.egressHosts.includes(host)) normalized.route.egressHosts = [...normalized.route.egressHosts, host]; }, undefined, input.nativeRequest?.protocol);
      // AI Guardrails (SRV-08): the classifier is a separate invocation, to a model of the gateway itself, with receipt, rate limit and normal budget (use of gateway).
      const classify: ClassifyPort = async ({ model, messages }) => {
        const classifierSource = sourceFor(auth, input.policy, context, (principal, accessVersion) => ({ ...metaFor(principal, accessVersion), mode: 'ask', promptDigest: digest(messages), parameters: {}, promptProvenance: [], sources: [], memoryIds: [] }), undefined, undefined, undefined, model);
        const route: RouteRequest = { mode: 'ask', classification: input.classification, inputTokens: estimateInputTokens(messages), outputTokens: classifierOutputTokens, hasContext: false, ...(normalized.route.egressHosts === undefined ? {} : { egressHosts: normalized.route.egressHosts }), endpoint: model, draw: drawSlice() };
        const outcome = await engine.invoke(classifierSource, { route, messages, maxOutputTokens: classifierOutputTokens, temperature: 0, ...(input.budget.maxCalls > 0 ? { maxCalls: input.budget.maxCalls } : {}), ...(input.budget.timeoutSeconds > 0 ? { timeoutSeconds: input.budget.timeoutSeconds } : {}) }, { ...(execution.signal === undefined ? {} : { signal: execution.signal }), internal: true });
        return outcome.text;
      };
      const outcome = await engine.invoke(source, {
        route: normalized.route,
        messages: input.messages,
        maxOutputTokens: input.maxOutputTokens,
        ...(normalized.temperature === undefined ? {} : { temperature: normalized.temperature }),
        ...(normalized.topP === undefined ? {} : { topP: normalized.topP }),
        ...(normalized.seed === undefined ? {} : { seed: normalized.seed }),
        ...(input.native === undefined ? {} : { native: input.native }),
        ...(input.budget.maxCalls > 0 ? { maxCalls: input.budget.maxCalls } : {}),
        ...(input.budget.timeoutSeconds > 0 ? { timeoutSeconds: input.budget.timeoutSeconds } : {}),
      }, execution.internal === true || execution.classify !== undefined ? execution : { ...execution, classify });
      return present(input.mode, outcome);
    },

    /** GET /v1/model-invocations/{id}: the author reads his (rule `model-invocation`/`read`); read another requires `read-any`. Out of this, 404. */
    async getInvocation(session: TenantSession, identity: ResolvedIdentity, invocationId: string, context: RouterContext): Promise<ModelInvocation | Denied> {
      const { principal } = identity;
      if (!idPattern.test(invocationId)) return hidden();
      const row = await loadInvocation(session, principal.workspaceId, invocationId);
      if (!row) return hidden();
      // Playground answers only go through the current modelo/politic revival
      // port. The legacy route cannot bypass the revocation.
      if(['playground-request','document-agent-request'].includes(row.conversation.kind))return hidden();
      const own = row.requester_id === principal.subjectId;
      const { decision } = await decideAndAudit(
        session, identity,
        { resource: { tenantId: session.tenantId, workspaceId: principal.workspaceId, kind: 'model-invocation', id: invocationId, version: 'v1' }, operation: own ? 'read' : 'read-any', purpose: principal.purpose },
        context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId }, decideOptions);
      if (!decision.allow) return hidden();
      return toInvocation(session.tenantId, principal.workspaceId, row);
    },

    /** Act ended: connects the proposal (created by Actions) to the invocation, which passes to `succeeded`. Only the author, only once, only in Act in progress. */
    async attachProposal(session: TenantSession, identity: ResolvedIdentity, invocationId: string, proposal: ResourceRef, context: RouterContext): Promise<ModelInvocation | Denied> {
      const { principal } = identity;
      if (!idPattern.test(invocationId) || !isValid('ResourceRef', proposal)
          || proposal.tenantId !== session.tenantId || proposal.tenantId !== principal.tenantId
          || proposal.workspaceId !== principal.workspaceId || proposal.kind !== 'action-proposal') return hidden();
      if (!(await attachProposal(session, principal.workspaceId, invocationId, principal.subjectId, proposal))) return hidden();
      await record(session, { principal, operation: 'model.invoke.proposal', resource: { kind: 'model-invocation', id: invocationId, version: 'v1' }, decision: 'allowed', policyVersion: await currentPolicyVersion(session, principal.workspaceId, options.policy.versionKey), requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { proposal: proposal.id } });
      return toInvocation(session.tenantId, principal.workspaceId, (await loadInvocation(session, principal.workspaceId, invocationId))!);
    },

    /** Tess closes an intermediate preview without proposal. Only the author and only Act in progress; it does not change use or attempts. */
    async discardPreview(session: TenantSession, identity: ResolvedIdentity, invocationId: string, context: RouterContext): Promise<void> {
      await session.query("UPDATE tess.invocations SET state='canceled', updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND invocation_id=$3 AND requester_id=$4 AND mode='act' AND state='running' AND proposal IS NULL", [session.tenantId,identity.principal.workspaceId,invocationId,identity.principal.subjectId]);
      await record(session,{principal:identity.principal,operation:'model.invoke.preview-discarded',resource:{kind:'model-invocation',id:invocationId,version:'v1'},decision:'allowed',policyVersion:await currentPolicyVersion(session,identity.principal.workspaceId,options.policy.versionKey),requestId:context.requestId,payload:{}});
    },
  };
  return {...router,documentRequests:(agent:ResourceRef,classification:Classification)=>{if(agent.kind!=='document-agent-version'||!idPattern.test(agent.id)||!/^v[1-9][0-9]*$/.test(agent.version)||!classifications.includes(classification))throw new Refusal(400,'invalid_schema');return createPlaygroundPort({runtime,offline,invoke:router.invoke.bind(router),document:{agent,classification}});},...createPlaygroundPort({runtime,offline,invoke:router.invoke.bind(router)}),...createGatewayPort(runtime,offline),...createCodingAgentsPort({runtime,offline,invoke:router.invoke.bind(router)})};
}

export type ModelRouter = ReturnType<typeof createModelRouter>;

/** Short and stable digest of an invocation for ETag (the invocation has no review counter). */
export function invocationEtag(invocation: ModelInvocation): string {
  return `"${createHash('sha256').update(JSON.stringify(invocation)).digest('hex').slice(0, 24)}"`;
}

/** RouteRefusal -> Refusal of contract v1 (status and code; never free text). */
export function refusalOf(error: RouteRefusal): Refusal {
  switch (error.code) {
    case 'invalid_request': case 'invalid_money': return new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
    case 'policy_unavailable': return new Refusal(403, 'forbidden');
    case 'policy_changed': return new Refusal(403, 'policy_revoked');
    case 'no_allowed_candidate':
      // DAT-338: it is not lack of access, it is question bigger than the model.
      if (error.detail === contextDetail) return new Refusal(422, 'capability_unsupported', [{ field: 'routing.context', reason: 'unsupported' }]);
      return new Refusal(403, 'forbidden', [{ field: 'routing', reason: 'denied' }]);
    case 'decider_disabled': return new Refusal(422, 'capability_unsupported', [{ field: 'body.mode', reason: 'unsupported' }]);
    case 'secret_unavailable': return new Refusal(503, 'dependency_unavailable', [{ field: 'credential', reason: 'denied' }]);
    case 'destination_denied': case 'adapter_unavailable': return new Refusal(503, 'dependency_unavailable', [{ field: 'endpoint', reason: 'denied' }]);
    case 'attempts_exhausted': return new Refusal(503, 'dependency_unavailable', [{ field: 'routing', reason: 'conflict' }]);
    case 'invalid_configuration': return new Refusal(503, 'dependency_unavailable', [{ field: 'configuration', reason: 'invalid' }]);
    case 'guardrail_blocked': return new Refusal(400, 'invalid_schema', [{ field: 'guardrail', reason: 'denied' }]);
    case 'guardrail_unavailable': return new Refusal(503, 'dependency_unavailable', [{ field: 'guardrail', reason: 'denied' }]);
    case 'provider_rejected': return new Refusal(400, 'invalid_schema', [{ field: 'provider', reason: 'denied' }]);
    case 'rate_limited': { const refusal = new Refusal(429, 'quota_exceeded', [{ field: 'rateLimit', reason: 'denied' }]); refusal.retryAfterSeconds = error.retryAfterSeconds; return refusal; }
  }
}
