import { randomUUID } from 'node:crypto';
import { assertIdempotencyKey } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { AgentRequest, ResourceRef, TessAssistantResponse, TessAgentVersion, TessInvocation, TessInvocationReceipt } from '@datacube/contracts-ts';
import type { WithScope } from '@datacube/ai-router';
import { publishPolicy } from '@datacube/policy';
import type { TessService } from './index.ts';
import { committingAuth, createStore, hidden, inScope, refOf } from './store.ts';
import type { Context, Scope } from './store.ts';
import { safeText } from './protocol.ts';
import { assistantSchemas, assertTypedExecutionScope, assertTypedReadScope, budget, evidence, evidenceDigest, validateWidget, withContext } from './operation-context.ts';
import type { AssistantOperation, Evidence, Options, Request } from './operation-context.ts';

export { assistantSchemas, scrub } from './operation-context.ts';
export type { AssistantOperation, VolumeDescription } from './operation-context.ts';
type Surface = NonNullable<AgentRequest['context']>['surface'];
interface Row {response_id:string;subject_id:string;operation:AssistantOperation;input_digest:string;request:Request;evidence_digest:string;state:string;body:TessAssistantResponse|null;agent:ResourceRef|null;conversation:ResourceRef|null;invocation_id:string|null;expired:boolean}
const invalid=()=>new Refusal(400,'invalid_schema');
const interrupted=()=>new Refusal(409,'invalid_transition');
/** Standard surface of each operation when the route does not inform another. */
const defaultSurface:Record<AssistantOperation,Surface>={'notebook.generate':'notebook','sql.generate':'sql_editor','sql.explain':'sql_editor','sql.fix':'sql_editor','catalog.describe':'catalog','catalog.ask':'catalog','dashboard.widget':'dashboard','automation.describe':'automations'};
export const surfaces:readonly Surface[]=['panel','sql_editor','notebook','catalog','dashboard','home','automations','genie','cli'];

async function readRow(options:Options,scope:Scope,id:string,ctx:Context):Promise<Row>{
 const {session:s,identity:i}=scope;
 const row=(await s.query<Row>('SELECT *,expires_at<=clock_timestamp() AS expired FROM tess.assistant_responses WHERE tenant_id=$1 AND workspace_id=$2 AND response_id=$3',[s.tenantId,i.principal.workspaceId,id])).rows[0];
 if(!row||row.subject_id!==i.principal.subjectId||row.expired)throw hidden();
 const store=createStore(options.policy,ctx);await store.allow(s,i,refOf(s,i,'assistant-response',id),'read');
 let fresh:Evidence;try{fresh=await evidence(options,scope,row.request,ctx,row.operation);}catch(error){if(error instanceof Refusal&&[403,404].includes(error.status))throw hidden();throw error;}
 if(evidenceDigest(fresh)!==row.evidence_digest)throw hidden();
 if(row.agent){await store.agent(s,i,row.agent.id,row.agent.version);await store.allow(s,i,row.agent,'invoke');}
 if(row.conversation)await store.conversation(s,i,row.conversation.id);
 if(row.body?.operation==='dashboard.widget')await validateWidget(options,scope,row.body.payload.widget,row.request.datasets!,ctx);
 return row;
}
/** Also called by the gross router GET; read-any never exceeds the privacy of the receipt. */
export async function validateAssistantModel(options:Options,scope:Scope,conversationId:string,invocationId:string,ctx:Context):Promise<boolean>{
 const {session:s,identity:i}=scope;
 const row=(await s.query<{response_id:string}>('SELECT response_id FROM tess.assistant_responses WHERE tenant_id=$1 AND workspace_id=$2 AND conversation->>\'id\'=$3',[s.tenantId,i.principal.workspaceId,conversationId])).rows[0];
 if(!row)return false;
 const current=await readRow(options,scope,row.response_id,ctx);
 if(current.state!=='succeeded'||current.body?.modelInvocation.id!==invocationId)throw hidden();
 return true;
}
/** Derivative agent (Tess and CLI): Space instructions in layer 3 and dataset scope that the core revalidates at each use. */
export interface DerivedAgent {id:string;instructions:string;scopeDatasets?:string[]}
type Stage='context_validated'|'model_pending'|'response_validated'|'saving';
export interface GenerateExecution {signal?:AbortSignal;surface?:Surface;language?:string;agent?:DerivedAgent;onProgress?:(stage:Stage)=>void}
export interface AssistantAccepted {assistantResponseId:string;invocation:TessInvocationReceipt}

/**
 * * /v1/tess/* route adapter: mounts the context of the operation, queues an invocation at the core and waits (or returns the receipt, with Prefer: respond-async). Do
 * not call the model router: the typed turn rotates in the core (typed-turn.ts), in the same durable flow of the panel.
 */
export function createAssistantService(options:Options & {tess:Pick<TessService,'registerAgent'|'getAgent'|'createConversation'|'patchConversation'|'enqueue'|'getInvocation'|'waitInvocation'|'readEvents'|'cancelInvocation'|'resultOf'>}){
 /** Progress derived from the durable events of invocation (same four steps before). Ends when the invocation goes out of progress or the term ends. */
 async function watch(auth:WithScope,id:string,ctx:Context,waitMs:number,onProgress:NonNullable<GenerateExecution['onProgress']>):Promise<void>{
  const until=Date.now()+waitMs;let after=0;
  for(;;){
   const page=await options.tess.readEvents(auth,id,after,100,ctx);
   for(const event of page.events){after=event.seq;
    if(event.kind==='step_started'&&event.payload.tool==='context')onProgress('context_validated');
    else if(event.kind==='step_started'&&event.payload.tool==='model')onProgress('model_pending');
    else if(event.kind==='model_completed')onProgress('response_validated');}
   if(!['queued','running','cancel_requested'].includes(page.state)||Date.now()>=until)return;
   await new Promise<void>(resolve=>setTimeout(resolve,80));
  }
 }
 /** Body of receipt from the typed result of invocation; record once (the second concurrent recording produces the same body). */
 async function settle(auth:WithScope,row:Row,ctx:Context,waitMs:number,onProgress?:GenerateExecution['onProgress']):Promise<TessAssistantResponse>{
  const run=committingAuth(auth);
  if(!row.invocation_id)throw interrupted();
  let result:TessInvocation;
  try{
   if(onProgress)await watch(auth,row.invocation_id,ctx,waitMs,onProgress);
   const receipt=await options.tess.waitInvocation(auth,row.invocation_id,ctx,waitMs);
   result=await options.tess.resultOf(auth,receipt);
  }catch(error){
   // Invocation failure (or cancellation) closes the receipt; waiting no longer changes anything.
   if(!(error instanceof Refusal)||error.status!==503||error.code!=='dependency_unavailable')await run(async({session:s,identity:i})=>{await s.query('UPDATE tess.assistant_responses SET state=\'failed\' WHERE tenant_id=$1 AND workspace_id=$2 AND response_id=$3 AND subject_id=$4 AND state=\'running\'',[s.tenantId,i.principal.workspaceId,row.response_id,i.principal.subjectId]);}).catch(()=>{});
   throw error;
  }
  const typed=result.typed,model=result.modelInvocations.at(-1);
  if(!typed||!model)throw new Refusal(422,'capability_unsupported');
  const ref:ResourceRef={tenantId:result.ref.tenantId,workspaceId:result.ref.workspaceId,kind:'assistant-response',id:row.response_id,version:'r1'};
  const value={ref,operation:typed.operation,answer:typed.answer,payload:typed.payload,sources:typed.sources,modelInvocation:model,usage:typed.usage,...(typed.run?{run:typed.run}:{})};
  if(!isValid('TessAssistantResponse',value))throw new Refusal(422,'capability_unsupported');
  const response=value as unknown as TessAssistantResponse;
  await run(async scope=>{
   const {session:s,identity:i}=scope;
   await readRow(options,scope,row.response_id,ctx);
   const done=await s.query('UPDATE tess.assistant_responses SET body=$4,state=\'succeeded\' WHERE tenant_id=$1 AND workspace_id=$2 AND response_id=$3 AND state=\'running\'',[s.tenantId,i.principal.workspaceId,row.response_id,response]);
   if(done.rowCount===1)await createStore(options.policy,ctx).audit(s,i,'assistant.finish',ref,{operation:row.operation,modelInvocation:response.modelInvocation,usage:response.usage});
  });
  return response;
 }
 async function get(auth:WithScope,id:string,query:{limit?:number;cursor?:string},ctx:Context){
  if(query.cursor!==undefined||query.limit!==undefined&&(!Number.isInteger(query.limit)||query.limit<1||query.limit>100))throw invalid();
  const row=await committingAuth(auth)(scope=>readRow(options,scope,id,ctx));
  // Answer requested with Prefer: respond-async: the receipt is closed at first reading after the end of the invocation.
  if(row.state==='running'&&row.invocation_id)return {items:[await settle(auth,row,ctx,0)],nextCursor:null};
  if(row.state!=='succeeded'||!row.body)throw interrupted();
  return {items:[row.body],nextCursor:null};
 }
 /** Current response status: invocation id and receipt (the 202 monitor). */
 async function status(auth:WithScope,id:string,ctx:Context):Promise<AssistantAccepted>{
  const row=await committingAuth(auth)(scope=>readRow(options,scope,id,ctx));
  if(!row.invocation_id)throw interrupted();
  return {assistantResponseId:id,invocation:await options.tess.getInvocation(auth,row.invocation_id,ctx)};
 }
 /** Book the receipt, register the agent and queue the invocation. Return the answer when the key has one ready. */
 async function start(auth:WithScope,operation:AssistantOperation,request:unknown,key:string,ctx:Context,execution:GenerateExecution):Promise<{replay:TessAssistantResponse}|{pending:Row}|{started:Row;receipt:TessInvocationReceipt}>{
  execution.signal?.throwIfAborted();
  if(!isValid(assistantSchemas[operation],request))throw invalid();assertIdempotencyKey(key);
  if(execution.surface!==undefined&&!surfaces.includes(execution.surface))throw invalid();
  const input=(operation==='catalog.describe'?{modelPolicy:'default',maxOutputTokens:1024,language:'en',...request as object}:request) as Request,run=committingAuth(auth),inputDigest=digest({operation,input});
  assertTypedReadScope(ctx,operation);
  assertTypedExecutionScope(ctx,operation,input);
  const accepted=await run(async scope=>{
   const {session:s,identity:i}=scope,store=createStore(options.policy,ctx);
   await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}/${i.principal.workspaceId}/assistant/${i.principal.subjectId}/${operation}/${key}`]);
   const prior=(await s.query<{response_id:string;input_digest:string}>('SELECT response_id,input_digest FROM tess.assistant_responses WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND idempotency_key=$4 AND operation=$5',[s.tenantId,i.principal.workspaceId,i.principal.subjectId,key,operation])).rows[0];
   if(prior){const row=await readRow(options,scope,prior.response_id,ctx);if(row.input_digest!==inputDigest)throw new Refusal(409,'idempotency_conflict');if(row.state==='succeeded'&&row.body)return {replay:row.body} as const;if(row.state==='running'&&row.invocation_id)return {pending:row} as const;throw interrupted();}
   const effective=await withContext(options,scope,operation,input,ctx),fresh=await evidence(options,scope,effective,ctx,operation),id=randomUUID(),ref=refOf(s,i,'assistant-response',id);
   // Grants only after being created authorized, never by isOwner or privileged identity.
   await store.allow(s,i,ref,'create');
   // Only persist references for revalidation, never user SQL/prompt/erro or sample lines.
   const stored:Request={modelPolicy:input.modelPolicy,maxOutputTokens:input.maxOutputTokens,...(operation==='catalog.describe'?{language:input.language!}:{}),...(input.kind?{kind:input.kind,id:input.id!}:{}),...(effective.dataset?{dataset:effective.dataset}:{}),...(effective.datasets?{datasets:effective.datasets}:{}),...(effective.auto?{auto:true}:{}),...(input.columns?{columns:input.columns}:{}),...(input.resultId?{resultId:input.resultId,sampleAuthorizationToken:fresh.sampleAuthorizationToken!}:{}),...(input.currentWidget?{currentWidget:input.currentWidget}:{})};
   await s.query('INSERT INTO tess.assistant_responses(tenant_id,workspace_id,response_id,subject_id,operation,input_digest,idempotency_key,state,request,evidence_digest) VALUES($1,$2,$3,$4,$5,$6,$7,\'reserved\',$8,$9)',[s.tenantId,i.principal.workspaceId,id,i.principal.subjectId,operation,inputDigest,key,stored,evidenceDigest(fresh)]);
   await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:`assistant-owner-${id}`,workspaceId:i.principal.workspaceId,subject:{kind:i.principal.subjectKind,id:i.principal.subjectId},resource:{kind:'assistant-response',id},operations:['read']});
   await store.audit(s,i,'assistant.reserve',ref,{operation});
   return {ref,subject:i.principal.subjectId,stored,classification:fresh.classification,selection:effective.datasets??(effective.dataset?[effective.dataset]:[])} as const;
  });
  if('replay' in accepted)return {replay:accepted.replay as TessAssistantResponse};
  if('pending' in accepted)return {pending:accepted.pending as Row};
  const {ref,subject,stored}=accepted;
  try{
   const spec={id:execution.agent?.id??`assistant-${ref.id}`,instructions:execution.agent?.instructions??'Typed assistant turn.',modelPolicy:input.modelPolicy,tools:[],...(execution.agent?.scopeDatasets?{scope:{datasets:execution.agent.scopeDatasets}}:{}),maxSteps:1,maxOutputTokens:input.maxOutputTokens,classification:accepted.classification,policyDocuments:[],memoryExtraction:false};
   // Derivative agent (Tess and CLI): one by space review, reused between messages; ephemeral is born by response.
   const register=()=>options.tess.registerAgent(run,spec,execution.agent?`agent-${spec.id}`:`agent-${ref.id}`,undefined,ctx) as Promise<TessAgentVersion>;
   const agent=execution.agent?await options.tess.getAgent(run,spec.id,undefined,ctx).catch(async error=>{if(!(error instanceof Refusal)||error.status!==404)throw error;return register().catch(async e=>{if(e instanceof Refusal&&e.status===409)return options.tess.getAgent(run,spec.id,undefined,ctx);throw e;});}):await register();
   const ownerRead=(resource:ResourceRef)=>run(async({session:s,identity:i})=>{inScope(s,i,ref);if(i.principal.subjectId!==subject)throw hidden();await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:`assistant-${resource.kind}-${ref.id}`,workspaceId:i.principal.workspaceId,subject:{kind:i.principal.subjectKind,id:subject},resource:{kind:resource.kind,id:resource.id},operations:['read']});});
   await ownerRead(agent.ref);
   const created=await options.tess.createConversation(run,{agent:agent.ref},`conversation-${ref.id}`,ctx);
   // Operation of the wizard runs without person to approve step by step: the Ask first pattern of the conversation is not valid here (actions continue only proposals).
   const conversation=created.approvalMode==='auto'?created:await options.tess.patchConversation(run,created.ref.id,{approvalMode:'auto'},created.revision,ctx);
   await ownerRead(conversation.ref);
   // Agente/conversa public have already checked create/read. The execution requires invoke in force.
   const fresh=await run(async scope=>{
    const {session:s,identity:i}=scope,store=createStore(options.policy,ctx);await store.allow(s,i,agent.ref,'invoke');
    await store.conversation(s,i,conversation.ref.id);
    return evidence(options,scope,stored,ctx,operation);
   });
   void fresh;
   const prompt=safeText(input.prompt??input.sql??input.cellSource??operation).slice(0,2000)||operation;
   const body:AgentRequest={mode:operation==='sql.explain'?'explain':'ask',conversation:conversation.ref,prompt,sources:[],budget:{...budget,egressHosts:[]},context:{surface:execution.surface??defaultSurface[operation],operation,operationInput:{...input,...(stored.sampleAuthorizationToken?{sampleAuthorizationToken:stored.sampleAuthorizationToken}:{})} as unknown as Record<string,unknown>,selection:accepted.selection,...(execution.language?{language:execution.language}:{})}};
   const receipt=await options.tess.enqueue(run,agent.ref.id,body,`assistant-${ref.id}`,conversation.revision,ctx);
   const row=await run(async scope=>{
    const {session:s,identity:i}=scope;
    const current=await evidence(options,scope,stored,ctx,operation);
    await s.query('UPDATE tess.assistant_responses SET agent=$4,conversation=$5,evidence_digest=$6,invocation_id=$7,state=\'running\' WHERE tenant_id=$1 AND workspace_id=$2 AND response_id=$3 AND state=\'reserved\'',[s.tenantId,i.principal.workspaceId,ref.id,agent.ref,conversation.ref,evidenceDigest(current),receipt.ref.id]);
    return readRow(options,scope,ref.id,ctx);
   });
   return {started:row,receipt};
  }catch(error){
   await run(async({session:s,identity:i})=>{inScope(s,i,ref);await s.query('UPDATE tess.assistant_responses SET state=\'failed\' WHERE tenant_id=$1 AND workspace_id=$2 AND response_id=$3 AND subject_id=$4 AND state IN (\'reserved\',\'running\')',[s.tenantId,i.principal.workspaceId,ref.id,subject]);}).catch(()=>{});
   throw error;
  }
 }
 /** Expects the invocation (up to 120 s) and returns the answer of always. Cancel the connection asks for the invocation to be cancelled. */
 async function finish(auth:WithScope,row:Row,ctx:Context,execution:GenerateExecution):Promise<TessAssistantResponse>{
  const abort=()=>{if(row.invocation_id)void options.tess.cancelInvocation(auth,row.invocation_id,undefined,`cancel-${row.response_id}`,ctx).catch(()=>{});};
  execution.signal?.addEventListener('abort',abort,{once:true});
  try{return await settle(auth,row,ctx,120_000,execution.onProgress);}finally{execution.signal?.removeEventListener('abort',abort);}
 }
 async function generate(auth:WithScope,operation:AssistantOperation,request:unknown,key:string,ctx:Context,execution:GenerateExecution={}):Promise<TessAssistantResponse>{
  const begun=await start(auth,operation,request,key,ctx,execution);
  if('replay' in begun)return begun.replay;
  return finish(auth,'pending' in begun?begun.pending:begun.started,ctx,execution);
 }
 /** Prefer: respond-async: Returns the response id and the invocation receipt without waiting. The answer exits from GET /v1/tess/assistant-responses/{id}. */
 async function accept(auth:WithScope,operation:AssistantOperation,request:unknown,key:string,ctx:Context,execution:GenerateExecution={}):Promise<AssistantAccepted>{
  const begun=await start(auth,operation,request,key,ctx,execution);
  if('replay' in begun)return status(auth,begun.replay.ref.id,ctx);
  const row='pending' in begun?begun.pending:begun.started;
  return {assistantResponseId:row.response_id,invocation:'receipt' in begun?begun.receipt:await options.tess.getInvocation(auth,row.invocation_id!,ctx)};
 }
 return {generate,accept,get,status};
}
