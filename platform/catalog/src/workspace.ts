// DAT-57: The catalog is the only writer of the tree. Query is file here and content in Transformation.
// Workspace lock serializes create/move/delete and prevents competing cycles or insertion during tombstone.
import { createHash, randomUUID } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import { certificationOf } from './certification.ts';
import { record } from '@datacube/audit';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { FolderPage, FolderRequest, PolicyDecision, Principal, ResourceRef, SharedWithMePage, TrashItem, TrashPage, WorkspaceChangeRequest, WorkspaceEntry, WorkspaceTree } from '@datacube/contracts-ts';
import {workspaceAdminIdentity} from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { publishPolicy,ownsPermissionTarget } from '@datacube/policy';
import {catalogPermissionTarget} from './permissions.ts';
import { indexRemove, signCursor, verifyCursor, validateCursorKeyset } from '@datacube/search';
import type { CursorKeyset } from '@datacube/search';
import { fileLanguage } from './files.ts';
import { bumpAsset, loadAsset, syncAssetIndex } from './assets.ts';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { Denied, hidden } from './outcome.ts';
import { authorize, resourceRef } from './runtime.ts';
import type { CatalogContext, Runtime } from './runtime.ts';
import { invalid, validated } from './util.ts';

/** Prefix of the consultations of the new alerts; equal to alertQueryPrefix of @datacube/queries. */
const alertQueryPrefix = 'sample-alert-';

export const lockWorkspace = (s: TenantSession, ws: string) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`workspace-tree\n${s.tenantId}\n${ws}`]);
type Actor = { principal: Principal; requestId: string };
export type HomeAccount = { subjectId: string; email: string };
interface EntryRow {
  description: string | null; created_by: string | null;
  asset_id: string; kind: Exclude<WorkspaceEntry['kind'], 'ml-experiment' | 'migration-project'>; parent_id: string | null; name: string; owner_subject_id: string;
  classification: WorkspaceEntry['classification']; revision: number; created_at: Date; updated_at: Date;
  workspace_role: WorkspaceEntry['role']; home_subject_id: string | null;
  deleted_at: Date | null; deleted_by: string | null; trash_root_id: string | null;
}
const ledgerOf = (alias: string): string => `EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=${alias}.tenant_id AND l.workspace_id=${alias}.workspace_id AND l.resource_kind=${alias}.kind AND l.resource_id=${alias}.asset_id)`;
const conflict = () => new Refusal(409, 'revision_conflict');
const ref = (s: TenantSession, ws: string, row: EntryRow): ResourceRef => resourceRef(s, ws, row.kind, row.asset_id, `r${row.revision}`);
const checkName = (name: string) => { if (!name.trim() || name !== name.trim() || /[/\\\u0000-\u001f]/u.test(name) || name === '.' || name === '..' || name.length > 256) throw invalid('name'); };
const checkRevision = (revision: number, row: EntryRow) => { if (!Number.isSafeInteger(revision) || revision < 1) throw invalid('if-match'); if (revision !== row.revision) throw conflict(); };
async function preflightTrash(rt:Runtime,s:TenantSession,i:ResolvedIdentity,row:EntryRow,context:CatalogContext){
 if(row.kind==='app'||row.kind==='pipeline'){const target=await catalogPermissionTarget(s,i.principal.workspaceId,row.kind,row.asset_id);if(!target||!ownsPermissionTarget(i,target)&&!await workspaceAdminIdentity(s,i,i.principal.workspaceId))throw new Refusal(403,'forbidden');}
 for(const port of rt.assetTrashDependents?.values()??[])await port.beforeTrash(s,i,{kind:row.kind,id:row.asset_id},context);
}

async function entry(s: TenantSession, ws: string, id: string): Promise<EntryRow | null> {
  if (!(await loadAsset(s, ws, id))) return null;
  return (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, id])).rows[0] ?? null;
}

async function chain(s: TenantSession, ws: string, id: string): Promise<EntryRow[] | null> {
  const rows: EntryRow[] = [], seen = new Set<string>();
  let current: string | null = id;
  while (current !== null) {
    if (seen.has(current) || rows.length >= 128) return null;
    seen.add(current);
    const row = await entry(s, ws, current);
    if (!row) return null;
    rows.push(row); current = row.parent_id;
  }
  return rows;
}

export async function assertWorkspaceParent(s: TenantSession, ws: string, id: string): Promise<void> {
  const ancestry = await chain(s, ws, id);
  if (!ancestry || ancestry.length >= 128) throw conflict();
}

async function toEntry(s: TenantSession, ws: string, row: EntryRow, revealPath = true): Promise<WorkspaceEntry> {
  const ancestry = await chain(s, ws, row.asset_id);
  if (!ancestry) throw new Refusal(404, 'not_found');
  const parent = ancestry[1];
  // Type of app (dashboard, operational...) for the screen distinguish; read only metadata, the document owner remains Applications.
  const appKind = row.kind === 'app' ? (await s.query<{ kind: NonNullable<WorkspaceEntry['appKind']> }>("SELECT draft->>'kind' AS kind FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3", [s.tenantId, ws, row.asset_id])).rows[0]?.kind : undefined;
  let language: string | undefined, sizeBytes: number | undefined;
  if (row.kind === 'file') {
    const file = (await s.query<{ content: string }>('SELECT content FROM fundacao.file_versions WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 ORDER BY revision DESC LIMIT 1', [s.tenantId, ws, row.asset_id])).rows[0];
    if (file) { language = fileLanguage(row.name); sizeBytes = Buffer.byteLength(file.content); }
  }
  // Legacy alert (DAT-248, WSP-07): fixed in a saved query (not in the alert's own query); Type › Legacy Alerts filter uses this.
  // Metadata only reading, such as appKind: the alert owner remains Actions. The prefix is alertQueryPrefix of @datacube/queries
  // (importing from there would create the catalog → query → catalog cycle); the alert test in Workspace checks both types.
  const alertQuery = row.kind === 'alert' ? (await s.query<{ id: string | null }>("SELECT spec->'query'->>'id' AS id FROM acoes.automations WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3", [s.tenantId, ws, row.asset_id])).rows[0]?.id : undefined;
  // Git Folder (DAT-248, WSP-01): provider, URL and branch for the icon and branch label in the tree and list.
  const git = row.kind === 'folder' ? (await s.query<{ provider: string; url: string; branch: string }>('SELECT provider,url,branch FROM fundacao.git_folders WHERE tenant_id=$1 AND workspace_id=$2 AND folder_id=$3', [s.tenantId, ws, row.asset_id])).rows[0] : undefined;
  if (row.kind === 'notebook') {
    const notebook = (await s.query<{ document: { language: string; cells: Array<{ source: string }> } }>('SELECT v.document FROM transformacao.notebook_versions v JOIN transformacao.notebooks n USING(tenant_id,workspace_id,notebook_id) WHERE v.tenant_id=$1 AND v.workspace_id=$2 AND v.notebook_id=$3 AND v.version_no=substring(n.current_version from 2)::int', [s.tenantId, ws, row.asset_id])).rows[0];
    if (notebook) { language = notebook.document.language; sizeBytes = notebook.document.cells.reduce((n, cell) => n + Buffer.byteLength(cell.source), 0); }
  }
  return assertValid<WorkspaceEntry>('WorkspaceEntry', {
    ref: ref(s, ws, row), kind: row.kind, ...(appKind ? { appKind } : {}), parent: parent ? ref(s, ws, parent) : null, name: row.name,
    description: row.description ?? null, createdBy: row.created_by ?? row.owner_subject_id, ...(language === undefined ? {} : { language, sizeBytes }),
    ownerSubjectId: row.owner_subject_id, classification: row.classification, revision: row.revision,
    certification:await certificationOf(s,ws,row.kind,row.asset_id),
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), role: row.workspace_role,
    path: revealPath ? '/' + ancestry.slice().reverse().filter(item => item.workspace_role !== 'root').map(item => item.name).join('/') : '/' + row.name,
    ...(git ? { gitFolder: { provider: git.provider, url: git.url, branch: git.branch } } : {}),
    ...(alertQuery ? { alertKind: alertQuery.startsWith(alertQueryPrefix) ? 'alert' : 'legacy' } : {}),
  });
}

// The path is also given protected: all ascendancy must be readable.
async function readable(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, row: EntryRow, context: CatalogContext): Promise<PolicyDecision | Denied> {
  const ws = identity.principal.workspaceId, ancestry = await chain(s, ws, row.asset_id);
  if (!ancestry) return hidden();
  let result: PolicyDecision | Denied = hidden();
  for (const item of ancestry.slice().reverse()) {
    result = await authorize(rt, s, identity, ref(s, ws, item), 'read', context);
    if (result instanceof Denied) return result;
  }
  return result;
}

async function siblingFree(s: TenantSession, ws: string, parent: string, name: string, except: string | null = null): Promise<void> {
  const found = await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL AND ($5::text IS NULL OR asset_id<>$5)', [s.tenantId, ws, parent, name, except]);
  if (found.rowCount) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
}

export async function workspaceTree(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, context: CatalogContext): Promise<WorkspaceTree | Denied> {
  const ws = identity.principal.workspaceId;
  const rows = (await s.query<EntryRow>("SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND (workspace_role IN ('root','shared') OR home_subject_id=$3)", [s.tenantId, ws, identity.principal.subjectId])).rows;
  const root = rows.find(row => row.workspace_role === 'root');
  if (!root || await readable(rt, s, identity, root, context) instanceof Denied) return hidden();
  const result: WorkspaceTree = { root: await toEntry(s, ws, root), home: null, shared: null, users: await toEntry(s, ws, root), drafts: null, groups: null };
  for (const role of ['home', 'shared'] as const) {
    const row = rows.find(row => row.workspace_role === role);
    if (row && !(await readable(rt, s, identity, row, context) instanceof Denied)) result[role] = await toEntry(s, ws, row);
  }
  // Users, Groups and the Home Drafts itself: what one cannot read does not enter.
  const system = (await s.query<EntryRow>("SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND (workspace_role IN ('users','groups') OR (workspace_role='drafts' AND parent_id IN (SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND home_subject_id=$3)))", [s.tenantId, ws, identity.principal.subjectId])).rows;
  const users = system.find(row => row.workspace_role === 'users');
  if (!users || await readable(rt, s, identity, users, context) instanceof Denied) return hidden();
  result.users = await toEntry(s, ws, users);
  for (const [role, key] of [['groups', 'groups'], ['drafts', 'drafts']] as const) {
    const row = system.find(row => row.workspace_role === role);
    if (row && !(await readable(rt, s, identity, row, context) instanceof Denied)) result[key] = await toEntry(s, ws, row);
  }
  return assertValid<WorkspaceTree>('WorkspaceTree', result);
}

/** Solves the canonical path of the tree; no index or alias allows to circumvent the ascendancy. */
export async function resolveWorkspacePath(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, path: string, context: CatalogContext): Promise<WorkspaceEntry | Denied> {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 1024) throw invalid('path');
  const segments = path.slice(1).split('/');
  if (segments.length > 127) throw invalid('path');
  for (const name of segments) checkName(name);
  const ws = identity.principal.workspaceId;
  await lockWorkspace(s, ws);
  const roots = (await s.query<EntryRow>("SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='root' AND deleted_at IS NULL", [s.tenantId, ws])).rows;
  if (roots.length !== 1) return hidden();
  let current = roots[0]!;
  if (await readable(rt, s, identity, current, context) instanceof Denied) return hidden();
  for (const name of segments) {
    if (current.kind !== 'folder') return hidden();
    const matches = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL LIMIT 2', [s.tenantId, ws, current.asset_id, name])).rows;
    if (matches.length !== 1) return hidden();
    current = matches[0]!;
    if (await readable(rt, s, identity, current, context) instanceof Denied) return hidden();
  }
  return toEntry(s, ws, current);
}

export async function listFolder(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<FolderPage | Denied> {
  const ws = identity.principal.workspaceId, parent = await entry(s, ws, id);
  const limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid('limit');
  if (!parent || parent.kind !== 'folder') return hidden();
  const allowed = await readable(rt, s, identity, parent, context);
  if (allowed instanceof Denied) return allowed;
  const binding = { t: s.tenantId, w: ws, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null, p: allowed.policyVersion, f: id, o: 'name,id' };
  let offset = query.cursor === undefined ? 0 : verifyCursor(rt.cursorKey, 'workspace-cursor', query.cursor, binding, rt.now().getTime(), { staleKeys: ['p'] });
  const items: WorkspaceEntry[] = [];
  let exhausted = false;
  for (let round = 0; round < 10 && items.length < limit && !exhausted; round++) {
    const rows = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND deleted_at IS NULL ORDER BY name COLLATE "C", asset_id COLLATE "C" LIMIT $4 OFFSET $5', [s.tenantId, ws, id, limit, offset])).rows;
    exhausted = rows.length < limit;
    for (const row of rows) {
      if (items.length >= limit) { exhausted = false; break; }
      offset++;
      if (!(await readable(rt, s, identity, row, context) instanceof Denied)) items.push(await toEntry(s, ws, row));
    }
  }
  const nextCursor = exhausted ? null : signCursor(rt.cursorKey, 'workspace-cursor', binding, offset, rt.now().getTime() + rt.cursorTtlSeconds * 1000);
  return assertValid<FolderPage>('FolderPage', { items, nextCursor });
}

/** Internal door for the composition of owners; it receives already verified position, never external cursor. */
export async function folderEntriesAfter(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, query: {limit: number; after?: CursorKeyset}, context: CatalogContext): Promise<WorkspaceEntry[] | Denied> {
  const ws = identity.principal.workspaceId, parent = await entry(s, ws, id), limit = query.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 201) throw invalid('limit');
  if (!parent || parent.kind !== 'folder' || await readable(rt, s, identity, parent, context) instanceof Denied) return hidden();
  let after = query.after ? validateCursorKeyset(query.after) : undefined;
  const items: WorkspaceEntry[] = [];
  for (let scanned = 0; scanned < 10000;) {
    const size = Math.max(50, limit - items.length);
    const rows = (await s.query<EntryRow>(`SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND deleted_at IS NULL
      AND ($4::text IS NULL OR (name COLLATE "C",'asset'::text COLLATE "C",asset_id COLLATE "C") > ($4::text COLLATE "C",$5::text COLLATE "C",$6::text COLLATE "C"))
      ORDER BY name COLLATE "C", asset_id COLLATE "C" LIMIT $7`, [s.tenantId, ws, id, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null, size])).rows;
    for (const row of rows) {
      scanned++; after = [row.name, 'asset', row.asset_id];
      if (!(await readable(rt, s, identity, row, context) instanceof Denied)) items.push(await toEntry(s, ws, row));
      if (items.length === limit) return items;
    }
    if (rows.length < size) return items;
  }
  throw new Refusal(429, 'quota_exceeded');
}

export async function createFolder(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: CatalogContext): Promise<WorkspaceEntry | Denied> {
  const ws = identity.principal.workspaceId, body = validated<FolderRequest>('FolderRequest', request, 'body');
  checkName(body.name);
  if (body.parent.tenantId !== s.tenantId || body.parent.workspaceId !== ws || body.parent.kind !== 'folder') return hidden();
  await lockWorkspace(s, ws);
  const parent = await entry(s, ws, body.parent.id);
  if (!parent || parent.kind !== 'folder') return hidden();
  if (await readable(rt, s, identity, parent, context) instanceof Denied) return hidden();
  const decision = await authorize(rt, s, identity, ref(s, ws, parent), 'write', context);
  if (decision instanceof Denied) return decision;
  if (parent.workspace_role === 'users' || parent.workspace_role === 'groups' || parent.workspace_role === 'repos') return new Denied(403, 'forbidden');
  await assertWorkspaceParent(s, ws, parent.asset_id);
  const hash = digest({ ws, body }), operation = 'catalog.folder.create';
  const started = await beginIdempotent<WorkspaceEntry>(s, identity.principal.subjectId, operation, key, hash);
  if (started.replay) {
    const current = await entry(s, ws, started.replay.ref.id);
    if (!current || await readable(rt, s, identity, current, context) instanceof Denied) return hidden();
    return started.replay;
  }
  await siblingFree(s, ws, parent.asset_id, body.name);
  const row = (await s.query<EntryRow>(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification,created_at,updated_at)
    VALUES ($1,$2,$3,'folder',$4,$5,$6,$7,$8,$8) RETURNING *`, [s.tenantId, ws, randomUUID(), parent.asset_id, body.name, identity.principal.subjectId, parent.classification, rt.now()])).rows[0]!;
  await syncAssetIndex(s, ws, row);
  await record(s, { principal: identity.principal, operation, resource: ref(s, ws, row), decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, payload: { parent: parent.asset_id } });
  const result = await toEntry(s, ws, row);
  await finishIdempotent(s, identity.principal.subjectId, operation, key, hash, result);
  return result;
}

export async function changeWorkspaceEntry(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, request: unknown, revision: number, context: CatalogContext): Promise<WorkspaceEntry | Denied> {
  const ws = identity.principal.workspaceId, body = validated<WorkspaceChangeRequest>('WorkspaceChangeRequest', request, 'body');
  if (body.name !== undefined) checkName(body.name);
  await lockWorkspace(s, ws);
  const row = await entry(s, ws, id);
  if (!row || (body.description === undefined && !['folder', 'query', 'notebook', 'file', 'app', 'pipeline', 'alert', 'tess_agent'].includes(row.kind))) return hidden();
  if (await readable(rt, s, identity, row, context) instanceof Denied) return hidden();
  const decision = await authorize(rt, s, identity, ref(s, ws, row), 'write', context);
  if (decision instanceof Denied) return decision;
  if (Object.hasOwn(body, 'description')) {
    if (body.name !== undefined || body.parent !== undefined || body.description?.includes('\0')) throw invalid('body');
    checkRevision(revision, row);
    const updated = (await s.query<EntryRow>('UPDATE fundacao.assets SET description=$4,revision=revision+1,updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *', [s.tenantId, ws, id, body.description, rt.now()])).rows[0]!;
    await record(s, { principal: identity.principal, operation: 'catalog.asset.description', resource: ref(s, ws, updated), decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, payload: {} });
    return toEntry(s, ws, updated);
  }
  if (row.workspace_role !== null && !(row.workspace_role === 'drafts' && row.owner_subject_id === identity.principal.subjectId)) return new Denied(403, 'forbidden');
  checkRevision(revision, row);
  const parentRef = body.parent;
  if (parentRef && (parentRef.tenantId !== s.tenantId || parentRef.workspaceId !== ws || parentRef.kind !== 'folder')) return hidden();
  let parentId = parentRef?.id ?? row.parent_id;
  // Rename a file that is in tira-o Drafts from there: go to Home (the folder containing Drafts), as in the reference.
  if (!parentRef && body.name !== undefined && row.parent_id) {
    const holder = await entry(s, ws, row.parent_id);
    if (holder?.workspace_role === 'drafts' && holder.parent_id) parentId = holder.parent_id;
  }
  if (parentId === null) throw invalid('parent');
  const parent = await entry(s, ws, parentId), ancestry = await chain(s, ws, parentId);
  if (!parent || parent.kind !== 'folder' || !ancestry) return hidden();
  if (await readable(rt, s, identity, parent, context) instanceof Denied) return hidden();
  if (await authorize(rt, s, identity, ref(s, ws, parent), 'write', context) instanceof Denied) return hidden();
  if (parent.workspace_role === 'users' || parent.workspace_role === 'groups') return new Denied(403, 'forbidden');
  if (ancestry.some(item => item.asset_id === id)) throw conflict();
  const height = (await s.query<{ height: number }>(`WITH RECURSIVE tree AS (
    SELECT asset_id,0 AS depth FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3
    UNION ALL SELECT a.asset_id,t.depth+1 FROM fundacao.assets a JOIN tree t ON a.parent_id=t.asset_id
      WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL AND t.depth<128)
    SELECT max(depth)::int AS height FROM tree`, [s.tenantId, ws, id])).rows[0]!.height;
  if (ancestry.length + height + 1 > 128) throw conflict();
  // Remove from a folder requires writing also at source.
  if (row.parent_id && row.parent_id !== parentId) {
    if (await authorize(rt, s, identity, resourceRef(s, ws, 'folder', row.parent_id), 'write', context) instanceof Denied) return hidden();
  }
  await siblingFree(s, ws, parentId, body.name ?? row.name, id);
  const updated = (await s.query<EntryRow>(`UPDATE fundacao.assets SET name=$4,parent_id=$5,workspace_role=CASE WHEN workspace_role='drafts' THEN NULL ELSE workspace_role END,revision=revision+1,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *`, [s.tenantId, ws, id, body.name ?? row.name, parentId, rt.now()])).rows[0]!;
  await syncAssetIndex(s, ws, updated);
  await record(s, { principal: identity.principal, operation: 'catalog.asset.move_rename', resource: ref(s, ws, updated), decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, payload: { from: row.parent_id, to: parentId, renamed: body.name !== undefined } });
  return toEntry(s, ws, updated);
}

export async function deleteFolder(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, revision: number, context: CatalogContext): Promise<{ revision: number } | Denied> {
  const ws = identity.principal.workspaceId;
  await lockWorkspace(s, ws);
  const root = await entry(s, ws, id);
  if (!root || root.kind !== 'folder') return hidden();
  if (await readable(rt, s, identity, root, context) instanceof Denied) return hidden();
  if (root.workspace_role !== null && !(root.workspace_role === 'drafts' && root.owner_subject_id === identity.principal.subjectId)) return new Denied(403, 'forbidden');
  const decision = await authorize(rt, s, identity, ref(s, ws, root), 'write', context);
  if (decision instanceof Denied) return decision;
  checkRevision(revision, root);
  const rows = (await s.query<EntryRow & { depth: number }>(`WITH RECURSIVE tree AS (
    SELECT a.*,0 AS depth FROM fundacao.assets a WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3
    UNION ALL SELECT a.*,t.depth+1 FROM fundacao.assets a JOIN tree t ON a.parent_id=t.asset_id
      WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL AND t.depth<128)
    SELECT * FROM tree ORDER BY depth DESC`, [s.tenantId, ws, id])).rows;
  // Atomic failure: never hide data from another owner or concepts whose life cycle belongs to another module.
  if (rows.some(row => row.owner_subject_id !== identity.principal.subjectId || (row.workspace_role !== null && row.workspace_role !== 'drafts') || !['folder','query','notebook','file','app','pipeline','alert','tess_agent'].includes(row.kind) || row.depth >= 127)) throw conflict();
  for (const row of rows) {
    if (await authorize(rt, s, identity, ref(s, ws, row), 'write', context) instanceof Denied) return hidden();
    await preflightTrash(rt,s,identity,row,context);
  }
  // All refusals come before the first effect. The internal helper applies tombstone/ledger/index/track without another policy.
  // Delete is moving to Recycle Bin: tombstone (deleted_at) with whom you have deleted and the root of the tree deleted, without ledger. Only the purge saves the ledger and makes the deletion definitive.
  const now = rt.now();
  for (const row of rows) {
    const revision = await bumpAsset(s, ws, row.asset_id, now);
    await s.query(`UPDATE fundacao.assets SET deleted_at=$4, deleted_by=$5, trash_root_id=$6, workspace_role=CASE WHEN workspace_role='drafts' THEN NULL ELSE workspace_role END WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3`, [s.tenantId, ws, row.asset_id, now, identity.principal.subjectId, id]);
    await indexRemove(s, { workspaceId: ws, kind: row.kind, id: row.asset_id });
    await record(s, { principal: identity.principal, operation: 'catalog.asset.trash', resource: { kind: row.kind, id: row.asset_id, version: `r${revision}` }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, payload: { root: id } });
  }
  return { revision: root.revision + 1 };
}

/**
 * * POST /v1/assets/{id}/trash (Move to Trash for query, dashboard or notebook, DAT-55): same folder mechanism (tombstone with which you deleted and root without ledger) for one item
 * only. Requires writing on the item; protected, without permission or other type responds 404. `revision` (If-Match) is optional: the editor only knows the query version, not the file
 * version. The content (consultation versions, dashboard document) is intact in the concept owner: restore everything back as it was. Returns the entry with the new revision.
 */
export async function trashEntry(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, revision: number | undefined, context: CatalogContext): Promise<WorkspaceEntry | Denied> {
  const ws = identity.principal.workspaceId;
  await lockWorkspace(s, ws);
  const row = await entry(s, ws, id);
  if (!row || (row.kind !== 'query' && row.kind !== 'app' && row.kind !== 'notebook' && row.kind !== 'file' && row.kind !== 'pipeline' && row.kind !== 'alert' && row.kind !== 'tess_agent') || row.workspace_role !== null) return hidden();
  const decision = await authorize(rt, s, identity, ref(s, ws, row), 'write', context);
  if (decision instanceof Denied) return decision;
  if (revision !== undefined) checkRevision(revision, row);
  await preflightTrash(rt,s,identity,row,context);
  const before = await toEntry(s, ws, row);
  const now = rt.now();
  const next = await bumpAsset(s, ws, id, now);
  await s.query('UPDATE fundacao.assets SET deleted_at=$4, deleted_by=$5, trash_root_id=$3 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, id, now, identity.principal.subjectId]);
  await indexRemove(s, { workspaceId: ws, kind: row.kind, id });
  await record(s, { principal: identity.principal, operation: 'catalog.asset.trash', resource: { kind: row.kind, id, version: `r${next}` }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, payload: { root: id } });
  return assertValid<WorkspaceEntry>('WorkspaceEntry', { ...before, revision: next, ref: { ...before.ref, version: `r${next}` } });
}

/**
 * * File status in the trash cycle, for whom you save the contents (see): 'none' = live or without file (internal query), 'trash' = in the bin (back to restore), 'gone' =
 * deleted at once (ledger) or removed. The policy treats deleted item as nonexistent, so there is no way to authorize reading an item in the trash: callers only reveal the
 * reason for who the owner is or who deleted it (`ownerSubjectId`, `deletedBy`) and responds 404 to others.
 */
export async function assetTrashInfo(s: TenantSession, ws: string, id: string): Promise<{ state: 'none' | 'trash' | 'gone'; ownerSubjectId: string | null; deletedBy: string | null }> {
  const row = (await s.query<{ deleted_at: Date | null; trash_root_id: string | null; deleted_by: string | null; owner_subject_id: string; purged: boolean }>(
    `SELECT a.deleted_at, a.trash_root_id, a.deleted_by, a.owner_subject_id, ${ledgerOf('a')} AS purged FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=$3`, [s.tenantId, ws, id])).rows[0];
  if (!row) return { state: 'none', ownerSubjectId: null, deletedBy: null };
  const state = row.purged ? 'gone' : row.deleted_at === null ? 'none' : row.trash_root_id !== null ? 'trash' : 'gone';
  return { state, ownerSubjectId: row.owner_subject_id, deletedBy: row.deleted_by };
}

/** Confidence code of installation/identity; does not accept body email from a Workspace request. */
export async function ensureWorkspaceHome(s: TenantSession, ws: string, account: HomeAccount, actor: Actor, now = new Date()): Promise<{ rootId: string; sharedId: string; homeId: string; draftsId: string; groupsId: string; created: boolean }> {
  checkName(account.email);
  await lockWorkspace(s, ws);
  const stable = (label: string) => 'ws-' + createHash('sha256').update(`${s.tenantId}\n${ws}\n${label}`).digest('hex').slice(0, 40);
  const rootId = stable('root'), usersId = stable('users'), sharedId = stable('shared'), groupsId = stable('groups'), homeId = stable(`home:${account.subjectId}`);
  // Repos (DAT-248, WSP-01): system folder at the root and Repos/<e-mail> of each person, where it creates Git folders (such as /Repos/<user> in the reference).
  const reposId = stable('repos'), reposHomeId = stable(`repos-home:${account.subjectId}`);
  const activeDrafts = (await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND workspace_role='drafts' AND deleted_at IS NULL", [s.tenantId,ws,homeId])).rows[0];
  const stableDraft = stable(`drafts:${account.subjectId}`);
  const occupied = (await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,stableDraft])).rowCount;
  const draftsId = activeDrafts?.asset_id ?? (occupied ? randomUUID() : stableDraft);
  let created = false;
  for (const item of [
    { id: rootId, parent: null, name: 'Workspace', role: 'root', owner: 'system-installer', subject: null },
    { id: usersId, parent: rootId, name: 'Users', role: 'users', owner: 'system-installer', subject: null },
    { id: sharedId, parent: rootId, name: 'Shared', role: 'shared', owner: 'system-installer', subject: null },
    { id: groupsId, parent: usersId, name: 'Groups', role: 'groups', owner: 'system-installer', subject: null },
    { id: homeId, parent: usersId, name: account.email, role: 'home', owner: account.subjectId, subject: account.subjectId },
    { id: draftsId, parent: homeId, name: 'Drafts', role: 'drafts', owner: account.subjectId, subject: null },
    { id: reposId, parent: rootId, name: 'Repos', role: 'repos', owner: 'system-installer', subject: null },
    { id: reposHomeId, parent: reposId, name: account.email, role: 'repos_home', owner: account.subjectId, subject: null },
  ]) {
    if (item.role === 'drafts') {
      // Home that already had a folder called Drafts (of the person himself) adopts it; if the name is occupied by something else, the Home goes on without Drafts (nothing is renamed or deleted).
      const taken = (await s.query<EntryRow>("SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name='Drafts' AND deleted_at IS NULL AND asset_id<>$4", [s.tenantId, ws, homeId, draftsId])).rows[0];
      if (taken) {
        if (taken.kind === 'folder' && taken.owner_subject_id === account.subjectId && taken.workspace_role === null && !(await s.query("SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND workspace_role='drafts'", [s.tenantId, ws, homeId])).rowCount) {
          const adopted = (await s.query<EntryRow>("UPDATE fundacao.assets SET workspace_role='drafts' WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *", [s.tenantId, ws, taken.asset_id])).rows[0]!;
          await record(s, { principal: actor.principal, operation: 'catalog.workspace.bootstrap', resource: ref(s, ws, adopted), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { role: 'drafts', parent: homeId, adopted: true } });
        }
        continue;
      }
    }
    // Repos arrived later (DAT-248): if the name is already occupied by another folder, the installation goes on without it (nothing is renamed or deleted).
    if ((item.role === 'repos' || item.role === 'repos_home') && (await s.query("SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL AND asset_id<>$5", [s.tenantId, ws, item.parent, item.name, item.id])).rowCount) continue;
    if (item.role === 'repos_home' && !(await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, reposId])).rowCount) continue;
    await siblingFree(s, ws, item.parent ?? '', item.name, item.id);
    const inserted = (await s.query<EntryRow>(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification,workspace_role,home_subject_id,created_at,updated_at)
      VALUES ($1,$2,$3,'folder',$4,$5,$6,'internal',$7,$8,$9,$9) ON CONFLICT (tenant_id,workspace_id,asset_id) DO NOTHING RETURNING *`, [s.tenantId, ws, item.id, item.parent, item.name, item.owner, item.role, item.subject, now])).rows[0];
    if (inserted) {
      if (item.role === 'home') created = true;
      await syncAssetIndex(s, ws, inserted);
      await record(s, { principal: actor.principal, operation: 'catalog.workspace.bootstrap', resource: ref(s, ws, inserted), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { role: item.role, parent: item.parent } });
    }
    if (item.role === 'drafts') continue;
    const policyId = 'ws-home-' + createHash('sha256').update(`${account.subjectId}\n${item.id}`).digest('hex').slice(0, 40);
    const existing = await s.query('SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3', [s.tenantId, ws, policyId]);
    if (!existing.rowCount) await publishPolicy(s, { actor: actor.principal, requestId: actor.requestId }, { policyId, workspaceId: ws, subject: { kind: 'human', id: account.subjectId }, resource: { kind: 'folder', id: item.id }, operations: item.role === 'home' || item.role === 'repos_home' ? ['read', 'write'] : ['read'] });
  }
  return { rootId, sharedId, homeId, draftsId, groupsId, created };
}

/**
 * * Jobs with Git code (DAT-248, JOB-07): hidden folder outside the Workspace tree (without parent; in reference the notebook searched
 * from the provider is ephemeral), with notebooks that the executions seek from the repository. One per person or service account that
 * performs jobs; only it reads and writes. Trust code: caller is the job executor, never the body of a request.
 */
export async function ensureJobCheckoutFolder(s: TenantSession, ws: string, subject: Pick<Principal, 'subjectId' | 'subjectKind'>, actor: Actor, now = new Date()): Promise<string> {
  await lockWorkspace(s, ws);
  const id = 'ws-' + createHash('sha256').update(`${s.tenantId}\n${ws}\njob-checkouts:${subject.subjectKind}:${subject.subjectId}`).digest('hex').slice(0, 40);
  const found = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, id])).rows[0];
  if (found && (found.workspace_role !== 'job_checkouts' || found.owner_subject_id !== subject.subjectId || found.deleted_at)) throw conflict();
  if (!found) {
    const inserted = (await s.query<EntryRow>(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification,workspace_role,created_at,updated_at)
      VALUES ($1,$2,$3,'folder',NULL,'Job checkouts',$4,'internal','job_checkouts',$5,$5) RETURNING *`, [s.tenantId, ws, id, subject.subjectId, now])).rows[0]!;
    await record(s, { principal: actor.principal, operation: 'catalog.workspace.job_checkouts', resource: ref(s, ws, inserted), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { subjectKind: subject.subjectKind } });
  }
  const policyId = 'ws-jobgit-' + createHash('sha256').update(`${subject.subjectKind}\n${subject.subjectId}\n${id}`).digest('hex').slice(0, 40);
  if (!(await s.query('SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3', [s.tenantId, ws, policyId])).rowCount)
    await publishPolicy(s, { actor: actor.principal, requestId: actor.requestId }, { policyId, workspaceId: ws, subject: { kind: subject.subjectKind, id: subject.subjectId }, resource: { kind: 'folder', id }, operations: ['read', 'write'] });
  return id;
}

/** Transformation calls after saving, or backfill, without changing SQL/versons. An existing file is never repositioned. */
export async function registerQueryFile(s: TenantSession, ws: string, input: { queryId: string; ownerSubjectId: string; parentId: string | null; createdAt: Date }, actor: Actor): Promise<boolean> {
  await lockWorkspace(s, ws);
  const existing = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, input.queryId])).rows[0];
  if (existing) {
    if (existing.kind !== 'query' || existing.owner_subject_id !== input.ownerSubjectId) throw conflict();
    if (existing.parent_id !== null || input.parentId === null || !(await entry(s, ws, existing.asset_id))) return false;
    const parent = await entry(s, ws, input.parentId);
    if (!parent || parent.kind !== 'folder') throw conflict();
    await assertWorkspaceParent(s, ws, input.parentId);
    await siblingFree(s, ws, input.parentId, existing.name, existing.asset_id);
    const attached = (await s.query<EntryRow>('UPDATE fundacao.assets SET parent_id=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *', [s.tenantId,ws,input.queryId,input.parentId])).rows[0]!;
    await syncAssetIndex(s, ws, attached);
    await record(s, { principal: actor.principal, operation: 'catalog.query.file', resource: ref(s, ws, attached), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { parent: input.parentId, owner: input.ownerSubjectId, backfill: true } });
    return true;
  }
  let parentId = input.parentId;
  // New query without folder goes to home drafts of the owner (or Home if she doesn't have Drafts yet).
  if (!parentId) {
    const home = (await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND home_subject_id=$3 AND deleted_at IS NULL", [s.tenantId, ws, input.ownerSubjectId])).rows[0]?.asset_id ?? null;
    if (home) {
      const account = (await s.query<{name:string}>('SELECT name FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,ws,home])).rows[0]!;
      await ensureWorkspaceHome(s,ws,{ subjectId:input.ownerSubjectId,email:account.name },actor);
    }
    const drafts = home ? (await s.query<{ asset_id: string }>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND workspace_role='drafts' AND deleted_at IS NULL", [s.tenantId, ws, home])).rows[0]?.asset_id ?? null : null;
    parentId = drafts ?? home;
  }
  if (parentId) {
    const parent = await entry(s, ws, parentId);
    if (!parent || parent.kind !== 'folder') throw conflict();
    await assertWorkspaceParent(s, ws, parentId);
    await siblingFree(s, ws, parentId, input.queryId);
  }
  const row = (await s.query<EntryRow>(`INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification,created_at,updated_at)
    VALUES ($1,$2,$3::text,'query',$4,$3::text,$5,'internal',$6,$6) RETURNING *`, [s.tenantId, ws, input.queryId, parentId, input.ownerSubjectId, input.createdAt])).rows[0]!;
  await syncAssetIndex(s, ws, row);
  await record(s, { principal: actor.principal, operation: 'catalog.query.file', resource: ref(s, ws, row), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { parent: parentId, owner: input.ownerSubjectId } });
  return true;
}

/** Living Home Folder of the subject, or null if not yet. */
export async function homeFolderOf(s: TenantSession, ws: string, subjectId: string): Promise<string | null> {
  return (await s.query<{ asset_id: string }>('SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND home_subject_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, subjectId])).rows[0]?.asset_id ?? null;
}

/** First free name in the folder: the name itself, then "name (1)", "name (2)"... (limit of 256 characters respected). */
export async function freeSiblingName(s: TenantSession, ws: string, parentId: string, name: string, maxLength = 256): Promise<string> {
  for (let n = 0; n < 1000; n++) {
    const suffix = n === 0 ? '' : ` (${n})`;
    const candidate = name.slice(0, maxLength - suffix.length) + suffix;
    const taken = await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL', [s.tenantId, ws, parentId, candidate]);
    if (!taken.rowCount) return candidate;
  }
  throw conflict();
}

/** Backfill: puts a loose born app in the home folder. Impotent: only moves live app, from the same owner and without folder; busy name wins suffix. */
export async function attachAppFile(s: TenantSession, ws: string, input: { appId: string; ownerSubjectId: string; parentId: string }, actor: Actor): Promise<boolean> {
  await lockWorkspace(s, ws);
  const existing = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, input.appId])).rows[0];
  if (!existing || existing.kind !== 'app' || existing.deleted_at !== null || existing.owner_subject_id !== input.ownerSubjectId || existing.parent_id !== null) return false;
  const parent = await entry(s, ws, input.parentId);
  if (!parent || parent.kind !== 'folder') return false;
  await assertWorkspaceParent(s, ws, input.parentId);
  const name = await freeSiblingName(s, ws, input.parentId, existing.name);
  const attached = (await s.query<EntryRow>('UPDATE fundacao.assets SET parent_id=$4,name=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *', [s.tenantId, ws, input.appId, input.parentId, name])).rows[0]!;
  await syncAssetIndex(s, ws, attached);
  await record(s, { principal: actor.principal, operation: 'catalog.app.file', resource: ref(s, ws, attached), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { parent: input.parentId, owner: input.ownerSubjectId, backfill: true } });
  return true;
}

/** Path of the folder containing the item (`/Users/ana@x/Pasta`), or null if loose; `/` when the folder is root. */
async function parentPath(s: TenantSession, ws: string, id: string): Promise<string | null> {
  const ancestry = await chain(s, ws, id);
  if (!ancestry || !ancestry[1]) return null;
  return '/' + ancestry.slice(1).reverse().filter(item => item.workspace_role !== 'root').map(item => item.name).join('/');
}

/**
 * * Short name and path of Workspace item for Recents (DAT-55). Folder: must be readable (all ascendancy); denied and nonexistent respond equal. Query: reading the
 * query has already been decided by Transformation; here only its place in the tree (file name and folder), and the path disappears if the folder is not readable (is
 * protected). Returns null when the query is not yet Workspace file (who calls uses id).
 */
export async function describeWorkspaceEntry(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, kind: 'folder' | 'query' | 'app' | 'notebook' | 'pipeline' | 'file' | 'alert' | 'tess_agent', context: CatalogContext): Promise<{ name: string; path: string | null } | Denied | null> {
  const ws = identity.principal.workspaceId;
  const row = await entry(s, ws, id);
  if (kind === 'folder') {
    if (!row || row.kind !== 'folder') return hidden();
    const decision = await readable(rt, s, identity, row, context);
    if (decision instanceof Denied) return decision;
    return { name: row.workspace_role === 'root' ? '/' : row.name, path: await parentPath(s, ws, id) };
  }
  if (!row || row.kind !== kind) return null;
  const parent = row.parent_id ? await entry(s, ws, row.parent_id) : null;
  const visible = parent !== null && !((await readable(rt, s, identity, parent, context)) instanceof Denied);
  return { name: row.name, path: visible ? await parentPath(s, ws, id) : null };
}

/**
 * * Removes from the Workspace (ARQUIVO tombstone, without ledger) queries whose id starts with the reserved prefix of internal queries (catalog sample). The
 * Transformation query, runs and results are as they are; only the file disappears from the tree, search and lists. Impotent; returns the removed ids. Trust code (bootstrap).
 */
export async function retireQueryFiles(s: TenantSession, ws: string, idPrefix: string, actor: Actor): Promise<string[]> {
  await lockWorkspace(s, ws);
  const { rows } = await s.query<{ asset_id: string }>(
    "SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND kind='query' AND left(asset_id, length($3::text)) = $3::text AND deleted_at IS NULL ORDER BY asset_id", [s.tenantId, ws, idPrefix]);
  const retired: string[] = [];
  for (const { asset_id } of rows) {
    const row = (await s.query<EntryRow>('UPDATE fundacao.assets SET deleted_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *', [s.tenantId, ws, asset_id])).rows[0]!;
    await indexRemove(s, { workspaceId: ws, kind: 'query', id: asset_id });
    await record(s, { principal: actor.principal, operation: 'catalog.query.retire', resource: ref(s, ws, row), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { reason: 'internal', prefix: idPrefix } });
    retired.push(asset_id);
  }
  return retired;
}

// --- Recycle Bin and Shared with me (DAT-55) ---

/** Days an item stays in Recycle Bin before automatic final deletion. */
export const trashRetentionDays = 30;
const trashCutoff = (now: Date): Date => new Date(now.getTime() - trashRetentionDays * 86_400_000);

/** Parent's path to a trash item, even though his parent is also in the dumpster (the place he came from). */
async function originalPath(s: TenantSession, ws: string, parentId: string | null): Promise<string | null> {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = parentId;
  while (current !== null && !seen.has(current) && names.length < 128) {
    seen.add(current);
    const row = (await s.query<{ name: string; parent_id: string | null; workspace_role: string | null }>('SELECT name,parent_id,workspace_role FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', [s.tenantId, ws, current])).rows[0];
    if (!row) return null;
    if (row.workspace_role !== 'root') names.push(row.name);
    current = row.parent_id;
  }
  return parentId === null ? null : '/' + names.reverse().join('/');
}

/** GET /v1/trash: the roots that the person himself has deleted and that have not yet been purged (no line on the ledger), the latest first. */
export async function listTrash(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, _context: CatalogContext): Promise<TrashPage> {
  const ws = identity.principal.workspaceId, limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid('limit');
  const binding = { t: s.tenantId, w: ws, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null, f: 'trash', o: 'deleted_at:desc' };
  let offset = query.cursor === undefined ? 0 : verifyCursor(rt.cursorKey, 'workspace-cursor', query.cursor, binding, rt.now().getTime());
  const rows = (await s.query<EntryRow & { contains: number; app_kind: TrashItem['appKind'] | null }>(
    `SELECT a.*, (SELECT count(*)::int FROM fundacao.assets m WHERE m.tenant_id=a.tenant_id AND m.workspace_id=a.workspace_id AND m.trash_root_id=a.asset_id) AS contains,
            (SELECT ap.draft->>'kind' FROM aplicacoes.applications ap WHERE ap.tenant_id=a.tenant_id AND ap.workspace_id=a.workspace_id AND ap.app_id=a.asset_id AND a.kind='app') AS app_kind
       FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_by=$3 AND a.trash_root_id=a.asset_id AND a.deleted_at IS NOT NULL AND a.deleted_at>$6 AND NOT ${ledgerOf('a')}
      ORDER BY a.deleted_at DESC, a.asset_id DESC LIMIT $4 OFFSET $5`, [s.tenantId, ws, identity.principal.subjectId, limit + 1, offset, trashCutoff(rt.now())])).rows;
  const page = rows.slice(0, limit);
  offset += page.length;
  const items: TrashItem[] = [];
  for (const row of page) {
    items.push({ resource: ref(s, ws, row), kind: row.kind as TrashItem['kind'], ...(row.app_kind ? { appKind: row.app_kind } : {}), name: row.name, path: await originalPath(s, ws, row.parent_id), ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(), deletedAt: row.deleted_at!.toISOString(), contains: row.contains });
  }
  const nextCursor = rows.length > limit ? signCursor(rt.cursorKey, 'workspace-cursor', binding, offset, rt.now().getTime() + rt.cursorTtlSeconds * 1000) : null;
  return assertValid<TrashPage>('TrashPage', { items, nextCursor, trashRetentionDays });
}

/**
 * * POST /v1/trash/{id}/restore: returns the deleted root (and what was inside) by the person who has deleted it. Returns to the original parent if it exists, is legible and recordable for
 * it; otherwise it goes to her Home. Busy name in destination wins " (1)", " (2)"... Never restores what has been purged (line in the ledger): the purged root is 404 and the purged limb is left out.
 */
export async function restoreFromTrash(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, revision: number | undefined, context: CatalogContext): Promise<WorkspaceEntry | Denied> {
  const ws = identity.principal.workspaceId, subject = identity.principal.subjectId;
  await lockWorkspace(s, ws);
  const root = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=$3 AND a.deleted_at IS NOT NULL AND a.trash_root_id=a.asset_id AND a.deleted_by=$4 AND a.deleted_at>$5 AND NOT ${ledgerOf('a')} FOR UPDATE`, [s.tenantId, ws, id, subject, trashCutoff(rt.now())])).rows[0];
  if (!root) return hidden();
  if (revision !== undefined) checkRevision(revision, root);
  // Destination: the parent from which he came, if alive, readable and recordable (not navigation); but Home.
  let target: EntryRow | null = null;
  let fellBack = false;
  const original = root.parent_id ? await entry(s, ws, root.parent_id) : null;
  if (original && original.kind === 'folder' && original.workspace_role !== 'users' && original.workspace_role !== 'groups'
    && !(await readable(rt, s, identity, original, context) instanceof Denied) && !(await authorize(rt, s, identity, ref(s, ws, original), 'write', context) instanceof Denied)) target = original;
  if (!target) {
    const home = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND home_subject_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, subject])).rows[0];
    // No Home yet: the file that was already loose (no folder) returns loose; the one that had folder and has no Home has nowhere to go back.
    if (home) { target = home; fellBack = true; } else if (root.parent_id !== null) return hidden();
  }
  if (target) await assertWorkspaceParent(s, ws, target.asset_id);
  let name = root.name;
  for (let n = 1; target && (await s.query('SELECT 1 FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND parent_id=$3 AND name=$4 AND deleted_at IS NULL AND asset_id<>$5', [s.tenantId, ws, target.asset_id, name, id])).rowCount; n += 1) {
    name = `${root.name} (${n})`.slice(0, 256);
    if (n > 1000) throw conflict();
  }
  const members = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.trash_root_id=$3 AND NOT ${ledgerOf('a')} ORDER BY a.asset_id`, [s.tenantId, ws, id])).rows;
  for(const port of rt.assetTrashDependents?.values()??[])await port.beforeRestoreBatch?.(s,identity,members.map(row=>({kind:row.kind,id:row.asset_id})),context);
  const now = rt.now();
  let restoredRoot = root;
  for (const row of members) {
    const rootRow = row.asset_id === id;
    const updated = (await s.query<EntryRow>(
      `UPDATE fundacao.assets SET deleted_at=NULL, deleted_by=NULL, trash_root_id=NULL, revision=revision+1, updated_at=$4${rootRow ? ', name=$5, parent_id=$6' : ''}
        WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *`,
      rootRow ? [s.tenantId, ws, row.asset_id, now, name, target?.asset_id ?? null] : [s.tenantId, ws, row.asset_id, now])).rows[0]!;
    await syncAssetIndex(s, ws, updated);
    if (rootRow) restoredRoot = updated;
  }
  await record(s, { principal: identity.principal, operation: 'catalog.asset.restore', resource: ref(s, ws, restoredRoot), decision: 'allowed', policyVersion: 'none', requestId: context.requestId, payload: { restored: members.length, parent: target?.asset_id ?? null, fallbackToHome: fellBack, renamed: name !== root.name } });
  return toEntry(s, ws, restoredRoot);
}


/** Makes the deletion of a root from the trash (and what was inside definitive): line in the ledger, which never returns. Impotent. */
async function expunge(s: TenantSession, ws: string, rootId: string, reason: 'user_request' | 'retention' | 'administrative'): Promise<{ count: number; added: number }> {
  const members = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.trash_root_id=$3 AND NOT ${ledgerOf('a')} ORDER BY a.asset_id`, [s.tenantId, ws, rootId])).rows;
  let added = 0;
  for (const row of members) {
    added += (await s.query('INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [s.tenantId, ws, row.kind, row.asset_id, reason])).rowCount ?? 0;
    await indexRemove(s, { workspaceId: ws, kind: row.kind, id: row.asset_id });
  }
  return { count: members.length, added };
}

/** DELETE /v1/trash/{id}: deletes a root from the person's own trash. Root of another person, already purged or missing is 404 (the repeated call too). */
export async function purgeTrashItem(_rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, context: CatalogContext): Promise<{ purged: number } | Denied> {
  const ws = identity.principal.workspaceId;
  await lockWorkspace(s, ws);
  const root = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.asset_id=$3 AND a.deleted_at IS NOT NULL AND a.trash_root_id=a.asset_id AND a.deleted_by=$4 AND NOT ${ledgerOf('a')} FOR UPDATE`, [s.tenantId, ws, id, identity.principal.subjectId])).rows[0];
  if (!root) return hidden();
  const { count, added } = await expunge(s, ws, id, 'user_request');
  await record(s, { principal: identity.principal, operation: 'catalog.asset.purge', resource: ref(s, ws, root), decision: 'allowed', policyVersion: 'none', requestId: context.requestId, payload: { purged: count, ledger: added } });
  return { purged: count };
}

/** DELETE /v1/trash: Empty the person's own trash. Impotent: empty dump continues 204. */
export async function emptyTrash(_rt: Runtime, s: TenantSession, identity: ResolvedIdentity, context: CatalogContext): Promise<{ purged: number }> {
  const ws = identity.principal.workspaceId;
  await lockWorkspace(s, ws);
  const roots = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_by=$3 AND a.trash_root_id=a.asset_id AND a.deleted_at IS NOT NULL AND NOT ${ledgerOf('a')} ORDER BY a.asset_id FOR UPDATE`, [s.tenantId, ws, identity.principal.subjectId])).rows;
  let purged = 0;
  for (const root of roots) purged += (await expunge(s, ws, root.asset_id, 'user_request')).count;
  if (roots.length) await record(s, { principal: identity.principal, operation: 'catalog.trash.empty', resource: ref(s, ws, roots[0]!), decision: 'allowed', policyVersion: 'none', requestId: context.requestId, payload: { roots: roots.length, purged } });
  return { purged };
}

/**
 * * Automatic definitive deletion: everything that has been in the trash for more than 30 days enters the ledger. Trust code (bootstrap), idempotent: what is already in the ledger is not touched.
 * Returns the ids of the purged roots.
 */
export async function purgeExpiredTrash(s: TenantSession, ws: string, actor: Actor, now = new Date()): Promise<string[]> {
  await lockWorkspace(s, ws);
  const roots = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.trash_root_id=a.asset_id AND a.deleted_at IS NOT NULL AND a.deleted_at<=$3 AND NOT ${ledgerOf('a')} ORDER BY a.asset_id`, [s.tenantId, ws, trashCutoff(now)])).rows;
  for (const root of roots) {
    const { count, added } = await expunge(s, ws, root.asset_id, 'retention');
    await record(s, { principal: actor.principal, operation: 'catalog.asset.purge', resource: ref(s, ws, root), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { purged: count, ledger: added, reason: 'retention' } });
  }
  return roots.map(root => root.asset_id);
}

/**
 * * Settings › Workspace admin › Advanced › Permanently purge workspace storage (DAT-272, SET-15): the entire workspace dump, of all people, comes out for good
 * by the same purge of manual deletion (ledger and search index), with administrative reason. Caller checked he's an administrator, returns how many items he left.
 */
export async function purgeWorkspaceTrash(s: TenantSession, ws: string, actor: Actor): Promise<{ roots: number; purged: number }> {
  await lockWorkspace(s, ws);
  const roots = (await s.query<EntryRow>(`SELECT a.* FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.trash_root_id=a.asset_id AND a.deleted_at IS NOT NULL AND NOT ${ledgerOf('a')} ORDER BY a.asset_id FOR UPDATE`, [s.tenantId, ws])).rows;
  let purged = 0;
  for (const root of roots) {
    const { count, added } = await expunge(s, ws, root.asset_id, 'administrative');
    purged += count;
    await record(s, { principal: actor.principal, operation: 'catalog.asset.purge', resource: ref(s, ws, root), decision: 'allowed', policyVersion: 'none', requestId: actor.requestId, payload: { purged: count, ledger: added, reason: 'administrative' } });
  }
  return { roots: roots.length, purged };
}

/** Scheduler tick: execution with datacube_app and RLS, one workspace at a time, by the same purge of manual deletion. */
export async function tickTrashRetention(s: TenantSession, context: CatalogContext, now = new Date()): Promise<number> {
  const { rows } = await s.query<{ workspace_id: string }>(`SELECT DISTINCT a.workspace_id FROM fundacao.assets a
    WHERE a.tenant_id=$1 AND a.trash_root_id=a.asset_id AND a.deleted_at<=$2 AND NOT ${ledgerOf('a')} ORDER BY a.workspace_id`, [s.tenantId, trashCutoff(now)]);
  let purged = 0;
  for (const row of rows) {
    const principal: Principal = { tenantId: s.tenantId, workspaceId: row.workspace_id, subjectId: 'svc-trash-retention', subjectKind: 'service', groups: [], purpose: 'retention', sessionExpiresAt: new Date(now.getTime() + 60000).toISOString() };
    purged += (await purgeExpiredTrash(s, row.workspace_id, { principal, requestId: context.requestId }, now)).length;
  }
  return purged;
}

interface SharedRow extends EntryRow { shared_at: Date; app_kind: NonNullable<WorkspaceEntry['appKind']> | null }

/**
 * * GET /v1/shared-with-me: objects of OUTRAS people (paste, query or app) that a policy rule with exact id grants to the person, direct or by a group of it, in the last 90 days. It comes from
 * any folder (does not require reading the ascendancy: the original object opens by the permissions received); the path only appears if the folder containing it is readable. Never includes
 * booked folders (Shared), which the person is owner, which expired, is either in the trash or has been purged. Latest first.
 */
export async function listSharedWithMe(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, query: { limit?: number; cursor?: string }, context: CatalogContext): Promise<SharedWithMePage> {
  const ws = identity.principal.workspaceId, limit = query.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw invalid('limit');
  const binding = { t: s.tenantId, w: ws, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null, f: 'shared', o: 'shared_at:desc' };
  let offset = query.cursor === undefined ? 0 : verifyCursor(rt.cursorKey, 'workspace-cursor', query.cursor, binding, rt.now().getTime());
  const now = rt.now(), since = new Date(now.getTime() - 90 * 86_400_000);
  const rows = (await s.query<SharedRow>(
    `SELECT a.*, g.shared_at, (SELECT ap.draft->>'kind' FROM aplicacoes.applications ap WHERE ap.tenant_id=a.tenant_id AND ap.workspace_id=a.workspace_id AND ap.app_id=a.asset_id) AS app_kind
       FROM fundacao.assets a JOIN (
         SELECT p.resource_kind, p.resource_id, max(pp.created_at) AS shared_at FROM fundacao.effective_policies p
            JOIN fundacao.policies pp ON pp.tenant_id=p.tenant_id AND pp.workspace_id=p.workspace_id AND pp.policy_id=p.policy_id AND pp.policy_version=p.policy_version
          WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.resource_id IS NOT NULL AND p.resource_kind IN ('folder','query','app') AND 'read'=ANY(p.operations)
            AND p.policy_id NOT LIKE 'owner-read-%' AND (p.expires_at IS NULL OR p.expires_at>$4)
            AND ((p.subject_kind='human' AND p.subject_id=$3::text) OR (p.subject_kind='group' AND p.subject_id=ANY($5::text[])))
          GROUP BY p.resource_kind, p.resource_id HAVING max(pp.created_at)>=$6) g ON g.resource_kind=a.kind AND g.resource_id=a.asset_id
      WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.deleted_at IS NULL AND a.workspace_role IS NULL AND a.home_subject_id IS NULL AND a.owner_subject_id<>$3::text AND NOT ${ledgerOf('a')}
      ORDER BY g.shared_at DESC, a.asset_id DESC LIMIT $7 OFFSET $8`, [s.tenantId, ws, identity.principal.subjectId, now, identity.principal.groups, since, limit + 1, offset])).rows;
  const page = rows.slice(0, limit);
  offset += page.length;
  const items = [];
  for (const row of page) {
    // The path is given protected: only appears if the folder containing the item is readable in full.
    const parent = row.parent_id ? await entry(s, ws, row.parent_id) : null;
    const visible = parent !== null && !((await readable(rt, s, identity, parent, context)) instanceof Denied);
    items.push({ resource: ref(s, ws, row), kind: row.kind, ...(row.app_kind ? { appKind: row.app_kind } : {}), name: row.name, path: visible ? await parentPath(s, ws, row.asset_id) : null, ownerSubjectId: row.owner_subject_id, sharedAt: row.shared_at.toISOString() });
  }
  const nextCursor = rows.length > limit ? signCursor(rt.cursorKey, 'workspace-cursor', binding, offset, rt.now().getTime() + rt.cursorTtlSeconds * 1000) : null;
  return assertValid<SharedWithMePage>('SharedWithMePage', { items, nextCursor });
}

/** Canonic reading of folder and ascendancy; it does not use textual path as identity. */
export async function readWorkspaceFolder(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: CatalogContext): Promise<WorkspaceEntry | Denied> {
 await lockWorkspace(s,i.principal.workspaceId);
 const row=await entry(s,i.principal.workspaceId,id);
 if(!row||row.kind!=='folder'||await readable(rt,s,i,row,ctx) instanceof Denied)return hidden();
 return toEntry(s,i.principal.workspaceId,row);
}

export async function getWorkspaceEntry(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: CatalogContext): Promise<WorkspaceEntry | Denied> {
 const row = await entry(s,i.principal.workspaceId,id);
 if(!row || await authorize(rt,s,i,ref(s,i.principal.workspaceId,row),'read',ctx) instanceof Denied)return hidden();
 const parent=row.parent_id?await entry(s,i.principal.workspaceId,row.parent_id):null;
 const visible=!parent || !(await readable(rt,s,i,parent,ctx) instanceof Denied);
 return toEntry(s,i.principal.workspaceId,row,visible);
}

/**
 * * Location filter of the lists of other owners (R2A, ALR-03 of alerts), such as Queries parentId: the ids of the content of the requested type stored in
 * the folder or subfolders. Folder that the person does not read returns null (not to say if it exists). The owner still authorizes each item.
 */
export async function workspaceContentUnder(rt: Runtime, s: TenantSession, i: ResolvedIdentity, parentId: string, kind: 'alert', ctx: CatalogContext): Promise<string[] | null> {
  if (await getWorkspaceEntry(rt, s, i, parentId, ctx) instanceof Denied) return null;
  const { rows } = await s.query<{ asset_id: string }>(`WITH RECURSIVE tree AS (
      SELECT f.asset_id FROM fundacao.assets f WHERE f.tenant_id=$1 AND f.workspace_id=$2 AND f.asset_id=$3 AND f.deleted_at IS NULL
      UNION SELECT c.asset_id FROM fundacao.assets c JOIN tree ON c.tenant_id=$1 AND c.workspace_id=$2 AND c.parent_id=tree.asset_id AND c.deleted_at IS NULL)
    SELECT a.asset_id FROM fundacao.assets a WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.kind=$4 AND a.deleted_at IS NULL AND a.parent_id IN (SELECT asset_id FROM tree)
    ORDER BY a.asset_id LIMIT 10001`, [s.tenantId, i.principal.workspaceId, parentId, kind]);
  if (rows.length > 10000) throw new Refusal(429, 'quota_exceeded');
  return rows.map(r => r.asset_id);
}

/** Canon destination of creation of the owners: living, readable and recordable paste; without ID, Home of the person himself. */
export async function resolveWorkspaceFolder(rt: Runtime, s: TenantSession, i: ResolvedIdentity, parentId: string | undefined, ctx: CatalogContext): Promise<WorkspaceEntry | Denied> {
  const ws = i.principal.workspaceId;
  if (parentId === undefined && i.principal.subjectKind !== 'human') throw new Refusal(400, 'invalid_schema', [{field: 'parentId', reason: 'required'}]);
  await lockWorkspace(s, ws);
  if (parentId === undefined) {
    if (!await homeFolderOf(s, ws, i.principal.subjectId)) await ensureWorkspaceHome(s, ws, {subjectId: i.principal.subjectId, email: i.principal.subjectId}, {principal: i.principal, requestId: ctx.requestId});
    parentId = await homeFolderOf(s, ws, i.principal.subjectId) ?? undefined;
  }
  if (!parentId) return hidden();
  const parent = await entry(s, ws, parentId);
  if (!parent || parent.kind !== 'folder' || ['users', 'groups', 'root'].includes(parent.workspace_role ?? '')) return hidden();
  if (await readable(rt, s, i, parent, ctx) instanceof Denied || await authorize(rt, s, i, ref(s, ws, parent), 'write', ctx) instanceof Denied) return hidden();
  await assertWorkspaceParent(s, ws, parentId);
  return toEntry(s, ws, parent);
}

/** Owners' port; ID comes from content creation, never from a generic route. */
export async function registerWorkspaceContent(rt: Runtime, s: TenantSession, i: ResolvedIdentity, input: { id: string; kind: 'alert' | 'tess_agent'; name: string; parentId?: string }, ctx: CatalogContext): Promise<void> {
  const ws = i.principal.workspaceId;
  checkName(input.name); await lockWorkspace(s, ws);
  if (!input.parentId && !await homeFolderOf(s,ws,i.principal.subjectId)) await ensureWorkspaceHome(s,ws,{subjectId:i.principal.subjectId,email:i.principal.subjectId},{principal:i.principal,requestId:ctx.requestId});
  const parentId = input.parentId ?? await homeFolderOf(s, ws, i.principal.subjectId);
  if (!parentId) throw new Refusal(404,'not_found',[{field:'parentId',reason:'required'}]);
  const parent = await entry(s,ws,parentId);
  if (!parent || parent.kind !== 'folder' || ['users','groups','root'].includes(parent.workspace_role ?? '')) throw new Refusal(404,'not_found');
  if (await readable(rt,s,i,parent,ctx) instanceof Denied || await authorize(rt,s,i,ref(s,ws,parent),'write',ctx) instanceof Denied) throw new Refusal(404,'not_found');
  await assertWorkspaceParent(s,ws,parentId); await siblingFree(s,ws,parentId,input.name,input.id);
  const row = (await s.query<EntryRow>(`INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,parent_id,owner_subject_id,classification) VALUES($1,$2,$3,$4,$5,$6,$7,'internal') RETURNING *`,[s.tenantId,ws,input.id,input.kind,input.name,parentId,i.principal.subjectId])).rows[0]!;
  await syncAssetIndex(s,ws,row);
  await record(s,{principal:i.principal,operation:'catalog.asset.attach',resource:ref(s,ws,row),decision:'allowed',policyVersion:'none',requestId:ctx.requestId,payload:{parent:parentId}});
}

/**
 * * Owners port (DAT-248, Action "Chouse location", like projeto/pasta of a Palantir Foundry feature): save the contents in a Workspace folder or
 * change folder. Caller has already decided that the person can change the content; here are worth the destination folder (readable in full, saveable
 * and not reserved) and the free name in it. id is the one of the contents in the owner, as in alerts. Returns the folder and its path.
 */
export async function placeWorkspaceContent(rt: Runtime, s: TenantSession, i: ResolvedIdentity, input: { id: string; kind: 'action'; name: string; parentId: string }, ctx: CatalogContext): Promise<{ folder: ResourceRef; path: string }> {
  const ws = i.principal.workspaceId;
  checkName(input.name); await lockWorkspace(s, ws);
  const parent = await entry(s, ws, input.parentId);
  if (!parent || parent.kind !== 'folder' || ['users', 'groups', 'root'].includes(parent.workspace_role ?? '')) throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }]);
  if (await readable(rt, s, i, parent, ctx) instanceof Denied || await authorize(rt, s, i, ref(s, ws, parent), 'write', ctx) instanceof Denied) throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }]);
  await assertWorkspaceParent(s, ws, parent.asset_id);
  const existing = (await s.query<EntryRow>('SELECT * FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 FOR UPDATE', [s.tenantId, ws, input.id])).rows[0];
  if (existing && (existing.kind !== input.kind || existing.deleted_at !== null)) throw conflict();
  await siblingFree(s, ws, parent.asset_id, input.name, input.id);
  const now = rt.now();
  const row = existing
    ? (await s.query<EntryRow>('UPDATE fundacao.assets SET parent_id=$4,name=$5,revision=revision+1,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 RETURNING *', [s.tenantId, ws, input.id, parent.asset_id, input.name, now])).rows[0]!
    : (await s.query<EntryRow>(`INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,parent_id,owner_subject_id,classification,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'internal',$8,$8) RETURNING *`, [s.tenantId, ws, input.id, input.kind, input.name, parent.asset_id, i.principal.subjectId, now])).rows[0]!;
  await record(s, { principal: i.principal, operation: existing ? 'catalog.asset.move' : 'catalog.asset.attach', resource: ref(s, ws, row), decision: 'allowed', policyVersion: 'none', requestId: ctx.requestId, payload: { parent: parent.asset_id } });
  return { folder: ref(s, ws, parent), path: (await parentPath(s, ws, row.asset_id)) ?? '/' };
}

/** Where the content is in Workspace: null if it has not been stored in a folder; `path` null if the folder exists but the person does not read it in full. */
export async function workspaceContentLocation(rt: Runtime, s: TenantSession, i: ResolvedIdentity, input: { id: string; kind: 'action' }, ctx: CatalogContext): Promise<{ folder: ResourceRef | null; path: string | null }> {
  const ws = i.principal.workspaceId, row = await entry(s, ws, input.id);
  if (!row || row.kind !== input.kind || !row.parent_id) return { folder: null, path: null };
  const parent = await entry(s, ws, row.parent_id);
  if (!parent) return { folder: null, path: null };
  const visible = !(await readable(rt, s, i, parent, ctx) instanceof Denied);
  return { folder: ref(s, ws, parent), path: visible ? await parentPath(s, ws, row.asset_id) : null };
}
