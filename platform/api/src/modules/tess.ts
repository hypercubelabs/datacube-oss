import type { FastifyRequest } from 'fastify';
import { assertIdempotencyKey } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { readHostedPolicy, writeHostedPolicy, auditDenied, isAdmin, listCapabilities, writeActivation, loadCapabilityCatalog, readCapabilityProposal } from '@datacube/ai-tess';
import { tessFor, capabilityPortsFor } from '../tess-runtime.ts';
import { tessLiveFor } from '../tess-live.ts';
import { tessEventsStream } from '../tess-events-stream.ts';
import type { ApiModule } from '../module.ts';
import { apiScopedContext, authenticate, sessionRequirement, withIdentity } from '../auth.ts';
const byId={type:'object',properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},required:['id'],additionalProperties:false};
const versionQuery={type:'object',properties:{version:{type:'string',pattern:'^r[1-9][0-9]*$'}},additionalProperties:false};
function revision(header:unknown):number {if(typeof header!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(header))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(header.slice(1,-1));}
// Data policy If-Match: "0" when never recorded.
function policyRevision(header:unknown):number {if(typeof header!=='string'||!/^"(0|[1-9][0-9]{0,8})"$/.test(header))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:'invalid'}]);return Number(header.slice(1,-1));}
/** Prefer: wait[=N] (N from 0 to 120 s). Without the header the answer is 202 immediately; with it the route awaits the final state or approval. */
function preferWait(header:unknown):number {
  if(header===undefined)return 0;
  const m=typeof header==='string'?/^\s*wait(?:=(\d{1,3}))?\s*$/i.exec(header):null;
  if(!m)return 0;
  const n=m[1]===undefined?120:Number(m[1]);
  if(n>120)throw new Refusal(400,'invalid_schema',[{field:'prefer',reason:'invalid'}]);
  return n*1000;
}
const checkedBody=(body:unknown):void=>{if(body!==undefined&&(body===null||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length))throw new Refusal(400,'invalid_schema');};
const tess:ApiModule={name:'tess',register(app,context){
  const need=()=>tessFor(context);
  // Never manufactures subject/admin or exchanges the delegation. Each candidato/ferramenta resolves the request token.
  const auth=(request:FastifyRequest):WithScope=>fn=>withIdentity(context,request,{scope:'read',callerKind:'any',allowDelegation:true},({session,identity})=>fn({session,identity}));
  const ctx=apiScopedContext;
  app.post('/v1/agents',{onRequest:authenticate(context)},async(r,p)=>p.code(201).header('etag','"1"').send(await need().registerAgent(auth(r),r.body,assertIdempotencyKey(r.headers['idempotency-key']),undefined,ctx(r))));
  app.post<{Params:{id:string}}>('/v1/agents/:id/versions',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{
    if(!r.body||typeof r.body!=='object'||(r.body as {id?:string}).id!==r.params.id)throw new Refusal(400,'invalid_schema');
    const expected=revision(r.headers['if-match']);return p.code(201).header('etag',`"${expected+1}"`).send(await need().registerAgent(auth(r),r.body,assertIdempotencyKey(r.headers['idempotency-key']),expected,ctx(r)));
  });
  app.get<{Params:{id:string};Querystring:{version?:string}}>('/v1/agents/:id',{onRequest:authenticate(context),schema:{params:byId,querystring:versionQuery}},async(r,p)=>{const value=await need().getAgent(auth(r),r.params.id,r.query.version,ctx(r));return p.header('etag',`"${value.ref.version.slice(1)}"`).send(value);});
  app.post('/v1/tess-documents',{onRequest:authenticate(context)},async(r,p)=>p.code(201).header('etag','"1"').send(await need().registerDocument(auth(r),r.body,assertIdempotencyKey(r.headers['idempotency-key']),undefined,ctx(r))));
  app.post<{Params:{id:string}}>('/v1/tess-documents/:id/versions',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{
    if(!r.body||typeof r.body!=='object'||(r.body as {id?:string}).id!==r.params.id)throw new Refusal(400,'invalid_schema');
    const expected=revision(r.headers['if-match']);return p.code(201).header('etag',`"${expected+1}"`).send(await need().registerDocument(auth(r),r.body,assertIdempotencyKey(r.headers['idempotency-key']),expected,ctx(r)));
  });
  app.get<{Params:{id:string};Querystring:{version?:string}}>('/v1/tess-documents/:id',{onRequest:authenticate(context),schema:{params:byId,querystring:versionQuery}},async(r,p)=>{const value=await need().getDocument(auth(r),r.params.id,r.query.version,ctx(r));return p.header('etag',`"${value.ref.version.slice(1)}"`).send(value);});
  app.post('/v1/conversations',{onRequest:authenticate(context)},async(r,p)=>{const c=await need().createConversation(auth(r),r.body,assertIdempotencyKey(r.headers['idempotency-key']),ctx(r));return p.code(201).header('etag',`"${c.revision}"`).header('location',`/v1/conversations/${c.ref.id}`).send(c);});
  app.get<{Params:{id:string}}>('/v1/conversations/:id',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{const c=await need().getConversation(auth(r),r.params.id,ctx(r));return p.header('etag',`"${c.revision}"`).send(c);});
  app.get<{Params:{id:string};Querystring:{before?:number;limit?:number}}>('/v1/conversations/:id/messages',{onRequest:authenticate(context),schema:{params:byId,querystring:{type:'object',properties:{before:{type:'integer',minimum:1},limit:{type:'integer',minimum:1,maximum:100}},additionalProperties:false}}},async r=>need().listConversationMessages(auth(r),r.params.id,r.query,ctx(r)));
  // DAT-173: Invocation is queued and executed by a worker; the default response is 202 with the receipt. `Prefer: wait[=N]` keeps the answer always (200).
  // Disconnecting the client does not abort anything: execution follows and result remains on receipt.
  app.post<{Params:{id:string}}>('/v1/agents/:id/invocations',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{
    const waitMs=preferWait(r.headers.prefer);
    if(waitMs>0)r.raw.socket?.setTimeout?.(waitMs+30_000);
    // The standard installation agent is updated (new tools) before responding, even if the panel has not reread the agent.
    if(/^tess(-[0-9]+)?$/.test(r.params.id))await need().defaultAgent(auth(r),ctx(r));
    const receipt=await need().invokeAndWait(auth(r),r.params.id,r.body,assertIdempotencyKey(r.headers['idempotency-key']),revision(r.headers['if-match']),ctx(r),waitMs);
    p.header('location',`/v1/agent-invocations/${receipt.ref.id}`);
    if(waitMs>0){p.header('preference-applied',`wait=${waitMs/1000}`);if(!['queued','running','cancel_requested'].includes(receipt.state))return need().resultOf(auth(r),receipt);}
    return p.code(202).send(receipt);
  });
  app.get<{Params:{id:string}}>('/v1/agent-invocations/:id',{onRequest:authenticate(context),schema:{params:byId}},async r=>need().getInvocation(auth(r),r.params.id,ctx(r)));
  // DAT-174: SSE (Last-Event-ID, agreed by LISTEN/NOTIFY) invoke events. Gateway does not buffer this route. Cancel stream does not affect execution.
  app.get<{Params:{id:string};Querystring:{after?:string}}>('/v1/agent-invocations/:id/events',{onRequest:authenticate(context),schema:{params:byId,querystring:{type:'object',properties:{after:{type:'string',maxLength:20}},additionalProperties:false}}},async(r,p)=>{
    const live=tessLiveFor(context);
    await tessEventsStream(r,p,{invocationId:r.params.id,read:(after,limit)=>need().readEvents(auth(r),r.params.id,after,limit,ctx(r)),bus:live.bus,listener:live.listener});
  });
  // DAT-203: steps with label and detail for the panel time line (consultation, tables, count). Same check of owner and ACL of the invocation GET.
  app.get<{Params:{id:string};Querystring:{after?:string}}>('/v1/agent-invocations/:id/steps',{onRequest:authenticate(context),schema:{params:byId,querystring:{type:'object',properties:{after:{type:'string',pattern:'^(0|[1-9][0-9]{0,2})$'}},additionalProperties:false}}},async(r,p)=>p.header('cache-control','no-store').send(await need().getSteps(auth(r),r.params.id,Number(r.query.after??0),ctx(r))));
  app.post<{Params:{id:string}}>('/v1/agent-invocations/:id/cancel',{onRequest:authenticate(context),schema:{params:byId}},async r=>{checkedBody(r.body);return need().cancelInvocation(auth(r),r.params.id,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r));});
  app.post<{Params:{id:string}}>('/v1/agent-invocations/:id/finish-now',{onRequest:authenticate(context),schema:{params:byId}},async r=>{checkedBody(r.body);return need().finishNow(auth(r),r.params.id,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r));});
  // DAT-196: Data policy sent to the cloud model. admin only; refusal is audited and confirmed before 403.
  app.get('/v1/tess/hosted-data-policy',{onRequest:authenticate(context)},async(r,p)=>{
    const result=await withIdentity(context,r,sessionRequirement,async({session,identity})=>{if(!isAdmin(identity)){await auditDenied(session,identity,'tess.hosted-data-policy.read',r.id);return null;}return readHostedPolicy(session,identity.principal.workspaceId);});
    if(!result)throw new Refusal(403,'forbidden');return p.header('etag',`"${result.version}"`).send(result);
  });
  app.put('/v1/tess/hosted-data-policy',{onRequest:authenticate(context)},async(r,p)=>{
    const expected=policyRevision(r.headers['if-match']),key=assertIdempotencyKey(r.headers['idempotency-key']);
    const result=await withIdentity(context,r,sessionRequirement,async({session,identity})=>{if(!isAdmin(identity)){await auditDenied(session,identity,'tess.hosted-data-policy.write',r.id);return null;}return writeHostedPolicy(session,identity,r.body,expected,key,r.id);});
    if(!result)throw new Refusal(403,'forbidden');return p.header('etag',`"${result.version}"`).send(result);
  });
  // DAT-176 T4: Tess capabilities. The published catalog does not connect anything; admin connects by workspace (immutable version, If-Match, antes/depois track).
  app.get('/v1/tess/capabilities',{onRequest:authenticate(context)},async(r,p)=>{
    const result=await withIdentity(context,r,sessionRequirement,async({session,identity})=>{if(!isAdmin(identity)){await auditDenied(session,identity,'tess.capabilities.read',r.id);return null;}return listCapabilities(session,identity.principal.workspaceId,loadCapabilityCatalog(),capabilityPortsFor(context));});
    if(!result)throw new Refusal(403,'forbidden');return p.header('etag',`"${result.version}"`).send(result);
  });
  app.put('/v1/tess/capabilities',{onRequest:authenticate(context)},async(r,p)=>{
    const expected=policyRevision(r.headers['if-match']),key=assertIdempotencyKey(r.headers['idempotency-key']);
    const result=await withIdentity(context,r,sessionRequirement,async({session,identity})=>{if(!isAdmin(identity)){await auditDenied(session,identity,'tess.capabilities.write',r.id);return null;}const catalog=loadCapabilityCatalog(),ports=capabilityPortsFor(context);await writeActivation(session,identity,r.body,expected,key,r.id,catalog,ports);return listCapabilities(session,identity.principal.workspaceId,catalog,ports);});
    if(!result)throw new Refusal(403,'forbidden');return p.header('etag',`"${result.version}"`).send(result);
  });
  app.get<{Params:{id:string}}>('/v1/tess/capability-proposals/:id',{onRequest:authenticate(context),schema:{params:byId}},async r=>withIdentity(context,r,sessionRequirement,({session,identity})=>readCapabilityProposal(session,identity,r.params.id,isAdmin(identity))));
  // DAT-48/51: Global Tess. Conversation remains private of the person; written with Idempotency-Key and change with If-Match.
  app.get('/v1/tess/agent',{onRequest:authenticate(context)},async r=>need().defaultAgent(auth(r),ctx(r)));
  app.get<{Querystring:{limit?:string;cursor?:string;q?:string}}>('/v1/conversations',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{limit:{type:'string',pattern:'^[0-9]{1,3}$'},cursor:{type:'string',minLength:1,maxLength:2048},q:{type:'string',minLength:1,maxLength:256}},additionalProperties:false}}},async r=>need().listConversations(auth(r),{...(r.query.limit!==undefined?{limit:Number(r.query.limit)}:{}),...(r.query.cursor!==undefined?{cursor:r.query.cursor}:{}),...(r.query.q!==undefined?{q:r.query.q}:{})},ctx(r)));
  app.patch<{Params:{id:string}}>('/v1/conversations/:id',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{const c=await need().patchConversation(auth(r),r.params.id,r.body,revision(r.headers['if-match']),ctx(r));return p.header('etag',`"${c.revision}"`).send(c);});
  app.post<{Params:{id:string}}>('/v1/conversations/:id/forget',{onRequest:authenticate(context),schema:{params:byId}},async r=>need().forgetConversation(auth(r),r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r)));
  app.post<{Params:{id:string}}>('/v1/conversations/:id/fork',{onRequest:authenticate(context),schema:{params:byId}},async(r,p)=>{const c=await need().forkConversation(auth(r),r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r));return p.code(201).header('etag',`"${c.revision}"`).header('location',`/v1/conversations/${c.ref.id}`).send(c);});
  app.post<{Params:{id:string}}>('/v1/conversations/:id/cancel',{onRequest:authenticate(context),schema:{params:byId}},async r=>need().cancelConversation(auth(r),r.params.id,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r)));
  // Ask first: approve resumes the call stopped; reject the close without running the tool. Returns the conversation as it stayed.
  for(const decision of ['approve','reject'] as const)app.post<{Params:{id:string;stepId:string}}>(`/v1/conversations/:id/steps/:stepId/${decision}`,{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id:byId.properties.id,stepId:byId.properties.id},required:['id','stepId'],additionalProperties:false}}},async(r,p)=>{
    const waitMs=preferWait(r.headers.prefer);if(waitMs>0)r.raw.socket?.setTimeout?.(waitMs+30_000);
    checkedBody(r.body);const c=await need().decideStep(auth(r),r.params.id,r.params.stepId,decision,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r),waitMs);
    p.header('etag',`"${c.revision}"`);
    // Approving returns 202 (the continuation runs in the background); rejecting is over. Prefer: wait wait waits for the continuation to stop or finish.
    if(waitMs>0)p.header('preference-applied',`wait=${waitMs/1000}`);
    return decision==='approve'&&waitMs===0?p.code(202).send(c):p.send(c);
  });
  app.put<{Params:{id:string;messageId:string}}>('/v1/conversations/:id/messages/:messageId/feedback',{onRequest:authenticate(context),schema:{params:{type:'object',properties:{id:byId.properties.id,messageId:byId.properties.id},required:['id','messageId'],additionalProperties:false}}},async(r,p)=>{const c=await need().feedbackMessage(auth(r),r.params.id,r.params.messageId,r.body,revision(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),ctx(r));return p.header('etag',`"${c.revision}"`).send(c);});
}};
export default tess;
