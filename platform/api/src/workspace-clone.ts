import { randomUUID } from 'node:crypto';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { AssetCloneRequest, WorkspaceEntry, WorkspaceAsset } from '@datacube/contracts-ts';
import { beginIdempotent, finishIdempotent, createFilesService, lockWorkspace, unwrap } from '@datacube/catalog';
import { createAlertsService } from '@datacube/alerts';
import { cloneWorkspaceAgent } from '@datacube/ai-agents';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ApiContext } from './module.ts';
import type { SecurityRuntime } from './auth.ts';
import { workspaceServices } from './workspace-services.ts';

export async function cloneWorkspaceAsset(context: ApiContext, security: SecurityRuntime, s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, key: string, ctx: {requestId:string}): Promise<WorkspaceEntry> {
  if (!isValid('AssetCloneRequest',input)) throw new Refusal(400,'invalid_schema');
  const body=input as AssetCloneRequest, {catalog,queries,notebooks,dashboards,runs}=workspaceServices(context,security);
  const folderRef=(id:string)=>({tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'folder',id,version:'current'});
  await lockWorkspace(s,i.principal.workspaceId);
  unwrap(await catalog.getAsset(s,i,id,ctx));
  const hash=digest({ws:i.principal.workspaceId,id,body}), operation='workspace.clone';
  const receipt=await beginIdempotent<WorkspaceEntry>(s,i.principal.subjectId,operation,key,hash);
  if(receipt.replay) { unwrap(await catalog.getAsset(s,i,receipt.replay.ref.id,ctx)); return receipt.replay; }
  let count=0;
  async function copy(sourceId:string,name:string,parentId:string,depth=0):Promise<WorkspaceEntry> {
    if(++count>1000 || depth>100)throw new Refusal(429,'quota_exceeded');
    const original=unwrap(await catalog.getAsset(s,i,sourceId,ctx));
    // It prevents recursion from reaching its own newly created destiny.
    if(original.kind==='folder') {
      let ancestor:string|null=parentId;
      for(let n=0;ancestor && n<128;n++){if(ancestor===sourceId)throw new Refusal(409,'revision_conflict');const p:WorkspaceAsset=unwrap(await catalog.getAsset(s,i,ancestor,ctx));ancestor=p.parent?.id??null;}
    }
    let newId:string;
    const childKey=digest({key,sourceId,parentId,name});
    if(original.kind==='notebook') {
      newId=unwrap(await notebooks.clone(s,i,sourceId,name,parentId,body.includeOutputs ?? true,childKey,ctx)).ref.id;
    } else if(original.kind==='file') {
      const file=unwrap(await createFilesService(catalog).get(s,i,sourceId,ctx));
      newId=unwrap(await createFilesService(catalog).create(s,i,{name,parentId,content:file.content},childKey,ctx)).ref.id;
    } else if(original.kind==='query') {
      const query=unwrap(await queries.get(s,i,sourceId,null,ctx));
      const cloned=unwrap(await queries.save(s,i,{queryId:randomUUID(),sql:query.sql,dialect:query.dialect,parameters:query.parameters,parameterDefaults:query.parameterDefaults ?? {},datasets:query.datasets},childKey,ctx));
      const entry=unwrap(await catalog.getAsset(s,i,cloned.ref.id,ctx));
      unwrap(await catalog.changeWorkspaceEntry(s,i,cloned.ref.id,{name,parent:folderRef(parentId)},entry.revision,ctx));newId=cloned.ref.id;
    } else if(original.kind==='app') {
      const draft=unwrap(await dashboards.get(s,i,sourceId,'draft',ctx));
      newId=unwrap(await dashboards.create(s,i,{title:name,parentId,pages:draft.pages,filters:draft.filters??[]},childKey,ctx)).application.ref.id;
    } else if(original.kind==='alert') {
      const alerts=createAlertsService({policy:security.policy,catalog,queries,runs}), alert=unwrap(await alerts.get(s,i,sourceId,ctx));
      newId=unwrap(await alerts.create(s,i,{name,parentId,sql:alert.sql,condition:alert.condition,schedule:alert.schedule,parameters:alert.parameters,budget:alert.budget},childKey,ctx)).ref.id;
    } else if(original.kind==='tess_agent') {
      newId=await cloneWorkspaceAgent(s,i,sourceId,name,parentId,security.policy,catalog,ctx);
    } else if(original.kind==='folder') {
      const folder=unwrap(await catalog.createFolder(s,i,{name,parent:folderRef(parentId)},childKey,ctx));newId=folder.ref.id;
      let cursor:string|undefined;
      do { const page=unwrap(await catalog.listFolder(s,i,sourceId,{limit:200,...(cursor?{cursor}:{})},ctx));
        for(const child of page.items) if(['folder','notebook','file','query','app','alert','tess_agent'].includes(child.kind))await copy(child.ref.id,child.name,newId,depth+1);
        cursor=page.nextCursor??undefined;
      } while(cursor);
    } else throw new Refusal(422,'capability_unsupported');
    return unwrap(await catalog.getWorkspaceEntry(s,i,newId,ctx));
  }
  const result=assertValid<WorkspaceEntry>('WorkspaceEntry',await copy(id,body.name,body.parentId));
  await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);
  return result;
}
