// Datacube Database projects (DAT-279, CMP-05, SHL-07). Project metadata lives in dados.lakebase_projects,
// and each project has a database on the linked PostgreSQL server. Datacube policy governs lakebase_project.
// Can use allows read and run (view and connect with a personal token). Can manage adds write, delete and grant.
// Creators receive Can manage. Workspace administrators manage all projects. Keep passwords and tokens out of logs, receipts and audit records.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { LakebaseBranch, LakebaseBranchPage, LakebaseRestoreWindow, LakebaseDataApiRows, LakebaseConnectionActivityHistory, LakebaseCredential, LakebaseProject, LakebaseProjectCreateRequest, LakebaseProjectPage, LakebaseRowWriteRequest, LakebaseRowWriteResult, LakebaseStatementResult, LakebaseTablePage, LakebaseMetrics, Principal, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findMemberships, workspaceAdminIdentity, workspacePrincipalEmail } from '@datacube/identity';
import { currentPolicyVersion, decide, decideAndAudit, publishPolicy, subjectClause } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { LakebaseVault } from '@datacube/secrets';
import type { LakebaseHost } from './host.ts';
import { BRANCH_DB, PHYSICAL, RowRefusal, identityRole, newSecret, ownerRole } from './host.ts';
import { DataApiRefusal, parseDataApiQuery } from './data-api.ts';
import type { LakebaseRestoreJobs } from './restore-jobs.ts';
import { reconcileBranch } from './restore.ts';
import { readLakebaseActivityHistory, type ActivityWindow } from './activity-history.ts';

type Ctx = { requestId: string };
interface Row {
  project_id: string; name: string; pg_version: LakebaseProject['pgVersion']; physical: string; state: LakebaseProject['state']; message: string | null;
  compute_state: 'ACTIVE' | 'SUSPENDED'; compute_changed_at: Date; owner_secret: SecretRef | null; identity_roles: { subjectId: string; role: string; displayName: string }[];
  data_api_enabled: boolean; created_by: string; created_by_kind: 'human' | 'service'; created_at: Date; updated_at: Date; revision: number;
}
interface BranchRow {
  branch_id: string; name: string; parent: string; database: string; compute_state: 'ACTIVE' | 'SUSPENDED'; compute_changed_at: Date;
  created_by: string; created_at: Date; revision: number;
  state: 'CREATING' | 'ACTIVE' | 'FAILED'; message: string | null; origin: string | null; database_since: Date;
}
/** Where an operation runs: the project database (production) or that of a branch. */
interface Target { database: string; computeState: 'ACTIVE' | 'SUSPENDED'; branch: string | null; suspendedMessage: (what: string) => string }
export const KIND = 'lakebase_project';
const MAX_PROJECTS = 50;
const MAX_BRANCHES = 10;
const TOKEN_TTL_MS = 3600_000;
const manageOps = ['read', 'execute', 'write', 'delete', 'grant'];
const notConfigured = () => new Refusal(503, 'dependency_unavailable', [], { message: 'Datacube Database is not configured in this installation: the operator must connect a PostgreSQL server (DATACUBE_LAKEBASE_ADMIN_URL).' });
const notFound = () => new Refusal(404, 'not_found');
/** Postgres refuses with his message (as the reference shows), without password: commands only carry SCRAM verifiers and server names. */
const pgRefusal = (error: unknown, status: 409 | 422 = 422) => {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message).slice(0, 2000) : 'The PostgreSQL server refused the request.';
  const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string' ? (error as { code: string }).code : '';
  // Server unavailable or refusing administrative connection: dependency, not error from those who requested.
  if (/^(08|57P0|53)/.test(code) || /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout/i.test(message)) return new Refusal(503, 'dependency_unavailable', [], { message: 'The Datacube Database PostgreSQL server did not answer. Try again later.' });
  return new Refusal(status, status === 409 ? 'invalid_transition' : 'capability_unsupported', [], { message });
};

const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Target of the Common Permission Service (Settings > Permissions). Access, including from the creator, comes from published rules (the Creator's is fixed). */
export async function lakebaseProjectPermissionTarget(s: TenantSession, ws: string, kind: string, id: string) {
  if (kind !== KIND || !PROJECT_ID.test(id)) return null;
  const row = (await s.query<{ revision: number }>('SELECT revision FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws, id])).rows[0];
  return row ? { ownerSubjectId: null, ownerKind: null, resourceKind: KIND, revision: String(row.revision), columns: [] as string[] } : null;
}
/** Effective level of a person in the project, published rules (person, groups and nested groups) and the workspace admin group. */
export type AccessLevel = 'none' | 'use' | 'manage';
/** Current level, now, of each person who has a role in the Postgres project. Apps and Owner Roles stay out. */
async function levelsOf(s: TenantSession, workspace: string, row: Pick<Row, 'project_id' | 'physical' | 'identity_roles'>): Promise<Map<string, AccessLevel>> {
  const levels = new Map<string, AccessLevel>();
  for (const entry of row.identity_roles) {
    if (entry.subjectId.startsWith('app-') || entry.role !== identityRole(row.physical, s.tenantId, entry.subjectId)) continue;
    const member = (await findMemberships(s, entry.subjectId, workspace)).find(m => m.state === 'active');
    if (!member) { levels.set(entry.subjectId, 'none'); continue; }
    if (member.groups.includes('admin')) { levels.set(entry.subjectId, 'manage'); continue; }
    const held = (await s.query<{ operations: string[] }>(`SELECT operations FROM fundacao.effective_policies
      WHERE tenant_id=$1 AND workspace_id=$2 AND ${subjectClause(3, { tenant: 1, workspace: 2 })} AND resource_kind='lakebase_project' AND (resource_id IS NULL OR resource_id=$6)
      AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [s.tenantId, workspace, member.subjectKind, entry.subjectId, member.groups, row.project_id])).rows.flatMap(r => r.operations);
    levels.set(entry.subjectId, held.includes('read') && held.includes('execute') ? held.includes('write') ? 'manage' : 'use' : 'none');
  }
  return levels;
}
const rank: Record<AccessLevel, number> = { none: 0, use: 1, manage: 2 };

/** `restore`: the transport of restoration jobs in time (volume shared with sidecar). null = no restoration in time in this installation. */
export interface LakebaseOptions { host: LakebaseHost | null; vault: LakebaseVault | null; policy: DecideOptions; now?: () => Date; restore?: LakebaseRestoreJobs | null }

export function createLakebaseProjects(options: LakebaseOptions) {
  const now = options.now ?? (() => new Date());
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  const ref = (s: TenantSession, i: ResolvedIdentity, id: string, revision = 1) => ({ tenantId: s.tenantId, workspaceId: ws(i), kind: KIND, id, version: String(revision) });
  const isAdmin = async (s: TenantSession, i: ResolvedIdentity) => !!await workspaceAdminIdentity(s, i, ws(i));
  /** Audited decision of the operation; the workspace administrator manages any project (such as compute_pool). */
  async function can(s: TenantSession, i: ResolvedIdentity, row: Row, operation: string, ctx: Ctx): Promise<boolean> {
    const { decision } = await decideAndAudit(s, i, { resource: ref(s, i, row.project_id, row.revision), operation, purpose: i.principal.purpose }, ctx, options.policy);
    if (decision.allow) return true;
    if (!await isAdmin(s, i)) return false;
    await record(s, { principal: i.principal, operation: 'lakebase.authorize', resource: { kind: KIND, id: row.project_id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { operation, admin: true } });
    return true;
  }
  /** Just to show you what a person can do (buttons); each action decides again, audited. */
  async function quietly(s: TenantSession, i: ResolvedIdentity, row: Row, operation: string, admin: boolean): Promise<boolean> {
    return admin || (await decide(s, i, { resource: ref(s, i, row.project_id, row.revision), operation, purpose: i.principal.purpose }, options.policy)).allow;
  }
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: Ctx, payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind: KIND, id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  async function view(s: TenantSession, i: ResolvedIdentity, row: Row, admin?: boolean): Promise<LakebaseProject> {
    const isAdm = admin ?? await isAdmin(s, i);
    const ownerName = row.created_by_kind === 'human' ? await workspacePrincipalEmail(s, ws(i), row.created_by) : null;
    const host = options.host;
    const branches = (await s.query<{ n: number }>('SELECT count(*)::int AS n FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), row.project_id])).rows[0]?.n ?? 0;
    return assertValid<LakebaseProject>('LakebaseProject', {
      id: row.project_id, name: row.name, resourceName: `projects/${row.project_id}`, pgVersion: row.pg_version, state: row.state, message: row.message,
      dataApiEnabled: row.data_api_enabled, branchCount: 1 + branches,
      compute: { name: 'primary', state: row.compute_state, changedAt: row.compute_changed_at.toISOString() },
      connection: { host: host?.publicHost ?? 'localhost', port: host?.publicPort ?? 5432, database: row.physical, sslmode: host?.sslmode ?? 'prefer' },
      roles: [{ name: ownerRole(row.physical), kind: 'no_login', identity: null }, ...row.identity_roles.map(r => ({ name: r.role, kind: 'oauth' as const, identity: r.displayName }))],
      owner: { subjectId: row.created_by, displayName: ownerName ?? row.created_by },
      access: { canUse: await quietly(s, i, row, 'execute', isAdm), canManage: await quietly(s, i, row, 'write', isAdm) },
      createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), revision: row.revision,
    });
  }
  async function load(s: TenantSession, i: ResolvedIdentity, id: string, lock = false): Promise<Row> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw notFound();
    const row = (await s.query<Row>(`SELECT * FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0];
    if (!row) throw notFound();
    return row;
  }
  /** Reads with the policy (without reading = 404) and confers the requested operation (without it = 403). */
  async function authorized(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Ctx, lock = true): Promise<Row> {
    const row = await load(s, i, id, lock);
    if (!await can(s, i, row, 'read', ctx)) throw notFound();
    if (operation !== 'read' && !await can(s, i, row, operation, ctx)) throw new Refusal(403, 'forbidden');
    return row;
  }
  const expect = (row: { revision: number }, revision: number) => { if (row.revision !== revision) throw new Refusal(409, 'revision_conflict'); };
  const person = (i: ResolvedIdentity) => { if (i.principal.subjectKind !== 'human' || i.delegate || i.principal.delegatedSubjectId) throw new Refusal(403, 'forbidden', [], { message: 'Only a person signed in with their own session can get Datacube Database credentials.' }); };
  /** An idempotence key = an execution. Repeat key does not emit token or SQL runs again. */
  async function once(s: TenantSession, i: ResolvedIdentity, operation: string, key: string, payload: unknown) {
    const hash = digest(payload);
    const started = await beginIdempotent<{ done: true }>(s, i.principal.subjectId, operation, key, hash);
    if (started.replay) throw new Refusal(409, 'idempotency_conflict', [{ field: 'idempotency-key', reason: 'conflict' }], { message: 'This request was already done. Send it again with a new Idempotency-Key.' });
    return () => finishIdempotent(s, i.principal.subjectId, operation, key, hash, { done: true });
  }
  const suspendedFor = (branch: string | null) => (what: string) => branch ? `The compute of branch "${branch}" is suspended. Start it before ${what}.` : `The compute is suspended. Start it before ${what}.`;
  /** Restoration in time: reaches the result of the job of the CREATING branches of the project (or of one). It only acts with the restoration on. */
  async function reconcile(s: TenantSession, i: ResolvedIdentity, project: Row, only?: string): Promise<void> {
    if (!options.host || !options.restore) return;
    const pending = (await s.query<{ branch_id: string }>("SELECT branch_id FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND state='CREATING'", [s.tenantId, ws(i), project.project_id])).rows;
    for (const { branch_id } of pending) if (only === undefined || only === branch_id) await reconcileBranch(s, options.host, options.restore, ws(i), project, branch_id, now());
  }
  const notActive = (b: Pick<BranchRow, 'name' | 'state' | 'message'>, what: string) => new Refusal(409, 'invalid_transition', [{ field: 'branch.state', reason: 'denied' }], {
    message: b.state === 'CREATING' ? `The branch "${b.name}" is still being restored from history. Wait for it to be ACTIVE before ${what}.` : `The branch "${b.name}" failed to restore (${b.message ?? 'no details'}). Delete it and try again.`,
  });
  /** Branch choice in project routes: absent or "production" = project database; unknown name = 404. */
  async function target(s: TenantSession, i: ResolvedIdentity, row: Row, branch: unknown): Promise<Target> {
    if (branch === undefined || branch === null || branch === 'production') return { database: row.physical, computeState: row.compute_state, branch: null, suspendedMessage: suspendedFor(null) };
    if (typeof branch !== 'string' || !/^[a-z0-9-]{1,63}$/.test(branch)) throw notFound();
    let found = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND name=$4', [s.tenantId, ws(i), row.project_id, branch])).rows[0];
    if (!found) throw notFound();
    if (found.state === 'CREATING') {
      await reconcile(s, i, row, found.branch_id);
      found = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4', [s.tenantId, ws(i), row.project_id, found.branch_id])).rows[0]!;
    }
    if (found.state !== 'ACTIVE') throw notActive(found, 'using it');
    return { database: found.database, computeState: found.compute_state, branch: found.name, suspendedMessage: suspendedFor(found.name) };
  }
  const branchView = (project: Row, b: BranchRow): LakebaseBranch => assertValid<LakebaseBranch>('LakebaseBranch', {
    id: b.branch_id, name: b.name, resourceName: `projects/${project.project_id}/branches/${b.branch_id}`, isDefault: false, parent: b.parent, database: b.database,
    compute: { name: 'primary', state: b.compute_state, changedAt: b.compute_changed_at.toISOString() }, state: b.state, message: b.message, origin: b.origin, createdAt: b.created_at.toISOString(), revision: b.revision,
  });
  const productionView = (project: Row): LakebaseBranch => assertValid<LakebaseBranch>('LakebaseBranch', {
    id: 'production', name: 'production', resourceName: `projects/${project.project_id}/branches/production`, isDefault: true, parent: null, database: project.physical,
    compute: { name: 'primary', state: project.compute_state, changedAt: project.compute_changed_at.toISOString() }, state: 'ACTIVE', message: null, origin: null, createdAt: project.created_at.toISOString(), revision: project.revision,
  });
  /** Project branch that needs to be ACTIVE for action (reset, start, suspect): reconciles the ongoing restoration before refusing. */
  async function activeBranch(s: TenantSession, i: ResolvedIdentity, project: Row, branchId: string, what: string): Promise<BranchRow> {
    let branch = await loadBranch(s, i, project, branchId);
    if (branch.state === 'CREATING') { await reconcile(s, i, project, branchId); branch = await loadBranch(s, i, project, branchId); }
    if (branch.state !== 'ACTIVE') throw notActive(branch, what);
    return branch;
  }
  /** Parent branch (by name) of a new branch or to remake: the database from which to copy. 'production' is the project database; another name must exist in the project (404) and have the ACTIVE compute (409). */
  async function parentSource(s: TenantSession, i: ResolvedIdentity, row: Row, parent: string, action: 'creating a branch from it' | 'resetting a branch from it' | 'restoring a branch from it'): Promise<{ database: string; name: string; since: Date }> {
    const copy = action !== 'restoring a branch from it'; // the restoration in time reads WAL: does not need the parent computer on
    if (parent === 'production') {
      if (copy && row.compute_state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: `The compute of production is suspended. Start it before ${action === 'creating a branch from it' ? 'creating a branch' : 'resetting a branch'}.` });
      return { database: row.physical, name: 'production', since: row.created_at };
    }
    const found = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND name=$4', [s.tenantId, ws(i), row.project_id, parent])).rows[0];
    if (!found) throw new Refusal(404, 'not_found', [{ field: 'parent', reason: 'invalid' }], { message: `The parent branch "${parent}" does not exist in this project.` });
    if (found.state !== 'ACTIVE') throw notActive(found, 'using it as a parent');
    if (copy && found.compute_state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: `The compute of the parent branch "${parent}" is suspended. Start it before ${action}.` });
    return { database: found.database, name: found.name, since: found.database_since };
  }
  /** Orphan branch databases scan. Only with the project row locked (FOR UPDATE), not to delete copy of another transaction. Scan failed does not drop operation. */
  async function sweep(s: TenantSession, i: ResolvedIdentity, project: Row, host: LakebaseHost): Promise<void> {
    const keep = (await s.query<{ database: string }>('SELECT database FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), project.project_id])).rows.map(r => r.database);
    await host.sweepBranches(project.physical, keep).catch(() => undefined);
  }
  async function loadBranch(s: TenantSession, i: ResolvedIdentity, project: Row, branchId: string): Promise<BranchRow> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(branchId)) throw notFound();
    const found = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4 FOR UPDATE', [s.tenantId, ws(i), project.project_id, branchId])).rows[0];
    if (!found) throw notFound();
    return found;
  }
  /** Restoration in time: the instant needs to be in the window [restorableFrom, last WAL archived] (and not in the future) and the parent already exists in it. */
  async function checkRestoreInstant(at: string, source: { name: string; since: Date }, parent: string): Promise<void> {
    const restore = options.restore;
    if (!restore) throw new Refusal(503, 'dependency_unavailable', [], { message: 'Point-in-time restore is not available in this installation: the Datacube Database archiving sidecar is not connected.' });
    const atMs = Date.parse(at);
    const bad = (message: string) => new Refusal(400, 'invalid_schema', [{ field: 'at', reason: 'invalid' }], { message });
    if (!Number.isFinite(atMs)) throw bad('The restore instant is not a valid date.');
    if (atMs > now().getTime()) throw bad('The restore instant is in the future.');
    const window = await restore.window();
    if (!window) throw new Refusal(503, 'dependency_unavailable', [], { message: 'The restore window is not available: the Datacube Database archiving sidecar is not publishing it.' });
    if (!window.restorableFrom || !window.restorableTo) throw new Refusal(409, 'invalid_transition', [{ field: 'at', reason: 'denied' }], { message: 'There is no restorable history yet: the first base backup is still pending.' });
    if (atMs < Date.parse(window.restorableFrom)) throw bad(`The restore instant is before the start of the restore window (${window.restorableFrom}).`);
    if (atMs > Date.parse(window.restorableTo)) throw bad(`That instant is not archived yet; the latest restorable instant is ${window.restorableTo}.`);
    if (atMs < source.since.getTime()) throw new Refusal(409, 'invalid_transition', [{ field: 'at', reason: 'denied' }], { message: `The branch "${parent}" did not exist at that instant (it exists since ${source.since.toISOString()}).` });
  }
  const ready = (row: Row) => { if (row.state !== 'ready') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'denied' }], { message: 'The project is not ready.' }); };

  return {
    async list(s: TenantSession, i: ResolvedIdentity, ctx: Ctx): Promise<LakebaseProjectPage> {
      const rows = (await s.query<Row>('SELECT * FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at DESC, project_id LIMIT $3', [s.tenantId, ws(i), MAX_PROJECTS])).rows;
      const admin = await isAdmin(s, i), items: LakebaseProject[] = [];
      for (const row of rows) if (admin || (await decideAndAudit(s, i, { resource: ref(s, i, row.project_id, row.revision), operation: 'read', purpose: i.principal.purpose }, ctx, options.policy)).decision.allow) items.push(await view(s, i, row, admin));
      let host: LakebaseProjectPage['host'] = { configured: false, pgVersion: null, message: 'Datacube Database is not configured in this installation: the operator must connect a PostgreSQL server (DATACUBE_LAKEBASE_ADMIN_URL).' };
      if (options.host) {
        try { const version = await options.host.version(); host = { configured: true, pgVersion: version, message: version ? null : 'The connected PostgreSQL server runs a version Datacube Database does not support (16, 17 or 18).' }; }
        catch { host = { configured: true, pgVersion: null, message: 'The Datacube Database PostgreSQL server did not answer. Try again later.' }; }
      }
      return assertValid<LakebaseProjectPage>('LakebaseProjectPage', { items, host });
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseProject> {
      return view(s, i, await authorized(s, i, id, 'read', ctx, false));
    },
    /** Catalog read only as owner: the same permission Can manage SQL Editor, never extended privilege of Can use. */
    async tables(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx, branch?: unknown): Promise<LakebaseTablePage> {
      const row=await authorized(s,i,id,'write',ctx,false);
      ready(row);
      const where=await target(s,i,row,branch);
      if(where.computeState!=='ACTIVE')throw new Refusal(409,'invalid_transition',[{field:'compute.state',reason:'denied'}],{message:where.suspendedMessage('browsing tables')});
      if(!options.host)throw notConfigured();
      let result:LakebaseTablePage;
      try{result=await options.host.tables(row.physical,where.database);}catch(error){throw pgRefusal(error);}
      await audit(s,i,'lakebase.tables.read',id,ctx,{tables:result.items.length,truncated:result.truncated,...(where.branch?{branch:where.branch}:{})});
      return assertValid<LakebaseTablePage>('LakebaseTablePage',result);
    },
    /** Line Editing (Tables › Preview): Same permission from SQL Editor (Can manage). Values only as parameters; auditing does not take values. */
    async writeRow(s: TenantSession, i: ResolvedIdentity, id: string, schema: string, table: string, input: unknown, key: string, ctx: Ctx): Promise<LakebaseRowWriteResult> {
      if (!isValid('LakebaseRowWriteRequest', input) || schema.includes('\u0000') || table.includes('\u0000') || !schema || !table) throw new Refusal(400, 'invalid_schema');
      const change = input as LakebaseRowWriteRequest;
      const row = await authorized(s, i, id, 'write', ctx);
      ready(row);
      if (row.compute_state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: 'The compute is suspended. Start it before editing rows.' });
      const host = options.host;
      if (!host) throw notConfigured();
      const finish = await once(s, i, 'lakebase.rows', key, { id, schema, table, change: digest(change) });
      let result: { rowCount: number };
      try { result = await host.writeRow(row.physical, { schema, table, op: change.op, key: change.key ?? {}, values: change.values ?? {} }); }
      catch (error) {
        if (error instanceof RowRefusal) throw new Refusal(error.status, error.status === 404 ? 'not_found' : error.status === 409 ? 'invalid_transition' : 'invalid_schema', [], { message: error.message });
        throw pgRefusal(error);
      }
      await audit(s, i, 'lakebase.rows.write', id, ctx, { op: change.op, schema, table, rowCount: result.rowCount });
      await finish();
      return assertValid<LakebaseRowWriteResult>('LakebaseRowWriteResult', { op: change.op, rowCount: result.rowCount });
    },
    /** Snapshot only from the project database, under the same permission as Tables. */
    async metrics(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseMetrics> {
      const row=await authorized(s,i,id,'write',ctx,false);
      ready(row);
      if(row.compute_state!=='ACTIVE')throw new Refusal(409,'invalid_transition',[{field:'compute.state',reason:'denied'}],{message:'The compute is suspended. Start it before reading metrics.'});
      if(!options.host)throw notConfigured();
      let result:LakebaseMetrics;
      try{result=await options.host.metrics(row.physical);}catch(error){throw pgRefusal(error);}
      await audit(s,i,'lakebase.metrics.read',id,ctx,{trackCounts:result.trackCounts});
      return assertValid<LakebaseMetrics>('LakebaseMetrics',result);
    },
    async activityHistory(s: TenantSession, i: ResolvedIdentity, id: string, window: ActivityWindow, ctx: Ctx) {
      const row = await authorized(s, i, id, 'write', ctx, false);
      const result = await readLakebaseActivityHistory(s, ws(i), row.project_id, window);
      await audit(s, i, 'lakebase.activity_history.read', id, ctx, { window, samples: result.items.length });
      return assertValid<LakebaseConnectionActivityHistory>('LakebaseConnectionActivityHistory', result);
    },
    /**
     * New project. The database and roles are created on the Postgres inside server of the registration transaction: if the server refuses, nothing is
     * saved; `created` tells what already exists on the server for the route to delete if the transaction does not confirm.
     */
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx, created: { physical?: string }): Promise<LakebaseProject> {
      if (!isValid('LakebaseProjectCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as LakebaseProjectCreateRequest;
      const name = body.name.trim();
      if (!name) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'invalid' }]);
      const operation = 'lakebase.project.create', hash = digest({ ws: ws(i), name, pgVersion: body.pgVersion ?? null });
      const started = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, operation, key, hash);
      if (started.replay) return this.get(s, i, started.replay.id, ctx);
      const admin = await isAdmin(s, i);
      if (!admin) {
        const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind: KIND, id: 'create', version: '1' }, operation: 'create', purpose: i.principal.purpose }, ctx, options.policy);
        if (!decision.allow) throw new Refusal(403, 'forbidden', [], { message: 'You do not have permission to create Datacube Database projects in this workspace. Ask a workspace admin.' });
      }
      const host = options.host;
      if (!host) throw notConfigured();
      let available: Awaited<ReturnType<LakebaseHost['version']>>;
      try { available = await host.version(); } catch (error) { throw pgRefusal(error); }
      if (!available) throw new Refusal(422, 'capability_unsupported', [{ field: 'pgVersion', reason: 'unsupported' }], { message: 'The connected PostgreSQL server runs a version Datacube Database does not support (16, 17 or 18).' });
      const version = body.pgVersion ?? available;
      if (version !== available) throw new Refusal(422, 'capability_unsupported', [{ field: 'pgVersion', reason: 'unsupported' }], { message: `This installation runs Postgres ${available}. Choose Postgres ${available}.` });
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`lakebase-projects\n${s.tenantId}\n${ws(i)}`]);
      const count = Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws(i)])).rows[0]!.n);
      if (count >= MAX_PROJECTS) throw new Refusal(422, 'quota_exceeded', [], { message: `This workspace reached the limit of ${MAX_PROJECTS} Datacube Database projects.` });
      if ((await s.query('SELECT 1 FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND name=$3', [s.tenantId, ws(i), name])).rowCount) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }], { message: `A project named "${name}" already exists.` });
      const id = randomUUID(), physical = `lb_${id.replace(/-/g, '').slice(0, 16)}`;
      if (!PHYSICAL.test(physical)) throw new Error('invalid physical name');
      const row = (await s.query<Row>(`INSERT INTO dados.lakebase_projects (tenant_id,workspace_id,project_id,name,pg_version,physical,state,created_by,created_by_kind)
        VALUES ($1,$2,$3,$4,$5,$6,'ready',$7,$8) RETURNING *`, [s.tenantId, ws(i), id, name, version, physical, i.principal.subjectId, i.principal.subjectKind])).rows[0]!;
      await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `lakebase-manager-${id}`, workspaceId: ws(i), subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: KIND, id }, operations: manageOps });
      await audit(s, i, operation, id, ctx, { pgVersion: version });
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, { id });
      try { created.physical = physical; await host.provision(physical, id); }
      catch (error) { throw pgRefusal(error); }
      return view(s, i, row, admin);
    },
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, ctx: Ctx): Promise<void> {
      const row = await authorized(s, i, id, 'delete', ctx);
      expect(row, revision);
      if (!options.host) throw notConfigured();
      try { await options.host.drop(row.physical, [ownerRole(row.physical), ...row.identity_roles.map(r => r.role)]); }
      catch (error) { throw pgRefusal(error); }
      // Project created before 24/12/2026: the password of the owner role, which no longer opens anything, comes out of the safe together.
      if (row.owner_secret && options.vault) await options.vault.revoke(s, { actor: i.principal, requestId: ctx.requestId }, ws(i), row.owner_secret);
      await s.query('DELETE FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), id]);
      await s.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1,$2,$3,$4,'user_request') ON CONFLICT DO NOTHING", [s.tenantId, ws(i), KIND, id]);
      await audit(s, i, 'lakebase.project.delete', id, ctx, { name: row.name });
    },
    /** Primary computer Suspend/Start: database refuses or accepts connections in Postgres itself. */
    async setCompute(s: TenantSession, i: ResolvedIdentity, id: string, state: 'ACTIVE' | 'SUSPENDED', revision: number, key: string, ctx: Ctx): Promise<LakebaseProject> {
      const row = await authorized(s, i, id, 'write', ctx);
      expect(row, revision);
      ready(row);
      const finish = await once(s, i, `lakebase.compute.${state}`, key, { id, state, revision });
      if (row.compute_state === state) throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: state === 'ACTIVE' ? 'The compute is already active.' : 'The compute is already suspended.' });
      if (!options.host) throw notConfigured();
      try { await options.host.setConnections(row.physical, state === 'ACTIVE'); } catch (error) { throw pgRefusal(error); }
      const updated = (await s.query<Row>('UPDATE dados.lakebase_projects SET compute_state=$4, compute_changed_at=clock_timestamp(), updated_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *', [s.tenantId, ws(i), id, state])).rows[0]!;
      await audit(s, i, state === 'ACTIVE' ? 'lakebase.compute.start' : 'lakebase.compute.suspend', id, ctx, {});
      await finish();
      return view(s, i, updated);
    },
    /** Branches (CMP-05, slice 5): production is the project database; each branch is a copy of it in another database of the same server. Can use list. */
    async listBranches(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseBranchPage> {
      const row = await authorized(s, i, id, 'execute', ctx, false);
      await reconcile(s, i, row);
      const rows = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 ORDER BY created_at, branch_id', [s.tenantId, ws(i), id])).rows;
      await audit(s, i, 'lakebase.branch.read', id, ctx, { branches: rows.length + 1 });
      return assertValid<LakebaseBranchPage>('LakebaseBranchPage', { items: [productionView(row), ...rows.map(b => branchView(row, b))] });
    },
    /** Creates the parent database copy branch (produce by default, or other project branch). Can manage, If-Match of project revision (up) and Idempotency-Key. The server is the last step: if you refuse, nothing is saved. */
    async createBranch(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, revision: number, key: string, ctx: Ctx): Promise<LakebaseBranch> {
      if (!isValid('LakebaseBranchCreateRequest', input)) {
        // Invalid parent leaves with the field itself: if the body is worth with the default parent, the error was in it.
        const parentOnly = !!input && typeof input === 'object' && 'parent' in input && isValid('LakebaseBranchCreateRequest', { ...input, parent: 'production' });
        const atOnly = !!input && typeof input === 'object' && 'at' in input && isValid('LakebaseBranchCreateRequest', { ...input, at: undefined });
        throw new Refusal(400, 'invalid_schema', [{ field: atOnly ? 'at' : parentOnly ? 'parent' : 'name', reason: 'invalid' }]);
      }
      const name = (input as { name: string }).name, parent = (input as { parent?: string }).parent ?? 'production';
      const restoreAt = (input as { at?: string }).at ?? null;
      const row = await authorized(s, i, id, 'write', ctx);
      expect(row, revision);
      ready(row);
      const source = await parentSource(s, i, row, parent, restoreAt === null ? 'creating a branch from it' : 'restoring a branch from it');
      const host = options.host;
      if (!host) throw notConfigured();
      if (restoreAt !== null) await checkRestoreInstant(restoreAt, source, parent);
      const finish = await once(s, i, 'lakebase.branch.create', key, { id, name, parent, revision, ...(restoreAt === null ? {} : { at: restoreAt }) });
      if (name === 'production') throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }], { message: 'The name "production" is reserved for the default branch.' });
      const count = Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), id])).rows[0]!.n);
      if (count >= MAX_BRANCHES) throw new Refusal(409, 'invalid_transition', [{ field: 'name', reason: 'denied' }], { message: `This project reached the limit of ${MAX_BRANCHES} branches. Delete one before creating another.` });
      if ((await s.query('SELECT 1 FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND name=$4', [s.tenantId, ws(i), id, name])).rowCount) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }], { message: `A branch named "${name}" already exists in this project.` });
      const branchId = randomUUID(), database = `${row.physical}_b_${branchId.replace(/-/g, '').slice(0, 12)}`;
      if (!BRANCH_DB.test(database)) throw new Error('invalid physical name');
      await sweep(s, i, row, host);
      const inserted = (await s.query<BranchRow>(
        'INSERT INTO dados.lakebase_branches (tenant_id,workspace_id,project_id,branch_id,name,parent,database,created_by,state,origin) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
        [s.tenantId, ws(i), id, branchId, name, parent, database, i.principal.subjectId, restoreAt === null ? 'ACTIVE' : 'CREATING', restoreAt === null ? null : `restore@${restoreAt}`])).rows[0]!;
      const updated = (await s.query<Row>('UPDATE dados.lakebase_projects SET updated_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *', [s.tenantId, ws(i), id])).rows[0]!;
      await audit(s, i, 'lakebase.branch.create', id, ctx, { branchId, name, parent, ...(restoreAt === null ? {} : { at: restoreAt }) });
      await finish();
      if (restoreAt !== null) {
        // The target database is new always (name with 12 random branch id hex, CREATE DATABASE without IF NOT EXISTS) and is born empty; the job
        // is written in the same operation. The engine recharges with --clean --if-exists, so you can never point to an existing branch database.
        const restore = options.restore;
        if (!restore) throw notConfigured();
        try { await host.createRestoreTarget(row.physical, database); } catch (error) { throw pgRefusal(error, 409); }
        try { await restore.submit({ jobId: branchId, source: source.database, target: database, owner: ownerRole(row.physical), at: restoreAt }); }
        catch (error) {
          await host.finishRestore(row.physical, database, false).catch(() => undefined);
          throw new Refusal(503, 'dependency_unavailable', [], { message: 'The restore job could not be handed to the Datacube Database restore engine. Try again later.' });
        }
        return branchView(updated, inserted);
      }
      try { await host.createBranch(row.physical, database, source.database); } catch (error) { throw pgRefusal(error, 409); }
      try { return branchView(updated, inserted); }
      catch (error) { await host.dropBranch(row.physical, database).catch(() => undefined); throw error; }
    },
    /** Deletes the database from the branch and line. Production does not delete (409). Can manage and If-Match from the branch revision. */
    async removeBranch(s: TenantSession, i: ResolvedIdentity, id: string, branchId: string, revision: number, ctx: Ctx): Promise<void> {
      const row = await authorized(s, i, id, 'write', ctx);
      if (branchId === 'production') throw new Refusal(409, 'invalid_transition', [{ field: 'branch', reason: 'denied' }], { message: 'The production branch is the default branch of the project and cannot be deleted.' });
      const branch = await loadBranch(s, i, row, branchId);
      expect(branch, revision);
      if (!options.host) throw notConfigured();
      // The project row is locked (FOR UPDATE): nobody raises a child between this conference and DELETE.
      if ((await s.query('SELECT 1 FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND parent=$4', [s.tenantId, ws(i), id, branch.name])).rowCount) throw new Refusal(409, 'invalid_transition', [{ field: 'branch', reason: 'denied' }], { message: `The branch "${branch.name}" has child branches. Delete its child branches first.` });
      // Line and audit first, the database last: if the server refuses to drop, the transaction undoes and line and database follow together.
      await s.query('DELETE FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4', [s.tenantId, ws(i), id, branchId]);
      await audit(s, i, 'lakebase.branch.delete', id, ctx, { branchId, name: branch.name });
      // Restoration ongoing: remove the job from the queue and close the load role door before deleting the database.
      if (branch.state === 'CREATING' && options.restore) {
        await options.restore.remove(branch.branch_id).catch(() => undefined);
        // Other project restorations still in line need the load role link with the owner: it only leaves if there are none left.
        const others = Number((await s.query<{ n: string }>("SELECT count(*) AS n FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND state='CREATING'", [s.tenantId, ws(i), id])).rows[0]!.n) > 0;
        await options.host.finishRestore(row.physical, branch.database, false, others).catch(() => undefined);
      }
      try { await options.host.dropBranch(row.physical, branch.database); } catch (error) { throw pgRefusal(error); }
    },
    /** A branch (time restoration monitor). Can use; reconcile the job result before responding. Production is not a branch from here (404). */
    async getBranch(s: TenantSession, i: ResolvedIdentity, id: string, branchId: string, ctx: Ctx): Promise<LakebaseBranch> {
      const row = await authorized(s, i, id, 'execute', ctx, false);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(branchId)) throw notFound();
      await reconcile(s, i, row, branchId);
      const found = (await s.query<BranchRow>('SELECT * FROM dados.lakebase_branches WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4', [s.tenantId, ws(i), id, branchId])).rows[0];
      if (!found) throw notFound();
      await audit(s, i, 'lakebase.branch.read', id, ctx, { branchId });
      return branchView(row, found);
    },
    /** Restore from history: the [restorableFrom, restorableTo] project window coming from sidecar window.json. Can use. Null snapshots if sidecar has not yet published. */
    async restoreWindow(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<LakebaseRestoreWindow> {
      const row = await authorized(s, i, id, 'execute', ctx, false);
      if (!options.restore) throw new Refusal(503, 'dependency_unavailable', [], { message: 'Point-in-time restore is not available in this installation: the Datacube Database archiving sidecar is not connected.' });
      const window = await options.restore.window();
      await audit(s, i, 'lakebase.restore.window', row.project_id, ctx, {});
      return assertValid<LakebaseRestoreWindow>('LakebaseRestoreWindow', window ?? { restorableFrom: null, restorableTo: null, retentionDays: 7 });
    },
    /** Reset from parent: Delete the copy and copy the parent (production or other branch) again. Branch data returns to the current parent state. */
    async resetBranch(s: TenantSession, i: ResolvedIdentity, id: string, branchId: string, revision: number, key: string, ctx: Ctx): Promise<LakebaseBranch> {
      const row = await authorized(s, i, id, 'write', ctx);
      ready(row);
      if (branchId === 'production') throw new Refusal(409, 'invalid_transition', [{ field: 'branch', reason: 'denied' }], { message: 'The production branch has no parent to reset from.' });
      const branch = await activeBranch(s, i, row, branchId, 'resetting it');
      expect(branch, revision);
      const source = await parentSource(s, i, row, branch.parent, 'resetting a branch from it');
      const host = options.host;
      if (!host) throw notConfigured();
      const finish = await once(s, i, 'lakebase.branch.reset', key, { id, branchId, revision });
      await sweep(s, i, row, host); // the project row is already locked by authorized() above
      // Copy the parent to a new name database; the old branch only disappears after the copy worked and the record points to it.
      // If the copy fails, the old branch remains intact. If the old branch fails at the end, an orphaned database (the drop of the project is cleared
      // by the <physical>_b_ prefix) instead of losing the branch record.
      const fresh = `${row.physical}_b_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      if (!BRANCH_DB.test(fresh)) throw new Error('invalid physical name');
      // Old Inline Drop (IF EXISTS): If the commit fails after copying, the new one becomes orphaned and the old one remains in the record; repeat reset redo
      // everything and the above scan clears the orphan.
      try { await host.createBranch(row.physical, fresh, source.database); } catch (error) { throw pgRefusal(error, 409); }
      let updated: BranchRow;
      try {
        updated = (await s.query<BranchRow>("UPDATE dados.lakebase_branches SET database=$5, database_since=clock_timestamp(), origin=NULL, compute_state='ACTIVE', compute_changed_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4 RETURNING *", [s.tenantId, ws(i), id, branchId, fresh])).rows[0]!;
        await audit(s, i, 'lakebase.branch.reset', id, ctx, { branchId, name: branch.name });
        await finish();
      } catch (error) { await host.dropBranch(row.physical, fresh).catch(() => undefined); throw error; }
      await host.dropBranch(row.physical, branch.database).catch(() => undefined);
      return branchView(row, updated);
    },
    /** Branch compute Suspend/Start: ALLOW_CONNECTIONS from his database, like the project compute. */
    async setBranchCompute(s: TenantSession, i: ResolvedIdentity, id: string, branchId: string, state: 'ACTIVE' | 'SUSPENDED', revision: number, key: string, ctx: Ctx): Promise<LakebaseBranch> {
      const row = await authorized(s, i, id, 'write', ctx);
      ready(row);
      if (branchId === 'production') throw new Refusal(409, 'invalid_transition', [{ field: 'branch', reason: 'denied' }], { message: 'Use the project compute actions for the production branch.' });
      const branch = await activeBranch(s, i, row, branchId, 'changing its compute');
      expect(branch, revision);
      const finish = await once(s, i, `lakebase.branch.compute.${state}`, key, { id, branchId, state, revision });
      if (branch.compute_state === state) throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: state === 'ACTIVE' ? 'The compute is already active.' : 'The compute is already suspended.' });
      if (!options.host) throw notConfigured();
      try { await options.host.setConnections(branch.database, state === 'ACTIVE'); } catch (error) { throw pgRefusal(error); }
      const updated = (await s.query<BranchRow>('UPDATE dados.lakebase_branches SET compute_state=$5, compute_changed_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 AND branch_id=$4 RETURNING *', [s.tenantId, ws(i), id, branchId, state])).rows[0]!;
      await audit(s, i, state === 'ACTIVE' ? 'lakebase.branch.start' : 'lakebase.branch.suspend', id, ctx, { branchId, name: branch.name });
      await finish();
      return branchView(row, updated);
    },
    /** Liga/desliga Project API Data (Can manage, If-Match, Idempotency-Key). */
    async setDataApi(s: TenantSession, i: ResolvedIdentity, id: string, enabled: boolean, revision: number, key: string, ctx: Ctx): Promise<LakebaseProject> {
      const row = await authorized(s, i, id, 'write', ctx);
      expect(row, revision);
      ready(row);
      const finish = await once(s, i, `lakebase.data_api.${enabled ? 'enable' : 'disable'}`, key, { id, enabled, revision });
      if (row.data_api_enabled === enabled) throw new Refusal(409, 'invalid_transition', [{ field: 'dataApiEnabled', reason: 'denied' }], { message: enabled ? 'The Data API is already enabled.' : 'The Data API is already disabled.' });
      const updated = (await s.query<Row>('UPDATE dados.lakebase_projects SET data_api_enabled=$4, updated_at=clock_timestamp(), revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3 RETURNING *', [s.tenantId, ws(i), id, enabled])).rows[0]!;
      await audit(s, i, enabled ? 'lakebase.data_api.enable' : 'lakebase.data_api.disable', id, ctx, {});
      await finish();
      return view(s, i, updated);
    },
    /** Level of each person who already has a role in the Postgres project. Call before and after changing permissions (see reconcileAccess). */
    async accessLevels(s: TenantSession, i: ResolvedIdentity, id: string): Promise<Map<string, AccessLevel>> {
      const row = await load(s, i, id, true);
      return levelsOf(s, ws(i), row);
    },
    /** Repeal of truth in Postgres after changing permissions (including per group): whoever lost everything gets NOLOGIN, leaves the owner, loses
     * CONNECT/TEMPORARY and has sessions closed; whoever fell from Can manage to Can use comes out of the owner. Compares with `before` (accessLevels before
     * change). Only people's roles (identity_roles): never owner or Apps roles. Each role is moved under the project lock on the server. */
    async reconcileAccess(s: TenantSession, i: ResolvedIdentity, id: string, before: Map<string, AccessLevel>, ctx: Ctx): Promise<{ revoked: number; demoted: number }> {
      const host = options.host;
      const result = { revoked: 0, demoted: 0 };
      if (!host || !before.size) return result;
      const row = await load(s, i, id, true);
      const after = await this.accessLevels(s, i, id);
      for (const entry of row.identity_roles) {
        const was = before.get(entry.subjectId), now = after.get(entry.subjectId);
        if (!was || !now || rank[now] >= rank[was]) continue;
        try {
          if (now === 'none') { await host.revokeIdentityRole(row.physical, entry.role); result.revoked++; }
          else { await host.demoteIdentityRole(row.physical, entry.role); result.demoted++; }
        } catch (error) { throw pgRefusal(error); }
      }
      if (result.revoked || result.demoted) await audit(s, i, 'lakebase.access.reconcile', id, ctx, result);
      return result;
    },
    /** Data API (read, PostgREST style): Can use enough. Reading runs with the person's own role (SET LOCAL ROLE): Can use read only what you received by
     * GRANT and see the lines that RLS leaves; Can manage acts as an owner, equal to Connect. Connect and turn off only follow with Can
     * management. READ ONLY and byte roof; the audit does not take filters or values. */
    async dataApiRead(s: TenantSession, i: ResolvedIdentity, id: string, schema: string, table: string, query: Record<string, string | string[] | undefined>, ctx: Ctx): Promise<{ items: LakebaseDataApiRows; start: number; hasMore: boolean }> {
      if (!schema || !table || schema.includes('\u0000') || table.includes('\u0000')) throw new Refusal(400, 'invalid_schema');
      const row = await authorized(s, i, id, 'execute', ctx, false);
      ready(row);
      if (!row.data_api_enabled) throw new Refusal(409, 'invalid_transition', [{ field: 'dataApiEnabled', reason: 'denied' }], { message: 'The Data API is not enabled for this project. A user with Can manage must enable it.' });
      if (row.compute_state !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: 'The compute is suspended. Start it before using the Data API.' });
      const host = options.host;
      if (!host) throw notConfigured();
      let parsed: ReturnType<typeof parseDataApiQuery>;
      try { parsed = parseDataApiQuery(query); } catch (error) {
        if (error instanceof DataApiRefusal) throw new Refusal(error.status, error.status === 404 ? 'not_found' : 'invalid_schema', [], { message: error.message });
        throw error;
      }
      const name = identityRole(row.physical, s.tenantId, i.principal.subjectId);
      const manage = await can(s, i, row, 'write', ctx);
      let result: Awaited<ReturnType<LakebaseHost['dataApiRead']>>;
      try { result = await host.dataApiRead(row.physical, schema, table, parsed, { role: name, manage }); }
      catch (error) {
        if (error instanceof RowRefusal) throw new Refusal(error.status, error.status === 404 ? 'not_found' : error.status === 403 ? 'forbidden' : error.status === 409 ? 'invalid_transition' : 'invalid_schema', [], { message: error.message });
        throw pgRefusal(error);
      }
      // Registers the role created by reading (such as Connect), for the project shutdown and cleaning to know it.
      if (!manage && !row.identity_roles.some(r => r.role === name)) {
        const display = await workspacePrincipalEmail(s, ws(i), i.principal.subjectId) ?? i.principal.subjectId;
        await s.query('UPDATE dados.lakebase_projects SET identity_roles=identity_roles || $4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), id, JSON.stringify([{ subjectId: i.principal.subjectId, role: name, displayName: display }])]);
      }
      const hasMore = result.cut || result.rows.length > parsed.limit;
      const items = result.rows.slice(0, parsed.limit).map(values => Object.fromEntries(result.columns.map((c, n) => [c, values[n] ?? null])));
      await audit(s, i, 'lakebase.data_api.read', id, ctx, { schema, table, rows: items.length });
      return { items: assertValid<LakebaseDataApiRows>('LakebaseDataApiRows', items), start: parsed.offset, hasMore };
    },
    /** Connect: one hour token of the person's own role. With Can manage it already comes in acting like the owner; there is no shared password. */
    async credential(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, revision: number, key: string, ctx: Ctx): Promise<LakebaseCredential> {
      if (!isValid('LakebaseCredentialRequest', input)) throw new Refusal(400, 'invalid_schema');
      person(i);
      const row = await authorized(s, i, id, 'execute', ctx);
      expect(row, revision);
      ready(row);
      const where = await target(s, i, row, (input as { branch?: string }).branch);
      const host = options.host;
      if (!host) throw notConfigured();
      const finish = await once(s, i, 'lakebase.credential.oauth', key, { id, kind: 'oauth', revision, branch: where.branch });
      const base = { host: host.publicHost, port: host.publicPort, database: where.database, sslmode: host.sslmode };
      const name = identityRole(row.physical, s.tenantId, i.principal.subjectId);
      const display = await workspacePrincipalEmail(s, ws(i), i.principal.subjectId) ?? i.principal.subjectId;
      const manage = await can(s, i, row, 'write', ctx);
      const token = newSecret(), expiresAt = new Date(now().getTime() + TOKEN_TTL_MS);
      try { await host.issueToken(row.physical, name, display, manage, token, expiresAt, where.database); } catch (error) { throw pgRefusal(error); }
      if (!row.identity_roles.some(r => r.role === name)) await s.query('UPDATE dados.lakebase_projects SET identity_roles=identity_roles || $4::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, ws(i), id, JSON.stringify([{ subjectId: i.principal.subjectId, role: name, displayName: display }])]);
      const result: LakebaseCredential = { role: 'oauth', username: name, password: token, expiresAt: expiresAt.toISOString(), ...base };
      await audit(s, i, 'lakebase.credential.issue', id, ctx, { role: 'oauth', ...(where.branch ? { branch: where.branch } : {}) });
      await finish();
      return assertValid<LakebaseCredential>('LakebaseCredential', result);
    },
    /** SQL Editor: runs like owner role, on a connection that only API opens (host.asOwner). */
    async statements(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, revision: number, key: string, ctx: Ctx): Promise<LakebaseStatementResult> {
      if (!isValid('LakebaseStatementRequest', input)) throw new Refusal(400, 'invalid_schema');
      const sql = (input as { sql: string }).sql;
      const row = await authorized(s, i, id, 'write', ctx);
      expect(row, revision);
      ready(row);
      const where = await target(s, i, row, (input as { branch?: string }).branch);
      if (where.computeState !== 'ACTIVE') throw new Refusal(409, 'invalid_transition', [{ field: 'compute.state', reason: 'denied' }], { message: where.suspendedMessage('running queries') });
      const host = options.host;
      if (!host) throw notConfigured();
      const finish = await once(s, i, 'lakebase.sql', key, { id, sql: digest(sql), branch: where.branch });
      const started = Date.now();
      let results: Awaited<ReturnType<LakebaseHost['run']>>;
      try { results = await host.run(row.physical, sql, where.database); } catch (error) { throw pgRefusal(error); }
      if (!results.length) results = [{ command: 'EMPTY', rowCount: null, columns: [], rows: [], truncated: false }];
      await audit(s, i, 'lakebase.sql.execute', id, ctx, { statements: results.length, ...(where.branch ? { branch: where.branch } : {}) });
      await finish();
      return assertValid<LakebaseStatementResult>('LakebaseStatementResult', { results, durationMs: Date.now() - started });
    },
  };
}
/**
 * Access scan (DAT-325): Quit a group, lose admin, quit workspace or win a deadline changes access without going through the permissions screen. Here
 * the Postgres of each project of the tenant is compared to the access now, and what remains is cut, with the sessions open. By the state, not by event:
 * any new path that takes access already enters, and repeating does not change anything. Also closes the LOGIN of the old project owner (DAT-320).
 */
export async function sweepLakebaseAccess(s: TenantSession, host: LakebaseHost | null, policy: DecideOptions, ctx: Ctx, onError: (event: string) => void = event => console.warn(JSON.stringify({ source: 'lakebase-access', event }))): Promise<void> {
  if (!host) return;
  // The locked line prevents Connect from issuing a token between the reading of the level and the cutting. Project in use now remains for the next lap.
  const { rows } = await s.query<Pick<Row, 'project_id' | 'physical' | 'identity_roles'> & { workspace_id: string }>(`SELECT workspace_id, project_id, physical, identity_roles
    FROM dados.lakebase_projects WHERE tenant_id=$1 AND state='ready' ORDER BY workspace_id, project_id FOR NO KEY UPDATE SKIP LOCKED`, [s.tenantId]);
  for (const row of rows) {
    const levels = await levelsOf(s, row.workspace_id, row);
    const byRole = new Map([...levels].map(([subjectId, level]) => [identityRole(row.physical, s.tenantId, subjectId), level]));
    let result: Awaited<ReturnType<LakebaseHost['enforceAccess']>>;
    // A problem project does not leave others without scanning; the next round tries again.
    try { result = await host.enforceAccess(row.physical, byRole); } catch { onError('project_failed'); continue; }
    if (!result.revoked.length && !result.demoted.length) continue;
    const principal: Principal = { tenantId: s.tenantId, workspaceId: row.workspace_id, subjectId: 'svc-lakebase-access', subjectKind: 'service', groups: [], purpose: 'access', sessionExpiresAt: new Date(Date.now() + 600_000).toISOString() };
    await record(s, { principal, operation: 'lakebase.access.reconcile', resource: { kind: KIND, id: row.project_id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, row.workspace_id, policy.versionKey), requestId: ctx.requestId,
      payload: { revoked: result.revoked.length, demoted: result.demoted.length } });
  }
}
/** Use access (Can use = read + execute) to a project, for those who link the database to an App: the workspace administrator or the policy. Nonexistent project = null. */
export async function lakebaseProjectAccess(s: TenantSession, i: ResolvedIdentity, id: string, policy: DecideOptions, ctx: Ctx): Promise<((operation: string) => Promise<boolean>) | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
  const row = (await s.query<{ revision: number }>('SELECT revision FROM dados.lakebase_projects WHERE tenant_id=$1 AND workspace_id=$2 AND project_id=$3', [s.tenantId, i.principal.workspaceId, id])).rows[0];
  if (!row) return null;
  const admin = !!await workspaceAdminIdentity(s, i, i.principal.workspaceId);
  return async operation => admin || (await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: KIND, id, version: String(row.revision) }, operation, purpose: i.principal.purpose }, ctx, policy)).decision.allow;
}
export type LakebaseProjects = ReturnType<typeof createLakebaseProjects>;
