// CAT-07: Open recipient by OIDC federation. Administrative routes (create, ler/alterar policy) and the authenticator that protocol uses:
// the recipient's JWT is checked against the registered emitter JWKS, read by the installation exit barrier (the same as #790:
// only domain registered, only public address, no redirection; in test, loopback by injection). No token enters log, track or response.
import {createHash} from 'node:crypto';
import {record,NO_POLICY} from '@datacube/audit';
import {createOpenRecipientOidc,openRecipientOidcBinding,unwrap,assertIdempotencyKey} from '@datacube/catalog';
import type {OpenSharingContext,Denied,OpenRecipientOidcBinding} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {wrapSession} from '@datacube/db';
import type {TenantSession} from '@datacube/db';
import {JwksCache,recipientJwtOf,recipientAudienceOf,verifyRecipientOidcToken,TokenRejected,IdentityUnavailable} from '@datacube/identity';
import type {VerifiedToken} from '@datacube/identity';
import {createConnectorClient} from '@datacube/ai-tess';
import type {ConnectorClient,ConnectorClientOptions} from '@datacube/ai-tess';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {consumeAnonymousRate} from '../../../identity/src/api-tokens.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiContext,ApiModule} from '../module.ts';

export interface OpenSharingOidcOptions {
 /** HTTP client of the output barrier (tests exchange egress for loopback). */
 client?:ConnectorClientOptions;
 /** Only tests: emissor/JWKS at http. */
 allowInsecureIssuer?:boolean;
 now?:()=>Date;
}
export interface OidcAdmission {tenantId:string;recipientId:string;expiresAt:number}
const admissions=new WeakMap<FastifyRequest,OidcAdmission>();
export const oidcAdmissionOf=(r:FastifyRequest)=>admissions.get(r);
const noStore=(reply:FastifyReply)=>reply.header('Cache-Control','no-store');
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},params={type:'object',additionalProperties:false,required:['id'],properties:{id}};
const revision=(r:FastifyRequest)=>{const match=typeof r.headers['if-match']==='string'?/^"([1-9][0-9]{0,8})"$/.exec(r.headers['if-match']):null;if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);return Number(match[1]);};
const anonymous=(tenantId:string)=>({tenantId,workspaceId:'api-auth',subjectId:'anonymous',subjectKind:'service' as const,groups:[],purpose:'api-authentication',sessionExpiresAt:new Date(Date.now()+60_000).toISOString()});

interface Runtime {client:ConnectorClient;caches:Map<string,JwksCache>;options:OpenSharingOidcOptions}
const runtimes=new WeakMap<ApiContext,Runtime>();
function runtime(context:ApiContext):Runtime{
 let value=runtimes.get(context);
 if(!value){const options=context.openSharingOidc??{};value={client:createConnectorClient({timeoutMs:10_000,maxBytes:262_144,...options.client}),caches:new Map(),options};runtimes.set(context,value);}
 return value;
}
/** A JWKS cache by (tenant, recipient, address): IdP key rotation enters the unknown kid with the same pace as the IdP installation. */
function jwksFor(rt:Runtime,binding:OpenRecipientOidcBinding,tenantId:string):JwksCache{
 const key=tenantId+'\n'+binding.recipientId+'\n'+binding.policy.jwksUri;
 let cache=rt.caches.get(key);
 if(!cache){
  if(rt.caches.size>=500)rt.caches.delete(rt.caches.keys().next().value!);
  const domains=[binding.policy.egressHost];
  cache=new JwksCache({uri:binding.policy.jwksUri,now:()=>(rt.options.now?.()??new Date()).getTime(),defaultTtlSeconds:300,minTtlSeconds:30,maxTtlSeconds:3600,refreshCooldownSeconds:30,failureBackoffSeconds:30,
   fetcher:async uri=>({body:await rt.client.request({url:uri,domains,method:'GET',headers:{accept:'application/json'}})})},['RS256','ES256','EdDSA']);
  rt.caches.set(key,cache);
 }
 return cache;
}
async function audit(s:TenantSession,requestId:string,decision:'allowed'|'denied',recipientId:string,reason:string){
 await record(s,{principal:anonymous(s.tenantId),operation:'open-sharing.recipient.oidc.authenticate',resource:{kind:'open-sharing-recipient',id:recipientId},decision,policyVersion:NO_POLICY,requestId,payload:{reason}});
}
/** Hook onRequest of the protocol for JWT bearer: confers only token and guard (tenant, recipient, exp) on the request. Never token. */
export function oidcAuthenticate(context:ApiContext){
 return async(r:FastifyRequest):Promise<void>=>{
  const {db,security}=context;if(!db||!security)throw new Refusal(503,'dependency_unavailable');
  const token=recipientJwtOf(r.headers.authorization);if(!token)throw new Refusal(401,'unauthenticated');
  // DAT-300: The failed attempt spends the anonymous IP limit; the confirmed recipient has his own, without dividing the quota with who uses the same gateway.
  const spend=async(key:string)=>{if(!await consumeAnonymousRate(db,key))throw new Refusal(429,'quota_exceeded');};
  const aud=recipientAudienceOf(token);if(!aud){await spend(r.ip);throw new Refusal(401,'unauthenticated');}
  const rt=runtime(context);
  // Short reading of the link (own transaction), off-base check (network to IdP) and track in another short transaction.
  const binding=await db.withTenant(aud.tenantId,s=>openRecipientOidcBinding(s,aud.recipientId,{allowInsecureIssuer:rt.options.allowInsecureIssuer===true}));
  if(!binding){await spend(r.ip);await db.withTenant(aud.tenantId,s=>audit(s,r.id,'denied',aud.recipientId,'unknown_recipient'));throw new Refusal(401,'unauthenticated');}
  let verified;
  try{verified=await verifyRecipientOidcToken(token,binding.policy,jwksFor(rt,binding,aud.tenantId),rt.options.now);}
  catch(error){
   await spend(r.ip);
   const reason=error instanceof TokenRejected?error.reason:error instanceof IdentityUnavailable?'jwks_unavailable':'error';
   await db.withTenant(aud.tenantId,s=>audit(s,r.id,'denied',aud.recipientId,reason));
   // Out-of-air emitter JWKS is unavailable (503), not invalid credentials (401).
   if(error instanceof IdentityUnavailable)throw new Refusal(503,'dependency_unavailable');
   throw error instanceof Refusal?error:new Refusal(401,'unauthenticated');
  }
  await spend(aud.tenantId+'\n'+aud.recipientId);
  await db.withTenant(aud.tenantId,s=>audit(s,r.id,'allowed',aud.recipientId,'verified'));
  admissions.set(r,{tenantId:aud.tenantId,recipientId:aud.recipientId,expiresAt:verified.expiresAt*1000});
 };
}
/** Context of reading of the recipient OIDC: real identity of the native service solved by the Identity (membership, revocation) and bond revalidated live. */
export async function resolveOidcRecipient(context:ApiContext,s:TenantSession,recipientId:string,requestId:string,now=Date.now()):Promise<OpenSharingContext>{
 const security=context.security;if(!security)throw new Refusal(503,'dependency_unavailable');
 const rt=runtime(context),binding=await openRecipientOidcBinding(s,recipientId,{allowInsecureIssuer:rt.options.allowInsecureIssuer===true});
 if(!binding)throw new Refusal(401,'unauthenticated');
 const seconds=Math.floor(now/1000);
 const token:VerifiedToken={tenantId:s.tenantId,workspaceId:binding.publisherWorkspaceId,subject:binding.serviceId,actor:null,scopes:security.identity.config.scopes.read?[security.identity.config.scopes.read]:[],jti:null,sid:null,issuedAt:seconds,authenticatedAt:seconds,expiresAt:seconds+60,fingerprint:createHash('sha256').update('open-sharing-oidc:'+recipientId).digest('hex')};
 const identity=await security.identity.resolve(s,token,{...sessionRequirement,secondFactor:'credential'});
 if(identity.delegate||identity.principal.subjectKind!=='service'||identity.principal.subjectId!==binding.serviceId||identity.principal.workspaceId!==binding.publisherWorkspaceId)throw new Refusal(403,'forbidden');
 await s.query("SELECT set_config('app.subject',$1,true)",[identity.principal.subjectId]);
 const bound:TenantSession={tenantId:s.tenantId,subject:identity.principal.subjectId,query:(sql,values)=>s.query(sql,values)};wrapSession(bound,s);
 return {session:bound,identity,policy:security.policy,requestId,recipientBinding:{recipientId:binding.recipientId,publisherWorkspaceId:binding.publisherWorkspaceId}};
}
const module:ApiModule={name:'open-sharing-oidc',register(app,context){
 const service=()=>createOpenRecipientOidc({allowInsecureIssuer:runtime(context).options.allowInsecureIssuer===true});
 const auth={onRequest:authenticate(context)};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id})));
 app.post('/v1/open-sharing/recipients/oidc',auth,async(r,reply)=>{
  noStore(reply);const item=await run(r,c=>service().create(c,r.body,assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+item.revision+'"').send(item);
 });
 app.get<{Params:{id:string}}>('/v1/open-sharing/recipients/:id/oidc-policy',{...auth,schema:{params}},async(r,reply)=>{
  noStore(reply);const item=await run(r,c=>service().policy(c,r.params.id));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 app.put<{Params:{id:string}}>('/v1/open-sharing/recipients/:id/oidc-policy',{...auth,schema:{params}},async(r,reply)=>{
  noStore(reply);const expected=revision(r),key=assertIdempotencyKey(r.headers['idempotency-key']);
  const item=await run(r,c=>service().savePolicy(c,r.params.id,r.body,expected,key));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
}};
export default module;
