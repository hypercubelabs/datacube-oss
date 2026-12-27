import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey } from '@datacube/catalog';
import { notificationsRuntime } from '../notifications-runtime.ts';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}; const params={type:'object',required:['id'],properties:{id},additionalProperties:false} as const;
const revision=(v:unknown)=>{if(typeof v!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(v))throw new Refusal(400,'invalid_schema');return Number(v.slice(1,-1));};
const notifications:ApiModule={name:'notifications',register(app,context){
 let runtime:ReturnType<typeof notificationsRuntime>|undefined;
 const service=()=>context.notifications??(runtime??=notificationsRuntime(context)).service; const auth={onRequest:authenticate(context)};
 app.addHook('onReady',async()=>{if(context.security&&context.db){runtime??=notificationsRuntime(context);runtime.worker?.start();}});
 app.addHook('onClose',async()=>{await runtime?.close();});
 // usable=true (R3B): the alerts, jobs, schedules and signatures selector; only the destinations that the person can use for any member.
 app.get<{Querystring:{cursor?:string;limit?:string;usable?:string}}>('/v1/notification-destinations',{...auth,schema:{querystring:{type:'object',additionalProperties:false,properties:{cursor:{type:'string',maxLength:36},limit:{type:'string',pattern:'^[0-9]{1,3}$'},usable:{type:'string',enum:['true','false']}}}}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>{
  const page={cursor:r.query.cursor,...(r.query.limit?{limit:Number(r.query.limit)}:{})};
  return r.query.usable==='true'?service().listUsable(session,identity,page):service().list(session,identity,{requestId:r.id},page);
 }));
 app.post('/v1/notification-destinations',auth,async(r,p)=>{const v=await withIdentity(context,r,sessionRequirement,({session,identity})=>service().create(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.code(201).header('etag',`"${v.revision}"`).header('location',`/v1/notification-destinations/${v.id}`).send(v);});
 app.get<{Params:{id:string}}>('/v1/notification-destinations/:id',{...auth,schema:{params}},async(r,p)=>{const v=await withIdentity(context,r,sessionRequirement,({session,identity})=>service().get(session,identity,r.params.id,{requestId:r.id}));return p.header('etag',`"${v.revision}"`).send(v);});
 app.put<{Params:{id:string}}>('/v1/notification-destinations/:id',{...auth,schema:{params}},async(r,p)=>{const v=await withIdentity(context,r,sessionRequirement,({session,identity})=>service().update(session,identity,r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.header('etag',`"${v.revision}"`).send(v);});
 app.delete<{Params:{id:string}}>('/v1/notification-destinations/:id',{...auth,schema:{params}},async(r,p)=>{await withIdentity(context,r,sessionRequirement,({session,identity})=>service().remove(session,identity,r.params.id,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.code(204).send();});
 app.post('/v1/notification-deliveries',auth,async(r,p)=>{const v=await withIdentity(context,r,sessionRequirement,({session,identity})=>service().enqueue(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.code(202).header('location',`/v1/notification-deliveries/${v.id}`).send(v);});
 app.post<{Params:{id:string}}>('/v1/notification-destinations/:id/test',{...auth,schema:{params}},async(r,p)=>{const v=await withIdentity(context,r,sessionRequirement,({session,identity})=>service().test(session,identity,r.params.id,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.code(202).header('location',`/v1/notification-deliveries/${v.id}`).send(v);});
 app.get<{Params:{id:string}}>('/v1/notification-deliveries/:id',{...auth,schema:{params}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>service().getDelivery(session,identity,r.params.id,{requestId:r.id})));
}}; export default notifications;
