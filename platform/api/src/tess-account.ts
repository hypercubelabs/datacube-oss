import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Denied, unwrap } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import { postJson, publicHttpsEgress } from '@datacube/ai-router';
import type { ModelRouter } from '@datacube/ai-router';
import type { IdentityScope } from './auth.ts';

export const tessOrigin = 'https://tess.hypercubelabs.xyz';
export const accountModel = 'tess-account';
const apiEndpoint = tessOrigin + '/v1';
type Owner = {tenantId: string; workspaceId: string; subjectId: string};
type ReturnTo = 'onboarding' | 'settings';
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const random = () => randomBytes(32).toString('base64url');
const scopeId = (owner: Owner) => createHash('sha256').update(JSON.stringify([owner.tenantId, owner.workspaceId])).digest('hex');
type Pending = {owner: Owner; browser: string; verifier: string; redirectUri: string; returnTo: ReturnTo; expires: number};

export function accountFlows(now = Date.now) {
  const flows = new Map<string, Pending>();
  return {
    start(owner: Owner, origin: string, returnTo: ReturnTo) {
      const base = new URL(origin);
      if (!(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname)))) {
        throw new Refusal(422, 'invalid_schema', [], {message:'Open Datacube over HTTPS to connect your Tess account.'});
      }
      for (const [state, flow] of flows) if (flow.expires <= now()) flows.delete(state);
      if (flows.size >= 2048) throw new Refusal(429, 'quota_exceeded');
      const state = random(), verifier = random(), browser = random();
      const redirectUri = base.origin + '/tess/connect/callback/' + scopeId(owner);
      const url = new URL('/connect', tessOrigin);
      url.search = new URLSearchParams({client:'datacube', redirect_uri:redirectUri, state, code_challenge:hash(verifier), code_challenge_method:'S256', name:'Datacube'}).toString();
      flows.set(state, {owner:{tenantId:owner.tenantId, workspaceId:owner.workspaceId, subjectId:owner.subjectId}, browser:hash(browser), verifier, redirectUri, returnTo, expires:now()+600_000});
      return {url:url.href, browser};
    },
    cancelWorkspace(owner: Owner) {
      for (const [state, flow] of flows) {
        if (flow.owner.tenantId === owner.tenantId && flow.owner.workspaceId === owner.workspaceId) flows.delete(state);
      }
    },
    consume(owner: Owner, state: string, browser: string, callback: string) {
      const f = flows.get(state);
      if (!f || f.expires <= now() || f.browser !== hash(browser) || new URL(f.redirectUri).pathname !== callback ||
        f.owner.tenantId !== owner.tenantId || f.owner.workspaceId !== owner.workspaceId || f.owner.subjectId !== owner.subjectId) {
        throw new Refusal(403, 'forbidden', [], {message:'The Tess connection expired or belongs to another workspace. Connect again.'});
      }
      flows.delete(state);
      return f;
    },
  };
}

export function tessEgress() {
  if (process.env.DATACUBE_MODELS_OFFLINE === 'true') throw new Refusal(503, 'dependency_unavailable');
  const hosts = (process.env.DATACUBE_MODEL_CLOUD_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase());
  const egress = publicHttpsEgress({hosts});
  egress.check(apiEndpoint);
  if (!process.env.DATACUBE_MODEL_EGRESS_PROXY) throw new Refusal(503,'dependency_unavailable');
  return egress;
}

export async function exchangeTessCode(flow: Pending, code: string) {
  const value = await postJson({endpoint:apiEndpoint, path:'/connect/token', method:'POST', egress:tessEgress(),
    proxy:process.env.DATACUBE_MODEL_EGRESS_PROXY, headers:{}, body:JSON.stringify({code,codeVerifier:flow.verifier,redirectUri:flow.redirectUri}),
    signal:AbortSignal.timeout(10_000), maxResponseBytes:16384, beforeSend:async () => {}});
  const key = (value as {key?:unknown} | null)?.key;
  if (typeof key !== 'string' || !/^tess_[A-Za-z0-9_-]{12,250}$/.test(key)) throw new Refusal(503,'dependency_unavailable');
  return key;
}

export async function lockAccount({session, identity}: IdentityScope) {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['tess-connect',identity.principal.tenantId,identity.principal.workspaceId])]);
}

export async function saveAccount(router: ModelRouter, {session, identity}: IdentityScope, key: string, requestId: string) {
  const ctx = {requestId};
  const id = accountModel;
  const regions = ['tess-managed'];
  const previous = await router.getProvider(session, identity, id, ctx);
  const body = {id, kind:'hosted', endpoint:apiEndpoint, allowed:true, regions, retention:'provider_policy', apiKey:key};
  const provider = unwrap(previous instanceof Denied
    ? await router.createProvider(session, identity, body, randomUUID(), ctx)
    : await router.reviseProvider(session, identity, id, body, previous.revision, randomUUID(), ctx));

  // The provider reference is stable when the key rotates. Reconnect does not create another version of the template.
  const previousModel = await router.getModel(session, identity, id, ctx);
  const model = previousModel instanceof Denied ? unwrap(await router.createModel(session, identity, {
    id, provider:provider.ref, providerModelId:'tess/auto', providerRevision:null, reproducibility:'provider_unversioned',
    capabilities:['text'], contextTokens:32000, allowed:true,
    price:{billing:'provider_managed', currency:'USD', inputPerMillion:null, outputPerMillion:null, observedAt:new Date().toISOString()},
  }, randomUUID(), ctx)) : previousModel;

  // A new account receives the Tess route. An already configured workspace keeps its choices and limits.
  const policy = await router.getRoutingPolicy(session, identity, 'default', ctx);
  if (policy instanceof Denied) {
    unwrap(await router.createRoutingPolicy(session, identity, {
      id:'default', mode:'fixed', allowedModels:[model.ref], regions, retention:'provider_policy',
      externalContextAllowed:true, budgetUsd:'0', rules:{pinnedByMode:{ask:id, explain:id, act:id}, providerManagedModel:id},
    }, randomUUID(), ctx));
  }
}
