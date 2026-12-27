// CON-06 (consumer): "Shared with me › Providers". Admin routes of the provider imported by the profile file and lists
// (shares, schemas, tables) read from the provider by Delta Sharing protocol with the vault credential, by the consumer exit barrier
// (open-sharing-consumer.ts). Token never enters in response, track, receipt, log or error; network call runs out of the database transaction.
//   GET /v1/open-sharing/providers list (admin of metastore) POST
//   /v1/open-sharing/providers (Idempotency-Key) imports the profile; 201 +
//   ETag GET /v1/open-sharing/providers/{id} detail (ETag = revision)
//   PUT /v1/open-sharing/providers/{id}/profile (If-Match, Idem.) changes the profile (referred to
//   provider) DELETE /v1/open-sharing/providers/{id} (If-Match, Idem.) removes the provider (repeats token; catalogs stop reading)
//   GET /v1/open-sharing/providers/{id}/shares, .../shares/{share}/schemes, .../schemes/{schema}/tables by protocol
import {assertIdempotencyKey,createOpenSharingProviders,Denied,sharingProviderRow,unwrap} from '@datacube/catalog';
import type {OpenSharingContext,OpenSharingProviders,SharingProviderCredential} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import {sharingProviderVault} from '@datacube/secrets';
import type {FastifyReply,FastifyRequest} from 'fastify';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiContext,ApiModule} from '../module.ts';
import {createSharingProviderClient,sharingRefusal} from '../open-sharing-consumer.ts';
import type {SharingProviderClient,SharingProviderClientOptions} from '../open-sharing-consumer.ts';
import {isMetastoreAdmin} from '../../../catalog/src/governed-tags.ts';

export interface OpenSharingConsumerOptions {
 /** Protocol client (tests exchange egress for loopback and inject DNS). */
 client?:SharingProviderClientOptions;
 /** Only tests: profile with http endpoint in loopback. */
 allowInsecureLoopback?:boolean;
 now?:()=>Date;
}
interface Runtime {providers:OpenSharingProviders;client:SharingProviderClient}
const runtimes=new WeakMap<ApiContext,Runtime|null>();
/** Service and consumer customer by API context (slice 2 uses the same). null without safe configured. */
export function sharingConsumerOf(context:ApiContext):Runtime|null{
 if(runtimes.has(context))return runtimes.get(context)!;
 const options=context.openSharingConsumer??{};
 const value=context.secrets?{providers:createOpenSharingProviders(sharingProviderVault(context.secrets),{...(options.allowInsecureLoopback?{allowInsecureLoopback:true}:{}),...(options.now?{now:options.now}:{})}),client:createSharingProviderClient(options.client)}:null;
 runtimes.set(context,value);return value;
}
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},remote={type:'string',minLength:1,maxLength:255};
const params=(extra:Record<string,unknown>={})=>({type:'object',additionalProperties:false,required:['id',...Object.keys(extra)],properties:{id,...extra}});
const querystring={type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:256},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'},cursor:{type:'string',maxLength:2048}}};
const none={type:'object',additionalProperties:false};
const revision=(r:FastifyRequest)=>{const match=typeof r.headers['if-match']==='string'?/^"([1-9][0-9]{0,8})"$/.exec(r.headers['if-match']):null;if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);return Number(match[1]);};
const noStore=(reply:FastifyReply)=>reply.header('Cache-Control','no-store');
/** Remote list: credential opened in a short (audited) transaction, network outside of it, zeroed token at the end. */
async function withCredential<T>(context:ApiContext,r:FastifyRequest,rt:Runtime,providerId:string,purpose:string,work:(credential:SharingProviderCredential)=>Promise<T>):Promise<T>{
 const credential=unwrap(await withIdentity(context,r,sessionRequirement,async({session,identity}):Promise<SharingProviderCredential|Denied>=>{
  const row=await sharingProviderRow(session,identity.principal.workspaceId,providerId);
  if(!row||identity.delegate||identity.principal.delegatedSubjectId||!await isMetastoreAdmin(session,identity))return new Denied(404,'not_found');
  return rt.providers.credential(session,identity.principal,r.id,row,purpose);
 }));
 try{return await work(credential);}
 catch(error){throw sharingRefusal(error);}
 finally{credential.token.fill(0);}
}
const module:ApiModule={name:'open-sharing-providers',register(app,context){
 const auth={onRequest:authenticate(context)};
 const need=()=>{const rt=sharingConsumerOf(context);if(!rt)throw new Refusal(503,'dependency_unavailable',[],{message:'The installation secret vault is not configured: provider credentials cannot be stored.'});return rt;};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext,rt:Runtime)=>Promise<T|Denied>):Promise<T>=>{const rt=need();return unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id},rt)));};
 app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>('/v1/open-sharing/providers',{...auth,schema:{querystring}},async(r,reply)=>{
  noStore(reply);return run(r,(c,rt)=>rt.providers.list(c,{...(r.query.q!==undefined?{q:r.query.q}:{}),...(r.query.limit!==undefined?{limit:Number(r.query.limit)}:{}),...(r.query.cursor!==undefined?{cursor:r.query.cursor}:{})}));
 });
 app.post('/v1/open-sharing/providers',{...auth,schema:{querystring:none}},async(r,reply)=>{
  noStore(reply);const item=await run(r,(c,rt)=>rt.providers.import(c,r.body,assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+item.revision+'"').header('Location','/v1/open-sharing/providers/'+encodeURIComponent(item.id)).send(item);
 });
 app.get<{Params:{id:string}}>('/v1/open-sharing/providers/:id',{...auth,schema:{params:params(),querystring:none}},async(r,reply)=>{
  noStore(reply);const item=await run(r,(c,rt)=>rt.providers.get(c,r.params.id));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 app.put<{Params:{id:string}}>('/v1/open-sharing/providers/:id/profile',{...auth,schema:{params:params(),querystring:none}},async(r,reply)=>{
  noStore(reply);const expected=revision(r),key=assertIdempotencyKey(r.headers['idempotency-key']);
  const item=await run(r,(c,rt)=>rt.providers.replaceProfile(c,r.params.id,r.body,expected,key));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 app.delete<{Params:{id:string}}>('/v1/open-sharing/providers/:id',{...auth,schema:{params:params(),querystring:none}},async(r,reply)=>{
  noStore(reply);const expected=revision(r),key=assertIdempotencyKey(r.headers['idempotency-key']);
  const item=await run(r,(c,rt)=>rt.providers.remove(c,r.params.id,expected,key));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 app.get<{Params:{id:string}}>('/v1/open-sharing/providers/:id/shares',{...auth,schema:{params:params(),querystring:none}},async(r,reply)=>{
  noStore(reply);const rt=need();return {items:await withCredential(context,r,rt,r.params.id,'list-shares',credential=>rt.client.listShares(credential))};
 });
 app.get<{Params:{id:string;share:string}}>('/v1/open-sharing/providers/:id/shares/:share/schemas',{...auth,schema:{params:params({share:remote}),querystring:none}},async(r,reply)=>{
  noStore(reply);const rt=need();return {items:await withCredential(context,r,rt,r.params.id,'list-schemas',credential=>rt.client.listSchemas(credential,r.params.share))};
 });
 app.get<{Params:{id:string;share:string;schema:string}}>('/v1/open-sharing/providers/:id/shares/:share/schemas/:schema/tables',{...auth,schema:{params:params({share:remote,schema:remote}),querystring:none}},async(r,reply)=>{
  noStore(reply);const rt=need();return {items:await withCredential(context,r,rt,r.params.id,'list-tables',credential=>rt.client.listTables(credential,r.params.share,r.params.schema))};
 });
}};
export default module;
