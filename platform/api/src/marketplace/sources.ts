import {catalogPermissionTarget,Denied} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {MarketplaceSource,Principal} from '@datacube/contracts-ts';
import {findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {abacDeniesAccessControl,catalogBindingAccess,operationsFor,ownsPermissionTargetAt,resolveCanonicalCatalog,restrictedSharingGroups} from '@datacube/policy';
import {executionIdentity} from '@datacube/runs';
import {hasMarketplaceAdminRole} from '@datacube/settings';
import {audit,invalid} from './shared.ts';
import type {Context} from './shared.ts';

export interface Target {kind:'catalog'|'schema'|'dataset';id:string;workspaceId:string;columns:string[];operations:string[]}
export interface Publication {publisher:Principal;targets:Target[];assets:Array<{catalog:string;schema:string;name:string}>}
interface SourceRow {schema_name:string;table_name:string;dataset_id:string}
// The reason does not name the object: the source may have tables that those who publish do not see.
const publishRefusal={
 owner:'To publish, you must own the catalog, the schema and every table in this data product. The default catalog belongs to the person who installed Datacube. Choose a catalog that you own, or ask the owner to transfer it to you.',
 blocked:'An access rule or a workspace restriction prevents you from sharing this data. Ask the workspace admin to review it.',
};
export async function sourceWorkspaces(c:Context,source:MarketplaceSource):Promise<string[]>{
 const scope=await resolveCanonicalCatalog(c.s,c.i.principal.workspaceId,source.catalog);
 return scope?[scope.storageWorkspaceId]:[];
}
/** null = can publish; 'owner' = missing to be an object owner; 'blocked' = role, link or access rule prevents. */
async function authorize(c:Context,identity:ResolvedIdentity,targets:Target[]):Promise<'owner'|'blocked'|null>{
 if(identity.principal.subjectKind!=='human'||identity.delegate||identity.principal.delegatedSubjectId||!await hasMarketplaceAdminRole(c.s,identity.principal))return 'blocked';
 for(const approved of targets){
  const target=await catalogPermissionTarget(c.s,approved.workspaceId,approved.kind,approved.id);
  if(!target||target.workspaceId!==approved.workspaceId)return 'blocked';
  if(!await ownsPermissionTargetAt(c.s,identity,target))return 'owner';
  const ref={tenantId:c.s.tenantId,workspaceId:approved.workspaceId,kind:approved.kind,id:approved.id,version:target.revision};
  if(!await catalogBindingAccess(c.s,identity,ref,'write'))return 'blocked';
  const membership=(await findMemberships(c.s,identity.principal.subjectId,approved.workspaceId)).find(m=>m.state==='active'&&m.subjectKind==='human');
  const groups=approved.workspaceId===identity.principal.workspaceId?identity.principal.groups:membership?.groups??[];
  const scoped={...identity,principal:{...identity.principal,workspaceId:approved.workspaceId,groups}};
  if(await abacDeniesAccessControl(c.s,scoped,approved.workspaceId,approved.kind,approved.id))return 'blocked';
  if(target.ownerKind==='group'&&(!target.ownerSubjectId||(await restrictedSharingGroups(c.s,approved.workspaceId)).includes(target.ownerSubjectId)))return 'blocked';
  if(approved.columns.some(column=>!target.columns.includes(column)))return 'blocked';
 }
 return null;
}
/** The author is the Principal admitted in the publication; only membership/grupos are reread, without renewing session or creating credentials. */
export async function publicationAllowed(c:Context,p:Publication):Promise<boolean>{
 if(c.lockedWorkspaces&&p.targets.some(t=>!c.lockedWorkspaces!.has(t.workspaceId)))return false;
 if(await publicationStale(c,p))return false;
 const identity=await executionIdentity(c.s,p.publisher,{refreshPrincipal:true});
 return !!identity&&await authorize(c,identity,p.targets)===null;
}
export async function publicationStale(c:Context,p:Publication):Promise<boolean>{
 for(const target of p.targets)if(target.kind==='dataset'&&(await c.s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND superseded_by IS NOT NULL LIMIT 1',[c.s.tenantId,target.workspaceId,target.id])).rows.length)return true;
 return false;
}
export async function capturePublication(c:Context,source:MarketplaceSource,lockedWorkspaces:string[]):Promise<Publication|Denied>{
 if(!source.catalog.trim()||source.catalog!==source.catalog.trim()||source.table!==null&&source.schema===null)throw invalid();
 const scope=await resolveCanonicalCatalog(c.s,c.i.principal.workspaceId,source.catalog);
 if(!scope||!lockedWorkspaces.includes(scope.storageWorkspaceId))return new Denied(404,'not_found');
 const rows=(await c.s.query<SourceRow>(`SELECT schema_name,table_name,dataset_id FROM dados.table_names
  WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND ($5::text IS NULL OR table_name=$5)
  ORDER BY schema_name,table_name LIMIT 501`,[c.s.tenantId,scope.storageWorkspaceId,scope.catalogName,source.schema,source.table])).rows;
 if(rows.length>500)throw new Refusal(429,'quota_exceeded');
 if(!rows.length)return new Denied(404,'not_found');
 const ids=new Map<string,{kind:Target['kind'];id:string;level:'USE CATALOG'|'USE SCHEMA'|'SELECT'}>();
 ids.set('catalog:'+scope.catalogName,{kind:'catalog',id:scope.catalogName,level:'USE CATALOG'});
 for(const row of rows){ids.set('schema:'+scope.catalogName+'.'+row.schema_name,{kind:'schema',id:scope.catalogName+'.'+row.schema_name,level:'USE SCHEMA'});ids.set('dataset:'+row.dataset_id,{kind:'dataset',id:row.dataset_id,level:'SELECT'});}
 const targets:Target[]=[];
 for(const value of ids.values()){
  const target=await catalogPermissionTarget(c.s,scope.storageWorkspaceId,value.kind,value.id);
  if(!target||!lockedWorkspaces.includes(target.workspaceId??c.i.principal.workspaceId))return new Denied(404,'not_found');
  targets.push({kind:value.kind,id:target.id??value.id,workspaceId:target.workspaceId??c.i.principal.workspaceId,columns:target.columns,operations:operationsFor(value.kind,value.level)});
 }
 const refused=await authorize(c,c.i,targets);
 if(refused){await audit(c,'publish.source','source',false);return new Denied(403,'forbidden',[],{message:publishRefusal[refused]});}
 const publication={publisher:c.i.principal,targets,assets:rows.map(r=>({catalog:source.catalog,schema:r.schema_name,name:r.table_name}))};
 if(Buffer.byteLength(JSON.stringify(publication))>1900000)throw new Refusal(429,'quota_exceeded');
 return publication;
}
