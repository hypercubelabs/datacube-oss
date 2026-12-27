// Reading schema tess tables and mapping line -> contract v1. Here there is no policy or audit: who reads decides before.
// Provider has REVIEW (ref.version fixed 'v1', the counter is in `revision`); model and policy have VERSION (ref.version = `v<n>`).
// The current of each is the most numerous. Model and policy excluded (DAT-217) have `deleted` in the version of the highest number: there is no current.
import { assertValid } from '@datacube/contracts-ts';
import type { Model, Provider, ResourceRef, RoutingPolicy, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';

export const providerVersionLabel = 'v1';
export const versionLabel = (versionNo: number): string => `v${versionNo}`;
/** Version number of a ref `v<n>`; null if the text is not so. */
export function versionNumber(label: string): number | null {
  const match = /^v([1-9][0-9]{0,8})$/.exec(label);
  return match ? Number(match[1]) : null;
}

export interface ProviderRow {
  provider_id: string;
  revision: number;
  kind: Provider['kind'];
  endpoint: string;
  credential: SecretRef | null;
  regions: string[];
  retention: Provider['retention'];
  allowed: boolean;
  created_by?: string;
}

export interface ModelRow {
  model_id: string;
  version: number;
  provider: ResourceRef;
  provider_id: string;
  provider_model_id: string;
  provider_revision: string | null;
  reproducibility: Model['reproducibility'];
  capabilities: Model['capabilities'];
  context_tokens: number;
  price: Model['price'];
  allowed: boolean;
  created_by?: string;
}

export interface PolicyRow {
  policy_id: string;
  version: number;
  mode: 'fixed' | 'rules' | 'automatic';
  allowed_models: ResourceRef[];
  regions: string[];
  retention: RoutingPolicy['retention'];
  external_context_allowed: boolean;
  budget_usd: string;
  rules: RoutingPolicy['rules'] | null;
  created_by?: string;
}

// Whoever created = who recorded the first revision/version (the following are editions); the table already kept `created_by`, the contract did not show it.
const firstAuthor = (table: string, key: string, order: string): string => `(SELECT f.created_by FROM tess.${table} f WHERE f.tenant_id = ${table}.tenant_id AND f.workspace_id = ${table}.workspace_id AND f.${key} = ${table}.${key} ORDER BY f.${order} LIMIT 1) AS created_by`;
const providerColumns = `provider_id, revision, kind, endpoint, credential, regions, retention, allowed, ${firstAuthor('providers', 'provider_id', 'revision')}`;
const modelColumns = `model_id, version, provider, provider_id, provider_model_id, provider_revision, reproducibility, capabilities, context_tokens, price, allowed, ${firstAuthor('models', 'model_id', 'version')}`;
const policyColumns = `policy_id, version, mode, allowed_models, regions, retention, external_context_allowed, budget_usd, rules, ${firstAuthor('routing_policies', 'policy_id', 'version')}`;

/** Values that the F2 router saves as constants because the automatic mode (which uses them) is off and has no column. */
export const automaticOff = { minimumConfidence: 0.8, decisionTimeoutMillis: 250 } as const;

export function toProvider(tenantId: string, workspaceId: string, row: ProviderRow): Provider {
  return assertValid<Provider>('Provider', {
    ref: { tenantId, workspaceId, kind: 'provider', id: row.provider_id, version: providerVersionLabel },
    kind: row.kind,
    endpoint: row.endpoint,
    credential: row.credential,
    regions: row.regions,
    retention: row.retention,
    allowed: row.allowed,
    revision: row.revision,
    ...(row.created_by ? { createdBy: row.created_by } : {}),
  });
}

export function toModel(tenantId: string, workspaceId: string, row: ModelRow): Model {
  return assertValid<Model>('Model', {
    ref: { tenantId, workspaceId, kind: 'model', id: row.model_id, version: versionLabel(row.version) },
    provider: row.provider,
    providerModelId: row.provider_model_id,
    providerRevision: row.provider_revision,
    reproducibility: row.reproducibility,
    capabilities: row.capabilities,
    contextTokens: row.context_tokens,
    price: row.price,
    allowed: row.allowed,
    ...(row.created_by ? { createdBy: row.created_by } : {}),
  });
}

export function toPolicy(tenantId: string, workspaceId: string, row: PolicyRow): RoutingPolicy {
  return assertValid<RoutingPolicy>('RoutingPolicy', {
    ref: { tenantId, workspaceId, kind: 'routing-policy', id: row.policy_id, version: versionLabel(row.version) },
    mode: row.mode,
    automaticEnabled: row.mode === 'automatic',
    allowedModels: row.allowed_models,
    allowedDeciders: [],
    regions: row.regions,
    retention: row.retention,
    externalContextAllowed: row.external_context_allowed,
    decider: null,
    minimumConfidence: automaticOff.minimumConfidence,
    fallback: 'local_rules',
    decisionTimeoutMillis: automaticOff.decisionTimeoutMillis,
    budgetUsd: row.budget_usd,
    ...(row.rules ? { rules: row.rules } : {}),
    ...(row.created_by ? { createdBy: row.created_by } : {}),
  });
}

/** Existing revision of the provider (the largest number), or null. */
export async function currentProvider(session: TenantSession, workspaceId: string, providerId: string): Promise<ProviderRow | null> {
  const { rows } = await session.query<ProviderRow>(`SELECT ${providerColumns} FROM tess.providers WHERE tenant_id = $1 AND workspace_id = $2 AND provider_id = $3 ORDER BY revision DESC LIMIT 1`, [session.tenantId, workspaceId, providerId]);
  return rows[0] ?? null;
}

/** Current version of the model (the most numerous), or the requested one. */
export async function currentModel(session: TenantSession, workspaceId: string, modelId: string, version?: number): Promise<ModelRow | null> {
  const { rows } = version === undefined
    ? await session.query<ModelRow>(`SELECT * FROM (SELECT ${modelColumns}, deleted FROM tess.models WHERE tenant_id = $1 AND workspace_id = $2 AND model_id = $3 ORDER BY version DESC LIMIT 1) head WHERE NOT deleted`, [session.tenantId, workspaceId, modelId])
    : await session.query<ModelRow>(`SELECT ${modelColumns} FROM tess.models WHERE tenant_id = $1 AND workspace_id = $2 AND model_id = $3 AND version = $4`, [session.tenantId, workspaceId, modelId, version]);
  return rows[0] ?? null;
}

export async function currentPolicy(session: TenantSession, workspaceId: string, policyId: string): Promise<PolicyRow | null> {
  const { rows } = await session.query<PolicyRow>(`SELECT * FROM (SELECT ${policyColumns}, deleted FROM tess.routing_policies WHERE tenant_id = $1 AND workspace_id = $2 AND policy_id = $3 ORDER BY version DESC LIMIT 1) head WHERE NOT deleted`, [session.tenantId, workspaceId, policyId]);
  return rows[0] ?? null;
}

/** Identifiers of the current policies (the excluded ones stay out), in order; `prefix` cut by the beginning of the name. */
export async function livePolicyIds(session: TenantSession, workspaceId: string, limit: number, prefix = ''): Promise<string[]> {
  const { rows } = await session.query<{ id: string }>(
    `SELECT policy_id AS id FROM (SELECT DISTINCT ON (policy_id) policy_id, deleted FROM tess.routing_policies WHERE tenant_id = $1 AND workspace_id = $2 AND starts_with(policy_id, $4) ORDER BY policy_id, version DESC) head
     WHERE NOT deleted ORDER BY policy_id LIMIT $3`, [session.tenantId, workspaceId, limit, prefix]);
  return rows.map(row => row.id);
}

/** What still uses the model and therefore prevents exclusion: other policies that list it and agents attached to its own policy. */
export async function modelUses(session: TenantSession, workspaceId: string, modelId: string, ownPolicyId: string): Promise<{ policies: boolean; agents: boolean }> {
  const { rows } = await session.query<{ policies: boolean; agents: boolean }>(
    `SELECT EXISTS (
       SELECT FROM (SELECT DISTINCT ON (policy_id) policy_id, allowed_models, deleted FROM tess.routing_policies WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY policy_id, version DESC) p
       WHERE NOT p.deleted AND p.policy_id <> $4 AND p.allowed_models @> jsonb_build_array(jsonb_build_object('id', $3::text))
     ) AS policies, (
       EXISTS (SELECT FROM tess.genie_agents WHERE tenant_id = $1 AND workspace_id = $2 AND body #>> '{definition,modelPolicy}' = $4)
       OR EXISTS (SELECT FROM tess.studio_agents a WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.deleted_at IS NULL AND (a.body ->> 'modelPolicy' = $4 OR EXISTS (
         SELECT FROM tess.studio_agent_versions v WHERE v.tenant_id = a.tenant_id AND v.workspace_id = a.workspace_id AND v.agent_id = a.agent_id AND v.version = a.published_version AND v.definition ->> 'modelPolicy' = $4)))
       -- As versões publicadas do Agent Studio também são agentes da Tess (studio-*); as antigas não prendem o modelo.
       OR EXISTS (SELECT FROM (SELECT DISTINCT ON (agent_id) agent_id, body FROM tess.agents WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY agent_id, revision DESC) t
         WHERE t.agent_id NOT LIKE 'studio-%' AND t.body #>> '{spec,modelPolicy}' = $4)
       OR EXISTS (SELECT FROM tess.document_agents d WHERE d.tenant_id = $1 AND d.workspace_id = $2 AND d.deleted_at IS NULL AND (
         SELECT v.spec ->> 'policy' = $4 OR v.spec #>> '{model,id}' = $3 FROM tess.document_agent_versions v
         WHERE v.tenant_id = d.tenant_id AND v.workspace_id = d.workspace_id AND v.agent_id = d.agent_id ORDER BY v.version_no DESC LIMIT 1))
     ) AS agents`, [session.tenantId, workspaceId, modelId, ownPolicyId]);
  return rows[0]!;
}

/** Existing version of each model (the ones that exist). */
export async function currentModels(session: TenantSession, workspaceId: string, modelIds: readonly string[]): Promise<ModelRow[]> {
  if (modelIds.length === 0) return [];
  const { rows } = await session.query<ModelRow>(
    `SELECT * FROM (SELECT DISTINCT ON (model_id) ${modelColumns}, deleted FROM tess.models WHERE tenant_id = $1 AND workspace_id = $2 AND model_id = ANY($3::text[]) ORDER BY model_id, version DESC) head WHERE NOT deleted`,
    [session.tenantId, workspaceId, [...modelIds]]);
  return rows;
}

/** Current revision of each of the providers (those that exist). */
export async function currentProviders(session: TenantSession, workspaceId: string, providerIds: readonly string[]): Promise<ProviderRow[]> {
  if (providerIds.length === 0) return [];
  const { rows } = await session.query<ProviderRow>(
    `SELECT DISTINCT ON (provider_id) ${providerColumns} FROM tess.providers WHERE tenant_id = $1 AND workspace_id = $2 AND provider_id = ANY($3::text[]) ORDER BY provider_id, revision DESC`,
    [session.tenantId, workspaceId, [...providerIds]]);
  return rows;
}

/** Hosts of the model providers that policy allows, read from the installation record (without the person ACL). Used to
 * mount the output list of those who do not read the record; the router reapplies class, region, retention and budget in each call. */
export async function policyEgressHosts(session: TenantSession, workspaceId: string, policyId: string): Promise<string[]> {
  const policy = await currentPolicy(session, workspaceId, policyId);
  if (!policy) return [];
  const models = await currentModels(session, workspaceId, policy.allowed_models.map(m => m.id));
  const providers = await currentProviders(session, workspaceId, [...new Set(models.map(m => m.provider_id))]);
  return [...new Set(providers.map(p => new URL(p.endpoint).hostname))];
}

/**
 * * Explicit choice of model by person (ADR-27): only if the current policy connects `rules.allowPersonModelChoice` and the model is among the allowed
 * ones. Read the installation record, without ACL reading the policy (who chooses not to be able to read it); the router reapplies all filters in each call.
 */
export async function personModelAllowed(session: TenantSession, workspaceId: string, policyId: string, modelId: string): Promise<boolean> {
  const policy = await currentPolicy(session, workspaceId, policyId);
  return policy !== null && policy.rules?.allowPersonModelChoice === true && policy.allowed_models.some(m => m.id === modelId);
}
