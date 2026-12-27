// Metadata for the permission API composition. The Foundation decides to access; the Catalogue continues to own the assets and schemas.
import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type { PermissionKind, PermissionTarget } from '@datacube/policy';
import { resolveCanonicalCatalog } from '@datacube/policy';
import { loadAsset } from './assets.ts';
import { datasetHeadDetail } from './datasets.ts';
import { loadCatalog, loadSchema } from './namespaces.ts';

/** Target of permission of a workspace `ws` resource, which may not be that of identity (linked catalog of another workspace): explicit account reading (DAT-248 3b). */
export function catalogPermissionTarget(s: TenantSession, ws: string, kind: PermissionKind, id: string): Promise<PermissionTarget | null> {
  return withAccountScope(s, () => catalogPermissionTargetIn(s, ws, kind, id));
}
async function catalogPermissionTargetIn(s: TenantSession, ws: string, kind: PermissionKind, id: string): Promise<PermissionTarget | null> {
  if (kind === 'alert') return null;
  if(kind==='catalog'||kind==='schema'){
    const parts=id.split('.');if(kind==='schema'&&parts.length!==2)return null;
    const scope=await resolveCanonicalCatalog(s,ws,parts[0]!);
    if(!scope)return null;
    ws=scope.storageWorkspaceId;id=scope.catalogName+(kind==='schema'?'.'+parts[1]:'');
  }else if(kind==='dataset'&&!await loadAsset(s,ws,id)){
    if((await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,id])).rows.length)return null;
    const rows=(await s.query<{workspace_id:string}>('SELECT workspace_id FROM dados.table_names WHERE tenant_id=$1 AND dataset_id=$2 LIMIT 2',[s.tenantId,id])).rows;
    if(rows.length!==1)return null;
    ws=rows[0]!.workspace_id;
  }
  if ((await s.query('SELECT 1 FROM fundacao.deletion_ledger WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=$4', [s.tenantId,ws,kind,id])).rows.length) return null;
  let owner: string, revision: string;let ownerKind:PermissionTarget['ownerKind']=null;
  let columns: string[] = [];
  if (kind === 'catalog' || kind === 'schema') {
    const parts = id.split('.');
    if (kind === 'schema' && parts.length !== 2) return null;
    const row = kind === 'catalog' ? await loadCatalog(s, ws, id) : await loadSchema(s, ws, parts[0]!, parts[1]!);
    if (!row) return null;
    owner = row.owner_subject_id;ownerKind=row.owner_kind??null;
    revision = row.created_at.toISOString();
    // Foreign table and shared table (DAT-248, CON-05/CON-06) have no snapshot: the columns come from their record, otherwise the SELECT granted here would leave without column.
    columns = (await s.query<{ name: string }>(`SELECT DISTINCT col->>'name' AS name FROM dados.table_names n
      JOIN LATERAL ((SELECT schema_def->'columns' AS cols FROM dados.datasets d WHERE d.tenant_id=n.tenant_id AND d.workspace_id=n.workspace_id AND d.dataset_id=n.dataset_id ORDER BY version_no DESC LIMIT 1)
        UNION ALL SELECT f.columns FROM dados.foreign_tables f WHERE f.tenant_id=n.tenant_id AND f.workspace_id=n.workspace_id AND f.dataset_id=n.dataset_id
        UNION ALL SELECT st.columns FROM dados.open_sharing_tables st WHERE st.tenant_id=n.tenant_id AND st.workspace_id=n.workspace_id AND st.dataset_id=n.dataset_id) d ON true
      CROSS JOIN LATERAL jsonb_array_elements(d.cols) col
      WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND n.catalog_name=$3 AND ($4::text IS NULL OR n.schema_name=$4) ORDER BY name`, [s.tenantId,ws,kind === 'catalog' ? id : parts[0],kind === 'catalog' ? null : parts[1]])).rows.map(r => r.name);
  } else {
    const asset = await loadAsset(s, ws, id);
    if (!asset || asset.kind !== kind) return null;
    const alive = await s.query('SELECT 1 FROM fundacao.asset_policy_targets($1,$2,$3,$4,\'read\') WHERE kind=$3 AND id=$4', [s.tenantId,ws,kind,id]);
    if (!alive.rows.length) return null;
    owner = asset.owner_subject_id;ownerKind=(await s.query<{owner_kind:PermissionTarget['ownerKind']}>('SELECT owner_kind FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,id])).rows[0]?.owner_kind??null;
    revision = `${asset.revision}:${asset.parent_id ?? ''}`;
    if (kind === 'dataset') columns = (await datasetHeadDetail(s, ws, id))?.schema.columns.map(col => col.name) ?? [];
    // Dataset without snapshot: foreign or shared table, whose columns live in their record (DAT-248, CON-05/CON-06).
    if (kind === 'dataset' && !columns.length) columns = (await s.query<{ name: string }>(`SELECT DISTINCT col->>'name' AS name FROM (
      SELECT f.columns FROM dados.foreign_tables f WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.dataset_id=$3
      UNION ALL SELECT st.columns FROM dados.open_sharing_tables st WHERE st.tenant_id=$1 AND st.workspace_id=$2 AND st.dataset_id=$3) t CROSS JOIN LATERAL jsonb_array_elements(t.columns) col ORDER BY name`, [s.tenantId,ws,id])).rows.map(r => r.name);
    if (kind === 'folder') columns = (await s.query<{ name: string }>(`WITH RECURSIVE children AS (
      SELECT asset_id, kind FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND deleted_at IS NULL
      UNION SELECT a.asset_id,a.kind FROM fundacao.assets a JOIN children c ON a.parent_id=c.asset_id
        WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL
    ) SELECT DISTINCT col->>'name' AS name FROM children c JOIN LATERAL (
      SELECT schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=c.asset_id ORDER BY version_no DESC LIMIT 1
    ) d ON c.kind='dataset' CROSS JOIN LATERAL jsonb_array_elements(d.schema_def->'columns') col ORDER BY name`, [s.tenantId,ws,id])).rows.map(r => r.name);
  }
  const member = (await s.query<{ subject_kind: 'human' | 'service' }>('SELECT subject_kind FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3', [s.tenantId,ws,owner])).rows[0];
  return { id,workspaceId:ws,ownerSubjectId: owner, ownerKind: ownerKind??member?.subject_kind ?? 'human', resourceKind: kind, revision, columns };
}
