// CAT-07: Authenticated local log operations. No public data route or token.
import {assertIdempotencyKey,createOpenSharingRegistry,createOpenSharingDelivery,createOpenSharingRemoval,openSharingContext,openSharingReceived,unwrap} from '@datacube/catalog';
import type {Denied,OpenSharingContext} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {FastifyRequest} from 'fastify';
import {openRecipientCredentials} from '../../../apps/src/open-recipient-credentials.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiModule} from '../module.ts';

const registry=createOpenSharingRegistry();
const delivery=createOpenSharingDelivery();
const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',minLength:1,maxLength:128}}};
const querystring={type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:256},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'},cursor:{type:'string',maxLength:2048}}};
const expected=(r:FastifyRequest)=>{
 const value=r.headers['if-match'];
 if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
 return Number(value.slice(1,-1));
};
const module:ApiModule={name:'open-sharing',register(app,context){
 const auth={onRequest:authenticate(context)};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id})));
 app.get<{Querystring:{q?:string}}>('/v1/open-sharing/context',{...auth,schema:{querystring:{type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:256}}}}},r=>run(r,c=>openSharingContext(c,r.query.q,Boolean(context.sqlGateway?.origin))));
 app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>('/v1/open-sharing/received',{...auth,schema:{querystring}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>{
  if(!security.catalog)throw new Refusal(503,'dependency_unavailable');
  return openSharingReceived({session,identity,policy:security.policy,requestId:r.id},security.catalog,{...r.query,limit:r.query.limit===undefined?undefined:Number(r.query.limit)});
 })));
 app.get<{Params:{id:string}}>('/v1/open-sharing/shares/:id/delivery',{...auth,schema:{params}},async(r,reply)=>{
  const item=await run(r,c=>delivery.get(c,r.params.id));return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 app.put<{Params:{id:string}}>('/v1/open-sharing/shares/:id/delivery',{...auth,schema:{params}},async(r,reply)=>{
  const item=await run(r,c=>delivery.save(c,r.params.id,r.body,expected(r),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 for(const [collection,kind] of [['shares','share'],['recipients','recipient']] as const){
  const root='/v1/open-sharing/'+collection;
  app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>(root,{...auth,schema:{querystring}},r=>run(r,c=>registry.list(c,kind,{...r.query,limit:r.query.limit===undefined?undefined:Number(r.query.limit)})));
  app.get<{Params:{id:string}}>(root+'/:id',{...auth,schema:{params}},async(r,reply)=>{
   const item=await run(r,c=>registry.get(c,kind,r.params.id));
   return reply.header('ETag','"'+item.revision+'"').send(item);
  });
  app.post(root,auth,async(r,reply)=>{
   const item=await run(r,c=>registry.save(c,kind,null,r.body,null,assertIdempotencyKey(r.headers['idempotency-key'])));
   return reply.code(201).header('ETag','"'+item.revision+'"').send(item);
  });
  app.put<{Params:{id:string}}>(root+'/:id',{...auth,schema:{params}},async(r,reply)=>{
   const revision=expected(r),key=assertIdempotencyKey(r.headers['idempotency-key']);
   const item=await run(r,c=>registry.save(c,kind,r.params.id,r.body,revision,key));
   return reply.header('ETag','"'+item.revision+'"').send(item);
  });
  // Delete (CAS + Idempotency-Key): Cuts all live reading on commit; 204 without body. Open credentials go through Application port.
  app.delete<{Params:{id:string}}>(root+'/:id',{...auth,schema:{params,querystring:{type:'object',additionalProperties:false}}},async(r,reply)=>{
   const revision=expected(r),key=assertIdempotencyKey(r.headers['idempotency-key']);
   const security=context.security;if(!security)throw new Refusal(503,'dependency_unavailable');
   const removal=createOpenSharingRemoval(openRecipientCredentials(security.identity));
   await run(r,c=>kind==='share'?removal.removeShare(c,r.params.id,revision,key):removal.removeRecipient(c,r.params.id,revision,key));
   return reply.code(204).header('Cache-Control','no-store').send();
  });
 }
}};
export default module;
