// Authentication of protected routes.
//   1. authenticate() (hook onRequest): OIDC token valid by JWKS. No seat. Failure = 401 before reading the body.
//   2. withIdentity(): Opens the token tenant transaction and, DENTRO of it, solves the Main on the server
//      (repeal, membership, scope, caller type). The same transaction executes the protected operation
//      and audit: revoke between check and read does not leave window.
// No security configuration (or no seat) every protected route responds 503: closed failure.
import type { FastifyRequest } from 'fastify';
import type { Database, TenantSession } from '@datacube/db';
import { wrapSession } from '@datacube/db';
import { Refusal } from '@datacube/contracts-ts';
import { AccessDenied, browserSessionOf } from '@datacube/identity';
import type { IdentityService, Requirement, ResolvedIdentity, VerifiedToken } from '@datacube/identity';
import type { DecideOptions } from '@datacube/policy';
import type { SearchService } from '@datacube/search';
import type { CatalogService } from '@datacube/catalog';
import type { OntologyService } from '@datacube/ontology';
import type { ActionsService } from '@datacube/actions';
import type { ActionPorts } from './action-ports.ts';
import type { BoundStorage } from '@datacube/storage';
import type { ApiContext } from './module.ts';
import { verifyCredential, consumeCredentialRate, observeCredentialUse } from '../../apps/src/credentials.ts';
import { consumeAppUserTokenRate, verifyAppUserToken } from './hosted-apps/user-authorization.ts';
import { auditApi, consumeAnonymousRate, isApiToken, parseApiToken, resolveApi } from '../../identity/src/api-tokens.ts';
import type { ApiProof } from '../../identity/src/api-tokens.ts';
import { apiRouteAccess, assertApiRoute } from './api-token-policy.ts';

export interface SecurityRuntime {
  identity: IdentityService;
  search: SearchService;
  /** Key to policy version, validity and clock of decisions. */
  policy: DecideOptions;
  /** Logical catalogue (DAT-32). Absent: the routes in the catalog respond 503 (closed failure). */
  catalog?: CatalogService;
  /** Ontology (DAT-41): types, objects, authorized consultation and relationships. Absent: the routes of ontology respond 503 (closed failure). */
  ontology?: OntologyService;
  /** Actions (DAT-42): definition, proposal, human Approving and transactional invocation on ontology. Absent: the routes of the shares respond 503 (closed failure). */
  actions?: ActionsService;
  /** Actions Lazy Ports for Functions and Notifications (DAT-126); the Actions module connects them on the way up. */
  actionPorts?: ActionPorts;
  /** Storage (DAT-33): temporary read, page reading and staging gateway credentials. Absent: no Polaris/SeaweedFS configured. */
  storage?: BoundStorage;
  /** Physical reader verified, used in external delivery only after tableAccess and the Share provenance. */
  sharingReader?: import('@datacube/storage').SnapshotReader;
}

/** Reading routes of the subject's own session (human or service acting by itself). */
export const sessionRequirement: Requirement = { scope: 'read', callerKind: 'any', allowDelegation: false };
/** Internal routes: only service account, with optional delegation (`act`). */
export const internalRequirement: Requirement = { scope: 'internal', callerKind: 'service', allowDelegation: true };

const unavailable = (): Refusal => new Refusal(503, 'dependency_unavailable');

function secured(context: ApiContext): { db: Database; security: SecurityRuntime } {
  if (!context.db || !context.security) throw unavailable();
  return { db: context.db, security: context.security };
}

const verified = new WeakMap<object, VerifiedToken>();
const apiProofs = new WeakMap<object, ApiProof>();
/** DAT-303: families and accesses of the token that authenticated the request; Tess takes this to the tools of the invocation. */
const apiScopes = new WeakMap<object, ReadonlyArray<{ family: string; access: 'read' | 'write' }>>();
const apiScopesOf = (request: FastifyRequest): ReadonlyArray<{ family: string; access: 'read' | 'write' }> | null => apiScopes.get(request) ?? null;
export function apiScopedContext(request:FastifyRequest) {
  const tokenScopes=apiScopesOf(request);
  return {requestId:request.id,...(tokenScopes?{tokenScopes}:{})};
}
export const isApiAuthenticated = (request:FastifyRequest):boolean => apiProofs.has(request);
/** Unsecret reference of an already authenticated credentials; never returns the proof. */
export const apiCredentialReference=(request:FastifyRequest)=>{const p=apiProofs.get(request);return p?{tenantId:p.tenantId,id:p.id}:null;};
// Token user (PAT) or token OBO App (even bearer, own table, live check): who is not one is checked like the other.
const credentialPort = {
  verify: async (s: TenantSession, proof: ApiProof) => (await verifyCredential(s, proof)) ?? (await verifyAppUserToken(s, proof)),
  consume: async (s: TenantSession, id: string) => (await consumeCredentialRate(s, id)) || (await consumeAppUserTokenRate(s, id)),
};

/** Refusals are values until the track and quota are confirmed; segredo/erro SQL never reach the logger. */
const safeApiError = (error:unknown):Refusal => error instanceof Refusal ? error : new Refusal(503,'dependency_unavailable');

/** Hook onRequest: Validates the token before any analysis of the body or parameters. */
export function authenticate(context: ApiContext) {
  return async (request: FastifyRequest): Promise<void> => {
    const { security, db } = secured(context);
    if (isApiToken(request.headers.authorization)) {
      try {
        // DAT-300: behind the gateway everyone arrives with the same IP. Only the failed attempt spends the anonymous limit; valid token follows the limit of the credentials itself.
        const failed=async()=>{if(!await consumeAnonymousRate(db,request.ip))throw new Refusal(429,'quota_exceeded');};
        const proof=parseApiToken(request.headers.authorization);
        if(!proof){await failed();await db.withTenant('api-auth',s=>auditApi(s,request.id,'denied'));throw new Refusal(401,'unauthenticated');}
        let unattributed=false;
        const result=await db.withTenant(proof.tenantId,async s=>{
          let principal:ResolvedIdentity['principal']|undefined;
          try {
            const resolved=await resolveApi(s,proof,credentialPort,security.identity,sessionRequirement);principal=resolved.identity.principal;
            if(!await credentialPort.consume(s,proof.id))throw new Refusal(429,'quota_exceeded');
            assertApiRoute(resolved.credential,request.method,request.url);
            apiScopes.set(request,resolved.credential.scopes);
            // Auto-scope tokens (SET-33): the allowed use enters the observation of the token.
            await observeCredentialUse(s,proof.id,apiRouteAccess(request.method,request.url));
            await auditApi(s,request.id,'allowed',principal,proof.id);return null;
          }catch(error){const refusal=safeApiError(error);if(refusal.status===503)throw refusal;if(principal)await auditApi(s,request.id,'denied',principal,proof.id);else unattributed=true;return refusal;}
        });
        if(result){/* tenant comes from the client: unresolved credentials never record on the trail of a tenant */if(unattributed){await failed();await db.withTenant('api-auth',s=>auditApi(s,request.id,'denied'));}throw result;}
        apiProofs.set(request,proof);return;
      }catch(error){throw safeApiError(error);}
    }
    verified.set(request, await security.identity.verify(request.headers.authorization));
  };
}

export interface IdentityScope {
  security: SecurityRuntime;
  session: TenantSession;
  identity: ResolvedIdentity;
}

/** Runs `fn` in the token tenant transaction, with Main already resolved by the server. */
export async function withIdentity<T>(context: ApiContext, request: FastifyRequest, requirement: Requirement, fn: (scope: IdentityScope) => Promise<T>, apiRoutes: ReadonlyArray<readonly [string,string]> = []): Promise<T> {
  // DAT-248 / ADR-28 (5a): without the KEY SHARE of the workspace line, a concurrent recording with the deletion would leave orphaned content.
  // Only account routes (/v1/account/...) dispense the lock; any other use is programming error and closed failure.
  // Programming error, non-availability: exits as generic 500 (`internal_error`), without detail for the client, and goes to onError.
  if (requirement.workspaceLock === 'none' && !accountRoute(request)) throw new Refusal(500, 'internal_error');
  const { db, security } = secured(context);
  const proof=apiProofs.get(request);
  if(proof){
    try {
      const result=await db.withTenant(proof.tenantId,async session=>{
        let identity:ResolvedIdentity;
        try{const resolved=await resolveApi(session,proof,credentialPort,security.identity,requirement);identity=resolved.identity;assertApiRoute(resolved.credential,request.method,request.url);for(const [method,url] of apiRoutes){assertApiRoute(resolved.credential,method,url);await observeCredentialUse(session,proof.id,apiRouteAccess(method,url));}}
        catch(error){const refusal=safeApiError(error);if(refusal.status===503)throw refusal;await auditApi(session,request.id,'denied');return {refusal};}
        await session.query("SELECT set_config('app.subject',$1,true)",[identity.principal.subjectId]);
        const boundSession:TenantSession={tenantId:session.tenantId,subject:identity.principal.subjectId,query:(sql,values)=>session.query(sql,values)};
        wrapSession(boundSession,session);
        return {value:await fn({security,session:boundSession,identity})};
      });
      if('refusal' in result)throw result.refusal;
      return result.value;
    }catch(error){throw safeApiError(error);}
  }
  const token = verified.get(request);
  if (!token) throw new Refusal(401, 'unauthenticated');
  const tenantId = security.identity.tenantFor(token);
  // Token without tenant and installation without default tenant: no context to open.
  if (tenantId === null) throw new AccessDenied('tenant');
  return db.withTenant(tenantId, async session => {
    // Active workspace chosen in the browser session (connected by BFF in the same process; never read header or body).
    const identity = await security.identity.resolve(session, token, requirement, { ...(browserSessionOf(request) ? { browserSession: browserSessionOf(request)! } : {}) });
    return fn({ security, session, identity });
  }, { subject: token.subject });
}

// Registered route (not the URL requested, which the client controls) under /v1/account; no registered route, refusal.
export function accountRoute(request: Pick<FastifyRequest, 'routeOptions'>): boolean {
  const url = request.routeOptions?.url;
  return typeof url === 'string' && (url === '/v1/account' || url.startsWith('/v1/account/'));
}
