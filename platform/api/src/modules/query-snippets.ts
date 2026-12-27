import {createHmac} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
import {assertIdempotencyKey,unwrap} from '@datacube/catalog';
import {createQuerySnippetsService} from '@datacube/queries';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';

const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}}};
function revision(h:unknown){if(typeof h!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(h))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:h===undefined?'required':'invalid'}]);return Number(h.slice(1,-1));}
const module:ApiModule={name:'query-snippets',register(app,context){
 const auth={onRequest:authenticate(context)};
 const run=<T>(request:Parameters<typeof withIdentity>[1],work:(service:ReturnType<typeof createQuerySnippetsService>,s:Parameters<ReturnType<typeof createQuerySnippetsService>['get']>[0],i:Parameters<ReturnType<typeof createQuerySnippetsService>['get']>[1])=>Promise<T>)=>withIdentity(context,request,sessionRequirement,({security,session,identity})=>work(createQuerySnippetsService({policy:security.policy,cursorKey:createHmac('sha256',security.policy.versionKey).update('datacube/snippet-cursors/v1').digest()}),session,identity));
 app.get<{Querystring:{limit?:string;cursor?:string;includeDeleted?:string;prefix?:string}}>('/v1/query-snippets',{...auth,schema:{querystring:{type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^(100|[1-9][0-9]?)$'},cursor:{type:'string',maxLength:2048},includeDeleted:{type:'string',enum:['true','false']},prefix:{type:'string',maxLength:128}}}}},request=>run(request,(service,s,i)=>service.list(s,i,{...request.query,limit:request.query.limit===undefined?10:Number(request.query.limit),includeDeleted:request.query.includeDeleted==='true'},{requestId:request.id})));
 app.get<{Params:{id:string}}>('/v1/query-snippets/:id',{...auth,schema:{params}},async(request,reply)=>{const value=unwrap(await run(request,(service,s,i)=>service.get(s,i,request.params.id,{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.post('/v1/query-snippets',auth,async(request,reply)=>{const key=assertIdempotencyKey(request.headers['idempotency-key']);const value=unwrap(await run(request,(service,s,i)=>service.create(s,i,request.body,key,{requestId:request.id})));return reply.code(201).header('etag',`"${value.revision}"`).header('location',`/v1/query-snippets/${value.id}`).send(value);});
 app.put<{Params:{id:string}}>('/v1/query-snippets/:id',{...auth,schema:{params}},async(request,reply)=>{const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=revision(request.headers['if-match']);const value=unwrap(await run(request,(service,s,i)=>service.update(s,i,request.params.id,request.body,expected,key,{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.delete<{Params:{id:string}}>('/v1/query-snippets/:id',{...auth,schema:{params}},async(request,reply)=>{const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=revision(request.headers['if-match']);const value=unwrap(await run(request,(service,s,i)=>service.remove(s,i,request.params.id,expected,key,{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.post<{Params:{id:string}}>('/v1/query-snippets/:id/restore',{...auth,schema:{params}},async(request,reply)=>{const key=assertIdempotencyKey(request.headers['idempotency-key']),expected=revision(request.headers['if-match']);const value=unwrap(await run(request,(service,s,i)=>service.restore(s,i,request.params.id,expected,key,{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
}};
export default module;
