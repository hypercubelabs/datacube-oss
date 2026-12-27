import type {TenantSession} from '@datacube/db';
import {workspaceAdminIdentity} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import type {ActionDefinition} from '@datacube/contracts-ts';
import type {Versioned} from './model.ts';
export interface ActionLifecycle {revision:number;archived_at:Date|null}
export async function actionState(s:TenantSession,ws:string,id:string):Promise<ActionLifecycle>{return (await s.query<ActionLifecycle>('SELECT revision,archived_at FROM acoes.action_lifecycle WHERE tenant_id=$1 AND workspace_id=$2 AND action_id=$3',[s.tenantId,ws,id])).rows[0]??{revision:1,archived_at:null};}
/** Only admission trusted: full set ordered before validating each reference. */
export async function lockActionAdmissions(s:TenantSession,ws:string,ids:readonly string[]){for(const id of [...new Set(ids)].sort())await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`action\n${s.tenantId}\n${ws}\n${id}`]);}
export async function ownsAction(s:TenantSession,i:ResolvedIdentity,id:string){if(i.delegate||i.principal.delegatedSubjectId)return false;const first=(await s.query<{created_by:string}>('SELECT created_by FROM acoes.actions WHERE tenant_id=$1 AND workspace_id=$2 AND action_id=$3 AND version_no=1',[s.tenantId,i.principal.workspaceId,id])).rows[0];return !!first&&((i.principal.subjectKind==='human'&&first.created_by===i.principal.subjectId)||!!await workspaceAdminIdentity(s,i,i.principal.workspaceId));}
export async function actionLifecycleView(s:TenantSession,i:ResolvedIdentity,id:string,view:Versioned<ActionDefinition>){const life=await actionState(s,i.principal.workspaceId,id);return {...view,value:{...view.value,archived:!!life.archived_at,lifecycleRevision:life.revision,canArchive:await ownsAction(s,i,id)}};}
