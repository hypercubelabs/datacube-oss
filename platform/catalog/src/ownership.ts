import { record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspaceActorExists } from '@datacube/identity';
import { currentPolicyVersion, decideCatalogAndAudit,catalogBindingAccess, operationsFor, ownsPermissionTargetAt, ownerReadPolicyId, publishPolicy } from '@datacube/policy';
import type { PermissionKind } from '@datacube/policy';
import { loadAsset, syncAssetIndex } from './assets.ts';
import { isMetastoreAdmin, bumpGovernance } from './governed-tags.ts';
import type { DataPolicyRow } from './data-policies.ts';
import { catalogPermissionTarget } from './permissions.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { catalogWorkspace } from './runtime.ts';

export type CatalogOwner = { kind: 'human' | 'service' | 'group'; id: string };
const denied = () => new Refusal(403, 'forbidden');
const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'owner', reason: 'invalid' }]);

async function recipient(s: TenantSession, ws: string, raw: string | CatalogOwner): Promise<CatalogOwner> {
  if (typeof raw !== 'string') {
    if (!await workspaceActorExists(s, ws, raw.kind, raw.id)) throw invalid();
    return raw;
  }
  const matches: CatalogOwner[] = [];
  for (const kind of ['human', 'service', 'group'] as const) if (await workspaceActorExists(s, ws, kind, raw)) matches.push({ kind, id: raw });
  // A group and person id may coincide: in these cases the caller needs to indicate the type.
  if (matches.length !== 1) throw invalid();
  return matches[0]!;
}

/** Use by the PUT of the catalog. The caller maintains the object lock and the CAS of the external mutation. */
export async function transferCatalogOwner(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: 'catalog' | 'schema' | 'dataset', id: string, raw: string | CatalogOwner, ctx: CatalogContext): Promise<CatalogOwner> {
  const ws = catalogWorkspace(i,ctx);
  const target = await catalogPermissionTarget(s, ws, kind, id);
  if (!target) throw new Refusal(404, 'not_found');
  if(!await catalogBindingAccess(s,i,{tenantId:s.tenantId,workspaceId:ws,kind,id,version:target.revision},'write'))throw denied();
  let allowed = await ownsPermissionTargetAt(s,i,target) || await isMetastoreAdmin(s, i);
  if (!allowed && kind !== 'catalog') {
    const parent = kind === 'schema'
      ? { kind: 'catalog' as const, id: id.split('.')[0]! }
      : (await s.query<{ catalog_name: string; schema_name: string }>('SELECT catalog_name,schema_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, id])).rows[0];
    const parentTarget = parent ? 'catalog_name' in parent
      ? await catalogPermissionTarget(s, ws, 'schema', parent.catalog_name + '.' + parent.schema_name)
      : await catalogPermissionTarget(s, ws, parent.kind, parent.id) : null;
    allowed = parentTarget !== null && await ownsPermissionTargetAt(s,i,parentTarget);
  }
  if (!allowed) {
    allowed = true;
    for (const operation of operationsFor(kind as PermissionKind, 'manage')) {
      const { decision } = await decideCatalogAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws, kind, id, version: target.revision }, operation, purpose: i.principal.purpose }, ctx, rt.policy);
      if (!decision.allow || decision.rowFilterDigest !== null || operation === 'read' && target.columns.some(column => !decision.allowedColumns.includes(column))) { allowed = false; break; }
    }
  }
  if (!allowed) throw denied();
  const next = await recipient(s, ws, raw);
  if (target.ownerSubjectId === next.id && target.ownerKind === next.kind) return next;
  if (kind === 'dataset') {
    await s.query('UPDATE fundacao.assets SET owner_subject_id=$4,owner_kind=$5,revision=revision+1,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, id, next.id, next.kind, rt.now()]);
  } else {
    const parts = id.split('.');
    await s.query(`UPDATE dados.${kind === 'catalog' ? 'catalogs' : 'schemas'} SET owner_subject_id=$4,owner_kind=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ${kind === 'schema' ? 'AND schema_name=$6' : ''}`, kind === 'catalog' ? [s.tenantId, ws, id, next.id, next.kind] : [s.tenantId, ws, parts[0], next.id, next.kind, parts[1]]);
  }
  const ownerPolicy = 'owner-catalog-' + digest({ kind, id }).slice(7);
  await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { workspaceId: ws, policyId: ownerPolicy, subject: next, resource: { kind, id }, operations: [...new Set([...operationsFor(kind, 'manage'), 'apply_tag', 'read_metadata', ...(kind === 'catalog' ? ['use_catalog', 'use_schema', 'create_schema'] : kind === 'schema' ? ['use_schema'] : [])])], allowedColumns: target.columns });
  if (kind === 'dataset') {
    // The old owner's reading rule also swaps subjects instead of surviving the transfer.
    await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { workspaceId: ws, policyId: ownerReadPolicyId(id), subject: next, resource: { kind, id }, operations: ['read', 'replace_snapshot'], allowedColumns: target.columns });
    const asset = await loadAsset(s, ws, id);
    if (asset) await syncAssetIndex(s, ws, asset);
  }
  await record(s, { principal: i.principal, operation: 'catalog.owner.change', resource: { kind, id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, rt.policy.versionKey), requestId: ctx.requestId, payload: { before: { id: target.ownerSubjectId, kind: target.ownerKind }, after: next } });
  return next;
}

/** Property accompanies evolution of schema; revoked grants or other owner are never reopened. */
export async function extendCatalogOwnershipColumns(s: TenantSession, ws: string, dataset: string, actor: Principal, ctx: CatalogContext): Promise<void> {
  const table = (await s.query<{ catalog_name: string; schema_name: string }>('SELECT catalog_name,schema_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3', [s.tenantId, ws, dataset])).rows[0];
  const targets: Array<{ kind: 'catalog' | 'schema' | 'dataset'; id: string }> = [{ kind: 'dataset', id: dataset }, ...(table ? [{ kind: 'schema' as const, id: table.catalog_name + '.' + table.schema_name }, { kind: 'catalog' as const, id: table.catalog_name }] : [])];
  for (const scope of targets) {
    const target = await catalogPermissionTarget(s, ws, scope.kind, scope.id);
    if (!target?.ownerSubjectId || !target.ownerKind) continue;
    const ids = ['owner-catalog-' + digest(scope).slice(7), ...(scope.kind === 'dataset' ? [ownerReadPolicyId(scope.id)] : [])];
    const rows = (await s.query<{ policy_id: string; subject_kind: CatalogOwner['kind']; subject_id: string; operations: string[]; allowed_columns: string[]; expires_at: Date | null }>('SELECT policy_id,subject_kind,subject_id,operations,allowed_columns,expires_at FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=ANY($3::text[])', [s.tenantId, ws, ids])).rows;
    for (const row of rows) {
      if (row.expires_at || row.subject_id !== target.ownerSubjectId || row.subject_kind !== target.ownerKind || target.columns.every(column => row.allowed_columns.includes(column))) continue;
      await publishPolicy(s, { actor, requestId: ctx.requestId }, { workspaceId: ws, policyId: row.policy_id, subject: { kind: row.subject_kind, id: row.subject_id }, resource: scope, operations: row.operations, allowedColumns: [...new Set([...row.allowed_columns, ...target.columns])] });
    }
  }
}

/** new_version maintains the same logical table. The intake operator does not receive its property. */
export async function preserveTableGovernance(s: TenantSession, ws: string, from: string, to: string, ctx: { actor: Principal; requestId: string }): Promise<void> {
  // The state of concessions is re-read under the same lock used by the revocation of Marketplace.
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
  const original = await catalogPermissionTarget(s, ws, 'dataset', from), replacement = await catalogPermissionTarget(s, ws, 'dataset', to);
  if (!original?.ownerSubjectId || !original.ownerKind || !replacement) throw new Refusal(404, 'not_found');
  if((await s.query('SELECT 1 FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND superseded_by IS NOT NULL LIMIT 1',[s.tenantId,ws,to])).rowCount)throw new Refusal(409,'revision_conflict');
  const source = (await s.query<{ policy_id: string; subject_kind: CatalogOwner['kind']; subject_id: string; operations: string[]; allowed_columns: string[]; row_filter_digest: string | null; purpose: string | null; expires_at: Date | null }>("SELECT policy_id,subject_kind,subject_id,operations,allowed_columns,row_filter_digest,purpose,expires_at FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 ORDER BY policy_id LIMIT 1001", [s.tenantId, ws, from])).rows;
  const policies = (await s.query<DataPolicyRow>("SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind='dataset' AND securable_id=$3 AND deleted_at IS NULL ORDER BY policy_id LIMIT 1001", [s.tenantId, ws, from])).rows;
  if (source.length > 1000 || policies.length > 1000) throw new Refusal(429, 'quota_exceeded');
  if ((await s.query("SELECT 1 FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind='dataset' AND securable_id=$3 AND deleted_at IS NULL", [s.tenantId, ws, to])).rowCount) throw new Refusal(409, 'revision_conflict');
  await s.query('SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=ANY($3::text[]) ORDER BY asset_id FOR UPDATE', [s.tenantId, ws, [from, to]]);
  await s.query('UPDATE fundacao.assets SET owner_subject_id=$4,owner_kind=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, to, original.ownerSubjectId, original.ownerKind]);
  await s.query('UPDATE dados.datasets SET lineage_reset_at=greatest(lineage_reset_at,(SELECT max(lineage_reset_at) FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3)) WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$4',[s.tenantId,ws,from,to]);
  const temporary = (await s.query<{ policy_id: string; subject_kind: CatalogOwner['kind']; subject_id: string; operations: string[] }>("SELECT policy_id,subject_kind,subject_id,operations FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3 AND (expires_at IS NULL OR expires_at>clock_timestamp())", [s.tenantId, ws, to])).rows;
  for (const row of temporary) await publishPolicy(s, ctx, { workspaceId: ws, policyId: row.policy_id, subject: { kind: row.subject_kind, id: row.subject_id }, resource: { kind: 'dataset', id: to }, operations: row.operations, expiresAt: new Date(0) });
  const ownerId = (dataset: string) => 'owner-catalog-' + digest({ kind: 'dataset', id: dataset }).slice(7);
  for (const row of source) {
    // The Apps link captures the selected generation. Copying it would lose its origin and leave access after removal.
    if(row.policy_id.startsWith('hosted-resource-'))continue;
    // Sharing authorizes captured generation, never successor by copying policies.
    if((await s.query('SELECT 1 FROM dados.open_share_grants WHERE tenant_id=$1 AND policy_workspace_id=$2 AND policy_id=$3',[s.tenantId,ws,row.policy_id])).rowCount)continue;
    const policyId = row.policy_id === ownerReadPolicyId(from) ? ownerReadPolicyId(to) : row.policy_id === ownerId(from) ? ownerId(to) : 'replacement-' + digest({ policy: row.policy_id, to }).slice(7);
    await publishPolicy(s, ctx, { workspaceId: ws, policyId, subject: { kind: row.subject_kind, id: row.subject_id }, resource: { kind: 'dataset', id: to }, operations: row.operations, allowedColumns: row.allowed_columns, rowFilterDigest: row.row_filter_digest, purpose: row.purpose, expiresAt: row.expires_at });
    // The facility remains the owner of the provenance after new_version. Uninstall/unpublish also revoke the derivatives.
    await s.query(`INSERT INTO dados.marketplace_grants(tenant_id,workspace_id,access_id,policy_workspace_id,policy_id,resource_kind,resource_id)
      SELECT tenant_id,workspace_id,access_id,policy_workspace_id,$4,'dataset',$5 FROM dados.marketplace_grants
      WHERE tenant_id=$1 AND policy_workspace_id=$2 AND policy_id=$3 ON CONFLICT DO NOTHING`,[s.tenantId,ws,row.policy_id,policyId,to]);
  }
  for (const row of policies) await s.query(`INSERT INTO dados.data_policies(tenant_id,workspace_id,policy_id,securable_kind,securable_id,name,definition,executable,created_by,revision,updated_at)
    VALUES($1,$2,$3,'dataset',$4,$5,$6,$7,$8,$9,clock_timestamp())`, [s.tenantId, ws, 'replacement-' + digest({ policy: row.policy_id, to }).slice(7), to, row.name, JSON.stringify({ ...row.definition, securable: 'dataset:' + to }), JSON.stringify(row.executable), row.created_by, row.revision]);
  if (policies.length) await bumpGovernance(s, ws);
  const asset = await loadAsset(s, ws, to);
  if (asset) await syncAssetIndex(s, ws, asset);
  await record(s, { principal: ctx.actor, operation: 'catalog.table.governance.preserve', resource: { kind: 'dataset', id: to }, decision: 'allowed', policyVersion: 'none', requestId: ctx.requestId, payload: { from, owner: { id: original.ownerSubjectId, kind: original.ownerKind }, grants: source.length, policies: policies.length } });
}
