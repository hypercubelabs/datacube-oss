import type { DecideOptions } from '@datacube/policy';
import { createInvitationRegistration } from './invitation-registration.ts';
import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Database, TenantSession } from '@datacube/db';
import { defaultWorkspaceId, findMemberships } from '@datacube/identity';
import { NO_POLICY, record } from '@datacube/audit';
import type { IdentityService, VerifiedToken } from '@datacube/identity';
import type { DexAdmin, LocalPassword } from './dex-admin.ts';
import { localSubject } from './dex-admin.ts';
import { provisionFirstAdmin } from './first-admin.ts';
import { sameSecret } from './bootstrap-login.ts';
import { ensureWorkspaceHome } from '@datacube/catalog';

export const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export class AuthError extends Error {
  status: number;
  constructor(status: number, code: string) { super(code); this.status = status; }
}
export function emailOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(value)) throw new AuthError(400, 'invalid_request');
  return value.toLowerCase();
}
export function passwordOf(value: unknown): string {
  if (typeof value !== 'string' || value.length < 14 || Buffer.byteLength(value) > 72) throw new AuthError(400, 'invalid_request');
  return value;
}
type Account = { email: string; user_id: string; subject_id: string; pending_admin: boolean; provision_pending: boolean; migration_digest: string | null; recovery_hash: string | null; resetting: boolean };
const tenant = 'installation';

export function createBrowserStore(db: Database, dex: DexAdmin, identity: IdentityService, options: {policy?: DecideOptions} = {}) {
  const invitations = createInvitationRegistration(db,dex,options.policy);
  const tx = <T>(fn: (session: TenantSession) => Promise<T>) => db.withTenant(tenant, fn);
  const lock = async (s: TenantSession) => { await s.query("SELECT pg_advisory_xact_lock(hashtext('datacube-first-admin'))"); };
  async function hasAdmin(s: TenantSession) {
    return (await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='human' LIMIT 1", [tenant, defaultWorkspaceId])).rows.length > 0;
  }
  async function account(s: TenantSession, email: string) {
    return (await s.query<Account>('SELECT * FROM fundacao.local_accounts WHERE tenant_id=$1 AND email=$2 FOR UPDATE', [tenant, email])).rows[0];
  }
  return {
    /** Invitation pending linked to the browser (the registration is from the guest, not from the first administrator). */
    async invitation(browser: string) { return invitations.invitedEmail(browser); },
    async setupRequired(browser?: string) { if (browser && await invitations.required(browser)) return true; return tx(async s => !(await hasAdmin(s)) && !(await s.query('SELECT 1 FROM fundacao.local_accounts WHERE tenant_id=$1 AND pending_admin AND NOT provision_pending AND migration_digest IS NULL', [tenant])).rows.length); },
    async bind(ticketSource: { token: string; expiresAt: string } | (() => {token:string;expiresAt:string}), supplied: string, browser: string) {
      if (await invitations.bind(supplied,browser)) return;
      const ticket = typeof ticketSource === 'function' ? ticketSource() : ticketSource;
      if (!sameSecret(supplied, ticket.token) || !Number.isFinite(Date.parse(ticket.expiresAt)) || Date.parse(ticket.expiresAt) <= Date.now()) throw new AuthError(403, 'forbidden');
      await tx(async s => {
        await lock(s);
        if (await hasAdmin(s)) throw new AuthError(409, 'already_configured');
        const previous = (await s.query<{ browser_hash: string; ticket_hash: string; used_at: unknown }>('SELECT * FROM fundacao.local_setup WHERE tenant_id=$1', [tenant])).rows[0];
        if (previous?.used_at || (previous && previous.ticket_hash === digest(supplied) && previous.browser_hash !== digest(browser))) throw new AuthError(403, 'forbidden');
        await s.query(`INSERT INTO fundacao.local_setup (tenant_id,ticket_hash,browser_hash,expires_at) VALUES($1,$2,$3,$4)
          ON CONFLICT(tenant_id) DO UPDATE SET ticket_hash=$2,browser_hash=$3,expires_at=$4 WHERE local_setup.used_at IS NULL`, [tenant, digest(supplied), digest(browser), ticket.expiresAt]);
      });
    },
    async setup(email: string, password: string, browser: string) {
      if (await invitations.setup(email,password,browser)) return;
      // First persists ID/email of intention; the credentials are only in the engine, outside the PostgreSQL.
      await tx(async s => {
        await lock(s);
        if (await hasAdmin(s)) throw new AuthError(409, 'already_configured');
        const bound = await s.query('SELECT 1 FROM fundacao.local_setup WHERE tenant_id=$1 AND browser_hash=$2 AND expires_at>clock_timestamp() AND used_at IS NULL', [tenant, digest(browser)]);
        if (!bound.rows.length) throw new AuthError(403, 'forbidden');
        const existing = (await s.query<Account>('SELECT * FROM fundacao.local_accounts WHERE tenant_id=$1', [tenant])).rows[0];
        if (existing) {
          if (existing.email !== email || !existing.pending_admin || !existing.provision_pending) throw new AuthError(409, 'already_configured');
          return;
        }
        // Not to assume someone else's identity that already existed in the engine.
        if ((await dex.list()).length) throw new AuthError(409, 'already_configured');
        const userId = randomUUID();
        await s.query('INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES($1,$2,$3,$4,true,true)', [tenant, email, userId, localSubject(userId)]);
      });
      await tx(async s => {
        await lock(s);
        const a = await account(s, email);
        if (!a?.provision_pending || !a.pending_admin) throw new AuthError(409, 'already_configured');
        const found = (await dex.list()).find(p => p.email.toLowerCase() === email);
        if (found && found.userId !== a.user_id) throw new AuthError(409, 'already_configured');
        if (!found && !await dex.create({ email, username: email, userId: a.user_id, hash: Buffer.from(await bcrypt.hash(password, 12)) })) throw new AuthError(409, 'already_configured');
        const verified = (await dex.list()).find(p => p.email.toLowerCase() === email);
        if (!verified || verified.userId !== a.user_id || !await dex.verify(email, password)) throw new Error('setup verification failed');
        await s.query('UPDATE fundacao.local_accounts SET provision_pending=false WHERE tenant_id=$1 AND email=$2', [tenant, email]);
        await s.query('UPDATE fundacao.local_setup SET used_at=clock_timestamp() WHERE tenant_id=$1', [tenant]);
      });
    },
    /** After the intention is completed, the marketer never reapplies the previous credentials. */
    async migrate(passwords: LocalPassword[]) {
      // ListPasswords DOES NOT return hashes. An already existing account without its own intention is collision, never taken.
      await tx(async s => {
        await lock(s);
        const current = await dex.list();
        for (const p of passwords) {
          const email = emailOf(p.email), subject = localSubject(p.userId);
          const previous = await account(s, email);
          const found = current.find(candidate => candidate.email.toLowerCase() === email);
          if (previous) {
            if (previous.user_id !== p.userId || previous.subject_id !== subject || (found && found.userId !== p.userId) || (!previous.migration_digest && !found)) throw new Error('identity migration mismatch');
            if (previous.migration_digest && !sameSecret(previous.migration_digest, digest(p.hash.toString()))) throw new Error('identity migration hash mismatch');
            continue;
          }
          if (found) throw new Error('identity migration conflict');
          const memberships = await s.query<{ subject_id: string }>("SELECT subject_id FROM fundacao.memberships WHERE tenant_id=$1 AND subject_kind='human'", [tenant]);
          if (memberships.rows.length && !memberships.rows.some(row => row.subject_id === subject)) throw new Error('identity subject mismatch');
          await s.query('INSERT INTO fundacao.local_accounts(tenant_id,email,user_id,subject_id,pending_admin,migration_digest) VALUES($1,$2,$3,$4,$5,$6)', [tenant, email, p.userId, subject, !memberships.rows.length, digest(p.hash.toString())]);
        }
      });
      // Intent confirmed before RPC; falha/retry can only reconcile the identity created by it.
      await tx(async s => {
        await lock(s);
        for (const p of passwords) {
          const a = await account(s, emailOf(p.email));
          if (!a?.migration_digest) continue;
          if (!sameSecret(a.migration_digest, digest(p.hash.toString()))) throw new Error('identity migration digest mismatch');
          const found = (await dex.list()).find(candidate => candidate.email.toLowerCase() === a.email);
          if (found && found.userId !== a.user_id) throw new Error('identity migration conflict');
          if (!found && !await dex.create({ email: a.email, username: p.username, userId: a.user_id, hash: p.hash })) throw new Error('identity migration conflict');
          // Hash still pending is exclusive of this intention; recovery/login are blocked until commit.
          if (found) await dex.update(a.email, p.hash);
          const confirmed = (await dex.list()).find(candidate => candidate.email.toLowerCase() === a.email);
          if (!confirmed || confirmed.userId !== a.user_id) throw new Error('identity migration failed');
          await s.query('UPDATE fundacao.local_accounts SET migration_digest=NULL WHERE tenant_id=$1 AND email=$2', [tenant, a.email]);
        }
      });
    },
    /** Authenticated browser session: only id hash is in the database; it expires along with id_token. */
    async sessionSave(id: string, csrf: string, bearer: string, token: VerifiedToken, expires: number, workspaceId: string | null = null) {
      // active_workspace: Session choice (POST /auth/workspace); Periodic recording of validity cannot delete it.
      await tx(async s => { await s.query('INSERT INTO fundacao.browser_sessions (tenant_id, session_hash, csrf, bearer, token, expires_at, active_workspace) VALUES ($1,$2,$3,$4,$5,to_timestamp($6::double precision / 1000),$7) ON CONFLICT (tenant_id, session_hash) DO UPDATE SET csrf=excluded.csrf, bearer=excluded.bearer, token=excluded.token, expires_at=excluded.expires_at, active_workspace=coalesce(browser_sessions.active_workspace, excluded.active_workspace)', [tenant, digest(id), csrf, bearer, JSON.stringify(token), expires, workspaceId]); });
    },
    async sessionLoad(id: string) {
      return tx(async s => {
        await s.query('DELETE FROM fundacao.browser_sessions WHERE tenant_id=$1 AND expires_at <= now()', [tenant]);
        const r = (await s.query<{ csrf: string; bearer: string; token: VerifiedToken; expires: string; active_workspace: string | null }>('SELECT csrf, bearer, token, active_workspace, (extract(epoch from expires_at) * 1000)::bigint AS expires FROM fundacao.browser_sessions WHERE tenant_id=$1 AND session_hash=$2', [tenant, digest(id)])).rows[0];
        return r ? { csrf: r.csrf, bearer: r.bearer, token: r.token, expires: Number(r.expires), workspaceId: r.active_workspace } : undefined;
      });
    },
    async sessionDelete(id: string) { await tx(async s => { await s.query('DELETE FROM fundacao.browser_sessions WHERE tenant_id=$1 AND session_hash=$2', [tenant, digest(id)]); }); },
    async finishLogin(token: VerifiedToken, claims: { email?: unknown }) {
      await tx(async s => {
        await lock(s);
        const a = await account(s, emailOf(claims.email));
        if (!a || a.subject_id !== token.subject || a.resetting || a.provision_pending || a.migration_digest) throw new AuthError(403, 'forbidden');
        if (a.pending_admin) {
          await provisionFirstAdmin(s, token);
          await s.query('UPDATE fundacao.local_accounts SET pending_admin=false WHERE tenant_id=$1 AND email=$2', [tenant, a.email]);
        }
        // MFA: here is still the password step; the code comes after (/auth/mfa/verify) and only then does the session go in the API.
        await identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false, secondFactor: 'pending' });
        const actor = { principal: { tenantId: tenant, workspaceId: defaultWorkspaceId, subjectId: a.subject_id, subjectKind: 'human' as const, groups: [], purpose: 'login', sessionExpiresAt: new Date(token.expiresAt * 1000).toISOString() }, requestId: 'installation-login-home' };
        await ensureWorkspaceHome(s, defaultWorkspaceId, { subjectId: a.subject_id, email: a.email }, actor);
      });
    },
    async authorize(token: VerifiedToken) {
      return tx(async s => {
        await identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false });
        const a = (await s.query<Account>('SELECT * FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject])).rows[0];
        if (!a) throw new AuthError(401, 'unauthenticated');
        return a;
      });
    },
    /**
     * * Switch the active workspace of the session (POST /auth/workspace). The server decides: only goes with ATIVO membership of the person
     * in that workspace (which also needs to be active). Saves in the session and as "last used" of the person, and audits in the same transaction.
     * 404: the person has no membership in this workspace; 403: membership has been revoked or is not of person.
     */
    async switchWorkspace(token: VerifiedToken, sessionId: string, workspaceId: string) {
      // The refusal is also audited: the status returns from the transaction and the error goes up after the commit (or the trail would be undone).
      const refused = await tx(async s => {
        await identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false });
        const [found] = await findMemberships(s, token.subject, workspaceId);
        const workspace = found ? (await s.query<{ state: string }>('SELECT state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2', [tenant, workspaceId])).rows[0] : undefined;
        const principal = { tenantId: tenant, workspaceId: found?.workspaceId ?? defaultWorkspaceId, subjectId: token.subject, subjectKind: 'human' as const, groups: [], purpose: 'login', sessionExpiresAt: new Date(token.expiresAt * 1000).toISOString() };
        const audit = (decision: 'allowed' | 'denied') => record(s, { principal, operation: 'identity.workspace.switch', resource: { kind: 'workspace', id: workspaceId }, decision, policyVersion: NO_POLICY, requestId: 'browser-workspace-switch', payload: { workspaceId } });
        if (!found || !workspace) { await audit('denied'); return 404; }
        if (found.state !== 'active' || found.subjectKind !== 'human' || workspace.state !== 'active') { await audit('denied'); return 403; }
        const saved = await s.query('UPDATE fundacao.browser_sessions SET active_workspace=$3 WHERE tenant_id=$1 AND session_hash=$2', [tenant, digest(sessionId), workspaceId]);
        if (!saved.rowCount) throw new AuthError(401, 'unauthenticated');
        await s.query('UPDATE fundacao.local_accounts SET last_workspace=$3 WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject, workspaceId]);
        await audit('allowed');
        return 0;
      });
      if (refused) throw new AuthError(refused, refused === 404 ? 'not_found' : 'forbidden');
    },
    /** The session choice lost active membership: clears the session and audits the drop (uses the request transaction). */
    async dropWorkspace(s: TenantSession, sessionId: string, subjectId: string, from: string, to: string) {
      await s.query('UPDATE fundacao.browser_sessions SET active_workspace=NULL WHERE tenant_id=$1 AND session_hash=$2', [s.tenantId, digest(sessionId)]);
      const principal = { tenantId: s.tenantId, workspaceId: to, subjectId, subjectKind: 'human' as const, groups: [], purpose: 'login', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
      await record(s, { principal, operation: 'identity.workspace.session_fallback', resource: { kind: 'workspace', id: from }, decision: 'allowed', policyVersion: NO_POLICY, requestId: 'browser-workspace-fallback', payload: { from, to } });
    },
    async enroll(token: VerifiedToken, key: string, replace = false) {
      await tx(async s => {
        await identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false });
        if (replace && (token.authenticatedAt === null || token.authenticatedAt * 1000 < Date.now() - 120_000)) throw new AuthError(401, 'unauthenticated');
        const result = await s.query('UPDATE fundacao.local_accounts SET recovery_hash=$3 WHERE tenant_id=$1 AND subject_id=$2 AND (recovery_hash IS NULL OR $4) AND NOT resetting RETURNING email', [tenant, token.subject, digest(key), replace]);
        if (!result.rows.length) throw new AuthError(409, 'already_configured');
      });
    },
    async reset(email: string, key: string, password: string, nextKey: string) {
      // Commit lock before playing Dex: RPC/commit failure keeps sessions and Bearer refused.
      await tx(async s => {
        const a = await account(s, email);
        if (!a?.recovery_hash || a.provision_pending || a.migration_digest || !sameSecret(digest(key), a.recovery_hash)) throw new AuthError(403, 'forbidden');
        await s.query('UPDATE fundacao.local_accounts SET resetting=true,invalid_before=greatest(invalid_before,extract(epoch from clock_timestamp())::bigint) WHERE tenant_id=$1 AND email=$2', [tenant, email]);
      });
      await tx(async s => {
        const a = await account(s, email);
        if (!a?.resetting || !a.recovery_hash || !sameSecret(digest(key), a.recovery_hash)) throw new AuthError(403, 'forbidden');
        await dex.update(email, Buffer.from(await bcrypt.hash(password, 12)));
        await s.query('UPDATE fundacao.local_accounts SET recovery_hash=$3,resetting=false,invalid_before=greatest(invalid_before,extract(epoch from clock_timestamp())::bigint) WHERE tenant_id=$1 AND email=$2', [tenant, email, digest(nextKey)]);
      });
    },
  };
}
export type BrowserStore = ReturnType<typeof createBrowserStore>;
