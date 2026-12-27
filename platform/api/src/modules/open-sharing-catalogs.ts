// CON-06 (consumer, slice 2): catalog created from a provider share and reading tables; HTTP only here.
//   POST /v1/open-sharing/providers/{id}/catalogs (Idempotency-Key) {name, share } CREATE CATALOG + share tables; 201
//   + ETag + Location GET /v1/open-sharing/catalogs the visible to the person (index and catalogue policy)
//   GET /v1/open-sharing/catalogs/{name} detail (ETag = revision) GET
//   /v1/open-sharing/catalogs/{name}/tables?schema= shared tables that the person reads GET
//   /v1/open-sharing/catalogs/{name}/tables/{schema}/{table} detail (share and origin columns)
//   GET /v1/open-sharing/catalogs/{name}/tables/{schema}/{table}/rows ?limit (1 to 1000, default 100) previous: read lines from provider now
// The SELECT has no own route: it is POST /v1/queries with `shared.schema.tabela` in SQL (module cheries, federated composite port).
import type {FastifyRequest} from 'fastify';
import {assertIdempotencyKey,unwrap} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {ApiContext,ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {createSharingCatalogs,SharingDeferred} from '../open-sharing-catalogs.ts';
import type {SharingCatalogs} from '../open-sharing-catalogs.ts';
import type {Denied} from '@datacube/catalog';
import {sharingConsumerOf} from './open-sharing-providers.ts';

const name={type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$'} as const,id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'} as const;
const byId={type:'object',properties:{id},required:['id'],additionalProperties:false} as const;
const byName={type:'object',properties:{name},required:['name'],additionalProperties:false} as const;
const byTable={type:'object',properties:{name,schema:name,table:name},required:['name','schema','table'],additionalProperties:false} as const;
const listQuery={type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048},schema:{type:'string',minLength:1,maxLength:128}},additionalProperties:false} as const;
const rowsQuery={type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,4}$'}},additionalProperties:false} as const;
const none={type:'object',additionalProperties:false} as const;
const query=(q:{limit?:string;cursor?:string;schema?:string})=>({...q,...(q.limit!==undefined?{limit:Number(q.limit)}:{limit:undefined})});
const services=new WeakMap<ApiContext,SharingCatalogs|null>();
/** A context service of the API (the query module uses the same as a federated port). null without security, catalogue or safe. */
export function sharingCatalogsOf(context:ApiContext):SharingCatalogs|null{
 if(services.has(context))return services.get(context)!;
 const security=context.security,consumer=sharingConsumerOf(context);
 const service=security?.catalog&&consumer?createSharingCatalogs({catalog:security.catalog,policy:security.policy,providers:consumer.providers,client:consumer.client,...(context.openSharingConsumer?.now?{now:context.openSharingConsumer.now}:{})}):null;
 services.set(context,service);return service;
}
/** Three phases: short transaction (authorizes and opens the token) → network out of transaction → new transaction (reconfirms and records). */
export async function settleSharing<T>(context:ApiContext,r:FastifyRequest,first:(scope:{session:import('@datacube/db').TenantSession;identity:import('@datacube/identity').ResolvedIdentity})=>Promise<T|Denied|SharingDeferred<any,T>>):Promise<T>{
 const outcome=await withIdentity(context,r,sessionRequirement,first);
 if(!(outcome instanceof SharingDeferred))return unwrap(outcome);
 const fetched=await outcome.fetch();
 return unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>outcome.commit(session,identity,fetched)));
}
const module:ApiModule={name:'open-sharing-catalogs',register(app,context){
 const auth={onRequest:authenticate(context)},need=()=>{const s=sharingCatalogsOf(context);if(!s)throw new Refusal(503,'dependency_unavailable');return s;},trace=(r:FastifyRequest)=>({requestId:r.id});
 app.post<{Params:{id:string}}>('/v1/open-sharing/providers/:id/catalogs',{...auth,schema:{params:byId,querystring:none}},async(r,reply)=>{
  const key=assertIdempotencyKey(r.headers['idempotency-key']);
  const body=await settleSharing(context,r,({session,identity})=>need().create(session,identity,r.params.id,r.body,key,trace(r)));
  return reply.code(201).header('etag','"'+body.revision+'"').header('location','/v1/open-sharing/catalogs/'+body.name).send(body);
 });
 app.get<{Querystring:{limit?:string;cursor?:string}}>('/v1/open-sharing/catalogs',{...auth,schema:{querystring:listQuery}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().list(session,identity,query(r.query),trace(r))));
 app.get<{Params:{name:string}}>('/v1/open-sharing/catalogs/:name',{...auth,schema:{params:byName,querystring:none}},async(r,reply)=>{
  const body=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().get(session,identity,r.params.name,trace(r))));
  return reply.header('etag','"'+body.revision+'"').send(body);
 });
 app.get<{Params:{name:string};Querystring:{limit?:string;cursor?:string;schema?:string}}>('/v1/open-sharing/catalogs/:name/tables',{...auth,schema:{params:byName,querystring:listQuery}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().tables(session,identity,r.params.name,query(r.query),trace(r)))));
 app.get<{Params:{name:string;schema:string;table:string}}>('/v1/open-sharing/catalogs/:name/tables/:schema/:table',{...auth,schema:{params:byTable,querystring:none}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().table(session,identity,{catalog:r.params.name,schema:r.params.schema,table:r.params.table},trace(r)))));
 app.get<{Params:{name:string;schema:string;table:string};Querystring:{limit?:string}}>('/v1/open-sharing/catalogs/:name/tables/:schema/:table/rows',{...auth,schema:{params:byTable,querystring:rowsQuery}},async(r,reply)=>{
  reply.header('Cache-Control','no-store');
  return settleSharing(context,r,({session,identity})=>need().rows(session,identity,{catalog:r.params.name,schema:r.params.schema,table:r.params.table},r.query.limit===undefined?100:Number(r.query.limit),trace(r)));
 });
}};
export default module;
