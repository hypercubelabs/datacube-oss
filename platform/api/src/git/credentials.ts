// Git credentials per person (DAT-248, WSP-01; Settings › Linked accounts, as in reference): provider, user or e-mail and token.
// The token goes into the Datacube vault (fundacao.secrets, id "git.<credential>", AES-256-GCM with the installation key) and never returns:
// either in the answer, in the audit, or in the receipt of idempotence (which holds only one HMAC of the token, with key of the installation).
// Only the person himself (human meeting, without delegation) lists, exchanges, erases and uses his own credentials; from another person is 404.
import { createHmac, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { GitCredential, GitCredentialRequest, GitCredentialUpdateRequest, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { currentPolicyVersion } from '@datacube/policy';
import type { GitVault } from '@datacube/secrets';
import type { GitAuth } from './transport.ts';

interface Row { credential_id: string; subject_id: string; provider: GitCredential['provider']; username: string; secret_ref: SecretRef; is_default: boolean; revision: number; created_at: Date; updated_at: Date }
type Ctx = { requestId: string };
const MAX_PER_PERSON = 10;
const view = (r: Row): GitCredential => assertValid<GitCredential>('GitCredential', { id: r.credential_id, provider: r.provider, username: r.username, isDefault: r.is_default, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision });
const vaultClosed = () => new Refusal(503, 'dependency_unavailable', [], { message: 'The secrets vault of this installation is closed: the operator must set DATACUBE_SECRET_KEY to store Git credentials.' });
const notFound = () => new Refusal(404, 'not_found');

export interface GitCredentialsOptions { vault: GitVault | null; policy: { versionKey: Uint8Array } }
export type GitCredentialsService = ReturnType<typeof createGitCredentials>;

export function createGitCredentials(options: GitCredentialsOptions) {
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  /** Only the person, in his own session: service account or delegated call (Tess, app token) never reads or uses Git credentials. */
  const person = (i: ResolvedIdentity) => { if (i.principal.subjectKind !== 'human' || i.delegate || i.principal.delegatedSubjectId) throw new Refusal(403, 'forbidden'); };
  const lock = (s: TenantSession, i: ResolvedIdentity) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`git-credentials\n${s.tenantId}\n${ws(i)}\n${i.principal.subjectId}`]);
  const audit = async (s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: Ctx, payload: Record<string, unknown>) =>
    record(s, { principal: i.principal, operation, resource: { kind: 'git-credential', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  async function rows(s: TenantSession, i: ResolvedIdentity): Promise<Row[]> {
    return (await s.query<Row>('SELECT * FROM fundacao.git_credentials WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 ORDER BY provider, created_at, credential_id', [s.tenantId, ws(i), i.principal.subjectId])).rows;
  }
  async function own(s: TenantSession, i: ResolvedIdentity, id: string): Promise<Row> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
    const row = (await s.query<Row>('SELECT * FROM fundacao.git_credentials WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3 AND subject_id=$4 FOR UPDATE', [s.tenantId, ws(i), id, i.principal.subjectId])).rows[0];
    if (!row) throw notFound();
    return row;
  }
  const actor = (i: ResolvedIdentity, ctx: Ctx) => ({ actor: i.principal, requestId: ctx.requestId });
  const tokenMac = (token: string) => createHmac('sha256', options.policy.versionKey).update(`git-credential-token\n${token}`).digest('hex');
  return {
    async list(s: TenantSession, i: ResolvedIdentity) {
      person(i);
      return { items: (await rows(s, i)).map(view) };
    },
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Ctx): Promise<GitCredential> {
      person(i);
      if (!isValid('GitCredentialRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitCredentialRequest;
      if (/[\u0000-\u001f\u007f]/.test(body.username)) throw new Refusal(400, 'invalid_schema', [{ field: 'username', reason: 'invalid' }]);
      if (!options.vault?.isOpen) throw vaultClosed();
      await lock(s, i);
      const hash = digest({ ws: ws(i), provider: body.provider, username: body.username, isDefault: body.isDefault ?? null, token: tokenMac(body.token) }), operation = 'git.credential.create';
      const receipt = await beginIdempotent<GitCredential>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) return view(await own(s, i, receipt.replay.id));
      const existing = await rows(s, i);
      if (existing.length >= MAX_PER_PERSON) throw new Refusal(422, 'quota_exceeded', [], { message: 'Each person can link up to 10 Git credentials.' });
      const id = randomUUID();
      const ref = await options.vault.put(s, actor(i, ctx), { workspaceId: ws(i), id: `git.${id}`, revision: 'r1', value: body.token });
      const isDefault = body.isDefault ?? !existing.some(r => r.provider === body.provider && r.is_default);
      if (isDefault) await s.query('UPDATE fundacao.git_credentials SET is_default=false,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND provider=$4 AND is_default', [s.tenantId, ws(i), i.principal.subjectId, body.provider]);
      const row = (await s.query<Row>('INSERT INTO fundacao.git_credentials (tenant_id,workspace_id,credential_id,subject_id,provider,username,secret_ref,is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
        [s.tenantId, ws(i), id, i.principal.subjectId, body.provider, body.username, JSON.stringify(ref), isDefault])).rows[0]!;
      await audit(s, i, operation, id, ctx, { provider: body.provider, isDefault });
      const result = view(row);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, result);
      return result;
    },
    async update(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, ctx: Ctx): Promise<GitCredential> {
      person(i);
      if (!isValid('GitCredentialUpdateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as GitCredentialUpdateRequest;
      if (body.username !== undefined && /[\u0000-\u001f\u007f]/.test(body.username)) throw new Refusal(400, 'invalid_schema', [{ field: 'username', reason: 'invalid' }]);
      await lock(s, i);
      const row = await own(s, i, id);
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      let ref = row.secret_ref;
      if (body.token !== undefined) {
        if (!options.vault?.isOpen) throw vaultClosed();
        ref = await options.vault.put(s, actor(i, ctx), { workspaceId: ws(i), id: row.secret_ref.id, revision: `r${row.revision + 1}`, value: body.token });
        await options.vault.revoke(s, actor(i, ctx), ws(i), row.secret_ref);
      }
      if (body.isDefault === true) await s.query('UPDATE fundacao.git_credentials SET is_default=false,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND provider=$4 AND is_default AND credential_id<>$5', [s.tenantId, ws(i), i.principal.subjectId, row.provider, id]);
      const updated = (await s.query<Row>('UPDATE fundacao.git_credentials SET username=$4,secret_ref=$5,is_default=$6,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3 RETURNING *',
        [s.tenantId, ws(i), id, body.username ?? row.username, JSON.stringify(ref), body.isDefault ?? row.is_default])).rows[0]!;
      await audit(s, i, 'git.credential.update', id, ctx, { provider: row.provider, token: body.token !== undefined, username: body.username !== undefined, isDefault: updated.is_default });
      return view(updated);
    },
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, ctx: Ctx): Promise<GitCredential> {
      person(i);
      await lock(s, i);
      const row = await own(s, i, id);
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      if (options.vault) await options.vault.revoke(s, actor(i, ctx), ws(i), row.secret_ref);
      await s.query('DELETE FROM fundacao.git_credentials WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3', [s.tenantId, ws(i), id]);
      // The oldest of the same provider becomes the default (each provider has a default while there is a credential of it).
      if (row.is_default) await s.query(`UPDATE fundacao.git_credentials SET is_default=true,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=(
        SELECT credential_id FROM fundacao.git_credentials WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND provider=$4 ORDER BY created_at, credential_id LIMIT 1)`, [s.tenantId, ws(i), i.principal.subjectId, row.provider]);
      await audit(s, i, 'git.credential.delete', id, ctx, { provider: row.provider });
      return view(row);
    },
    /** The person would use it for the provider (the default, if not the latest), without opening the token. Delegation or service: none. */
    async describeFor(s: TenantSession, i: ResolvedIdentity, provider: string): Promise<{ id: string; provider: GitCredential['provider']; username: string } | null> {
      if (i.principal.subjectKind !== 'human' || i.delegate || i.principal.delegatedSubjectId) return null;
      const row = (await rows(s, i)).filter(r => r.provider === provider).sort((a, b) => Number(b.is_default) - Number(a.is_default) || b.created_at.getTime() - a.created_at.getTime())[0];
      return row ? { id: row.credential_id, provider: row.provider, username: row.username } : null;
    },
    /** Opens the token for a Git operation of the person himself (audited by the vault). No credential or closed safe: null (public repository only). */
    async authFor(s: TenantSession, i: ResolvedIdentity, provider: string, ctx: Ctx): Promise<(GitAuth & { credentialId: string }) | null> {
      const chosen = await this.describeFor(s, i, provider);
      if (!chosen || !options.vault?.isOpen) return null;
      const row = (await s.query<Row>('SELECT * FROM fundacao.git_credentials WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3 AND subject_id=$4', [s.tenantId, ws(i), chosen.id, i.principal.subjectId])).rows[0];
      if (!row) return null;
      const opened = await options.vault.open(s, i.principal, ctx.requestId, row.secret_ref);
      if (!opened.granted) return null;
      const token = opened.value.toString('utf8');
      opened.value.fill(0);
      return { username: row.username, token, credentialId: row.credential_id };
    },
  };
}
