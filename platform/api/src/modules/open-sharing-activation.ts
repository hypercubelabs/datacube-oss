// Public activation does not create session: the signed capacity selects a tenant transaction and allows a single download.
import {createOpenRecipientActivationService,createOpenRecipientLifecycle,verifyRecipientActivationTicket,unwrap,assertIdempotencyKey} from '@datacube/catalog';
import type {OpenSharingContext,Denied,OpenRecipientMailPort} from '@datacube/catalog';
import {notificationsRuntime} from '../notifications-runtime.ts';
import {Refusal} from '@datacube/contracts-ts';
import {openRecipientCredentials} from '../../../apps/src/open-recipient-credentials.ts';
import {consumeAnonymousRate} from '../../../identity/src/api-tokens.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiModule} from '../module.ts';
import type {FastifyRequest,FastifyReply} from 'fastify';

const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'},params={type:'object',additionalProperties:false,required:['id'],properties:{id}};
const querystring={type:'object',additionalProperties:false,required:['ticket'],properties:{ticket:{type:'string',maxLength:4096}}};
const noStore=(reply:FastifyReply)=>reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').header('X-Robots-Tag','noindex, nofollow').header('X-Content-Type-Options','nosniff').header('X-Frame-Options','DENY').header('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
const revision=(r:FastifyRequest)=>{const match=typeof r.headers['if-match']==='string'?/^"([1-9][0-9]{0,8})"$/.exec(r.headers['if-match']):null;if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'required'}]);return Number(match[1]);};
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const module:ApiModule={name:'open-sharing-activation',register(app,context){
 const service=()=>{
  const security=context.security,origin=context.sqlGateway?.origin;
  if(!security||!origin)throw new Refusal(503,'dependency_unavailable');
  const credentials=openRecipientCredentials(security.identity);
  const mail:OpenRecipientMailPort=async(c,recipientId,activationId,email)=>{
   const notifications=notificationsRuntime(context).service,ctx={requestId:c.requestId};
   if(!await notifications.mailDestination(c.session,c.identity,ctx))return null;
   return unwrap(await notifications.enqueueMail(c.session,c.identity,{to:[email],source:{kind:'open_sharing_activation',id:recipientId,runId:activationId}},'open-sharing-activation:'+activationId,ctx)).id;
  };
  return {activation:createOpenRecipientActivationService({key:security.policy.versionKey,origin,credentials}),lifecycle:createOpenRecipientLifecycle(credentials,mail)};
 };
 const auth={onRequest:authenticate(context)};
 const run=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T|Denied>):Promise<T>=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({session,identity,policy:security.policy,requestId:r.id})));
 app.post('/v1/open-sharing/recipients/open',auth,async(r,reply)=>{
  noStore(reply);const item=await run(r,c=>service().lifecycle.create(c,r.body,assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.code(201).header('ETag','"'+item.revision+'"').send(item);
 });
 app.get<{Params:{id:string}}>('/v1/open-sharing/recipients/:id/activation',{...auth,schema:{params}},async(r,reply)=>{
  noStore(reply);return run(r,c=>service().activation.describe(c,r.params.id));
 });
 for(const action of ['rotate','revoke'] as const)app.post<{Params:{id:string}}>('/v1/open-sharing/recipients/:id/'+action,{...auth,schema:{params}},async(r,reply)=>{
  noStore(reply);const item=await run(r,c=>service().lifecycle.change(c,r.params.id,action,r.body,revision(r),assertIdempotencyKey(r.headers['idempotency-key'])));
  return reply.header('ETag','"'+item.revision+'"').send(item);
 });
 const publicRoot='/v1/open-sharing/activations/:id';
 const admit=async(r:FastifyRequest<{Params:{id:string};Querystring:{ticket:string}}>)=>{
  const {db,security}=context;if(!db||!security)throw new Refusal(503,'dependency_unavailable');
  if(typeof r.query.ticket!=='string'||typeof r.params.id!=='string')throw new Refusal(401,'unauthenticated');
  const ticket=verifyRecipientActivationTicket(security.policy.versionKey,r.query.ticket);
  if(ticket.activationId!==r.params.id)throw new Refusal(401,'unauthenticated');
  if(!await consumeAnonymousRate(db,r.ip))throw new Refusal(429,'quota_exceeded');
  return {db,ticket};
 };
 const admitted=new WeakMap<FastifyRequest,Awaited<ReturnType<typeof admit>>>();
 const guard=async(r:FastifyRequest<{Params:{id:string};Querystring:{ticket:string}}>,reply:FastifyReply)=>{
  noStore(reply);if(r.method==='POST'&&r.headers.origin!==undefined&&r.headers.origin!==context.sqlGateway?.origin)throw new Refusal(403,'forbidden');
  admitted.set(r,await admit(r));
 };
 app.get<{Params:{id:string};Querystring:{ticket:string}}>(publicRoot,{onRequest:guard,schema:{params,querystring}},async(r,reply)=>{
  const {db,ticket}=admitted.get(r)!,preview=await db.withTenant(ticket.tenantId,s=>service().activation.preview(s,r.query.ticket));
  // GET and HEAD never consume the credential. Mail and security scanners can safely preview the link.
  return reply.type('text/html; charset=utf-8').send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Datacube · OpenSharing</title><style>body{font:16px system-ui;background:#f5f6f7;color:#17202a;margin:0;padding:48px 20px}main{max-width:560px;margin:auto;background:white;border:1px solid #d5d9dd;border-radius:8px;padding:32px}h1{font-size:24px}button{background:#087f8c;border:0;border-radius:4px;color:white;font:inherit;padding:12px 20px;cursor:pointer}button:focus-visible{outline:3px solid #17202a;outline-offset:3px}@media(prefers-color-scheme:dark){body{background:#11171c;color:#edf2f5}main{background:#1c252d;border-color:#46515c}}</style><main><p>Datacube · OpenSharing</p><h1>Baixe sua credencial</h1><p>Destinatário: <strong>'+escape(preview.name)+'</strong></p><p>O arquivo pode ser baixado uma única vez. Guarde-o em local seguro: ele permite ler os dados compartilhados com você até a expiração ou revogação do acesso.</p><form method="post"><button type="submit">Baixar credencial</button></form></main></html>');
 });
 // Parser restricted to the public route: only accepts the empty form, without installing parser in the rest of the API.
 app.register(async child=>{
  child.addContentTypeParser('application/x-www-form-urlencoded',{parseAs:'string',bodyLimit:1024},(_r,body,done)=>{if(body!=='')done(new Refusal(400,'invalid_schema'));else done(null,{});});
  child.post<{Params:{id:string};Querystring:{ticket:string}}>(publicRoot,{onRequest:guard,bodyLimit:1024,schema:{params,querystring,body:{type:'object',additionalProperties:false}},preValidation:async r=>{if(r.body===undefined)r.body={};}},async(r,reply)=>{
   const {db,ticket}=admitted.get(r)!;
   // No error of issue/audit is captured within the transaction: activation and accreditation rollback together.
   let result:Awaited<ReturnType<ReturnType<typeof service>['activation']['consume']>>;
   try{result=await db.withTenant(ticket.tenantId,s=>service().activation.consume(s,r.query.ticket,r.id));}
   catch(error){throw error instanceof Refusal?error:new Refusal(503,'dependency_unavailable');}
   return reply.type('application/octet-stream').header('Content-Disposition','attachment; filename="'+result.filename+'"').send(Buffer.from(JSON.stringify(result.profile)));
  });
 });
}};
export default module;
