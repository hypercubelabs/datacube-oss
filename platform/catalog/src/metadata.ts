// Editable metadata from Catalog Explorer (DAT-70). Comments do not change LogicalColumn: live next to the published schema
// and are only returned to columns that the reading decision has already authorized. Every mutation requires `write` in the
// resource that already controls the object (catalog, schema or dataset), CAS by revision and idempotent receipt.
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { record } from '@datacube/audit';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { Catalog, CatalogSchema, NamespaceMetadataRequest, TableColumnMetadata, TableColumnMetadataRequest, TableDetail, TableMetadataRequest } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import type { TableName } from './tables.ts';
import { getTable, tableAccess } from './tables.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef, catalogWorkspace } from './runtime.ts';
import { canUseCatalog, canUseSchema } from './namespace-use.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { schemaResourceId } from './names.ts';
import { validated } from './util.ts';
import { indexUpsert } from '@datacube/search';
import { transferCatalogOwner } from './ownership.ts';
import { certificationOf,writeCertification } from './certification.ts';
import { checkLegacyTagAssignments } from './governed-tags.ts';
import { readDirectPolicies,writeDirectPolicies,visibleDirectPolicies } from './direct-policies.ts';
import { renameNamespace,requireNamespaceManager } from './namespace-governance.ts';
import { catalogBindingAccess,resolveCanonicalCatalog } from '@datacube/policy';
import { catalogOwnerOrMetastoreAdmin } from './catalog-workspaces.ts';
import { touchTableMetadata } from './table-details.ts';

interface NamespaceRow { name: string; owner_subject_id: string; created_at: Date; description: string | null; metadata_revision: number; storage_root?: string | null }
interface TableRow { description: string | null; tags: string[]; metadata_revision: number }
interface ColumnRow { column_name: string; comment: string | null; tags: string[]; revision: number }

const conflict = () => new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
const checkedRevision = (value: number): number => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: 'invalid' }]);
  return value;
};
const catalogRef = (session: TenantSession, workspaceId: string, name: string) => resourceRef(session, workspaceId, 'catalog', name, 'v1');
const schemaRef = (session: TenantSession, workspaceId: string, catalog: string, schema: string) => resourceRef(session, workspaceId, 'schema', schemaResourceId(catalog, schema), 'v1');

function catalogValue(session: TenantSession, workspaceId: string, row: NamespaceRow): Catalog {
  return assertValid<Catalog>('Catalog', { ref: catalogRef(session, workspaceId, row.name), name: row.name, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), description: row.description, metadataRevision: row.metadata_revision });
}
function schemaValue(session: TenantSession, workspaceId: string, catalog: string, row: NamespaceRow): CatalogSchema {
  return assertValid<CatalogSchema>('CatalogSchema', { ref: schemaRef(session, workspaceId, catalog, row.name), catalog, name: row.name, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), description: row.description, metadataRevision: row.metadata_revision, ...(row.storage_root ? { storageRoot: row.storage_root } : {}) });
}

export async function getCatalogMetadata(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: string, context: CatalogContext): Promise<Catalog | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const row = await session.query<NamespaceRow>('SELECT catalog_name AS name, owner_subject_id, created_at, description, metadata_revision FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [session.tenantId, workspaceId, name]);
  if (!row.rows[0]) return hidden();
  const decision = await authorize(rt, session, identity, catalogRef(session, workspaceId, name), 'read', context);
  if(decision instanceof Denied){
    const scope=context.catalogScope??await resolveCanonicalCatalog(session,identity.principal.workspaceId,name);
    if(scope&&await catalogOwnerOrMetastoreAdmin(session,identity,scope))await record(session,{principal:identity.principal,operation:'catalog.metadata.control',resource:{kind:'catalog',id:scope.catalogId},decision:'allowed',policyVersion:'none',requestId:context.requestId,payload:{bindingRecovery:true}});
    // Who can use the catalog (USE CATALOG) sees its page, as in the tree.
    else if(!await canUseCatalog(rt,session,identity,workspaceId,name,context))return decision;
  }
  return {...catalogValue(session, workspaceId, row.rows[0]),certification:await certificationOf(session,workspaceId,'catalog',name)};
}

export async function getSchemaMetadata(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, catalog: string, name: string, context: CatalogContext): Promise<CatalogSchema | Denied> {
  const workspaceId = catalogWorkspace(identity,context);
  const row = await session.query<NamespaceRow>('SELECT schema_name AS name, owner_subject_id, created_at, description, metadata_revision, storage_root FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4', [session.tenantId, workspaceId, catalog, name]);
  if (!row.rows[0]) return hidden();
  const decision = await authorize(rt, session, identity, schemaRef(session, workspaceId, catalog, name), 'read', context);
  const usable = decision instanceof Denied && await canUseCatalog(rt, session, identity, workspaceId, catalog, context) && await canUseSchema(rt, session, identity, workspaceId, catalog, name, context);
  return decision instanceof Denied && !usable ? decision : {...schemaValue(session, workspaceId, catalog, row.rows[0]),certification:await certificationOf(session,workspaceId,'schema',schemaResourceId(catalog,name))};
}

/** E.T.ag, system tag, index and receipt are a single atomic mutation. */
async function namespaceMutation(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,kind:'catalog'|'schema',catalog:string,name:string,request:unknown,expected:number,key:string,context:CatalogContext):Promise<Catalog|CatalogSchema|Denied>{
 const workspaceId=catalogWorkspace(identity,context),id=kind==='catalog'?name:schemaResourceId(catalog,name);
 await session.query('SAVEPOINT catalog_namespace_metadata');
 try{
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${workspaceId}`]);
  const body=validated<NamespaceMetadataRequest>('NamespaceMetadataRequest',request,'body');
  checkedRevision(expected);const operation='catalog.'+kind+'.metadata.write',payload=digest({workspaceId,catalog,name,body,expected,...(workspaceId!==identity.principal.workspaceId?{consumerWorkspaceId:identity.principal.workspaceId}:{})});
  if(!await catalogBindingAccess(session,identity,resourceRef(session,workspaceId,kind,kind==='catalog'&&context.catalogScope?context.catalogScope.catalogName:id),'write'))throw new Refusal(403,'forbidden');
  const started=await beginIdempotent<Catalog|CatalogSchema>(session,identity.principal.subjectId,operation,key,payload);
  if(started.replay){
   const visible=await authorize(rt,session,identity,started.replay.ref,'read',context);
   await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');return visible instanceof Denied?visible:started.replay;
  }
  const table=kind==='catalog'?'catalogs':'schemas';
  const found=(await session.query<NamespaceRow>(`SELECT ${kind==='catalog'?'catalog_name':'schema_name'} AS name,owner_subject_id,created_at,description,metadata_revision${kind==='schema'?',storage_root':''} FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ${kind==='schema'?'AND schema_name=$4':''} FOR UPDATE`,kind==='catalog'?[session.tenantId,workspaceId,name]:[session.tenantId,workspaceId,catalog,name])).rows[0];
  if(!found){await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');return hidden();}
  const ref=resourceRef(session,workspaceId,kind,id),read=await authorize(rt,session,identity,ref,'read',context);
  if(read instanceof Denied){await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');return read;}
  const nextName=body.name??name,renamed=nextName!==name;
  if(body.name!==undefined)await requireNamespaceManager(rt,session,identity,kind,id,context);
  if(renamed){
   if(kind==='catalog'&&((await resolveCanonicalCatalog(session,workspaceId,nextName))||nextName!=='workspace'&&(await session.query('SELECT 1 FROM dados.catalog_aliases WHERE tenant_id=$1 AND alias=$2 AND catalog_id<>$3',[session.tenantId,nextName,context.catalogScope?.catalogId??''])).rowCount))throw conflict();
   const occupied=await session.query(`SELECT 1 FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ${kind==='schema'?'AND schema_name=$4':''}`,kind==='catalog'?[session.tenantId,workspaceId,nextName]:[session.tenantId,workspaceId,catalog,nextName]);
   if(occupied.rowCount)throw conflict();
  }
  if(body.certification===undefined&&body.owner===undefined&&body.name===undefined||body.description!==undefined&&body.description!==found.description){const write=await authorize(rt,session,identity,ref,'write',context);if(write instanceof Denied){await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');return write;}}
  if(found.metadata_revision!==expected)throw conflict();
  if(body.certification!==undefined)await writeCertification(rt,session,identity,kind,id,body.certification,key,context);
  const description=body.description===undefined?found.description:body.description;
  const params=kind==='catalog'?[session.tenantId,workspaceId,name,description]:[session.tenantId,workspaceId,catalog,description,name];
  await session.query(`UPDATE dados.${table} SET description=$4,metadata_revision=metadata_revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ${kind==='schema'?'AND schema_name=$5':''}`,params);
  const owner=body.owner===undefined?null:await transferCatalogOwner(rt,session,identity,kind,id,body.owner,context);
  if(renamed)await renameNamespace(rt,session,identity,{catalog:kind==='catalog'?name:catalog,...(kind==='schema'?{schema:name}:{})},nextName,context);
  const nextId=kind==='catalog'?nextName:schemaResourceId(catalog,nextName);
  const updated={...found,name:nextName,...(owner?{owner_subject_id:owner.id}:{}),description,metadata_revision:found.metadata_revision+1};
  const value={...(kind==='catalog'?catalogValue(session,workspaceId,updated):schemaValue(session,workspaceId,catalog,updated)),certification:await certificationOf(session,workspaceId,kind,nextId),...(renamed?{warnings:['Renaming resets lineage. Dependent references must use the new name.']}:{})};
  await indexUpsert(session,{workspaceId,kind,id:nextId,version:'v'+value.metadataRevision,title:nextName,snippet:value.description??kind,ownerSubjectId:value.ownerSubjectId,updatedAt:rt.now(),sourceRevision:value.metadataRevision??1,...(kind==='schema'?{path:catalog}:{}),authorization:{revalidateCheck:'catalog-namespace'}});
  await record(session,{principal:identity.principal,operation,resource:{kind,id},decision:'allowed',policyVersion:read.policyVersion,requestId:context.requestId,payload:{digest:payload,revision:value.metadataRevision}});
  await finishIdempotent(session,identity.principal.subjectId,operation,key,payload,value);
  await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');return value;
 }catch(error){if(!(error instanceof Refusal))throw error;await session.query('ROLLBACK TO SAVEPOINT catalog_namespace_metadata');await session.query('RELEASE SAVEPOINT catalog_namespace_metadata');await record(session,{principal:identity.principal,operation:'catalog.namespace.metadata.refused',resource:{kind,id},decision:'denied',policyVersion:'none',requestId:context.requestId,payload:{code:error.code}});return new Denied(error.status,error.code,error.details,error.extras);}
}
export async function updateCatalogMetadata(rt:Runtime,s:TenantSession,i:ResolvedIdentity,name:string,body:unknown,expected:number,key:string,ctx:CatalogContext):Promise<Catalog|Denied>{return await namespaceMutation(rt,s,i,'catalog',name,name,body,expected,key,ctx) as Catalog|Denied;}
export async function updateSchemaMetadata(rt:Runtime,s:TenantSession,i:ResolvedIdentity,catalog:string,name:string,body:unknown,expected:number,key:string,ctx:CatalogContext):Promise<CatalogSchema|Denied>{return await namespaceMutation(rt,s,i,'schema',catalog,name,body,expected,key,ctx) as CatalogSchema|Denied;}

export async function hydrateTableMetadata(session: TenantSession, name: TableName, detail: TableDetail): Promise<TableDetail> {
  const workspaceId = detail.dataset.workspaceId;
  const row = (await session.query<TableRow>('SELECT description,tags,metadata_revision FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [session.tenantId, workspaceId, name.catalog, name.schema, name.table])).rows[0];
  if (!row) return detail;
  const stored = (await session.query<ColumnRow>('SELECT column_name,comment,tags,revision FROM dados.table_column_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [session.tenantId, workspaceId, name.catalog, name.schema, name.table])).rows;
  const byColumn = new Map(stored.map(value => [value.column_name, value]));
  const columnMetadata = detail.columns.map(column => {
    const current = byColumn.get(column.name);
    return assertValid<TableColumnMetadata>('TableColumnMetadata', { name: column.name, comment: current?.comment ?? null, tags: current?.tags ?? [], revision: current?.revision ?? 1 });
  });
  return assertValid<TableDetail>('TableDetail', { ...detail, certification:await certificationOf(session,workspaceId,'dataset',detail.dataset.id),description: row.description, tags: row.tags, metadataRevision: row.metadata_revision, ...await (async()=>{const direct=await readDirectPolicies(session,workspaceId,detail.dataset.id,new Set(detail.columns.map(c=>c.name)));return {...direct,columnMetadata:columnMetadata.map(m=>{const mask=direct.columnMasks.find(x=>x.column===m.name);return {...m,mask:mask?{...(mask.functionName?{functionName:mask.functionName}:{}),...(mask.expression?{expression:mask.expression}:{}),using:mask.using??[]}:null};})};})() });
}

async function tableWriter(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, context: CatalogContext, write=true): Promise<{ detail: TableDetail; datasetId: string; policyVersion: string } | Denied> {
  const found = await tableAccess(rt, session, identity, name, context);
  if (found instanceof Denied) return found;
  const decision = write ? await authorize(rt, session, identity, resourceRef(session, catalogWorkspace(identity,context), 'dataset', found.datasetId), 'write', context) : found.access.decision;
  if (decision instanceof Denied) return decision;
  const detail = await getTable(rt, session, identity, name, context);
  return detail instanceof Denied ? detail : { detail, datasetId: found.datasetId, policyVersion: decision.policyVersion };
}

async function writeTableMetadata(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, request: unknown, expected: number, key: string, context: CatalogContext): Promise<TableDetail | Denied> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${catalogWorkspace(identity,context)}`]);
  const body = validated<TableMetadataRequest>('TableMetadataRequest', request, 'body');
  if(body.tags?.some(tag=>tag.startsWith('system.')))throw new Refusal(400,'invalid_schema');
  const writer = await tableWriter(rt, session, identity, name, context,false);
  if (writer instanceof Denied) return writer;
  if(!await catalogBindingAccess(session,identity,resourceRef(session,catalogWorkspace(identity,context),'dataset',writer.datasetId),'write'))return new Denied(403,'forbidden');
  // Direct filter and mask alone: the privilege is that of policy service (owner, or MANAGE + SELECT), not that of metadata writing.
  const directOnly=(body.rowFilter!==undefined||body.columnMasks!==undefined)&&body.description===undefined&&body.tags===undefined;
  const needsWrite=body.certification===undefined&&body.owner===undefined&&!directOnly||body.description!==undefined&&body.description!==writer.detail.description||body.tags!==undefined&&digest(body.tags)!==digest(writer.detail.tags??[]);
  if(needsWrite){const write=await authorize(rt,session,identity,resourceRef(session,catalogWorkspace(identity,context),'dataset',writer.datasetId),'write',context);if(write instanceof Denied)return write;}
  if(body.tags)await checkLegacyTagAssignments(session,identity,rt.policy,'dataset',writer.datasetId,body.tags,context,catalogWorkspace(identity,context));
  checkedRevision(expected);
  const payload = digest({ workspaceId: catalogWorkspace(identity,context), name, body, expected,...(catalogWorkspace(identity,context)!==identity.principal.workspaceId?{consumerWorkspaceId:identity.principal.workspaceId}:{}) });
  const started = await beginIdempotent<TableDetail>(session, identity.principal.subjectId, 'catalog.table.metadata.write', key, payload);
  if (started.replay) {
    const allowed = new Set(writer.detail.columns.map(column => column.name));
    return assertValid<TableDetail>('TableDetail', { ...started.replay, columns: started.replay.columns.filter(column => allowed.has(column.name)), columnMetadata: (started.replay.columnMetadata ?? []).filter(column => allowed.has(column.name)),...visibleDirectPolicies(started.replay,allowed) });
  }
  // Same order as DROP and tag writing: active before table name.
  await withWorkspaceScope(session,catalogWorkspace(identity,context),()=>session.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 FOR UPDATE',[session.tenantId,catalogWorkspace(identity,context),writer.datasetId]));
  const locked=(await session.query<TableRow>('SELECT description,tags,metadata_revision FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5 FOR UPDATE',[session.tenantId,catalogWorkspace(identity,context),name.catalog,name.schema,name.table])).rows[0];
  if(!locked||locked.metadata_revision!==expected)throw conflict();
  await writeDirectPolicies(rt,session,identity,writer.datasetId,body,key,context);
  if(body.certification!==undefined)await writeCertification(rt,session,identity,'dataset',writer.datasetId,body.certification,key,context);
  if(body.owner!==undefined){const owner=await transferCatalogOwner(rt,session,identity,'dataset',writer.datasetId,body.owner,context);writer.detail={...writer.detail,ownerSubjectId:owner.id};}
  const result = await session.query<TableRow>('UPDATE dados.table_names SET description=$6,tags=$7,metadata_revision=metadata_revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5 AND metadata_revision=$8 RETURNING description,tags,metadata_revision', [session.tenantId, catalogWorkspace(identity,context), name.catalog, name.schema, name.table, body.description===undefined?locked.description:body.description, body.tags??locked.tags, expected]);
  if (!result.rows[0]) throw conflict();
  const metadataAt=rt.now();
  await touchTableMetadata(session,catalogWorkspace(identity,context),writer.datasetId,identity.principal.subjectId,metadataAt);
  writer.detail={...writer.detail,updatedBy:identity.principal.subjectId,updatedAt:metadataAt.toISOString()};
  const value = await hydrateTableMetadata(session, name, writer.detail);
  await record(session, { principal: identity.principal, operation: 'catalog.table.metadata.write', resource: { kind: 'dataset', id: writer.datasetId, version: 'current' }, decision: 'allowed', policyVersion: writer.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: body });
  await finishIdempotent(session, identity.principal.subjectId, 'catalog.table.metadata.write', key, payload, value);
  return value;
}

/** A refusal in the mask batch does not confirm half of PUT; the refusal event survives the batch rollback. */
export async function updateTableMetadata(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,name:TableName,body:unknown,expected:number,key:string,context:CatalogContext):Promise<TableDetail|Denied>{
  await session.query('SAVEPOINT catalog_table_metadata');
  try{const result=await writeTableMetadata(rt,session,identity,name,body,expected,key,context);await session.query('RELEASE SAVEPOINT catalog_table_metadata');return result;}
  catch(error){if(!(error instanceof Refusal))throw error;await session.query('ROLLBACK TO SAVEPOINT catalog_table_metadata');await session.query('RELEASE SAVEPOINT catalog_table_metadata');
    await record(session,{principal:identity.principal,operation:'catalog.table.metadata.refused',resource:{kind:'table',id:digest(name).slice(7)},decision:'denied',policyVersion:'none',requestId:context.requestId,payload:{code:error.code}});
    return new Denied(error.status,error.code,error.details,error.extras);
  }
}

export async function updateColumnMetadata(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, name: TableName, column: string, request: unknown, expected: number, key: string, context: CatalogContext): Promise<TableColumnMetadata | Denied> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\nmetastore`]);await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${session.tenantId}\n${catalogWorkspace(identity,context)}`]);
  const body = validated<TableColumnMetadataRequest>('TableColumnMetadataRequest', request, 'body');
  if(body.tags.some(tag=>tag.startsWith('system.')))throw new Refusal(400,'invalid_schema');
  const writer = await tableWriter(rt, session, identity, name, context);
  if (writer instanceof Denied) return writer;
  if (!writer.detail.columns.some(value => value.name === column)) return hidden();
  await checkLegacyTagAssignments(session,identity,rt.policy,'column',writer.datasetId+'#'+column,body.tags,context,catalogWorkspace(identity,context));
  // Same order of shared route: table, then column and tag document.
  await session.query('SELECT 1 FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 FOR UPDATE',[session.tenantId,catalogWorkspace(identity,context),writer.datasetId]);
  checkedRevision(expected);
  const payload = digest({ workspaceId: catalogWorkspace(identity,context), name, column, body, expected,...(catalogWorkspace(identity,context)!==identity.principal.workspaceId?{consumerWorkspaceId:identity.principal.workspaceId}:{}) });
  const started = await beginIdempotent<TableColumnMetadata>(session, identity.principal.subjectId, 'catalog.table.column-metadata.write', key, payload);
  if (started.replay) return started.replay;
  const assigned=(await session.query<{n:string}>(`SELECT coalesce(sum(jsonb_array_length(value->'tags')),0)::text AS n FROM fundacao.object_metadata
    WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='column' AND section='tags' AND resource_id<>$3 AND starts_with(resource_id,$4)`,[session.tenantId,catalogWorkspace(identity,context),writer.datasetId+'#'+column,writer.datasetId+'#'])).rows[0]!;
  if(Number(assigned.n)+body.tags.length>1000)throw new Refusal(400,'invalid_schema',[{field:'tags',reason:'invalid'}]);
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`table-column-metadata\n${session.tenantId}\n${catalogWorkspace(identity,context)}\n${name.catalog}.${name.schema}.${name.table}.${column}`]);
  const current = (await session.query<ColumnRow>('SELECT column_name,comment,tags,revision FROM dados.table_column_metadata WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5 AND column_name=$6', [session.tenantId, catalogWorkspace(identity,context), name.catalog, name.schema, name.table, column])).rows[0];
  if ((current?.revision ?? 1) !== expected) throw conflict();
  const result = await session.query<ColumnRow>(`INSERT INTO dados.table_column_metadata (tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name,comment,tags,revision,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,2,$9)
    ON CONFLICT (tenant_id,workspace_id,catalog_name,schema_name,table_name,column_name) DO UPDATE SET comment=EXCLUDED.comment,tags=EXCLUDED.tags,revision=dados.table_column_metadata.revision+1,updated_at=EXCLUDED.updated_at
    RETURNING column_name,comment,tags,revision`, [session.tenantId, catalogWorkspace(identity,context), name.catalog, name.schema, name.table, column, body.comment, body.tags, rt.now()]);
  const value = assertValid<TableColumnMetadata>('TableColumnMetadata', { name: column, comment: result.rows[0]!.comment, tags: result.rows[0]!.tags, revision: result.rows[0]!.revision });
  await touchTableMetadata(session,catalogWorkspace(identity,context),writer.datasetId,identity.principal.subjectId,rt.now());
  await record(session, { principal: identity.principal, operation: 'catalog.table.column-metadata.write', resource: { kind: 'dataset', id: writer.datasetId, version: 'current' }, decision: 'allowed', policyVersion: writer.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { column, ...body } });
  await finishIdempotent(session, identity.principal.subjectId, 'catalog.table.column-metadata.write', key, payload, value);
  return value;
}
