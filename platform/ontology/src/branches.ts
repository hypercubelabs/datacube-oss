// DAT-131: Ontology branches. A full draft branch guard (the body that would turn the next version) of object types, interfaces and Action types.
// The main one reads nothing from here: only the merge changes the main one, calling the services of the owners (createType/createTypeVersion, saveInterface and the port of the
// Actions), all in the same transaction, under a SAVEPOINT: either all versions are born, or none. The proposal check uses the same path with ROLLBACK at the end.
import { randomBytes } from 'node:crypto';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { ObjectTypeList, ObjectTypeDetail, ObjectTypeRequest, ObjectTypeSummary, ResourceRef, SnapshotRef, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships, identityWorkspaceLock } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { validRequest } from './definition.ts';
import { derive, nullValue } from './derive.ts';
import {lockJoinWorkspace} from './projection.ts';
import { loadInterface, getInterface } from './interfaces-registry.ts';
import type { InterfaceSpec } from './interfaces-registry.ts';
import { saveInterface } from './interfaces-registry.ts';
import { loadType, propertiesOf, redactSnapshot } from './model.ts';
import { listOptions, listPage } from './pagination.ts';
import { sourceRedactor } from './query.ts';
import type { ListOptions } from './pagination.ts';
import { decodeSource } from './rich-schema.ts';
import { convertibleSource, convertSourceValue } from './source-conversion.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { metadataOf } from './type-metadata.ts';
import { acceptsValue, keyOf } from './typed.ts';
import { creationOrder } from './suggest.ts';
import { createType, createTypeVersion, draftTypeView, getType, getTypeVersion, listTypes } from './types.ts';

export type BranchKind = 'object-type' | 'interface' | 'action-type';
export type BranchState = 'open' | 'in_review' | 'changes_requested' | 'approved' | 'merged' | 'discarded';
const kinds: readonly BranchKind[] = ['object-type', 'interface', 'action-type'];
/** Application order in the merge: what other features use is born first. */
const mergeOrder: Record<BranchKind, number> = { interface: 0, 'object-type': 1, 'action-type': 2 };

/** Actions owner port (the Actions package depends on ontology, not the other way around). */
export interface BranchActionPort {
  /** Action type version (current or requested) as the body that would create it; null = does not exist; Denied = without writing permission. */
  head(s: TenantSession, i: ResolvedIdentity, id: string, version: number | undefined, ctx: OntologyContext): Promise<{ revision: number; request: Record<string, unknown> } | null | Denied>;
  apply(s: TenantSession, i: ResolvedIdentity, id: string, request: unknown, expected: number | null, key: string, ctx: OntologyContext): Promise<{ revision: number } | Denied>;
}

interface BranchRow {
  branch_id: string; name: string; description: string; state: BranchState; revision: number; auto_approve_proposals: boolean;
  proposal_title: string | null; proposal_description: string | null; proposal_by: string | null; proposal_at: Date | null;
  approvals: Array<{ subjectId: string; decidedAt: string; automatic?: boolean }>; created_by: string; created_at: Date; updated_at: Date; closed_by: string | null; closed_at: Date | null;
}
interface ChangeRow {
  resource_kind: BranchKind; resource_id: string; change: 'create' | 'update'; base_version: number | null;
  draft: Record<string, unknown>; draft_digest: string; updated_by: string; updated_at: Date;
}
const branchColumns = 'branch_id, name, description, state, revision, auto_approve_proposals, proposal_title, proposal_description, proposal_by, proposal_at, approvals, created_by, created_at, updated_at, closed_by, closed_at';
const changeColumns = 'resource_kind, resource_id, change, base_version, draft, draft_digest, updated_by, updated_at';
const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const stateConflict = (): Refusal => new Refusal(409, 'revision_conflict', [{ field: 'state', reason: 'conflict' }]);
const live = (state: BranchState): boolean => state !== 'merged' && state !== 'discarded';
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const resourceIdPattern: Record<BranchKind, RegExp> = { 'object-type': /^[A-Za-z][A-Za-z0-9_-]{0,31}$/, interface: /^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'action-type': /^[A-Za-z][A-Za-z0-9_-]{0,63}$/ };

const resourceKindOf = (value: string): BranchKind => { if (!(kinds as readonly string[]).includes(value)) throw invalid('kind'); return value as BranchKind; };
const policyKindOf = (kind: BranchKind): string => kind === 'object-type' ? 'object-type' : kind === 'interface' ? 'object-interface' : 'action';

export function friendlyMessage(error: unknown): string {
  if (error instanceof Denied) return friendlyMessage(error.refusal);
  if (error instanceof Refusal) {
    if (error.code === 'revision_conflict') return 'Someone changed this resource in the main ontology after the branch started. Update the branch first.';
    if (error.code === 'forbidden' || error.code === 'not_found') return "You can't change this resource, or it no longer exists.";
    if (error.code === 'invalid_schema') {
      const field = error.details[0]?.field;
      return field ? `The definition is not valid: check "${field}".` : 'The definition is not valid.';
    }
    return `The main ontology refused this change (${error.code}).`;
  }
  return 'The main ontology refused this change.';
}

// ---------- JSON diff ----------
const identityOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, any>;
  const key = o.column?.name ?? o.name ?? o.id ?? o.interface?.id ?? o.dataset?.id ?? o.definition?.id ?? null;
  return typeof key === 'string' ? key : null;
};
function flatten(value: unknown, path: string, out: Map<string, string>): void {
  if (Array.isArray(value)) {
    if (!value.length) out.set(path, '[]');
    value.forEach((item, index) => flatten(item, `${path}[${identityOf(item) ?? index}]`, out));
  } else if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (!entries.length) out.set(path, '{}');
    for (const [key, item] of entries) flatten(item, path ? `${path}.${key}` : key, out);
  } else out.set(path, JSON.stringify(value) ?? 'null');
}
export function diffBodies(before: unknown, after: unknown): Array<{ path: string; before: string | null; after: string | null }> {
  const a = new Map<string, string>(), b = new Map<string, string>();
  if (before !== null && before !== undefined) flatten(before, '', a);
  if (after !== null && after !== undefined) flatten(after, '', b);
  const result: Array<{ path: string; before: string | null; after: string | null }> = [];
  for (const path of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    if (a.get(path) === b.get(path)) continue;
    result.push({ path: (path || '(whole)').slice(0, 300), before: a.has(path) ? a.get(path)!.slice(0, 600) : null, after: b.has(path) ? b.get(path)!.slice(0, 600) : null });
    if (result.length >= 400) break;
  }
  return result;
}
const normalized = (kind: BranchKind, body: unknown): unknown => kind === 'object-type' && body && typeof body === 'object' ? { ...metadataOf(body as ObjectTypeRequest), ...(body as object) } : body;

// ------------ main (read only) ----------
interface Head { version: number; body: Record<string, unknown> }

/** Does the subject read all properties of the current version of the type (the column rule and the "Sensitive" do not hide any)? */
async function seesWholeType(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: OntologyContext): Promise<boolean> {
  const row = await loadType(s, i.principal.workspaceId, id);
  if (!row) return false;
  const seen = await getTypeVersion(rt, s, i, id, 'current', ctx);
  return !(seen instanceof Denied) && seen.properties.length === propertiesOf(row).length;
}

const isDatasetRef = (v: unknown): v is ResourceRef => !!v && typeof v === 'object' && (v as { kind?: unknown }).kind === 'dataset' && typeof (v as { id?: unknown }).id === 'string';
/** Copy the value by exchanging each reference to dataset, wherever it is (source, extra fonts, writeback, merge table, series). */
function mapDatasets<T>(value: T, swap: (snapshot: SnapshotRef) => SnapshotRef): T {
  const walk = (v: unknown): unknown => {
    if (isDatasetRef(v)) return swap({ resource: v, snapshotId: '', digest: '' }).resource;
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    if (isDatasetRef(o.resource) && typeof o.snapshotId === 'string') return swap(o as unknown as SnapshotRef);
    return Object.fromEntries(Object.entries(o).map(([key, item]) => [key, walk(item)]));
  };
  return walk(value) as T;
}

/** Datasets that the subject does not read come out opaque, as in the published type (sourceRedactor). It is valid for the raw draft, view and diff. */
async function redactSources<T>(rt: Runtime, s: TenantSession, i: ResolvedIdentity, value: T): Promise<T> {
  const ids = new Set<string>();
  mapDatasets(value, snapshot => { ids.add(snapshot.resource.id); return snapshot; });
  if (!ids.size) return value;
  const redact = await sourceRedactor(rt, s, i, ids);
  return mapDatasets(value, snapshot => redact(snapshot.resource.id, snapshot));
}

/** Who edits without reading the source returns in the draft the opaque reference that received: it is again the one of its own type (`known`), never the one of another. */
function restoreSources<T>(rt: Runtime, draft: T, known: unknown[]): T {
  const real = new Map<string, ResourceRef>();
  mapDatasets(known, snapshot => { real.set(redactSnapshot(rt.cursorKey, snapshot).resource.id, snapshot.resource); return snapshot; });
  return mapDatasets(draft, snapshot => ({ ...snapshot, resource: real.get(snapshot.resource.id) ?? snapshot.resource }));
}

async function headOf(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: BranchKind, id: string, version: number | undefined, ctx: OntologyContext): Promise<Head | null | Denied> {
  const ws = i.principal.workspaceId;
  if (kind === 'object-type') {
    const row = await loadType(s, ws, id, version);
    if (!row) return null;
    const decision = await authorize(rt, s, i, policyRef(s, ws, 'object-type', id), 'write', ctx);
    if (decision instanceof Denied) return decision;
    // Anyone who doesn't see everything like that doesn't come from a partial definition.
    if (!(await seesWholeType(rt, s, i, id, ctx))) return hidden();
    return { version: row.version_no, body: row.definition as unknown as Record<string, unknown> };
  }
  if (kind === 'interface') {
    const row = await loadInterface(s, ws, id, version === undefined ? undefined : `v${version}`);
    if (!row) return await loadInterface(s,ws,id,undefined,true)?hidden():null;
    const decision = await authorize(rt, s, i, policyRef(s, ws, 'object-interface', id), 'write', ctx);
    if (decision instanceof Denied) return decision;
    return { version: row.version_no, body: row.definition as unknown as Record<string, unknown> };
  }
  if (!rt.branchActions) return hidden();
  const head = await rt.branchActions.head(s, i, id, version, ctx);
  if (head === null || head instanceof Denied) return head;
  return { version: head.revision, body: head.request };
}

async function currentVersion(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: BranchKind, id: string, ctx: OntologyContext): Promise<number | null> {
  const ws = i.principal.workspaceId;
  if (kind === 'object-type') return (await s.query<{ v: number | null }>('SELECT max(version_no) AS v FROM ontologia.object_type_versions WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3', [s.tenantId, ws, id])).rows[0]?.v ?? null;
  if (kind === 'interface') {const raw=await loadInterface(s,ws,id,undefined,true);return raw ? (await loadInterface(s,ws,id)?raw.version_no:null) : null;}
  const head = rt.branchActions ? await rt.branchActions.head(s, i, id, undefined, ctx) : null;
  return head && !(head instanceof Denied) ? head.revision : null;
}

async function canSeeMain(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: BranchKind, id: string, change: 'create' | 'update', ctx: OntologyContext): Promise<boolean> {
  if (kind==='interface'&&await loadInterface(s,i.principal.workspaceId,id,undefined,true)&&!await loadInterface(s,i.principal.workspaceId,id))return false;
  // The type draft is the whole definition: those who read only part of the published type do not see it (not even what created the type after mixing).
  if (kind === 'object-type' && (change === 'update' || await loadType(s, i.principal.workspaceId, id))) return seesWholeType(rt, s, i, id, ctx);
  if (change === 'create') return true;
  if (kind === 'action-type') {
    const head = rt.branchActions ? await rt.branchActions.head(s, i, id, undefined, ctx) : null;
    return head !== null && !(head instanceof Denied);
  }
  return !(await authorize(rt, s, i, policyRef(s, i.principal.workspaceId, policyKindOf(kind), id), 'read', ctx) instanceof Denied);
}

const draftView = async (...args: Parameters<typeof draftTypeView>): ReturnType<typeof draftTypeView> => redactSources(args[0], args[1], args[2], await draftTypeView(...args));

// ---------- branch ----------
async function loadBranch(s: TenantSession, ws: string, id: string, lock = false): Promise<BranchRow | null> {
  return (await s.query<BranchRow>(`SELECT ${branchColumns} FROM ontologia.ontology_branches WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 ${lock ? 'FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0] ?? null;
}
async function loadChanges(s: TenantSession, ws: string, id: string): Promise<ChangeRow[]> {
  return (await s.query<ChangeRow>(`SELECT ${changeColumns} FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 ORDER BY resource_kind, resource_id`, [s.tenantId, ws, id])).rows;
}
async function requireBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: OntologyContext, lock = false): Promise<BranchRow | Denied> {
  const ws = i.principal.workspaceId;
  if (!idPattern.test(id)) return hidden();
  const row = await loadBranch(s, ws, id, lock);
  if (!row) return hidden();
  const decision = await authorize(rt, s, i, policyRef(s, ws, 'ontology-branch', id), operation, ctx);
  return decision instanceof Denied ? decision : row;
}
async function note(s: TenantSession, ws: string, branch: string, kind: string, subject: string, message = '', resource?: { kind: BranchKind; id: string }): Promise<string> {
  const { rows } = await s.query<{ activity_id: string }>(
    'INSERT INTO ontologia.ontology_branch_activity (tenant_id, workspace_id, branch_id, kind, subject_id, message, resource_kind, resource_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING activity_id',
    [s.tenantId, ws, branch, kind, subject, message.slice(0, 2000), resource?.kind ?? null, resource?.id ?? null]);
  return rows[0]!.activity_id;
}
async function touch(s: TenantSession, ws: string, id: string, patch: { state?: BranchState; clearApprovals?: boolean } = {}): Promise<void> {
  await s.query(
    `UPDATE ontologia.ontology_branches SET revision = revision + 1, updated_at = clock_timestamp(),
       state = coalesce($4, state), approvals = CASE WHEN $5 THEN '[]'::jsonb ELSE approvals END
     WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3`, [s.tenantId, ws, id, patch.state ?? null, patch.clearApprovals ?? false]);
}
const audit = (s: TenantSession, i: ResolvedIdentity, operation: string, id: string, revision: number, policyVersion: string, ctx: OntologyContext, payload: Record<string, unknown> = {}) =>
  record(s, { principal: i.principal, operation, resource: { kind: 'ontology-branch', id, version: `r${revision}` }, decision: 'allowed', policyVersion, requestId: ctx.requestId, ...(ctx.traceId ? { traceId: ctx.traceId } : {}), payload });

async function currentBranchAdmin(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: OntologyContext): Promise<ResolvedIdentity | null> {
  const p = i.principal;
  if (p.tenantId !== s.tenantId || p.subjectKind !== 'human' || i.delegate || p.delegatedSubjectId) return null;
  const m = (await findMemberships(s, p.subjectId, p.workspaceId))[0];
  if (!m || m.state !== 'active' || m.subjectKind !== 'human' || !m.groups.includes('admin')) return null;
  const fresh = { ...i, principal: { ...p, groups: m.groups } };
  return await authorize(rt, s, fresh, policyRef(s, p.workspaceId, 'ontology-branch', id), 'grant', ctx) instanceof Denied ? null : fresh;
}

async function branchView(rt: Runtime, s: TenantSession, i: ResolvedIdentity, row: BranchRow, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  const changes = [];
  let conflicts = 0;
  for (const c of await loadChanges(s, ws, row.branch_id)) {
    if (!(await canSeeMain(rt, s, i, c.resource_kind, c.resource_id, c.change, ctx))) continue;
    const head = live(row.state) ? await currentVersion(rt, s, i, c.resource_kind, c.resource_id, ctx) : null;
    const conflict = live(row.state) && (c.change === 'update' ? head !== c.base_version : head !== null);
    if (conflict) conflicts += 1;
    changes.push({ resourceKind: c.resource_kind, resourceId: c.resource_id, change: c.change, baseVersion: c.base_version, headVersion: head, conflict, updatedBy: c.updated_by, updatedAt: c.updated_at.toISOString(), draftDigest: c.draft_digest });
  }
  return assertValid('OntologyBranch', {
    ref: { tenantId: s.tenantId, workspaceId: ws, kind: 'ontology-branch', id: row.branch_id, version: `r${row.revision}` },
    name: row.name, description: row.description, state: row.state, revision: row.revision, createdBy: row.created_by, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
    proposal: row.proposal_by ? { title: row.proposal_title ?? row.name, description: row.proposal_description ?? '', openedBy: row.proposal_by, openedAt: row.proposal_at!.toISOString() } : null,
    approvals: row.approvals, autoApproveProposals: row.auto_approve_proposals,
    canManageAutoApproval: live(row.state) && !!await currentBranchAdmin(rt, s, i, row.branch_id, ctx),
    closedBy: row.closed_by, closedAt: row.closed_at ? row.closed_at.toISOString() : null, changes, conflictCount: conflicts,
  });
}

export async function createBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, body: unknown, ctx: OntologyContext) {
  const { principal } = i, ws = principal.workspaceId;
  if (!isValid('OntologyBranchRequest', body)) throw invalid('body');
  const request = body as { name: string; description?: string };
  if (!request.name.trim()) throw invalid('name');
  const id = `br-${randomBytes(5).toString('hex')}`;
  const decision = await authorize(rt, s, i, policyRef(s, ws, 'ontology-branch', id), 'create', ctx, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  const row = (await s.query<BranchRow>(
    `INSERT INTO ontologia.ontology_branches (tenant_id, workspace_id, branch_id, name, description, state, created_by) VALUES ($1,$2,$3,$4,$5,'open',$6) RETURNING ${branchColumns}`,
    [s.tenantId, ws, id, request.name.trim(), request.description ?? '', principal.subjectId])).rows[0]!;
  await publishPolicy(s, { actor: principal, requestId: ctx.requestId }, { policyId: `owner-ontology-branch-${id}`, workspaceId: ws, subject: { kind: principal.subjectKind, id: principal.subjectId }, resource: { kind: 'ontology-branch', id }, operations: ['read', 'write', 'approve', 'grant'] });
  await note(s, ws, id, 'created', principal.subjectId, request.name.trim());
  await audit(s, i, 'ontology.branch.create', id, row.revision, decision.policyVersion, ctx);
  return branchView(rt, s, i, row, ctx);
}

export async function listBranches(rt: Runtime, s: TenantSession, i: ResolvedIdentity, options: ListOptions & { state?: string }, ctx: OntologyContext) {
  listOptions(options);
  const ws = i.principal.workspaceId;
  const states = ['open', 'in_review', 'changes_requested', 'approved', 'merged', 'discarded'];
  if (options.state !== undefined && !states.includes(options.state)) throw invalid('state');
  const rows = (await s.query<BranchRow>(`SELECT ${branchColumns} FROM ontologia.ontology_branches WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::text IS NULL OR state=$3) ORDER BY updated_at DESC, branch_id`, [s.tenantId, ws, options.state ?? null])).rows;
  const visible: BranchRow[] = [];
  for (const row of rows) if (!(await authorize(rt, s, i, policyRef(s, ws, 'ontology-branch', row.branch_id), 'read', ctx) instanceof Denied)) visible.push(row);
  const page = listPage(rt, s, i, options, { u: 'branch-list', f: options.state ?? '', m: digest(visible.map(r => [r.branch_id, r.revision])) });
  const items = [];
  for (const row of visible.slice(page.offset, page.offset + page.limit)) items.push(await branchView(rt, s, i, row, ctx));
  return assertValid('OntologyBranchPage', { items, nextCursor: page.next(visible.length > page.offset + page.limit) });
}

export async function getBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, ctx: OntologyContext) {
  const row = await requireBranch(rt, s, i, id, 'read', ctx);
  return row instanceof Denied ? row : branchView(rt, s, i, row, ctx);
}

/** The configuration is administrative, not an implicit privilege of the one who created the branch. */
export async function setBranchSettings(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ctx: OntologyContext) {
  if (!isValid('OntologyBranchSettingsRequest', body)) throw invalid('body');
  await identityWorkspaceLock(s, i.principal.workspaceId);
  const admin = await currentBranchAdmin(rt, s, i, id, ctx);
  if (!admin) return new Denied(403, 'forbidden');
  const row = await requireBranch(rt, s, admin, id, 'grant', ctx, true);
  if (row instanceof Denied) return row;
  if (!live(row.state)) throw stateConflict();
  const request = body as { autoApproveProposals: boolean; expectedRevision: number };
  if (row.revision !== request.expectedRevision) throw stateConflict();
  if (row.auto_approve_proposals === request.autoApproveProposals) return branchView(rt, s, admin, row, ctx);
  await s.query('UPDATE ontologia.ontology_branches SET auto_approve_proposals=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3', [s.tenantId, i.principal.workspaceId, id, request.autoApproveProposals]);
  await touch(s, i.principal.workspaceId, id, { state: row.state === 'approved' ? 'in_review' : undefined, clearApprovals: true });
  await note(s, i.principal.workspaceId, id, 'changed', i.principal.subjectId, request.autoApproveProposals ? 'Automatic approval enabled for new proposals.' : 'Automatic approval disabled. Proposals require review.');
  await audit(s, admin, 'ontology.branch.settings', id, row.revision + 1, 'branch', ctx, { autoApproveProposals: request.autoApproveProposals });
  return getBranch(rt, s, admin, id, ctx);
}

// ----- Drafts
function checkDraft(kind: BranchKind, id: string, draft: unknown): Record<string, unknown> {
  if (!resourceIdPattern[kind].test(id)) throw invalid('resourceId');
  if (!draft || typeof draft !== 'object') throw invalid('body');
  if (kind === 'object-type') { if (validRequest(draft).typeId !== id) throw invalid('typeId'); }
  else if (kind === 'interface') { if (!isValid('ObjectInterfaceRequest', draft) || (draft as InterfaceSpec).id !== id) throw invalid('id'); }
  else if (!isValid('RulesActionDefinitionRequest', draft) || (draft as { actionId: string }).actionId !== id) throw invalid('actionId');
  return draft as Record<string, unknown>;
}

export async function putResource(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, kindText: string, id: string, body: unknown, ctx: OntologyContext) {
  const kind = resourceKindOf(kindText), ws = i.principal.workspaceId;
  let draft = checkDraft(kind, id, body);
  const branch = await requireBranch(rt, s, i, branchId, 'write', ctx, true);
  if (branch instanceof Denied) return branch;
  if (!live(branch.state)) throw stateConflict();
  if(kind==='interface'){await lockJoinWorkspace(s,ws);if(await loadInterface(s,ws,id,undefined,true)&&!await loadInterface(s,ws,id))return hidden();}
  if(kind==='action-type'){await lockJoinWorkspace(s,ws);await rt.interfaceActions?.admit?.(s,ws,[id]);const head=await headOf(rt,s,i,kind,id,undefined,ctx);if(head instanceof Denied)return head;}
  const existing = (await s.query<ChangeRow>(`SELECT ${changeColumns} FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind=$4 AND resource_id=$5`, [s.tenantId, ws, branchId, kind, id])).rows[0];
  // The draft guard the command, not a published definition: preserve the intention to clean in later editions.
  if (kind === 'object-type' && !Object.hasOwn(draft, 'titleProperty') && existing?.draft.titleProperty === null) draft.titleProperty = null;
  let change: 'create' | 'update' = existing?.change ?? 'create', base = existing?.base_version ?? null;
  if (!existing) {
    const head = await headOf(rt, s, i, kind, id, undefined, ctx);
    if (head instanceof Denied) {
      // New feature requires creation permission; existing resource without writing permission appears as nonexistent.
      return head;
    }
    if (head === null) {
      if (kind !== 'action-type' && (await authorize(rt, s, i, policyRef(s, ws, policyKindOf(kind), id), 'create', ctx, () => new Denied(403, 'forbidden'))) instanceof Denied) return new Denied(403, 'forbidden');
    } else { change = 'update'; base = head.version; draft = restoreSources(rt, draft, [head.body]); }
  } else draft = restoreSources(rt, draft, [existing.draft]);
  const hash = digest(draft);
  await s.query(
    `INSERT INTO ontologia.ontology_branch_changes (tenant_id, workspace_id, branch_id, resource_kind, resource_id, change, base_version, draft, draft_digest, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (tenant_id, workspace_id, branch_id, resource_kind, resource_id) DO UPDATE SET draft=EXCLUDED.draft, draft_digest=EXCLUDED.draft_digest, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()`,
    [s.tenantId, ws, branchId, kind, id, change, base, JSON.stringify(draft), hash, i.principal.subjectId]);
  await touch(s, ws, branchId, { state: branch.state === 'approved' ? 'in_review' : undefined, clearApprovals: branch.state === 'approved' || branch.state === 'in_review' });
  await note(s, ws, branchId, 'changed', i.principal.subjectId, '', { kind, id });
  await audit(s, i, 'ontology.branch.change', branchId, branch.revision + 1, 'branch', ctx, { kind, id, draft: hash });
  return resourceView(rt, s, i, branchId, kind, id, ctx);
}

export async function deleteResource(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, kindText: string, id: string, ctx: OntologyContext) {
  const kind = resourceKindOf(kindText), ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'write', ctx, true);
  if (branch instanceof Denied) return branch;
  if (!live(branch.state)) throw stateConflict();
  const removed = await s.query('DELETE FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind=$4 AND resource_id=$5', [s.tenantId, ws, branchId, kind, id]);
  if (!removed.rowCount) return hidden();
  await touch(s, ws, branchId, { state: branch.state === 'approved' ? 'in_review' : undefined, clearApprovals: branch.state === 'approved' || branch.state === 'in_review' });
  await note(s, ws, branchId, 'reverted', i.principal.subjectId, '', { kind, id });
  await audit(s, i, 'ontology.branch.revert', branchId, branch.revision + 1, 'branch', ctx, { kind, id });
  return getBranch(rt, s, i, branchId, ctx);
}

export async function resourceView(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, kindText: string, id: string, ctx: OntologyContext) {
  const kind = resourceKindOf(kindText), ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const row = (await s.query<ChangeRow>(`SELECT ${changeColumns} FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind=$4 AND resource_id=$5`, [s.tenantId, ws, branchId, kind, id])).rows[0];
  if (row && !(await canSeeMain(rt, s, i, kind, id, row.change, ctx))) return hidden();
  const headVersion = await currentVersion(rt, s, i, kind, id, ctx);
  let view: unknown = null;
  if (kind === 'object-type') {
    if (row) {
      const main = await loadType(s, ws, id);
      view = await draftView(rt, s, i, row.draft as unknown as ObjectTypeRequest, main, row.updated_at, row.updated_by, ctx);
    } else {
      const main = await getTypeVersion(rt, s, i, id, 'current', ctx);
      if (main instanceof Denied) return main;
      view = main;
    }
  } else if (kind === 'interface') {
    if (row) {
      const d = row.draft as unknown as InterfaceSpec;
      view = { ...d, ref: { tenantId: s.tenantId, workspaceId: ws, kind: 'object-interface', id, version: `v${(headVersion ?? 0) + 1}` }, revision: (headVersion ?? 0) + 1, createdAt: row.updated_at.toISOString(), updatedAt: row.updated_at.toISOString() };
    } else {
      const main = await getInterface(rt, s, i, id, ctx);
      if (main instanceof Denied) return main;
      view = main;
    }
  } else if (!row) return hidden();
  const change = row ? (await branchView(rt, s, i, branch, ctx)).changes.find(c => c.resourceKind === kind && c.resourceId === id) ?? null : null;
  return assertValid('OntologyBranchResource', { resourceKind: kind, resourceId: id, headVersion, change, draft: row ? await redactSources(rt, s, i, row.draft) : null, view });
}

// ------------ lists and details of types like branch sees them --------
export async function branchTypes(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, ctx: OntologyContext): Promise<ObjectTypeList | Denied> {
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const items: ObjectTypeSummary[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < 5; n++) {
    const page: ObjectTypeList = await listTypes(rt, s, i, { limit: 100, cursor }, ctx);
    items.push(...page.items);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  const drafts = (await loadChanges(s, ws, branchId)).filter(c => c.resource_kind === 'object-type');
  for (const c of drafts) {
    if (!(await canSeeMain(rt, s, i, 'object-type', c.resource_id, c.change, ctx))) continue;
    try {
      const view = await draftView(rt, s, i, c.draft as unknown as ObjectTypeRequest, await loadType(s, ws, c.resource_id), c.updated_at, c.updated_by, ctx);
      const at = items.findIndex(item => item.publishedVersion.ref.id === c.resource_id);
      if (at >= 0) items[at] = { ...items[at]!, publishedVersion: view };
      else items.push({ publishedVersion: view, objectCount: 0 });
    } catch { /* a draft that does not mount the view continues to appear as the main */ }
  }
  return assertValid<ObjectTypeList>('ObjectTypeList', { items, nextCursor: null });
}

export async function branchType(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, typeId: string, options: ListOptions, ctx: OntologyContext): Promise<ObjectTypeDetail | Denied> {
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const c = (await s.query<ChangeRow>(`SELECT ${changeColumns} FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind='object-type' AND resource_id=$4`, [s.tenantId, ws, branchId, typeId])).rows[0];
  const main = await getType(rt, s, i, typeId, options, ctx);
  if (!c) return main;
  // Partial reader gets the type published, already filtered, as in the list (branchTypes).
  if (!(await canSeeMain(rt, s, i, 'object-type', typeId, c.change, ctx))) return main;
  const view = await draftView(rt, s, i, c.draft as unknown as ObjectTypeRequest, await loadType(s, ws, typeId), c.updated_at, c.updated_by, ctx);
  const base = main instanceof Denied ? { objectCount: 0, versions: { items: [], nextCursor: null } } : main;
  return assertValid<ObjectTypeDetail>('ObjectTypeDetail', { ...base, publishedVersion: view });
}

// ---------- apply (checking and merging) ----------
interface Outcome { row: ChangeRow; ok: boolean; message: string | null; version: number | null }

async function applyOne(rt: Runtime, s: TenantSession, i: ResolvedIdentity, c: ChangeRow, expected: number | null, key: string, ctx: OntologyContext): Promise<number | Denied> {
  const id = c.resource_id;
  if (c.resource_kind === 'object-type') {
    const result = expected === null ? await createType(rt, s, i, c.draft, key, ctx) : await createTypeVersion(rt, s, i, id, c.draft, expected, key, ctx);
    return result instanceof Denied ? result : Number(result.ref.version.slice(1));
  }
  if (c.resource_kind === 'interface') {
    const result = await saveInterface(rt, s, i, c.draft, expected, expected === null ? null : id, key, ctx);
    return result instanceof Denied ? result : result.revision;
  }
  if (!rt.branchActions) return hidden();
  const result = await rt.branchActions.apply(s, i, id, c.draft, expected, key, ctx);
  return result instanceof Denied ? result : result.revision;
}

/** Apply the drafts on the main under SAVEPOINT. `commit=false` undoes everything at the end (check). In case of merge failure nothing stays. */
async function applyAll(rt: Runtime, s: TenantSession, i: ResolvedIdentity, rows: ChangeRow[], commit: boolean, tag: string, ctx: OntologyContext): Promise<{ outcomes: Outcome[]; ok: boolean }> {
  const sorted = [...rows].sort((a, b) => mergeOrder[a.resource_kind] - mergeOrder[b.resource_kind] || a.resource_id.localeCompare(b.resource_id));
  // New types that connect with each other: the target of the relationship is born before those who point to it (before, the alphabetical order made the merge refuse).
  const typeRows = creationOrder(sorted.filter(c => c.resource_kind === 'object-type'), c => c.resource_id, c => ((c.draft as unknown as ObjectTypeRequest).relations ?? []).map(r => r.targetType.id));
  let nextType = 0;
  const ordered = sorted.map(c => c.resource_kind === 'object-type' ? typeRows[nextType++]! : c);
  const actionIds=ordered.flatMap(c=>c.resource_kind==='action-type'?[c.resource_id]:c.resource_kind==='object-type'?((c.draft as unknown as ObjectTypeRequest).interfaceImplementations??[]).flatMap(v=>Object.values(v.actions).map(b=>b.definition.id)):[]);
  await lockJoinWorkspace(s,i.principal.workspaceId);if(actionIds.length){if(!rt.interfaceActions?.admit)throw new Refusal(503,'dependency_unavailable');await rt.interfaceActions.admit(s,i.principal.workspaceId,actionIds);}
  const outcomes: Outcome[] = [];
  await s.query('SAVEPOINT branch_apply');
  let n = 0;
  for (const c of ordered) {
    const sub = `branch_apply_${n++}`;
    await s.query(`SAVEPOINT ${sub}`);
    try {
      const head = await currentVersion(rt, s, i, c.resource_kind, c.resource_id, ctx);
      if (c.change === 'update' ? head !== c.base_version : head !== null) {
        outcomes.push({ row: c, ok: false, message: friendlyMessage(new Refusal(409, 'revision_conflict')), version: null });
        await s.query(`ROLLBACK TO SAVEPOINT ${sub}`);
        continue;
      }
      const version = await applyOne(rt, s, i, c, c.change === 'update' ? c.base_version : null, `branch-${tag}-${c.resource_kind}-${c.resource_id}`, ctx);
      if (version instanceof Denied) { outcomes.push({ row: c, ok: false, message: friendlyMessage(version), version: null }); await s.query(`ROLLBACK TO SAVEPOINT ${sub}`); }
      else outcomes.push({ row: c, ok: true, message: null, version });
    } catch (error) {
      await s.query(`ROLLBACK TO SAVEPOINT ${sub}`);
      outcomes.push({ row: c, ok: false, message: friendlyMessage(error), version: null });
    }
  }
  const ok = outcomes.every(o => o.ok);
  if (commit && ok) await s.query('RELEASE SAVEPOINT branch_apply');
  else { await s.query('ROLLBACK TO SAVEPOINT branch_apply'); await s.query('RELEASE SAVEPOINT branch_apply'); }
  return { outcomes, ok };
}

export async function branchDiff(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const all = (await loadChanges(s, ws, branchId));
  const rows: ChangeRow[] = [];
  for (const c of all) if (await canSeeMain(rt, s, i, c.resource_kind, c.resource_id, c.change, ctx)) rows.push(c);
  const checks = live(branch.state) && rows.length ? (await applyAll(rt, s, i, rows, false, `check-${branchId}-${branch.revision}`, ctx)).outcomes : [];
  const resources = [];
  for (const c of rows) {
    const headVersion = live(branch.state) ? await currentVersion(rt, s, i, c.resource_kind, c.resource_id, ctx) : null;
    const conflict = live(branch.state) && (c.change === 'update' ? headVersion !== c.base_version : headVersion !== null);
    let base: unknown = null, mainChanges: ReturnType<typeof diffBodies> = [];
    if (c.change === 'update') {
      const was = await headOf(rt, s, i, c.resource_kind, c.resource_id, c.base_version!, ctx);
      base = was && !(was instanceof Denied) ? was.body : null;
      if (conflict && headVersion !== null) {
        const now = await headOf(rt, s, i, c.resource_kind, c.resource_id, undefined, ctx);
        if (now && !(now instanceof Denied)) {
          const [was, current] = await redactSources(rt, s, i, [base, now.body]);
          mainChanges = diffBodies(normalized(c.resource_kind, was), normalized(c.resource_kind, current));
        }
      }
    }
    const outcome = checks.find(o => o.row === c);
    const [before, after] = await redactSources(rt, s, i, [base, c.draft]);
    resources.push({
      resourceKind: c.resource_kind, resourceId: c.resource_id, change: c.change, baseVersion: c.base_version, headVersion, conflict,
      fields: diffBodies(normalized(c.resource_kind, before), normalized(c.resource_kind, after)), mainChanges,
      check: { ok: conflict ? false : outcome ? outcome.ok : true, message: conflict ? friendlyMessage(new Refusal(409, 'revision_conflict')) : outcome?.message ?? null },
    });
  }
  return assertValid('OntologyBranchDiff', {
    ref: { tenantId: s.tenantId, workspaceId: ws, kind: 'ontology-branch', id: branchId, version: `r${branch.revision}` }, state: branch.state, resources,
    mergeable: live(branch.state) && resources.length > 0 && resources.every(r => !r.conflict && r.check.ok),
  });
}

export async function rebaseBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, body: unknown, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  if (!isValid('OntologyBranchRebaseRequest', body)) throw invalid('body');
  const choices = new Map((body as { resolutions: Array<{ resourceKind: BranchKind; resourceId: string; choice: string }> }).resolutions.map(r => [`${r.resourceKind}/${r.resourceId}`, r.choice]));
  const branch = await requireBranch(rt, s, i, branchId, 'write', ctx, true);
  if (branch instanceof Denied) return branch;
  if (!live(branch.state)) throw stateConflict();
  for (const c of await loadChanges(s, ws, branchId)) {
    if (!(await canSeeMain(rt, s, i, c.resource_kind, c.resource_id, c.change, ctx))) continue;
    const head = await currentVersion(rt, s, i, c.resource_kind, c.resource_id, ctx);
    if (c.change === 'update' ? head === c.base_version : head === null) continue;
    if ((choices.get(`${c.resource_kind}/${c.resource_id}`) ?? 'keep-branch') === 'take-main') {
      await s.query('DELETE FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind=$4 AND resource_id=$5', [s.tenantId, ws, branchId, c.resource_kind, c.resource_id]);
    } else {
      await s.query('UPDATE ontologia.ontology_branch_changes SET change=$6, base_version=$7, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind=$4 AND resource_id=$5',
        [s.tenantId, ws, branchId, c.resource_kind, c.resource_id, head === null ? 'create' : 'update', head]);
    }
  }
  await touch(s, ws, branchId, { state: branch.state === 'approved' ? 'in_review' : undefined, clearApprovals: true });
  await note(s, ws, branchId, 'rebased', i.principal.subjectId);
  await audit(s, i, 'ontology.branch.rebase', branchId, branch.revision + 1, 'branch', ctx);
  return getBranch(rt, s, i, branchId, ctx);
}

export async function openProposal(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, body: unknown, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  if (!isValid('OntologyBranchProposalRequest', body)) throw invalid('body');
  const input = body as { title: string; description?: string };
  const branch = await requireBranch(rt, s, i, branchId, 'write', ctx, true);
  if (branch instanceof Denied) return branch;
  if (branch.state !== 'open' && branch.state !== 'changes_requested') throw stateConflict();
  const view = await branchView(rt, s, i, branch, ctx);
  if (!view.changes.length) throw new Refusal(400, 'invalid_schema', [{ field: 'changes', reason: 'required' }]);
  if (view.conflictCount) throw new Refusal(409, 'revision_conflict', [{ field: 'changes', reason: 'conflict' }]);
  await s.query(`UPDATE ontologia.ontology_branches SET proposal_title=$4, proposal_description=$5, proposal_by=$6, proposal_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3`,
    [s.tenantId, ws, branchId, input.title, input.description ?? '', i.principal.subjectId]);
  const all = await loadChanges(s, ws, branchId);
  const diff = branch.auto_approve_proposals ? await branchDiff(rt, s, i, branchId, ctx) : null;
  const automatic = branch.auto_approve_proposals && all.length === view.changes.length && diff && !(diff instanceof Denied) && diff.resources.length === all.length && diff.mergeable;
  await touch(s, ws, branchId, { state: automatic ? 'approved' : 'in_review', clearApprovals: true });
  await note(s, ws, branchId, 'proposal_opened', i.principal.subjectId, input.title);
  if (automatic) {
    await s.query('UPDATE ontologia.ontology_branches SET approvals=$4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3', [s.tenantId, ws, branchId, JSON.stringify([{ subjectId: i.principal.subjectId, decidedAt: rt.now().toISOString(), automatic: true }])]);
    await note(s, ws, branchId, 'auto_approved', i.principal.subjectId, 'Automatically approved by the branch policy. Merge is still explicit.');
    await audit(s, i, 'ontology.branch.auto_approve', branchId, branch.revision + 1, 'branch', ctx, { settingsRevision: branch.revision });
  }
  await audit(s, i, 'ontology.branch.proposal', branchId, branch.revision + 1, 'branch', ctx);
  return getBranch(rt, s, i, branchId, ctx);
}

export async function reviewBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, body: unknown, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  if (!isValid('OntologyBranchReviewRequest', body)) throw invalid('body');
  const input = body as { decision: 'approve' | 'request-changes'; message?: string };
  const branch = await requireBranch(rt, s, i, branchId, 'approve', ctx, true);
  if (branch instanceof Denied) return branch;
  if (input.decision === 'approve') {
    if (branch.state !== 'in_review') throw stateConflict();
    const approvals = [...branch.approvals.filter(a => a.subjectId !== i.principal.subjectId), { subjectId: i.principal.subjectId, decidedAt: rt.now().toISOString() }];
    await s.query('UPDATE ontologia.ontology_branches SET approvals=$4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3', [s.tenantId, ws, branchId, JSON.stringify(approvals)]);
    await touch(s, ws, branchId, { state: 'approved' });
    await note(s, ws, branchId, 'approved', i.principal.subjectId, input.message ?? '');
  } else {
    if (branch.state !== 'in_review' && branch.state !== 'approved') throw stateConflict();
    await touch(s, ws, branchId, { state: 'changes_requested', clearApprovals: true });
    await note(s, ws, branchId, 'changes_requested', i.principal.subjectId, input.message ?? '');
  }
  await audit(s, i, `ontology.branch.${input.decision === 'approve' ? 'approve' : 'request_changes'}`, branchId, branch.revision + 1, 'branch', ctx);
  return getBranch(rt, s, i, branchId, ctx);
}

export async function commentBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, body: unknown, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  if (!isValid('OntologyBranchCommentRequest', body)) throw invalid('body');
  const input = body as { message: string; resourceKind?: BranchKind; resourceId?: string };
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const resource = input.resourceKind && input.resourceId ? { kind: input.resourceKind, id: input.resourceId } : undefined;
  const id = await note(s, ws, branchId, 'comment', i.principal.subjectId, input.message, resource);
  const at = (await s.query<{ created_at: Date }>('SELECT created_at FROM ontologia.ontology_branch_activity WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND activity_id=$4', [s.tenantId, ws, branchId, id])).rows[0]!.created_at;
  return assertValid('OntologyBranchActivity', { id, kind: 'comment', subjectId: i.principal.subjectId, message: input.message, resourceKind: resource?.kind ?? null, resourceId: resource?.id ?? null, createdAt: at.toISOString() });
}

export async function listActivity(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, options: ListOptions, ctx: OntologyContext) {
  listOptions(options);
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const rows = (await s.query<{ activity_id: string; kind: string; subject_id: string; message: string; resource_kind: BranchKind | null; resource_id: string | null; created_at: Date }>(
    'SELECT activity_id, kind, subject_id, message, resource_kind, resource_id, created_at FROM ontologia.ontology_branch_activity WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 ORDER BY seq', [s.tenantId, ws, branchId])).rows;
  const page = listPage(rt, s, i, options, { u: 'branch-activity', f: branchId, m: String(rows.length) });
  return assertValid('OntologyBranchActivityPage', {
    items: rows.slice(page.offset, page.offset + page.limit).map(r => ({ id: r.activity_id, kind: r.kind, subjectId: r.subject_id, message: r.message, resourceKind: r.resource_kind, resourceId: r.resource_id, createdAt: r.created_at.toISOString() })),
    nextCursor: page.next(rows.length > page.offset + page.limit),
  });
}

export async function discardBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'write', ctx, true);
  if (branch instanceof Denied) return branch;
  if (!live(branch.state)) throw stateConflict();
  await s.query('DELETE FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3', [s.tenantId, ws, branchId]);
  await s.query(`UPDATE ontologia.ontology_branches SET closed_by=$4, closed_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3`, [s.tenantId, ws, branchId, i.principal.subjectId]);
  await touch(s, ws, branchId, { state: 'discarded', clearApprovals: true });
  await note(s, ws, branchId, 'discarded', i.principal.subjectId);
  await audit(s, i, 'ontology.branch.discard', branchId, branch.revision + 1, 'branch', ctx);
  return getBranch(rt, s, i, branchId, ctx);
}

export async function mergeBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  const branch = await requireBranch(rt, s, i, branchId, 'approve', ctx, true);
  if (branch instanceof Denied) return branch;
  if (branch.state !== 'approved') throw stateConflict();
  const rows = await loadChanges(s, ws, branchId);
  const result = await applyAll(rt, s, i, rows, true, `merge-${branchId}`, ctx);
  if (!result.ok) {
    const failed = result.outcomes.find(o => !o.ok)!;
    await note(s, ws, branchId, 'merge_failed', i.principal.subjectId, `${failed.row.resource_kind} ${failed.row.resource_id}: ${failed.message}`.slice(0, 2000), { kind: failed.row.resource_kind, id: failed.row.resource_id });
    const conflict = failed.message?.includes('Update the branch');
    // Denied (and not exception) for transaction confirm note above; nothing was merged.
    return new Denied(conflict ? 409 : 400, conflict ? 'revision_conflict' : 'invalid_schema', [{ field: `${failed.row.resource_kind}:${failed.row.resource_id}`, reason: conflict ? 'conflict' : 'invalid' }]);
  }
  const versions = result.outcomes.map(o => ({ resourceKind: o.row.resource_kind, resourceId: o.row.resource_id, version: o.version! }));
  await s.query(`UPDATE ontologia.ontology_branches SET merged_versions=$4::jsonb, closed_by=$5, closed_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3`, [s.tenantId, ws, branchId, JSON.stringify(versions), i.principal.subjectId]);
  await touch(s, ws, branchId, { state: 'merged' });
  await note(s, ws, branchId, 'merged', i.principal.subjectId, versions.map(v => `${v.resourceKind} ${v.resourceId} v${v.version}`).join(', '));
  await audit(s, i, 'ontology.branch.merge', branchId, branch.revision + 1, 'branch', ctx, { versions });
  return assertValid('OntologyBranchMergeReceipt', { ref: { tenantId: s.tenantId, workspaceId: ws, kind: 'ontology-branch', id: branchId, version: `r${branch.revision + 1}` }, mergedAt: rt.now().toISOString(), versions });
}

// ----- Branch object previews
export async function previewBranch(rt: Runtime, s: TenantSession, i: ResolvedIdentity, branchId: string, body: unknown, ctx: OntologyContext) {
  const ws = i.principal.workspaceId;
  if (!isValid('OntologyBranchPreviewRequest', body)) throw invalid('body');
  const input = body as { typeId: string; limit: number };
  const branch = await requireBranch(rt, s, i, branchId, 'read', ctx);
  if (branch instanceof Denied) return branch;
  const c = (await s.query<ChangeRow>(`SELECT ${changeColumns} FROM ontologia.ontology_branch_changes WHERE tenant_id=$1 AND workspace_id=$2 AND branch_id=$3 AND resource_kind='object-type' AND resource_id=$4`, [s.tenantId, ws, branchId, input.typeId])).rows[0];
  if (!c || !(await canSeeMain(rt, s, i, 'object-type', input.typeId, c.change, ctx))) return hidden();
  const draft = validRequest(c.draft);
  const properties = propertiesOf({ definition: draft });
  const issues: Array<{ property: string | null; message: string }> = [];
  const columns = properties.map(p => ({ name: p.name, owner: p.owner }));
  const empty = () => assertValid('OntologyBranchPreview', { typeId: input.typeId, total: 0, truncated: false, columns, rows: [], issues });
  // Who predicts to read the origin in full, as who defines the type.
  const access = await rt.catalog.datasetAccess(s, i, draft.projection.dataset.id, ctx);
  if (access instanceof Denied) return access;
  if (access.rowFilter !== null || access.decision.rowFilterDigest !== null || (access.governance && access.governance.sql(() => '$1').predicate !== 'TRUE')) return new Denied(403, 'forbidden');
  if (!rt.reader) { issues.push({ property: null, message: 'This installation has no data reader configured, so objects cannot be previewed.' }); return empty(); }
  const detail = await rt.catalog.datasetHeadDetail(s, ws, draft.projection.dataset.id);
  if (!detail) { issues.push({ property: null, message: 'The source table has no published version yet.' }); return empty(); }
  const position = new Map(detail.schema.columns.map((col, index) => [col.name, index]));
  const sources = properties.filter(p => p.owner === 'source');
  for (const p of sources) {
    const col = detail.schema.columns[position.get(p.name) ?? -1];
    if (!col) issues.push({ property: p.name, message: `The source table has no column "${p.name}".` });
    else if (!access.decision.allowedColumns.includes(p.name) || access.governance?.maskedColumns.has(p.name)) issues.push({ property: p.name, message: `You can't read column "${p.name}" of the source table.` });
    else if (p.sourceEncoding !== 'json' && !convertibleSource(col, p.column)) issues.push({ property: p.name, message: `Column "${p.name}" in the source table has a different type than the property.` });
  }
  if (issues.length) return empty();
  const rows: Array<{ key: string; properties: Record<string, TypedValue> }> = [];
  let more = false;
  const seen = new Set<string>();
  outer: for await (const batch of rt.reader.read({ tenantId: s.tenantId, workspaceId: ws, dataset: detail.snapshot.resource, snapshot: detail.snapshot, schema: detail.schema })) {
    for (const cells of batch) {
      if (rows.length >= input.limit) { more = true; break outer; }
      const source: Record<string, TypedValue> = {};
      for (const p of sources) {
        let cell = cells[position.get(p.name)!];
        if (p.sourceEncoding === 'json' && cell) { try { cell = decodeSource(p.column, cell); } catch { issues.push({ property: p.name, message: `A value of "${p.name}" is not valid JSON for this property.` }); break outer; } }
        else if (cell) { const converted = convertSourceValue(detail.schema.columns[position.get(p.name)!]!, p.column, cell); if (!converted) { issues.push({ property: p.name, message: `A value of "${p.name}" does not fit the property type.` }); break outer; } cell = converted; }
        if (!acceptsValue(p.column, cell)) { issues.push({ property: p.name, message: `A value of "${p.name}" does not fit the property type.` }); break outer; }
        source[p.name] = cell as TypedValue;
      }
      const key = keyOf(source[draft.identifierProperty]);
      if (key === null || seen.has(key)) { issues.push({ property: draft.identifierProperty, message: 'The identifier is empty or repeated in the source table.' }); break outer; }
      seen.add(key);
      const values: Record<string, TypedValue> = {};
      for (const p of properties) if (p.owner === 'source') values[p.name] = source[p.name]!; else if (p.owner === 'operational') values[p.name] = nullValue;
      for (const p of properties) if (p.owner === 'derived') values[p.name] = p.derivation ? derive(p.derivation, values) : nullValue;
      rows.push({ key, properties: values });
    }
  }
  return assertValid('OntologyBranchPreview', { typeId: input.typeId, total: rows.length, truncated: more, columns, rows: issues.length ? [] : rows, issues });
}

