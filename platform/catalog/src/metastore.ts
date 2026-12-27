// Installation Metastore (DAT-248, CAT-10): one per tenant, created at first reading with admin group like owner, local region and the storage
// root of the installation budget. Any member reads; the current owner or a metastore admin changes name and owner (If-Match + Idempotency-Key).
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Metastore, MetastoreUpdateRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { defaultWorkspaceId, workspaceActorExists } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';

type Kind = 'human' | 'service' | 'group';
interface Row { metastore_id: string; name: string; region: 'local'; storage_root: string | null; owner_kind: Kind; owner_subject_id: string; created_by: string; revision: number; created_at: Date; updated_at: Date;external_sharing_enabled:boolean;recipient_token_lifetime_seconds:number }
export const DEFAULT_METASTORE_NAME = 'metastore_local';
const defaultWorkspace = () => process.env.DATACUBE_DEFAULT_WORKSPACE ?? defaultWorkspaceId;
/** Installation storage root: the storage buffer configured (DATACUBE_STORAGE_*), or null without storage. */
export function installationStorageRoot(env: Record<string, string | undefined> = process.env): string | null {
  return env.DATACUBE_STORAGE_ENDPOINT ? `s3://${env.DATACUBE_STORAGE_BUCKET ?? 'datacube'}` : null;
}

function expectedRevision(header: unknown): number {
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: header === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}

export function createMetastoreService(options: { policy: { versionKey: Uint8Array }; storageRoot?: () => string | null }) {
  const storageRoot = options.storageRoot ?? (() => installationStorageRoot());
  async function row(s: TenantSession, lock = false) {
    return (await s.query<Row>(`SELECT * FROM dados.metastores WHERE tenant_id=$1${lock ? ' FOR UPDATE' : ''}`, [s.tenantId])).rows[0] ?? null;
  }
  async function ensure(s: TenantSession, i: ResolvedIdentity, lock = false): Promise<Row> {
    const found = await row(s, lock);
    if (found) return found;
    await s.query(`INSERT INTO dados.metastores(tenant_id,metastore_id,name,storage_root,owner_kind,owner_subject_id,created_by) VALUES($1,$2,$3,$4,'group','admin',$5) ON CONFLICT (tenant_id) DO NOTHING`,
      [s.tenantId, randomUUID(), DEFAULT_METASTORE_NAME, storageRoot(), i.principal.subjectId]);
    return (await row(s, lock))!;
  }
  /** Admins: Owner and who is in the standard workspace admin group (active members). */
  async function admins(s: TenantSession, r: Row) {
    const members = (await s.query<{ subject_kind: Kind; subject_id: string }>("SELECT subject_kind,subject_id FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND state='active' AND 'admin'=ANY(groups) ORDER BY subject_id LIMIT 999", [s.tenantId, defaultWorkspace()])).rows;
    const list = [{ kind: r.owner_kind, id: r.owner_subject_id }, ...(r.owner_kind === 'group' && r.owner_subject_id === 'admin' ? [] : [{ kind: 'group' as Kind, id: 'admin' }]), ...members.map(m => ({ kind: m.subject_kind, id: m.subject_id }))];
    return list.filter((p, at) => list.findIndex(q => q.kind === p.kind && q.id === p.id) === at);
  }
  const view = async (s: TenantSession, i: ResolvedIdentity, r: Row): Promise<Metastore> => assertValid<Metastore>('Metastore', {
    ref: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'metastore', id: r.metastore_id, version: String(r.revision) }, metastoreId: r.metastore_id, name: r.name, region: r.region,
    storageRoot: r.storage_root, owner: { kind: r.owner_kind, id: r.owner_subject_id }, admins: await admins(s, r), createdBy: r.created_by,
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
    externalSharingEnabled:r.external_sharing_enabled,recipientTokenLifetimeSeconds:r.recipient_token_lifetime_seconds,
  });
  return {
    async get(s: TenantSession, i: ResolvedIdentity): Promise<Metastore> {
      if (i.principal.tenantId !== s.tenantId) throw new Refusal(404, 'not_found');
      return view(s, i, await ensure(s, i));
    },
    async update(s: TenantSession, i: ResolvedIdentity, body: unknown, ifMatch: unknown, key: string, ctx: { requestId: string }): Promise<Metastore> {
      if (i.principal.tenantId !== s.tenantId) throw new Refusal(404, 'not_found');
      assertIdempotencyKey(key);
      const expected = expectedRevision(ifMatch);
      if (!isValid('MetastoreUpdateRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as MetastoreUpdateRequest, op = 'metastore.update', d = digest({ body: input, expected });
      const current = await ensure(s, i, true);
      if (!(await isMetastoreAdmin(s, i))) throw new Refusal(403, 'forbidden');
      if(i.delegate||i.principal.delegatedSubjectId)throw new Refusal(403,'forbidden');
      const started = await beginIdempotent<{id:string}>(s, i.principal.subjectId, op, key, d);
      // A receipt does not return old configuration or bypass a change of administrator.
      if (started.replay) return view(s,i,current);
      if (current.revision !== expected) throw new Refusal(409, 'revision_conflict', [{ field: 'if-match', reason: 'conflict' }]);
      if (input.owner && !(await workspaceActorExists(s, defaultWorkspace(), input.owner.kind, input.owner.id))) throw new Refusal(400, 'invalid_schema', [{ field: 'owner', reason: 'invalid' }]);
      await s.query('UPDATE dados.metastores SET name=$2, owner_kind=$3, owner_subject_id=$4, external_sharing_enabled=$5,recipient_token_lifetime_seconds=$6,revision=revision+1, updated_at=clock_timestamp() WHERE tenant_id=$1',
        [s.tenantId, input.name ?? current.name, input.owner?.kind ?? current.owner_kind, input.owner?.id ?? current.owner_subject_id,input.externalSharingEnabled??current.external_sharing_enabled,input.recipientTokenLifetimeSeconds??current.recipient_token_lifetime_seconds]);
      await record(s, { principal: i.principal, operation: op, resource: { kind: 'metastore', id: current.metastore_id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, options.policy.versionKey), requestId: ctx.requestId, payload: { name: input.name ?? null, owner: input.owner ?? null,externalSharingEnabled:input.externalSharingEnabled??null,recipientTokenLifetimeSeconds:input.recipientTokenLifetimeSeconds??null } });
      const result = await view(s, i, (await row(s))!);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, {id:current.metastore_id});
      return result;
    },
  };
}
export type MetastoreService = ReturnType<typeof createMetastoreService>;
