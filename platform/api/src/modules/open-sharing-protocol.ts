// Open table reading protocol. Not accepting SQL, not granting access, does not publish raw storage file.
import {createHmac} from 'node:crypto';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {LogicalColumn} from '@datacube/contracts-ts';
import {openSharingProtocolAssets,protocolIdentity,openRecipientCredentialBinding,unwrap} from '@datacube/catalog';
import {openSharingNotebooksOf} from './open-sharing-notebooks.ts';
import {registerOpenSharingVolumeProtocol} from './open-sharing-volumes.ts';
import {registerOpenSharingModelProtocol} from './open-sharing-models.ts';
import type {OpenSharingContext,ProtocolAsset} from '@datacube/catalog';
import {materializeSharing,sharingParquetSupported} from '@datacube/storage';
import {signCursor,verifyCursor} from '@datacube/search';
import {credentialToken,auditApi,consumeAnonymousRate} from '../../../identity/src/api-tokens.ts';
import {resolveCredentialReference,consumeCredentialRate} from '../../../apps/src/credentials.ts';
import {wrapSession} from '@datacube/db';
import type {TenantSession} from '@datacube/db';
import type {FastifyRequest} from 'fastify';
import {authenticate,withIdentity,sessionRequirement,apiCredentialReference} from '../auth.ts';
import {assertApiRoute} from '../api-token-policy.ts';
import {signSharingTicket,readSharingTicket} from '../open-sharing-ticket.ts';
import {oidcAuthenticate,oidcAdmissionOf,resolveOidcRecipient} from './open-sharing-oidc.ts';
import {isApiToken} from '../../../identity/src/api-tokens.ts';
import {recipientJwtOf,recipientAudienceOf} from '@datacube/identity';
import type {ApiModule,ApiContext} from '../module.ts';

const root='/v1/open-sharing/protocol/:publisher',id={type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
type Params={publisher:string;share?:string;schema?:string;table?:string};
type ListQuery={maxResults?:string;pageToken?:string};
const listQuery={type:'object',additionalProperties:false,properties:{maxResults:{type:'string',pattern:'^(?:0|[1-9][0-9]{0,2}|1000)$'},pageToken:{type:'string',maxLength:2048}}};
const absent=()=>new Refusal(404,'not_found');
const unsupported=()=>new Refusal(422,'capability_unsupported');
const tableVersion=(a:ProtocolAsset)=>{const label=a.access.snapshot.resource.version;if(!/^v[1-9][0-9]*$/.test(label))throw unsupported();const v=Number(label.slice(1));if(!Number.isSafeInteger(v))throw unsupported();return v;};
const tableId=(a:ProtocolAsset)=>{const h=digest({publisher:a.share.publisherWorkspaceId,id:a.asset.dataset.id}).slice(7,39);return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');};
function wireType(c:LogicalColumn){if(c.type==='integer')return 'long';if(c.type==='decimal')return `decimal(${c.precision},${c.scale})`;if(c.type==='geometry')throw unsupported();return c.type;}
function metadata(a:ProtocolAsset){
 const columns=a.access.schema.columns.filter(c=>a.asset.columns.includes(c.name));sharingParquetSupported(columns);
 return [{protocol:{minReaderVersion:1}},{metaData:{id:tableId(a),format:{provider:'parquet'},schemaString:JSON.stringify({type:'struct',fields:columns.map(c=>({name:c.name,type:wireType(c),nullable:c.nullable,metadata:{}}))}),partitionColumns:[]}}];
}
function target(items:ProtocolAsset[],p:Params){
 const found=items.filter(a=>a.share.name.toLowerCase()===p.share?.toLowerCase()&&a.asset.schema.toLowerCase()===p.schema?.toLowerCase()&&a.asset.table.toLowerCase()===p.table?.toLowerCase());
 if(!found.length)throw absent();if(found.length!==1)throw unsupported();return found[0]!;
}
function capabilities(r:FastifyRequest){const header=r.headers['delta-sharing-capabilities'];if(typeof header==='string'&&/(?:^|[;,])\s*responseformat\s*=\s*delta(?:[;,]|$)/i.test(header))throw unsupported();}
function page(items:unknown[],q:ListQuery,c:OpenSharingContext,scope:unknown){
 const limit=q.maxResults===undefined?100:Number(q.maxResults),binding={identity:protocolIdentity(c),visibility:digest(items),query:digest({scope,limit})};
 const key=createHmac('sha256',c.policy.versionKey).update('datacube/open-sharing/protocol-cursor/v1').digest();
 const offset=q.pageToken?verifyCursor(key,'workspace-cursor',q.pageToken,binding,Date.now(),{staleKeys:['visibility']}):0;
 // maxResults=0 returns an empty page without moving forward, as per protocol.
 return {items:items.slice(offset,offset+limit),...(items.length>offset+limit?{nextPageToken:signCursor(key,'workspace-cursor',binding,offset+limit,Date.now()+600000)}:{})};
}
async function resolveReference(context:ApiContext,s:TenantSession,id:string,requestId:string){
 const security=context.security;if(!security)throw new Refusal(503,'dependency_unavailable');
 const credential=await resolveCredentialReference(s,id);if(!credential)throw new Refusal(401,'unauthenticated');
 assertApiRoute(credential,'GET','/v1/open-sharing/protocol/provider/shares');
 const identity=await security.identity.resolve(s,credentialToken(credential,s.tenantId,security.identity),{...sessionRequirement,secondFactor:'credential'});
 if(identity.delegate||identity.principal.subjectKind!==credential.subjectKind)throw new Refusal(403,'forbidden');
 await s.query("SELECT set_config('app.subject',$1,true)",[identity.principal.subjectId]);
 const bound:TenantSession={tenantId:s.tenantId,subject:identity.principal.subjectId,query:(sql,values)=>s.query(sql,values)};wrapSession(bound,s);
 const binding=credential.accessMode==='open-sharing'?await openRecipientCredentialBinding(bound,identity,{credentialId:credential.id,activationId:credential.issuerRef!}):undefined;
 return {session:bound,identity,policy:security.policy,requestId,...(binding?{recipientBinding:binding}:{})};
}
/** Admission and protocol rhythm, shared with the extensions (share volumes) registered by this module. */
export interface OpenSharingProtocolGate {
 root:string;
 secure:{onRequest:(r:FastifyRequest)=>Promise<unknown>};
 admit:<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T>|T)=>Promise<T>;
 page:(items:unknown[],q:ListQuery,c:OpenSharingContext,scope:unknown)=>{items:unknown[];nextPageToken?:string};
 credentialOf:(r:FastifyRequest,c:OpenSharingContext)=>{tenantId:string;id:string};
 reresolve:(s:TenantSession,credential:string,requestId:string)=>Promise<OpenSharingContext>;
 absent:()=>Refusal;
 /** One heavy reading at a time for each credential, with limit in the installation; above that responds 429. */
 serialized:<T>(credential:{tenant:string;id:string},work:()=>Promise<T>)=>Promise<T>;
 /** Accredital already authenticated in the request (without secret). */
 holder:(r:FastifyRequest)=>{tenant:string;id:string};
}
/** Heavy readings at the same time in the installation (each materializes up to 16 logical MiB in a 512 MiB API) and how much a request awaits the vacancy. */
const heavyReads=2,heavyWaitMs=10000;
const module:ApiModule={name:'open-sharing-protocol',register(app,context){
 // DAT-301: Each credentials has a maximum of one reading (in progress or in queue) and the queue walks by order of arrival; no one occupies the service alone.
 const reading=new Set<string>(),queue:Array<()=>void>=[];let running=0;
 const slot=()=>new Promise<void>((resolve,reject)=>{
  if(running<heavyReads){running++;return resolve();}
  const enter=()=>{clearTimeout(timer);resolve();};
  const timer=setTimeout(()=>{queue.splice(queue.indexOf(enter),1);reject(new Refusal(429,'quota_exceeded'));},heavyWaitMs);queue.push(enter);
 });
 // The vacancy passes straight to the next in line; it only goes back to being free when there is no one waiting.
 const release=()=>{const next=queue.shift();if(next)next();else running--;};
 const serialized=async<T>(credential:{tenant:string;id:string},work:()=>Promise<T>)=>{
  const key=credential.tenant+'\n'+credential.id;if(reading.has(key))throw new Refusal(429,'quota_exceeded');
  reading.add(key);try{await slot();try{return await work();}finally{release();}}finally{reading.delete(key);}
 };
 const holder=(r:FastifyRequest)=>{const a=oidcAdmissionOf(r),p=apiCredentialReference(r);if(a)return {tenant:a.tenantId,id:'oidc:'+a.recipientId};if(!p)throw new Refusal(403,'forbidden');return {tenant:p.tenantId,id:p.id};};
 // PAT Open (dcpat) follows common authentication; JWT of the federated recipient goes to the authenticator OIDC; the rest (human session) falls into 403 of the protocol.
 const session=authenticate(context),oidc=oidcAuthenticate(context);
 const secure={onRequest:async(r:FastifyRequest)=>{const jwt=isApiToken(r.headers.authorization)?null:recipientJwtOf(r.headers.authorization);if(jwt&&recipientAudienceOf(jwt))return oidc(r);return session(r);}};
 const admit=async<T>(r:FastifyRequest,work:(c:OpenSharingContext)=>Promise<T>|T)=>{
  capabilities(r);
  const admission=oidcAdmissionOf(r);
  if(admission){
   const db=context.db;if(!db||!context.security?.catalog)throw new Refusal(503,'dependency_unavailable');
   if(Date.now()>=admission.expiresAt)throw new Refusal(401,'unauthenticated');
   return db.withTenant(admission.tenantId,async s=>work({...await resolveOidcRecipient(context,s,admission.recipientId,r.id),deadline:Date.now()+25000}));
  }
  if(!apiCredentialReference(r))throw new Refusal(403,'forbidden');
  return withIdentity(context,r,sessionRequirement,async({session,security})=>{
   if(!security.catalog)throw new Refusal(503,'dependency_unavailable');
   return work({...await resolveReference(context,session,apiCredentialReference(r)!.id,r.id),deadline:Date.now()+25000});
  });
 };
 /** Non-secret reference that goes on the file ticket and the corresponding revalidation in download. */
 const credentialOf=(r:FastifyRequest,c:OpenSharingContext)=>{const a=oidcAdmissionOf(r);return a?{tenantId:a.tenantId,id:'oidc:'+a.recipientId}:{tenantId:apiCredentialReference(r)!.tenantId,id:apiCredentialReference(r)!.id,c};};
 const reresolve=(s:TenantSession,credential:string,requestId:string)=>credential.startsWith('oidc:')?resolveOidcRecipient(context,s,credential.slice(5),requestId):resolveReference(context,s,credential,requestId);
 const run=<T>(r:FastifyRequest,work:(c:OpenSharingContext,items:ProtocolAsset[])=>Promise<T>|T)=>admit(r,async c=>work(c,await openSharingProtocolAssets(c,context.security!.catalog!,(r.params as Params).publisher)));
 const params=(keys:string[])=>({type:'object',additionalProperties:false,required:['publisher',...keys],properties:Object.fromEntries(['publisher',...keys].map(k=>[k,id]))});
 const gate={root,secure,admit,page,credentialOf,reresolve,absent,serialized,holder};
 registerOpenSharingVolumeProtocol(app,context,gate);
 registerOpenSharingModelProtocol(app,context,gate);
 app.get<{Params:Params;Querystring:ListQuery}>(root+'/shares',{...secure,schema:{params:params([]),querystring:listQuery}},r=>run(r,(c,items)=>page([...new Map(items.map(a=>[a.share.id,{name:a.share.name,id:a.share.id}])).values()],r.query,c,r.params)));
 app.get<{Params:Params}>(root+'/shares/:share',{...secure,schema:{params:params(['share'])}},r=>run(r,(_c,items)=>{const a=items.find(a=>a.share.name.toLowerCase()===r.params.share!.toLowerCase());if(!a)throw absent();return {share:{name:a.share.name,id:a.share.id}};}));
 for(const [suffix,schemas] of [['schemas',true],['all-tables',false]] as const)app.get<{Params:Params;Querystring:ListQuery}>(root+'/shares/:share/'+suffix,{...secure,schema:{params:params(['share']),querystring:listQuery}},r=>run(r,(c,items)=>{
  const found=items.filter(a=>a.share.name.toLowerCase()===r.params.share!.toLowerCase());if(!found.length)throw absent();
  const values=schemas?[...new Map(found.map(a=>[a.asset.schema,{name:a.asset.schema,share:a.share.name}])).values()]:found.map(a=>({name:a.asset.table,schema:a.asset.schema,share:a.share.name,id:tableId(a)}));
  return page(values,r.query,c,r.params);
 }));
 app.get<{Params:Params;Querystring:ListQuery}>(root+'/shares/:share/schemas/:schema/tables',{...secure,schema:{params:params(['share','schema']),querystring:listQuery}},r=>run(r,(c,items)=>{
  const found=items.filter(a=>a.share.name.toLowerCase()===r.params.share!.toLowerCase()&&a.asset.schema.toLowerCase()===r.params.schema!.toLowerCase());if(!found.length)throw absent();
  return page(found.map(a=>({name:a.asset.table,schema:a.asset.schema,share:a.share.name,id:tableId(a)})),r.query,c,r.params);
 }));
 // Datacube extension to protocol: share notebooks as static copy (no outputs, executions or runtime), only for the linked Open/OIDC recipient.
 app.get<{Params:Params;Querystring:ListQuery}>(root+'/shares/:share/notebooks',{...secure,schema:{params:params(['share']),querystring:listQuery}},r=>admit(r,async c=>{
  const items=await openSharingNotebooksOf(context).protocolList(c,r.params.publisher,r.params.share!);if(!items.length)throw absent();return page(items,r.query,c,r.params);
 }));
 app.get<{Params:Params&{alias:string}}>(root+'/shares/:share/notebooks/:alias',{...secure,schema:{params:{type:'object',additionalProperties:false,required:['publisher','share','alias'],properties:{publisher:id,share:id,alias:{type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,62}$'}}},querystring:{type:'object',additionalProperties:false}}},async(r,reply)=>{
  const value=await admit(r,async c=>unwrap(await openSharingNotebooksOf(context).protocolRead(c,r.params.publisher,r.params.share!,r.params.alias)));
  return reply.header('Cache-Control','no-store').send(value);
 });
 const tableRoot=root+'/shares/:share/schemas/:schema/tables/:table';
 app.get<{Params:Params}>(tableRoot+'/version',{...secure,schema:{params:params(['share','schema','table']),querystring:{type:'object',additionalProperties:false}}},async(r,reply)=>{const v=await run(r,(_c,items)=>tableVersion(target(items,r.params)));return reply.header('Delta-Table-Version',v).send();});
 app.get<{Params:Params;Querystring:{version?:string}}>(tableRoot+'/metadata',{...secure,schema:{params:params(['share','schema','table']),querystring:{type:'object',additionalProperties:false,properties:{version:{type:'string',pattern:'^(0|[1-9][0-9]{0,15})$'}}}}},async(r,reply)=>{
  const value=await run(r,(_c,items)=>{const a=target(items,r.params),version=tableVersion(a);if(r.query.version!==undefined&&Number(r.query.version)!==version)throw unsupported();return {version,lines:metadata(a)};});
  return reply.header('Delta-Table-Version',value.version).header('delta-sharing-capabilities','responseformat=parquet').type('application/x-ndjson; charset=utf-8').send(value.lines.map(l=>JSON.stringify(l)).join('\n')+'\n');
 });
 app.post<{Params:Params;Body:{predicateHints?:string[];jsonPredicateHints?:string;limitHint?:number;version?:number;timestamp?:string}}>(tableRoot+'/query',{...secure,preValidation:async request=>{if(request.body===undefined)request.body={};},schema:{params:params(['share','schema','table']),body:{type:'object',additionalProperties:false,properties:{predicateHints:{type:'array',maxItems:100,items:{type:'string',maxLength:10000}},jsonPredicateHints:{type:'string',maxLength:10000},limitHint:{type:'integer',minimum:0,maximum:2147483647},version:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},timestamp:{type:'string',maxLength:64}}}}},async(r,reply)=>{
  const value=await serialized(holder(r),()=>run(r,async(c,items)=>{
   const a=target(items,r.params),version=tableVersion(a);if(r.body.timestamp!==undefined||r.body.version!==undefined&&r.body.version!==version)throw unsupported();
   const reader=context.security?.sharingReader,catalog=context.security?.catalog,origin=context.sqlGateway?.origin;if(!reader||!catalog||!origin)throw new Refusal(503,'dependency_unavailable');
   // Hints are customer suggestions, never authorization or executable SQL. Full reading authorized is allowed by protocol.
   const result=await materializeSharing(reader,a.access,a.asset.columns,c.identity.principal.workspaceId,c.deadline);
   const reference=credentialOf(r,c),fresh={...await reresolve(c.session,reference.id,r.id),deadline:c.deadline},current=target(await openSharingProtocolAssets(fresh,catalog,r.params.publisher),r.params);if(protocolIdentity(fresh)!==protocolIdentity(c)||current.stamp!==a.stamp)throw absent();
   const now=Date.now(),ticket=signSharingTicket(c.policy.versionKey,{tenant:reference.tenantId,credential:reference.id,publisher:r.params.publisher,share:r.params.share!,schema:r.params.schema!,table:r.params.table!,identity:protocolIdentity(c),stamp:a.stamp,hash:digest(result.bytes.toString('base64')),size:result.bytes.length},now);
   const url=origin+'/v1/open-sharing/protocol/'+encodeURIComponent(r.params.publisher)+'/files?ticket='+encodeURIComponent(ticket);
   return {version,lines:[...metadata(a),{file:{url,id:digest(result.bytes.toString('base64')).slice(7),partitionValues:{},size:result.bytes.length,expirationTimestamp:now+60000}}]};
  }));return reply.header('Delta-Table-Version',value.version).header('delta-sharing-capabilities','responseformat=parquet').type('application/x-ndjson; charset=utf-8').send(value.lines.map(l=>JSON.stringify(l)).join('\n')+'\n');
 });
 app.get<{Params:Params;Querystring:{ticket:string}}>(root+'/files',{schema:{params:params([]),querystring:{type:'object',required:['ticket'],additionalProperties:false,properties:{ticket:{type:'string',maxLength:4096}}}}},async(r,reply)=>{
  const {security,db}=context;if(!security?.catalog||!security.sharingReader||!db)throw new Refusal(503,'dependency_unavailable');
  const ticket=readSharingTicket(security.policy.versionKey,r.query.ticket);if(ticket.publisher!==r.params.publisher)throw absent();
  if(!await consumeAnonymousRate(db,ticket.tenant+'\n'+ticket.credential))throw new Refusal(429,'quota_exceeded');
  const rate=await db.withTenant(ticket.tenant,async s=>{const c=await reresolve(s,ticket.credential,r.id);if(protocolIdentity(c)!==ticket.identity)throw absent();return ticket.credential.startsWith('oidc:')||consumeCredentialRate(s,ticket.credential);});if(!rate)throw new Refusal(429,'quota_exceeded');
  return serialized({tenant:ticket.tenant,id:ticket.credential},async()=>{
   const outcome=await db.withTenant(ticket.tenant,async s=>{
    let c:OpenSharingContext|undefined;
    try{c={...await reresolve(s,ticket.credential,r.id),deadline:Date.now()+25000};if(protocolIdentity(c)!==ticket.identity)throw absent();
     const p={publisher:ticket.publisher,share:ticket.share,schema:ticket.schema,table:ticket.table},a=target(await openSharingProtocolAssets(c,security.catalog!,p.publisher),p);if(a.stamp!==ticket.stamp)throw absent();
     const result=await materializeSharing(security.sharingReader!,a.access,a.asset.columns,c.identity.principal.workspaceId,c.deadline);
     const fresh={...await reresolve(s,ticket.credential,r.id),deadline:c.deadline},current=target(await openSharingProtocolAssets(fresh,security.catalog!,p.publisher),p);
     if(Date.now()>=ticket.exp||protocolIdentity(fresh)!==ticket.identity||current.stamp!==ticket.stamp||result.bytes.length!==ticket.size||digest(result.bytes.toString('base64'))!==ticket.hash)throw absent();
     await auditApi(s,r.id,'allowed',fresh.identity.principal,ticket.credential);return {bytes:result.bytes};
    }catch(e){if(!(e instanceof Refusal))throw e;await auditApi(s,r.id,'denied',c?.identity.principal,ticket.credential);return {error:e};}
   });if('error' in outcome)throw outcome.error;
   const bytes=outcome.bytes;reply.header('Accept-Ranges','bytes').header('ETag','"'+ticket.hash+'"').header('Referrer-Policy','no-referrer').type('application/octet-stream');
   const range=r.headers.range;if(range){const match=/^bytes=(\d*)-(\d*)$/.exec(range);if(!match||!match[1]&&!match[2])throw new Refusal(400,'invalid_schema');const start=match[1]?Number(match[1]):Math.max(0,bytes.length-Number(match[2])),end=match[1]?(match[2]?Math.min(Number(match[2]),bytes.length-1):bytes.length-1):bytes.length-1;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start>=bytes.length)return reply.code(416).header('Content-Range','bytes */'+bytes.length).send();
    return reply.code(206).header('Content-Range',`bytes ${start}-${end}/${bytes.length}`).send(bytes.subarray(start,end+1));}
   return reply.send(bytes);
  });
 });
}};
export default module;
