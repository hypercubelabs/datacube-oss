// Single bootstrap token: the installer emits a 256-bit secret; the first administrator presents it
// once to become a workspace member. Only hash SHA-256 is saved; single use and validity are conferred on
// the rescue UPDATE itself (atomic: two simultaneous rescues do not pass both).
import { createHash, randomBytes } from 'node:crypto';
import type { Database, TenantSession } from '@datacube/db';
import { idPattern } from '@datacube/db';
import { NO_POLICY, record } from '@datacube/audit';
import type { Principal } from '@datacube/contracts-ts';
import { BootstrapRefused } from './errors.ts';
import { ensureMembershipGroups } from './memberships.ts';
import { identityWorkspaceLock } from './management.ts';
import type { AdminContext, Membership } from './memberships.ts';

const prefix = 'dcbt1';
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
export const bootstrapMinTtlSeconds = 60;
export const bootstrapMaxTtlSeconds = 86_400;

const hashOf = (secret: string): string => `sha256:${createHash('sha256').update(secret).digest('hex')}`;

export interface IssueBootstrapInput {
  workspaceId: string;
  /** Roles given to the first administrator. Default: admin. */
  groups?: string[];
  /** Validity in seconds (60 to 86400). Standard 3600. */
  ttlSeconds?: number;
}

export interface IssuedBootstrapToken {
  /** The secret in the clear: shown once to the operator, never recorded. */
  token: string;
  tokenId: string;
  expiresAt: Date;
}

/** Send the token. Format: dcbt1.<tenant>.<base secret64url 256-bit>; the tenant goes together to open the context. */
export async function issueBootstrapToken(session: TenantSession, context: AdminContext, input: IssueBootstrapInput): Promise<IssuedBootstrapToken> {
  const ttl = input.ttlSeconds ?? 3600;
  if (!Number.isInteger(ttl) || ttl < bootstrapMinTtlSeconds || ttl > bootstrapMaxTtlSeconds) throw new RangeError('ttlSeconds out of 60..86400');
  const groups = input.groups ?? ['admin'];
  if (groups.length === 0 || groups.some(group => !idPattern.test(group))) throw new RangeError('groups outside the identifier pattern');
  const secret = randomBytes(32).toString('base64url');
  const { rows } = await session.query<{ token_id: string; expires_at: Date }>(
    `INSERT INTO fundacao.bootstrap_tokens (tenant_id, token_hash, workspace_id, groups, expires_at)
     VALUES ($1, $2, $3, $4, clock_timestamp() + make_interval(secs => $5))
     RETURNING token_id, expires_at`,
    [session.tenantId, hashOf(secret), input.workspaceId, groups, ttl],
  );
  const row = rows[0]!;
  await record(session, {
    principal: context.actor,
    operation: 'identity.bootstrap.issue',
    resource: { kind: 'bootstrap-token', id: row.token_id },
    decision: 'allowed',
    policyVersion: NO_POLICY,
    requestId: context.requestId,
    payload: { workspaceId: input.workspaceId, groups, ttlSeconds: ttl },
  });
  return { token: `${prefix}.${session.tenantId}.${secret}`, tokenId: row.token_id, expiresAt: row.expires_at };
}

export function parseBootstrapToken(token: unknown): { tenantId: string; secret: string } | null {
  if (typeof token !== 'string' || token.length > 256 || !token.startsWith(`${prefix}.`)) return null;
  const rest = token.slice(prefix.length + 1);
  const cut = rest.lastIndexOf('.');
  if (cut < 1) return null;
  const tenantId = rest.slice(0, cut);
  const secret = rest.slice(cut + 1);
  return idPattern.test(tenantId) && secretPattern.test(secret) ? { tenantId, secret } : null;
}

export interface RedeemInput {
  token: string;
  /** Subject OIDC already authenticated that becomes member (the caller validates the token OIDC before). */
  subjectId: string;
  requestId: string;
}

/**
 * * Rescue the token: creates human membership with the roles of the token and consumes the token in the same transaction.
 * Any reason for refusal (format, unknown, used, defeated, already existing membership) turns BootstrapRefused without
 * differentiating; In this case nothing changes, including the token continues as it was.
 */
export async function redeemBootstrapToken(db: Database, input: RedeemInput): Promise<Membership> {
  const parsed = parseBootstrapToken(input.token);
  if (!parsed || !idPattern.test(input.subjectId)) throw new BootstrapRefused();
  return db.withTenant(parsed.tenantId, async session => {
    const { rows } = await session.query<{ workspace_id: string; groups: string[]; token_id: string }>(
      `UPDATE fundacao.bootstrap_tokens SET used_at = clock_timestamp(), used_by = $3
        WHERE tenant_id = $1 AND token_hash = $2 AND used_at IS NULL AND expires_at > clock_timestamp()
        RETURNING workspace_id, groups, token_id`,
      [session.tenantId, hashOf(parsed.secret), input.subjectId],
    );
    const token = rows[0];
    if (!token) throw new BootstrapRefused();
    token.groups=[...new Set([...token.groups,'users'])].sort();
    await identityWorkspaceLock(session,token.workspace_id);
    await ensureMembershipGroups(session,token.workspace_id,token.groups,input.subjectId);
    const inserted = await session.query<{ revision: number }>(
      `INSERT INTO fundacao.memberships (tenant_id, workspace_id, subject_id, subject_kind, groups)
       VALUES ($1, $2, $3, 'human', $4) ON CONFLICT (tenant_id, workspace_id, subject_id) DO NOTHING RETURNING revision`,
      [session.tenantId, token.workspace_id, input.subjectId, token.groups],
    );
    // Existing membership: Denial and undoes consumption (except reverses the entire transaction).
    if (inserted.rows.length === 0) throw new BootstrapRefused();
    const principal: Principal = {
      tenantId: session.tenantId,
      workspaceId: token.workspace_id,
      subjectId: input.subjectId,
      subjectKind: 'human',
      groups: token.groups,
      purpose: 'bootstrap',
      sessionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    await record(session, {
      principal,
      operation: 'identity.bootstrap.redeem',
      resource: { kind: 'bootstrap-token', id: token.token_id },
      decision: 'allowed',
      policyVersion: NO_POLICY,
      requestId: input.requestId,
      payload: { workspaceId: token.workspace_id, groups: token.groups },
    });
    return {
      tenantId: session.tenantId,
      workspaceId: token.workspace_id,
      subjectId: input.subjectId,
      subjectKind: 'human' as const,
      groups: token.groups,
      state: 'active' as const,
      revision: inserted.rows[0]!.revision,
    };
  }, { subject: input.subjectId });
}
