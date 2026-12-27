// Metric views (DAT-91): The route is fine; identity and transaction belong
// to the common hook and decisions/audit remain in the Transformation service.
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { createMetricViewsService, createQueriesService } from '@datacube/queries';
import { createRunsService, etag as runEtag } from '@datacube/runs';
import type { MetricViewsService } from '@datacube/queries';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'} as const;
const params={type:'object',properties:{id},required:['id'],additionalProperties:false} as const;
function revision(value:unknown):number {if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(value.slice(1,-1));}
const metricViews:ApiModule={name:'metric-views',register(app,context){
 let service:MetricViewsService|undefined;
 const need=()=>{const security=context.security;if(!security?.catalog)throw new Refusal(503,'dependency_unavailable');return service??=createMetricViewsService({policy:security.policy,catalog:security.catalog,queries:createQueriesService({policy:security.policy,catalog:security.catalog,runs:context.runs??createRunsService({policy:security.policy})})});};
 const auth={onRequest:authenticate(context)};
 app.post('/v1/metric-views::preview',auth,async(request,reply)=>{
  const outcome=await withIdentity(context,request,sessionRequirement,({session,identity})=>need().preview(session,identity,request.body,
   request.headers['if-match']===undefined?null:revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id}));
  if(!outcome.ok)throw outcome.refusal;
  const {run}=outcome.value;
  return reply.code(202).header('etag',runEtag(run.revision)).header('location',`/v1/runs/${run.ref.id}`)
   .header('link',`</v1/results/${run.ref.id}?limit=100>; rel="results"`).send(run);
 });
 app.post('/v1/metric-views',auth,async(request,reply)=>{const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().create(session,identity,request.body,assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));return reply.code(201).header('etag',`"${value.revision}"`).header('location',`/v1/metric-views/${value.ref.id}`).send(value);});
 app.get<{Querystring:{limit?:string;cursor?:string;trashed?:string}}>('/v1/metric-views',{...auth,schema:{querystring:{type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',maxLength:2048},trashed:{type:'string',enum:['true','false']}},additionalProperties:false}}},async request=>withIdentity(context,request,sessionRequirement,({session,identity})=>need().list(session,identity,{...(request.query.limit?{limit:Number(request.query.limit)}:{}),...(request.query.cursor?{cursor:request.query.cursor}:{}),...(request.query.trashed==='true'?{trashed:true}:{})},{requestId:request.id})));
 app.get<{Params:{id:string};Querystring:{version?:string}}>('/v1/metric-views/:id',{...auth,schema:{params,querystring:{type:'object',properties:{version:{type:'string',pattern:'^[1-9][0-9]{0,8}$'}},additionalProperties:false}}},async(request,reply)=>{const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().get(session,identity,request.params.id,request.query.version??null,{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.put<{Params:{id:string}}>('/v1/metric-views/:id',{...auth,schema:{params}},async(request,reply)=>{const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().edit(session,identity,request.params.id,request.body,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.post<{Params:{id:string}}>('/v1/metric-views/:id/publish',{...auth,schema:{params}},async(request,reply)=>{if(request.body!==undefined&&request.body!==null&&(typeof request.body!=='object'||Array.isArray(request.body)||Object.keys(request.body as object).length!==0))throw new Refusal(400,'invalid_schema');const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().publish(session,identity,request.params.id,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));return reply.code(201).header('etag',`"${value.revision}"`).send(value);});
 // DAT-248 (R6A): Restore from Trash, with If-Match from the review in Trash.
 app.post<{Params:{id:string}}>('/v1/metric-views/:id/restore',{...auth,schema:{params}},async(request,reply)=>{if(request.body!==undefined&&request.body!==null&&(typeof request.body!=='object'||Array.isArray(request.body)||Object.keys(request.body as object).length!==0))throw new Refusal(400,'invalid_schema');const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().restore(session,identity,request.params.id,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
 app.delete<{Params:{id:string}}>('/v1/metric-views/:id',{...auth,schema:{params}},async(request,reply)=>{const value=unwrap(await withIdentity(context,request,sessionRequirement,({session,identity})=>need().remove(session,identity,request.params.id,revision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),{requestId:request.id})));return reply.header('etag',`"${value.revision}"`).send(value);});
}};
export default metricViews;
