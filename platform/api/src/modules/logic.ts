import type {FastifyRequest} from 'fastify';
import type {WithScope} from '@datacube/ai-router';
import {assertIdempotencyKey} from '@datacube/catalog';
import {Refusal,isValid} from '@datacube/contracts-ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {logicFor} from '../logic-runtime.ts';
import type {ApiModule} from '../module.ts';

const identifier={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const params={type:'object',additionalProperties:false,required:['id'],properties:{id:identifier}};
const querystring={type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048}}};
type Query={limit?:string;cursor?:string};
const page=(q:Query)=>({...(q.limit?{limit:Number(q.limit)}:{}),...(q.cursor?{cursor:q.cursor}:{})});
function match(header:unknown){
  if(typeof header!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(header))throw new Refusal(400,'invalid_schema');
  return Number(header.slice(1,-1));
}
function runMatch(header:unknown){
  if(typeof header!=='string'||!/^"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"$/.test(header))throw new Refusal(400,'invalid_schema');
  return header.slice(1,-1);
}
const logic:ApiModule={name:'logic',register(app,context){
  const hook={onRequest:authenticate(context)},need=()=>logicFor(context);
  const auth=(r:FastifyRequest):WithScope=>fn=>withIdentity(context,r,sessionRequirement,fn);
  const ctx=(r:FastifyRequest)=>({requestId:r.id});
  const key=(r:FastifyRequest)=>assertIdempotencyKey(r.headers['idempotency-key']);
  app.get<{Querystring:Query}>('/v1/logic-functions',{...hook,schema:{querystring}},r=>
    auth(r)(({session,identity})=>need().list(session,identity,page(r.query),ctx(r))));
  app.post('/v1/logic-functions',hook,async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().create(session,identity,r.body,key(r),ctx(r)));
    return p.code(201).header('etag',`"${value.revision}"`).send(value);
  });
  app.get<{Params:{id:string}}>('/v1/logic-functions/:id',{...hook,schema:{params}},async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().get(session,identity,r.params.id,ctx(r)));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.put<{Params:{id:string}}>('/v1/logic-functions/:id',{...hook,schema:{params}},async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().update(session,identity,r.params.id,r.body,match(r.headers['if-match']),key(r),ctx(r)));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.post<{Params:{id:string}}>('/v1/logic-functions/:id/versions',{...hook,schema:{params}},async(r,p)=>{
    if(!isValid('LogicPublishRequest',r.body))throw new Refusal(400,'invalid_schema');
    const value=await auth(r)(({session,identity})=>need().publish(session,identity,r.params.id,match(r.headers['if-match']),key(r),ctx(r)));
    return p.code(201).send(value);
  });
  app.get<{Params:{id:string};Querystring:Query}>('/v1/logic-functions/:id/versions',{...hook,schema:{params,querystring}},r=>
    auth(r)(({session,identity})=>need().versions(session,identity,r.params.id,page(r.query),ctx(r))));
  app.post<{Params:{id:string}}>('/v1/logic-functions/:id/runs',{...hook,schema:{params}},async(r,p)=>{
    const expected=match(r.headers['if-match']);
    if(!r.body||typeof r.body!=='object'||(r.body as {expectedRevision?:unknown}).expectedRevision!==expected)throw new Refusal(400,'invalid_schema');
    r.raw.socket?.setTimeout?.(150000);const value=await need().run(auth(r),r.params.id,r.body,key(r),ctx(r));
    return p.header('etag',`"${value.updatedAt}"`).send(value);
  });
  app.get<{Params:{id:string};Querystring:Query}>('/v1/logic-functions/:id/runs',{...hook,schema:{params,querystring}},r=>
    auth(r)(({session,identity})=>need().runs(session,identity,r.params.id,page(r.query),ctx(r))));
  app.get<{Params:{id:string}}>('/v1/logic-runs/:id',{...hook,schema:{params}},async(r,p)=>{
    const value=await need().getRun(auth(r),r.params.id,ctx(r));return p.header('etag',`"${value.updatedAt}"`).send(value);
  });
  app.post<{Params:{id:string}}>('/v1/logic-runs/:id/proposals',{...hook,schema:{params}},async(r,p)=>
    p.code(201).send(await need().createRunProposal(auth(r),r.params.id,r.body,key(r),{...ctx(r),expectedRunUpdatedAt:runMatch(r.headers['if-match'])})));
}};
export default logic;
