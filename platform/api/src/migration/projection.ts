import { Denied, lockWorkspace } from '@datacube/catalog';
import type { CatalogContext, CatalogService } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import {Refusal} from '@datacube/contracts-ts';
import type {WorkspaceEntry} from '@datacube/contracts-ts';
import type {CursorKeyset} from '@datacube/search';
import {validateCursorKeyset} from '@datacube/search';
import { indexRemove, indexUpsert } from '@datacube/search';

export const migrationProjectKind = 'migration-project';
export const migrationOwnerWhere = 'tenant_id=$1 AND workspace_id=$2 AND owner_subject_id=$3 AND owner_kind=$4';
export function migrationOwnerScope(session: TenantSession, identity: ResolvedIdentity) {
  const principal = identity.principal;
  if (identity.delegate || principal.delegatedSubjectId) return null;
  return [session.tenantId, principal.workspaceId, principal.subjectId, principal.subjectKind] as const;
}

interface MigrationIndexRow {
  migration_id: string;
  name: string;
  owner_subject_id: string;
  parent_id: string;
  revision: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

const fields = 'migration_id,name,owner_subject_id,parent_id,revision,created_at,updated_at,deleted_at';
const entry = (workspaceId: string, row: MigrationIndexRow) => ({
  workspaceId, kind: migrationProjectKind, id: row.migration_id, title: row.name,
  version: 'r' + row.revision, snippet: 'Migration Project', sourceRevision: row.revision,
  ownerSubjectId: row.owner_subject_id, updatedAt: row.updated_at,
});

export async function indexMigrationProject(session: TenantSession, workspaceId: string, id: string) {
  const row = (await session.query<MigrationIndexRow>(
    `SELECT ${fields} FROM dados.migrations WHERE tenant_id=$1 AND workspace_id=$2 AND migration_id=$3`,
    [session.tenantId, workspaceId, id],
  )).rows[0];
  if (!row || row.deleted_at) await indexRemove(session, { workspaceId, kind: migrationProjectKind, id });
  else await indexUpsert(session, entry(workspaceId, row));
}

export async function rebuildMigrationProjectsSearch(session: TenantSession, workspaceId: string) {
  await lockWorkspace(session, workspaceId);
  const { rows } = await session.query<MigrationIndexRow>(
    `SELECT ${fields} FROM dados.migrations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL ORDER BY migration_id`,
    [session.tenantId, workspaceId],
  );
  for (const row of rows) await indexUpsert(session, entry(workspaceId, row));
  return rows.length;
}

/** Reading the owner Data: sujeito/kind exact, without delegation, living project and legible ancestry. */
async function visibleMigrationProject(catalog:CatalogService,session:TenantSession,identity:ResolvedIdentity,id:string,context:CatalogContext){
 const scope=migrationOwnerScope(session,identity);if(!scope)return null;
 const row=(await session.query<MigrationIndexRow>(`SELECT ${fields} FROM dados.migrations WHERE ${migrationOwnerWhere} AND migration_id=$5 AND deleted_at IS NULL`,[...scope,id])).rows[0];if(!row)return null;
 const folder=await catalog.readWorkspaceFolder(session,identity,row.parent_id,context);if(folder instanceof Denied)return null;
 return {row,folder};
}

export async function describeMigrationProject(catalog:CatalogService,session:TenantSession,identity:ResolvedIdentity,id:string,context:CatalogContext){
 const value=await visibleMigrationProject(catalog,session,identity,id,context);return value?{name:value.row.name,path:value.folder.path,ownerSubjectId:value.row.owner_subject_id}:null;
}

/** Internal read port for Workspace; content/analyses and ACL continue in the data owner. */
export async function migrationFolderEntriesAfter(catalog:CatalogService,session:TenantSession,identity:ResolvedIdentity,folderId:string,q:{limit:number;after?:CursorKeyset},context:CatalogContext):Promise<WorkspaceEntry[]|Denied>{
 if(!Number.isInteger(q.limit)||q.limit<1||q.limit>201)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);
 const scope=migrationOwnerScope(session,identity);if(!scope)return [];
 const folder=await catalog.readWorkspaceFolder(session,identity,folderId,context);if(folder instanceof Denied)return folder;
 let after=q.after?validateCursorKeyset(q.after):undefined;const items:WorkspaceEntry[]=[];
 for(let scanned=0;scanned<10000;){
  const size=Math.max(50,q.limit-items.length),rows=(await session.query<{migration_id:string;name:string}>(`SELECT migration_id,name FROM dados.migrations WHERE ${migrationOwnerWhere} AND parent_id=$5 AND deleted_at IS NULL
   AND ($6::text IS NULL OR (name COLLATE "C",'migration'::text COLLATE "C",migration_id COLLATE "C") > ($6::text COLLATE "C",$7::text COLLATE "C",$8::text COLLATE "C"))
   ORDER BY name COLLATE "C",migration_id COLLATE "C" LIMIT $9`,[...scope,folderId,after?.[0]??null,after?.[1]??null,after?.[2]??null,size])).rows;
  for(const candidate of rows){
   scanned++;after=[candidate.name,'migration',candidate.migration_id];const value=await visibleMigrationProject(catalog,session,identity,candidate.migration_id,context);if(!value||value.row.parent_id!==folderId)continue;
   const {row,folder:parent}=value;
   items.push({ref:{tenantId:session.tenantId,workspaceId:identity.principal.workspaceId,kind:migrationProjectKind,id:row.migration_id,version:'r'+row.revision},parent:parent.ref,kind:migrationProjectKind,name:row.name,ownerSubjectId:row.owner_subject_id,classification:'internal',revision:row.revision,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),path:parent.path.replace(/\/$/,'')+'/'+row.name,role:null});
   if(items.length===q.limit)return items;
  }
  if(rows.length<size)return items;
 }
 throw new Refusal(429,'quota_exceeded');
}
