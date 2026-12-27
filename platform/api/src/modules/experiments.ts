import {createForecasts} from '../../../ml/src/forecasts.ts';
import {Refusal} from '@datacube/contracts-ts';
import {unwrap,assertIdempotencyKey} from '@datacube/catalog';
import type {ApiModule} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
type Page={limit?:string;cursor?:string};
type Query=Page&{q?:string;mine?:string;trash?:string;sort?:'name'|'modified'};
const pageProperties={limit:{type:'string',pattern:'^[0-9]{1,4}$'},cursor:{type:'string',maxLength:2048}};
const listSchema={type:'object',properties:{...pageProperties,q:{type:'string',maxLength:1024},mine:{enum:['true','false']},trash:{enum:['true','false']},sort:{enum:['name','modified']}},additionalProperties:false};
const pages=(q:Page)=>({...q.limit?{limit:Number(q.limit)}:{},...q.cursor?{cursor:q.cursor}:{}});
const query=(q:Query)=>({...pages(q),q:q.q??'',mine:q.mine==='true',trash:q.trash==='true',sort:q.sort??'modified'});
const revision=(value:unknown)=>{if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(value.slice(1,-1));};
const module:ApiModule={name:'experiments',register(app,context){
 const auth=authenticate(context),need=()=>{if(!context.experiments)throw new Refusal(503,'dependency_unavailable');return context.experiments;};
 const forecasts=context.experiments&&context.runs&&context.security?.catalog
  ? createForecasts(context.security.catalog,context.runs,context.experiments):null;
 const forecast=()=>{if(!forecasts)throw new Refusal(503,'dependency_unavailable');return forecasts;};
 app.get('/v1/tracking/forecasts',{onRequest:auth},r=>withIdentity(context,r,sessionRequirement,
  ({session,identity})=>forecast().list(session,identity,{requestId:r.id})));
 app.post('/v1/tracking/forecasts',{onRequest:auth,bodyLimit:8192},async(r,reply)=>{
  const run=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>
   forecast().submit(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id})));
  return reply.code(202).header('location','/v1/tracking/forecasts/'+encodeURIComponent(run.id)).send(run);
 });
 app.get<{Params:{id:string}}>('/v1/tracking/forecasts/:id',{onRequest:auth},r=>withIdentity(context,r,sessionRequirement,
  async({session,identity})=>unwrap(await forecast().get(session,identity,r.params.id,{requestId:r.id}))));
 app.get<{Querystring:Query}>('/v1/tracking/experiments',{onRequest:auth,schema:{querystring:listSchema}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().list(session,identity,query(r.query),{requestId:r.id})));
 app.post('/v1/tracking/experiments',{onRequest:auth},async(r,reply)=>reply.code(201).send(unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().create(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id})))));
 app.get<{Params:{id:string}}>('/v1/tracking/experiments/:id',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().getExperiment(session,identity,r.params.id,{requestId:r.id}))));
 app.post<{Params:{id:string}}>('/v1/tracking/experiments/:id/commands',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().command(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 app.get<{Params:{id:string};Querystring:Query}>('/v1/tracking/experiments/:id/runs',{onRequest:auth,schema:{querystring:listSchema}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().runs(session,identity,r.params.id,query(r.query),{requestId:r.id}))));
 app.post<{Params:{id:string}}>('/v1/tracking/experiments/:id/runs',{onRequest:auth},async(r,reply)=>reply.code(201).send(unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().createRun(session,identity,r.params.id,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id})))));
 app.get<{Params:{id:string};Querystring:Page}>('/v1/tracking/experiments/:id/models',{onRequest:auth,schema:{querystring:{type:'object',properties:pageProperties,additionalProperties:false}}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().experimentModels(session,identity,r.params.id,pages(r.query),{requestId:r.id}))));
 app.get<{Params:{id:string}}>('/v1/tracking/runs/:id',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().getRun(session,identity,r.params.id,{requestId:r.id}))));
 app.post<{Params:{id:string}}>('/v1/tracking/runs/:id/commands',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().runCommand(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 app.post<{Params:{id:string}}>('/v1/tracking/runs/:id/log',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().log(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 app.get<{Params:{id:string};Querystring:Page&{key:string}}>('/v1/tracking/runs/:id/metrics',{onRequest:auth,schema:{querystring:{type:'object',properties:{...pageProperties,key:{type:'string',minLength:1,maxLength:250}},required:['key'],additionalProperties:false}}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().metricHistory(session,identity,r.params.id,{...pages(r.query),key:r.query.key},{requestId:r.id}))));
 app.get<{Params:{id:string;artifactId:string}}>('/v1/tracking/runs/:id/artifacts/:artifactId',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().getArtifact(session,identity,r.params.id,r.params.artifactId,{requestId:r.id}))));
 app.post<{Params:{id:string;artifactId:string}}>('/v1/tracking/runs/:id/artifacts/:artifactId/register',{onRequest:auth},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().registerModel(session,identity,r.params.id,r.params.artifactId,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
}};
export default module;
