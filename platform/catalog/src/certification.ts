// Certification has a single source: the system tag of the shared service S1.
import { digest, Refusal } from '@datacube/contracts-ts';
import type { WorkspaceAsset } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { createObjectMetadataService, currentPolicyVersion, decideAndAudit, ownsPermissionTarget, operationsFor } from '@datacube/policy';
import { record } from '@datacube/audit';
import type { CatalogContext, Runtime } from './runtime.ts';
import { catalogMetadataTarget } from './metadata-target.ts';
import { isMetastoreAdmin } from './governed-tags.ts';
import { loadAsset, toAsset, syncAssetIndex } from './assets.ts';
import { lockWorkspace } from './workspace.ts';
import { beginIdempotent,finishIdempotent,assertIdempotencyKey } from './idempotency.ts';

export const certificationKey = 'system.certification_status';
export type Certification = 'certified' | 'deprecated' | null;
type Tags = { tags: Array<{ key: string; value?: string }>; revision: number };

export async function certificationsOf(s: TenantSession, ws: string, kind: string, ids: string[]): Promise<Map<string, Certification>> {
  if (!ids.length) return new Map();
  const rows = await s.query<{ resource_id: string; value: string }>(`SELECT resource_id,tag->>'value' AS value
    FROM fundacao.object_metadata CROSS JOIN LATERAL jsonb_array_elements(value->'tags') tag
    WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind=$3 AND resource_id=ANY($4::text[])
      AND section='tags' AND tag->>'key'=$5`, [s.tenantId, ws, kind, ids, certificationKey]);
  return new Map(rows.rows.map(row => [row.resource_id, row.value === 'certified' || row.value === 'deprecated' ? row.value : null]));
}

export async function certificationOf(s: TenantSession, ws: string, kind: string, id: string): Promise<Certification> {
  return (await certificationsOf(s, ws, kind, [id])).get(id) ?? null;
}

/** The PUT of the object already does CAS. The internal CAS of tags keeps concurrent changes to the S1 dialog. */
export async function assertCertificationAssignment(rt: Pick<Runtime,'policy'>,s:TenantSession,i:ResolvedIdentity,ctx:CatalogContext):Promise<void>{
  const administrator = await isMetastoreAdmin(s, i);
  if (administrator) {
    await record(s, { principal: i.principal, operation: 'certification.assign', resource: { kind: 'governed_tag', id: certificationKey }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, rt.policy.versionKey), requestId: ctx.requestId, payload: { metastoreAdmin: true } });
  } else {
    const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'governed_tag', id: digest(certificationKey).slice(7), version: 'system' }, operation: 'assign', purpose: i.principal.purpose }, ctx, rt.policy);
    if (!decision.allow || decision.rowFilterDigest !== null) throw new Refusal(403, 'forbidden');
  }
}
export async function writeCertification(rt: Runtime, s: TenantSession, i: ResolvedIdentity, kind: string, id: string, value: Certification, key: string, ctx: CatalogContext): Promise<void> {
  if (!['certified', 'deprecated', null].includes(value)) throw new Refusal(400, 'invalid_schema');
  await assertCertificationAssignment(rt,s,i,ctx);
  // Changing only the system tag does not change the projection of free labels or increases the object's ETag again.
  const service = createObjectMetadataService(rt.policy, async (...args) => {
    const [session,workspaceId,targetKind,targetId]=args;
    const target = await catalogMetadataTarget(session,ctx.catalogScope?.storageWorkspaceId??workspaceId,targetKind,targetId);
    return target ? { ...target, projectTags: undefined } : null;
  });
  const before = await service.get(s, i, 'tags', kind, id, { tags: [] }, ctx) as Tags;
  const tags = before.tags.filter(tag => tag.key !== certificationKey);
  if (value !== null) tags.push({ key: certificationKey, value });
  if (tags.length > 50) throw new Refusal(400, 'invalid_schema', [{ field: 'certification', reason: 'invalid' }]);
  await service.put(s, i, 'tags', kind, id, { tags }, before.revision, 'certification-' + digest({ key, kind, id }).slice(7), ctx);
}

/** Current asset metadata, without rewriting cells, published versions or dashboard draft. */
export async function certifyWorkspaceAsset(rt:Runtime,s:TenantSession,i:ResolvedIdentity,kind:'notebook'|'app',id:string,value:Certification,expected:number,key:string,ctx:CatalogContext):Promise<WorkspaceAsset>{
  assertIdempotencyKey(key);
  if(!['certified','deprecated',null].includes(value)||!Number.isSafeInteger(expected)||expected<1)throw new Refusal(400,'invalid_schema');
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${i.principal.workspaceId}`]);
  await lockWorkspace(s,i.principal.workspaceId);
  const row=await loadAsset(s,i.principal.workspaceId,id,true);
  if(!row||row.kind!==kind)throw new Refusal(404,'not_found');
  const service=createObjectMetadataService(rt.policy,catalogMetadataTarget);
  const target=await service.authorize(s,i,kind,id,false,ctx);
  if(!ownsPermissionTarget(i,target))for(const operation of operationsFor(kind,'manage')){
    const {decision}=await decideAndAudit(s,i,{resource:{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind,id,version:target.revision},operation,purpose:i.principal.purpose},ctx,rt.policy);
    if(!decision.allow||decision.rowFilterDigest!==null)throw new Refusal(403,'forbidden');
  }
  await assertCertificationAssignment(rt,s,i,ctx);
  const operation='catalog.asset.certification',hash=digest({ws:i.principal.workspaceId,kind,id,value,expected});
  const previous=await beginIdempotent<WorkspaceAsset>(s,i.principal.subjectId,operation,key,hash);
  if(previous.replay)return previous.replay;
  if(row.revision!==expected)throw new Refusal(409,'revision_conflict');
  await writeCertification(rt,s,i,kind,id,value,key,ctx);
  row.revision++;row.updated_at=rt.now();row.certification=value;
  await s.query('UPDATE fundacao.assets SET revision=$4,updated_at=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[s.tenantId,i.principal.workspaceId,id,row.revision,row.updated_at]);
  await syncAssetIndex(s,i.principal.workspaceId,row);
  const result=toAsset(s,i.principal.workspaceId,row);
  await record(s,{principal:i.principal,operation:'catalog.asset.certification',resource:{kind,id},decision:'allowed',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,rt.policy.versionKey),requestId:ctx.requestId,payload:{certification:value,revision:row.revision}});
  await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);
  return result;
}
