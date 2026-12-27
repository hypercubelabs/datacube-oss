// Real PostgreSQL router test world: two tenants, application role (datacube_app, without BYPASSRLS), policy rules
// published along the product path (publishPolicy), secret vault with test key, synthetic destinations in process that count
// connections and bytes (cloud, location and a forbidden) and the registration mounted by the SERVICE (producers, models and policy), as the administrator would do.
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Database, TenantSession } from '@datacube/db';
import type { Budget, ResourceRef, Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { createSecrets, keyEntryOf, providerVault } from '@datacube/secrets';
import type { SecretsService } from '@datacube/secrets';
import { unwrap } from '@datacube/catalog';
import { createCloudTransport, createLlamaTransport, createModelRouter } from '../../src/index.ts';
import type { InvokeInput, ModelRouter, ModelRouterOptions, WithScope } from '../../src/index.ts';
import { PROMPT, canary, chatReply, labEgress, reply } from '../../src/testing.ts';
import type { Canary } from '../../src/testing.ts';

export const A = 'tenant-a';
export const B = 'tenant-b';
export const WS = 'ws';
/** The cloud provider key in the tests. It must appear only in the Authorization header of the call to the provider. */
export const SENTINEL_KEY = 'sk-sentinela-do-roteador-9f8e7d6c5b4a';

export const principal = (subject: string, tenant = A, groups: string[] = [], kind: Principal['subjectKind'] = 'human'): Principal => ({
  tenantId: tenant,
  workspaceId: WS,
  subjectId: subject,
  subjectKind: kind,
  groups,
  purpose: 'interactive',
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
export const identityOf = (who: Principal, delegate: ResolvedIdentity['delegate'] = null): ResolvedIdentity => ({ principal: who, delegate, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
export const admin = (tenant = A): ResolvedIdentity => identityOf(principal('admin', tenant, ['admins']));
export const analyst = (tenant = A, subject = 'ana'): ResolvedIdentity => identityOf(principal(subject, tenant, ['analysts']));
export const outsider = (tenant = A): ResolvedIdentity => identityOf(principal('bob', tenant, []));

export const ref = (tenant: string, kind: string, id: string, version = 'v1'): ResourceRef => ({ tenantId: tenant, workspaceId: WS, kind, id, version });
export const budget: Budget = { cpuMillis: 1000, memoryBytes: 1_000_000, timeoutSeconds: 30, inputBytes: 1_000_000, outputBytes: 1_000_000, egressHosts: ['127.0.0.1'], maxCalls: 3 };
export const input = (tenant = A, changes: Partial<InvokeInput> = {}): InvokeInput => ({
  policy: 'default', mode: 'ask', classification: 'internal', messages: [{ role: 'user', content: PROMPT }], maxOutputTokens: 64,
  agent: ref(tenant, 'agent', 'agente-1'), conversation: ref(tenant, 'conversation', 'conversa-1'), promptTemplate: ref(tenant, 'prompt-template', 'modelo-1'), budget, ...changes,
});

export const ctx = { requestId: 'req-roteador' };

export interface World {
  testDb: TestDb;
  app: Database;
  secrets: SecretsService;
  versionKey: Buffer;
  cloud: Canary;
  local: Canary;
  forbidden: Canary;
  /** Cloud destination behavior: the handler consults before responding. */
  behavior: { cloud: 'ok' | 'fail-once' | 'no-usage' | 'slow'; onCloud?: () => void | Promise<void> };
  router: ModelRouter;
  /** Create another router with the same parts (to change the instrumented database, log or clock). */
  routerWith(extra: Partial<ModelRouterOptions>): ModelRouter;
  run<T>(tenant: string, fn: (session: TenantSession) => Promise<T>): Promise<T>;
  auth(tenant: string, identity: ResolvedIdentity): WithScope;
  rule(tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>): Promise<void>;
  /** Tenant providers, models and `default` policy, created by the service as the administrator. */
  seed(tenant: string): Promise<void>;
  close(): Promise<void>;
}

export async function buildWorld(): Promise<World> {
  const testDb = await createTestDb();
  const app = testDb.openApp(8);
  const versionKey = randomBytes(32);
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  const behavior: World['behavior'] = { cloud: 'ok' };
  const forbidden = await canary((_p, res) => reply(res, chatReply('proibido')));
  const cloud = await canary(async (_p, res) => {
    await behavior.onCloud?.();
    if (behavior.cloud === 'fail-once') { behavior.cloud = 'ok'; reply(res, { error: 'indisponível' }, 503); }
    else if (behavior.cloud === 'no-usage') reply(res, chatReply('Resposta sem uso informado.', null));
    else if (behavior.cloud === 'slow') await new Promise(resolve => setTimeout(resolve, 400)).then(() => reply(res, chatReply()));
    else reply(res, chatReply('Resposta do provedor em nuvem (canário).'));
  });
  // The AI Guardrails (SRV-08) security classifier is also a gateway model: the local canary responds SAFE, or UNSAFE when the text brings EXPLOSIVO.
  const local = await canary((p, res) => {
    const text = JSON.stringify(p);
    if (text.includes('content safety classifier')) reply(res, chatReply(text.includes('EXPLOSIVO') ? 'UNSAFE' : 'SAFE', { prompt_tokens: 30, completion_tokens: 1 }));
    else reply(res, chatReply('Resposta do modelo local (canário).', { prompt_tokens: 10, completion_tokens: 6 }));
  });
  const egress = labEgress([cloud.port, local.port, forbidden.port]);
  const transports = { hosted: createCloudTransport({ egress }), local: createLlamaTransport({ egress }) };
  const make = (extra: Partial<ModelRouterOptions> = {}): ModelRouter => createModelRouter({ policy: { versionKey }, db: app, secrets: providerVault(secrets), transports, attemptTimeoutMs: 5000, ...extra });
  const router = make();
  const installer = (tenant: string): Principal => principal('system-installer', tenant, [], 'service');
  const run = <T>(tenant: string, fn: (session: TenantSession) => Promise<T>) => app.withTenant(tenant, fn);
  const rule = (tenant: string, spec: Omit<PolicyRuleInput, 'workspaceId'>) => run(tenant, s => publishPolicy(s, { actor: installer(tenant), requestId: 'seed' }, { ...spec, workspaceId: WS })).then(() => undefined);
  const auth = (tenant: string, identity: ResolvedIdentity): WithScope => fn => app.withTenant(tenant, session => fn({ session, identity }), { subject: identity.principal.subjectId });
  for (const tenant of [A, B]) {
    for (const kind of ['provider', 'model', 'routing-policy']) await rule(tenant, { policyId: `admins-${kind}`, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations: ['create', 'write', 'read'] });
    await rule(tenant, { policyId: 'analysts-invoke', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'model' }, operations: ['invoke'] });
    await rule(tenant, { policyId: 'analysts-read-own', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'model-invocation' }, operations: ['read'] });
    await rule(tenant, { policyId: 'admins-read-any', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'model-invocation' }, operations: ['read', 'read-any'] });
  }
  const seed = async (tenant: string): Promise<void> => {
    const as = admin(tenant);
    await run(tenant, async s => {
      unwrap(await router.createProvider(s, as, { id: 'cloud-eu', kind: 'hosted', endpoint: cloud.endpoint, regions: ['eu'], retention: 'none', allowed: true, apiKey: SENTINEL_KEY }, 'k-prov-cloud', ctx));
      unwrap(await router.createProvider(s, as, { id: 'local-llm', kind: 'local', endpoint: local.endpoint, regions: ['eu'], retention: 'none', allowed: true }, 'k-prov-local', ctx));
      unwrap(await router.createModel(s, as, { id: 'm-local', provider: ref(tenant, 'provider', 'local-llm'), providerModelId: 'qwen2.5-0.5b-instruct', providerRevision: 'q4-k-m', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 4096, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-22T00:00:00Z' }, allowed: true }, 'k-mod-local', ctx));
      unwrap(await router.createModel(s, as, { id: 'm-cloud', provider: ref(tenant, 'provider', 'cloud-eu'), providerModelId: 'vendor/modelo-x', providerRevision: null, reproducibility: 'provider_unversioned', capabilities: ['text'], contextTokens: 100000, price: { currency: 'USD', inputPerMillion: '1', outputPerMillion: '2', observedAt: '2026-10-22T00:00:00Z' }, allowed: true }, 'k-mod-cloud', ctx));
      unwrap(await router.createRoutingPolicy(s, as, { id: 'default', mode: 'rules', allowedModels: [ref(tenant, 'model', 'm-local'), ref(tenant, 'model', 'm-cloud')], regions: ['eu'], retention: 'none', externalContextAllowed: false, budgetUsd: '1', rules: { pinnedByMode: { ask: 'm-cloud', explain: 'm-cloud', act: 'm-cloud' } } }, 'k-policy', ctx));
    });
  };
  return {
    testDb, app, secrets, versionKey, cloud, local, forbidden, behavior, router, routerWith: make, run, auth, rule, seed,
    async close() {
      await Promise.all([cloud.close(), local.close(), forbidden.close()]);
      await testDb.drop();
    },
  };
}
