// Notebook snapshots between local recipients. Open table protocol and normal editor remain separate.
import {createHmac} from 'node:crypto';
import {createOpenSharingNotebooks,assertIdempotencyKey,unwrap} from '@datacube/catalog';
import type {OpenSharingContext,Denied} from '@datacube/catalog';
import {createNotebooksService,createOpenSharingNotebookSnapshotPort,revisionFrom} from '@datacube/notebooks';
import {createRunsService} from '@datacube/runs';
import {createQueriesService} from '@datacube/queries';
import {Refusal,isValid} from '@datacube/contracts-ts';
import type {FastifyRequest} from 'fastify';
import type {ApiModule,ApiContext} from '../module.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const alias={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,62}$'};
type Target={publisher:string;id:string;alias:string};
const services=new WeakMap<ApiContext,ReturnType<typeof createOpenSharingNotebooks>>();
/** A context service of the API: Open protocol (open-sharing-protocol.ts) reads the same snapshots through the same port of Notebooks. */
export function openSharingNotebooksOf(context:ApiContext){
 const security=context.security;if(!security?.catalog)throw new Refusal(503,'dependency_unavailable');
 let service=services.get(context);
 if(!service){
  const runs=context.runs??createRunsService({policy:security.policy});
  const notebooks=createNotebooksService({catalog:security.catalog,runs,queries:createQueriesService({catalog:security.catalog,runs,policy:security.policy}),policy:security.policy,
   cursorKey:createHmac('sha256',security.policy.versionKey).update('datacube/notebook-cursors/v1').digest()});
  service=createOpenSharingNotebooks(createOpenSharingNotebookSnapshotPort(notebooks));services.set(context,service);
 }return service;
}
const module:ApiModule={name:'open-sharing-notebooks',register(app,context){
 const need=()=>openSharingNotebooksOf(context);
 const options=(names:string[],paged=false)=>({onRequest:authenticate(context),schema:{params:{type:'object',required:names,additionalProperties:false,properties:Object.fromEntries(names.map(name=>[name,name==='alias'?alias:id]))},
  querystring:paged?{type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:256},cursor:{type:'string',maxLength:2048},limit:{type:'string',pattern:'^(?:[1-9][0-9]?|100)$'}}}:{type:'object',additionalProperties:false}}});
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id})));
 app.get<{Querystring:{q?:string;limit?:string;cursor?:string}}>('/v1/open-sharing/notebooks/received',options([],true),r=>run(r,c=>need().received(c,{...r.query,limit:r.query.limit===undefined?undefined:Number(r.query.limit)})));
 const root='/v1/open-sharing/shares/:id/notebooks';
 app.get<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{const value=await run(r,c=>need().list(c,r.params.id));return reply.header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);});
 app.post<{Params:{id:string}}>(root,options(['id']),async(r,reply)=>{
  if(!isValid('OpenSharingNotebookAddRequest',r.body))throw new Refusal(400,'invalid_schema');
  const request=r.body as {notebookId:string;version:string;alias:string};
  const value=await run(r,c=>need().add(c,r.params.id,request,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+value.revision+'"').header('Cache-Control','no-store').send(value);
 });
 app.delete<{Params:{id:string;alias:string}}>(root+'/:alias',options(['id','alias']),async(r,reply)=>{
  const value=await run(r,c=>need().remove(c,r.params.id,r.params.alias,revisionFrom(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.header('ETag','"'+value.revision+'"').send(value);
 });
 const received='/v1/open-sharing/received/:publisher/:id/notebooks/:alias';
 app.get<{Params:Target}>(received,options(['publisher','id','alias']),async(r,reply)=>{
  const value=await run(r,c=>need().preview(c,r.params.publisher,r.params.id,r.params.alias));return reply.header('Cache-Control','no-store').send(value);
 });
 app.post<{Params:Target}>(received+'/clones',options(['publisher','id','alias']),async(r,reply)=>{
  if(!isValid('OpenSharingNotebookCloneRequest',r.body))throw new Refusal(400,'invalid_schema');
  const request=r.body as {name:string;parentId:string};
  const doc=await run(r,c=>need().clone(c,r.params.publisher,r.params.id,r.params.alias,request,assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+doc.revision+'"').header('Cache-Control','no-store').header('Location','/v1/notebooks/'+doc.ref.id).send(doc);
 });
}};
export default module;
