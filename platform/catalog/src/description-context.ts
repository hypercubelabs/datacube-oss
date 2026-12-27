// Metadata context for Tess. The catalog owner applies access before exposing nomes/colunas.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ResourceRef,SnapshotRef } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import { currentPolicyVersion,resolveCanonicalCatalog } from '@datacube/policy';
import type { Runtime,CatalogContext } from './runtime.ts';
import { authorize,resourceRef } from './runtime.ts';
import { getCatalogMetadata,getSchemaMetadata,hydrateTableMetadata } from './metadata.ts';
import { listSchemas } from './namespaces.ts';
import { getTable,listTables,tableOfDataset } from './tables.ts';
import { catalogMetadataTarget } from './metadata-target.ts';
import { Denied,hidden } from './outcome.ts';
import { loadAsset } from './assets.ts';
import { datasetHeadDetail,getDatasetVersion } from './datasets.ts';
import { datasetAccess } from './access.ts';
import { datasetContext } from './catalog-context.ts';

export type DescriptionKind='catalog'|'schema'|'dataset'|'column';
export interface DescriptionContext {resource:ResourceRef;content:unknown;columns:string[];classification:'public'|'internal'|'restricted';policyVersion:string;locator:string;snapshot?:SnapshotRef}
const classificationOf=(a:DescriptionContext['classification'],b:DescriptionContext['classification']):DescriptionContext['classification']=>a==='restricted'||b==='restricted'?'restricted':a==='internal'||b==='internal'?'internal':'public';

export async function descriptionContext(rt:Runtime,s:TenantSession,i:ResolvedIdentity,kind:DescriptionKind,id:string,ctx:CatalogContext):Promise<DescriptionContext|Denied>{
 const target=await catalogMetadataTarget(s,i.principal.workspaceId,kind,id);
 if(!target)return hidden();
 const ws=target.workspaceId??i.principal.workspaceId;
 if(kind==='dataset'||kind==='column'){
  const resolved=await datasetContext(s,i,target.id??id,{...ctx,datasetWorkspaceId:ws});if(resolved instanceof Denied)return resolved;ctx=resolved;
 }else{
  id=target.id??id;
  const scope=await resolveCanonicalCatalog(s,ws,kind==='schema'?id.split('.')[0]!:id);if(!scope)return hidden();ctx={...ctx,catalogScope:scope};
 }
 const resource=resourceRef(s,ws,target.resourceKind,target.id??id,target.revision);
 const read=await authorize(rt,s,i,resource,'read',ctx);if(read instanceof Denied)return read;
 if(target.requiredColumn&&!read.allowedColumns.includes(target.requiredColumn))return hidden();
 if(kind==='dataset'||kind==='column'){
  const dataset=kind==='column'?target.id!:id,name=await tableOfDataset(s,ws,dataset),asset=await loadAsset(s,ws,dataset);if(!asset)return hidden();
  if(!name){
   if(kind==='column')return hidden();
   const head=await datasetHeadDetail(s,ws,dataset);if(!head)return hidden();
   const version=await getDatasetVersion(rt,s,i,dataset,'v'+head.versionNo,ctx);if(version instanceof Denied)return version;
   const access=await datasetAccess(rt,s,i,dataset,ctx);if(access instanceof Denied)return access;
   if(access.snapshot.snapshotId!==version.snapshot.snapshotId)return hidden();
   return {resource:version.ref,content:{kind,name:asset.name,owner:{id:target.ownerSubjectId,kind:target.ownerKind},assetRevision:asset.revision,columns:version.schema.columns,schemaVersion:version.schema.schemaVersion},columns:version.schema.columns.map(c=>c.name),classification:classificationOf(asset.classification,version.classification),policyVersion:read.policyVersion,locator:`/v1/datasets/${dataset}/versions/${version.ref.version}`,snapshot:version.snapshot};
  }
  const found=await getTable(rt,s,i,name,ctx);if(found instanceof Denied)return found;
  const table=await hydrateTableMetadata(s,name,found),columns=kind==='column'?table.columns.filter(c=>c.name===target.requiredColumn):table.columns;
  if(!columns.length||kind==='column'&&!read.allowedColumns.includes(target.requiredColumn!))return hidden();
  const visible=new Set(columns.map(c=>c.name));
  return {resource:table.dataset,content:{kind,...(kind==='column'?{column:target.requiredColumn}:{}),table:`${name.catalog}.${name.schema}.${name.table}`,createdAt:table.createdAt,owner:{id:target.ownerSubjectId,kind:target.ownerKind},description:kind==='column'?table.columnMetadata?.find(c=>c.name===target.requiredColumn)?.comment??null:table.description,columns,comments:table.columnMetadata?.filter(c=>visible.has(c.name)).map(c=>({name:c.name,comment:c.comment,revision:c.revision})),metadataRevision:table.metadataRevision},columns:columns.map(c=>c.name),classification:classificationOf(asset.classification,table.classification),policyVersion:read.policyVersion,locator:`/v1/tables/${ctx.catalogScope?.catalogId??name.catalog}/${name.schema}/${name.table}`+(kind==='column'?`/columns/${encodeURIComponent(target.requiredColumn!)}`:''),snapshot:table.snapshot};
 }
 const parts=id.split('.'),metadata=kind==='catalog'?await getCatalogMetadata(rt,s,i,id,ctx):await getSchemaMetadata(rt,s,i,parts[0]!,parts[1]!,ctx);
 if(metadata instanceof Denied)return metadata;
 let classification:DescriptionContext['classification']='internal';
 const children:unknown[]=[];
 const schemas=kind==='catalog'?(await listSchemas(rt,s,i,id,{limit:10},ctx)):null;
 if(schemas instanceof Denied)return schemas;
 const scopes=kind==='catalog'?schemas!.items.map(schema=>({catalog:id,schema:schema.name,description:schema.description??null})): [{catalog:parts[0]!,schema:parts[1]!,description:metadata.description??null}];
 for(const scope of scopes){
  const tables=await listTables(rt,s,i,scope.catalog,scope.schema,{limit:10},ctx);if(tables instanceof Denied)continue;
  const visible:unknown[]=[];
  for(const table of tables.items){const value=await getTable(rt,s,i,{catalog:scope.catalog,schema:scope.schema,table:table.name},ctx);if(value instanceof Denied)continue;const asset=await loadAsset(s,ws,table.dataset.id);if(value.classification==='restricted'||asset?.classification==='restricted')classification='restricted';visible.push({name:table.name,version:table.version});}
  children.push({...scope,tables:visible,truncated:tables.nextCursor!==null});
 }
 const content={kind,name:metadata.name,...(kind==='schema'?{catalog:parts[0]}:{}),description:metadata.description??null,owner:{id:target.ownerSubjectId,kind:target.ownerKind},createdAt:metadata.createdAt,metadataRevision:metadata.metadataRevision??1,children,truncated:schemas?.nextCursor!==null&&schemas?.nextCursor!==undefined};
 if(Buffer.byteLength(JSON.stringify(content))>48000)throw new Refusal(429,'quota_exceeded');
 return {resource:{...metadata.ref,version:'r'+(metadata.metadataRevision??1)},content,columns:[],classification,policyVersion:await currentPolicyVersion(s,ws,rt.policy.versionKey),locator:kind==='catalog'?`/v1/catalogs/${ctx.catalogScope?.catalogId??id}`:`/v1/catalogs/${ctx.catalogScope?.catalogId??parts[0]}/schemas/${parts[1]}`};
}
