import fs from 'node:fs';
import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey } from '@datacube/catalog';
import { createMapRegions } from '../../../apps/src/map-regions.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import type { ApiModule } from '../module.ts';
const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',format:'uuid'}}};
function expected(value:unknown){if(typeof value!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(value))throw new Refusal(400,'invalid_schema');return Number(value.slice(1,-1));}
const regions:ApiModule={name:'map-regions',register(app,context){
  const service=context.db&&context.mapRegionsDirectory?createMapRegions(context.db,context.mapRegionsDirectory):null;
  const get=()=>{if(!service)throw new Refusal(503,'dependency_unavailable');return service;};
  const auth={onRequest:authenticate(context)};
  app.addHook('onClose',async()=>{await service?.close();});
  app.get('/v1/map-regions',auth,req=>withIdentity(context,req,sessionRequirement,({session,identity})=>get().list(session,identity)));
  app.post('/v1/map-regions',auth,async(req,reply)=>{
    const key=assertIdempotencyKey(req.headers['idempotency-key']);let launch:()=>void=()=>{};
    const result=await withIdentity(context,req,sessionRequirement,async({session,identity})=>{const value=await get().create(session,identity,req.body,key,req.id);if(value.state==='downloading')launch=()=>get().launch(session,identity,value.id);return value;});
    launch();return reply.code(201).header('etag',`"${result.revision}"`).send(result);
  });
  for(const action of ['chunk','complete','remove'] as const)app.route<{Params:{id:string}}>({method:action==='remove'?'DELETE':'POST',url:`/v1/map-regions/:id${action==='remove'?'':action==='chunk'?'/chunks':'/complete'}`,...auth,schema:{params},handler:async(req,reply)=>{
    const key=assertIdempotencyKey(req.headers['idempotency-key']),revision=expected(req.headers['if-match']);
    if(action!=='chunk'&&req.body!=null)throw new Refusal(400,'invalid_schema');
    let after:()=>Promise<void>|void=()=>{};
    const result=await withIdentity(context,req,sessionRequirement,async({session,identity})=>{const value=await get().change(session,identity,req.params.id,revision,key,action,req.body,req.id);if(action==='complete'&&value.state==='verifying')after=()=>get().launch(session,identity,value.id);if(action==='remove')after=()=>get().removed(session,identity,value.id);return value;});
    await after();return reply.header('etag',`"${result.revision}"`).send(result);
  }});
  app.get<{Params:{id:string}}>('/v1/map-regions/:id/tiles',{...auth,schema:{params}},async(req,reply)=>{
    const r=await withIdentity(context,req,sessionRequirement,({session,identity})=>get().tiles(session,identity,req.params.id));
    let start=0,end=r.bytes-1;
    if(req.headers.range){const m=/^bytes=([0-9]+)-([0-9]*)$/.exec(req.headers.range);if(!m)throw new Refusal(400,'invalid_schema');start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),end):end;if(!Number.isSafeInteger(start)||start>end)throw new Refusal(400,'invalid_schema');reply.code(206).header('content-range',`bytes ${start}-${end}/${r.bytes}`);}
    return reply.type('application/octet-stream').header('accept-ranges','bytes').header('etag',`"${r.sha256}"`).header('content-length',end-start+1).send(fs.createReadStream(r.file,{start,end}));
  });
}};export default regions;
