// Internal resolution of the canonical address. The client never provides a context of authorization.
import type { TenantSession } from '@datacube/db';
import type { PolicyCheck } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships } from '@datacube/identity';
import {openSharingReadState} from './open-sharing-access.ts';

export interface CanonicalCatalog {
  catalogId: string;
  storageWorkspaceId: string;
  catalogName: string;
  publicName: string;
  mode: 'open'|'isolated';
  revision: number;
}
interface CatalogRow {
  catalog_id:string; workspace_id:string; catalog_name:string; public_name:string;
  isolation_mode:'open'|'isolated'; binding_revision:number;
}
const project=(r:CatalogRow):CanonicalCatalog=>({catalogId:r.catalog_id,storageWorkspaceId:r.workspace_id,catalogName:r.catalog_name,publicName:r.public_name,mode:r.isolation_mode,revision:r.binding_revision});
export async function resolveCanonicalCatalog(s:TenantSession,consumerWorkspaceId:string,name:string):Promise<CanonicalCatalog|null>{
  // History aliases only solves in the original workspace; public names and IDs are unique in the tenant.
  const r=(await s.query<CatalogRow>(`SELECT c.* FROM dados.catalogs c WHERE c.tenant_id=$1 AND c.catalog_id=coalesce(
    (SELECT a.catalog_id FROM dados.catalog_aliases a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.alias=$3),
    (SELECT p.catalog_id FROM dados.catalogs p WHERE p.tenant_id=$1 AND p.catalog_id=$3),
    (SELECT p.catalog_id FROM dados.catalogs p WHERE p.tenant_id=$1 AND p.public_name=$3))`,[s.tenantId,consumerWorkspaceId,name])).rows[0];
  return r?project(r):null;
}
export async function catalogOfResource(s:TenantSession,ref:PolicyCheck['resource']):Promise<CanonicalCatalog|null>{
  // DAT-248 (6a-2c): `function` (id catalog.schema.nome) is also a catalogue resource: the decision follows the link and the grants of the origin.
  if(!['catalog','schema','dataset','column','volume','function'].includes(ref.kind))return null;
  const kind=ref.kind==='column'?'dataset':ref.kind;
  const id=ref.kind==='column'?ref.id.split('#')[0]!:ref.id;
  const rows=(await s.query<CatalogRow>(`WITH RECURSIVE origin AS (
    SELECT DISTINCT catalog_origin_id FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$4 AND catalog_origin_id IS NOT NULL
  ), successors AS (
    SELECT $4::text AS dataset_id
    UNION SELECT d.superseded_by FROM dados.datasets d JOIN successors old ON old.dataset_id=d.dataset_id
      WHERE d.tenant_id=$1 AND d.workspace_id=$2 AND d.superseded_by IS NOT NULL
  ) SELECT c.* FROM dados.catalogs c WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND (
    $3='catalog' AND (c.catalog_name=$4 OR c.catalog_id=$4) OR
    $3='schema' AND c.catalog_name=split_part($4,'.',1) OR
    $3='function' AND c.catalog_name=split_part($4,'.',1) AND EXISTS(SELECT 1 FROM dados.function_names f WHERE f.tenant_id=c.tenant_id AND f.workspace_id=c.workspace_id AND f.catalog_name=c.catalog_name AND f.schema_name=split_part($4,'.',2) AND f.function_name=split_part($4,'.',3) AND f.deleted_at IS NULL) OR
    $3='dataset' AND (c.catalog_id IN(SELECT catalog_origin_id FROM origin) OR NOT EXISTS(SELECT 1 FROM origin) AND EXISTS(SELECT 1 FROM dados.table_names t WHERE t.tenant_id=c.tenant_id AND t.workspace_id=c.workspace_id AND t.catalog_name=c.catalog_name AND t.dataset_id IN(SELECT dataset_id FROM successors))) OR
    $3='volume' AND EXISTS(SELECT 1 FROM dados.volumes v WHERE v.tenant_id=c.tenant_id AND v.workspace_id=c.workspace_id AND v.catalog_name=c.catalog_name AND v.volume_id=$4 AND v.deleted_at IS NULL)) LIMIT 2`,[s.tenantId,ref.workspaceId,kind,id])).rows;
  return rows.length===1?project(rows[0]!):null;
}
// `execute` (EXECUTE function in query) is read: does not record anything; revision of 6a-2c.
const READ_ONLY_OPERATIONS=['read','browse','read_metadata','use_catalog','use_schema','execute'];
export async function catalogBindingAllows(s:TenantSession,c:CanonicalCatalog,consumerWorkspaceId:string,operation:string,identity?:ResolvedIdentity,resource?:PolicyCheck['resource']):Promise<boolean>{
  const binding=(await s.query<{access:'read_only'|'read_write'}>('SELECT access FROM dados.catalog_workspace_bindings WHERE tenant_id=$1 AND catalog_id=$2 AND consumer_workspace_id=$3',[s.tenantId,c.catalogId,consumerWorkspaceId])).rows[0];
  // Explicit link read_only also restricts open mode.
  if(c.mode==='isolated'&&!binding){
    if(!identity||!['read','browse','read_metadata','use_catalog','use_schema'].includes(operation))return false;
    if(resource&&!['catalog','schema','dataset','column'].includes(resource.kind))return false;
    const datasetId=resource?.kind==='dataset'?resource.id:resource?.kind==='column'?resource.id.split('#')[0]:undefined;
    const schemaName=resource?.kind==='schema'?resource.id.split('.')[1]:undefined;
    return (await openSharingReadState(s,identity,c.storageWorkspaceId,{catalogId:c.catalogId,datasetId,schemaName})).catalogs.has(c.catalogId);
  }
  // read_only (the reference product, "Workspace-catalog binding"): the linked workspace reads and navigates, but no writing passes, even with
  // privilege. USE CATALOG and USE SCHEMA are prerequisites for reading, not written.
  return binding?.access!=='read_only'||READ_ONLY_OPERATIONS.includes(operation);
}
export async function catalogPolicyScope(s:TenantSession,i:ResolvedIdentity,check:PolicyCheck,remoteAllowed:boolean,bindingAdministration=false){
  const same=check.resource.workspaceId===i.principal.workspaceId;
  if(check.resource.tenantId!==s.tenantId||!same&&!remoteAllowed)return {allowed:false,workspaceId:i.principal.workspaceId,groups:i.principal.groups,stamp:'',generation:''};
  const catalog=await catalogOfResource(s,check.resource);
  if(!catalog){
    const dataset=check.resource.kind==='column'?check.resource.id.split('#')[0]!:check.resource.id;
    const orphan=['dataset','column'].includes(check.resource.kind)&&(await s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND (catalog_origin_id IS NOT NULL OR superseded_by IS NOT NULL) LIMIT 1',[s.tenantId,check.resource.workspaceId,dataset])).rows.length>0;
    return {allowed:same&&!orphan,workspaceId:i.principal.workspaceId,groups:i.principal.groups,stamp:'',generation:orphan?'orphan:'+dataset:''};
  }
  // Administering the link (DAT-248 6a, revision of #780) is a script: it is valid in the original workspace (also without any link,
  // to recover it) or in a workspace with write access (open or read_write); from a workspace read_only refuses, such as PUT permissions.
  const allowed=bindingAdministration&&check.resource.kind==='catalog'?same||await catalogBindingAllows(s,catalog,i.principal.workspaceId,'write',i,check.resource):await catalogBindingAllows(s,catalog,i.principal.workspaceId,check.operation,i,check.resource);
  const generation=`${catalog.catalogId}:${catalog.revision}:${allowed}`;
  if(same)return {allowed,workspaceId:catalog.storageWorkspaceId,groups:i.principal.groups,stamp:'',generation};
  if(i.delegate)return {allowed:false,workspaceId:i.principal.workspaceId,groups:[],stamp:'',generation};
  // DAT-248 (6a, ADR-28): the link (or open mode) opens the catalog to WORKSPACE; those who are in it do not need to be a member of the original
  // workspace, such as Datacube Catalog, where the metastore is the account. What a person can do inside comes only from the grants recorded in origin:
  // direct to it (person or service) and, if it is also a member of the origin, those of groups that have LA
  // (groups are by workspace; those of consumer workspace never are worth at source).
  const consumer=(await findMemberships(s,i.principal.subjectId,i.principal.workspaceId)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  const m=(await findMemberships(s,i.principal.subjectId,catalog.storageWorkspaceId)).find(m=>m.state==='active'&&m.subjectKind===i.principal.subjectKind);
  return {allowed:allowed&&!!consumer,workspaceId:catalog.storageWorkspaceId,groups:m?.groups??[],stamp:`${i.principal.workspaceId}:${catalog.catalogId}:${catalog.revision}:${m?.revision??0}:${consumer?.revision??0}`,generation:`${generation}:${m?.revision??0}:${consumer?.revision??0}`};
}
