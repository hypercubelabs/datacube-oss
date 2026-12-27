// Ephemeral HS2 sessions: all data access passes through the authorized doors again.
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';
import { ttypes as t, successStatus, errorStatus, errorResponse, tableSchema, encodeRows, WireRefusal } from './wire.ts';
import { metadataRequest } from './metadata-request.ts';
import { hiveQuotedIdentifiers } from './hive-sql.ts';

type Handle = {guid:Buffer;secret:Buffer};
type Session = {binding:string;poolId:string;subject:string;secret:Buffer;expires:number;catalog:string;schema:string;operations:number};
type Operation = {session:string;binding:string;poolId:string;secret:Buffer;expires:number;runId?:string;control?:boolean;metadata?:{method:string;request:any;digest:string};cursor?:string;offset:number;exhausted:boolean;schemaDigest?:string;loggedLine?:string};
type Call = {method:string;sequenceId:number;request:any};
type Ports = {
 execute(sql:string,context:{catalog:string;schema:string},timeoutSeconds:number):Promise<{id:string;state:string}>;
 status(id:string):Promise<{state:string;errorCode?:string|null}>;
 result(id:string,cursor?:string,limit?:number):Promise<{schema:{columns:any[]};rows:any[][];page:{nextCursor:string|null}}>;
 cancel(id:string):Promise<void>;
 metadata(method:string,request:any):Promise<{columns:any[];rows:any[][]}>;
 checkSchema(catalog:string,schema:string):Promise<void>;
 /** Session catalog when the client only informs the scheme: the "Default catalog for the workspace" of Settings (DAT-272). */
 defaultCatalog?():Promise<string>;
};
type Context = {tenantId:string;subject:string;binding:string;poolId:string;ports:Ports};
type SubjectQuota = {sessions:number;operations:number};
type TenantState = {
 sessions:Map<string,Session>;
 operations:Map<string,Operation>;
 busy:Set<string>;
 subjects:Map<string,SubjectQuota>;
 sessionCount:number;
 operationCount:number;
};
class SqlError extends Error { constructor(message:string,readonlyState:string='HY000'){super(message);this.sqlState=readonlyState;} sqlState:string; }
const identifier=():Handle=>({guid:randomBytes(16),secret:randomBytes(16)});
const key=(h:Handle)=>h.guid.toString('hex');
const fingerprint=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const methods=new Set(['CloseSession','GetInfo','ExecuteStatement','GetCatalogs','GetSchemas','GetTables','GetColumns','GetTableTypes','GetTypeInfo']);
const metadataTypes:Record<string,number>={GetTypeInfo:1,GetCatalogs:2,GetSchemas:3,GetTables:4,GetTableTypes:5,GetColumns:6};
const success=(method:string,values:Record<string,unknown>={})=>new t['T'+method+'Resp']({status:successStatus(),...values});
function validHandle(h:any):h is Handle{return h&&Buffer.isBuffer(h.guid)&&h.guid.length===16&&Buffer.isBuffer(h.secret)&&h.secret.length===16;}
function fault(error:unknown){
 if(error instanceof SqlError)return errorStatus(error.message,error.sqlState);
 if(error instanceof WireRefusal)return errorStatus(error.message,error.sqlState);
 if(error instanceof Refusal)return errorStatus(error.code,error.status===403||error.status===404?'42501':error.status===422?'HYC00':error.status===429?'HY001':'HY000',error.status);
 throw error;
}
function fetchLimit(value:any):number {
 const parsed=Number(value?.toString?.()??value??100);
 if(!Number.isSafeInteger(parsed)||parsed<1)throw new SqlError('Invalid fetch size','HY092');
 return Math.min(parsed,100);
}
const useStatementMaxLength = 300;
const useStatement = /^use\s+("?)([a-z0-9][a-z0-9_]{0,62})\1(?:\.("?)([a-z0-9][a-z0-9_]{0,62})\3)?$/i;
/** No spaces on the tips and without a ';' final (with spaces before it): equals \s*;?\s* which was at the end of regex, in linear time. */
const trimmedUse = (statement: string): string => { const text = statement.trim(); return text.endsWith(';') ? text.slice(0, -1).trimEnd() : text; };

export function createGateway(options:{now?:()=>number;limits?:{sessions?:number;tenantSessions?:number;operations?:number;tenantOperations?:number;subjectOperations?:number;ttlMs?:number;operationTtlMs?:number}}={}){
 const now=options.now??Date.now;
 const limits={sessions:64,tenantSessions:1000,operations:128,tenantOperations:4096,subjectOperations:256,ttlMs:15*60_000,operationTtlMs:15*60_000,...options.limits};
 const tenants=new Map<string,TenantState>();
 function releaseSession(tenant:TenantState,subject:string){
  const quota=tenant.subjects.get(subject)!;
  quota.sessions--;tenant.sessionCount--;
  if(quota.sessions===0)tenant.subjects.delete(subject);
 }
 function releaseOperation(tenant:TenantState,subject:string){
  tenant.subjects.get(subject)!.operations--;tenant.operationCount--;
 }
 function removeOperation(tenant:TenantState,id:string,session:Session){
  tenant.operations.delete(id);session.operations--;
  releaseOperation(tenant,session.subject);
 }
 function expire(tenant:TenantState){
  const at=now(),expired=new Set<string>();
  for(const [id,s] of tenant.sessions)if(s.expires<=at&&!tenant.busy.has(id))expired.add(id);
  for(const [id,op] of tenant.operations){
   if(!tenant.busy.has(op.session)&&(op.expires<=at||expired.has(op.session))){
    removeOperation(tenant,id,tenant.sessions.get(op.session)!);
   }
  }
  for(const id of expired){
   releaseSession(tenant,tenant.sessions.get(id)!.subject);
   tenant.sessions.delete(id);
  }
 }
 function sweep(){
  for(const [id,tenant] of tenants){
   expire(tenant);
   if(tenant.sessionCount===0)tenants.delete(id);
  }
 }
 const own=<T extends {binding:string;poolId:string;secret:Buffer}>(map:Map<string,T>,h:any,c:Context):T=>{
  if(!validHandle(h))throw new SqlError('Invalid handle');const item=map.get(key(h));
  if(!item||item.binding!==c.binding||item.poolId!==c.poolId||!timingSafeEqual(h.secret,item.secret))throw new SqlError('Invalid handle');return item;
 };
 function staged(response:any,commit:()=>void,abort:()=>void){let closed=false;return {response,commit(){if(!closed){closed=true;commit();}},abort(){if(!closed){closed=true;abort();}}};}
 async function handle(call:Call,c:Context):Promise<ReturnType<typeof staged>>{
  const req=call.request,p=c.ports;let release=()=>{};
  const tenant=tenants.get(c.tenantId);
  if(tenant)expire(tenant);
  try{
   if(call.method==='OpenSession'){
    if(!Number.isInteger(req.client_protocol)||req.client_protocol<5||req.client_protocol>10)throw new SqlError('HiveServer2 V6 or later required','HYC00');
    const config=req.configuration??{};
    if(Object.keys(config).some(k=>k!=='use:database'))throw new SqlError('Unsupported session configuration','HYC00');
    const database=config['use:database']??'default';
    if(typeof database!=='string'||!/^([a-z0-9][a-z0-9_]{0,62})(\.([a-z0-9][a-z0-9_]{0,62}))?$/.test(database))throw new SqlError('Invalid database','HY024');
    const parts=database.split('.'),catalog=parts.length===2?parts[0]!:await p.defaultCatalog?.()??'workspace',schema=parts.at(-1)!;
    await p.checkSchema(catalog,schema);
    // Schema validation is asynchronous. The reservation uses the current state when it ends.
    const state:TenantState=tenants.get(c.tenantId)??{sessions:new Map(),operations:new Map(),busy:new Set(),subjects:new Map(),sessionCount:0,operationCount:0};
    const quota=state.subjects.get(c.subject)??{sessions:0,operations:0};
    if(quota.sessions>=limits.sessions||state.sessionCount>=limits.tenantSessions)throw new SqlError('Session quota exceeded','HY001');
    quota.sessions++;state.sessionCount++;
    state.subjects.set(c.subject,quota);tenants.set(c.tenantId,state);
    release=()=>{
     releaseSession(state,c.subject);
     if(state.sessionCount===0)tenants.delete(c.tenantId);
    };
    const h=identifier(),session:Session={binding:c.binding,poolId:c.poolId,subject:c.subject,secret:h.secret,expires:0,catalog,schema,operations:0};
    return staged(success('OpenSession',{serverProtocolVersion:5,configuration:{'hive.server2.thrift.resultset.default.fetch.size':'100'},sessionHandle:new t.TSessionHandle({sessionId:new t.THandleIdentifier(h)})}),()=>{
     session.expires=now()+limits.ttlMs;
     state.sessions.set(key(h),session);
    },release);
   }
   if(!tenant)throw new SqlError('Invalid handle');
   const state=tenant,{sessions,operations,busy}=state;
   let s:Session,o:Operation|undefined,sessionId:string;
   if(methods.has(call.method)){s=own(sessions,req.sessionHandle?.sessionId,c);sessionId=key(req.sessionHandle.sessionId);}
   else{o=own(operations,req.operationHandle?.operationId,c);sessionId=o.session;const found=sessions.get(sessionId);if(!found||found.binding!==c.binding||found.poolId!==c.poolId)throw new SqlError('Invalid operation session');s=found;}
   if(busy.has(sessionId))throw new SqlError('Concurrent session request','HY010');busy.add(sessionId);release=()=>busy.delete(sessionId);
   const commit=(fn:()=>void=()=>{})=>()=>{fn();const at=now();s.expires=at+limits.ttlMs;if(o)o.expires=at+limits.operationTtlMs;release();};
   let operationReserved=false;
   const unlock=release;
   release=()=>{if(operationReserved){releaseOperation(state,s.subject);operationReserved=false;}unlock();};
   const ensureSpace=()=>{
    const quota=state.subjects.get(s.subject)!;
    if(s.operations>=limits.operations||quota.operations>=limits.subjectOperations||state.operationCount>=limits.tenantOperations)throw new SqlError('Operation quota exceeded','HY001');
    quota.operations++;state.operationCount++;operationReserved=true;
   };
   const operation=(values:Partial<Operation>,operationType:number,resultSet=true,extra:()=>void=()=>{})=>{
    const h=identifier(),item:Operation={session:sessionId,binding:c.binding,poolId:c.poolId,secret:h.secret,expires:0,offset:0,exhausted:false,...values};
    return staged(success(call.method,{operationHandle:new t.TOperationHandle({operationId:new t.THandleIdentifier(h),operationType,hasResultSet:resultSet})}),commit(()=>{
     item.expires=now()+limits.operationTtlMs;
     operations.set(key(h),item);s.operations++;operationReserved=false;extra();
    }),release);
   };
   if(call.method==='CloseSession'){
    for(const item of operations.values())if(item.session===sessionId&&item.runId)await p.cancel(item.runId);
    return staged(success(call.method),commit(()=>{
     for(const [id,item] of operations)if(item.session===sessionId)removeOperation(state,id,s);
     sessions.delete(sessionId);releaseSession(state,s.subject);
     if(state.sessionCount===0)tenants.delete(c.tenantId);
    }),release);
   }
   if(call.method==='GetInfo'){
    const info=t.TGetInfoType,values:Record<number,string>={[info.CLI_SERVER_NAME]:'Datacube',[info.CLI_DBMS_NAME]:'Datacube',[info.CLI_DBMS_VER]:'1.0.0',[info.CLI_IDENTIFIER_QUOTE_CHAR]:'"'};
    if(values[req.infoType]===undefined)throw new SqlError('Unsupported GetInfo type','HYC00');
    return staged(success(call.method,{infoValue:new t.TGetInfoValue({stringValue:values[req.infoType]})}),commit(),release);
   }
   if(call.method==='ExecuteStatement'){
    ensureSpace();if(req.runAsync!==true)throw new SqlError('Asynchronous execution required','HYC00');
    if(Object.keys(req.confOverlay??{}).length)throw new SqlError('Statement configuration is unsupported','HYC00');
    if(typeof req.statement!=='string'||req.statement.length>100000)throw new SqlError('Invalid statement','42000');
    // Names between HiveQL crashes have seen names in double quotes (USE `banco` PyHive, macros of dbt-hive, Hive JDBC quote).
    const sql=hiveQuotedIdentifiers(req.statement);
    // DAT-319: USE is only tested in short text and no spaces nor ';' on the tips. The old regex (\s*;?\s*$) had quadratic cost: 50 thousand spaces stopped the API by 6,7 s.
    const use=sql.length<=useStatementMaxLength?useStatement.exec(trimmedUse(sql)):null;
    if(use){const cat=use[4]?use[2]!:s.catalog,sch=use[4]??use[2]!;await p.checkSchema(cat,sch);return operation({control:true},0,false,()=>{s.catalog=cat;s.schema=sch;});}
    const timeout=Number(req.queryTimeout?.toString?.()??req.queryTimeout??0);if(!Number.isSafeInteger(timeout)||timeout<0)throw new SqlError('Invalid timeout','HY092');
    const run=await p.execute(sql,{catalog:s.catalog,schema:s.schema},timeout);return operation({runId:run.id},0);
   }
   if(metadataTypes[call.method]!==undefined){ensureSpace();const request=metadataRequest(req),meta=await p.metadata(call.method,request);return operation({metadata:{method:call.method,request,digest:fingerprint(meta)}},metadataTypes[call.method]!);}
   if(!o)throw new SqlError('Invalid operation');
   const op=o;
   const metadata=async()=>{const info=op.metadata!;const m=await p.metadata(info.method,info.request);if(fingerprint(m)!==info.digest)throw new SqlError('Metadata visibility changed','42501');return m;};
   if(call.method==='GetOperationStatus'){
    const state=op.metadata?(await metadata(),'succeeded'):op.control?'succeeded':(await p.status(op.runId!)).state;
    const stateCodes:Record<string,number>={accepted:7,queued:7,preparing:1,running:1,committing:1,cancel_requested:1,succeeded:2,canceled:3,failed:5,expired:8};
    if(stateCodes[state]===undefined)throw new SqlError('Unknown execution state');
    return staged(success(call.method,{operationState:stateCodes[state],hasResultSet:!op.control,...(['failed','expired'].includes(state)?{sqlState:'HY000',errorMessage:'Execution failed'}:{})}),commit(),release);
   }
   if(call.method==='CancelOperation'||call.method==='CloseOperation'){
    if(op.runId)await p.cancel(op.runId);
    return staged(success(call.method),commit(()=>{if(call.method==='CloseOperation')removeOperation(state,key(req.operationHandle.operationId),s);}),release);
   }
   // Log of operation (FetchResults with fetchType 1), requested by the impyla when closing the query and by gohive and PyHive when the
   // client wants the log: a line with the run state when it changes (FETCH_FIRST repeats the last one); without run, the log is empty.
   if(call.method==='FetchResults'&&req.fetchType===1){
    if(req.orientation!==0&&req.orientation!==4)throw new SqlError('Unsupported fetch orientation','HYC00');
    fetchLimit(req.maxRows);
    let line:string|undefined;
    if(op.runId){const status=await p.status(op.runId);line=`Run ${op.runId}: ${status.state}${status.errorCode?` (${status.errorCode})`:''}`;}
    const fresh=line!==undefined&&(req.orientation===4||line!==op.loggedLine);
    return staged(success(call.method,{results:encodeRows([{name:'operation_log',type:'string'}],fresh?[[{type:'string',value:line!}]]:[],0),hasMoreRows:false}),commit(()=>{if(line!==undefined)op.loggedLine=line;}),release);
   }
   if(op.control)throw new SqlError('Operation has no result set','HY010');
   const read=async(cursor:string|undefined,limit:number,offset:number)=>{
    if(op.metadata){const m=await metadata();return {schema:{columns:m.columns},rows:m.rows.slice(offset,offset+limit),page:{nextCursor:offset+limit<m.rows.length?'metadata':null}};}
    return p.result(op.runId!,cursor,limit);
   };
   if(call.method==='GetResultSetMetadata'){
    const r=await read(undefined,1,0),digest=fingerprint(r.schema.columns);if(op.schemaDigest&&digest!==op.schemaDigest)throw new SqlError('Result schema changed','42501');
    return staged(success(call.method,{schema:tableSchema(r.schema.columns)}),commit(()=>{op.schemaDigest=digest;}),release);
   }
   if(call.method==='FetchResults'){
    if(req.fetchType!==undefined&&req.fetchType!==null&&req.fetchType!==0)throw new SqlError('Only query results and the operation log can be fetched','HYC00');
    if(req.orientation!==0&&req.orientation!==4)throw new SqlError('Unsupported fetch orientation','HYC00');
    const limit=fetchLimit(req.maxRows),first=req.orientation===4,offset=first?0:op.offset,exhausted=op.exhausted&&!first;
    const r=await read(exhausted?undefined:first?undefined:op.cursor,exhausted?1:limit,exhausted?0:offset),digest=fingerprint(r.schema.columns);
    if(op.schemaDigest&&digest!==op.schemaDigest)throw new SqlError('Result schema changed','42501');
    const rows=exhausted?[]:r.rows,next=exhausted?null:r.page.nextCursor;
    return staged(success(call.method,{results:encodeRows(r.schema.columns,rows,offset),hasMoreRows:!!next}),commit(()=>{op.schemaDigest=digest;op.cursor=next??undefined;op.offset=offset+rows.length;op.exhausted=!next;}),release);
   }
   throw new SqlError('Unsupported method','HYC00');
  }catch(error){release();return staged(errorResponse(call.method,fault(error)),()=>{},()=>{});}
 }
 return {handle,sweep,stats:()=>{
  let sessions=0,operations=0;
  for(const tenant of tenants.values()){sessions+=tenant.sessions.size;operations+=tenant.operations.size;}
  return {sessions,operations};
 }};
}
