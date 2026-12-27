// DAT-248 (SRH-02, GOV-01): models registered in the global search and Discover, by the same index of metric views (#434). The guard index name, short
// description, owner and local (catalogo.schema); the revalidation port (searchModel) checks at the time of the search what the GET would show: schema
// readable and model rule. Trash and schema removal take the index template; restore returns it.
import {Denied} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {indexRemoveMany,indexUpsert} from '@datacube/search';
import {modelRow,modelRef} from './model-store.ts';
import type {ModelRow} from './model-store.ts';
import {namespace,permit} from './model-namespace.ts';
import type {Dependencies} from './model-namespace.ts';

export const modelSearchKind='model';
const identifier=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const entry=(ws:string,row:ModelRow)=>({workspaceId:ws,kind:modelSearchKind,id:row.model_id,version:'r'+row.revision,title:row.name,snippet:row.description.slice(0,500)||'model',ownerSubjectId:row.owner_subject_id,path:`${row.catalog_name}.${row.schema_name}`,updatedAt:row.updated_at,sourceRevision:row.revision});
/** Saves (or takes off) the model in the index after each writer of the owner. */
export async function indexModel(s:TenantSession,ws:string,id:string):Promise<void>{
 const row=await modelRow(s,ws,id);
 if(!row||row.deleted_at||row.registry!=='catalog')await indexRemoveMany(s,{workspaceId:ws,kind:modelSearchKind,ids:[id]});
 else await indexUpsert(s,entry(ws,row));
}
/** The models of a catalog (or schema) after renaming or removing namespace. */
export async function indexNamespaceModels(s:TenantSession,ws:string,catalog:string,schema:string|null):Promise<void>{
 const rows=(await s.query<{model_id:string}>("SELECT model_id FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry='catalog' AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) ORDER BY model_id",[s.tenantId,ws,catalog,schema])).rows;
 for(const row of rows)await indexModel(s,ws,row.model_id);
}
/** Index reconstruction: the living models of workspace. */
export async function rebuildSearchIndex(s:TenantSession,ws:string):Promise<number>{
 const rows=(await s.query<ModelRow>("SELECT * FROM tess.registered_models WHERE tenant_id=$1 AND workspace_id=$2 AND registry='catalog' AND deleted_at IS NULL ORDER BY model_id",[s.tenantId,ws])).rows;
 for(const row of rows)await indexUpsert(s,entry(ws,row));
 return rows.length;
}
/** Search revalidation port: what the GET model would show (readable schema and model rule), or null. */
export async function searchModel(d:Pick<Dependencies,'catalog'|'policy'>,s:TenantSession,i:ResolvedIdentity,id:string,ctx:CatalogContext):Promise<{name:string;location:string;ownerSubjectId:string;tags:ModelRow['tags']}|null>{
 if(!identifier.test(id))return null;
 const row=await modelRow(s,i.principal.workspaceId,id);if(!row||row.deleted_at||row.registry!=='catalog')return null;
 const deps={...d,cursorKey:new Uint8Array()} as Dependencies,parent=await namespace(deps,s,i,row,'read',ctx);if(parent instanceof Denied)return null;
 if(!(await permit(deps,s,i,modelRef(s.tenantId,i.principal.workspaceId,row),'read',ctx)).allow)return null;
 return {name:row.name,location:parent.location,ownerSubjectId:row.owner_subject_id,tags:row.tags};
}
