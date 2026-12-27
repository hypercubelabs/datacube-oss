import type {FastifyRequest} from 'fastify';
import type {EvaluationAuth} from '@datacube/ai-tess/evaluation-target';
import {assertIdempotencyKey} from '@datacube/catalog';
import {Refusal,isValid} from '@datacube/contracts-ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import {evaluationsFor} from '../evaluations-runtime.ts';
import type {ApiModule} from '../module.ts';

const identifier={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const params=(names:string[])=>({type:'object',additionalProperties:false,required:names,properties:Object.fromEntries(names.map(n=>[n,identifier]))});
const querystring={type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048}}};
const suitesQuery={...querystring,properties:{...querystring.properties,targetKind:{enum:['logic','studio']},targetId:identifier}};
type Query={limit?:string;cursor?:string;targetKind?:string;targetId?:string};
const page=({limit,...rest}:Query)=>({...rest,...limit?{limit:Number(limit)}:{}});
function match(header:unknown){
  if(typeof header!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(header))throw new Refusal(400,'invalid_schema');
  return Number(header.slice(1,-1));
}
const evaluations:ApiModule={name:'evaluations',register(app,context){
  const hook={onRequest:authenticate(context),bodyLimit:262144},need=()=>evaluationsFor(context);
  const auth=(r:FastifyRequest):EvaluationAuth=>fn=>withIdentity(context,r,sessionRequirement,fn);
  const ctx=(r:FastifyRequest)=>({requestId:r.id,deadlineAt:Date.now()+120000});
  const key=(r:FastifyRequest)=>assertIdempotencyKey(r.headers['idempotency-key']);
  const command=(r:FastifyRequest)=>{if(!isValid('UserEvaluationCommand',r.body))throw new Refusal(400,'invalid_schema');};
  app.get<{Querystring:Query}>('/v1/evaluation-suites',{...hook,schema:{querystring:suitesQuery}},r=>
    auth(r)(({session,identity})=>need().list(session,identity,page(r.query))));
  app.post('/v1/evaluation-suites',hook,async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().create(session,identity,r.body,key(r)));
    return p.code(201).header('etag',`"${value.revision}"`).send(value);
  });
  app.get<{Params:{id:string}}>('/v1/evaluation-suites/:id',{...hook,schema:{params:params(['id'])}},async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().get(session,identity,r.params.id));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.put<{Params:{id:string}}>('/v1/evaluation-suites/:id',{...hook,schema:{params:params(['id'])}},async(r,p)=>{
    const value=await auth(r)(({session,identity})=>need().update(session,identity,r.params.id,r.body,match(r.headers['if-match']),key(r)));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.post<{Params:{id:string}}>('/v1/evaluation-suites/:id/runs',{...hook,schema:{params:params(['id'])}},async(r,p)=>{
    const value=await need().createRun(auth(r),r.params.id,r.body,match(r.headers['if-match']),key(r),ctx(r));
    return p.code(201).header('etag',`"${value.revision}"`).send(value);
  });
  app.get<{Params:{id:string};Querystring:Query}>('/v1/evaluation-suites/:id/runs',{...hook,schema:{params:params(['id']),querystring}},r=>
    auth(r)(({session,identity})=>need().runs(session,identity,r.params.id,page(r.query))));
  app.get<{Params:{id:string}}>('/v1/evaluation-runs/:id',{...hook,schema:{params:params(['id'])}},async(r,p)=>{
    const value=await need().getRun(auth(r),r.params.id,ctx(r));return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.post<{Params:{id:string;caseId:string}}>('/v1/evaluation-runs/:id/cases/:caseId/execute',{...hook,schema:{params:params(['id','caseId'])}},async(r,p)=>{
    command(r);r.raw.socket?.setTimeout?.(150000);
    const value=await need().executeCase(auth(r),r.params.id,r.params.caseId,match(r.headers['if-match']),key(r),ctx(r));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
  app.post<{Params:{id:string}}>('/v1/evaluation-runs/:id/cancel',{...hook,schema:{params:params(['id'])}},async(r,p)=>{
    command(r);const value=await need().cancel(auth(r),r.params.id,match(r.headers['if-match']),key(r),ctx(r));
    return p.header('etag',`"${value.revision}"`).send(value);
  });
}};
export default evaluations;
