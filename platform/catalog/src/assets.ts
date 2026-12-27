// Workspace (WorkspaceAsset) assets and their versions (Version). Tables fundacao.assets and fundacao.versions.
// All writing: audited policy decision, effect, entry in search index (indexUpsert/indexRemove) and domain
// track, all in the same transaction. Read by id: policy first; denied and nonexistent respond equal (404).
import { randomUUID } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { withWorkspaceScope } from '@datacube/db';
import { record } from '@datacube/audit';
import { Refusal, assertValid, digest } from '@datacube/contracts-ts';
import type { AssetRequest, PolicyDecision, ResourceRef, Version, VersionRequest, WorkspaceAsset } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { indexRemove, indexUpsert } from '@datacube/search';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { assertNoNul, invalid, parseVersionLabel, revisionLabel, validated, versionLabel } from './util.ts';
import { assertWorkspaceParent, changeWorkspaceEntry, deleteFolder, lockWorkspace } from './workspace.ts';
import { schemaResourceId } from './names.ts';

interface AssetRow {
  asset_id: string;
  kind: WorkspaceAsset['kind'];
  parent_id: string | null;
  name: string;
  owner_subject_id: string;
  classification: WorkspaceAsset['classification'];
  revision: number;
  updated_at: Date;
  parent_revision: number | null;
  certification?: 'certified'|'deprecated'|null;
}

const assetColumns = `a.asset_id, a.kind, a.parent_id, a.name, a.owner_subject_id, a.classification, a.revision, a.updated_at, p.revision AS parent_revision,
  (SELECT tag->>'value' FROM fundacao.object_metadata m CROSS JOIN LATERAL jsonb_array_elements(m.value->'tags') tag
    WHERE m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.resource_kind=a.kind AND m.resource_id=a.asset_id
      AND m.section='tags' AND tag->>'key'='system.certification_status' AND tag->>'value' IN ('certified','deprecated') LIMIT 1) AS certification`;
const assetFrom = `fundacao.assets a LEFT JOIN fundacao.assets p ON p.tenant_id = a.tenant_id AND p.workspace_id = a.workspace_id AND p.asset_id = a.parent_id`;

/** Session workspace active, not deleted: neither tombstone (deleted_at) nor exclusion ledger entry. `lock` locks the line until the end of the transaction (written by asset). */
// The workspace PEDIDO (dataset of an connected catalog lives in the original workspace): explicit reading of it (DAT-248 3b).
export async function loadAsset(session: TenantSession, workspaceId: string, assetId: string, lock = false): Promise<AssetRow | null> {
  const { rows } = await withWorkspaceScope(session, workspaceId, () => session.query<AssetRow>(
    `SELECT ${assetColumns} FROM ${assetFrom} WHERE a.tenant_id = $1 AND a.workspace_id = $2 AND a.asset_id = $3 AND a.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = a.tenant_id AND l.workspace_id = a.workspace_id AND l.resource_kind = a.kind AND l.resource_id = a.asset_id)${lock ? ' FOR UPDATE OF a' : ''}`,
    [session.tenantId, workspaceId, assetId],
  ));
  return rows[0] ?? null;
}

export function toAsset(session: TenantSession, workspaceId: string, row: AssetRow): WorkspaceAsset {
  return assertValid<WorkspaceAsset>('WorkspaceAsset', {
    ref: resourceRef(session, workspaceId, row.kind, row.asset_id, revisionLabel(row.revision)),
    parent: row.parent_id === null ? null : resourceRef(session, workspaceId, 'folder', row.parent_id, revisionLabel(row.parent_revision ?? 1)),
    kind: row.kind,
    name: row.name,
    ownerSubjectId: row.owner_subject_id,
    classification: row.classification,
    revision: row.revision,
    certification: row.certification??null,
  });
}

/** Keeps the search index up to date in the same transaction. Title and snippet are metadata (name, type and classification). */
export async function syncAssetIndex(session: TenantSession, workspaceId: string, row: Pick<AssetRow, 'asset_id' | 'kind' | 'name' | 'classification' | 'revision' | 'owner_subject_id' | 'updated_at'>): Promise<void> {
  // Action stored in a folder (DAT-248) has the search entry for the owner itself, with his conference: the asset does not replace it.
  if (row.kind === 'action') return;
  await indexUpsert(session, {
    workspaceId,
    kind: row.kind,
    id: row.asset_id,
    version: revisionLabel(row.revision),
    title: row.name,
    snippet: `${row.kind} ${row.classification}`,
    sourceRevision: row.revision,
    ownerSubjectId: row.owner_subject_id,
    updatedAt: row.updated_at,
    // The index is derived: the catalogue reconfirms active, ancestral and political before exposing metadata.
    authorization: { revalidateCheck: row.kind === 'alert' ? 'alert' : 'catalog-resource' },
  });
  // The named projection also follows a new version/restoration of the dataset, without depending on a table move.
  if(row.kind==='dataset'){
    const table=(await session.query<{catalog_name:string;schema_name:string;table_name:string}>('SELECT catalog_name,schema_name,table_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[session.tenantId,workspaceId,row.asset_id])).rows[0];
    if(table)await indexUpsert(session,{workspaceId,kind:'table',id:`${table.catalog_name}.${table.schema_name}.${table.table_name}`,version:revisionLabel(row.revision),title:table.table_name,snippet:'table',sourceRevision:row.revision,ownerSubjectId:row.owner_subject_id,path:`${table.catalog_name}.${table.schema_name}`,updatedAt:row.updated_at,authorization:{revalidateCheck:'catalog-table'}});
  }
}

/** Rebuild explicit and idempotent of the index derived from canonical assets. It is not called on boot. */
export async function rebuildSearchIndex(session: TenantSession, workspaceId: string): Promise<number> {
  const rows = (await session.query<AssetRow>(`SELECT ${assetColumns} FROM ${assetFrom} WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL`, [session.tenantId, workspaceId])).rows;
  for (const row of rows) await syncAssetIndex(session, workspaceId, row);
  const catalogs = (await session.query<{ catalog_name:string; owner_subject_id:string; created_at:Date; description:string|null; metadata_revision:number }>('SELECT catalog_name,owner_subject_id,created_at,description,metadata_revision FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2',[session.tenantId,workspaceId])).rows;
  for (const row of catalogs) await indexUpsert(session,{workspaceId,kind:'catalog',id:row.catalog_name,version:`v${row.metadata_revision}`,title:row.catalog_name,snippet:row.description??'catalog',ownerSubjectId:row.owner_subject_id,path:'/',updatedAt:row.created_at,sourceRevision:row.metadata_revision,authorization:{revalidateCheck:'catalog-namespace'}});
  const schemas = (await session.query<{ catalog_name:string; schema_name:string; owner_subject_id:string; created_at:Date; description:string|null; metadata_revision:number }>('SELECT catalog_name,schema_name,owner_subject_id,created_at,description,metadata_revision FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2',[session.tenantId,workspaceId])).rows;
  for (const row of schemas) await indexUpsert(session,{workspaceId,kind:'schema',id:`${row.catalog_name}.${row.schema_name}`,version:`v${row.metadata_revision}`,title:row.schema_name,snippet:row.description??'schema',ownerSubjectId:row.owner_subject_id,path:row.catalog_name,updatedAt:row.created_at,sourceRevision:row.metadata_revision,authorization:{revalidateCheck:'catalog-namespace'}});
  const tables = (await session.query<{ catalog_name:string; schema_name:string; table_name:string; dataset_id:string; owner_subject_id:string; revision:number; updated_at:Date }>('SELECT t.catalog_name,t.schema_name,t.table_name,t.dataset_id,a.owner_subject_id,a.revision,a.updated_at FROM dados.table_names t JOIN fundacao.assets a ON a.tenant_id=t.tenant_id AND a.workspace_id=t.workspace_id AND a.asset_id=t.dataset_id WHERE t.tenant_id=$1 AND t.workspace_id=$2 AND a.deleted_at IS NULL',[session.tenantId,workspaceId])).rows;
  for (const row of tables) await indexUpsert(session,{workspaceId,kind:'table',id:`${row.catalog_name}.${row.schema_name}.${row.table_name}`,version:`r${row.revision}`,title:row.table_name,snippet:'table',ownerSubjectId:row.owner_subject_id,path:`${row.catalog_name}.${row.schema_name}`,updatedAt:row.updated_at,sourceRevision:row.revision,authorization:{revalidateCheck:'catalog-table'}});
  // DAT-248 (SRH-02): Catalog functions, such as the creation (functions.ts) for the search Functions type.
  const functions = (await session.query<{ catalog_name:string; schema_name:string; function_name:string; owner_subject_id:string; comment:string|null; revision:number; updated_at:Date }>('SELECT catalog_name,schema_name,function_name,owner_subject_id,comment,revision,updated_at FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL',[session.tenantId,workspaceId])).rows;
  for (const row of functions) await indexUpsert(session,{workspaceId,kind:'function',id:`${row.catalog_name}.${row.schema_name}.${row.function_name}`,version:'r'+row.revision,title:row.function_name,snippet:row.comment??'function',ownerSubjectId:row.owner_subject_id,path:`${row.catalog_name}.${row.schema_name}`,updatedAt:row.updated_at,sourceRevision:row.revision});
  return rows.length + catalogs.length + schemas.length + tables.length + functions.length;
}

/** Up revision of the asset (ETag and source_revision index) and returns the new one. Call with locked line. */
export async function bumpAsset(session: TenantSession, workspaceId: string, assetId: string, now: Date): Promise<number> {
  const { rows } = await session.query<{ revision: number }>(
    'UPDATE fundacao.assets SET revision = revision + 1, updated_at = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3 RETURNING revision',
    [session.tenantId, workspaceId, assetId, now],
  );
  return rows[0]!.revision;
}

// --- creation ---

export async function createAsset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, idempotencyKey: string, context: CatalogContext): Promise<WorkspaceAsset | Denied> {
  const { principal } = identity;
  const body = validated<AssetRequest>('AssetRequest', request, 'body');
  assertNoNul(body.name, 'name');
  await lockWorkspace(session, principal.workspaceId);
  const parentRef = body.parent;
  if (parentRef) {
    // Reference of another tenant/workspace is never resolved: even 403 of any scope refusal.
    if (parentRef.tenantId !== session.tenantId || parentRef.workspaceId !== principal.workspaceId) throw new Refusal(403, 'forbidden');
    if (parentRef.kind !== 'folder') throw invalid('parent');
  }
  // Create has no id yet: the rule is valid for the type of asset, with the folder (or workspace) as "id" of the request.
  let decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, body.kind, parentRef?.id ?? principal.workspaceId), 'create', context, () => new Denied(403, 'forbidden'));
  // Table in a schema: CREATE TABLE in the scheme also creates dataset (Datacube Catalog). Checking is from here, not from who you call.
  if (decision instanceof Denied && body.kind === 'dataset' && !parentRef && context.tableSchema)
    decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, 'schema', schemaResourceId(context.tableSchema.catalog, context.tableSchema.schema)), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  // The scope of idempotence is tenant + subject + operation + key; workspace enters the digest for the same key in another workspace to be conflict, never the asset of the first.
  const payloadDigest = digest({ workspaceId: principal.workspaceId, body });
  let parentRevision: number | null = null;
  if (parentRef) {
    const parent = await loadAsset(session, principal.workspaceId, parentRef.id, true);
    if (!parent || parent.kind !== 'folder') throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }]);
    const writable = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, 'folder', parent.asset_id), 'write', context);
    if (writable instanceof Denied) return writable;
    const readable = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, 'folder', parent.asset_id), 'read', context);
    if (readable instanceof Denied) return readable;
    const managed = (await session.query<{ workspace_role: string | null }>('SELECT workspace_role FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [session.tenantId, principal.workspaceId, parent.asset_id])).rows[0];
    if (managed?.workspace_role === 'users' || managed?.workspace_role === 'repos') return new Denied(403, 'forbidden');
    await assertWorkspaceParent(session, principal.workspaceId, parent.asset_id);
    if (!body.name.trim() || body.name !== body.name.trim() || /[/\\\u0000-\u001f]/u.test(body.name) || ['.','..'].includes(body.name)) throw invalid('name');
    parentRevision = parent.revision;
  }
  const started = await beginIdempotent<WorkspaceAsset>(session, principal.subjectId, 'catalog.asset.create', idempotencyKey, payloadDigest);
  if (started.replay) return started.replay;
  if (parentRef && (await session.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL', [session.tenantId, principal.workspaceId, parentRef.id, body.name])).rowCount) throw new Refusal(409, 'revision_conflict');
  const id = randomUUID();
  const now = rt.now();
  await session.query(
    `INSERT INTO fundacao.assets (tenant_id, workspace_id, asset_id, kind, parent_id, name, owner_subject_id, classification, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
    [session.tenantId, principal.workspaceId, id, body.kind, parentRef?.id ?? null, body.name, principal.subjectId, body.classification, now],
  );
  const row: AssetRow = { asset_id: id, kind: body.kind, parent_id: parentRef?.id ?? null, name: body.name, owner_subject_id: principal.subjectId, classification: body.classification, revision: 1, updated_at: now, parent_revision: parentRevision };
  await syncAssetIndex(session, principal.workspaceId, row);
  await record(session, { principal, operation: 'catalog.asset.create', resource: { kind: body.kind, id, version: revisionLabel(1) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { kind: body.kind, classification: body.classification, parent: parentRef?.id ?? null } });
  const asset = toAsset(session, principal.workspaceId, row);
  await finishIdempotent(session, principal.subjectId, 'catalog.asset.create', idempotencyKey, payloadDigest, asset);
  return asset;
}

// --- Reading ---

export async function getAsset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, assetId: string, context: CatalogContext): Promise<WorkspaceAsset | Denied> {
  const { principal } = identity;
  const row = await loadAsset(session, principal.workspaceId, assetId);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, row.kind, row.asset_id), 'read', context);
  if (decision instanceof Denied) return decision;
  return toAsset(session, principal.workspaceId, row);
}

// --- change (rename, reclassify) and exclusion ---

export interface AssetChange {
  name?: string;
  classification?: WorkspaceAsset['classification'];
}

/** Change e/ou name compare-and-swap rating by revision; reindex in the same transaction. */
export async function updateAsset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, assetId: string, change: AssetChange, expectedRevision: number, context: CatalogContext): Promise<WorkspaceAsset | Denied> {
  const { principal } = identity;
  await lockWorkspace(session, principal.workspaceId);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid('if-match');
  if (change.name === undefined && change.classification === undefined) throw invalid('body');
  if (change.name !== undefined) {
    if (change.name.length < 1 || change.name.length > 256) throw invalid('name');
    assertNoNul(change.name, 'name');
  }
  if (change.classification !== undefined && !['public', 'internal', 'restricted'].includes(change.classification)) throw invalid('classification');
  const row = await loadAsset(session, principal.workspaceId, assetId, true);
  if (!row) return hidden();
  if (row.kind === 'folder' || row.kind === 'query' || (row.kind === 'file' && change.name !== row.name) || (row.kind === 'notebook' && change.classification === undefined && change.name !== row.name)) {
    if (change.classification !== undefined) throw invalid('classification');
    const changed = await changeWorkspaceEntry(rt, session, identity, assetId, change, expectedRevision, context);
    if (changed instanceof Denied) return changed;
    const current = await loadAsset(session,principal.workspaceId,assetId);
    return current ? toAsset(session,principal.workspaceId,current) : hidden();
  }
  const decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, row.kind, row.asset_id), 'write', context);
  if (decision instanceof Denied) return decision;
  if (row.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  const now = rt.now();
  const next = { ...row, name: change.name ?? row.name, classification: change.classification ?? row.classification };
  await session.query('UPDATE fundacao.assets SET name = $4, classification = $5 WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3', [session.tenantId, principal.workspaceId, assetId, next.name, next.classification]);
  next.revision = await bumpAsset(session, principal.workspaceId, assetId, now);
  await syncAssetIndex(session, principal.workspaceId, next);
  await record(session, { principal, operation: 'catalog.asset.update', resource: { kind: row.kind, id: assetId, version: revisionLabel(next.revision) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { renamed: change.name !== undefined, classification: next.classification, from: row.revision } });
  return toAsset(session, principal.workspaceId, next);
}

/**
 * * Logical deletion (tombstone): registers in the exclusion ledger (which the search already query), removes the temporary
 * results from the dataset and hides the reading asset. The line only disappears in the deletion task (purging), which does not yet exist.
 */
export async function tombstoneAsset(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, assetId: string, reason: 'user_request' | 'retention' | 'administrative', context: CatalogContext, preauthorized?: PolicyDecision): Promise<{ revision: number } | Denied> {
  const { principal } = identity;
  await lockWorkspace(session, principal.workspaceId);
  const row = await loadAsset(session, principal.workspaceId, assetId, true);
  if (!row) return hidden();
  if (!preauthorized && row.kind === 'folder') return deleteFolder(rt, session, identity, assetId, row.revision, context);
  const decision = preauthorized ?? await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, row.kind, row.asset_id), 'delete', context);
  if (decision instanceof Denied) return decision;
  // Assets of model origin logged by execution (log_model): direct deletion would leave the registered model without origin.
  if (reason === 'user_request' && row.kind === 'pipeline' && (await session.query("SELECT 1 FROM tess.experiment_artifacts WHERE tenant_id = $1 AND workspace_id = $2 AND source_ref->>'id' = $3 LIMIT 1", [session.tenantId, principal.workspaceId, assetId])).rowCount) throw new Refusal(409, 'revision_conflict', [{ field: 'asset', reason: 'conflict' }]);
  const now = rt.now();
  const revision = await bumpAsset(session, principal.workspaceId, assetId, now);
  await session.query('UPDATE fundacao.assets SET deleted_at = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3', [session.tenantId, principal.workspaceId, assetId, now]);
  await session.query(
    'INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [session.tenantId, principal.workspaceId, row.kind, assetId, reason],
  );
  await indexRemove(session, { workspaceId: principal.workspaceId, kind: row.kind, id: assetId });
  // Temporary dataset results come out in the same transaction: nothing derived from deleted asset continues to serve data.
  if (row.kind === 'dataset') await session.query('DELETE FROM dados.results WHERE tenant_id = $1 AND workspace_id = $2 AND dataset_id = $3', [session.tenantId, principal.workspaceId, assetId]);
  await record(session, { principal, operation: 'catalog.asset.delete', resource: { kind: row.kind, id: assetId, version: revisionLabel(revision) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { reason } });
  return { revision };
}

// --- asset versions ---

interface VersionRow {
  asset_id: string;
  version_no: number;
  branch: string;
  state: Version['state'];
  parent_no: number | null;
  manifest_digest: string;
  published_at: Date | null;
}

function toVersion(session: TenantSession, workspaceId: string, row: VersionRow): Version {
  return assertValid<Version>('Version', {
    ref: resourceRef(session, workspaceId, 'version', row.asset_id, versionLabel(row.version_no)),
    state: row.state,
    branch: row.branch,
    parent: row.parent_no === null ? null : resourceRef(session, workspaceId, 'version', row.asset_id, versionLabel(row.parent_no)),
    digest: row.manifest_digest,
    ...(row.published_at ? { publishedAt: row.published_at.toISOString() } : {}),
  });
}

const versionColumns = 'asset_id, version_no, branch, state, parent_no, manifest_digest, published_at';

/** The requested parent in VersionRequest, converted to the version number (or null). Reference outside ativo/escopo is refused. */
function parentNumber(session: TenantSession, workspaceId: string, assetId: string, parent: ResourceRef | null): number | null {
  if (parent === null) return null;
  if (parent.tenantId !== session.tenantId || parent.workspaceId !== workspaceId) throw new Refusal(403, 'forbidden');
  const number = parent.kind === 'version' && parent.id === assetId ? parseVersionLabel(parent.version) : null;
  if (number === null) throw invalid('parent');
  return number;
}

/**
 * * Creates an asset version. Two locks, both returning 409 `revision_conflict`: If-Match (review of the client-read
 * asset) and the parent (the current branch tip; new branch part of no version or existing version of the asset).
 */
export async function createVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, assetId: string, request: unknown, expectedRevision: number, idempotencyKey: string, context: CatalogContext): Promise<Version | Denied> {
  const { principal } = identity;
  await lockWorkspace(session, principal.workspaceId);
  const body = validated<VersionRequest>('VersionRequest', request, 'body');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid('if-match');
  const wantedParent = parentNumber(session, principal.workspaceId, assetId, body.parent);
  const row = await loadAsset(session, principal.workspaceId, assetId, true);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, row.kind, row.asset_id), 'write', context);
  if (decision instanceof Denied) return decision;
  // Repeating a already completed request returns the same result even if If-Match is old now.
  const payloadDigest = digest({ workspaceId: principal.workspaceId, assetId, expectedRevision, body });
  const started = await beginIdempotent<Version>(session, principal.subjectId, 'catalog.version.create', idempotencyKey, payloadDigest);
  if (started.replay) return started.replay;
  if (row.revision !== expectedRevision) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
  const head = (await session.query<{ version_no: number }>('SELECT version_no FROM fundacao.versions WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3 AND branch = $4 ORDER BY version_no DESC LIMIT 1', [session.tenantId, principal.workspaceId, assetId, body.branch])).rows[0];
  if (head) {
    if (wantedParent !== head.version_no) throw new Refusal(409, 'revision_conflict', [{ field: 'parent', reason: 'conflict' }]);
  } else if (wantedParent !== null) {
    const exists = await session.query('SELECT 1 FROM fundacao.versions WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3 AND version_no = $4', [session.tenantId, principal.workspaceId, assetId, wantedParent]);
    if (exists.rowCount === 0) throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }]);
  }
  const next = (await session.query<{ n: number }>('SELECT coalesce(max(version_no), 0) + 1 AS n FROM fundacao.versions WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3', [session.tenantId, principal.workspaceId, assetId])).rows[0]!.n;
  const now = rt.now();
  const inserted = await session.query<VersionRow>(
    `INSERT INTO fundacao.versions (tenant_id, workspace_id, asset_id, version_no, branch, state, parent_no, manifest_digest, published_at, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${versionColumns}`,
    [session.tenantId, principal.workspaceId, assetId, next, body.branch, body.publish ? 'published' : 'draft', wantedParent, body.manifestDigest, body.publish ? now : null, principal.subjectId, now],
  );
  const revision = await bumpAsset(session, principal.workspaceId, assetId, now);
  await syncAssetIndex(session, principal.workspaceId, { ...row, revision, updated_at: now });
  await record(session, { principal, operation: 'catalog.version.create', resource: { kind: row.kind, id: assetId, version: versionLabel(next) }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: { branch: body.branch, parent: wantedParent, publish: body.publish, manifestDigest: body.manifestDigest } });
  const version = toVersion(session, principal.workspaceId, inserted.rows[0]!);
  await finishIdempotent(session, principal.subjectId, 'catalog.version.create', idempotencyKey, payloadDigest, version);
  return version;
}

export async function getVersion(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, assetId: string, label: string, context: CatalogContext): Promise<Version | Denied> {
  const { principal } = identity;
  const number = parseVersionLabel(label);
  const row = await loadAsset(session, principal.workspaceId, assetId);
  if (!row || number === null) return hidden();
  const decision = await authorize(rt, session, identity, resourceRef(session, principal.workspaceId, row.kind, row.asset_id), 'read', context);
  if (decision instanceof Denied) return decision;
  const { rows } = await session.query<VersionRow>(`SELECT ${versionColumns} FROM fundacao.versions WHERE tenant_id = $1 AND workspace_id = $2 AND asset_id = $3 AND version_no = $4`, [session.tenantId, principal.workspaceId, assetId, number]);
  return rows[0] ? toVersion(session, principal.workspaceId, rows[0]) : hidden();
}

/** Trusted integrity port: no policy, names or locks. */
export async function isAssetLive(s:TenantSession,workspaceId:string,kind:string,id:string){const row=await loadAsset(s,workspaceId,id);return row?.kind===kind;}
