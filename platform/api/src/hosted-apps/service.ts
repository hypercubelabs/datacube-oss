import {randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent,catalogPermissionTarget,Denied,hostedTableResourceTarget,hasSecretScopeKey,secretScopePermissionTarget} from '@datacube/catalog';
import {lockHostedApps} from '@datacube/apps';
import {jobAccess,loadJob} from '@datacube/jobs';
import {lakebaseProjectAccess} from '../lakebase/projects.ts';
import {identityRole,newSecret} from '../lakebase/host.ts';
import type {LakebaseHost} from '../lakebase/host.ts';
import type {LakebaseVault} from '@datacube/secrets';
import type {ExperimentsService} from '@datacube/ml';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {SecretRef} from '@datacube/contracts-ts';
import type {HostedApp,HostedAppUserAuthorization,HostedAppUserAuthorizationRequest,HostedAppUserConsentRequest,HostedAppCreateRequest,HostedAppDeployment,HostedAppHost,HostedAppLogLine,HostedAppDeploymentRequest,HostedAppResource,HostedAppResourcesRequest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {grantMembership,revokeMembership,workspaceAdminIdentity} from '@datacube/identity';
import {currentPolicyVersion,decideAndAudit,publishPolicy,createPermissionsService,PermissionDenied,expireHostedAppResourceGrant,expireHostedAppCatalogResourceGrant,grantHostedAppSemanticIndex,grantHostedAppJob,grantHostedAppLakebase,grantHostedAppExperiment} from '@datacube/policy';
import {computePermissionTarget,getComputePool,getEngine} from '@datacube/runs';
import {hostedVolumeResourceTarget,volumePermissionTarget} from '@datacube/volumes';
import {indexHostedApp,removeHostedAppFromSearch} from './projection.ts';
import {issueAppUserToken} from './user-authorization.ts';
import {normalizeUserScopes} from './user-scopes.ts';
import type {UserAuthorizationScope} from './user-scopes.ts';
import {deploymentSource,fileMetadata,templates} from './source.ts';
import type {SourceFile,AppsTransport} from './source.ts';
import {workspaceSnapshot} from './workspace-source.ts';
import type {WorkspaceSourcePort} from './workspace-source.ts';
import {gitSnapshot} from './git-source.ts';
import type {GitOrigin,GitSourcePort} from './git-source.ts';
import type {IdentityScope} from '../auth.ts';
import type {ChannelInfo} from '../../../apps/src/hosted-channel.ts';

const kind='hosted_app';
const appIdPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const manageOps=['read','execute','write','delete','grant'];
const when=(date:Date)=>date.toISOString();
export interface AppRow{
 app_id:string;name:string;description:string|null;workspace_id:string;service_principal_id:string;
 active_deployment_id:string|null;target_deployment_id:string|null;desired_state:'running'|'stopped';
 compute_state:HostedApp['computeState'];compute_message:string|null;revision:number;generation:number;
 created_by:string;created_by_kind:'human'|'service';created_at:Date;updated_at:Date;obo_enabled:boolean;obo_scopes:string[];
}
interface DeployRow{
 deployment_id:string;source_kind:'template'|'files'|'workspace'|'git';template:HostedAppDeployment['source']['template'];source_digest:string;source_folder_id:string|null;source_folder_path:string|null;source_git:GitOrigin|null;
 files:SourceFile[];runtime:'python'|'node';command:string[];env:Record<string,string>;env_refs:Record<string,string>;state:HostedAppDeployment['state'];message:string|null;
 created_by:string;created_at:Date;updated_at:Date;
}
interface ResourceRow{alias:string;kind:HostedAppResource['kind'];pool_id:string|null;dataset_id:string|null;permission:HostedAppResource['permission'];catalog_name:string|null;schema_name:string|null;table_name:string|null;secret_scope_id:string|null;secret_key_id:string|null;volume_id:string|null;volume_name:string|null;semantic_index_id:string|null;job_id:string|null;lakebase_project_id:string|null;experiment_id:string|null}
export function hostView(info:ChannelInfo|null,transport?:AppsTransport):HostedAppHost{
 return {configured:Boolean(info),message:info?null:'The Apps runtime is unavailable in this installation.',
  memoryBytes:info?.memoryBytes??0,nanoCpus:info?.nanoCpus??0,maxRunning:info?.maxRunning??0,templates:templates(info,transport),
  ...(info?.secretResources===true?{secretResources:true}:{}),...(info?.volumeResources===true?{volumeResources:true}:{}),
  ...(info?.volumeResources===true&&info.volumeWriteResources===true?{
   volumeWriteResources:true,...(info.volumeEntryResources===true?{volumeEntryResources:true}:{})
  }:{})};
}
export async function hostedAppPermissionTarget(s:TenantSession,ws:string,resourceKind:string,id:string){
 if(resourceKind!==kind||!appIdPattern.test(id))return null;
 const row=(await s.query<AppRow>('SELECT * FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[s.tenantId,ws,id])).rows[0];
 // Access, including from the creator, comes from the owner rule published in creation and can be revoked by the admin.
 return row?{ownerSubjectId:null,ownerKind:null,resourceKind:kind,revision:String(row.revision),columns:[]}:null;
}
/** Provisioning of the role of each App with database resource in the Postgres of Datacube Database (DAT-279). Only the API has administrative credentials; the password goes to the vault. */
export interface AppLakebase{host:Pick<LakebaseHost,'issueAppRole'|'revokeAppRole'>;vault:LakebaseVault}
/** ML owner port used by the experiment feature: only reading of the experiment as those who link it (including canEdit). */
export type AppExperiments=Pick<ExperimentsService,'getExperiment'>;
export function hostedAppsFor(scope:Pick<IdentityScope,'session'|'identity'>&{security:Pick<IdentityScope['security'],'policy'>},requestId:string,info:ChannelInfo|null,transport?:AppsTransport,lakebase?:AppLakebase|null,experiments?:AppExperiments|null,workspace?:WorkspaceSourcePort|null,git?:GitSourcePort|null){
 const {session:s,identity:i,security}=scope;
 const principal=i.principal,ws=principal.workspaceId,tenant=s.tenantId;
 const ctx={requestId},actor={actor:principal,requestId},base=[tenant,ws];
 let administrator:Promise<boolean>|undefined;
 const ref=(id:string)=>({tenantId:tenant,workspaceId:ws,kind,id,version:'current'});
 async function policy(id:string,operation:string){
  if(await (administrator??=workspaceAdminIdentity(s,i,ws).then(value=>Boolean(value))))return true;
  const {decision}=await decideAndAudit(s,i,{resource:ref(id),operation,purpose:principal.purpose},ctx,security.policy);
  return decision.allow&&decision.rowFilterDigest===null;
 }
 const canUseApp=async(id:string)=>await policy(id,'read')&&await policy(id,'execute');
 async function access(row:AppRow){
  const canUse=await canUseApp(row.app_id);
  const canManage=canUse&&await policy(row.app_id,'grant')&&await policy(row.app_id,'write')&&await policy(row.app_id,'delete');
  return {canManage,canUse};
 }
 async function select(name:string,lock=false){
  const row=(await s.query<AppRow>(`SELECT * FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3${lock?' FOR UPDATE':''}`,[...base,name])).rows[0];
  if(!row)throw new Refusal(404,'not_found');
  return row;
 }
 async function authorize(name:string,manage=false,lock=false){
  const row=await select(name,lock),permissions=await access(row);
  if(!permissions.canUse)throw new Refusal(404,'not_found');
  if(manage&&!permissions.canManage)throw new Refusal(403,'forbidden');
  return {row,permissions};
 }
 async function audit(operation:string,id:string){
  await record(s,{principal,operation:'hosted-app.'+operation,resource:{kind,id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId,payload:{}});
 }
 async function resourceRows(row:AppRow){return (await s.query<ResourceRow>('SELECT alias,kind,pool_id,dataset_id,permission,catalog_name,schema_name,table_name,secret_scope_id,secret_key_id,volume_id,volume_name,semantic_index_id,job_id,lakebase_project_id,experiment_id FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 ORDER BY alias',[...base,row.app_id])).rows;}
 function resourceItem(r:ResourceRow):HostedAppResource{
  if(r.kind==='sql_warehouse')return {alias:r.alias,kind:r.kind,poolId:r.pool_id!,permission:r.permission as 'use'|'manage'};
  if(r.kind==='secret')return {alias:r.alias,kind:r.kind,scopeId:r.secret_scope_id!,keyId:r.secret_key_id!,permission:'read'};
  if(r.kind==='uc_volume')return {alias:r.alias,kind:r.kind,volumeId:r.volume_id!,permission:r.permission as 'read'|'read_write'};
  if(r.kind==='vector_search_index')return {alias:r.alias,kind:r.kind,indexId:r.semantic_index_id!,permission:'query'};
  if(r.kind==='database')return {alias:r.alias,kind:r.kind,lakebaseProjectId:r.lakebase_project_id!,permission:'can_connect_and_create'};
  if(r.kind==='job')return {alias:r.alias,kind:r.kind,jobId:r.job_id!,permission:r.permission as 'view'|'run'};
  if(r.kind==='experiment')return {alias:r.alias,kind:r.kind,experimentId:r.experiment_id!,permission:r.permission as 'can_read'|'can_edit'};
  return {alias:r.alias,kind:r.kind,datasetId:r.dataset_id!,permission:r.permission as 'select'|'modify'};
 }
 async function resourcePage(row:AppRow){
  const rows=await resourceRows(row);
  const tables=rows.filter(r=>r.kind==='uc_table').map(r=>({alias:r.alias,catalog:r.catalog_name!,schema:r.schema_name!,table:r.table_name!}));
  const volumes=rows.filter(r=>r.kind==='uc_volume').map(r=>({alias:r.alias,catalog:r.catalog_name!,schema:r.schema_name!,volume:r.volume_name!}));
  return {items:rows.map(resourceItem),revision:row.revision,...(tables.length?{tables}:{}),...(volumes.length?{volumes}:{})};
 }
 const namespaceGrants=(row:AppRow,item:ResourceRow)=>[
  {appId:row.app_id,alias:item.alias,kind:'catalog' as const,id:item.catalog_name!,level:'USE CATALOG' as const},
  {appId:row.app_id,alias:item.alias,kind:'schema' as const,id:item.catalog_name!+'.'+item.schema_name!,level:'USE SCHEMA' as const},
 ];
 function catalogGrants(row:AppRow,item:ResourceRow){
  const binding={appId:row.app_id,alias:item.alias};
  if(item.kind==='secret')return [{...binding,kind:'secret_scope' as const,id:item.secret_scope_id!,level:'view' as const}];
  if(item.kind==='uc_volume'){
   const volume={...binding,kind:'volume' as const,id:item.volume_id!};
   return [{...volume,level:'READ VOLUME' as const},
    ...(item.permission==='read_write'?[{...volume,level:'WRITE VOLUME' as const}]:[]),...namespaceGrants(row,item)];
  }
  // modify = Can select and modify: SELECT and MODIFY are two rules managed in the same table; SP never wins MANAGE or the entire catalog.
  const dataset={...binding,kind:'dataset' as const,id:item.dataset_id!};
  return [{...dataset,level:'SELECT' as const},...(item.permission==='modify'?[{...dataset,level:'MODIFY' as const}]:[]),...namespaceGrants(row,item)];
 }
 function requireResourceRuntime(kind:HostedAppResource['kind'],permission:HostedAppResource['permission']){
  // vector_search_index, like sql_warehouse and uc_table, only delivers an id per valueFrom within the API: it does not depend on runtime capacity.
  if(kind==='secret'&&info?.secretResources!==true||kind==='uc_volume'&&info?.volumeResources!==true)throw new Refusal(503,'dependency_unavailable');
  if(kind==='uc_volume'&&permission==='read_write'&&info?.volumeWriteResources!==true)throw new Refusal(503,'dependency_unavailable');
 }
 // App role in the Project Postgres: criado/renovado on the link and each deploy/start (new password in the vault); NOLOGIN and password deleted when unlinking.
 const physicalOf=async(projectId:string)=>(await s.query<{physical:string}>('SELECT physical FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3',[...base,projectId])).rows[0]?.physical??null;
 async function provisionRoles(row:AppRow,only?:Map<string,SecretRef|null>){
  if(!lakebase)return;
  const items=(await s.query<{alias:string;lakebase_project_id:string;lakebase_role_secret:SecretRef|null}>(`SELECT alias,lakebase_project_id,lakebase_role_secret FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind='database' ORDER BY alias`,[...base,row.app_id])).rows;
  for(const item of items){
   const physical=await physicalOf(item.lakebase_project_id);
   if(!physical)continue;
   if(!lakebase.vault.isOpen)throw new Refusal(503,'dependency_unavailable');
   // The password is born only when there is no valid reference in the vault (first link or lost reference). Deploy and start repeat the provisioning without changing
   // the password: swapping in Postgres is worth it on time, but the new reference only goes on the commit, and the running App would take 28P01.
   // It is also what recovers a mismatch that failed after NOLOGIN: the next deploy or start remakes LOGIN and grants.
   const previous=only?only.get(item.alias)??null:item.lakebase_role_secret;
   let password:string|null=null;
   if(previous){
    const opened=await lakebase.vault.open(s,principal,requestId,previous);
    if(opened.granted){password=opened.value.toString('utf8');opened.value.fill(0);}
   }
   const fresh=password===null;
   if(fresh)password=newSecret();
   try{await lakebase.host.issueAppRole(physical,identityRole(physical,tenant,'app-'+row.app_id),password!);}catch{throw new Refusal(503,'dependency_unavailable');}
   if(!fresh&&!only)continue;
   const secret=fresh?await lakebase.vault.put(s,actor,{workspaceId:ws,id:`lakebase.app.${row.app_id}.${item.alias}`,revision:'r'+randomUUID().replaceAll('-',''),value:password!}):previous!;
   if(fresh&&previous)await lakebase.vault.revoke(s,actor,ws,previous);
   await s.query(`UPDATE aplicacoes.hosted_app_resources SET lakebase_role_secret=$5::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND alias=$4`,[...base,row.app_id,item.alias,JSON.stringify(secret)]);
  }
 }
 async function deprovisionRole(row:AppRow,item:ResourceRow){
  if(!lakebase)return;
  const stored=(await s.query<{lakebase_role_secret:SecretRef|null}>('SELECT lakebase_role_secret FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND alias=$4',[...base,row.app_id,item.alias])).rows[0]?.lakebase_role_secret??null;
  const physical=await physicalOf(item.lakebase_project_id!);
  if(physical){try{await lakebase.host.revokeAppRole(physical,identityRole(physical,tenant,'app-'+row.app_id));}catch{throw new Refusal(503,'dependency_unavailable');}}
  if(stored)await lakebase.vault.revoke(s,actor,ws,stored);
  await s.query('UPDATE aplicacoes.hosted_app_resources SET lakebase_role_secret=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND alias=$4',[...base,row.app_id,item.alias]);
 }
 async function expireResources(row:AppRow,items:ResourceRow[]){
  for(const item of items){
   if(item.kind==='sql_warehouse')await expireHostedAppResourceGrant(s,i,{appId:row.app_id,alias:item.alias,poolId:item.pool_id!},ctx);
   else if(item.kind==='database'){await deprovisionRole(row,item);await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:item.alias,kind:'lakebase_project',id:item.lakebase_project_id!,level:'can_connect_and_create'},ctx);}
   else if(item.kind==='job')await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:item.alias,kind:'job',id:item.job_id!,level:item.permission as 'view'|'run'},ctx);
   else if(item.kind==='experiment')await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:item.alias,kind:'ml-experiment',id:item.experiment_id!,level:item.permission as 'can_read'|'can_edit'},ctx);
   else if(item.kind==='vector_search_index')await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:item.alias,kind:'semantic-index',id:item.semantic_index_id!,level:'query'},ctx);
   else for(const grant of catalogGrants(row,item))await expireHostedAppCatalogResourceGrant(s,i,grant,ctx);
  }
 }
 async function writeResources(row:AppRow,items:HostedAppResource[],key:unknown){
  if(row.service_principal_id!=='app-'+row.app_id||new Set(items.map(r=>r.alias)).size!==items.length)throw new Refusal(400,'invalid_schema');
  const previous=await resourceRows(row),planned:ResourceRow[]=[];
  for(const item of items){
   requireResourceRuntime(item.kind,item.permission);
   const fields={alias:item.alias,kind:item.kind,permission:item.permission,pool_id:null,dataset_id:null,catalog_name:null,schema_name:null,table_name:null,secret_scope_id:null,secret_key_id:null,volume_id:null,volume_name:null,semantic_index_id:null,job_id:null,lakebase_project_id:null,experiment_id:null};
   if(item.kind==='sql_warehouse')planned.push({...fields,pool_id:item.poolId});
   else if(item.kind==='vector_search_index'){
    // The index lives in the Tess schema; here we only confirm that it exists in this workspace. Permission is decided on the concession.
    const found=(await s.query('SELECT 1 FROM tess.semantic_indexes WHERE tenant_id=$1 AND workspace_id=$2 AND index_id=$3',[...base,item.indexId])).rows.length>0;
    if(!found)throw new Refusal(404,'not_found');
    planned.push({...fields,semantic_index_id:item.indexId});
   }
   else if(item.kind==='database'){
    // The Datacube Database project needs to exist in this workspace; the access of those who link is conferred on the concession.
    if(!await lakebaseProjectAccess(s,i,item.lakebaseProjectId,security.policy,ctx))throw new Refusal(404,'not_found');
    planned.push({...fields,lakebase_project_id:item.lakebaseProjectId});
   }
   else if(item.kind==='job'){
    // Job needs to exist in this workspace; the level of those who bind is conferred on the concession.
    const job=await loadJob(s,ws,item.jobId);
    if(!job||job.tombstoned_at)throw new Refusal(404,'not_found');
    planned.push({...fields,job_id:item.jobId});
   }
   else if(item.kind==='experiment'){
    // The experiment needs to exist in this workspace and be visible to those who bind (404); the level is conferred on the concession.
    if(!experiments)throw new Refusal(503,'dependency_unavailable');
    const found=await experiments.getExperiment(s,i,item.experimentId,ctx);
    if(found instanceof Denied||found.ref.workspaceId!==ws)throw new Refusal(404,'not_found');
    planned.push({...fields,experiment_id:item.experimentId});
   }
   else if(item.kind==='secret'){
    if(!await hasSecretScopeKey(s,ws,item))throw new Refusal(404,'not_found');
    planned.push({...fields,secret_scope_id:item.scopeId,secret_key_id:item.keyId});
   }else if(item.kind==='uc_volume'){
    const target=await hostedVolumeResourceTarget(s,ws,item.volumeId);if(!target)throw new Refusal(404,'not_found');
    planned.push({...fields,volume_id:target.volumeId,volume_name:target.name,catalog_name:target.catalog,schema_name:target.schema});
   }
   else{
    const target=await hostedTableResourceTarget(s,ws,item.datasetId);if(!target)throw new Refusal(404,'not_found');
    planned.push({...fields,dataset_id:target.datasetId,catalog_name:target.catalog,schema_name:target.schema,table_name:target.table});
   }
  }
  const same=(a:ResourceRow,b:ResourceRow)=>a.alias===b.alias&&a.kind===b.kind&&a.pool_id===b.pool_id&&a.dataset_id===b.dataset_id&&a.permission===b.permission&&a.catalog_name===b.catalog_name&&a.schema_name===b.schema_name&&a.table_name===b.table_name&&a.secret_scope_id===b.secret_scope_id&&a.secret_key_id===b.secret_key_id&&a.volume_id===b.volume_id&&a.volume_name===b.volume_name&&a.semantic_index_id===b.semantic_index_id&&a.job_id===b.job_id&&a.lakebase_project_id===b.lakebase_project_id&&a.experiment_id===b.experiment_id;
  const permissions=createPermissionsService(security.policy,{target:async(session,workspace,resourceKind,id)=>{
   if(resourceKind==='secret_scope')return secretScopePermissionTarget(session,workspace,id);
   if(resourceKind==='volume')return volumePermissionTarget(session,workspace,id);
   if(resourceKind!=='compute_pool'){
    if(!['dataset','catalog','schema'].includes(resourceKind))return null;
    const target=await catalogPermissionTarget(session,workspace,resourceKind,id);
    return target?.workspaceId===workspace?target:null;
   }
   const target=await computePermissionTarget(session,workspace,id);
   const pool=target?.id===id?await getComputePool(session,workspace,id):null;
   const engine=pool?await getEngine(session,workspace,pool.pool.engine.id):null;
   // The bond guards a canonical pool, never an ambiguous engine alias or chosen by the client.
   return engine?.engine.dialect==='duckdb'?target:null;
  }});
  // Retarget/redution first, in the same transaction: old grants never survive the tipo/namespace exchange.
  const sameTarget=(a:ResourceRow,b:ResourceRow)=>same({...a,permission:b.permission},b);
  for(const old of previous){
   const next=planned.find(item=>sameTarget(old,item));
   if(!next)await expireResources(row,[old]);
   else if((old.kind==='job'||old.kind==='experiment')&&old.permission!==next.permission)await expireResources(row,[old]);
   else if(old.kind==='uc_volume'&&old.permission==='read_write'&&next.permission==='read'){
    await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:old.alias,kind:'volume',id:old.volume_id!,level:'WRITE VOLUME'},ctx);
   }
   else if(old.kind==='uc_table'&&old.permission==='modify'&&next.permission==='select'){
    await expireHostedAppCatalogResourceGrant(s,i,{appId:row.app_id,alias:old.alias,kind:'dataset',id:old.dataset_id!,level:'MODIFY'},ctx);
   }
  }
  const granted=(result:unknown)=>{if(result instanceof PermissionDenied)throw new Refusal(result.status,result.status===404?'not_found':'forbidden');};
  for(const item of planned){
   if(previous.some(old=>same(old,item)))continue;
   if((item.kind==='uc_volume'&&item.permission==='read'||item.kind==='uc_table'&&item.permission==='select')&&previous.some(old=>sameTarget(old,item)))continue;
   if(item.kind==='database'){
    const access=(await lakebaseProjectAccess(s,i,item.lakebase_project_id!,security.policy,ctx))!;
    granted(await grantHostedAppLakebase(s,i,{appId:row.app_id,alias:item.alias,projectId:item.lakebase_project_id!},ctx,access));continue;
   }
   if(item.kind==='job'){
    const job=await loadJob(s,ws,item.job_id!);
    granted(await grantHostedAppJob(s,i,{appId:row.app_id,alias:item.alias,jobId:item.job_id!,level:item.permission as 'view'|'run'},ctx,op=>jobAccess(s,i,job,op,security.policy)));continue;
   }
   if(item.kind==='experiment'){
    const found=await experiments!.getExperiment(s,i,item.experiment_id!,ctx);
    const can=async(op:string)=>!(found instanceof Denied)&&(op==='read'||found.canEdit);
    granted(await grantHostedAppExperiment(s,i,{appId:row.app_id,alias:item.alias,experimentId:item.experiment_id!,level:item.permission as 'can_read'|'can_edit'},ctx,can));continue;
   }
   if(item.kind==='vector_search_index'){granted(await grantHostedAppSemanticIndex(s,i,{appId:row.app_id,alias:item.alias,indexId:item.semantic_index_id!},ctx,security.policy));continue;}
   if(item.kind==='sql_warehouse')granted(await permissions.grantHostedAppResource(s,i,{appId:row.app_id,alias:item.alias,poolId:item.pool_id!,level:item.permission as 'use'|'manage'},digest({key,app:row.app_id,alias:item.alias}),ctx));
   else for(const grant of catalogGrants(row,item))granted(await permissions.grantHostedAppCatalogResource(s,i,grant,digest({key,grant}),ctx));
  }
  const roleSecrets=new Map((await s.query<{alias:string;lakebase_role_secret:SecretRef|null}>(`SELECT alias,lakebase_role_secret FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND kind='database'`,[...base,row.app_id])).rows.map(r=>[r.alias,r.lakebase_role_secret] as const));
  await s.query('DELETE FROM aplicacoes.hosted_app_resources WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,row.app_id]);
  for(const item of planned)await s.query(`INSERT INTO aplicacoes.hosted_app_resources(tenant_id,workspace_id,app_id,alias,kind,pool_id,permission,created_by,dataset_id,catalog_name,schema_name,table_name,secret_scope_id,secret_key_id,volume_id,volume_name,semantic_index_id,job_id,lakebase_project_id,experiment_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,[...base,row.app_id,item.alias,item.kind,item.pool_id,item.permission,principal.subjectId,item.dataset_id,item.catalog_name,item.schema_name,item.table_name,item.secret_scope_id,item.secret_key_id,item.volume_id,item.volume_name,item.semantic_index_id,item.job_id,item.lakebase_project_id,item.experiment_id]);
  await provisionRoles(row,roleSecrets);
  await s.query(`UPDATE aplicacoes.hosted_apps SET generation=generation+1,revision=revision+1,compute_state=CASE WHEN desired_state='running' THEN 'STARTING' ELSE compute_state END,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3`,[...base,row.app_id]);
 }
 // Effective environment: the env checked in the deploy, in order of name. valueFrom delivers only the alias of the resource; the value is solved in the release and never leaves the API.
 const environment=(row:DeployRow)=>[...Object.entries(row.env).map(([name,value])=>({name,value})),...Object.entries(row.env_refs).map(([name,valueFrom])=>({name,valueFrom}))].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 function deployment(row:DeployRow,name:string,manage:boolean):HostedAppDeployment{
  // The source folder (personal path of the person you have implanted) only goes out for those who have Can manage, such as env; Can use only sees the type of source.
  return {id:row.deployment_id,appName:name,source:{kind:row.source_kind,template:row.template,files:fileMetadata(row.files),folder:manage&&row.source_folder_id?{id:row.source_folder_id,path:row.source_folder_path!}:null,git:manage&&row.source_git?row.source_git:null},
   sourceDigest:row.source_digest,runtime:row.runtime,command:row.command,...(manage?{env:environment(row)}:{}),state:row.state,message:row.message,creator:{subjectId:row.created_by,displayName:row.created_by},
   createdAt:when(row.created_at),updatedAt:when(row.updated_at)};
 }
function humanSelf(){if(principal.subjectKind!=='human'||i.delegate||principal.delegatedSubjectId)throw new Refusal(403,'forbidden');}
 async function userState(row:AppRow):Promise<HostedAppUserAuthorization>{
  const declared=normalizeUserScopes(row.obo_scopes)??[];
  const consent=principal.subjectKind==='human'?(await s.query<{scopes:string[];accepted_at:Date}>('SELECT scopes,accepted_at FROM aplicacoes.hosted_app_user_consents WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND subject_id=$4',[...base,row.app_id,principal.subjectId])).rows[0]:undefined;
  const accepted=consent?normalizeUserScopes(consent.scopes):null;
  return {enabled:row.obo_enabled,scopes:declared as UserAuthorizationScope[],consent:accepted?.length?{scopes:accepted,acceptedAt:when(consent!.accepted_at),current:row.obo_enabled&&declared.length>0&&declared.every(scope=>accepted.includes(scope))}:null,revision:row.revision};
 }
 async function appView(row:AppRow,permissions:HostedApp['access']):Promise<HostedApp>{
  const ids=[...new Set([row.active_deployment_id,row.target_deployment_id].filter(Boolean))];
  const deployments=ids.length?(await s.query<DeployRow>('SELECT * FROM aplicacoes.hosted_app_deployments WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND deployment_id=ANY($4::uuid[])',[...base,row.app_id,ids])).rows:[];
  const app=deployments.find(d=>d.deployment_id===row.active_deployment_id),target=deployments.find(d=>d.deployment_id===row.target_deployment_id&&d.state==='IN_PROGRESS');
  return {id:row.app_id,name:row.name,description:row.description,computeState:row.compute_state,computeMessage:row.compute_message,
   appStatus:row.compute_state==='ACTIVE'?'RUNNING':row.compute_state==='STARTING'?'DEPLOYING':row.compute_state==='ERROR'?'CRASHED':'UNAVAILABLE',
   activeDeployment:app?deployment(app,row.name,permissions.canManage):null,pendingDeployment:target?deployment(target,row.name,permissions.canManage):null,
   canStart:Boolean(info && permissions.canManage && (row.target_deployment_id || row.active_deployment_id) && ['STOPPED','ERROR'].includes(row.compute_state)),
   servicePrincipal:{id:row.service_principal_id,name:'app-'+row.name},compute:{memoryBytes:info?.memoryBytes??0,nanoCpus:info?.nanoCpus??0},
   creator:{subjectId:row.created_by,displayName:row.created_by},access:permissions,createdAt:when(row.created_at),updatedAt:when(row.updated_at),revision:row.revision};
 }
 async function queue(row:AppRow,input:HostedAppDeploymentRequest){
  const bound=await resourceRows(row);
  for(const resource of bound)requireResourceRuntime(resource.kind,resource.permission);
  const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM aplicacoes.hosted_app_deployments WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,row.app_id])).rows[0]!.n;
  if(count>=50)throw new Refusal(422,'quota_exceeded');
 // Workspace folder: snapshot read now, with the identity of the person it implements; the folder is only as a source reference.
  if([input.template,input.files,input.workspace,input.git].filter(Boolean).length>1)throw new Refusal(400,'invalid_schema');
  let request:HostedAppDeploymentRequest=input,folder:{id:string;path:string}|null=null;
  if(input.workspace){
   if(input.template||input.files)throw new Refusal(400,'invalid_schema');
   if(!info)throw new Refusal(503,'dependency_unavailable');
   if(!workspace)throw new Refusal(503,'dependency_unavailable');
   const snapshot=await workspaceSnapshot(workspace,s,i,input.workspace.folderId,ctx);
   request={files:snapshot.files};folder=snapshot.folder;
  }
  // Git Repository: shallow clone of a commit by the exit barrier, with the token of the person who deploys in the vault; turns the same snapshot (the origin is only reference).
  let origin:GitOrigin|null=null,credentialId:string|null=null;
  if(input.git){
   if(input.template||input.files||input.workspace)throw new Refusal(400,'invalid_schema');
   if(!info)throw new Refusal(503,'dependency_unavailable');
   if(!git)throw new Refusal(503,'dependency_unavailable');
   const snapshot=await gitSnapshot(git,s,i,input.git,ctx);
   request={files:snapshot.files};origin=snapshot.origin;credentialId=snapshot.credentialId;
  }
  const source=deploymentSource(request,info,transport),id=randomUUID();
  const aliases=new Set(bound.map(r=>r.alias));
  if(Object.values(source.envRefs).some(alias=>!aliases.has(alias)))throw new Refusal(422,'capability_unsupported',[{field:'env',reason:'unsupported'}]);
  await s.query(`UPDATE aplicacoes.hosted_app_deployments SET state='CANCELLED',updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND state='IN_PROGRESS'`,[...base,row.app_id]);
  await s.query(`INSERT INTO aplicacoes.hosted_app_deployments(tenant_id,workspace_id,app_id,deployment_id,source_kind,template,files,source_bytes,source_digest,runtime,command,env,created_by,env_refs,source_folder_id,source_folder_path,source_git)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14::jsonb,$15,$16,$17::jsonb)`,
   [...base,row.app_id,id,origin?'git':folder?'workspace':source.kind,source.template,JSON.stringify(source.files),source.sourceBytes,source.sourceDigest,source.runtime,JSON.stringify(source.command),JSON.stringify(source.env),principal.subjectId,JSON.stringify(source.envRefs),folder?.id??null,folder?.path??null,origin?JSON.stringify(origin):null]);
  if(origin)await record(s,{principal,operation:'hosted-app.deploy-git',resource:{kind,id:row.app_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId,payload:{deployment:id,url:origin.url,commit:origin.commit,path:origin.path,files:source.files.length,credential:credentialId}});
  await s.query(`UPDATE aplicacoes.hosted_apps SET desired_state='running',compute_state='STARTING',compute_message=NULL,target_deployment_id=$4,generation=generation+1,revision=revision+1,updated_at=clock_timestamp()
    WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3`,[...base,row.app_id,id]);
  await indexHostedApp(s,ws,row.app_id);
 }
 async function begin(operation:string,keyValue:unknown,input:unknown){
  const key=assertIdempotencyKey(keyValue),hash=digest({workspace:ws,kind:principal.subjectKind,input});
  const found=await beginIdempotent<{name:string;id:string}>(s,principal.subjectId,'hosted-app.'+operation,key,hash);
  return {found,finish:(row:AppRow)=>finishIdempotent(s,principal.subjectId,'hosted-app.'+operation,key,hash,{name:row.name,id:row.app_id})};
 }
 return {
  // Minimum projection for activity: uses the same living get/list authorization, without
  // depending on runtime and without confusing Hosted Apps with dashboards.
  async describe(id:string){
   if(!appIdPattern.test(id))return null;
   const row=(await s.query<Pick<AppRow,'app_id'|'name'|'created_by'>>('SELECT app_id,name,created_by FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,id])).rows[0];
   return row&&await canUseApp(row.app_id)?{id:row.app_id,name:row.name,ownerSubjectId:row.created_by}:null;
  },
  async list(){
   const rows=(await s.query<AppRow>('SELECT * FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY name LIMIT 200',base)).rows;
   const items:HostedApp[]=[];
   for(const row of rows){const permissions=await access(row);if(permissions.canUse)items.push(await appView(row,permissions));}
   return {items,host:hostView(info,transport)};
  },
  async get(name:string){const {row,permissions}=await authorize(name);return appView(row,permissions);},
  async resources(name:string){const {row}=await authorize(name,true);return resourcePage(row);},
  async replaceResources(name:string,input:HostedAppResourcesRequest,expected:number,key:unknown){
   await lockHostedApps(s,ws);
   const {row}=await authorize(name,true,true);
   const {found,finish}=await begin('resources',key,{id:row.app_id,expected,input});
   if(found.replay)return resourcePage(row);
   if(row.revision!==expected)throw new Refusal(409,'revision_conflict');
   await writeResources(row,input.items,key);
   await indexHostedApp(s,ws,row.app_id);
   await audit('resources',row.app_id);await finish(row);
   return {...await resourcePage(row),revision:row.revision+1};
  },
  async create(input:HostedAppCreateRequest,key:unknown){
   if(['create','build','spaces'].includes(input.name))throw new Refusal(400,'invalid_schema',[{field:'name',reason:'invalid'}]);
   if(!await policy(ws,'create'))throw new Refusal(403,'forbidden');
   if(!info)throw new Refusal(503,'dependency_unavailable');
   await lockHostedApps(s,ws);
   const {found,finish}=await begin('create',key,input);
   if(found.replay){const {row,permissions}=await authorize(found.replay.name,true);if(row.app_id!==found.replay.id)throw new Refusal(404,'not_found');return appView(row,permissions);}
   const count=(await s.query<{n:number}>('SELECT count(*)::int AS n FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2',base)).rows[0]!.n;
   if(count>=200)throw new Refusal(422,'quota_exceeded');
   const id=randomUUID(),service='app-'+id;
   try{
    await s.query(`INSERT INTO aplicacoes.hosted_apps(tenant_id,workspace_id,app_id,name,description,service_principal_id,created_by,created_by_kind)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...base,id,input.name,input.description??null,service,principal.subjectId,principal.subjectKind]);
   }catch(error){if((error as {code?:string}).code==='23505')throw new Refusal(409,'revision_conflict');throw error;}
   await grantMembership(s,actor,{workspaceId:ws,subjectId:service,subjectKind:'service',groups:[]});
   await publishPolicy(s,actor,{policyId:'owner-hosted-app-'+id,workspaceId:ws,subject:{kind:principal.subjectKind,id:principal.subjectId},resource:{kind,id},operations:manageOps});
   let row=await select(input.name);
   if(input.resources?.length){await writeResources(row,input.resources,key);row=await select(input.name);}
   if(input.template){await queue(row,{template:input.template});row=await select(input.name);}
   await indexHostedApp(s,ws,row.app_id);
   await audit('create',row.app_id);await finish(row);
   return appView(row,{canManage:true,canUse:true});
  },
  async command(name:string,operation:'deploy'|'start'|'stop',expected:number,key:unknown,input?:HostedAppDeploymentRequest){
   await lockHostedApps(s,ws);
   const {row,permissions}=await authorize(name,true,true);
   const {found,finish}=await begin(operation,key,{id:row.app_id,expected,input:input??null});
   if(found.replay)return appView(row,permissions);
   if(expected!==row.revision)throw new Refusal(409,'revision_conflict');
   if(operation!=='stop'&&!info)throw new Refusal(503,'dependency_unavailable');
   if(operation!=='stop')await provisionRoles(row);
   if(operation==='deploy')await queue(row,input!);
   else{
    if(operation==='start'&&!row.target_deployment_id&&!row.active_deployment_id)throw new Refusal(409,'revision_conflict');
    if(operation==='start')for(const resource of await resourceRows(row))requireResourceRuntime(resource.kind,resource.permission);
    await s.query(`UPDATE aplicacoes.hosted_apps SET desired_state=$4,compute_state=$5,compute_message=NULL,generation=generation+1,revision=revision+1,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3`,[...base,row.app_id,operation==='start'?'running':'stopped',operation==='start'?'STARTING':'STOPPING']);
   }
   await indexHostedApp(s,ws,row.app_id);
   await audit(operation,row.app_id);await finish(row);
   return appView(await select(name),permissions);
  },
  async remove(name:string,expected:number){
   await lockHostedApps(s,ws);
   const {row}=await authorize(name,true,true);
   if(expected!==row.revision)throw new Refusal(409,'revision_conflict');
   await expireResources(row,await resourceRows(row));
   await revokeMembership(s,actor,{workspaceId:ws,subjectId:row.service_principal_id});
   await s.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'hosted_app',$3,'user_request')",[...base,row.app_id]);
   await s.query('DELETE FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,row.app_id]);
   await removeHostedAppFromSearch(s,ws,row.app_id);
   await audit('delete',row.app_id);
  },
  async deployments(name:string){const {row,permissions}=await authorize(name);return {items:(await s.query<DeployRow>(
   'SELECT * FROM aplicacoes.hosted_app_deployments WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 ORDER BY created_at DESC,deployment_id DESC LIMIT 50',[...base,row.app_id])).rows.map(d=>deployment(d,name,permissions.canManage))};},
  async logs(name:string){
   const {row}=await authorize(name,true);
   const result=await s.query<{at:Date;stream:HostedAppLogLine['stream'];line:string;deployment_id:string|null}>(
    'SELECT at,stream,line,deployment_id FROM aplicacoes.hosted_app_logs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 ORDER BY seq DESC LIMIT 1000',[...base,row.app_id]);
   return {items:result.rows.reverse().map(r=>({at:when(r.at),stream:r.stream,line:r.line,deploymentId:r.deployment_id}))};
  },
  async opening(name:string,key:unknown){
   if(principal.subjectKind!=='human'||i.delegate||principal.delegatedSubjectId)throw new Refusal(403,'forbidden');
   const {row}=await authorize(name);
   if(row.compute_state!=='ACTIVE'||!row.active_deployment_id||row.desired_state!=='running')throw new Refusal(409,'revision_conflict');
   const {found,finish}=await begin('open',key,{id:row.app_id});
   if(found.replay)throw new Refusal(409,'revision_conflict');
   await audit('open',row.app_id);await finish(row);
   return row;
  },
  // Authorization on behalf of user (OBO). Status for those using the App: what the owner has declared and what ESTA person accepted.
  async userAuthorization(name:string):Promise<HostedAppUserAuthorization>{const {row}=await authorize(name);return userState(row);},
  // The liga/desliga owner and chooses scopes (closed list). Shutting down or taking scope cuts the tokens on time (the API gives them to each call); zooming requires new acceptance.
  async setUserAuthorization(name:string,input:HostedAppUserAuthorizationRequest,expected:number):Promise<HostedAppUserAuthorization>{
   await lockHostedApps(s,ws);
   const {row}=await authorize(name,true,true);
   if(row.revision!==expected)throw new Refusal(409,'revision_conflict');
   const scopes=normalizeUserScopes(input.scopes);
   if(!scopes||input.enabled&&!scopes.length)throw new Refusal(400,'invalid_schema',[{field:'scopes',reason:'invalid'}]);
   const kept=input.enabled?scopes:[];
   await s.query('UPDATE aplicacoes.hosted_apps SET obo_enabled=$4,obo_scopes=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,row.app_id,input.enabled,kept]);
   if(!input.enabled||kept.length<row.obo_scopes.length||row.obo_scopes.some(scope=>!(kept as string[]).includes(scope)))
    await s.query('DELETE FROM aplicacoes.hosted_app_user_tokens WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3',[...base,row.app_id]);
   await record(s,{principal,operation:'hosted-app.user-authorization',resource:{kind,id:row.app_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId,payload:{enabled:input.enabled,scopes:kept}});
   return userState(await select(name));
  },
  // The person accepts exactly the stated scopes today. Only it, in its own human session: never App token, delegation or service account.
  async acceptUserConsent(name:string,input:HostedAppUserConsentRequest):Promise<HostedAppUserAuthorization>{
   humanSelf();
   const {row}=await authorize(name,false,true);
   const asked=normalizeUserScopes(input.scopes),declared=normalizeUserScopes(row.obo_scopes);
   if(!row.obo_enabled||!declared?.length)throw new Refusal(409,'revision_conflict');
   if(!asked||asked.length!==declared.length||asked.some((scope,n)=>scope!==declared[n]))throw new Refusal(409,'revision_conflict');
   await s.query(`INSERT INTO aplicacoes.hosted_app_user_consents(tenant_id,workspace_id,app_id,subject_id,scopes) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(tenant_id,workspace_id,app_id,subject_id) DO UPDATE SET scopes=EXCLUDED.scopes,accepted_at=clock_timestamp()`,[...base,row.app_id,principal.subjectId,declared]);
   await record(s,{principal,operation:'hosted-app.user-consent',resource:{kind,id:row.app_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId,payload:{scopes:declared}});
   return userState(row);
  },
  // Remove deletes the consent and tokens of the person: the API refuses any of them from here.
  async revokeUserConsent(name:string):Promise<HostedAppUserAuthorization>{
   humanSelf();
   const {row}=await authorize(name,false,true);
   await s.query('DELETE FROM aplicacoes.hosted_app_user_consents WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND subject_id=$4',[...base,row.app_id,principal.subjectId]);
   await s.query('DELETE FROM aplicacoes.hosted_app_user_tokens WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND subject_id=$4',[...base,row.app_id,principal.subjectId]);
   await record(s,{principal,operation:'hosted-app.user-consent-revoke',resource:{kind,id:row.app_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,security.policy.versionKey),requestId,payload:{}});
   return userState(row);
  },
  /**
   * * Short token for the App runtime, on behalf of who you are using (null if OBO is turned off or the person has not consented). Never the token from her session.
   * `reuse` is what runtime already has: if nothing has changed (even consent and same configuration) and there is more than 1 minute left, return only the seal.
   */
  async userToken(name:string,id:string,reuse?:{stamp:string;expiresAt:number}):Promise<{stamp:string;token?:string;expiresAt:number}|null>{
   if(principal.subjectKind!=='human'||i.delegate||principal.delegatedSubjectId)return null;
   const {row}=await authorize(name);
   if(row.app_id!==id||!row.obo_enabled)return null;
   const consent=(await s.query<{accepted_at:Date}>('SELECT accepted_at FROM aplicacoes.hosted_app_user_consents WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND subject_id=$4',[...base,row.app_id,principal.subjectId])).rows[0];
   if(!consent)return null;
   const stamp=`${row.revision}:${consent.accepted_at.getTime()}`;
   if(reuse&&reuse.stamp===stamp&&reuse.expiresAt-Date.now()>60_000)return {stamp,expiresAt:reuse.expiresAt};
   const issued=await issueAppUserToken(s,{workspaceId:ws,appId:row.app_id,subjectId:principal.subjectId},Date.parse(principal.sessionExpiresAt));
   return issued?{stamp,token:issued.token,expiresAt:issued.expiresAt}:null;
  },
  async running(name:string,id:string){
   const {row}=await authorize(name);
   if(row.app_id!==id||row.compute_state!=='ACTIVE'||row.desired_state!=='running'||!row.active_deployment_id)throw new Refusal(404,'not_found');
   return row;
  },
 };
}
