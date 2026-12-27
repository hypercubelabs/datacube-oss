import {Denied,lockWorkspace} from '@datacube/catalog';
import type {CatalogService} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {Runtime,Context} from './runtime.ts';
export function appActionIds(document:unknown):string[]{const widgets=(document as {widgets?:Array<{kind?:string;definition?:{id?:string}}>})?.widgets??[];return widgets.flatMap(w=>(w.kind==='action_button'||w.kind==='form')&&typeof w.definition?.id==='string'?[w.definition.id]:[]);}
export async function admitAppActions(rt:Runtime,s:TenantSession,i:ResolvedIdentity,documents:readonly unknown[],ctx:Context){
 const ids=[...new Set(documents.flatMap(appActionIds))].sort();if(!ids.length)return;
 if(!rt.actions?.admitActions)throw new Refusal(503,'dependency_unavailable');
 // Catalog Restore already takes workspace-tree; all writings follow the same order.
 await lockWorkspace(s,i.principal.workspaceId);await rt.actions.admitActions(s,i.principal.workspaceId,ids);
 for(const id of ids){const seen=await rt.actions.getDefinition(s,i,id,ctx);if(seen instanceof Denied)throw seen.refusal;}
}
/** Trusted door: private consumers also block, no names in refusal. */
export async function beforeArchiveAppAction(s:TenantSession,workspaceId:string,id:string,catalog:Pick<CatalogService,'isAssetLive'>){
 const rows=(await s.query<{app_id:string}>(`SELECT app_id FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements(draft->'widgets') w WHERE w->>'kind' IN('action_button','form') AND w->'definition'->>'id'=$3) UNION SELECT app_id FROM aplicacoes.application_versions WHERE tenant_id=$1 AND workspace_id=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements(document->'widgets') w WHERE w->>'kind' IN('action_button','form') AND w->'definition'->>'id'=$3)`,[s.tenantId,workspaceId,id])).rows;
 for(const row of rows)if(await catalog.isAssetLive(s,workspaceId,'app',row.app_id))throw new Refusal(409,'invalid_transition',[{field:'dependents',reason:'conflict'}]);
}
export async function admitRestoredApps(rt:Runtime,s:TenantSession,i:ResolvedIdentity,ids:readonly string[],ctx:Context){
 if(!ids.length)return;const ws=i.principal.workspaceId;
 const drafts=(await s.query<{document:unknown}>('SELECT draft AS document FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=ANY($3::text[]) UNION ALL SELECT document FROM aplicacoes.application_versions WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=ANY($3::text[])',[s.tenantId,ws,ids])).rows;
 try{await admitAppActions(rt,s,i,drafts.map(r=>r.document),ctx);}catch(e){if(e instanceof Refusal&&e.status===404)throw new Refusal(409,'invalid_transition',[{field:'dependents',reason:'conflict'}],{message:'An Action used by this application is unavailable. Restore it before restoring the application.'});throw e;}
}
