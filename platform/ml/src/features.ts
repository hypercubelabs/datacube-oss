import {randomUUID} from 'node:crypto';
import {Denied,hidden} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {digest,Refusal} from '@datacube/contracts-ts';
import type {FeatureSource,FeatureConfig,FeatureDefinition,FeaturePage,FeatureRequest,FeatureCommand,FeatureSourceRequest,LogicalColumn,ResourceRef} from '@datacube/contracts-ts';
import type {Dependencies} from './model-namespace.ts';
import {locks,permit,namespace} from './model-namespace.ts';
import {trackingInput as input,trackingInvalid as invalid,trackingConflict as conflict,checkTrackingRevision,checkTrackingName,checkTrackingKeys,mustTracking,trackingStart,trackingFinish} from './tracking-common.ts';
import {trackingCursor,trackingLimit,trackingPage} from './tracking-pages.ts';
interface Row{feature_id:string;home_folder:string;kind:FeatureConfig['kind'];name:string;config:FeatureConfig;column_types:LogicalColumn[];description:string;tags:FeatureDefinition['tags'];owner_subject_id:string;created_by:string;created_at:Date;updated_at:Date;revision:number;deleted_at:Date|null;}
export type FeatureQuery={kind?:'table'|'view'|'service';q?:string;catalog?:string;schema?:string;tag?:string;mine?:boolean;trash?:boolean;sort?:'relevance'|'popularity';limit?:number;cursor?:string};
/** DAT-248 (MLX-07): use of the source tables, by dataset (readable person wants in the last 30 days, the source of insights and search). */
export type FeaturePopularity=(s:TenantSession,i:ResolvedIdentity,c:CatalogContext)=>Promise<ReadonlyMap<string,number>>;
const ref=(s:TenantSession,i:ResolvedIdentity,r:Row):ResourceRef=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'feature-definition',id:r.feature_id,version:'r'+r.revision});
const row=async(s:TenantSession,ws:string,id:string,lock=false)=>(await s.query<Row>(`SELECT * FROM tess.feature_definitions f WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3 AND NOT EXISTS(SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=f.tenant_id AND l.workspace_id=f.workspace_id AND l.resource_kind='feature-definition' AND l.resource_id=f.feature_id)${lock?' FOR UPDATE':''}`,[s.tenantId,ws,id])).rows[0]??null;
const unique=(values:string[])=>new Set(values).size===values.length;
export function createFeaturesService(d:Dependencies&{popularity?:FeaturePopularity|undefined}){
 async function source(s:TenantSession,i:ResolvedIdentity,config:Exclude<FeatureConfig,{kind:'service'}>['source'],c:CatalogContext):Promise<FeatureSource|Denied>{
  const p=config.dataset,ws=i.principal.workspaceId;if(p.kind!=='dataset'||p.tenantId!==s.tenantId||p.workspaceId!==ws||config.snapshot.resource.kind!=='dataset'||config.snapshot.resource.id!==p.id||config.snapshot.resource.tenantId!==s.tenantId||config.snapshot.resource.workspaceId!==ws)return hidden();
  const name=await d.catalog.tableOfDataset(s,ws,p.id);if(!name)return hidden();const table=await d.catalog.getTable(s,i,name,{...c,includeStorageDetails:false});if(table instanceof Denied||table.tableId!==config.tableId||table.dataset.id!==p.id)return hidden();
  return {table:name,tableId:config.tableId,dataset:table.dataset,snapshot:table.snapshot,columns:table.columns};
 }
 async function read(s:TenantSession,i:ResolvedIdentity,id:string,c:CatalogContext,trash=false,op='read',lock=false):Promise<FeatureDefinition|Denied>{
  const ws=i.principal.workspaceId,r=await row(s,ws,id,lock);if(!r||!!r.deleted_at!==trash)return hidden();const parent=await namespace(d,s,i,{registry:'workspace',catalog_name:null,schema_name:null,folder_id:r.home_folder,namespace_generation:r.home_folder},op,c);if(parent instanceof Denied)return parent;
  if(!(await permit(d,s,i,ref(s,i,r),'read',c)).allow||op!=='read'&&!(await permit(d,s,i,ref(s,i,r),op,c)).allow)return hidden();
  let src:FeatureSource|null=null,state:FeatureDefinition['state']='registered',entities:string[]=[],features:LogicalColumn[]=[],members:FeatureDefinition['members']=[];
  if(r.config.kind==='service'){
   for(const m of r.config.members){const targetRow=await row(s,ws,m.definitionId);if(!targetRow||targetRow.kind!=='view')return hidden();const target=await read(s,i,m.definitionId,c);if(target instanceof Denied)return hidden();const chosen=m.columns.map(key=>target.features.find(f=>f.name===key));if(chosen.some(v=>!v))return hidden();if(target.revision!==m.revision||target.state==='stale')state='stale';members.push({ref:target.ref,selectedRevision:m.revision,name:target.name,entities:target.entities,features:chosen as LogicalColumn[]});}
  }else{
   const actual=await source(s,i,r.config.source,c);if(actual instanceof Denied)return actual;src=actual;entities=r.config.entities;
   const names=[...entities,...r.config.features.map(f=>f.column)];if(names.some(name=>!src!.columns.some(c=>c.name===name)))return hidden();
   features=r.config.features.map(f=>({...src!.columns.find(c=>c.name===f.column)!,name:f.name}));
   const types=names.map(name=>src!.columns.find(c=>c.name===name)!);if(digest(types)!==digest(r.column_types)||digest(src.snapshot)!==digest(r.config.source.snapshot)||digest(src.dataset)!==digest(r.config.source.dataset))state='stale';
  }
  const canEdit=!(await namespace(d,s,i,{registry:'workspace',catalog_name:null,schema_name:null,folder_id:r.home_folder,namespace_generation:r.home_folder},'write',c) instanceof Denied)&&(await permit(d,s,i,ref(s,i,r),'write',c)).allow;
  return {ref:ref(s,i,r),kind:r.kind,name:r.name,description:r.description,tags:r.tags,home:{tenantId:s.tenantId,workspaceId:ws,kind:'folder',id:r.home_folder,version:'r1'},location:parent.location,ownerSubjectId:r.owner_subject_id,createdBy:r.created_by,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString(),revision:r.revision,state,source:src,selectedSnapshot:r.config.kind==='service'?null:r.config.source.snapshot,entities,features,members,canEdit,deletedAt:r.deleted_at?.toISOString()??null};
 }
 async function validate(s:TenantSession,i:ResolvedIdentity,config:FeatureConfig,c:CatalogContext):Promise<LogicalColumn[]|Denied>{
  if(config.kind==='service'){if(!unique(config.members.map(m=>m.definitionId)))throw invalid('members');for(const m of config.members){if(!unique(m.columns))throw invalid('members');const target=await read(s,i,m.definitionId,c);if(target instanceof Denied)return target;if(target.kind!=='view'||target.state!=='registered'||target.revision!==m.revision)throw conflict('members');if(m.columns.some(name=>!target.features.some(col=>col.name===name)))throw invalid('columns');}return [];}
  const src=await source(s,i,config.source,c);if(src instanceof Denied)return src;if(digest(src.dataset)!==digest(config.source.dataset)||digest(src.snapshot)!==digest(config.source.snapshot))throw conflict('source');
  if(!unique(config.entities)||!unique(config.features.map(f=>f.name))||config.features.some(f=>config.entities.includes(f.name)))throw invalid('columns');
  const names=[...config.entities,...config.features.map(f=>f.column)],cols=names.map(name=>src.columns.find(col=>col.name===name));if(cols.some(col=>!col)||config.entities.some(name=>src.columns.find(c=>c.name===name)!.nullable))throw invalid('entities');
  return cols as LogicalColumn[];
 }
 // Order Relevance (DAT-263), the frame Features of the reference: the definitions of the person himself first, then the changed last, then the name.
 // Popularity (DAT-248, MLX-07): before, the use of the source table (readable wishes of the last 30 days); tie follows Relevance.
 async function list(s:TenantSession,i:ResolvedIdentity,q:FeatureQuery,c:CatalogContext,consumer?:string):Promise<FeaturePage>{
  const limit=trackingLimit(q.limit),ws=i.principal.workspaceId;if((q.q?.length??0)>1024)throw invalid('q');if(q.sort!==undefined&&!['relevance','popularity'].includes(q.sort))throw invalid('sort');
  if(q.sort==='popularity'&&!d.popularity)throw new Refusal(503,'dependency_unavailable');
  const usage=q.sort==='popularity'?[...(await d.popularity!(s,i,c))].filter(([,n])=>n>0):[];
  const cursor=await trackingCursor(d,s,i,{family:'features',...q,cursor:undefined,consumer,limit},q.cursor),page=await trackingPage(limit,cursor.offset,async(offset,size)=>(await s.query<{feature_id:string}>(`SELECT feature_id FROM tess.feature_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND (deleted_at IS NOT NULL)=$3 AND ($4::text IS NULL OR kind=$4) AND (NOT $5::boolean OR owner_subject_id=$6) ORDER BY (SELECT coalesce(max(u.n),0) FROM unnest($9::text[],$10::bigint[]) u(id,n) WHERE u.id=config->'source'->'dataset'->>'id') DESC,owner_subject_id=$6 DESC,updated_at DESC,lower(name),feature_id LIMIT $7 OFFSET $8`,[s.tenantId,ws,!!q.trash,consumer?'service':q.kind??null,!!q.mine,i.principal.subjectId,size,offset,usage.map(([id])=>id),usage.map(([,n])=>n)])).rows,async item=>{const value=await read(s,i,item.feature_id,c,!!q.trash);if(value instanceof Denied)return null;if(consumer&&!value.members.some(m=>m.ref.id===consumer))return null;const text=[value.name,value.description,...value.features.map(f=>f.name),...(value.source?[Object.values(value.source.table).join('.')]:[])].join(' ').toLowerCase();if(q.q&&!text.includes(q.q.toLowerCase())||q.catalog&&value.source?.table.catalog!==q.catalog||q.schema&&value.source?.table.schema!==q.schema||q.tag&&!value.tags.some(t=>t.key===q.tag))return null;return value;});return {items:page.items,nextCursor:page.more?cursor.next(page.offset):null};
 }
 return {
  get:read,list,
  async resolve(s:TenantSession,i:ResolvedIdentity,body:unknown,c:CatalogContext):Promise<FeatureSource|Denied>{const request=input<FeatureSourceRequest>('FeatureSourceRequest',body),v=await d.catalog.getTable(s,i,request.table,{...c,includeStorageDetails:false});return v instanceof Denied||!v.tableId?hidden():{table:request.table,tableId:v.tableId,dataset:v.dataset,snapshot:v.snapshot,columns:v.columns};},
  async consumers(s:TenantSession,i:ResolvedIdentity,id:string,q:FeatureQuery,c:CatalogContext):Promise<FeaturePage|Denied>{if(await read(s,i,id,c) instanceof Denied)return hidden();return list(s,i,q,c,id);},
  async create(s:TenantSession,i:ResolvedIdentity,body:unknown,key:string,c:CatalogContext):Promise<FeatureDefinition|Denied>{
   const v=input<FeatureRequest>('FeatureRequest',body);checkTrackingName(v.name);checkTrackingKeys(v.tags??[],'tags',true);await locks(s,i);const tree=await d.catalog.workspaceTree(s,i,c);if(tree instanceof Denied||!tree.home||!(await permit(d,s,i,tree.home.ref,'write',c)).allow)return hidden();
   const op='ml.feature.create',started=await trackingStart<{id:string}>(s,i,op,key,{input:v});if(started.replay)return read(s,i,started.replay.id,c,false,'write');
   const types=await validate(s,i,v.config,c);if(types instanceof Denied)return types;const ws=i.principal.workspaceId;if((await s.query('SELECT 1 FROM tess.feature_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND deleted_at IS NULL',[s.tenantId,ws,tree.home.ref.id,v.name])).rowCount)throw conflict('name');
   const id='ft-'+randomUUID();await s.query('INSERT INTO tess.feature_definitions(tenant_id,workspace_id,feature_id,home_folder,kind,name,config,column_types,description,tags,owner_subject_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)',[s.tenantId,ws,id,tree.home.ref.id,v.config.kind,v.name,JSON.stringify(v.config),JSON.stringify(types),v.description??'',JSON.stringify(v.tags??[]),i.principal.subjectId]);const result=mustTracking(await read(s,i,id,c));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'feature-definition',id},(await permit(d,s,i,result.ref,'write',c)).policyVersion,c);return result;
  },
  async command(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,c:CatalogContext):Promise<FeatureDefinition|Denied>{
   const v=input<FeatureCommand>('FeatureCommand',body);checkTrackingRevision(expected);await locks(s,i);const ws=i.principal.workspaceId,before=await row(s,ws,id),deleted=!!before?.deleted_at,a=await read(s,i,id,c,['trash','restore'].includes(v.op)?deleted:false,'write',true);if(a instanceof Denied)return a;
   const op='ml.feature.command',started=await trackingStart<{id:string}>(s,i,op,key,{id,input:v,expected});if(started.replay)return a;if(a.revision!==expected||deleted!==(v.op==='restore'))throw conflict();
   if(v.op==='replace'){if(v.config.kind!==a.kind)throw invalid('kind');const types=await validate(s,i,v.config,c);if(types instanceof Denied)return types;await s.query('UPDATE tess.feature_definitions SET config=$4,column_types=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3',[s.tenantId,ws,id,JSON.stringify(v.config),JSON.stringify(types)]);}
   else if(v.op==='update'){const name=v.name??a.name;checkTrackingName(name);checkTrackingKeys(v.tags??[],'tags',true);if((await s.query('SELECT 1 FROM tess.feature_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND feature_id<>$5 AND deleted_at IS NULL',[s.tenantId,ws,a.home.id,name,id])).rowCount)throw conflict('name');await s.query('UPDATE tess.feature_definitions SET name=$4,description=$5,tags=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3',[s.tenantId,ws,id,name,v.description??a.description,JSON.stringify(v.tags??a.tags)]);}
   else if(v.op==='trash')await s.query('UPDATE tess.feature_definitions SET deleted_at=clock_timestamp(),deleted_by=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3',[s.tenantId,ws,id,i.principal.subjectId]);
   else{if((await s.query('SELECT 1 FROM tess.feature_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND home_folder=$3 AND lower(name)=lower($4) AND deleted_at IS NULL',[s.tenantId,ws,a.home.id,a.name])).rowCount)throw conflict('name');await s.query('UPDATE tess.feature_definitions SET deleted_at=NULL,deleted_by=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3',[s.tenantId,ws,id]);}
   await s.query('UPDATE tess.feature_definitions SET revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND feature_id=$3',[s.tenantId,ws,id]);const result=mustTracking(await read(s,i,id,c,v.op==='trash'));await trackingFinish(s,i,op,key,started.hash,{id},{kind:'feature-definition',id},(await permit(d,s,i,result.ref,'write',c)).policyVersion,c);return result;
  }
 };
}
export type FeaturesService=ReturnType<typeof createFeaturesService>;
