import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships } from '@datacube/identity';
import { record } from '@datacube/audit';
import { assertValid,digest,Refusal } from '@datacube/contracts-ts';
import type { CatalogWorkspaces,CatalogWorkspacesRequest } from '@datacube/contracts-ts';
import { catalogBindingAllows,decideCatalogAndAudit,decideCatalogBindingAdmin,resolveCanonicalCatalog,operationsFor } from '@datacube/policy';
import type { CanonicalCatalog } from '@datacube/policy';
import { beginIdempotent,finishIdempotent } from './idempotency.ts';
import { isMetastoreAdmin } from './governed-tags.ts';
import { Denied,hidden } from './outcome.ts';
import { validated } from './util.ts';
import type { CatalogContext,Runtime } from './runtime.ts';

async function directory(s:TenantSession):Promise<Map<string,string>>{
  // CONTA workspace directory: fundacao.workspaces (active, ADR-28) record plus workspace_settings and memberships of all workspaces,
  // for bases without backfill and testing (RLS by workspace would only be with identity). Workspace in exclusion or failure does not receive link.
  const rows=(await withAccountScope(s,()=>s.query<{id:string;name:string}>(`SELECT w.id,coalesce(registry.name,settings.name,w.id) AS name FROM (
    SELECT workspace_id AS id FROM fundacao.workspaces WHERE tenant_id=$1 AND state='active'
    UNION SELECT workspace_id FROM fundacao.workspace_settings WHERE tenant_id=$1
    UNION SELECT workspace_id FROM fundacao.memberships WHERE tenant_id=$1 AND state='active'
  ) w LEFT JOIN fundacao.workspaces registry ON registry.tenant_id=$1 AND registry.workspace_id=w.id
    LEFT JOIN fundacao.workspace_settings settings ON settings.tenant_id=$1 AND settings.workspace_id=w.id
  WHERE registry.workspace_id IS NULL OR registry.state='active' ORDER BY w.id`,[s.tenantId]))).rows;
  return new Map(rows.map(r=>[r.id,r.name]));
}
export async function catalogOwnerOrMetastoreAdmin(s:TenantSession,i:ResolvedIdentity,c:CanonicalCatalog):Promise<boolean>{
  if(i.delegate)return false;
  if(await isMetastoreAdmin(s,i))return true;
  if(c.storageWorkspaceId!==i.principal.workspaceId&&!(await findMemberships(s,i.principal.subjectId,i.principal.workspaceId)).some(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind))return false;
  const row=(await s.query<{owner_subject_id:string;owner_kind:string|null}>('SELECT owner_subject_id,owner_kind FROM dados.catalogs WHERE tenant_id=$1 AND catalog_id=$2',[s.tenantId,c.catalogId])).rows[0];
  if(!row)return false;
  const member=(await findMemberships(s,i.principal.subjectId,c.storageWorkspaceId)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  const owner=!!member&&(row.owner_kind==='group'?member.groups.includes(row.owner_subject_id):row.owner_subject_id===i.principal.subjectId&&(row.owner_kind??member.subjectKind)===i.principal.subjectKind);
  return owner;
}
async function permitted(rt:Runtime,s:TenantSession,i:ResolvedIdentity,c:CanonicalCatalog,write:boolean,ctx:CatalogContext,audit=true):Promise<boolean>{
  if(i.delegate)return false;
  const resource={tenantId:s.tenantId,workspaceId:c.storageWorkspaceId,kind:'catalog',id:c.catalogName,version:'current'};
  // Administering the link is a script (DAT-248 6a, revision of #780): from a workspace with read_only link refuses, also for owner and administrator
  // of the metastore; is valid in the original workspace (even without a link, to retrieve it) or in a workspace open/read_write.
  if(write&&c.storageWorkspaceId!==i.principal.workspaceId&&!await catalogBindingAllows(s,c,i.principal.workspaceId,'write',i,resource))return false;
  if(await catalogOwnerOrMetastoreAdmin(s,i,c))return true;
  if(!write){
    const {decision}=await decideCatalogAndAudit(s,i,{resource,operation:'read_metadata',purpose:i.principal.purpose},ctx,rt.policy);
    if(decision.allow)return true;
  }
  for(const operation of operationsFor('catalog','manage')){
    const decision=await decideCatalogBindingAdmin(s,i,resource,ctx,rt.policy,operation,audit);
    if(!decision.allow||decision.rowFilterDigest!==null)return false;
  }
  return true;
}
async function view(s:TenantSession,c:CanonicalCatalog,editable:boolean):Promise<CatalogWorkspaces>{
  const names=await directory(s);
  const rows=(await s.query<{consumer_workspace_id:string;access:'read_write'|'read_only'}>('SELECT consumer_workspace_id,access FROM dados.catalog_workspace_bindings WHERE tenant_id=$1 AND catalog_id=$2 ORDER BY consumer_workspace_id',[s.tenantId,c.catalogId])).rows;
  return assertValid('CatalogWorkspaces',{catalogId:c.catalogId,mode:c.mode,revision:c.revision,editable,workspaces:rows.map(r=>({id:r.consumer_workspace_id,name:names.get(r.consumer_workspace_id)??r.consumer_workspace_id,access:r.access}))});
}
export async function getCatalogWorkspaces(rt:Runtime,s:TenantSession,i:ResolvedIdentity,name:string,ctx:CatalogContext):Promise<CatalogWorkspaces|Denied>{
  const c=await resolveCanonicalCatalog(s,i.principal.workspaceId,name);
  if(!c||!await permitted(rt,s,i,c,false,ctx))return hidden();
  await record(s,{principal:i.principal,operation:'catalog.workspaces.read',resource:{kind:'catalog',id:c.catalogId},decision:'allowed',policyVersion:'none',requestId:ctx.requestId,payload:{consumerWorkspaceId:i.principal.workspaceId}});
  // `editable` (DAT-248, 6a): The Workspaces tab only edits for whom PUT accepts (owner, metastore administrator or MANAGE in the catalog, from
  // the origin or a workspace open/read_write). Calculated without auditing: it's only screen information, reading has already been audited above.
  return view(s,c,await permitted(rt,s,i,c,true,ctx,false));
}
export async function putCatalogWorkspaces(rt:Runtime,s:TenantSession,i:ResolvedIdentity,name:string,request:unknown,expected:number,key:string,ctx:CatalogContext):Promise<CatalogWorkspaces|Denied>{
  const body=validated<CatalogWorkspacesRequest>('CatalogWorkspacesRequest',request,'body');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
  const c=await resolveCanonicalCatalog(s,i.principal.workspaceId,name);
  if(!c)return hidden();
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${c.storageWorkspaceId}`]);
  if(!await permitted(rt,s,i,c,true,ctx))return new Denied(403,'forbidden');
  if(new Set(body.workspaces.map(w=>w.id)).size!==body.workspaces.length)throw new Refusal(400,'invalid_schema',[{field:'body.workspaces',reason:'invalid'}]);
  const names=await directory(s);
  if(body.workspaces.some(w=>!names.has(w.id)))throw new Refusal(400,'invalid_schema',[{field:'body.workspaces',reason:'invalid'}]);
  // Names are just for presentation. Digest and persistence use IDs and canonical levels.
  const workspaces=body.workspaces.map(w=>({id:w.id,access:w.access})).sort((a,b)=>a.id.localeCompare(b.id));
  const operation='catalog.workspaces.put';
  const payloadDigest=digest({catalogId:c.catalogId,consumer:i.principal.workspaceId,mode:body.mode,workspaces,expected});
  const replay=await beginIdempotent<CatalogWorkspaces>(s,i.principal.subjectId,operation,key,payloadDigest);
  if(replay.replay)return replay.replay;
  if(!Number.isSafeInteger(expected)||expected!==c.revision)throw new Refusal(409,'revision_conflict',[{field:'if-match',reason:'conflict'}]);
  await s.query('DELETE FROM dados.catalog_workspace_bindings WHERE tenant_id=$1 AND catalog_id=$2',[s.tenantId,c.catalogId]);
  for(const w of workspaces)await s.query('INSERT INTO dados.catalog_workspace_bindings(tenant_id,catalog_id,consumer_workspace_id,access,updated_by) VALUES($1,$2,$3,$4,$5)',[s.tenantId,c.catalogId,w.id,w.access,i.principal.subjectId]);
  await s.query('UPDATE dados.catalogs SET isolation_mode=$3,binding_revision=binding_revision+1 WHERE tenant_id=$1 AND catalog_id=$2',[s.tenantId,c.catalogId,body.mode]);
  await s.query(`INSERT INTO fundacao.policy_epochs(tenant_id,workspace_id,revision) VALUES($1,'metastore',1) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET revision=fundacao.policy_epochs.revision+1`,[s.tenantId]);
  await record(s,{principal:i.principal,operation,resource:{kind:'catalog',id:c.catalogId},decision:'allowed',policyVersion:'none',requestId:ctx.requestId,payload:{mode:body.mode,workspaces,revision:c.revision+1,storageWorkspaceId:c.storageWorkspaceId}});
  const result=await view(s,{...c,mode:body.mode,revision:c.revision+1},true);
  await finishIdempotent(s,i.principal.subjectId,operation,key,payloadDigest,result);
  return result;
}
