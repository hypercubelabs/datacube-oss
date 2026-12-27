// DELETE of volume maintains physical address and actor; origin never comes from a manufactured Principal.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { record } from '@datacube/audit';
import { Refusal,digest } from '@datacube/contracts-ts';
import { beginIdempotent,finishIdempotent,assertIdempotencyKey,hidden } from '@datacube/catalog';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { indexRemove } from '@datacube/search';
import { requireVolumeManager } from './namespaces.ts';
interface Row {workspace_id:string;volume_id:string;catalog_name:string|null;owner_subject_id:string;owner_kind:'human'|'service'|'group';revision:number;deleted_at:Date|null}
export async function deleteCatalogVolume(s:TenantSession,i:ResolvedIdentity,id:string,ctx:{requestId:string;key:string;revision:number},policy:DecideOptions){
 assertIdempotencyKey(ctx.key);if(!Number.isSafeInteger(ctx.revision)||ctx.revision<1)throw new Refusal(400,'invalid_schema');
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\nmetastore`]);
 const rows=(await s.query<Row>(`SELECT * FROM dados.volumes WHERE tenant_id=$1 AND volume_id=$2
  ORDER BY (workspace_id=$3) DESC LIMIT 2`,[s.tenantId,id,i.principal.workspaceId])).rows;
 const first=rows[0];if(!first||first.workspace_id!==i.principal.workspaceId&&rows.length!==1)return hidden();
 const ws=first.workspace_id;
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${s.tenantId}\n${ws}`]);
 await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`volume\n${s.tenantId}\n${ws}\n${id}`]);
 const row=(await s.query<Row>('SELECT * FROM dados.volumes WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 FOR UPDATE',[s.tenantId,ws,id])).rows[0];if(!row?.catalog_name)return hidden();
 await requireVolumeManager(s,i,ws,row,ctx,policy);
 const operation='volumes.delete.'+digest({ws,kind:i.principal.subjectKind,delegate:i.delegate??null,...(ws!==i.principal.workspaceId?{consumerWorkspaceId:i.principal.workspaceId}:{})}).slice(7),payload=digest({id,revision:ctx.revision});
 const started=await beginIdempotent<{deleted:true;workspaceId?:string}>(s,i.principal.subjectId,operation,ctx.key,payload);if(started.replay)return {...started.replay,workspaceId:ws};
 if(row.deleted_at)return hidden();if(row.revision!==ctx.revision)throw new Refusal(409,'revision_conflict');
 await s.query(`INSERT INTO dados.volume_cleanup(tenant_id,workspace_id,volume_id,object_key)
   SELECT $1,$2,$3,object_key FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND object_key IS NOT NULL
   UNION SELECT $1,$2,$3,p.object_key FROM dados.volume_upload_parts p JOIN dados.volume_uploads u USING(tenant_id,workspace_id,upload_id) WHERE u.tenant_id=$1 AND u.workspace_id=$2 AND u.volume_id=$3 ON CONFLICT DO NOTHING`,[s.tenantId,ws,id]);
 await s.query('DELETE FROM dados.volume_entries WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id]);
 await s.query('DELETE FROM dados.volume_upload_parts p USING dados.volume_uploads u WHERE p.tenant_id=u.tenant_id AND p.workspace_id=u.workspace_id AND p.upload_id=u.upload_id AND u.tenant_id=$1 AND u.workspace_id=$2 AND u.volume_id=$3',[s.tenantId,ws,id]);
 await s.query("UPDATE dados.volume_uploads SET state='aborted',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3 AND state='open'",[s.tenantId,ws,id]);
 await s.query('UPDATE dados.volumes SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND volume_id=$3',[s.tenantId,ws,id]);
 await indexRemove(s,{workspaceId:ws,kind:'volume',id});
 await record(s,{principal:i.principal,operation:'volume.delete',resource:{kind:'volume',id},decision:'allowed',policyVersion:await currentPolicyVersion(s,ws,policy.versionKey),requestId:ctx.requestId,payload:{storageWorkspaceId:ws}});
 await finishIdempotent(s,i.principal.subjectId,operation,ctx.key,payload,{deleted:true});return {deleted:true,workspaceId:ws};
}
