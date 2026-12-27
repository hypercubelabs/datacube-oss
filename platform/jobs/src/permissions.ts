import type { TenantSession } from '@datacube/db';
import type { MetadataTarget } from '@datacube/policy';
import { loadJob } from './store.ts';
export async function jobPermissionTarget(s: TenantSession, ws: string, id: string): Promise<MetadataTarget | null> {
  const row = await loadJob(s,ws,id);
  return row && !row.tombstoned_at ? {ownerSubjectId:row.owner_subject_id,ownerKind:row.owner_kind,resourceKind:'job',revision:String(row.revision),columns:[],
    lockTags:async()=>{await loadJob(s,ws,id,true);},
    projectTags:async tags=>{await s.query("UPDATE jobs.jobs SET definition=jsonb_set(definition,'{tags}',$4::jsonb),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3",[s.tenantId,ws,id,JSON.stringify(tags)]);}} : null;
}
