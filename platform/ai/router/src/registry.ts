// Registering providers, models and workspace routing policies. Creating and reviewing require Idempotency-Key; reviewing
// requires If-Match = current number (provider revision, model version or policy). Provider, model and policy are IMMUTABLE by
// revision/version: change is to save the next one. The provider key enters by `apiKey`, goes straight to the secret vault (cifter) and the
// guard provider only SecretRef; the value is never recorded, returned, audited or logged in. Policy decision and trail in the same transaction.
import { createHmac } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { Model, ModelRequest, PolicyDecision, Provider, ProviderRequest, ResourceRef, RoutingPolicy, RoutingPolicyRequest, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { workspacePrincipalEmail } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { providerSecretPrefix } from '@datacube/secrets';
import type { ProviderVault } from '@datacube/secrets';
import { registerSecret } from '@datacube/telemetry';
import { RouteRefusal } from './errors.ts';
import { money } from './money.ts';
import type { ProviderKind } from './rules.ts';
import { gatewayProblem } from './gateway-config.ts';
import { servedProblem, stampVersions } from './served.ts';
import { currentModel, currentPolicy, currentProvider, modelUses, providerVersionLabel, toModel, toPolicy, toProvider, versionLabel, versionNumber } from './store.ts';
import type { PolicyRow } from './store.ts';
import type { ModelTransport } from './transport.ts';

export interface RegistryContext {
  requestId: string;
  traceId?: string;
}

export interface RegistryRuntime {
  policy: DecideOptions;
  /** Close door of the vault (`provider.*` secrets only). */
  secrets: ProviderVault | null;
  transports: Partial<Record<ProviderKind, ModelTransport>>;
  now: () => Date;
}

/** The provider identifier enters the secret id (`provider.<id>`, up to 128): so the limit is 100. */
export const providerIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** The key goes in an HTTP header: ASCII printable, without space or control. */
const apiKeyPattern = /^[\x21-\x7e]{1,4096}$/;
/** How long the key value is in the process writing record after visa (SEC-11). */
export const secretRedactionMillis = 600_000;

const invalid = (field: string, reason: 'required' | 'invalid' | 'conflict' = 'invalid'): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason }]);
const conflict = (field: string): Refusal => new Refusal(409, 'revision_conflict', [{ field, reason: 'conflict' }]);

/** Reference to a session scope resource, in the form PolicyCheck requests. */
const policyRef = (session: TenantSession, workspaceId: string, kind: string, id: string, version = 'current'): ResourceRef => ({ tenantId: session.tenantId, workspaceId, kind, id, version });

async function authorize(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, resource: ResourceRef, operation: string, context: RegistryContext, onDeny: () => Denied = hidden): Promise<PolicyDecision | Denied> {
  const { decision } = await decideAndAudit(
    session,
    identity,
    { resource, operation, purpose: identity.principal.purpose },
    context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId },
    { ...rt.policy, now: rt.now },
  );
  return decision.allow ? decision : onDeny();
}

function validRequest<T>(name: 'ProviderRequest' | 'ModelRequest' | 'RoutingPolicyRequest', body: unknown): T {
  if (!isValid(name, body)) throw invalid('body');
  return body as T;
}

interface Mutation<T> {
  operation: string;
  kind: 'provider' | 'model' | 'routing-policy';
  id: string;
  /** Full request (enters the digest of idempotence). */
  request: unknown;
  key: string;
  /** null = creation; otherwise, the current number that the client read (If-Match). */
  expected: number | null;
  head: () => Promise<number | null>;
  /** Save the next revision/version and return the result, the version label and what the track records (no secret values). */
  write: (next: number) => Promise<{ result: T; label: string; payload: unknown }>;
}

/** Common skeleton: politics, idempotence, serialization by resource, compare-and-swap of the current number, trail. */
async function mutate<T>(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, spec: Mutation<T>, context: RegistryContext, preflight?: () => Promise<void>): Promise<T | Denied> {
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  if (spec.expected !== null && (!Number.isSafeInteger(spec.expected) || spec.expected < 1)) throw invalid('if-match');
  if (spec.expected !== null && (await spec.head()) === null) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, spec.kind, spec.id), spec.expected === null ? 'create' : 'write', context, spec.expected === null ? () => new Denied(403, 'forbidden') : hidden);
  if (decision instanceof Denied) return decision;
  // Off-loaded capacity refuses after authorization (who can't create gets the 403 always) and before recording anything.
  await preflight?.();
  const payloadDigest = digest({ workspaceId, id: spec.id, expected: spec.expected, request: spec.request });
  const started = await beginIdempotent<T>(session, principal.subjectId, spec.operation, spec.key, payloadDigest);
  if (started.replay) return started.replay;
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`models-${spec.kind}\n${session.tenantId}\n${workspaceId}\n${spec.id}`]);
  const head = await spec.head();
  if (spec.expected === null && head !== null) throw conflict('id');
  if (spec.expected !== null && head === null) return hidden();
  if (spec.expected !== null && head !== spec.expected) throw conflict('if-match');
  const next = (head ?? 0) + 1;
  const { result, label, payload } = await spec.write(next).catch((error: unknown) => {
    // The primary key is compare-and-swap: two competing recordings of the same number, the second loses.
    if ((error as { code?: string }).code === '23505') throw conflict('id');
    throw error;
  });
  await record(session, {
    principal, operation: spec.operation, resource: { kind: spec.kind, id: spec.id, version: label }, decision: 'allowed', policyVersion: decision.policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload,
  });
  await finishIdempotent(session, principal.subjectId, spec.operation, spec.key, payloadDigest, result);
  return result;
}

// ---------------------------------------------------------------------------------------------------------------- provedores

function checkEndpoint(rt: RegistryRuntime, kind: ProviderKind, endpoint: string): void {
  const transport = rt.transports[kind];
  // Without an adapter configured for the type, the provider could not be used: the capacity does not exist in this installation.
  if (!transport) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.kind', reason: 'unsupported' }]);
  try {
    transport.checkEndpoint(endpoint);
  } catch (error) {
    if (error instanceof RouteRefusal) throw new Refusal(400, 'invalid_schema', [{ field: 'body.endpoint', reason: 'denied' }]);
    throw error;
  }
}

/** Solves the credentials of the new revision: Missing `apiKey` keeps the current, null removes, text records a new revision in the vault. */
/** Request Digest for Idempotence: Key enters by HMAC with installation key (even request, even digest; value never turns hash pure in database). */
function digestable(rt: RegistryRuntime, body: ProviderRequest): ProviderRequest {
  if (typeof body.apiKey !== 'string') return body;
  return { ...body, apiKey: `hmac:${createHmac('sha256', rt.policy.versionKey).update(`models-api-key
${body.apiKey}`).digest('hex')}` };
}

async function credentialFor(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, providerId: string, revision: number, apiKey: string | null | undefined, current: SecretRef | null, context: RegistryContext): Promise<SecretRef | null> {
  if (apiKey === undefined) return current;
  if (apiKey === null) {
    await retire(rt, session, identity, current, context);
    return null;
  }
  if (!apiKeyPattern.test(apiKey)) throw invalid('body.apiKey');
  if (!rt.secrets || !rt.secrets.isOpen) throw new Refusal(503, 'dependency_unavailable', [{ field: 'body.apiKey', reason: 'unsupported' }]);
  // The key becomes known of the process: any log, error or span containing it is written. Full record = refusal (closed failure).
  if (!registerSecret(apiKey, { ttlMs: secretRedactionMillis })) throw new Refusal(503, 'dependency_unavailable', [{ field: 'body.apiKey', reason: 'unsupported' }]);
  const created = await rt.secrets.put(session, { actor: identity.principal, requestId: context.requestId }, { workspaceId: identity.principal.workspaceId, id: `${providerSecretPrefix}${providerId}`, revision: String(revision), value: apiKey });
  await retire(rt, session, identity, current, context);
  return created;
}

/** The previous revision of the key ceases to hold (changed or withdrawn): whoever still held it (a call in progress) fails at the next conference. */
async function retire(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, previous: SecretRef | null, context: RegistryContext): Promise<void> {
  if (previous && rt.secrets) await rt.secrets.revoke(session, { actor: identity.principal, requestId: context.requestId }, identity.principal.workspaceId, previous);
}

async function writeProvider(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, providerId: string, body: ProviderRequest, revision: number, current: SecretRef | null, context: RegistryContext): Promise<{ result: Provider; label: string; payload: unknown }> {
  const { principal } = identity;
  const credential = await credentialFor(rt, session, identity, providerId, revision, body.apiKey, current, context);
  await session.query(
    `INSERT INTO tess.providers (tenant_id, workspace_id, provider_id, revision, kind, endpoint, credential, regions, retention, allowed, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [session.tenantId, principal.workspaceId, providerId, revision, body.kind, body.endpoint, credential === null ? null : JSON.stringify(credential), JSON.stringify([...new Set(body.regions)]), body.retention, body.allowed, principal.subjectId]);
  const row = (await currentProvider(session, principal.workspaceId, providerId))!;
  const result = toProvider(session.tenantId, principal.workspaceId, row);
  // The trail records what has changed, never the value of the key: only if there is a credential and what revision of the secret.
  return { result, label: providerVersionLabel, payload: { revision, kind: body.kind, endpointHost: new URL(body.endpoint).hostname, regions: result.regions, retention: result.retention, allowed: result.allowed, credential: credential === null ? null : { id: credential.id, revision: credential.revision } } };
}

/** POST /v1/providers: Creates the provider in revision 1. */
export async function createProvider(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: RegistryContext): Promise<Provider | Denied> {
  const body = validRequest<ProviderRequest>('ProviderRequest', request);
  if (body.id === undefined) throw invalid('body.id', 'required');
  const providerId = body.id;
  if (!providerIdPattern.test(providerId)) throw invalid('body.id');
  const workspaceId = identity.principal.workspaceId;
  // The address conference runs after authorization: anyone who cannot create a provider learns nothing from the installation lists (without oracle 400 x 403).
  return mutate<Provider>(rt, session, identity, {
    operation: 'models.provider.create', kind: 'provider', id: providerId, request: digestable(rt, body), key, expected: null,
    head: async () => (await currentProvider(session, workspaceId, providerId))?.revision ?? null,
    write: revision => writeProvider(rt, session, identity, providerId, body, revision, null, context),
  }, context, async () => checkEndpoint(rt, body.kind, body.endpoint));
}

/** POST /v1/providers/{id}/revisions: the next revision (`expectedRevision` is the one the client read). */
export async function reviseProvider(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, providerId: string, request: unknown, expectedRevision: number, key: string, context: RegistryContext): Promise<Provider | Denied> {
  const body = validRequest<ProviderRequest>('ProviderRequest', request);
  if (!providerIdPattern.test(providerId)) return hidden();
  if (body.id !== undefined && body.id !== providerId) throw invalid('body.id');
  const workspaceId = identity.principal.workspaceId;
  return mutate<Provider>(rt, session, identity, {
    operation: 'models.provider.revise', kind: 'provider', id: providerId, request: digestable(rt, body), key, expected: expectedRevision,
    head: async () => (await currentProvider(session, workspaceId, providerId))?.revision ?? null,
    write: async revision => {
      const previous = await currentProvider(session, workspaceId, providerId);
      if (previous?.credential && body.apiKey === undefined && new URL(previous.endpoint).origin !== new URL(body.endpoint).origin) throw invalid('body.apiKey');
      return writeProvider(rt, session, identity, providerId, body, revision, previous?.credential ?? null, context);
    },
  }, context, async () => checkEndpoint(rt, body.kind, body.endpoint));
}

/** Display name of who created (e-mail of the workspace account, like other lists); null if the account is not person or no longer exists. */
async function withCreatorName<T extends { createdBy?: string }>(session: TenantSession, workspaceId: string, value: T): Promise<T & { createdByName?: string | null }> {
  if (!value.createdBy) return value;
  return { ...value, createdByName: await workspacePrincipalEmail(session, workspaceId, value.createdBy) };
}

/** GET /v1/providers/{id}: the current revision. */
export async function getProvider(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, providerId: string, context: RegistryContext): Promise<Provider | Denied> {
  const workspaceId = identity.principal.workspaceId;
  if (!providerIdPattern.test(providerId)) return hidden();
  const row = await currentProvider(session, workspaceId, providerId);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'provider', providerId), 'read', context);
  if (decision instanceof Denied) return decision;
  return withCreatorName(session, workspaceId, toProvider(session.tenantId, workspaceId, row));
}

// ----- Models

async function checkModel(session: TenantSession, workspaceId: string, body: ModelRequest): Promise<void> {
  const provider = body.provider;
  if (provider.tenantId !== session.tenantId || provider.workspaceId !== workspaceId || provider.kind !== 'provider' || provider.version !== providerVersionLabel) throw invalid('body.provider');
  if (!(await currentProvider(session, workspaceId, provider.id))) throw invalid('body.provider', 'conflict');
  if (body.price.inputPerMillion === null) return; // Both null: rate administered by the provider.
  try {
    money(body.price.inputPerMillion);
    money(body.price.outputPerMillion);
  } catch {
    throw invalid('body.price');
  }
}

async function writeModel(session: TenantSession, identity: ResolvedIdentity, modelId: string, body: ModelRequest, version: number): Promise<{ result: Model; label: string; payload: unknown }> {
  const { principal } = identity;
  await session.query(
    `INSERT INTO tess.models (tenant_id, workspace_id, model_id, version, provider, provider_id, provider_model_id, provider_revision, reproducibility, capabilities, context_tokens, price, allowed, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [session.tenantId, principal.workspaceId, modelId, version, JSON.stringify(body.provider), body.provider.id, body.providerModelId, body.providerRevision, body.reproducibility, JSON.stringify([...new Set(body.capabilities)]), body.contextTokens, JSON.stringify(body.price), body.allowed, principal.subjectId]);
  const result = toModel(session.tenantId, principal.workspaceId, (await currentModel(session, principal.workspaceId, modelId, version))!);
  return { result, label: result.ref.version, payload: { version, provider: body.provider.id, providerModelId: body.providerModelId, reproducibility: body.reproducibility, contextTokens: body.contextTokens, price: body.price, allowed: body.allowed } };
}

/** POST /v1/models: creates the template in v1 version. */
export async function createModel(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: RegistryContext): Promise<Model | Denied> {
  const body = validRequest<ModelRequest>('ModelRequest', request);
  if (body.id === undefined) throw invalid('body.id', 'required');
  const modelId = body.id;
  const workspaceId = identity.principal.workspaceId;
  return mutate<Model>(rt, session, identity, {
    operation: 'models.model.create', kind: 'model', id: modelId, request: body, key, expected: null,
    head: async () => (await currentModel(session, workspaceId, modelId))?.version ?? null,
    write: async version => { await checkModel(session, workspaceId, body); return writeModel(session, identity, modelId, body, version); },
  }, context);
}

/** POST /v1/models/{id}/versions: the next version (`expectedVersion` is the current number that the client has read). */
export async function reviseModel(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, modelId: string, request: unknown, expectedVersion: number, key: string, context: RegistryContext): Promise<Model | Denied> {
  const body = validRequest<ModelRequest>('ModelRequest', request);
  if (!idPattern.test(modelId)) return hidden();
  if (body.id !== undefined && body.id !== modelId) throw invalid('body.id');
  const workspaceId = identity.principal.workspaceId;
  return mutate<Model>(rt, session, identity, {
    operation: 'models.model.revise', kind: 'model', id: modelId, request: body, key, expected: expectedVersion,
    head: async () => (await currentModel(session, workspaceId, modelId))?.version ?? null,
    write: async version => { await checkModel(session, workspaceId, body); return writeModel(session, identity, modelId, body, version); },
  }, context);
}

/**
 * * DELETE /v1/ai-gateway/models/{id}: deletes the model and its own policy (`gateway.<id>`). Nothing is deleted: the deletion is the next version,
 * marked, and the invocation ledger continues pointing to the previous ones. Refuses (409) while another policy or agent uses the model.
 */
export async function deleteModel(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, modelId: string, expectedVersion: number, key: string, context: RegistryContext): Promise<{ deleted: true } | Denied> {
  if (!idPattern.test(modelId)) return hidden();
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw invalid('if-match');
  const { principal } = identity, { workspaceId } = principal, operation = 'models.model.delete', ownPolicyId = `gateway.${modelId}`;
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'model', modelId), 'delete', context);
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, id: modelId, expected: expectedVersion });
  const started = await beginIdempotent<{ deleted: true }>(session, principal.subjectId, operation, key, payloadDigest);
  if (started.replay) return started.replay;
  // Same order of gateway creation locks: access rules, then model and policy.
  for (const lock of [`policies\n${session.tenantId}\n${workspaceId}`, `models-model\n${session.tenantId}\n${workspaceId}\n${modelId}`, `models-routing-policy\n${session.tenantId}\n${workspaceId}\n${ownPolicyId}`]) {
    await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lock]);
  }
  const model = await currentModel(session, workspaceId, modelId);
  if (!model) return hidden();
  if (model.version !== expectedVersion) throw conflict('if-match');
  const uses = await modelUses(session, workspaceId, modelId, ownPolicyId);
  if (uses.policies || uses.agents) {
    throw new Refusal(409, 'revision_conflict', [...(uses.policies ? [{ field: 'routing-policies', reason: 'conflict' as const }] : []), ...(uses.agents ? [{ field: 'agents', reason: 'conflict' as const }] : [])]);
  }
  await session.query(
    `INSERT INTO tess.models (tenant_id, workspace_id, model_id, version, provider, provider_id, provider_model_id, provider_revision, reproducibility, capabilities, context_tokens, price, allowed, created_by, deleted)
     SELECT tenant_id, workspace_id, model_id, version + 1, provider, provider_id, provider_model_id, provider_revision, reproducibility, capabilities, context_tokens, price, false, $5, true
     FROM tess.models WHERE tenant_id = $1 AND workspace_id = $2 AND model_id = $3 AND version = $4`, [session.tenantId, workspaceId, modelId, model.version, principal.subjectId]);
  const policy = await currentPolicy(session, workspaceId, ownPolicyId);
  if (policy) {
    await session.query(
      `INSERT INTO tess.routing_policies (tenant_id, workspace_id, policy_id, version, mode, allowed_models, regions, retention, external_context_allowed, budget_usd, rules, created_by, deleted)
       SELECT tenant_id, workspace_id, policy_id, version + 1, mode, allowed_models, regions, retention, external_context_allowed, budget_usd, rules, $5, true
       FROM tess.routing_policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3 AND version = $4`, [session.tenantId, workspaceId, ownPolicyId, policy.version, principal.subjectId]);
  }
  await record(session, {
    principal, operation, resource: { kind: 'model', id: modelId, version: versionLabel(model.version) }, decision: 'allowed', policyVersion: decision.policyVersion,
    requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { policy: policy ? ownPolicyId : null },
  });
  const result = { deleted: true } as const;
  await finishIdempotent(session, principal.subjectId, operation, key, payloadDigest, result);
  return result;
}

/** GET /v1/models/{id}: the current version. */
export async function getModel(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, modelId: string, context: RegistryContext): Promise<Model | Denied> {
  const workspaceId = identity.principal.workspaceId;
  if (!idPattern.test(modelId)) return hidden();
  const row = await currentModel(session, workspaceId, modelId);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'model', modelId), 'read', context);
  if (decision instanceof Denied) return decision;
  return withCreatorName(session, workspaceId, toModel(session.tenantId, workspaceId, row));
}

// ---------------------------------------------------------------------------------------------------------------- Policies

/** Jev, OpenAI Decisions and external decision maker remain off (automode is local Auto, ADR-27): request that you use them is refused with 422 and the field you requested. */
function refuseDisabledDeciders(body: RoutingPolicyRequest): void {
  const field = (body.allowedDeciders?.length ?? 0) > 0 ? 'body.allowedDeciders' : body.decider != null ? 'body.decider' : null;
  if (field !== null) throw new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);
}

async function checkPolicy(session: TenantSession, workspaceId: string, body: RoutingPolicyRequest): Promise<void> {
  const ids = new Set<string>();
  for (const model of body.allowedModels) {
    const number = versionNumber(model.version);
    if (model.tenantId !== session.tenantId || model.workspaceId !== workspaceId || model.kind !== 'model' || number === null || ids.has(model.id)) throw invalid('body.allowedModels');
    ids.add(model.id);
    // The list sets the VERSION of the model: only the current one is useful (the old one would never be a candidate).
    if ((await currentModel(session, workspaceId, model.id))?.version !== number) throw invalid('body.allowedModels', 'conflict');
  }
  if (body.rules?.providerManagedModel && !ids.has(body.rules.providerManagedModel)) throw invalid('body.rules.providerManagedModel', 'conflict');
  for (const pinned of Object.values(body.rules?.pinnedByMode ?? {})) if (!ids.has(pinned)) throw invalid('body.rules', 'conflict');
  // Auto and reserve: only models from the policy list itself (ADR-27).
  for (const id of [...(body.rules?.fallbackOrder ?? []), ...Object.keys(body.rules?.modelTiers ?? {})]) if (!ids.has(id)) throw invalid('body.rules', 'conflict');
  // Serving endpoints (SRV-02/03): Endpoint and entity templates are from the policy list; whole percentages add up to 100. Closed error, nothing is saved.
  for (const [endpoint, served] of Object.entries(body.rules?.servedEndpoints ?? {})) {
    if (!ids.has(endpoint)) throw invalid('body.rules.servedEndpoints', 'conflict');
    const problem = servedProblem(served.entities);
    if (problem !== null) throw invalid(`body.rules.servedEndpoints.${endpoint}.${problem === 'traffic_sum' || problem === 'trafficPercentage' ? 'trafficPercentage' : 'entities'}`);
    if (!served.entities.every(entity => ids.has(entity.model))) throw invalid(`body.rules.servedEndpoints.${endpoint}.entities`, 'conflict');
  }
  // AI Gateway (SRV-05/06/07/09): the endpoint is from the policy list; limits without repeating key and with calls or tokens. Closed error, nothing is saved.
  for (const [endpoint, config] of Object.entries(body.rules?.gateway ?? {})) {
    if (!ids.has(endpoint)) throw invalid('body.rules.gateway', 'conflict');
    if (gatewayProblem(config, endpoint) !== null) throw invalid(`body.rules.gateway.${endpoint}.${config.guardrails ? 'guardrails' : 'rateLimits'}`);
    if (config.guardrails?.safetyModel !== undefined && !ids.has(config.guardrails.safetyModel)) throw invalid(`body.rules.gateway.${endpoint}.guardrails.safetyModel`, 'conflict');
  }
  try {
    money(body.budgetUsd);
  } catch {
    throw invalid('body.budgetUsd');
  }
}

async function writePolicy(session: TenantSession, identity: ResolvedIdentity, policyId: string, request: RoutingPolicyRequest, version: number): Promise<{ result: RoutingPolicy; label: string; payload: unknown }> {
  const { principal } = identity;
  // The version of each endpoint is from the server: it only goes up when entities change in relation to the previous version of the policy.
  const before = version > 1 ? await currentPolicy(session, principal.workspaceId, policyId) : null;
  const rules = stampVersions(request.rules, before === null ? null : before.rules);
  const body: RoutingPolicyRequest = rules === undefined ? request : { ...request, rules };
  await session.query(
    `INSERT INTO tess.routing_policies (tenant_id, workspace_id, policy_id, version, mode, allowed_models, regions, retention, external_context_allowed, budget_usd, rules, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [session.tenantId, principal.workspaceId, policyId, version, body.mode, JSON.stringify(body.allowedModels), JSON.stringify([...new Set(body.regions)]), body.retention, body.externalContextAllowed, body.budgetUsd, body.rules ? JSON.stringify(body.rules) : null, principal.subjectId]);
  const row = (await currentPolicy(session, principal.workspaceId, policyId)) as PolicyRow;
  const result = toPolicy(session.tenantId, principal.workspaceId, row);
  return { result, label: result.ref.version, payload: { version, mode: body.mode, allowedModels: body.allowedModels.map(model => `${model.id}@${model.version}`), regions: result.regions, retention: result.retention, externalContextAllowed: result.externalContextAllowed, budgetUsd: result.budgetUsd, rules: body.rules ?? null } };
}

/** POST /v1/routing-policies: creates the policy in v1 version. */
export async function createRoutingPolicy(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: RegistryContext): Promise<RoutingPolicy | Denied> {
  const body = validRequest<RoutingPolicyRequest>('RoutingPolicyRequest', request);
  if (body.id === undefined) throw invalid('body.id', 'required');
  const policyId = body.id;
  const workspaceId = identity.principal.workspaceId;
  return mutate<RoutingPolicy>(rt, session, identity, {
    operation: 'models.policy.create', kind: 'routing-policy', id: policyId, request: body, key, expected: null,
    head: async () => (await currentPolicy(session, workspaceId, policyId))?.version ?? null,
    write: async version => { await checkPolicy(session, workspaceId, body); return writePolicy(session, identity, policyId, body, version); },
  }, context, async () => refuseDisabledDeciders(body));
}

/** POST /v1/routing-policies/{id}/versions: the next version (the edited rule becomes new version; the previous one is in the history). */
export async function reviseRoutingPolicy(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, policyId: string, request: unknown, expectedVersion: number, key: string, context: RegistryContext): Promise<RoutingPolicy | Denied> {
  const body = validRequest<RoutingPolicyRequest>('RoutingPolicyRequest', request);
  if (!idPattern.test(policyId)) return hidden();
  if (body.id !== undefined && body.id !== policyId) throw invalid('body.id');
  const workspaceId = identity.principal.workspaceId;
  return mutate<RoutingPolicy>(rt, session, identity, {
    operation: 'models.policy.revise', kind: 'routing-policy', id: policyId, request: body, key, expected: expectedVersion,
    head: async () => (await currentPolicy(session, workspaceId, policyId))?.version ?? null,
    write: async version => { await checkPolicy(session, workspaceId, body); return writePolicy(session, identity, policyId, body, version); },
  }, context, async () => refuseDisabledDeciders(body));
}

/** GET /v1/routing-policies/{id}: the current version. */
export async function getRoutingPolicy(rt: RegistryRuntime, session: TenantSession, identity: ResolvedIdentity, policyId: string, context: RegistryContext): Promise<RoutingPolicy | Denied> {
  const workspaceId = identity.principal.workspaceId;
  if (!idPattern.test(policyId)) return hidden();
  const row = await currentPolicy(session, workspaceId, policyId);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'routing-policy', policyId), 'read', context);
  if (decision instanceof Denied) return decision;
  return withCreatorName(session, workspaceId, toPolicy(session.tenantId, workspaceId, row));
}
