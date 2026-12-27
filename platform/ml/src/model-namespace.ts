import {Denied,hidden,lockNamespace,lockWorkspace} from '@datacube/catalog';
import type {CatalogService,CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {decideAndAudit} from '@datacube/policy';
import type {DecideOptions} from '@datacube/policy';
import type {ResourceRef} from '@datacube/contracts-ts';
import type {ModelRow} from './model-store.ts';
export interface Dependencies {catalog:CatalogService;policy:DecideOptions;cursorKey:Uint8Array;now?:()=>Date;}
export async function locks(s:TenantSession,i:ResolvedIdentity){await lockNamespace(s,i.principal.workspaceId);await lockWorkspace(s,i.principal.workspaceId);}
export async function permit(d:Dependencies,s:TenantSession,i:ResolvedIdentity,ref:ResourceRef,op:string,ctx:CatalogContext){return (await decideAndAudit(s,i,{resource:ref,operation:op,purpose:i.principal.purpose},ctx,d.policy)).decision;}
export async function namespace(d:Dependencies,s:TenantSession,i:ResolvedIdentity,row:Pick<ModelRow,'registry'|'catalog_name'|'schema_name'|'folder_id'|'namespace_generation'>,op:string,ctx:CatalogContext){
 if(row.registry==='catalog'){
  const value=await d.catalog.schemaAccess(s,i,row.catalog_name!,row.schema_name!,op,ctx);
  if(value instanceof Denied||value.ref.workspaceId!==i.principal.workspaceId||value.generation!==row.namespace_generation)return hidden();
  return {ref:value.ref,generation:value.generation,location:row.catalog_name+'.'+row.schema_name};
 }
 const value=await d.catalog.readWorkspaceFolder(s,i,row.folder_id!,ctx);
 if(value instanceof Denied||value.kind!=='folder'||value.ref.id!==row.namespace_generation)return hidden();
 // Destination is the living canonical folder chosen in creation (Home when omitted).
 // The ascendancy is verified by the owner before revealing the complete path.
 if(!(await permit(d,s,i,value.ref,op,ctx)).allow)return hidden();
 return {ref:value.ref,generation:value.ref.id,location:value.path};
}
