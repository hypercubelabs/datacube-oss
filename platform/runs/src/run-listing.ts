import { listingArgs, listingWhere } from './listing-port.ts';
import type { RunListingSource } from './listing-port.ts';
import type { Deps } from './deps.ts';
import { getRun } from './read.ts';
import { selectRun } from './store.ts';
import { canAccessRun } from './access.ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RequestContext } from './deps.ts';
import type { ResourceRef } from '@datacube/contracts-ts';
/** M3 navigation (DAT-248): who asked for the run and what it ran (recorded reference on admission), for the screen Runs name the physical execution. Without permission: whoever calls has already read the run. */
export async function runDescription(s:TenantSession,workspaceId:string,runId:string):Promise<{subjectId:string;definition:ResourceRef|null}|null>{
  const row=(await s.query<{subject_id:string;definition_ref:ResourceRef|null}>('SELECT subject_id,definition_ref FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3',[s.tenantId,workspaceId,runId])).rows[0];
  return row?{subjectId:row.subject_id,definition:row.definition_ref}:null;
}
export async function mayCancelPhysicalRun(deps:Deps,s:TenantSession,i:ResolvedIdentity,id:string,c:RequestContext):Promise<boolean>{
  const row=await selectRun(s,i.principal.workspaceId,id);
  return !!row&&await canAccessRun(deps,s,i,row,'cancel',c);
}
export function physicalRunListing(deps: Deps): RunListingSource {
  const source:RunListingSource={kind:'run',
    async scan(s,i,after,window,limit,c){
      const rows=(await s.query<{run_id:string;created_at:Date}>(`SELECT run_id,created_at FROM fundacao.runs WHERE ${listingWhere('run_id','run')}`,listingArgs(s,i,after,window,limit))).rows;
      return rows.map(r=>({position:{at:r.created_at.toISOString(),id:r.run_id,kind:source.kind},read:()=>source.get(s,i,r.run_id,c)}));
    },
    async get(s,i,id,c){const found=await getRun(deps,s,i,id,c);if(found.ok)return found.value;if(found.refusal.status===404)return null;throw found.refusal;},
  };return source;
}
