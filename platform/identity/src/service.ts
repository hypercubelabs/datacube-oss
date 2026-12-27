// Two-phase API identity:
//   1. verify(): no database. Signature, issuer, audit, validity. Failure = 401 (or 503 if JWKS does not respond).
//   2. resolve(): within the request transaction (Ten token's withTenant). Repeal, membership, scope,
//      Caller type and delegation. Main is mounted here, on the server, from membership: nothing of the body,
//      headers or parameters chooses tenant, workspace, subject or roles.
import type { TenantSession } from '@datacube/db';
import { assertValid } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import { resolveConfig } from './config.ts';
import type { IdentityConfig, ResolvedIdentityConfig } from './config.ts';
import { AccessDenied, TokenRejected } from './errors.ts';
import { JwksCache, httpJwksFetcher } from './jwks.ts';
import type { JwksFetcher } from './jwks.ts';
import { findMemberships } from './memberships.ts';
import type { BrowserSessionContext } from './session-workspace.ts';
import type { Membership } from './memberships.ts';
import { isRevoked } from './revocation.ts';
import { createTokenVerifier } from './token.ts';
import type { VerifiedToken } from './token.ts';

export interface Requirement {
  /** Scope OAuth required (configurable by IdP; see IdentityConfig.scopes). */
  scope: 'read' | 'internal';
  /** `service`: The caller (token of the service itself or `act.sub`) needs to be a service account. */
  callerKind: 'any' | 'service';
  /** Accepts token with `act` (service acting on subject's behalf). */
  allowDelegation: boolean;
  /**
   * * DAT-248 (5a): By default the request holds the line of the workspace solved (FOR KEY SHARE) until the end of the transaction, for the deletion
   * of workspace to expect what is in progress. `none` is only for CONTA (`/v1/account/*`) routes: they do not record content in active
   * workspace and take the `workspace-create` advisor; with KEY SHARE they would form cycle with the exclusion (deadlock).
   */
  workspaceLock?: 'row' | 'none';
  /**
   * * Local account with active MFA: by default only worth the token that has passed the second factor. `pending` is only the local login (BFF),
   * between the password and the code; `credential` is the API token (dcpat), created by a session that has already passed the code, as in the
   * reference. No HTTP route chooses this.
   */
  secondFactor?: 'pending' | 'credential';
}

export interface ResolvedIdentity {
  principal: Principal;
  /** Service that acts on behalf of the subject, when there is delegation; effective permission is intersection. */
  delegate: { subjectId: string; groups: string[] } | null;
  token: Pick<VerifiedToken, 'jti' | 'sid' | 'fingerprint' | 'expiresAt'>;
}

export interface ResolveOptions {
  /**
   * * Browser session (BFF). Your choice of workspace loses to the token's clan and never extends the range; without active membership in it, it is
   * ignored (falls into the default rule and warns `onDropped`). The "last used" only goes here: Bearer and API token do not see it.
   */
  browserSession?: BrowserSessionContext;
}

export interface IdentityService {
  readonly config: ResolvedIdentityConfig;
  verify(authorization: string | undefined): Promise<VerifiedToken>;
  /** Tenant in which the request must run: token's clay or installation pattern; null if none. */
  tenantFor(token: VerifiedToken): string | null;
  resolve(session: TenantSession, token: VerifiedToken, requirement: Requirement, options?: ResolveOptions): Promise<ResolvedIdentity>;
  readonly jwks: JwksCache;
}

export interface IdentityServiceOptions {
  config: IdentityConfig;
  /** Swap the HTTP search for JWKS (tests). */
  fetcher?: JwksFetcher;
  now?: () => Date;
}

export function createIdentityService(options: IdentityServiceOptions): IdentityService {
  const config = resolveConfig(options.config);
  const now = options.now ?? (() => new Date());
  const fetcher = options.fetcher ?? httpJwksFetcher({ timeoutMs: config.jwks.timeoutMs, maxBytes: config.jwks.maxBytes });
  const jwks = new JwksCache({
    uri: config.jwksUri,
    fetcher,
    now: () => now().getTime(),
    defaultTtlSeconds: config.jwks.defaultTtlSeconds,
    minTtlSeconds: config.jwks.minTtlSeconds,
    maxTtlSeconds: config.jwks.maxTtlSeconds,
    refreshCooldownSeconds: config.jwks.refreshCooldownSeconds,
    failureBackoffSeconds: config.jwks.failureBackoffSeconds,
  }, config.algorithms);
  const verifier = createTokenVerifier(config, jwks, now);

  const tenantFor = (token: VerifiedToken): string | null => token.tenantId ?? config.defaultTenantId;

  /** Membership active in the workspace request (clain or session): without it, refused. */
  async function membershipOf(session: TenantSession, subjectId: string, workspaceId: string): Promise<Membership> {
    const [found] = await findMemberships(session, subjectId, workspaceId);
    if (!found || found.state !== 'active') throw new AccessDenied('membership');
    return found;
  }

  /**
   * * Without explicit request (clain or session), the server chooses between the person's ATIVOS memberships in this order:
   * the last used; the only membership; the installation pattern; for the (human) person with multiple and without the default, the first by name.
   * Service account never guess: no pattern and with more than one membership, refuses.
   */
  async function defaultMembership(session: TenantSession, subjectId: string, lastUsed: string | null): Promise<Membership> {
    const active = (await findMemberships(session, subjectId)).filter(row => row.state === 'active');
    const last = lastUsed === null ? undefined : active.find(row => row.workspaceId === lastUsed);
    if (last) return last;
    if (active.length === 1) return active[0]!;
    const standard = config.defaultWorkspaceId === null ? undefined : active.find(row => row.workspaceId === config.defaultWorkspaceId);
    if (standard) return standard;
    if (active.length > 1 && active.every(row => row.subjectKind === 'human')) {
      const names = await session.query<{ workspace_id: string; name: string }>(
        'SELECT workspace_id, name FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id = ANY($2::text[])', [session.tenantId, active.map(row => row.workspaceId)]);
      const nameOf = new Map(names.rows.map(row => [row.workspace_id, row.name]));
      const ordered = [...active].sort((a, b) => (nameOf.get(a.workspaceId) ?? a.workspaceId).localeCompare(nameOf.get(b.workspaceId) ?? b.workspaceId, 'en') || a.workspaceId.localeCompare(b.workspaceId, 'en'));
      return ordered[0]!;
    }
    throw new AccessDenied('membership');
  }

  /**
   * * Workspace log line stuck (FOR KEY SHARE) and active. No line in the record: or the installation never registered this
   * workspace (without backfill; test bases) and active membership decides, or it just got deleted and membership no longer exists.
   */
  async function registeredActive(session: TenantSession, subjectId: string, workspaceId: string): Promise<boolean> {
    const row = (await session.query<{ state: string }>("SELECT state FROM fundacao.workspaces WHERE tenant_id=$1 AND workspace_id=$2 FOR KEY SHARE", [session.tenantId, workspaceId])).rows[0];
    if (row) return row.state === 'active';
    const [again] = await findMemberships(session, subjectId, workspaceId);
    return !!again && again.state === 'active';
  }

  async function resolve(session: TenantSession, token: VerifiedToken, requirement: Requirement, options: ResolveOptions = {}): Promise<ResolvedIdentity> {
    // It confirms that the session is the one of the tenant that the token asks: who opened the wrong context never reads another tenant.
    if (tenantFor(token) !== session.tenantId) throw new AccessDenied('tenant');
    // DAT-55: Password exchange revokes all local tokens, including Bearer out of the browser.
    // Conference on the same transaction of the operation/RLS, before resolving membership.
    // DAT-272 (SET-06): local account with active MFA only goes with token that passed the second factor (fingerprint recorded by login).
    const local = await session.query<{ invalid_before: string; resetting: boolean; provision_pending: boolean; migration_digest: string | null; last_workspace: string | null; mfa_missing: boolean }>(
      `SELECT a.invalid_before, a.resetting, a.provision_pending, a.migration_digest, a.last_workspace,
              EXISTS (SELECT 1 FROM fundacao.local_mfa m WHERE m.tenant_id=a.tenant_id AND m.subject_id=a.subject_id AND m.state='active')
              AND NOT EXISTS (SELECT 1 FROM fundacao.mfa_verified_tokens v WHERE v.tenant_id=a.tenant_id AND v.fingerprint=$3 AND v.subject_id=a.subject_id) AS mfa_missing
         FROM fundacao.local_accounts a WHERE a.tenant_id=$1 AND a.subject_id=$2`,
      [session.tenantId, token.subject, token.fingerprint],
    );
    if (local.rows.some(row => row.resetting || row.provision_pending || row.migration_digest || token.issuedAt === null || token.authenticatedAt === null || token.issuedAt <= Number(row.invalid_before) || token.authenticatedAt <= Number(row.invalid_before))) throw new TokenRejected('revoked');
    if (local.rows.some(row => row.mfa_missing) && requirement.secondFactor === undefined) throw new TokenRejected('mfa_required');
    // 401 first: token or session revoked are not valid, whatever membership.
    if (await isRevoked(session, token)) throw new TokenRejected('revoked');
    const needed = config.scopes[requirement.scope];
    if (needed !== null && !token.scopes.includes(needed)) throw new AccessDenied('scope');
    if (token.actor !== null && !requirement.allowDelegation) throw new AccessDenied('delegation');
    // Explicit request: token's clan commands, then the browser session choice. Both require active membership.
    // Claim: Refuses with 403 without membership. Session choice: No active membership, the person does not get stuck; falls under the default rule.
    const chosen = options.browserSession?.workspaceId ?? null;
    const lastUsed = options.browserSession ? local.rows[0]?.last_workspace ?? null : null;
    let subject: Membership;
    if (token.workspaceId !== null) subject = await membershipOf(session, token.subject, token.workspaceId);
    else if (chosen !== null) {
      const [found] = await findMemberships(session, token.subject, chosen);
      if (found && found.state === 'active') subject = found;
      else {
        subject = await defaultMembership(session, token.subject, lastUsed);
        await options.browserSession!.onDropped?.(session, chosen, subject.workspaceId, token.subject);
      }
    } else subject = await defaultMembership(session, token.subject, lastUsed);
    // DAT-248 (5a): All identity request holds the line of the workspace solved (FOR KEY SHARE) until the end of the transaction. The
    // deletion of workspace starts with FOR UPDATE on this line: waits for the requests to be completed and the new ones wait for the
    // delete end, when no longer find the workspace (membership deleted). KEY SHARE does not fight with rename or activate (change
    // columns that are not key). Workers and routines without identity do not pass through here: they only record in workspace with content
    // (job, run), and workspace with content is not exclusive.
    if (requirement.workspaceLock !== 'none' && !(await registeredActive(session, token.subject, subject.workspaceId))) {
      if (chosen !== null && token.workspaceId === null && subject.workspaceId === chosen) {
        subject = await defaultMembership(session, token.subject, lastUsed);
        await options.browserSession!.onDropped?.(session, chosen, subject.workspaceId, token.subject);
        if (!(await registeredActive(session, token.subject, subject.workspaceId))) throw new AccessDenied('membership');
      } else throw new AccessDenied('membership');
    }
    let delegate: ResolvedIdentity['delegate'] = null;
    let caller = subject;
    if (token.actor !== null) {
      // The service acts on behalf of the subject in the same tenant and workspace; it needs to be active service account.
      caller = await membershipOf(session, token.actor, subject.workspaceId);
      if (caller.subjectKind !== 'service') throw new AccessDenied('caller_kind');
      delegate = { subjectId: caller.subjectId, groups: caller.groups };
    }
    if (requirement.callerKind === 'service' && caller.subjectKind !== 'service') throw new AccessDenied('caller_kind');
    const principal: Principal = {
      tenantId: session.tenantId,
      workspaceId: subject.workspaceId,
      subjectId: subject.subjectId,
      subjectKind: subject.subjectKind,
      ...(delegate ? { delegatedSubjectId: delegate.subjectId } : {}),
      groups: subject.groups,
      purpose: subject.subjectKind === 'service' ? config.purposes.service : config.purposes.human,
      sessionExpiresAt: new Date(token.expiresAt * 1000).toISOString(),
    };
    const valid = assertValid<Principal>('Principal', principal);
    // DAT-248 / ADR-28: From here the database only shows and only accepts workspace-local lines of the identity workspace (RLS
    // workspace_isolation). Single point of the request; workers and identityless routines do not pass through here and see the entire tenant.
    await session.query("SELECT set_config('app.workspace_id', $1, true)", [valid.workspaceId]);
    return {
      principal: valid,
      delegate,
      token: { jti: token.jti, sid: token.sid, fingerprint: token.fingerprint, expiresAt: token.expiresAt },
    };
  }

  return { config, verify: verifier.verify, tenantFor, resolve, jwks };
}
