import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent, unwrap } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { Conversation, ResourceRef, TessAgentSpec, TessAgentVersion, TessDocument, TessDocumentRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { WithScope } from '@datacube/ai-router';
import { indexRemove, indexUpsert } from '@datacube/search';
import { readRecent, writeMessages } from './conversation-messages.ts';
import { bad, checked, conflict, denied, provisionalTitle, safeText } from './protocol.ts';

export interface Context { requestId:string;/** DAT-303: scopes of the API token that created the invocation (absent = person session). */tokenScopes?:ReadonlyArray<{family:string;access:'read'|'write'}> }
export interface Scope { session:TenantSession;identity:ResolvedIdentity }
export type Auth = WithScope;
export const refOf=(s:TenantSession,i:ResolvedIdentity,kind:string,id:string,revision=1):ResourceRef=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version:`r${revision}`});
export const hidden=():Refusal=>new Refusal(404,'not_found');
export function inScope(s:TenantSession,i:ResolvedIdentity,r:ResourceRef):void {
  if(r.tenantId!==s.tenantId||r.tenantId!==i.principal.tenantId||r.workspaceId!==i.principal.workspaceId)throw hidden();
}
/** Only refusal of access confirms the audit. Validation/transaction failure undoes effects. */
export function committingAuth(auth:Auth):Auth {
  return async fn=>{
    const result=await auth(async scope=>{try{return {value:await fn(scope)};}catch(error){if(error instanceof Refusal&&[401,403,404].includes(error.status))return {error};throw error;}});
    if('error' in result)throw result.error;return result.value;
  };
}
/**
 * * Lock the conversation before any line of call (DAT-332). Whoever records the answer stops the conversation and then the invocation;
 * whoever cancels or closes follows the same order, otherwise both transactions can wait for each other. It just locks: the caller checks the access.
 */
export async function lockConversation(s:TenantSession,workspaceId:string,id:string):Promise<void>{
  await s.query('SELECT 1 FROM tess.conversations WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 FOR UPDATE',[s.tenantId,workspaceId,id]);
}
export function createStore(policy:DecideOptions,context:Context) {
  async function alive(s:TenantSession,i:ResolvedIdentity,r:ResourceRef):Promise<void>{
    inScope(s,i,r);
    if(Date.parse(i.principal.sessionExpiresAt)<=Date.now())throw denied();
    const gone=await s.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4',[s.tenantId,r.workspaceId,r.kind,r.id]);
    if(gone.rows.length)throw hidden();
  }
  async function allow(s:TenantSession,i:ResolvedIdentity,r:ResourceRef,operation:string):Promise<void>{
    await alive(s,i,r);
    const {decision}=await decideAndAudit(s,i,{resource:r,operation,purpose:i.principal.purpose},context,policy);
    if(!decision.allow||decision.rowFilterDigest!==null)throw hidden();
  }
  async function audit(s:TenantSession,i:ResolvedIdentity,operation:string,r:ResourceRef,payload:unknown={}) {
    await record(s,{principal:i.principal,operation:`tess.${operation}`,resource:r,decision:'allowed',policyVersion:await currentPolicyVersion(s,r.workspaceId,policy.versionKey),requestId:context.requestId,payload});
  }
  async function agent(s:TenantSession,i:ResolvedIdentity,id:string,version?:string):Promise<TessAgentVersion>{
    const r=refOf(s,i,'agent',id);await allow(s,i,r,'read');
    if(version&&!/^r[1-9][0-9]*$/.test(version))throw bad('agent.version');
    const found=await s.query<{body:TessAgentVersion}>(`SELECT body FROM tess.agents WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 ${version?'AND revision=$4':''} ORDER BY revision DESC LIMIT 1`,[s.tenantId,r.workspaceId,id,...(version?[Number(version.slice(1))]:[])]);
    if(!found.rows[0])throw hidden();return found.rows[0].body;
  }
  async function document(s:TenantSession,i:ResolvedIdentity,id:string,version?:string):Promise<TessDocument>{
    const r=refOf(s,i,'knowledge-chunk',id);await allow(s,i,r,'read');
    if(version&&!/^r[1-9][0-9]*$/.test(version))throw bad('document.version');
    const found=await s.query<{body:TessDocument}>(`SELECT body FROM tess.knowledge_chunks WHERE tenant_id=$1 AND workspace_id=$2 AND document_id=$3 ${version?'AND revision=$4':''} ORDER BY revision DESC LIMIT 1`,[s.tenantId,r.workspaceId,id,...(version?[Number(version.slice(1))]:[])]);
    if(!found.rows[0])throw hidden();return found.rows[0].body;
  }
  async function conversation(s:TenantSession,i:ResolvedIdentity,id:string,lock=false):Promise<Conversation>{
    await alive(s,i,refOf(s,i,'conversation',id));
    const row=await s.query<{body:Conversation;subject_id:string}>(`SELECT body,subject_id FROM tess.conversations WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 ${lock?'FOR UPDATE':''}`,[s.tenantId,i.principal.workspaceId,id]);
    if(!row.rows[0]||row.rows[0].subject_id!==i.principal.subjectId)throw hidden();
    await allow(s,i,row.rows[0].body.ref,'read');
    // DAT-177: the guard body only metadata; the latest messages come from the table itself and `messageCount` brings the total.
    const {messages,total}=await readRecent({s,ws:i.principal.workspaceId,id},);
    return {...row.rows[0].body,messages,messageCount:total};
  }
  /** Saves the conversation: novas/alteradas messages in the own table and metadata in the body (without rerecording the history). */
  async function saveConversation(s:TenantSession,i:ResolvedIdentity,next:Conversation,revision:number):Promise<void>{
    const {messages,messageCount:_count,...rest}=next;void _count;
    await writeMessages({s,ws:i.principal.workspaceId,id:next.ref.id},messages);
    await s.query('UPDATE tess.conversations SET body=$4,revision=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3',[s.tenantId,i.principal.workspaceId,next.ref.id,{...rest,messages:[]},revision]);
  }
  async function insertConversation(s:TenantSession,i:ResolvedIdentity,value:Conversation):Promise<void>{
    const {messages,messageCount:_count,...rest}=value;void _count;
    await s.query('INSERT INTO tess.conversations(tenant_id,workspace_id,conversation_id,subject_id,body,revision) VALUES($1,$2,$3,$4,$5,$6)',[s.tenantId,i.principal.workspaceId,value.ref.id,i.principal.subjectId,{...rest,messages:[]},value.revision]);
    await writeMessages({s,ws:i.principal.workspaceId,id:value.ref.id},messages);
  }
  async function register(s:TenantSession,i:ResolvedIdentity,request:unknown,key:string,expected:number|undefined,kind:'agent'|'knowledge-chunk') {
    const name=kind==='agent'?'TessAgentSpec':'TessDocumentRequest';
    const body=checked<TessAgentSpec|TessDocumentRequest>(name,request);
    if(safeText(JSON.stringify(body))!==JSON.stringify(body))throw bad('content');
    const r=refOf(s,i,kind,body.id);
    await allow(s,i,r,expected===undefined?'create':'write');
    const inputDigest=digest({body,expected:expected??null,kind,workspace:r.workspaceId});
    const operation=`tess.register.${kind}`;
    const prior=await beginIdempotent<{id:string;version:string}>(s,i.principal.subjectId,operation,key,inputDigest);
    if(prior.replay)return kind==='agent'?agent(s,i,prior.replay.id,prior.replay.version):document(s,i,prior.replay.id,prior.replay.version);
    const table=kind==='agent'?'agents':'knowledge_chunks',column=kind==='agent'?'agent_id':'document_id';
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}/${r.workspaceId}/${kind}/${body.id}`]);
    const head=await s.query<{revision:number}>(`SELECT revision FROM tess.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND ${column}=$3 ORDER BY revision DESC LIMIT 1`,[s.tenantId,r.workspaceId,body.id]);
    const previous=head.rows[0]?.revision;
    if(expected===undefined?previous!==undefined:previous!==expected)throw conflict();
    const revision=(previous??0)+1;r.version=`r${revision}`;
    const value=kind==='agent'?assertValid<TessAgentVersion>('TessAgentVersion',{ref:r,spec:body as TessAgentSpec,instructionsDigest:digest((body as TessAgentSpec).instructions)}):assertValid<TessDocument>('TessDocument',{ref:r,document:body as TessDocumentRequest});
    await s.query(`INSERT INTO tess.${table}(tenant_id,workspace_id,${column},revision,body) VALUES($1,$2,$3,$4,$5)`,[s.tenantId,r.workspaceId,body.id,revision,value]);
    if(kind==='agent')for(const t of (body as TessAgentSpec).tools)await s.query('INSERT INTO tess.tools(tenant_id,workspace_id,tool_id,revision,capability) VALUES($1,$2,$3,1,$4) ON CONFLICT DO NOTHING',[s.tenantId,r.workspaceId,t.name,t.name==='propose_action'?'propose_action':'read']);
    // Only public content of the definition/document is indexed; private conversa/recibo never turns global snippet.
    await indexUpsert(s,{workspaceId:r.workspaceId,kind,id:body.id,version:r.version,title:kind==='agent'?body.id:(body as TessDocumentRequest).title,snippet:'Definição versionada',sourceRevision:revision});
    await audit(s,i,'register',r);await finishIdempotent(s,i.principal.subjectId,operation,key,inputDigest,{id:body.id,version:r.version});return value;
  }
  /** Standard person approval mode (Customizations, /v1/preferences); no choice, Ask first. */
  async function approvalDefault(s:TenantSession,i:ResolvedIdentity):Promise<'ask'|'auto'>{
    const row=await s.query<{tess_approval_mode:string|null}>('SELECT tess_approval_mode FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[s.tenantId,i.principal.workspaceId,i.principal.subjectId]);
    return row.rows[0]?.tess_approval_mode==='auto'?'auto':'ask';
  }
  /** Person's language (Account settings, /v1/preferences); no saved line there is no preference and worth the language of the question. */
  async function preferredLocale(s:TenantSession,i:ResolvedIdentity):Promise<string|undefined>{
    const row=await s.query<{locale:string|null}>('SELECT locale FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[s.tenantId,i.principal.workspaceId,i.principal.subjectId]);
    return row.rows[0]?.locale??undefined;
  }
  /** Language in which Tess responds to this person ("Tess reply language" in /v1/preferences): en, en, es; no choice or auto = none. */
  async function replyLanguage(s:TenantSession,i:ResolvedIdentity):Promise<'pt'|'en'|'es'|undefined>{
    const row=await s.query<{tess_reply_language:string|null}>('SELECT tess_reply_language FROM fundacao.preferences WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[s.tenantId,i.principal.workspaceId,i.principal.subjectId]);
    const v=row.rows[0]?.tess_reply_language;return v==='pt'||v==='en'||v==='es'?v:undefined;
  }
  /** The person asked Tess for another language: record its preference (creates the line with the patterns if it does not exist), up the review and audits as the other preferences. */
  async function setReplyLanguage(s:TenantSession,i:ResolvedIdentity,language:'auto'|'pt'|'en'|'es'):Promise<void>{
    const ws=i.principal.workspaceId,subject=i.principal.subjectId;
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`settings\n${s.tenantId}\n${ws}\n${subject}`]);
    const row=await s.query<{revision:number}>(`INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_reply_language,revision) VALUES($1,$2,$3,'system','en',COALESCE((SELECT default_timezone FROM fundacao.workspace_settings WHERE tenant_id=$1 AND workspace_id=$2),'UTC'),'locale','{}'::jsonb,$4,1) ON CONFLICT(tenant_id,workspace_id,subject_id) DO UPDATE SET tess_reply_language=excluded.tess_reply_language,revision=fundacao.preferences.revision+1,updated_at=clock_timestamp() RETURNING revision`,[s.tenantId,ws,subject,language]);
    await audit(s,i,'preferences.reply_language',refOf(s,i,'preferences',subject),{language,revision:row.rows[0]!.revision});
  }
  async function createConversation(s:TenantSession,i:ResolvedIdentity,request:unknown,key:string):Promise<Conversation>{
    const input=checked<{agent:ResourceRef}>('TessConversationRequest',request);inScope(s,i,input.agent);
    if(input.agent.kind!=='agent')throw bad('agent');
    const a=await agent(s,i,input.agent.id,input.agent.version);
    await allow(s,i,refOf(s,i,'conversation','collection'),'create');
    const d=digest({input,workspace:i.principal.workspaceId});const op='tess.conversation.create';
    const prior=await beginIdempotent<Conversation>(s,i.principal.subjectId,op,key,d);if(prior.replay)return conversation(s,i,prior.replay.ref.id);
    const id=randomUUID();const value=assertValid<Conversation>('Conversation',{ref:refOf(s,i,'conversation',id),agent:a.ref,subjectId:i.principal.subjectId,instructionVersion:a.ref.version,messages:[],state:'active',revision:1,title:provisionalTitle(),titleSource:'provisional',pinned:false,approvalMode:await approvalDefault(s,i),createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    await insertConversation(s,i,value);
    await audit(s,i,'conversation.create',value.ref);await finishIdempotent(s,i.principal.subjectId,op,key,d,value);return value;
  }
  /**
   * * Register of the installation agent (standard Tess) by the service, with system identity, never with the person who did the reading.
   * Impotent: if id already has version, it does not write anything. Reading goes to the `users` group (all active members of workspace);
   * Rule revoked by someone is not reopened.
   */
  async function registerInstallation(s:TenantSession,workspaceId:string,spec:TessAgentSpec,readers:string,legacyInstructions:readonly string[]=[]):Promise<void>{
    const actor={tenantId:s.tenantId,workspaceId,subjectId:'system-tess',subjectKind:'service' as const,groups:[],purpose:'bootstrap',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()};
    const r:ResourceRef={tenantId:s.tenantId,workspaceId,kind:'agent',id:spec.id,version:'r1'};
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${s.tenantId}/${workspaceId}/agent/${spec.id}`]);
    const head=await s.query<{revision:number;body:TessAgentVersion}>('SELECT revision,body FROM tess.agents WHERE tenant_id=$1 AND workspace_id=$2 AND agent_id=$3 ORDER BY revision DESC LIMIT 1',[s.tenantId,workspaceId,spec.id]);
    const latest=head.rows[0];
    // Existing installation update: Only when the latest version is the old default intact (admin editing is never overwritten).
    // New revision without deleting previous ones; conversations continue and start using the latest version of the default agent.
    if(latest&&legacyInstructions.includes(latest.body.spec.instructions)&&digest(latest.body.spec)!==digest({...spec})){
      const revision=latest.revision+1,next:ResourceRef={...r,version:`r${revision}`};
      const value=assertValid<TessAgentVersion>('TessAgentVersion',{ref:next,spec,instructionsDigest:digest(spec.instructions)});
      await s.query('INSERT INTO tess.agents(tenant_id,workspace_id,agent_id,revision,body) VALUES($1,$2,$3,$4,$5)',[s.tenantId,workspaceId,spec.id,revision,value]);
      for(const t of spec.tools)await s.query('INSERT INTO tess.tools(tenant_id,workspace_id,tool_id,revision,capability) VALUES($1,$2,$3,1,$4) ON CONFLICT DO NOTHING',[s.tenantId,workspaceId,t.name,t.name==='propose_action'?'propose_action':'read']);
      await record(s,{principal:actor,operation:'tess.register',resource:next,decision:'allowed',policyVersion:await currentPolicyVersion(s,workspaceId,policy.versionKey),requestId:context.requestId,payload:{installation:true,upgrade:true}});
    }
    if(!latest){
      const value=assertValid<TessAgentVersion>('TessAgentVersion',{ref:r,spec,instructionsDigest:digest(spec.instructions)});
      await s.query('INSERT INTO tess.agents(tenant_id,workspace_id,agent_id,revision,body) VALUES($1,$2,$3,1,$4)',[s.tenantId,workspaceId,spec.id,value]);
      for(const t of spec.tools)await s.query('INSERT INTO tess.tools(tenant_id,workspace_id,tool_id,revision,capability) VALUES($1,$2,$3,1,$4) ON CONFLICT DO NOTHING',[s.tenantId,workspaceId,t.name,t.name==='propose_action'?'propose_action':'read']);
      await indexUpsert(s,{workspaceId,kind:'agent',id:spec.id,version:'r1',title:spec.id,snippet:'Definição versionada',sourceRevision:1});
      await record(s,{principal:actor,operation:'tess.register',resource:r,decision:'allowed',policyVersion:await currentPolicyVersion(s,workspaceId,policy.versionKey),requestId:context.requestId,payload:{installation:true}});
    }
    const policyId=`tess-default-agent-read-${spec.id}`;
    const exists=await s.query('SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3 LIMIT 1',[s.tenantId,workspaceId,policyId]);
    if(!exists.rows.length)await publishPolicy(s,{actor,requestId:context.requestId},{policyId,workspaceId,subject:{kind:'group',id:readers},resource:{kind:'agent',id:spec.id},operations:['read']});
    // DAT-48: Who can read the default agent also invokes it (minimum for global Tess); rule revoked by someone is not reopened.
    const invokeId=`tess-default-agent-invoke-${spec.id}`;
    const invokes=await s.query('SELECT 1 FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3 LIMIT 1',[s.tenantId,workspaceId,invokeId]);
    if(!invokes.rows.length)await publishPolicy(s,{actor,requestId:context.requestId},{policyId:invokeId,workspaceId,subject:{kind:'group',id:readers},resource:{kind:'agent',id:spec.id},operations:['invoke']});
  }
  /** Repeats the reading and invocation given by registerInstallation (new version of the rule, already expired). Agent versions remain for old invocations. */
  async function retireInstallation(s:TenantSession,i:ResolvedIdentity,agentId:string):Promise<void>{
    const workspaceId=i.principal.workspaceId;
    for(const operation of ['read','invoke'])await publishPolicy(s,{actor:i.principal,requestId:context.requestId},{policyId:`tess-default-agent-${operation}-${agentId}`,workspaceId,subject:{kind:'group',id:'users'},resource:{kind:'agent',id:agentId},operations:[operation],expiresAt:new Date(0)});
    await indexRemove(s,{workspaceId,kind:'agent',id:agentId});
  }
  return {alive,allow,audit,agent,document,conversation,saveConversation,insertConversation,register,registerInstallation,retireInstallation,approvalDefault,preferredLocale,replyLanguage,setReplyLanguage,createConversation};
}
export type Store=ReturnType<typeof createStore>;
