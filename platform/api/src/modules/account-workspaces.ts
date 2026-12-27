// Account Workspaces (DAT-248, ADR-28, 3c slice): List, create, rename and assign administrator. Only the human Account admin session
// (fundacao.installation_admins); API token and delegation receive 403. The list returns only metadata from the registry, never workspace content.
// RLS by workspace (3b) hides the local objects from other workspaces; writing in new workspace requires explicit output of the
// account (withAccountScope), used only here, within the request transaction and after administrator checking.
import { randomBytes } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { AccountWorkspace, AccountWorkspaceAdmin, Principal } from '@datacube/contracts-ts';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { withAccountScope, withWorkspaceScope } from '@datacube/db';
import type { TenantSession } from '@datacube/db';
import { defaultWorkspaceId, findMemberships, getWorkspace, grantMembership, identityWorkspaceLock, listWorkspaces } from '@datacube/identity';
import type { WorkspaceRecord } from '@datacube/identity';
import { bootstrapWorkspace, provisionWorkspace } from '@datacube/installation';
import { hasInstallationAdminRole } from '@datacube/settings';
import { findWorkspaceContent, notEmpty, purgeSeededWorkspace } from './account-workspace-purge.ts';

export const maxWorkspacesPerAccount = 50;
const slugMax = 60; // 'ws-' + 60 = 63

async function guard(s: TenantSession, actor: Principal): Promise<void> {
  if (actor.subjectKind !== 'human' || actor.delegatedSubjectId) throw new Refusal(403, 'forbidden');
  if (!(await hasInstallationAdminRole(s, actor))) throw new Refusal(403, 'forbidden', [], { message: 'Only an account admin can manage workspaces.' });
}
const clean = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : '';
  if (value.length < 1 || value.length > 200) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'invalid' }]);
  return value;
};
const taken = () => new Refusal(409, 'invalid_transition', [{ field: 'name', reason: 'conflict' }], { message: 'A workspace with this name already exists.' });
const view = (r: WorkspaceRecord, member: boolean): AccountWorkspace => ({ workspaceId: r.workspaceId, name: r.name, state: r.state, revision: r.revision, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, member });
async function memberOf(s: TenantSession, actor: Principal): Promise<Set<string>> {
  return new Set((await findMemberships(s, actor.subjectId)).filter(m => m.state === 'active').map(m => m.workspaceId));
}
/** `ws-<slug>`: Small, no accent, 3 to 63 characters. */
export function workspaceSlug(name: string): string {
  const slug = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, slugMax).replace(/-+$/g, '');
  return 'ws-' + (slug || 'workspace');
}

export async function listAccountWorkspaces(s: TenantSession, actor: Principal): Promise<{ items: AccountWorkspace[] }> {
  await guard(s, actor);
  const member = await memberOf(s, actor);
  return { items: (await listWorkspaces(s)).map(r => view(r, member.has(r.workspaceId))) };
}

export async function readAccountWorkspace(s: TenantSession, actor: Principal, id: string): Promise<AccountWorkspace> {
  await guard(s, actor);
  const row = await getWorkspace(s, id);
  if (!row) throw new Refusal(404, 'not_found');
  return view(row, (await memberOf(s, actor)).has(id));
}

/** Creates and provides workspace in the request transaction. No administrator: who creates only enters atribuindo-se (assignWorkspaceAdmin). */
export async function createAccountWorkspace(s: TenantSession, actor: Principal, requestId: string, input: { name: unknown }, idempotencyKey: string): Promise<AccountWorkspace> {
  await guard(s, actor);
  const name = clean(input.name);
  const operation = 'account.workspace.create', payload = digest({ name });
  const replay = await beginIdempotent<AccountWorkspace>(s, actor.subjectId, operation, idempotencyKey, payload);
  if (replay.replay) return replay.replay;
  const created = await withAccountScope(s, async () => {
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`workspace-create:${s.tenantId}`]);
    const existing = (await s.query<{ workspace_id: string; name: string }>('SELECT workspace_id, name FROM fundacao.workspaces WHERE tenant_id=$1', [s.tenantId])).rows;
    if (existing.some(r => r.name.toLowerCase() === name.toLowerCase())) throw taken();
    if (existing.length >= maxWorkspacesPerAccount) throw new Refusal(422, 'quota_exceeded', [{ field: 'workspaces', reason: 'conflict' }], { message: `An account can have at most ${maxWorkspacesPerAccount} workspaces.` });
    const used = new Set(existing.map(r => r.workspace_id));
    let workspaceId = workspaceSlug(name);
    while (used.has(workspaceId)) workspaceId = workspaceSlug(name).slice(0, 63 - 5) + '-' + randomBytes(2).toString('hex');
    await provisionWorkspace(s, { workspaceId, name, createdBy: actor.subjectId });
    await record(s, { principal: actor, operation: 'account.workspace.create', resource: { kind: 'workspace', id: workspaceId }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { workspaceId, name } });
    return (await getWorkspace(s, workspaceId))!;
  });
  const next = view(created, false);
  await finishIdempotent(s, actor.subjectId, operation, idempotencyKey, payload, next);
  return next;
}

/** Rename (registration and workspace_settings). Old revision: 409, like the features of the account. */
export async function renameAccountWorkspace(s: TenantSession, actor: Principal, requestId: string, id: string, input: { name: unknown }, expected: number, idempotencyKey: string): Promise<AccountWorkspace> {
  await guard(s, actor);
  const name = clean(input.name);
  const operation = 'account.workspace.rename', payload = digest({ id, name, expected });
  const replay = await beginIdempotent<AccountWorkspace>(s, actor.subjectId, operation, idempotencyKey, payload);
  if (replay.replay) return replay.replay;
  const updated = await withAccountScope(s, async () => {
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`workspace-create:${s.tenantId}`]);
    const before = (await s.query<{ revision: number; state: string }>('SELECT revision, state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 FOR UPDATE', [s.tenantId, id])).rows[0];
    if (!before) throw new Refusal(404, 'not_found');
    if (before.revision !== expected) throw new Refusal(409, 'revision_conflict');
    if (before.state !== 'active') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'conflict' }]);
    if ((await s.query('SELECT 1 FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id<>$2 AND lower(name)=lower($3)', [s.tenantId, id, name])).rowCount) throw taken();
    await s.query('UPDATE fundacao.workspaces SET name=$3, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, id, name]);
    await s.query('UPDATE fundacao.workspace_settings SET name=$3, revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, id, name]);
    await record(s, { principal: actor, operation: 'account.workspace.rename', resource: { kind: 'workspace', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { workspaceId: id, name, revision: expected + 1 } });
    return (await getWorkspace(s, id))!;
  });
  const next = view(updated, (await memberOf(s, actor)).has(id));
  await finishIdempotent(s, actor.subjectId, operation, idempotencyKey, payload, next);
  return next;
}

/** Assigns the workspace administrator: membership `admin` and `users` group (and Home, if the person has local account). Atribuir-se is allowed and audited. */
export async function assignWorkspaceAdmin(s: TenantSession, actor: Principal, requestId: string, id: string, subjectId: string, idempotencyKey: string): Promise<AccountWorkspaceAdmin> {
  await guard(s, actor);
  const operation = 'account.workspace.assign_admin', payload = digest({ id, subjectId });
  const replay = await beginIdempotent<AccountWorkspaceAdmin>(s, actor.subjectId, operation, idempotencyKey, payload);
  if (replay.replay) return replay.replay;
  const result = await withAccountScope(s, async () => {
    // Lock order (ADR-28): 1) the ALVO workspace line in FOR KEY SHARE (the concurrent exclusion, which holds it in FOR UPDATE, waits for this
    // PUT to end; and this PUT waits for the deletion to end and then does not find the workspace); 2) datacube-first-admin; 3) the lock of
    // membership within grantMembership/bootstrapWorkspace. It is the order of bootstrap: without this, PUT and the first login of
    // an administrator could wait for each other (deadlock). PUT never asks for workspace-create.
    if (!(await s.query('SELECT 1 FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 FOR KEY SHARE', [s.tenantId, id])).rowCount) throw new Refusal(404, 'not_found');
    await s.query("SELECT pg_advisory_xact_lock(hashtext('datacube-first-admin'))");
    const ws = await getWorkspace(s, id);
    if (!ws) throw new Refusal(404, 'not_found');
    if (ws.state !== 'active') throw new Refusal(409, 'invalid_transition', [{ field: 'state', reason: 'conflict' }]);
    // Only becomes administrator who is active person of the account: membership ATIVO in some workspace, or local account active without
    // membership yet. Repealed on all and main service are refused.
    const known = await findMemberships(s, subjectId);
    if (known.some(m => m.subjectKind !== 'human')) throw new Refusal(422, 'invalid_schema', [{ field: 'subjectId', reason: 'invalid' }]);
    const active = known.some(m => m.state === 'active') || (!known.length && (await s.query('SELECT 1 FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2 AND NOT provision_pending AND NOT resetting AND migration_digest IS NULL', [s.tenantId, subjectId])).rowCount);
    if (!active) throw new Refusal(404, 'not_found', [{ field: 'subjectId', reason: 'invalid' }]);
    const current = (await findMemberships(s, subjectId, id))[0];
    if (current && current.subjectKind !== 'human') throw new Refusal(422, 'invalid_schema', [{ field: 'subjectId', reason: 'invalid' }]);
    const context = { actor, requestId };
    const granted = await grantMembership(s, context, { workspaceId: id, subjectId, subjectKind: 'human', groups: [...(current?.state === 'active' ? current.groups : []), 'admin'] });
    await bootstrapWorkspace(s, id);
    await record(s, { principal: actor, operation: 'account.workspace.assign_admin', resource: { kind: 'workspace', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { workspaceId: id, subjectId, self: subjectId === actor.subjectId } });
    return { workspaceId: id, subjectId, groups: granted.groups, revision: granted.revision };
  });
  await finishIdempotent(s, actor.subjectId, operation, idempotencyKey, payload, result);
  return result;
}

/**
 * * Excludes a workspace VAZIO (slice 5a): only what provisioning and allocation of administrators have created (account-workspace-purge.ts).
 * A transaction, lock `workspace-create:<conta>`, session attached to the target workspace (RLS by workspace and app.identity_workspace)
 * for scanning and purging. The account audit is left; `last_workspace` of whom pointed to it is clean; sessions with it active fall
 * into the pattern by rule #776. Same name and even id can be recreated later.
 */
export async function deleteAccountWorkspace(s: TenantSession, actor: Principal, requestId: string, id: string, expected: number, idempotencyKey: string): Promise<void> {
  await guard(s, actor);
  const operation = 'account.workspace.delete', payload = digest({ id, expected });
  const replay = await beginIdempotent<{ workspaceId: string }>(s, actor.subjectId, operation, idempotencyKey, payload);
  if (replay.replay) return;
  const name = await withWorkspaceScope(s, id, async () => {
    // Lock order (ADR-28): 1) Advisor workspace-create; 2) Workspace line in FOR UPDATE (expects the requests with identity in
    // it, which hold it in FOR KEY SHARE); 3) Workspace identity lock. No KEY SHARE of the active session workspace (account path).
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`workspace-create:${s.tenantId}`]);
    const before = (await s.query<{ revision: number; name: string }>('SELECT revision, name FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 FOR UPDATE', [s.tenantId, id])).rows[0];
    if (!before) throw new Refusal(404, 'not_found');
    if (before.revision !== expected) throw new Refusal(409, 'revision_conflict');
    if (id === defaultWorkspaceId) throw new Refusal(409, 'workspace_default', [{ field: 'workspaceId', reason: 'conflict' }], { message: 'The default workspace cannot be deleted.' });
    if (!(await s.query("SELECT 1 FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id<>$2 AND state='active' LIMIT 1", [s.tenantId, id])).rowCount) throw new Refusal(409, 'workspace_last', [{ field: 'workspaceId', reason: 'conflict' }], { message: 'The last active workspace of the account cannot be deleted.' });
    await identityWorkspaceLock(s, id);
    const content = await findWorkspaceContent(s, id);
    if (content.length) throw notEmpty(content);
    await purgeSeededWorkspace(s, id);
    return before.name;
  });
  await s.query('UPDATE fundacao.local_accounts SET last_workspace=NULL WHERE tenant_id=$1 AND last_workspace=$2', [s.tenantId, id]);
  await record(s, { principal: actor, operation, resource: { kind: 'workspace', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: { workspaceId: id, name, revision: expected } });
  await finishIdempotent(s, actor.subjectId, operation, idempotencyKey, payload, { workspaceId: id });
}
