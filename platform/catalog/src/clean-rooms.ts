// Clean Rooms across tenants of one installation (CAT-08, slice 1). Track participants, asset registrations, snapshots and audit events.
// RLS (dados/0076) lets active collaborators see other participants, asset metadata and events. Pending invitees see only the room
// and their invitation. Membership is fixed at creation. Only the owning tenant can delete the room or transfer ownership.
// Other tenants manage their own assets and can leave. Source data stays with the asset owner. These routes never read rows.
// Each tenant grants BROWSE, MODIFY CLEAN ROOM, EXECUTE CLEAN ROOM TASK and MANAGE locally. Workspace admins have MANAGE.
import {randomUUID} from 'node:crypto';
import {record} from '@datacube/audit';
import {assertValid,digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {CleanRoom,CleanRoomAsset,CleanRoomAssetPage,CleanRoomAssetRequest,CleanRoomCollaborator,CleanRoomContext,CleanRoomCreateRequest,CleanRoomEventPage,CleanRoomInviteRequest,CleanRoomOwnerRequest,CleanRoomPage,CleanRoomUpdateRequest,CleanRoomApproval,CleanRoomAutoApproval,CleanRoomAutoApprovalPage,CleanRoomAutoApprovalRequest,CleanRoomNotebook,CleanRoomNotebookCreateRequest,CleanRoomNotebookPage,CleanRoomNotebookReview,CleanRoomNotebookReviewPage,CleanRoomNotebookVersion,CleanRoomNotebookVersionPage,CleanRoomNotebookVersionRequest,CleanRoomReviewRequest} from '@datacube/contracts-ts';
import type {TypedValue,CleanRoomRun,CleanRoomRunResult,CleanRoomRunAsset,CleanRoomRunPage,CleanRoomRunRequest,CleanRoomRunOutputPage,CleanRoomRunOutputRows} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {findMemberships,workspaceAdminIdentity} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion,decideAndAudit,operationsFor,publishPolicy} from '@datacube/policy';
import type {PermissionTarget} from '@datacube/policy';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from './idempotency.ts';
import {Denied} from './outcome.ts';
import type {CatalogContext} from './runtime.ts';
import type {TableName} from './tables.ts';
import {outputNamesOf} from './clean-room-outputs.ts';
import type {CleanRoomOutputs} from './clean-room-outputs.ts';

type Context={requestId:string};
interface RoomRow{room_id:string;name:string;owner_tenant_id:string;owner_workspace_id:string;owner_subject_id:string|null;owner_kind:'human'|'service'|null;created_by_tenant_id:string;state:'active'|'deleted';owner_alias:string;creator_alias:string;sealed:boolean;revision:number;created_at:Date;updated_at:Date}
interface CollaboratorRow{room_id:string;tenant_id:string;workspace_id:string;alias:string;role:'creator'|'collaborator';state:'invited'|'active';sharing_identifier:string;created_at:Date;accepted_at:Date|null}
interface AssetRow{room_id:string;asset_id:string;tenant_id:string;workspace_id:string;kind:'table'|'view';alias:string;partitioned:boolean;columns:{name:string;type:string}[];revision:number;created_at:Date;updated_at:Date}
interface SourceRow{catalog_name:string;schema_name:string;table_name:string;partition_column:string|null;partition_value:string|null}
interface NotebookRow{room_id:string;notebook_id:string;name:string;author_tenant_id:string;author_workspace_id:string;author_subject_id:string;current_version:number;revision:number;created_at:Date;updated_at:Date}
interface VersionRow{room_id:string;notebook_id:string;version_no:number;language:'python'|'sql';content:string;content_digest:string;executor_tenant_id:string;executor_workspace_id:string;created_by_tenant_id:string;created_by_workspace_id:string;created_by:string;created_at:Date}
interface ReviewRow{room_id:string;notebook_id:string;version_no:number;tenant_id:string;workspace_id:string;review_no:number;decision:'approve'|'reject';comment:string|null;auto:boolean;created_at:Date}
interface RunRow{run_id:string;room_id:string;notebook_id:string;notebook_name:string;version_no:number;content_digest:string;executor_tenant_id:string;executor_workspace_id:string;executor_subject_id:string;fundacao_run_id:string|null;state:CleanRoomRun['state'];expires_at:Date;created_at:Date;finished_at:Date|null;message:string|null;result_digest:string|null}
interface RunAssetRow{run_id:string;asset_id:string;owner_tenant_id:string;workspace_id:string;alias:string;snapshot_id:string;columns:{name:string;type:string}[];partition_column:string|null;partition_value:string|null}
interface RuleRow{tenant_id:string;workspace_id:string;author_tenant_id:string|null;author_workspace_id:string|null;runner_tenant_id:string;runner_workspace_id:string;created_at:Date}
/** Run the notebook run on the run engine of the tenant executable (adaptator in API: platform/api/src/clean-room-runs.ts). Returns the fundacao.runs run id. */
export interface CleanRoomExecutor{
 launch(s:TenantSession,identity:ResolvedIdentity,job:{runId:string;language:'python'|'sql';content:string;requestId:string}):Promise<string>;
 cancel(s:TenantSession,identity:ResolvedIdentity,fundacaoRunId:string,requestId:string):Promise<void>;
}
export interface CleanRoomsOptions{executor?:CleanRoomExecutor;outputs?:CleanRoomOutputs;now?:()=>Date;policy:{versionKey:Uint8Array};tables:{getTable(session:TenantSession,identity:ResolvedIdentity,name:TableName,context:CatalogContext):Promise<{columns:{name:string;type:string}[]}|Denied>}}
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const maxCleanRoomCollaborators=10;
const maxAssetsPerTenant=100;
/** the reference product: up to 10 versions per notebook and 10 reviews per contributor in each version (rejecting is never blocked by the limit). */
export const maxNotebookVersions=10;
export const maxReviewsPerVersion=10;
const hidden=()=>new Refusal(404,'not_found');
/** The database limits the code to 256 KiB in BYTES and does not accept NUL in text: refuses before, with 400 and the field instead of 500. */
const textRefusal=(fields:Record<string,string|undefined>)=>{
 const bad=Object.entries(fields).filter(([k,v])=>v!==undefined&&(v.includes('\u0000')||(k==='content'&&Buffer.byteLength(v,'utf8')>262144))).map(([field])=>({field,reason:'invalid' as const}));
 if(bad.length)throw new Refusal(400,'invalid_schema',bad);
};
const conflict=(field:string)=>new Refusal(409,'revision_conflict',[{field,reason:'conflict'}]);
// P3: The identifier is a simple hash of the tenant id (without installation secret); the guesswork requires knowing the tenant id. HMAC with installation secret stays for when there is a secret of its own.
const sharingIdentifier=(tenant:string,workspace:string)=>'local:'+digest({tenant,workspace,kind:'clean-room'}).slice(7);
function expectedRevision(value:unknown){
 const match=typeof value==='string'?/^"([1-9][0-9]{0,9})"$/.exec(value):null;
 if(!match)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:value===undefined?'required':'invalid'}]);
 return Number(match[1]);
}
const isUnique=(e:unknown)=>typeof e==='object'&&e!==null&&(e as {code?:string}).code==='23505';

/** Direct Target of Permissions: the clean room visible to the person's tenant. */
export async function cleanRoomPermissionTarget(s:TenantSession,ws:string,id:string):Promise<PermissionTarget|null>{
 if(!ID.test(id))return null;
 const row=(await s.query<{revision:number}>("SELECT r.revision FROM dados.clean_rooms r WHERE r.room_id=$1 AND r.deleted_at IS NULL AND EXISTS(SELECT 1 FROM dados.clean_room_collaborators c WHERE c.room_id=r.room_id AND c.tenant_id=$2 AND c.workspace_id=$3 AND c.state='active')",[id,s.tenantId,ws])).rows[0];
 return row?{id,workspaceId:ws,ownerSubjectId:null,ownerKind:null,resourceKind:'clean_room',revision:String(row.revision),columns:[]}:null;
}

export function createCleanRoomsService(o:CleanRoomsOptions){
 const ws=(i:ResolvedIdentity)=>i.principal.workspaceId;
 /** Participant = (tenant, workspace): two workspaces of the same account never get confused. */
 const isMe=(s:TenantSession,i:ResolvedIdentity,tenant:string,workspace:string)=>tenant===s.tenantId&&workspace===ws(i);
 async function identity(s:TenantSession,i:ResolvedIdentity){
  if(i.delegate||i.principal.tenantId!==s.tenantId)throw new Refusal(403,'forbidden');
  const membership=(await findMemberships(s,i.principal.subjectId,ws(i))).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  if(!membership)throw new Refusal(403,'forbidden');
  return {...i,principal:{...i.principal,groups:membership.groups}};
 }
 async function allowed(s:TenantSession,i:ResolvedIdentity,id:string,operation:string,ctx:Context){
  if(await workspaceAdminIdentity(s,i,ws(i)))return true;
  const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:ws(i),kind:'clean_room',id,version:'current'},operation,purpose:i.principal.purpose},ctx,o.policy);
  return decision.allow&&decision.rowFilterDigest===null;
 }
 async function room(s:TenantSession,id:string,_lock=false){
  if(!ID.test(id))throw hidden();
  // Without FOR UPDATE: the advisory lock per room already serializes the changes, and those who are not owner do not go through the policy of UPDATE (see 404 instead of 403).
  const row=(await s.query<RoomRow>('SELECT * FROM dados.clean_rooms WHERE room_id=$1 AND deleted_at IS NULL',[id])).rows[0];
  if(!row)throw hidden();return row;
 }
 const collaborators=async(s:TenantSession,id:string)=>(await s.query<CollaboratorRow>('SELECT * FROM dados.clean_room_collaborators WHERE room_id=$1 ORDER BY created_at,alias',[id])).rows;
 /** The person's tenant participates and the person can navigate (BROWSE). Without this, 404 equals the nonexistent. */
 async function visible(s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context,lock=false){
  const r=await room(s,id,lock),rows=await collaborators(s,id),mine=rows.find(c=>isMe(s,i,c.tenant_id,c.workspace_id));
  if(!mine||!await allowed(s,i,id,'read',ctx))throw hidden();
  return {r,rows,mine};
 }
 async function active(s:TenantSession,i:ResolvedIdentity,id:string,operation:string,ctx:Context,lock=false){
  const found=await visible(s,i,id,ctx,lock);
  if(found.mine.state!=='active')throw hidden();
  if(!await allowed(s,i,id,operation,ctx))throw new Refusal(403,'forbidden');
  return found;
 }
 async function view(s:TenantSession,i:ResolvedIdentity,r:RoomRow,rows:CollaboratorRow[],ctx:Context):Promise<CleanRoom>{
  const manage=await allowed(s,i,r.room_id,'delete',ctx);
  return assertValid<CleanRoom>('CleanRoom',{id:r.room_id,name:r.name,state:r.state,networkPolicy:'restricted',ownerAlias:r.owner_alias,ownerSubjectId:isMe(s,i,r.owner_tenant_id,r.owner_workspace_id)?r.owner_subject_id:null,creatorAlias:r.creator_alias,
   collaborators:rows.map(c=>collaboratorView(s,i,c)),revision:r.revision,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),
   access:{canBrowse:true,canModify:manage||await allowed(s,i,r.room_id,'write',ctx),canExecute:manage||await allowed(s,i,r.room_id,'execute',ctx),canManage:manage}});
 }
 const collaboratorView=(s:TenantSession,i:ResolvedIdentity,c:CollaboratorRow):CleanRoomCollaborator=>({alias:c.alias,role:c.role,state:c.state,sharingIdentifier:c.sharing_identifier,current:isMe(s,i,c.tenant_id,c.workspace_id),createdAt:c.created_at.toISOString(),acceptedAt:c.accepted_at?.toISOString()??null});
 async function emit(s:TenantSession,i:ResolvedIdentity,id:string,kind:string,target:string|null,ctx:Context,extra:Record<string,string>={}){
  await s.query('INSERT INTO dados.clean_room_events(event_id,room_id,tenant_id,workspace_id,kind,actor_subject_id,target) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),id,s.tenantId,ws(i),kind,i.principal.subjectId,target]);
  await audit(s,i,id,kind,target,ctx,extra);
 }
 async function audit(s:TenantSession,i:ResolvedIdentity,id:string,kind:string,target:string|null,ctx:Context,extra:Record<string,string>={}){
  await record(s,{principal:i.principal,operation:'clean-room.'+kind,resource:{kind:'clean_room',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws(i),o.policy.versionKey),requestId:ctx.requestId,payload:{...(target?{target}:{}),...extra}});
 }
  /** Cancels the affected queued/running runs in the same transaction (see clean_room_cancel_runs, which records the run_canceled event) and audita. The fundacao.runs run of the tenant itself cancels together; that of another tenant to the dispatcher rereading. */
 /** Table output of the cancelled run (or all runs of the deleted room, with zero `runId`): the database marks the request; the executable erases on time when this tenant is, or the retention job. */
 async function discardOutputs(s:TenantSession,i:ResolvedIdentity,roomId:string,runId:string|null,ctx:Context){
  const marked=(await s.query<{run_id:string;executor_tenant_id:string;executor_workspace_id:string}>('SELECT * FROM dados.clean_room_outputs_mark_purge($1::uuid,$2::uuid)',[roomId,runId])).rows;
  if(o.outputs)for(const m of marked)if(isMe(s,i,m.executor_tenant_id,m.executor_workspace_id))await o.outputs.purge(s,m.run_id,ctx.requestId);
 }
 async function cancelRuns(s:TenantSession,i:ResolvedIdentity,id:string,scope:'run'|'tenant'|'asset'|'notebook'|'room',target:string|null,reason:string,ctx:Context){
  const done=(await s.query<{run_id:string;notebook_name:string;version_no:number;fundacao_run_id:string|null;executor_tenant_id:string;executor_workspace_id:string}>('SELECT * FROM dados.clean_room_cancel_runs($1::uuid,$2,$3::uuid,$4,$5)',[id,scope,target,reason,i.principal.subjectId])).rows;
  for(const r of done){
   await audit(s,i,id,'run_canceled',r.notebook_name+'@v'+r.version_no+':'+r.run_id,ctx,{service:'system-clean-room',runId:r.run_id,reason});
   // Result that the run has already recorded (even from another tenant) goes together: function to define only on this run, already cancelled.
   await s.query('SELECT dados.clean_room_discard_result($1::uuid)',[r.run_id]);
   await discardOutputs(s,i,id,r.run_id,ctx);
   if(r.fundacao_run_id&&isMe(s,i,r.executor_tenant_id,r.executor_workspace_id)&&o.executor)await o.executor.cancel(s,i,r.fundacao_run_id,ctx.requestId);
  }
 }
 async function begin(s:TenantSession,i:ResolvedIdentity,operation:string,key:unknown,input:unknown){
  const value=assertIdempotencyKey(key),hash=digest({workspace:ws(i),input});
  const started=await beginIdempotent<{id:string}>(s,i.principal.subjectId,operation,value,hash);
  return {replay:started.replay,finish:(id:string)=>finishIdempotent(s,i.principal.subjectId,operation,value,hash,{id})};
 }
 async function lock(s:TenantSession,id:string){await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['clean-room\n'+id]);}
 async function directoryParty(s:TenantSession,identifier:string,field:string){
  const row=(await s.query<{tenant_id:string;workspace_id:string}>('SELECT tenant_id,workspace_id FROM dados.clean_room_directory_lookup($1)',[identifier])).rows[0];
  if(!row)throw new Refusal(404,'not_found',[{field,reason:'invalid'}]);
  return row;
 }
 /** Other workspaces from the same account that the person can invite: assets and where he is an administrator. The identifier names the pair (tenant, workspace); nothing is read from the directory. */
 async function invitableWorkspaces(s:TenantSession,i:ResolvedIdentity){
  const found=(await s.query<{workspace_id:string;name:string}>("SELECT workspace_id,name FROM fundacao.workspaces WHERE tenant_id=$1 AND state='active' AND workspace_id<>$2 ORDER BY lower(name),workspace_id",[s.tenantId,ws(i)])).rows,items:{workspaceId:string;name:string;sharingIdentifier:string}[]=[];
  for(const w of found)if(await workspaceAdminIdentity(s,i,w.workspace_id))items.push({workspaceId:w.workspace_id,name:w.name,sharingIdentifier:sharingIdentifier(s.tenantId,w.workspace_id)});
  return items;
 }
 async function invite(s:TenantSession,i:ResolvedIdentity,r:RoomRow,rows:CollaboratorRow[],input:CleanRoomInviteRequest,field:string){
  const party=await directoryParty(s,input.sharingIdentifier,field+'.sharingIdentifier').catch(async e=>{
   // Workspace of the same account: does not need to be in the directory (he never opened the screen); is worth the calculated identifier, only for those who manage the target.
   const own=(await invitableWorkspaces(s,i)).find(w=>w.sharingIdentifier===input.sharingIdentifier);
   if(!own)throw e;
   return {tenant_id:s.tenantId,workspace_id:own.workspaceId};
  });
  // Within the same account you only invite workspace where the person is administrator (the directory is not enough).
  if(party.tenant_id===s.tenantId&&party.workspace_id!==ws(i)&&!(await invitableWorkspaces(s,i)).some(w=>w.workspaceId===party.workspace_id))throw new Refusal(404,'not_found',[{field:field+'.sharingIdentifier',reason:'invalid'}]);
  if(rows.some(c=>c.tenant_id===party.tenant_id&&c.workspace_id===party.workspace_id))throw conflict(field+'.sharingIdentifier');
  if(rows.some(c=>c.alias===input.alias))throw conflict(field+'.alias');
  if(rows.length>=maxCleanRoomCollaborators)throw new Refusal(422,'quota_exceeded',[{field,reason:'conflict'}]);
  const row:CollaboratorRow={room_id:r.room_id,tenant_id:party.tenant_id,workspace_id:party.workspace_id,alias:input.alias,role:'collaborator',state:'invited',sharing_identifier:input.sharingIdentifier,created_at:new Date(),accepted_at:null};
  await s.query("INSERT INTO dados.clean_room_collaborators(room_id,tenant_id,workspace_id,alias,role,state,sharing_identifier,invited_by) VALUES($1,$2,$3,$4,'collaborator','invited',$5,$6)",[r.room_id,party.tenant_id,party.workspace_id,input.alias,input.sharingIdentifier,i.principal.subjectId]);
  rows.push(row);
  return row;
 }
 const assetView=(s:TenantSession,i:ResolvedIdentity,a:AssetRow,alias:string,source:SourceRow|null):CleanRoomAsset=>assertValid<CleanRoomAsset>('CleanRoomAsset',{id:a.asset_id,alias:a.alias,kind:a.kind,collaboratorAlias:alias,partitioned:a.partitioned,columns:a.columns,revision:a.revision,
  source:isMe(s,i,a.tenant_id,a.workspace_id)&&source?{catalog:source.catalog_name,schema:source.schema_name,table:source.table_name,partition:source.partition_column===null?null:{column:source.partition_column,value:source.partition_value!}}:null,
  createdAt:a.created_at.toISOString(),updatedAt:a.updated_at.toISOString()});
 async function assetRow(s:TenantSession,roomId:string,assetId:string){
  if(!ID.test(assetId))throw hidden();
  const row=(await s.query<AssetRow>('SELECT * FROM dados.clean_room_assets WHERE room_id=$1 AND asset_id=$2',[roomId,assetId])).rows[0];
  if(!row)throw hidden();return row;
 }
 const sourceRow=async(s:TenantSession,a:AssetRow)=>(await s.query<SourceRow>('SELECT catalog_name,schema_name,table_name,partition_column,partition_value FROM dados.clean_room_asset_sources WHERE room_id=$1 AND asset_id=$2 AND tenant_id=$3 AND workspace_id=$4',[a.room_id,a.asset_id,s.tenantId,a.workspace_id])).rows[0]??null;
 /** Only the tenant owner reads the table, and only the one who has SELECT in it. Returns the columns that the person sees. */
 async function snapshot(s:TenantSession,i:ResolvedIdentity,name:TableName,partition:{column:string;value:string}|undefined,ctx:Context){
  const detail=await o.tables.getTable(s,i,name,{requestId:ctx.requestId});
  if(detail instanceof Denied)throw detail.refusal;
  const columns=detail.columns.map(c=>({name:c.name,type:c.type}));
  if(columns.length===0)throw new Refusal(403,'forbidden');
  if(partition&&!columns.some(c=>c.name===partition.column))throw new Refusal(400,'invalid_schema',[{field:'partition.column',reason:'invalid'}]);
  return columns;
 }
 /** Only the tenant owner of the room deletes, changes the owner or invites. Who is active collaborator but does not owner gets 403. */
 const ownerOnly=(s:TenantSession,i:ResolvedIdentity,r:RoomRow)=>{if(!isMe(s,i,r.owner_tenant_id,r.owner_workspace_id))throw new Refusal(403,'forbidden');};
 /** Revoy (version with validity in the past) the rules of MANAGE of the owner (creation and owner exchanges) and, with everything, all the rules of the clean_room feature in this tenant (delete the room, exit). */
 async function revokeOwnerPolicies(s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context,everything=false,wholeTenant=false){
  const rules=(await s.query<{policy_id:string;workspace_id:string;subject_kind:'human'|'service'|'group';subject_id:string;operations:string[];expires_at:Date|null}>(
   'SELECT DISTINCT ON (policy_id) policy_id,workspace_id,subject_kind,subject_id,operations,expires_at FROM fundacao.policies WHERE tenant_id=$1 AND ($6 OR workspace_id=$7) AND (policy_id LIKE $2 OR ($3 AND resource_kind=$4 AND resource_id=$5)) ORDER BY policy_id,policy_version DESC',[s.tenantId,'owner-clean-room-'+id+'%',everything,'clean_room',id,wholeTenant,ws(i)])).rows;
  for(const rule of rules){
   if(rule.expires_at!==null&&rule.expires_at.getTime()<=Date.now())continue;
   await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:rule.policy_id,workspaceId:rule.workspace_id,subject:{kind:rule.subject_kind,id:rule.subject_id},resource:{kind:'clean_room',id},operations:rule.operations,expiresAt:new Date(Date.now()-1000)});
  }
 }
 const aliasOf=(rows:CollaboratorRow[],tenant:string,workspace:string|null)=>rows.find(c=>c.tenant_id===tenant&&(workspace===null||c.workspace_id===workspace))?.alias??'unknown';

 // Notebooks: Calculated approval. Approved only when all active collaborators, apart from the author, approved the exact version; any current rejection leaves it rejected.
 const notebookRow=async(s:TenantSession,roomId:string,id:string)=>{
  if(!ID.test(id))throw hidden();
  const row=(await s.query<NotebookRow>('SELECT * FROM dados.clean_room_notebooks WHERE room_id=$1 AND notebook_id=$2',[roomId,id])).rows[0];
  if(!row)throw hidden();return row;
 };
 const versionRow=async(s:TenantSession,roomId:string,id:string,no:number)=>{
  const row=(await s.query<VersionRow>('SELECT * FROM dados.clean_room_notebook_versions WHERE room_id=$1 AND notebook_id=$2 AND version_no=$3',[roomId,id,no])).rows[0];
  if(!row)throw hidden();return row;
 };
 const reviewRows=async(s:TenantSession,roomId:string,id:string)=>(await s.query<ReviewRow>('SELECT * FROM dados.clean_room_notebook_reviews WHERE room_id=$1 AND notebook_id=$2 ORDER BY version_no,created_at,tenant_id,review_no',[roomId,id])).rows;
 const activeByAlias=(rows:CollaboratorRow[],alias:string,field:string)=>{
  const found=rows.find(c=>c.alias===alias&&c.state==='active');
  if(!found)throw new Refusal(404,'not_found',[{field,reason:'invalid'}]);
  return found;
 };
 function approvalOf(rows:CollaboratorRow[],nb:NotebookRow,v:VersionRow,reviews:ReviewRow[]):CleanRoomApproval{
  const key=(tenant:string,workspace:string)=>tenant+'\u0000'+workspace,latest=new Map<string,ReviewRow>();
  for(const r of reviews)if((latest.get(key(r.tenant_id,r.workspace_id))?.review_no??0)<r.review_no)latest.set(key(r.tenant_id,r.workspace_id),r);
  const members=rows.filter(c=>c.state==='active'),required=members.filter(c=>!(c.tenant_id===nb.author_tenant_id&&c.workspace_id===nb.author_workspace_id));
  const rejected=members.filter(c=>latest.get(key(c.tenant_id,c.workspace_id))?.decision==='reject'),approved=required.filter(c=>latest.get(key(c.tenant_id,c.workspace_id))?.decision==='approve'),pending=required.filter(c=>!latest.has(key(c.tenant_id,c.workspace_id)));
  const executorActive=members.some(c=>c.tenant_id===v.executor_tenant_id&&c.workspace_id===v.executor_workspace_id);
  const state=rejected.length>0?'rejected':!executorActive?'blocked':approved.length===required.length?'approved':'pending';
  return {state,required:required.map(c=>c.alias),approved:approved.map(c=>c.alias),rejected:rejected.map(c=>c.alias),pending:pending.map(c=>c.alias)};
 }
 const reviewView=(rows:CollaboratorRow[],r:ReviewRow):CleanRoomNotebookReview=>({versionNo:r.version_no,collaboratorAlias:aliasOf(rows,r.tenant_id,r.workspace_id),reviewNo:r.review_no,decision:r.decision,comment:r.comment,auto:r.auto,createdAt:r.created_at.toISOString()});
 const versionView=(rows:CollaboratorRow[],nb:NotebookRow,v:VersionRow,reviews:ReviewRow[]):CleanRoomNotebookVersion=>assertValid<CleanRoomNotebookVersion>('CleanRoomNotebookVersion',{versionNo:v.version_no,language:v.language,content:v.content,digest:v.content_digest,executorAlias:aliasOf(rows,v.executor_tenant_id,v.executor_workspace_id),createdByAlias:aliasOf(rows,v.created_by_tenant_id,v.created_by_workspace_id),createdAt:v.created_at.toISOString(),
  current:v.version_no===nb.current_version,approval:approvalOf(rows,nb,v,reviews),reviews:reviews.map(r=>reviewView(rows,r))});
 async function notebookView(s:TenantSession,rows:CollaboratorRow[],nb:NotebookRow):Promise<CleanRoomNotebook>{
  const v=await versionRow(s,nb.room_id,nb.notebook_id,nb.current_version),reviews=(await reviewRows(s,nb.room_id,nb.notebook_id)).filter(r=>r.version_no===v.version_no);
  return assertValid<CleanRoomNotebook>('CleanRoomNotebook',{id:nb.notebook_id,name:nb.name,authorAlias:aliasOf(rows,nb.author_tenant_id,nb.author_workspace_id),currentVersion:nb.current_version,revision:nb.revision,createdAt:nb.created_at.toISOString(),updatedAt:nb.updated_at.toISOString(),version:versionView(rows,nb,v,reviews)});
 }
 const ruleView=(rows:CollaboratorRow[],r:RuleRow):CleanRoomAutoApproval=>assertValid<CleanRoomAutoApproval>('CleanRoomAutoApproval',{authorAlias:r.author_tenant_id===null?null:aliasOf(rows,r.author_tenant_id,r.author_workspace_id),runnerAlias:aliasOf(rows,r.runner_tenant_id,r.runner_workspace_id),createdAt:r.created_at.toISOString()});
 async function insertVersion(s:TenantSession,i:ResolvedIdentity,roomId:string,notebookId:string,no:number,language:string,content:string,executor:{tenant_id:string;workspace_id:string}){
  await s.query('INSERT INTO dados.clean_room_notebook_versions(room_id,notebook_id,version_no,language,content,content_digest,executor_tenant_id,executor_workspace_id,created_by_tenant_id,created_by_workspace_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[roomId,notebookId,no,language,content,digest({language,content}),executor.tenant_id,executor.workspace_id,s.tenantId,ws(i),i.principal.subjectId]);
 }
 const runAssetView=(rows:CollaboratorRow[],a:RunAssetRow):CleanRoomRunAsset=>({alias:a.alias,collaboratorAlias:aliasOf(rows,a.owner_tenant_id,a.workspace_id),snapshotId:a.snapshot_id,columns:a.columns,partition:a.partition_column===null?null:{column:a.partition_column,value:a.partition_value!}});
 /** The fixed assets only go to the tenant executor; the other employees see the run without them. */
 const runView=(s:TenantSession,i:ResolvedIdentity,rows:CollaboratorRow[],r:RunRow,assets:RunAssetRow[]):CleanRoomRun=>assertValid<CleanRoomRun>('CleanRoomRun',{id:r.run_id,notebookId:r.notebook_id,notebookName:r.notebook_name,versionNo:r.version_no,digest:r.content_digest,executorAlias:aliasOf(rows,r.executor_tenant_id,r.executor_workspace_id),service:'system-clean-room',state:r.state,outputReaders:'executor_and_owner',
  expiresAt:r.expires_at.toISOString(),createdAt:r.created_at.toISOString(),finishedAt:r.finished_at?.toISOString()??null,message:r.message,resultDigest:isMe(s,i,r.executor_tenant_id,r.executor_workspace_id)?r.result_digest:null,assets:isMe(s,i,r.executor_tenant_id,r.executor_workspace_id)?assets.filter(a=>a.run_id===r.run_id).map(a=>runAssetView(rows,a)):null});
 const runAssets=async(s:TenantSession,roomId:string)=>(await s.query<RunAssetRow>('SELECT run_id,asset_id,owner_tenant_id,workspace_id,alias,snapshot_id,columns,partition_column,partition_value FROM dados.clean_room_run_assets WHERE room_id=$1 ORDER BY owner_tenant_id,workspace_id,alias',[roomId])).rows;
 async function runRow(s:TenantSession,roomId:string,runId:string){
  if(!ID.test(runId))throw hidden();
  const row=(await s.query<RunRow>('SELECT * FROM dados.clean_room_runs WHERE room_id=$1 AND run_id=$2',[roomId,runId])).rows[0];
  if(!row)throw hidden();return row;
 }
 /**
  * * Who reads the output of the run (suit 3c; doc output-tables: "the owner of the clean room have permission to read and manage the output table by default"): the person who executed (tenant and run person)
  * and the room's ATUAL owner (tenant owner, with MANAGE), this by function to define the database. Run completed, within validity and with the output not yet checked to delete; the others receive 404.
  */
 async function outputAccess(s:TenantSession,i:ResolvedIdentity,id:string,runId:string,ctx:Context):Promise<{r:RunRow;via:'executor'|'owner';now:Date}>{
  const {r:roomRow,mine}=await visible(s,i,id,ctx);
  if(mine.state!=='active'||roomRow.state!=='active')throw hidden();
  const r=await runRow(s,id,runId),now=(o.now??(()=>new Date()))();
  if(r.state!=='succeeded'||r.expires_at.getTime()<=now.getTime())throw hidden();
  if(isMe(s,i,r.executor_tenant_id,r.executor_workspace_id)&&r.executor_subject_id===i.principal.subjectId)return {r,via:'executor',now};
  if(isMe(s,i,roomRow.owner_tenant_id,roomRow.owner_workspace_id)&&await allowed(s,i,id,'delete',ctx))return {r,via:'owner',now};
  throw hidden();
 }
 return {
  /** The public identifier of this tenant; the first use registers it in the directory so that others can invite it. */
  async context(s:TenantSession,original:ResolvedIdentity):Promise<CleanRoomContext>{
   await identity(s,original);
   const identifier=sharingIdentifier(s.tenantId,ws(original));
   await s.query('INSERT INTO dados.clean_room_directory(sharing_identifier,tenant_id,workspace_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[identifier,s.tenantId,ws(original)]);
   return assertValid<CleanRoomContext>('CleanRoomContext',{sharingIdentifier:identifier,workspaces:await invitableWorkspaces(s,original)});
  },
  async list(s:TenantSession,original:ResolvedIdentity,ctx:Context):Promise<CleanRoomPage>{
   const i=await identity(s,original),items:CleanRoom[]=[];
   for(const r of (await s.query<RoomRow>('SELECT * FROM dados.clean_rooms WHERE deleted_at IS NULL ORDER BY lower(name) LIMIT 1000')).rows){
    const rows=await collaborators(s,r.room_id);
    if(rows.some(c=>isMe(s,i,c.tenant_id,c.workspace_id))&&await allowed(s,i,r.room_id,'read',ctx))items.push(await view(s,i,r,rows,ctx));
   }
   return assertValid<CleanRoomPage>('CleanRoomPage',{items});
  },
  async get(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context){
   const i=await identity(s,original),{r,rows}=await visible(s,i,id,ctx);return view(s,i,r,rows,ctx);
  },
  async create(s:TenantSession,original:ResolvedIdentity,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomCreateRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original),input=body as CleanRoomCreateRequest,alias=input.alias??'creator',invites=input.collaborators??[];
   const started=await begin(s,i,'clean-room.create',idempotency,input);
   if(started.replay){const {r,rows}=await visible(s,i,started.replay.id,ctx);return view(s,i,r,rows,ctx);}
   const mine=sharingIdentifier(s.tenantId,ws(i));
   await s.query('INSERT INTO dados.clean_room_directory(sharing_identifier,tenant_id,workspace_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[mine,s.tenantId,ws(i)]);
   const id=randomUUID(),p=i.principal;
   try{
    await s.query("INSERT INTO dados.clean_rooms(room_id,name,owner_tenant_id,owner_workspace_id,owner_subject_id,owner_kind,created_by_tenant_id,created_by,owner_alias,creator_alias) VALUES($1,$2,$3,$7,$4,$5,$3,$4,$6,$6)",[id,input.name,s.tenantId,p.subjectId,p.subjectKind,alias,ws(i)]);
   }catch(e){if(isUnique(e))throw conflict('name');throw e;}
   await s.query("INSERT INTO dados.clean_room_collaborators(room_id,tenant_id,workspace_id,alias,role,state,sharing_identifier,invited_by,accepted_by,accepted_at) VALUES($1,$2,$3,$4,'creator','active',$5,$6,$6,clock_timestamp())",[id,s.tenantId,ws(i),alias,mine,p.subjectId]);
   await publishPolicy(s,{actor:p,requestId:ctx.requestId},{policyId:'owner-clean-room-'+id,workspaceId:ws(i),subject:{kind:p.subjectKind,id:p.subjectId},resource:{kind:'clean_room',id},operations:operationsFor('clean_room','MANAGE')});
   await emit(s,i,id,'room_created',input.name,ctx);
   const r=await room(s,id),rows=await collaborators(s,id);
   for(const [n,invitation] of invites.entries()){
    await invite(s,i,r,rows,invitation,'collaborators.'+n);
    await emit(s,i,id,'collaborator_invited',invitation.alias,ctx);
   }
   // Collaborators are fixed after creation (the reference product): the room is sealed and RLS no longer accepts new line.
   await s.query('UPDATE dados.clean_rooms SET sealed=true WHERE room_id=$1',[id]);
   await started.finish(id);
   const current=await room(s,id);
   return view(s,i,current,await collaborators(s,id),ctx);
  },
  async update(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match);
   if(!isValid('CleanRoomUpdateRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original),input=body as CleanRoomUpdateRequest;
   await lock(s,id);
   const {r,rows}=await active(s,i,id,'delete',ctx,true);
   ownerOnly(s,i,r);
   const started=await begin(s,i,'clean-room.update',idempotency,{id,expected,input});
   if(r.revision!==expected&&!started.replay)throw conflict('if-match');
   // The name is definitive: only the same name is accepted, without effect.
   if(input.name!==r.name)throw new Refusal(409,'revision_conflict',[{field:'name',reason:'denied'}]);
   if(!started.replay)await started.finish(id);
   return view(s,i,r,rows,ctx);
  },
  async remove(s:TenantSession,original:ResolvedIdentity,id:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.delete',idempotency,{id,expected});if(started.replay)return;
   const {r}=await active(s,i,id,'delete',ctx,true);
   ownerOnly(s,i,r);
   if(r.revision!==expected)throw conflict('if-match');
   await emit(s,i,id,'room_deleted',r.name,ctx);
   await s.query("UPDATE dados.clean_rooms SET state='deleted',deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE room_id=$1",[id]);
   await cancelRuns(s,i,id,'room',null,'room_deleted',ctx);
   await discardOutputs(s,i,id,null,ctx);
   // Deleted room: add the permission of the owner and leave active (the origins go together, in cascade) and collaborators. Events and audit stay.
   await revokeOwnerPolicies(s,i,id,ctx,true,true);
   await s.query('DELETE FROM dados.clean_room_notebooks WHERE room_id=$1',[id]);
   await s.query('DELETE FROM dados.clean_room_auto_approvals WHERE room_id=$1',[id]);
   await s.query('DELETE FROM dados.clean_room_assets WHERE room_id=$1',[id]);
   await s.query('DELETE FROM dados.clean_room_collaborators WHERE room_id=$1',[id]);
   await started.finish(id);
  },
  /** Collaborators are fixed after creation (as in reference): inviting in an existing room answers 409. Guests enter only the POST of creation. */
  async invite(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,_idempotency:unknown,ctx:Context):Promise<CleanRoomCollaborator>{
   if(!isValid('CleanRoomInviteRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original);
   const {r}=await active(s,i,id,'delete',ctx);
   ownerOnly(s,i,r);
   throw new Refusal(409,'revision_conflict',[{field:'collaborators',reason:'denied'}]);
  },
  /** The guest refuses the invitation; the active contributor leaves. In both the tenant leaves the room on time, with his assets deleted. The owner does not leave: deletes the room or passes the owner. */
  async leave(s:TenantSession,original:ResolvedIdentity,id:string,idempotency:unknown,ctx:Context){
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.leave',idempotency,{id});if(started.replay)return;
   const {r,mine}=await visible(s,i,id,ctx);
   if(!await allowed(s,i,id,'delete',ctx))throw new Refusal(403,'forbidden');
   if(isMe(s,i,r.owner_tenant_id,r.owner_workspace_id))throw new Refusal(409,'revision_conflict',[{field:'owner',reason:'conflict'}]);
   if(mine.state==='active'){
    // Who leaves takes what is theirs: assets, notebooks that you wrote, the revisions themselves and rules. Runs are cancelled after erasing (each scope is only worth after action).
    await s.query('DELETE FROM dados.clean_room_notebook_reviews WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)]);
    await s.query('DELETE FROM dados.clean_room_auto_approvals WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)]);
    const gone=(await s.query<{notebook_id:string}>('DELETE FROM dados.clean_room_notebooks WHERE room_id=$1 AND author_tenant_id=$2 AND author_workspace_id=$3 RETURNING notebook_id',[id,s.tenantId,ws(i)])).rows;
    for(const n of gone)await cancelRuns(s,i,id,'notebook',n.notebook_id,'notebook_removed',ctx);
    await s.query('DELETE FROM dados.clean_room_assets WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)]);
    await cancelRuns(s,i,id,'tenant',null,'collaborator_left',ctx);
   }
   await emit(s,i,id,mine.state==='active'?'collaborator_left':'collaborator_declined',mine.alias,ctx);
   await s.query('SELECT dados.clean_room_touch($1::uuid)',[id]);
   await revokeOwnerPolicies(s,i,id,ctx,true);
   await s.query('DELETE FROM dados.clean_room_collaborators WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)]);
   await started.finish(id);
  },
  async accept(s:TenantSession,original:ResolvedIdentity,id:string,idempotency:unknown,ctx:Context){
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.accept',idempotency,{id});
   const {mine}=await visible(s,i,id,ctx);
   if(!await allowed(s,i,id,'delete',ctx))throw new Refusal(403,'forbidden');
   if(!started.replay){
    if(mine.state==='active')throw conflict('state');
    await s.query("UPDATE dados.clean_room_collaborators SET state='active',accepted_by=$4,accepted_at=clock_timestamp() WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3",[id,s.tenantId,ws(i),i.principal.subjectId]);
    await s.query('SELECT dados.clean_room_touch($1::uuid)',[id]);
    await emit(s,i,id,'collaborator_accepted',mine.alias,ctx);await started.finish(id);
   }
   return view(s,i,await room(s,id),await collaborators(s,id),ctx);
  },
  async setOwner(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match);
   if(!isValid('CleanRoomOwnerRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original),input=body as CleanRoomOwnerRequest;
   await lock(s,id);
   const started=await begin(s,i,'clean-room.owner',idempotency,{id,expected,input});
   const {r,rows}=await active(s,i,id,'delete',ctx,true);
   ownerOnly(s,i,r);
   if(started.replay)return view(s,i,r,rows,ctx);
   if(r.revision!==expected)throw conflict('if-match');
   const target=rows.find(c=>c.alias===input.ownerAlias);
   if(!target||target.state!=='active')throw new Refusal(404,'not_found',[{field:'ownerAlias',reason:'invalid'}]);
   let subject:string|null=null,kind:'human'|'service'|null=null;
   if(input.ownerSubjectId!==undefined){
    if(!isMe(s,i,target.tenant_id,target.workspace_id))throw new Refusal(400,'invalid_schema',[{field:'ownerSubjectId',reason:'invalid'}]);
    const membership=(await findMemberships(s,input.ownerSubjectId,ws(i))).find(m=>m.state==='active');
    if(!membership)throw new Refusal(404,'not_found',[{field:'ownerSubjectId',reason:'invalid'}]);
    subject=input.ownerSubjectId;kind=membership.subjectKind;
   }
   // The previous owner loses the MANAGE from owner; the new (the same tenant) wins his.
   await revokeOwnerPolicies(s,i,id,ctx);
   if(subject!==null&&kind!==null){
    await publishPolicy(s,{actor:i.principal,requestId:ctx.requestId},{policyId:'owner-clean-room-'+id+'-'+subject,workspaceId:ws(i),subject:{kind,id:subject},resource:{kind:'clean_room',id},operations:operationsFor('clean_room','MANAGE')});
   }
   await s.query('UPDATE dados.clean_rooms SET owner_tenant_id=$2,owner_workspace_id=$6,owner_subject_id=$3,owner_kind=$4,owner_alias=$5,revision=revision+1,updated_at=clock_timestamp() WHERE room_id=$1',[id,target.tenant_id,subject,kind,target.alias,target.workspace_id]);
   await emit(s,i,id,'owner_changed',input.ownerAlias,ctx);await started.finish(id);
   return view(s,i,await room(s,id),await collaborators(s,id),ctx);
  },
  async assets(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context):Promise<CleanRoomAssetPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const list=(await s.query<AssetRow>('SELECT * FROM dados.clean_room_assets WHERE room_id=$1 ORDER BY lower(alias),asset_id',[id])).rows,items:CleanRoomAsset[]=[];
   for(const a of list)items.push(assetView(s,i,a,aliasOf(rows,a.tenant_id,a.workspace_id),isMe(s,i,a.tenant_id,a.workspace_id)?await sourceRow(s,a):null));
   return assertValid<CleanRoomAssetPage>('CleanRoomAssetPage',{items});
  },
  async addAsset(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomAssetRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original),input=body as CleanRoomAssetRequest;
   await lock(s,id);
   const started=await begin(s,i,'clean-room.asset.add',idempotency,{id,input});
   const {rows}=await active(s,i,id,'write',ctx);
   if(started.replay){const a=await assetRow(s,id,started.replay.id);return assetView(s,i,a,aliasOf(rows,a.tenant_id,a.workspace_id),await sourceRow(s,a));}
   if(input.kind!=='table')throw new Refusal(400,'invalid_schema',[{field:'kind',reason:'unsupported'}]);
   const alias=input.alias??input.table.toLowerCase().replace(/[^a-z0-9_]/g,'_').replace(/^[^a-z]+/,'a$&').slice(0,63);
   if(!/^[a-z][a-z0-9_]{0,62}$/.test(alias))throw new Refusal(400,'invalid_schema',[{field:'alias',reason:'invalid'}]);
   if((await s.query<{n:number}>('SELECT count(*)::int AS n FROM dados.clean_room_assets WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)])).rows[0]!.n>=maxAssetsPerTenant)throw new Refusal(422,'quota_exceeded');
   const columns=await snapshot(s,i,{catalog:input.catalog,schema:input.schema,table:input.table},input.partition,ctx),assetId=randomUUID();
   try{
    await s.query("INSERT INTO dados.clean_room_assets(room_id,asset_id,tenant_id,workspace_id,kind,alias,partitioned,columns,created_by) VALUES($1,$2,$3,$4,'table',$5,$6,$7::jsonb,$8)",[id,assetId,s.tenantId,ws(i),alias,input.partition!==undefined,JSON.stringify(columns),i.principal.subjectId]);
   }catch(e){if(isUnique(e))throw conflict('alias');throw e;}
   await s.query('INSERT INTO dados.clean_room_asset_sources(room_id,asset_id,tenant_id,workspace_id,catalog_name,schema_name,table_name,partition_column,partition_value) VALUES($1,$2,$3,$9,$4,$5,$6,$7,$8)',[id,assetId,s.tenantId,input.catalog,input.schema,input.table,input.partition?.column??null,input.partition?.value??null,ws(i)]);
   await emit(s,i,id,'asset_added',alias,ctx);await started.finish(assetId);
   const a=await assetRow(s,id,assetId);return assetView(s,i,a,aliasOf(rows,s.tenantId,ws(i)),await sourceRow(s,a));
  },
  async refreshAsset(s:TenantSession,original:ResolvedIdentity,id:string,assetId:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.asset.refresh',idempotency,{id,assetId,expected});
   const {rows}=await active(s,i,id,'write',ctx),a=await assetRow(s,id,assetId);
   if(!isMe(s,i,a.tenant_id,a.workspace_id))throw hidden();
   const source=await sourceRow(s,a);if(!source)throw hidden();
   if(started.replay)return assetView(s,i,a,aliasOf(rows,s.tenantId,ws(i)),source);
   if(a.revision!==expected)throw conflict('if-match');
   const columns=await snapshot(s,i,{catalog:source.catalog_name,schema:source.schema_name,table:source.table_name},source.partition_column===null?undefined:{column:source.partition_column,value:source.partition_value!},ctx);
   await s.query('UPDATE dados.clean_room_assets SET columns=$3::jsonb,revision=revision+1,updated_at=clock_timestamp() WHERE room_id=$1 AND asset_id=$2',[id,assetId,JSON.stringify(columns)]);
   await emit(s,i,id,'asset_revised',a.alias,ctx);await started.finish(assetId);
   return assetView(s,i,await assetRow(s,id,assetId),aliasOf(rows,s.tenantId,ws(i)),source);
  },
  async removeAsset(s:TenantSession,original:ResolvedIdentity,id:string,assetId:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.asset.remove',idempotency,{id,assetId,expected});if(started.replay)return;
   await active(s,i,id,'write',ctx);
   const a=await assetRow(s,id,assetId);
   if(!isMe(s,i,a.tenant_id,a.workspace_id))throw hidden();
   if(a.revision!==expected)throw conflict('if-match');
   await s.query('DELETE FROM dados.clean_room_assets WHERE room_id=$1 AND asset_id=$2',[id,assetId]);
   await cancelRuns(s,i,id,'asset',assetId,'asset_removed',ctx);
   await emit(s,i,id,'asset_removed',a.alias,ctx);await started.finish(assetId);
  },
  async events(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context):Promise<CleanRoomEventPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const list=(await s.query<{event_id:string;tenant_id:string;workspace_id:string|null;kind:string;actor_subject_id:string|null;target:string|null;occurred_at:Date}>('SELECT * FROM dados.clean_room_events WHERE room_id=$1 ORDER BY occurred_at,event_id LIMIT 1000',[id])).rows;
   return assertValid<CleanRoomEventPage>('CleanRoomEventPage',{items:list.map(e=>({id:e.event_id,kind:e.kind as never,actorAlias:aliasOf(rows,e.tenant_id,e.workspace_id),actorSubjectId:e.tenant_id===s.tenantId&&e.workspace_id===ws(i)?e.actor_subject_id:null,target:e.target,occurredAt:e.occurred_at.toISOString()}))});
  },

  // ---- Slice 2: notebooks, versions, single executable and approval of all (nothing runs here) ----
  async notebooks(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context):Promise<CleanRoomNotebookPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const list=(await s.query<NotebookRow>('SELECT * FROM dados.clean_room_notebooks WHERE room_id=$1 ORDER BY lower(name)',[id])).rows;
   const versions=(await s.query<VersionRow>('SELECT v.* FROM dados.clean_room_notebook_versions v JOIN dados.clean_room_notebooks n ON n.room_id=v.room_id AND n.notebook_id=v.notebook_id AND n.current_version=v.version_no WHERE v.room_id=$1',[id])).rows;
   const reviews=(await s.query<ReviewRow>('SELECT * FROM dados.clean_room_notebook_reviews WHERE room_id=$1',[id])).rows;
   return assertValid<CleanRoomNotebookPage>('CleanRoomNotebookPage',{items:list.map(n=>{
    const v=versions.find(x=>x.notebook_id===n.notebook_id)!;
    return {id:n.notebook_id,name:n.name,authorAlias:aliasOf(rows,n.author_tenant_id,n.author_workspace_id),currentVersion:n.current_version,revision:n.revision,executorAlias:aliasOf(rows,v.executor_tenant_id,v.executor_workspace_id),language:v.language,digest:v.content_digest,
     approval:approvalOf(rows,n,v,reviews.filter(r=>r.notebook_id===n.notebook_id&&r.version_no===n.current_version)),createdAt:n.created_at.toISOString(),updatedAt:n.updated_at.toISOString()};
   })});
  },
  async notebook(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,ctx:Context){
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   return notebookView(s,rows,await notebookRow(s,id,notebookId));
  },
  async createNotebook(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomNotebookCreateRequest',body))throw new Refusal(400,'invalid_schema');
   const input=body as CleanRoomNotebookCreateRequest;textRefusal({name:input.name,content:input.content});
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.notebook.add',idempotency,{id,input});
   const {rows}=await active(s,i,id,'write',ctx);
   if(started.replay)return notebookView(s,rows,await notebookRow(s,id,started.replay.id));
   const executor=activeByAlias(rows,input.executorAlias,'executorAlias');
   const notebookId=randomUUID();
   try{
    await s.query('INSERT INTO dados.clean_room_notebooks(room_id,notebook_id,name,author_tenant_id,author_workspace_id,author_subject_id) VALUES($1,$2,$3,$4,$6,$5)',[id,notebookId,input.name,s.tenantId,i.principal.subjectId,ws(i)]);
   }catch(e){if(isUnique(e))throw conflict('name');throw e;}
   await insertVersion(s,i,id,notebookId,1,input.language,input.content,executor);
   await s.query('SELECT dados.clean_room_apply_auto_approvals($1::uuid,$2::uuid,1)',[id,notebookId]);
   await emit(s,i,id,'notebook_added',input.name,ctx);await started.finish(notebookId);
   return notebookView(s,rows,await notebookRow(s,id,notebookId));
  },
  /** Editing the content or exchanging the executable creates another version; revisions of the previous one are not valid (each version has its own). */
  async createVersion(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,body:unknown,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match);
   if(!isValid('CleanRoomNotebookVersionRequest',body))throw new Refusal(400,'invalid_schema');
   const input=body as CleanRoomNotebookVersionRequest;textRefusal({content:input.content});
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.notebook.version',idempotency,{id,notebookId,expected,input});
   const {rows}=await active(s,i,id,'write',ctx),nb=await notebookRow(s,id,notebookId);
   if(!isMe(s,i,nb.author_tenant_id,nb.author_workspace_id))throw new Refusal(403,'forbidden');
   if(started.replay)return notebookView(s,rows,nb);
   if(nb.revision!==expected)throw conflict('if-match');
   const current=await versionRow(s,id,notebookId,nb.current_version);
   const executor=input.executorAlias===undefined?rows.find(c=>c.tenant_id===current.executor_tenant_id&&c.workspace_id===current.executor_workspace_id&&c.state==='active'):activeByAlias(rows,input.executorAlias,'executorAlias');
   if(!executor)throw new Refusal(409,'revision_conflict',[{field:'executorAlias',reason:'conflict'}]);
   const language=input.language??current.language,content=input.content??current.content;
   if(digest({language,content})===current.content_digest&&executor.tenant_id===current.executor_tenant_id&&executor.workspace_id===current.executor_workspace_id)throw conflict('content');
   if(nb.current_version>=maxNotebookVersions)throw new Refusal(422,'quota_exceeded',[{field:'versions',reason:'conflict'}]);
   const next=nb.current_version+1;
   await insertVersion(s,i,id,notebookId,next,language,content,executor);
   await s.query('UPDATE dados.clean_room_notebooks SET current_version=$3,revision=revision+1,updated_at=clock_timestamp() WHERE room_id=$1 AND notebook_id=$2',[id,notebookId,next]);
   await s.query('SELECT dados.clean_room_apply_auto_approvals($1::uuid,$2::uuid,$3::int)',[id,notebookId,next]);
   await emit(s,i,id,'version_created',nb.name+'@v'+next,ctx);await started.finish(notebookId);
   return notebookView(s,rows,await notebookRow(s,id,notebookId));
  },
  async versions(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,ctx:Context):Promise<CleanRoomNotebookVersionPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const nb=await notebookRow(s,id,notebookId);
   const vs=(await s.query<VersionRow>('SELECT * FROM dados.clean_room_notebook_versions WHERE room_id=$1 AND notebook_id=$2 ORDER BY version_no DESC',[id,notebookId])).rows,reviews=await reviewRows(s,id,notebookId);
   return assertValid<CleanRoomNotebookVersionPage>('CleanRoomNotebookVersionPage',{items:vs.map(v=>versionView(rows,nb,v,reviews.filter(r=>r.version_no===v.version_no)))});
  },
  async version(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,versionNo:number,ctx:Context){
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const nb=await notebookRow(s,id,notebookId),v=await versionRow(s,id,notebookId,versionNo);
   return versionView(rows,nb,v,(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===versionNo));
  },
  async reviews(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,versionNo:number,ctx:Context):Promise<CleanRoomNotebookReviewPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   await notebookRow(s,id,notebookId);await versionRow(s,id,notebookId,versionNo);
   return assertValid<CleanRoomNotebookReviewPage>('CleanRoomNotebookReviewPage',{items:(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===versionNo).map(r=>reviewView(rows,r))});
  },
  /** Approving or rejecting the current version (MODIFY CLEAN ROOM). Only the latest version is revised. */
  async review(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,versionNo:number,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomReviewRequest',body))throw new Refusal(400,'invalid_schema');
   const input=body as CleanRoomReviewRequest;textRefusal({comment:input.comment});
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.notebook.review',idempotency,{id,notebookId,versionNo,input});
   const {rows}=await active(s,i,id,'write',ctx),nb=await notebookRow(s,id,notebookId),v=await versionRow(s,id,notebookId,versionNo);
   if(started.replay)return versionView(rows,nb,v,(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===versionNo));
   if(versionNo!==nb.current_version)throw conflict('versionNo');
   const mineRows=(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===versionNo&&isMe(s,i,r.tenant_id,r.workspace_id));
   if(input.decision==='approve'&&mineRows.filter(r=>!r.auto).length>=maxReviewsPerVersion)throw new Refusal(422,'quota_exceeded',[{field:'reviews',reason:'conflict'}]);
   const reviewNo=mineRows.reduce((n,r)=>Math.max(n,r.review_no),0)+1;
   await s.query('INSERT INTO dados.clean_room_notebook_reviews(room_id,notebook_id,version_no,tenant_id,workspace_id,review_no,decision,comment,subject_id) VALUES($1,$2,$3,$4,$9,$5,$6,$7,$8)',[id,notebookId,versionNo,s.tenantId,reviewNo,input.decision,input.comment??null,i.principal.subjectId,ws(i)]);
   await emit(s,i,id,'review_submitted',nb.name+'@v'+versionNo+':'+input.decision,ctx);await started.finish(notebookId);
   return versionView(rows,nb,v,(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===versionNo));
  },
  /** The author (with MODIFY) or the owner of the room (with MANAGE) removes the notebook, with versions and revisions. */
  async removeNotebook(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,match:unknown,idempotency:unknown,ctx:Context){
   const expected=expectedRevision(match),i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.notebook.remove',idempotency,{id,notebookId,expected});if(started.replay)return;
   const {r,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const nb=await notebookRow(s,id,notebookId);
   const ok=(isMe(s,i,nb.author_tenant_id,nb.author_workspace_id)&&await allowed(s,i,id,'write',ctx))||(isMe(s,i,r.owner_tenant_id,r.owner_workspace_id)&&await allowed(s,i,id,'delete',ctx));
   if(!ok)throw new Refusal(403,'forbidden');
   if(nb.revision!==expected)throw conflict('if-match');
   await s.query('DELETE FROM dados.clean_room_notebooks WHERE room_id=$1 AND notebook_id=$2',[id,notebookId]);
   await cancelRuns(s,i,id,'notebook',notebookId,'notebook_removed',ctx);
   await emit(s,i,id,'notebook_removed',nb.name,ctx);await started.finish(notebookId);
  },
  async autoApprovals(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context):Promise<CleanRoomAutoApprovalPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const rules=(await s.query<RuleRow>('SELECT * FROM dados.clean_room_auto_approvals WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)])).rows;
   return assertValid<CleanRoomAutoApprovalPage>('CleanRoomAutoApprovalPage',{items:rules.map(x=>ruleView(rows,x))});
  },
  /** The rules of the collaborator (MANAGE): approves only new versions of an author, or of anyone whose executor is the named. */
  async setAutoApproval(s:TenantSession,original:ResolvedIdentity,id:string,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomAutoApprovalRequest',body))throw new Refusal(400,'invalid_schema');
   const i=await identity(s,original),input=body as CleanRoomAutoApprovalRequest;
   await lock(s,id);
   const started=await begin(s,i,'clean-room.auto-approval.set',idempotency,{id,input});
   const {rows}=await active(s,i,id,'delete',ctx);
   if(!started.replay){
    const runner=activeByAlias(rows,input.runnerAlias,'runnerAlias');
    const author=input.authorAlias===null||input.authorAlias===undefined?null:activeByAlias(rows,input.authorAlias,'authorAlias');
    if(author&&isMe(s,i,author.tenant_id,author.workspace_id))throw new Refusal(400,'invalid_schema',[{field:'authorAlias',reason:'invalid'}]);
    await s.query('INSERT INTO dados.clean_room_auto_approvals(room_id,tenant_id,workspace_id,author_tenant_id,author_workspace_id,runner_tenant_id,runner_workspace_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (room_id,tenant_id,workspace_id) DO UPDATE SET author_tenant_id=EXCLUDED.author_tenant_id,author_workspace_id=EXCLUDED.author_workspace_id,runner_tenant_id=EXCLUDED.runner_tenant_id,runner_workspace_id=EXCLUDED.runner_workspace_id',[id,s.tenantId,ws(i),author?.tenant_id??null,author?.workspace_id??null,runner.tenant_id,runner.workspace_id,i.principal.subjectId]);
    await emit(s,i,id,'auto_approval_changed',input.runnerAlias,ctx);await started.finish(id);
   }
   const rule=(await s.query<RuleRow>('SELECT * FROM dados.clean_room_auto_approvals WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)])).rows[0];
   if(!rule)throw hidden();
   return ruleView(rows,rule);
  },
  /** Admission (slice 3:) checks everything in a transaction, with the room lock, fixes the assets and queue. It does nothing. */
  async startRun(s:TenantSession,original:ResolvedIdentity,id:string,notebookId:string,body:unknown,idempotency:unknown,ctx:Context){
   if(!isValid('CleanRoomRunRequest',body))throw new Refusal(400,'invalid_schema');
   const input=body as CleanRoomRunRequest;
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.run.start',idempotency,{id,notebookId,input});
   const {rows}=await active(s,i,id,'execute',ctx);
   if(started.replay){const r=await runRow(s,id,started.replay.id);return runView(s,i,rows,r,await runAssets(s,id));}
   const nb=await notebookRow(s,id,notebookId),v=await versionRow(s,id,notebookId,nb.current_version);
   if(!isMe(s,i,v.executor_tenant_id,v.executor_workspace_id))throw new Refusal(403,'forbidden');
   if(input.versionNo!==nb.current_version)throw conflict('versionNo');
   // Recalculated approval now, with active employees of now (who left is no longer required).
   const approval=approvalOf(rows,nb,v,(await reviewRows(s,id,notebookId)).filter(r=>r.version_no===nb.current_version));
   if(approval.state!=='approved')throw conflict('approval');
   if((await s.query("SELECT 1 FROM dados.clean_room_runs WHERE room_id=$1 AND notebook_id=$2 AND state IN ('queued','running')",[id,notebookId])).rowCount)throw conflict('notebook');
   const runId=randomUUID();
   try{
    await s.query('INSERT INTO dados.clean_room_runs(run_id,room_id,notebook_id,notebook_name,version_no,content_digest,executor_tenant_id,executor_workspace_id,executor_subject_id) VALUES($1,$2,$3,$4,$5,$6,$7,$9,$8)',[runId,id,notebookId,nb.name,v.version_no,v.content_digest,s.tenantId,i.principal.subjectId,ws(i)]);
   }catch(e){if(isUnique(e))throw conflict('notebook');throw e;}
   // The fixed assets only enter the setting function (which confers approval and owner); asset without table: 409 and transaction undoes run.
   if((await s.query<{n:number}>('SELECT dados.clean_room_run_pin($1::uuid,$2::uuid,$3::uuid) AS n',[id,notebookId,runId])).rows[0]!.n>0)throw conflict('assets');
   // Execution (3b): run of fundacao.runs in the tenant executor, with delegation to the system service. Refusal of admission of runs (pool, budget, policy) undoes everything.
   if(!o.executor)throw new Refusal(503,'dependency_unavailable');
   const fundacaoRunId=await o.executor.launch(s,i,{runId,language:v.language,content:v.content,requestId:ctx.requestId});
   await s.query('UPDATE dados.clean_room_runs SET fundacao_run_id=$2,updated_at=clock_timestamp() WHERE run_id=$1',[runId,fundacaoRunId]);
   await emit(s,i,id,'run_started',nb.name+'@v'+v.version_no+':'+runId,ctx,{service:'system-clean-room',executorTenant:s.tenantId,executorWorkspace:ws(i),runId});
   await started.finish(runId);
   return runView(s,i,rows,await runRow(s,id,runId),await runAssets(s,id));
  },
  async runs(s:TenantSession,original:ResolvedIdentity,id:string,ctx:Context):Promise<CleanRoomRunPage>{
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const list=(await s.query<RunRow>('SELECT * FROM dados.clean_room_runs WHERE room_id=$1 ORDER BY created_at DESC,run_id LIMIT 1000',[id])).rows,assets=await runAssets(s,id);
   return assertValid<CleanRoomRunPage>('CleanRoomRunPage',{items:list.map(r=>runView(s,i,rows,r,assets))});
  },
  async run(s:TenantSession,original:ResolvedIdentity,id:string,runId:string,ctx:Context){
   const i=await identity(s,original),{rows,mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   return runView(s,i,rows,await runRow(s,id,runId),await runAssets(s,id));
  },
  /** Cancel a run queued. The reference doc does not say who cancels: here the executable (EXECUTE CLEAN ROOM TASK) and the room owner (MANAGE). */
  async cancelRun(s:TenantSession,original:ResolvedIdentity,id:string,runId:string,idempotency:unknown,ctx:Context){
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.run.cancel',idempotency,{id,runId});
   const r=await runRow(s,id,runId),isExecutor=isMe(s,i,r.executor_tenant_id,r.executor_workspace_id);
   const {rows,r:roomRow}=await active(s,i,id,isExecutor?'execute':'delete',ctx);
   if(started.replay)return runView(s,i,rows,r,await runAssets(s,id));
   if(!isExecutor)ownerOnly(s,i,roomRow);
   if(r.state!=='queued'&&r.state!=='running')throw conflict('state');
   await cancelRuns(s,i,id,'run',runId,'canceled_by_request',ctx);
   await started.finish(runId);
   return runView(s,i,rows,await runRow(s,id,runId),await runAssets(s,id));
  },
  /** Prior result (SQL): Only the tenant executor, run only completed and within validity; limited page. The other collaborators and those who are outside receive 404. */
  async result(s:TenantSession,original:ResolvedIdentity,id:string,runId:string,query:{limit?:unknown;cursor?:unknown},ctx:Context):Promise<CleanRoomRunResult>{
   const i=await identity(s,original),{mine}=await visible(s,i,id,ctx);
   if(mine.state!=='active')throw hidden();
   const r=await runRow(s,id,runId);
   if(!isMe(s,i,r.executor_tenant_id,r.executor_workspace_id)||r.executor_subject_id!==i.principal.subjectId||r.state!=='succeeded'||!r.fundacao_run_id||r.expires_at.getTime()<=Date.now())throw hidden();
   const limit=query.limit===undefined?100:Number(query.limit),offset=query.cursor===undefined?0:Number(query.cursor);
   if(!Number.isInteger(limit)||limit<1||limit>1000||!Number.isInteger(offset)||offset<0)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);
   const row=(await s.query<{schema_def:{columns:{name:string;type:string}[]};row_data:TypedValue[][]}>('SELECT schema_def,row_data FROM dados.results WHERE tenant_id=$1 AND workspace_id=$2 AND result_id=$3 AND expires_at>$4',[s.tenantId,ws(i),r.fundacao_run_id,(o.now??(()=>new Date()))()])).rows[0];
   if(!row)throw hidden();
   const rows=row.row_data.slice(offset,offset+limit);
   await audit(s,i,id,'run_result_read',r.notebook_name+'@v'+r.version_no+':'+r.run_id,ctx,{service:'system-clean-room',runId:r.run_id,rows:String(rows.length)});
   return assertValid<CleanRoomRunResult>('CleanRoomRunResult',{runId:r.run_id,digest:r.result_digest,columns:row.schema_def.columns.map(c=>({name:c.name,type:c.type})),rows,page:{limit,nextCursor:offset+limit<row.row_data.length?String(offset+limit):null}});
  },
  /** Run output tables (slice 3c): the current executor and owner of the room (see outputAccess). The rest receive 404. */
  async outputs(s:TenantSession,original:ResolvedIdentity,id:string,runId:string,ctx:Context){
   const i=await identity(s,original),{r,via,now}=await outputAccess(s,i,id,runId,ctx);
   type Out={table_name:string;catalog_name:string;schema_name:string;row_count:string;byte_count:string;output_digest:string;created_at:Date};
   const rows=via==='owner'
    ?(await s.query<Out>('SELECT table_name,catalog_name,schema_name,row_count,byte_count,output_digest,created_at FROM dados.clean_room_owner_outputs($1::uuid,$2::uuid)',[id,runId])).rows
    :(await s.query<Out>('SELECT table_name,catalog_name,schema_name,row_count,byte_count,output_digest,created_at FROM dados.clean_room_run_outputs WHERE run_id=$1 AND purge_requested_at IS NULL AND purged_at IS NULL ORDER BY table_name',[runId])).rows;
   await audit(s,i,id,'run_outputs_read',r.notebook_name+'@v'+r.version_no+':'+r.run_id,ctx,{service:'system-clean-room',runId:r.run_id,tables:String(rows.length),reader:via});
   return assertValid<CleanRoomRunOutputPage>('CleanRoomRunOutputPage',{items:rows.map(x=>({name:x.table_name,catalog:x.catalog_name,schema:x.schema_name,table:x.table_name,fullName:x.catalog_name+'.'+x.schema_name+'.'+x.table_name,rowCount:Number(x.row_count),bytes:Number(x.byte_count),digest:x.output_digest,createdAt:x.created_at.toISOString(),expiresAt:r.expires_at.toISOString()}))});
  },
  /**
   * * Lines of an output table (the first 1000, copied in publication), with limited page (limit up to 1000, cursor). The other tenant's owner reads only here: the function definer confers active room, current
   * owner and run of this room, and returns the lines without opening policy or catalog to his tenant. Audit the reading.
   */
  async outputRows(s:TenantSession,original:ResolvedIdentity,id:string,runId:string,table:string,query:{limit?:unknown;cursor?:unknown},ctx:Context):Promise<CleanRoomRunOutputRows>{
   const i=await identity(s,original),{r,via,now}=await outputAccess(s,i,id,runId,ctx);
   if(!/^[a-z][a-z0-9_]{0,39}$/.test(table))throw hidden();
   const limit=query.limit===undefined?100:Number(query.limit),offset=query.cursor===undefined?0:Number(query.cursor);
   if(!Number.isInteger(limit)||limit<1||limit>1000||!Number.isInteger(offset)||offset<0)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);
   type Page={col_defs:{name:string;type:string}[];row_data:TypedValue[][];total:number;digest:string;truncated:boolean};
   const page=via==='owner'
    ?(await s.query<Page>('SELECT col_defs,row_data,total,digest,truncated FROM dados.clean_room_owner_output_rows($1::uuid,$2::uuid,$3,$4::integer,$5::integer)',[id,runId,table,offset,limit])).rows[0]
    :(await s.query<Page>('SELECT col_defs,row_data,total,digest,truncated FROM dados.clean_room_executor_output_rows($1::uuid,$2::uuid,$3,$4,$5::integer,$6::integer)',[id,runId,table,i.principal.subjectId,offset,limit])).rows[0];
   if(!page)throw hidden();
   await audit(s,i,id,'run_output_read',r.notebook_name+'@v'+r.version_no+':'+r.run_id,ctx,{service:'system-clean-room',runId:r.run_id,table,rows:String(page.row_data.length),reader:via});
   return assertValid<CleanRoomRunOutputRows>('CleanRoomRunOutputRows',{runId:r.run_id,name:table,digest:page.digest,previewTruncated:page.truncated,columns:page.col_defs.map(c=>({name:c.name,type:c.type})),rows:page.row_data,page:{limit,nextCursor:offset+limit<page.total?String(offset+limit):null}});
  },
  async removeAutoApproval(s:TenantSession,original:ResolvedIdentity,id:string,idempotency:unknown,ctx:Context){
   const i=await identity(s,original);
   await lock(s,id);
   const started=await begin(s,i,'clean-room.auto-approval.remove',idempotency,{id});if(started.replay)return;
   await active(s,i,id,'delete',ctx);
   const done=await s.query('DELETE FROM dados.clean_room_auto_approvals WHERE room_id=$1 AND tenant_id=$2 AND workspace_id=$3',[id,s.tenantId,ws(i)]);
   if(!done.rowCount)throw hidden();
   await emit(s,i,id,'auto_approval_changed',null,ctx);await started.finish(id);
  },
 };
}
export type CleanRoomsService=ReturnType<typeof createCleanRoomsService>;
