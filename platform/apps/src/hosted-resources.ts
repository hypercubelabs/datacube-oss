import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import type {Database,TenantSession} from '@datacube/db';
import {Denied} from '@datacube/catalog';
import {lockHostedApps} from './hosted-lock.ts';
import type {CatalogService,SecretScopesService} from '@datacube/catalog';
import {Refusal,digest} from '@datacube/contracts-ts';
import type {Principal,ResultPage,SecretRef,TypedValue} from '@datacube/contracts-ts';
import {executionIdentity} from '@datacube/runs';
import {record} from '@datacube/audit';
import {currentPolicyVersion,decide} from '@datacube/policy';
import type {DecideOptions} from '@datacube/policy';
import type {RunsService} from '@datacube/runs';
import type {QueriesService} from '@datacube/queries';
import type {createVolumesService,HostedVolumeCapture} from '../../volumes/src/index.ts';
import {createHostedVolumeWrites} from './hosted-volume-writes.ts';
import type {HostedVolumeWriteOwner} from './hosted-volume-writes.ts';

export interface HostedResourceTarget{tenant:string;workspace:string;app:string;deployment:string;generation:number}
export interface HostedSqlRequest{operation:'sql.query';resource:string;sql:string;context?:{catalog?:string;schema?:string}}
export interface HostedSqlResult{columns:Array<{name:string;type:string}>;rows:Array<Array<string|number|boolean|null>>;truncated:boolean}
export interface HostedSecretVersion{alias:string;id:string;revision:string}
export interface HostedAppEnvironment{values:Record<string,string>;secrets:Record<string,Buffer>;secretVersions:HostedSecretVersion[]}
export class HostedSecretEnvironmentInvalid extends Error{}
/** Expected failure of a database resource: the code arrives at the App via the bridge (message only on query_failed, coming from Postgres). */
export class HostedResourceError extends Error{
 code:'not_found'|'compute_suspended'|'query_failed'|'unavailable';
 constructor(code:'not_found'|'compute_suspended'|'query_failed'|'unavailable',message:string=code){super(message);this.code=code;}
}
/** Execution of the SQL of the App in the Postgres of Datacube Database (platform/api/src/lakebase/host.ts: lakebaseAppRunner). Only server address; password is that of the App role. */
export interface HostedLakebaseRunner{
 run(physical:string,role:string,password:string,sql:string,signal?:AbortSignal):Promise<Array<{columns:Array<{name:string;type:string}>;rows:Array<Array<string|null>>;truncated:boolean}>>;
}
/** Datacube Database (lakebaseVault) safe: App role password is saved by API and read here, by query. */
export interface HostedLakebaseVault{readonly isOpen:boolean;open(s:TenantSession,actor:Principal,requestId:string,ref:SecretRef):Promise<{granted:true;value:Buffer}|{granted:false}>}
export interface HostedLakebaseOptions{runner:HostedLakebaseRunner;vault:HostedLakebaseVault;policy:Pick<DecideOptions,'versionKey'|'now'>;identityRole:(physical:string,tenantId:string,subjectId:string)=>string}
export interface HostedVolumeFileCapture {volumeId:string;path:string;version:number}
export interface HostedVolumeFile {
 capture:HostedVolumeFileCapture; bytes:Uint8Array; sha256:string; contentType:string;
}
interface HostedSecretVault{
 readonly isOpen:boolean;
 lookupForApp(s:TenantSession,actor:Principal,ref:SecretRef):Promise<{bytes:number}|null>;
 openForApp(s:TenantSession,actor:Principal,requestId:string,ref:SecretRef):Promise<{granted:true;value:Buffer}|{granted:false}>;
}
interface Options{
 db:Database;systemUrl:string;runs:RunsService;queries:QueriesService;catalog:CatalogService;
 gate?:{check():Promise<{open:boolean}>};servicePurpose?:string;
 secretAccess?:{scopes:Pick<SecretScopesService,'hostedKey'>;vault:HostedSecretVault};
 volumeAccess?:Pick<ReturnType<typeof createVolumesService>,'hostedResourceAccess'|'hostedFileCurrent'|'listEntries'|'readFile'>;
 volumeWriteOwner?:HostedVolumeWriteOwner;
 lakebase?:HostedLakebaseOptions;
}
interface Association{
 tenant_id:string;workspace_id:string;request_id:string;app_id:string;deployment_id:string;generation:number;
 alias:string;pool_id:string;subject_id:string;run_id:string;spec_digest:string;coordinator:string;
 deadline:Date;heartbeat_at:Date;cancel_requested:boolean;stale?:boolean;
}
const terminal=new Set(['succeeded','failed','canceled','expired']);
const unavailable=()=>new Refusal(503,'dependency_unavailable');
const targetOf=(r:Association):HostedResourceTarget=>({tenant:r.tenant_id,workspace:r.workspace_id,app:r.app_id,deployment:r.deployment_id,generation:r.generation});
function scalar(cell:TypedValue):string|number|boolean|null{
 if(['null','string','integer','decimal','double','boolean','timestamp','date','binary'].includes(cell.type))return cell.value as string|number|boolean|null;
 throw unavailable();
}
const BRIDGE_BYTES=65000,BRIDGE_CELL=32768;
/** Postgres result in bridge format (even the warehouse): cuts lines and cells at the edge of the frame and truncated mark. */
export function lakebaseResult(out:{columns:Array<{name:string;type:string}>;rows:Array<Array<string|null>>;truncated:boolean}):HostedSqlResult{
 const columns=out.columns.slice(0,256).map(c=>({name:c.name.slice(0,256),type:c.type.slice(0,128)}));
 let truncated=out.truncated||out.columns.length>256,size=Buffer.byteLength(JSON.stringify({ok:true,value:{columns,rows:[],truncated:true}}));
 const rows:Array<Array<string|null>>=[];
 for(const row of out.rows){
  if(rows.length>=1000){truncated=true;break;}
  const cells=row.slice(0,columns.length).map(cell=>{if(cell!==null&&cell.length>BRIDGE_CELL){truncated=true;return cell.slice(0,BRIDGE_CELL);}return cell;});
  const add=cells.reduce((n,cell)=>n+Buffer.byteLength(JSON.stringify(cell))+1,3);
  if(size+add>BRIDGE_BYTES){truncated=true;break;}
  size+=add;rows.push(cells);
 }
 return {columns,rows,truncated};
}
function result(page:ResultPage):HostedSqlResult{
 const value={columns:page.schema.columns.map(c=>({name:c.name,type:c.type})),rows:page.rows.map(row=>row.map(scalar)),truncated:page.page.nextCursor!==null};
 if(Buffer.byteLength(JSON.stringify(value))>65500)throw unavailable();
 return value;
}

/** Link owner; all given and all execution pass through Catalog/Queries/Runs.
 * The App sends only alias/SQL/contexto. No HTTP credentials or viewer identity. */
export function createHostedAppResources(o:Options){
 const coordinator=randomUUID(),active=new Set<string>();let ending=false;
 const deliveries=new WeakMap<AbortSignal,{runId:string;target:string}>();
 const deliveryKey=(t:HostedResourceTarget,alias:string)=>JSON.stringify([t.tenant,t.workspace,t.app,t.deployment,t.generation,alias]);
 const {Pool}=createRequire(new URL('../../package.json',import.meta.url))('pg');
 const system=new Pool({connectionString:o.systemUrl,max:1,connectionTimeoutMillis:5000,statement_timeout:5000,idleTimeoutMillis:30000});
 const open=async()=>!ending&&(!o.gate||(await o.gate.check()).open);
 const cleanupOpen=async()=>!o.gate||(await o.gate.check()).open;
 async function tables(s:TenantSession,t:HostedResourceTarget,identity:NonNullable<Awaited<ReturnType<typeof executionIdentity>>>){
  const rows=(await s.query<{alias:string;dataset_id:string;catalog_name:string;schema_name:string;table_name:string}>(`SELECT alias,dataset_id,catalog_name,schema_name,table_name FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind='uc_table' ORDER BY alias`,[t.tenant,t.workspace,t.app])).rows;
  const names:Record<string,string>=Object.create(null);
  for(const r of rows){
   const value=await o.catalog.hostedTableResourceAccess(s,identity,{datasetId:r.dataset_id,catalog:r.catalog_name,schema:r.schema_name,table:r.table_name},{requestId:'app-table-authorize'});
   if(!value)return null;names[r.alias]=value;
  }
  return names;
 }
 async function runtimeIdentity(s:TenantSession,t:HostedResourceTarget){
  if(s.tenantId!==t.tenant||!await open())return null;
  await lockHostedApps(s,t.workspace);
  const app=(await s.query<{service_principal_id:string}>(`SELECT service_principal_id FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND generation=$4 AND desired_state='running' AND compute_state IN ('STARTING','ACTIVE') AND COALESCE(target_deployment_id,active_deployment_id)=$5`,[t.tenant,t.workspace,t.app,t.generation,t.deployment])).rows[0];
  if(!app||app.service_principal_id!=='app-'+t.app)return null;
  return executionIdentity(s,{tenantId:t.tenant,workspaceId:t.workspace,subjectId:app.service_principal_id,subjectKind:'service',groups:[],purpose:o.servicePurpose??'service',sessionExpiresAt:new Date(Date.now()+30000).toISOString()},{refreshPrincipal:true});
 }
 async function secretRefs(s:TenantSession,t:HostedResourceTarget,identity:NonNullable<Awaited<ReturnType<typeof executionIdentity>>>){
  const bindings=(await s.query<{alias:string;secret_scope_id:string;secret_key_id:string}>(`SELECT alias,secret_scope_id,secret_key_id FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind='secret' ORDER BY alias`,[t.tenant,t.workspace,t.app])).rows;
  const refs=new Map<string,SecretRef>();
  for(const binding of bindings){
   if(!o.secretAccess?.vault.isOpen)return null;
   const ref=await o.secretAccess.scopes.hostedKey(s,identity,{scopeId:binding.secret_scope_id,keyId:binding.secret_key_id},{requestId:'app-secret-authorize'});
   if(!ref||!await o.secretAccess.vault.lookupForApp(s,identity.principal,ref))return null;
   refs.set(binding.alias,ref);
  }
  return refs;
 }
 async function volumeBindings(s:TenantSession,t:HostedResourceTarget,identity:NonNullable<Awaited<ReturnType<typeof executionIdentity>>>,alias?:string){
  const rows=(await s.query<{alias:string;permission:'read'|'read_write';volume_id:string;catalog_name:string;schema_name:string;volume_name:string}>(`SELECT alias,permission,volume_id,catalog_name,schema_name,volume_name
    FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind='uc_volume'
    AND ($4::text IS NULL OR alias=$4) ORDER BY alias`,[t.tenant,t.workspace,t.app,alias??null])).rows;
  const bindings=new Map<string,{volumeId:string;path:string;write:boolean}>();
  for(const row of rows){
   const write=row.permission==='read_write';
   if(!o.volumeAccess||(write&&!o.volumeWriteOwner))return null;
   const capture:HostedVolumeCapture={volumeId:row.volume_id,catalog:row.catalog_name,schema:row.schema_name,name:row.volume_name};
   const path=await o.volumeAccess.hostedResourceAccess(s,identity,capture,{requestId:'app-volume-authorize'},write);
   if(!path)return null;
   bindings.set(row.alias,{volumeId:row.volume_id,path,write});
  }
  return bindings;
 }
 async function boundVolume(s:TenantSession,t:HostedResourceTarget,alias:string,write=false){
  const identity=await runtimeIdentity(s,t);
  if(!identity)return null;
  const binding=(await volumeBindings(s,t,identity,alias))?.get(alias);
  return binding&&(!write||binding.write)?{identity,...binding}:null;
 }
 async function authorizeVolume(t:HostedResourceTarget,alias:string,signal:AbortSignal,capture?:HostedVolumeFileCapture){
  if(signal.aborted||!o.volumeAccess||!await open())return false;
  return o.db.withTenant(t.tenant,async s=>{
   const access=await boundVolume(s,t,alias);
   if(!access||signal.aborted)return false;
   if(capture&&(capture.volumeId!==access.volumeId||!await o.volumeAccess!.hostedFileCurrent(s,access.identity,access.volumeId,capture.path,capture.version,{requestId:'app-volume-revalidate'})))return false;
   return !signal.aborted&&await open();
  });
 }
 async function authorized(s:TenantSession,t:HostedResourceTarget,alias:string){
  if(s.tenantId!==t.tenant||!await open())return null;
  await lockHostedApps(s,t.workspace);
  const row=(await s.query<{service_principal_id:string;pool_id:string}>(`SELECT a.service_principal_id,r.pool_id FROM aplicacoes.hosted_apps a
    JOIN aplicacoes.hosted_app_resources r USING(tenant_id,workspace_id,app_id)
    WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.app_id=$3 AND a.generation=$4
    AND a.desired_state='running' AND a.compute_state IN ('STARTING','ACTIVE')
    AND COALESCE(a.target_deployment_id,a.active_deployment_id)=$5 AND r.alias=$6 AND r.kind='sql_warehouse'`,
   [t.tenant,t.workspace,t.app,t.generation,t.deployment,alias])).rows[0];
  if(!row||row.service_principal_id!=='app-'+t.app)return null;
  const principal:Principal={tenantId:t.tenant,workspaceId:t.workspace,subjectId:row.service_principal_id,subjectKind:'service',groups:[],purpose:o.servicePurpose??'service',sessionExpiresAt:new Date(Date.now()+30000).toISOString()};
  const identity=await executionIdentity(s,principal,{refreshPrincipal:true});
  if(!identity)return null;
  if(!await tables(s,t,identity))return null;
  if(!await secretRefs(s,t,identity))return null;
  if(!await volumeBindings(s,t,identity))return null;
  const allowed=await o.runs.connectionPool(s,identity,row.pool_id,{requestId:'app-resource-authorize'});
  return allowed.ok&&allowed.value.pool.ref.id===row.pool_id?{identity,pool:allowed.value.pool}:null;
 }

 // Base feature: The App runs as its own role in the project Postgres (never the owner). Token in memory until close to winning.
 /** Same warehouse checks, by call, and the can_connect_and_create (read+execut) concession in the project. project=null: deleted project. */
 async function databaseAccess(s:TenantSession,t:HostedResourceTarget,alias:string){
  const lb=o.lakebase;
  if(!lb||s.tenantId!==t.tenant||!await open())return null;
  await lockHostedApps(s,t.workspace);
  const row=(await s.query<{service_principal_id:string;project_id:string;role_secret:SecretRef|null}>(`SELECT a.service_principal_id,r.lakebase_project_id AS project_id,r.lakebase_role_secret AS role_secret FROM aplicacoes.hosted_apps a
    JOIN aplicacoes.hosted_app_resources r USING(tenant_id,workspace_id,app_id)
    WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.app_id=$3 AND a.generation=$4
    AND a.desired_state='running' AND a.compute_state IN ('STARTING','ACTIVE')
    AND COALESCE(a.target_deployment_id,a.active_deployment_id)=$5 AND r.alias=$6 AND r.kind='database'`,
   [t.tenant,t.workspace,t.app,t.generation,t.deployment,alias])).rows[0];
  if(!row||row.service_principal_id!=='app-'+t.app)return null;
  const principal:Principal={tenantId:t.tenant,workspaceId:t.workspace,subjectId:row.service_principal_id,subjectKind:'service',groups:[],purpose:o.servicePurpose??'service',sessionExpiresAt:new Date(Date.now()+30000).toISOString()};
  const identity=await executionIdentity(s,principal,{refreshPrincipal:true});
  if(!identity)return null;
  const project=(await s.query<{physical:string;state:string;compute_state:string;revision:number}>('SELECT physical,state,compute_state,revision FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3',[t.tenant,t.workspace,row.project_id])).rows[0]??null;
  if(project)for(const operation of ['read','execute']){
   const decision=await decide(s,identity,{resource:{tenantId:t.tenant,workspaceId:t.workspace,kind:'lakebase_project',id:row.project_id,version:String(project.revision)},operation,purpose:identity.principal.purpose},lb.policy as DecideOptions);
   if(!decision.allow)return null;
  }
  return {identity,projectId:row.project_id,project,roleSecret:row.role_secret};
 }
 async function kindOf(t:HostedResourceTarget,alias:string){
  return o.db.withTenant(t.tenant,async s=>(await s.query<{kind:string}>('SELECT kind FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND alias=$4',[t.tenant,t.workspace,t.app,alias])).rows[0]?.kind??null);
 }
 async function authorizeDatabase(t:HostedResourceTarget,alias:string,signal:AbortSignal){
  if(signal.aborted||!await open())return false;
  return o.db.withTenant(t.tenant,async s=>{const access=await databaseAccess(s,t,alias);return !!access&&!signal.aborted&&await open();});
 }
 const pgFailure=(cause:unknown)=>{
  const code=cause&&typeof cause==='object'&&'code' in cause&&typeof (cause as {code:unknown}).code==='string'?(cause as {code:string}).code:'';
  const message=cause instanceof Error?cause.message:'';
  // Classes 28 (authentication) and 3D (database) and connection errors: generic, without database name, role name or address.
  if(/^(08|28|3D|57P0|53)/.test(code)||/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout/i.test(message)||!code)return new HostedResourceError('unavailable');
  return new HostedResourceError('query_failed',message.slice(0,500));
 };
 async function queryDatabase(t:HostedResourceTarget,request:HostedSqlRequest,signal:AbortSignal):Promise<HostedSqlResult>{
  const lb=o.lakebase!;
  if(signal.aborted||!await open())throw unavailable();
  if(request.context)throw new HostedResourceError('query_failed','context is not supported for database resources');
  const requestId=randomUUID();
  // Authority, password reference and password of the DESTE App role (dispatcher does not have the administrative credentials of the server) — The audit only in the 1st reading.
  async function load(first:boolean){
   let password='';
   const access=await o.db.withTenant(t.tenant,async s=>{
    const found=await databaseAccess(s,t,request.resource);
    if(!found)throw unavailable();
    if(!found.project||found.project.state!=='ready'||found.project.compute_state!=='ACTIVE'||!found.roleSecret)return found;
    if(!lb.vault.isOpen)throw unavailable();
    const opened=await lb.vault.open(s,found.identity.principal,requestId,found.roleSecret);
    if(!opened.granted)throw unavailable();
    password=opened.value.toString('utf8');opened.value.fill(0);
    // Only SQL app, aliases and digest: never text or values.
    if(first)await record(s,{principal:found.identity.principal,operation:'lakebase.app.sql',resource:{kind:'lakebase_project',id:found.projectId},decision:'allowed',policyVersion:await currentPolicyVersion(s,t.workspace,lb.policy.versionKey),requestId,payload:{app:t.app,alias:request.resource,sql:digest(request.sql)}});
    return found;
   });
   return {access,password};
  }
  let {access,password}=await load(true);
  if(!access.project)throw new HostedResourceError('not_found');
  if(access.project.state!=='ready')throw new HostedResourceError('unavailable');
  if(access.project.compute_state!=='ACTIVE')throw new HostedResourceError('compute_suspended');
  if(!access.roleSecret||!password)throw new HostedResourceError('unavailable');
  const physical=access.project.physical,name=lb.identityRole(physical,t.tenant,access.identity.principal.subjectId);
  for(let attempt=0;;attempt++){
   if(signal.aborted)throw unavailable();
   try{
    const outputs=await lb.runner.run(physical,name,password,request.sql,signal);
    const last=[...outputs].reverse().find(item=>item.columns.length)??outputs[outputs.length-1];
    return lakebaseResult(last??{columns:[],rows:[],truncated:false});
   }catch(cause){
    // Password rotated between the reading of the vault and the connection (28P01): reread the reference once and try again.
    if(attempt===0&&(cause as {code?:unknown}|null)?.code==='28P01'){
     const again=await load(false);
     if(again.access.project&&again.access.roleSecret&&again.password){access=again.access;password=again.password;continue;}
    }
    throw cause instanceof HostedResourceError?cause:pgFailure(cause);
   }
  }
 }
 async function select(s:TenantSession,r:Association){
  await lockHostedApps(s,r.workspace_id);
  return (await s.query<Association>(`SELECT *, (deadline<=clock_timestamp() OR heartbeat_at<clock_timestamp()-interval '10 seconds') AS stale FROM aplicacoes.hosted_app_resource_runs WHERE tenant_id=$1 AND workspace_id=$2 AND request_id=$3 FOR UPDATE`,[r.tenant_id,r.workspace_id,r.request_id])).rows[0];
 }
 async function cancel(s:TenantSession,r:Association){
  await s.query('UPDATE aplicacoes.hosted_app_resource_runs SET cancel_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND request_id=$3',[r.tenant_id,r.workspace_id,r.request_id]);
  const state=await o.runs.cancelBound(s,r.workspace_id,r.run_id,{subjectId:r.subject_id,specDigest:r.spec_digest,poolId:r.pool_id},{requestId:r.request_id});
  if(state&&terminal.has(state)){
   await s.query('DELETE FROM aplicacoes.hosted_app_resource_runs WHERE tenant_id=$1 AND workspace_id=$2 AND request_id=$3',[r.tenant_id,r.workspace_id,r.request_id]);return true;
  }
  // committing and cancel_requested continue to occupy the bond and quota until terminal state.
  return false;
 }
 async function cleanup(r:Association){
  if(!await cleanupOpen())return false;
  return o.db.withTenant(r.tenant_id,async s=>{const current=await select(s,r);return !current||await cancel(s,current);});
 }
 async function reconcile(force=false){
  if(!await cleanupOpen())return;
  const tenants=await system.query('SELECT DISTINCT tenant_id FROM aplicacoes.hosted_app_resource_runs ORDER BY tenant_id LIMIT 64') as {rows:{tenant_id:string}[]};
  for(const {tenant_id:tenant} of tenants.rows){
   const rows=(await o.db.withTenant(tenant,s=>s.query<Association>('SELECT * FROM aplicacoes.hosted_app_resource_runs WHERE tenant_id=$1 ORDER BY deadline,request_id LIMIT 32',[tenant]))).rows;
   for(const r of rows)await o.db.withTenant(tenant,async s=>{
    const current=await select(s,r);if(!current)return;
    const mine=current.coordinator===coordinator;
    if(force&&!mine)return;
    const expired=current.stale===true;
    if(current.cancel_requested||expired||mine&&(force||!active.has(current.request_id)||!await authorized(s,targetOf(current),current.alias)))await cancel(s,current);
   });
  }
 }
 const volumeWrites=o.volumeWriteOwner&&o.volumeAccess?createHostedVolumeWrites({
  db:o.db,owner:o.volumeWriteOwner,coordinator,authorize:(s,t,alias)=>boundVolume(s,t,alias,true),cleanupOpen,
  async tenants(){
   const result=await system.query('SELECT DISTINCT tenant_id FROM aplicacoes.hosted_app_volume_uploads ORDER BY tenant_id') as {rows:{tenant_id:string}[]};
   return result.rows.map(row=>row.tenant_id);
  },
 }):null;
 async function reconcileResources(force=false){
  const outcomes=await Promise.allSettled([reconcile(force),volumeWrites?.reconcile(force)]);
  const failures=outcomes.filter((outcome):outcome is PromiseRejectedResult=>outcome.status==='rejected');
  if(failures.length)throw new AggregateError(failures.map(failure=>failure.reason),'hosted_resources_reconcile_failed');
 }
 return {
  get secretResources(){return o.secretAccess?.vault.isOpen===true;},
  ...(volumeWrites?{volumeWrites}:{}),
  ...(o.volumeAccess?{volume:{
   authorize:authorizeVolume,
   async list(t:HostedResourceTarget,alias:string,path:string,query:{limit:number;cursor?:string},signal:AbortSignal){
    if(signal.aborted||!await open())throw unavailable();
    return o.db.withTenant(t.tenant,async s=>{
     const access=await boundVolume(s,t,alias);
     if(!access||signal.aborted)throw unavailable();
     const value=await o.volumeAccess!.listEntries(s,access.identity,access.volumeId,path,query,{requestId:'app-volume-list'});
     if(value instanceof Denied||signal.aborted||!await open())throw unavailable();
     return value;
    });
   },
   async read(t:HostedResourceTarget,alias:string,path:string,signal:AbortSignal):Promise<HostedVolumeFile>{
    const deadline=Date.now()+30000,ctx={requestId:randomUUID()};
    if(signal.aborted||!await open())throw unavailable();
    const access=await o.db.withTenant(t.tenant,s=>boundVolume(s,t,alias));
    if(!access||signal.aborted)throw unavailable();
    // Reading of the object without holding the namespace/Apps lock during S3.
    const file=await o.db.withTenant(t.tenant,s=>o.volumeAccess!.readFile(s,access.identity,access.volumeId,path,ctx,deadline));
    if(file instanceof Denied)throw unavailable();
    const capture={volumeId:access.volumeId,path,version:file.volumeRevision};
    try{
     if(!await authorizeVolume(t,alias,signal,capture))throw unavailable();
     return {capture,bytes:file.bytes,sha256:file.sha256,contentType:file.contentType};
    }catch(error){file.bytes.fill(0);throw error;}
   },
  }}:{}),
  /** Authority of the entire instance, including when no SQL is in progress.
   * The supervisor uses this port before bootstrap, HTTP entry and every reconciliation. */
  async validate(t:HostedResourceTarget,captures:readonly HostedSecretVersion[]=[]){
   if(!await open())return false;
   return o.db.withTenant(t.tenant,async s=>{
    const identity=await runtimeIdentity(s,t);
    if(!identity||!await tables(s,t,identity)||!await volumeBindings(s,t,identity))return false;
    const secrets=await secretRefs(s,t,identity);
    if(!secrets||captures.some(c=>{const ref=secrets.get(c.alias);return !ref||ref.id!==c.id||ref.revision!==c.revision;}))return false;
    const bindings=(await s.query<{kind:string;pool_id:string|null}>(`SELECT kind,pool_id FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 ORDER BY alias`,[t.tenant,t.workspace,t.app])).rows;
    for(const binding of bindings){
     if(binding.kind==='uc_table'||binding.kind==='secret'||binding.kind==='uc_volume'||binding.kind==='vector_search_index'||binding.kind==='job'||binding.kind==='database'||binding.kind==='experiment')continue;
     if(binding.kind!=='sql_warehouse'||!binding.pool_id)return false;
     const access=await o.runs.connectionPool(s,identity,binding.pool_id,{requestId:'app-runtime-authorize'});
     if(!access.ok||access.value.pool.ref.id!==binding.pool_id)return false;
    }
    return await open();
   });
  },
  async authorize(t:HostedResourceTarget,alias:string,signal:AbortSignal){
   if(signal.aborted||!await open())return false;
   if(o.lakebase&&await kindOf(t,alias)==='database')return authorizeDatabase(t,alias,signal);
   return o.db.withTenant(t.tenant,async s=>{
    const access=await authorized(s,t,alias);if(!access||signal.aborted)return false;
    const delivery=deliveries.get(signal);
    if(delivery){
     if(delivery.target!==deliveryKey(t,alias))return false;
     // Ticket calls again after query. Also revalidate all sources
     // of the result, not just the warehouse/SP of the link.
     const page=await o.catalog.readResult(s,access.identity,delivery.runId,{limit:1},{requestId:'app-resource-delivery'});
     if(page instanceof Denied)return false;
    }
    return !signal.aborted&&await open();
   });
  },
  async environment(t:HostedResourceTarget,refs:Record<string,string>):Promise<HostedAppEnvironment>{
   if(!await open())throw unavailable();
   const env:HostedAppEnvironment={values:Object.create(null),secrets:Object.create(null),secretVersions:[]};
   const opened=new Map<string,Buffer>();
   try{
    return await o.db.withTenant(t.tenant,async s=>{
     const identity=await runtimeIdentity(s,t);if(!identity)throw unavailable();
     const names=await tables(s,t,identity),secrets=await secretRefs(s,t,identity),volumes=await volumeBindings(s,t,identity);
     if(!names||!secrets||!volumes)throw unavailable();
     const indexes=new Map((await s.query<{alias:string;semantic_index_id:string}>(`SELECT alias,COALESCE(semantic_index_id,job_id,lakebase_project_id,experiment_id) AS semantic_index_id FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind IN('vector_search_index','job','database','experiment')`,[t.tenant,t.workspace,t.app])).rows.map(row=>[row.alias,row.semantic_index_id]));
     for(const [name,alias]of Object.entries(refs)){
      const ref=secrets.get(alias);
      if(ref){
       let value=opened.get(alias);
       if(!value){
        const result=await o.secretAccess!.vault.openForApp(s,identity.principal,'app-secret-bootstrap',ref);
        if(!result.granted)throw unavailable();
        value=result.value;opened.set(alias,value);
        let decoded:string;
        try{decoded=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(value);}
        catch{throw new HostedSecretEnvironmentInvalid();}
        if(decoded.length>4096||decoded.includes('\0'))throw new HostedSecretEnvironmentInvalid();
        env.secretVersions.push({alias,id:ref.id,revision:ref.revision});
       }
       env.secrets[name]=value;
      }else if(names[alias])env.values[name]=names[alias];
      else if(volumes.has(alias))env.values[name]=volumes.get(alias)!.path;
      else if(indexes.has(alias))env.values[name]=indexes.get(alias)!;
      else{const access=await authorized(s,t,alias);if(!access)throw unavailable();env.values[name]=access.pool.ref.id;}
     }
     return env;
    });
   }catch(error){for(const value of opened.values())value.fill(0);throw error;}
  },
  async query(t:HostedResourceTarget,request:HostedSqlRequest,signal:AbortSignal):Promise<HostedSqlResult>{
   if(o.lakebase&&await kindOf(t,request.resource)==='database')return queryDatabase(t,request,signal);
   const requestId=randomUUID(),deadline=new Date(Date.now()+30000);let association:Association|undefined;
   if(signal.aborted||!await open())throw unavailable();
   active.add(requestId);
   try{
    association=await o.db.withTenant(t.tenant,async s=>{
     const access=await authorized(s,t,request.resource);if(!access||signal.aborted)throw unavailable();
     // Serializes the global INSERT count, including between tenants/processos.
     await s.query("SELECT pg_advisory_xact_lock(hashtextextended('hosted-resource-capacity',0))");
     const total=await system.query('SELECT count(tenant_id)::int AS n FROM aplicacoes.hosted_app_resource_runs') as {rows:{n:number}[]};
     const own=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM aplicacoes.hosted_app_resource_runs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[t.tenant,t.workspace,t.app])).rows[0]!;
     if(total.rows[0]!.n>=32||own.n>=8)throw new Refusal(429,'quota_exceeded');
     const budget={...access.pool.budget,timeoutSeconds:Math.min(access.pool.budget.timeoutSeconds,30),outputBytes:Math.min(access.pool.budget.outputBytes,1048576),egressHosts:[]};
     const admitted=await o.queries.runHostedSql(s,access.identity,{sql:request.sql,context:request.context,poolId:access.pool.ref.id,budget},requestId,{requestId});
     if(!admitted.ok)throw admitted.refusal;
     if(signal.aborted||!await open())throw unavailable();
     const row=(await s.query<Association>(`INSERT INTO aplicacoes.hosted_app_resource_runs(tenant_id,workspace_id,request_id,app_id,deployment_id,generation,alias,pool_id,subject_id,definition,run_id,spec_digest,coordinator,deadline)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,clock_timestamp()+interval '30 seconds') RETURNING *`,
      [t.tenant,t.workspace,requestId,t.app,t.deployment,t.generation,request.resource,access.pool.ref.id,access.identity.principal.subjectId,JSON.stringify(admitted.value.definition),admitted.value.run.ref.id,admitted.value.run.specDigest,coordinator])).rows[0]!;
     return row;
    });
    while(!signal.aborted&&Date.now()<deadline.getTime()&&await open()){
     const page=await o.db.withTenant(t.tenant,async s=>{
      const row=await select(s,association!);if(!row||row.cancel_requested)return null;
      const access=await authorized(s,t,request.resource);if(!access||access.pool.ref.id!==row.pool_id)return null;
      await s.query('UPDATE aplicacoes.hosted_app_resource_runs SET heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND request_id=$3',[t.tenant,t.workspace,requestId]);
      const found=await o.runs.getRun(s,access.identity,row.run_id,{requestId});if(!found.ok)throw found.refusal;
      if(found.value.state==='succeeded'){
       const data=await o.catalog.readResult(s,access.identity,row.run_id,{limit:1000},{requestId});if(data instanceof Denied)throw data.refusal;
       if(signal.aborted||!await open())throw unavailable();
       const value=result(data);deliveries.set(signal,{runId:row.run_id,target:deliveryKey(t,request.resource)});return value;
      }
      if(terminal.has(found.value.state))throw unavailable();
      return undefined;
     });
     if(page===null)throw unavailable();if(page!==undefined)return page;
     await delay(200,undefined,{signal,ref:false}).catch(()=>{});
    }
    throw unavailable();
   }finally{
    active.delete(requestId);
    if(association){
     // Do not release the quota while the run is still executando/cancelando. If the
     // gate closes or the process falls, the durable association allows for further recovery.
     while(await cleanupOpen()){
      try{if(await cleanup(association))break;}catch{break;}
      await delay(200,undefined,{ref:false});
     }
    }
   }
  },
  reconcile:()=>reconcileResources(),
  async close(){ending=true;try{await reconcileResources(true);}finally{await system.end();}},
 };
}
