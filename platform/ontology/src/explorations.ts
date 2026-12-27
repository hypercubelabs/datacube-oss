// Object Explorer's saved explorations and lists and personal folders (DAT-248, EXP-01 to EXP-05 and EXP-10), such as in Palantir Foundry.
// - Exploration: type, search, filters, graphics, mode and the set of departure of a Search around. List: objects (server ids) of the type.
// - Owner: who created. Others only as a policy rule `exploration/<id>` (Can view, Can edit, Can manage) of the permission service; none
//   Parallel access list. Those who do not read the object type do not see its exploration (neither the owner): filters and ids would reveal data of the type.
// - Folder: personal (RLS per subject). The folder stored in the farm is from the owner; for others it appears at the root.
// Denied and nonexistent respond equal (404); those who read but cannot change receive 403. Written with If-Match (revision) and Idempotency-Key.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertIdempotencyKey, beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { ObjectExploration, ObjectExplorationFolder, ObjectExplorationFolderPage, ObjectExplorationFolderRequest, ObjectExplorationPage, ObjectExplorationRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { subjectClause } from '@datacube/policy';
import type { PermissionTarget } from '@datacube/policy';
import { typeOfObjectId } from './ids.ts';
import { listPage } from './pagination.ts';
import type { ListOptions } from './pagination.ts';
import { canReadType } from './query.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';

type Access = ObjectExploration['access'];
interface Row {
  exploration_id: string; owner_subject_id: string; owner_kind: 'human' | 'service'; kind: 'exploration' | 'list'; name: string; type_id: string;
  folder_id: string | null; state: ObjectExplorationRequest['state']; object_ids: string[]; revision: number; created_at: Date; updated_at: Date;
}
interface FolderRow { folder_id: string; name: string; revision: number; created_at: Date; updated_at: Date }

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const trail = (context: OntologyContext) => (context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId });
const columns = 'exploration_id, owner_subject_id, owner_kind, kind, name, type_id, folder_id, state, object_ids, revision, created_at, updated_at';
/** Owner only in his own session: with delegation (a service acting by the person) it is worth politics, as in the permission service. */
const owns = (identity: ResolvedIdentity, row: Pick<Row, 'owner_subject_id' | 'owner_kind'>) => !identity.delegate && row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind;

async function load(session: TenantSession, workspaceId: string, id: string, lock = false): Promise<Row | null> {
  const { rows } = await session.query<Row>(`SELECT ${columns} FROM ontologia.object_explorations WHERE tenant_id = $1 AND workspace_id = $2 AND exploration_id = $3${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, id]);
  return rows[0] ?? null;
}

/** Permission Service Target (GET/PUT /v1/permissions/exploration/{id}): the owner is the one who created it; no column. */
export async function explorationPermissionTarget(session: TenantSession, workspaceId: string, id: string): Promise<PermissionTarget | null> {
  const row = await load(session, workspaceId, id);
  return row ? { id, workspaceId, ownerSubjectId: row.owner_subject_id, ownerKind: row.owner_kind, resourceKind: 'exploration', revision: `r${row.revision}`, columns: [] } : null;
}

/** What a person can do with exploitation: null (does not see), view, edit or manage. Each policy decision is audited. */
async function accessOf(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: Row, context: OntologyContext, types: Map<string, boolean>): Promise<Access | null> {
  let readable = types.get(row.type_id);
  if (readable === undefined) { readable = await canReadType(rt, session, identity, row.type_id, context); types.set(row.type_id, readable); }
  if (!readable) return null;
  if (owns(identity, row)) return 'manage';
  const ref = policyRef(session, identity.principal.workspaceId, 'exploration', row.exploration_id, `r${row.revision}`);
  if (await authorize(rt, session, identity, ref, 'read', context) instanceof Denied) return null;
  if (await authorize(rt, session, identity, ref, 'write', context) instanceof Denied) return 'view';
  return await authorize(rt, session, identity, ref, 'delete', context) instanceof Denied ? 'edit' : 'manage';
}

function output(identity: ResolvedIdentity, row: Row, access: Access): ObjectExploration {
  const owned = owns(identity, row);
  return assertValid<ObjectExploration>('ObjectExploration', {
    id: row.exploration_id, kind: row.kind, name: row.name, typeId: row.type_id, folderId: owned ? row.folder_id : null, state: row.state, objectIds: row.object_ids,
    ownerSubjectId: row.owner_subject_id, owned, access, revision: row.revision, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  });
}

/** Validated body: name without spaces on the tips, list only with objects of the type, exploration without objects and folder of the person himself. */
async function input(session: TenantSession, identity: ResolvedIdentity, body: unknown, folderAllowed: boolean): Promise<ObjectExplorationRequest> {
  if (!isValid('ObjectExplorationRequest', body)) throw invalid('body');
  const request = { ...(body as ObjectExplorationRequest) };
  request.name = request.name.trim();
  if (!request.name) throw invalid('name');
  if (request.kind === 'exploration' && request.objectIds.length) throw invalid('objectIds');
  if (request.objectIds.some(id => typeOfObjectId(id) !== request.typeId)) throw invalid('objectIds');
  if (request.folderId !== null) {
    // The RLS of the folder only shows the person's own: another person's folder (or nonexistent) is refused equal.
    if (!folderAllowed) throw invalid('folderId');
    const { rows } = await session.query('SELECT 1 FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3', [session.tenantId, identity.principal.workspaceId, request.folderId]);
    if (!rows.length) throw invalid('folderId');
  }
  return request;
}

async function audit(session: TenantSession, identity: ResolvedIdentity, operation: string, kind: string, id: string, revision: number | null, context: OntologyContext, payload: Record<string, unknown> = {}) {
  await record(session, { principal: identity.principal, operation, resource: { kind, id, ...(revision ? { version: `r${revision}` } : {}) }, decision: 'allowed', policyVersion: 'exploration-owner-v1', ...trail(context), payload });
}

// --- holdings ---

export async function listExplorations(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: ListOptions, context: OntologyContext): Promise<ObjectExplorationPage> {
  const { principal } = identity;
  const page = listPage(rt, session, identity, options, { u: 'object-explorations' });
  // Prefilter in SQL: the person's and those that some current reading rule (her or a group of her) covers. The decision of each comes later.
  const { rows } = await session.query<Row>(
    `SELECT ${columns} FROM ontologia.object_explorations e
      WHERE e.tenant_id = $1 AND e.workspace_id = $2 AND ((e.owner_subject_id = $4 AND e.owner_kind = $3 AND $6::boolean)
        OR EXISTS (SELECT 1 FROM fundacao.effective_policies p WHERE p.tenant_id = e.tenant_id AND p.workspace_id = e.workspace_id
          AND p.resource_kind = 'exploration' AND (p.resource_id IS NULL OR p.resource_id = e.exploration_id) AND 'read' = ANY(p.operations)
          AND (p.expires_at IS NULL OR p.expires_at > clock_timestamp()) AND ${subjectClause(3, { tenant: 1, workspace: 2 })}))
      ORDER BY e.updated_at DESC, e.exploration_id COLLATE "C" LIMIT $7 OFFSET $8`,
    [session.tenantId, principal.workspaceId, principal.subjectKind, principal.subjectId, principal.groups, !identity.delegate, page.limit + 1, page.offset]);
  const types = new Map<string, boolean>(), items: ObjectExploration[] = [];
  for (const row of rows.slice(0, page.limit)) {
    const access = await accessOf(rt, session, identity, row, context, types);
    if (access) items.push(output(identity, row, access));
  }
  return assertValid<ObjectExplorationPage>('ObjectExplorationPage', { items, nextCursor: page.next(rows.length > page.limit) });
}

export async function getExploration(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, context: OntologyContext): Promise<ObjectExploration | Denied> {
  const row = await load(session, identity.principal.workspaceId, id);
  const access = row && await accessOf(rt, session, identity, row, context, new Map());
  return row && access ? output(identity, row, access) : hidden();
}

export async function createExploration(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, context: OntologyContext): Promise<ObjectExploration | Denied> {
  assertIdempotencyKey(key);
  const { principal } = identity;
  const request = await input(session, identity, body, true);
  const operation = `object-exploration.create:${principal.workspaceId}`, hash = digest(request);
  const begun = await beginIdempotent<ObjectExploration>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return getExploration(rt, session, identity, begun.replay.id, context);
  if (!await canReadType(rt, session, identity, request.typeId, context)) return hidden();
  const id = randomUUID();
  const { rows } = await session.query<Row>(
    `INSERT INTO ontologia.object_explorations (tenant_id, workspace_id, exploration_id, owner_subject_id, owner_kind, kind, name, type_id, folder_id, state, object_ids, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $4) RETURNING ${columns}`,
    [session.tenantId, principal.workspaceId, id, principal.subjectId, principal.subjectKind, request.kind, request.name, request.typeId, request.folderId, JSON.stringify(request.state), request.objectIds]);
  const result = output(identity, rows[0]!, 'manage');
  await audit(session, identity, 'ontology.exploration.create', 'exploration', id, 1, context, { kind: request.kind, type: request.typeId, objects: request.objectIds.length });
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

export async function updateExploration(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, context: OntologyContext): Promise<ObjectExploration | Denied> {
  assertIdempotencyKey(key);
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const { principal } = identity;
  const row = await load(session, principal.workspaceId, id, true);
  const access = row && await accessOf(rt, session, identity, row, context, new Map());
  if (!row || !access) return hidden();
  if (access === 'view') return new Denied(403, 'forbidden');
  const owner = owns(identity, row);
  const request = await input(session, identity, body, owner);
  if (request.kind !== row.kind || request.typeId !== row.type_id) throw invalid(request.kind !== row.kind ? 'kind' : 'typeId');
  const operation = `object-exploration.update:${principal.workspaceId}:${id}`, hash = digest({ request, expected });
  const begun = await beginIdempotent<ObjectExploration>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return getExploration(rt, session, identity, id, context);
  if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
  // The folder is from the owner: whoever edits by sharing does not change it.
  const folder = owner ? request.folderId : row.folder_id;
  const { rows } = await session.query<Row>(
    `UPDATE ontologia.object_explorations SET name = $4, folder_id = $5, state = $6, object_ids = $7, revision = revision + 1, updated_at = clock_timestamp(), updated_by = $8
      WHERE tenant_id = $1 AND workspace_id = $2 AND exploration_id = $3 RETURNING ${columns}`,
    [session.tenantId, principal.workspaceId, id, request.name, folder, JSON.stringify(request.state), request.objectIds, principal.subjectId]);
  const result = output(identity, rows[0]!, access);
  await audit(session, identity, 'ontology.exploration.update', 'exploration', id, result.revision, context, { owner, objects: request.objectIds.length });
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

export async function deleteExploration(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, context: OntologyContext): Promise<{ deleted: true } | Denied> {
  assertIdempotencyKey(key);
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const { principal } = identity;
  const operation = `object-exploration.delete:${principal.workspaceId}:${id}`, hash = digest({ id, expected });
  const begun = await beginIdempotent<{ deleted: true }>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return begun.replay;
  const row = await load(session, principal.workspaceId, id, true);
  const access = row && await accessOf(rt, session, identity, row, context, new Map());
  if (!row || !access) return hidden();
  if (access !== 'manage') return new Denied(403, 'forbidden');
  if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
  await session.query('DELETE FROM ontologia.object_explorations WHERE tenant_id = $1 AND workspace_id = $2 AND exploration_id = $3', [session.tenantId, principal.workspaceId, id]);
  await audit(session, identity, 'ontology.exploration.delete', 'exploration', id, row.revision, context, { owner: owns(identity, row) });
  const result = { deleted: true as const };
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

// --- Personal folders ---

const folderColumns = 'folder_id, name, revision, created_at, updated_at';
const folderOutput = (row: FolderRow): ObjectExplorationFolder => assertValid('ObjectExplorationFolder', { id: row.folder_id, name: row.name, revision: row.revision, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() });
/** The RLS of the folders requires the subject of the session: the session of another subject (or without subject) does not see or save any folder. */
function ownSession(session: TenantSession, identity: ResolvedIdentity): void {
  if (session.subject !== identity.principal.subjectId || session.tenantId !== identity.principal.tenantId) throw new Refusal(403, 'forbidden');
}
function folderName(body: unknown): string {
  if (!isValid('ObjectExplorationFolderRequest', body)) throw invalid('body');
  const name = (body as ObjectExplorationFolderRequest).name.trim();
  if (!name) throw invalid('name');
  return name;
}
async function nameTaken(session: TenantSession, identity: ResolvedIdentity, name: string, except: string | null): Promise<boolean> {
  const { rows } = await session.query('SELECT 1 FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND owner_subject_id = $3 AND lower(name) = lower($4) AND folder_id IS DISTINCT FROM $5',
    [session.tenantId, identity.principal.workspaceId, identity.principal.subjectId, name, except]);
  return rows.length > 0;
}
const taken = () => new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);

export async function listExplorationFolders(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: ListOptions): Promise<ObjectExplorationFolderPage> {
  ownSession(session, identity);
  const page = listPage(rt, session, identity, options, { u: 'object-exploration-folders' });
  const { rows } = await session.query<FolderRow>(`SELECT ${folderColumns} FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND owner_subject_id = $3 ORDER BY lower(name), folder_id COLLATE "C" LIMIT $4 OFFSET $5`,
    [session.tenantId, identity.principal.workspaceId, identity.principal.subjectId, page.limit + 1, page.offset]);
  return assertValid('ObjectExplorationFolderPage', { items: rows.slice(0, page.limit).map(folderOutput), nextCursor: page.next(rows.length > page.limit) });
}

export async function createExplorationFolder(session: TenantSession, identity: ResolvedIdentity, body: unknown, key: string, context: OntologyContext): Promise<ObjectExplorationFolder> {
  ownSession(session, identity); assertIdempotencyKey(key);
  const name = folderName(body), { principal } = identity;
  const operation = `object-exploration-folder.create:${principal.workspaceId}`, hash = digest({ name });
  const begun = await beginIdempotent<ObjectExplorationFolder>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return begun.replay;
  if (await nameTaken(session, identity, name, null)) throw taken();
  const id = randomUUID();
  const { rows } = await session.query<FolderRow>(`INSERT INTO ontologia.object_exploration_folders (tenant_id, workspace_id, folder_id, owner_subject_id, name) VALUES ($1, $2, $3, $4, $5) RETURNING ${folderColumns}`,
    [session.tenantId, principal.workspaceId, id, principal.subjectId, name]);
  const result = folderOutput(rows[0]!);
  await audit(session, identity, 'ontology.exploration_folder.create', 'exploration-folder', id, 1, context);
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

export async function updateExplorationFolder(session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, context: OntologyContext): Promise<ObjectExplorationFolder | Denied> {
  ownSession(session, identity); assertIdempotencyKey(key);
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const name = folderName(body), { principal } = identity;
  const operation = `object-exploration-folder.update:${principal.workspaceId}:${id}`, hash = digest({ name, expected });
  const begun = await beginIdempotent<ObjectExplorationFolder>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return begun.replay;
  const { rows: found } = await session.query<FolderRow>(`SELECT ${folderColumns} FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3 FOR UPDATE`, [session.tenantId, principal.workspaceId, id]);
  const row = found[0];
  if (!row) return hidden();
  if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
  if (await nameTaken(session, identity, name, id)) throw taken();
  const { rows } = await session.query<FolderRow>(`UPDATE ontologia.object_exploration_folders SET name = $4, revision = revision + 1, updated_at = clock_timestamp() WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3 RETURNING ${folderColumns}`,
    [session.tenantId, principal.workspaceId, id, name]);
  const result = folderOutput(rows[0]!);
  await audit(session, identity, 'ontology.exploration_folder.update', 'exploration-folder', id, result.revision, context);
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

/** Removes the folder; the explorations of the person who was in it return to the root (nothing is deleted together). */
export async function deleteExplorationFolder(session: TenantSession, identity: ResolvedIdentity, id: string, expected: number, key: string, context: OntologyContext): Promise<{ deleted: true } | Denied> {
  ownSession(session, identity); assertIdempotencyKey(key);
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  const { principal } = identity;
  const operation = `object-exploration-folder.delete:${principal.workspaceId}:${id}`, hash = digest({ id, expected });
  const begun = await beginIdempotent<{ deleted: true }>(session, principal.subjectId, operation, key, hash);
  if (begun.replay) return begun.replay;
  const { rows } = await session.query<FolderRow>(`SELECT ${folderColumns} FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3 FOR UPDATE`, [session.tenantId, principal.workspaceId, id]);
  const row = rows[0];
  if (!row) return hidden();
  if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const moved = await session.query(`UPDATE ontologia.object_explorations SET folder_id = NULL, revision = revision + 1, updated_at = clock_timestamp(), updated_by = $4
    WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3 AND owner_subject_id = $4`, [session.tenantId, principal.workspaceId, id, principal.subjectId]);
  await session.query('DELETE FROM ontologia.object_exploration_folders WHERE tenant_id = $1 AND workspace_id = $2 AND folder_id = $3', [session.tenantId, principal.workspaceId, id]);
  await audit(session, identity, 'ontology.exploration_folder.delete', 'exploration-folder', id, row.revision, context, { moved: moved.rowCount ?? 0 });
  const result = { deleted: true as const };
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}
