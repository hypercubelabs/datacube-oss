import {migrationFolderEntriesAfter} from './migration/projection.ts';
// Reading composition: Owners retain content, ACL and candidate pagination.
import {Refusal,digest,assertValid} from '@datacube/contracts-ts';
import type {FolderPage,WorkspaceEntry} from '@datacube/contracts-ts';
import {unwrap,lockWorkspace} from '@datacube/catalog';
import type {CatalogContext} from '@datacube/catalog';
import type {TenantSession} from '@datacube/db';
import {findMemberships} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion} from '@datacube/policy';
import {signKeysetCursor,verifyKeysetCursor} from '@datacube/search';
import type {CursorKeyset} from '@datacube/search';
import type {ApiContext} from './module.ts';
import type {SecurityRuntime} from './auth.ts';

const position=(entry:WorkspaceEntry):CursorKeyset=>[entry.name,entry.kind==='ml-experiment'?'experiment':entry.kind==='migration-project'?'migration':'asset',entry.ref.id];
const compare=(a:WorkspaceEntry,b:WorkspaceEntry)=>{
 const left=position(a),right=position(b);
 for(let n=0;n<3;n++){const order=Buffer.compare(Buffer.from(left[n]!),Buffer.from(right[n]!));if(order)return order;}
 return 0;
};
export async function workspaceFolder(context:ApiContext,security:SecurityRuntime,s:TenantSession,i:ResolvedIdentity,folderId:string,q:{limit?:number;cursor?:string},c:CatalogContext):Promise<FolderPage>{
 const catalog=security.catalog;if(!catalog)throw new Refusal(503,'dependency_unavailable');
 const limit=q.limit??50;if(!Number.isInteger(limit)||limit<1||limit>200)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);
 const ws=i.principal.workspaceId,subjects=[i.principal.subjectId,...(i.delegate?[i.delegate.subjectId]:[])];
 const memberships=[];for(const subject of subjects)memberships.push(await findMemberships(s,subject,ws));
 const binding={f:'workspace-mixed-v2',q:digest({tenant:s.tenantId,workspace:ws,principal:i.principal.subjectId,kind:i.principal.subjectKind,groups:i.principal.groups,delegate:i.delegate,purpose:i.principal.purpose,memberships,folderId,limit}),p:await currentPolicyVersion(s,ws,security.policy.versionKey)},now=Date.now();
 const after=q.cursor?verifyKeysetCursor(security.policy.versionKey,'workspace-cursor',q.cursor,binding,now,{staleKeys:['p']}):undefined;
 if(after&&!['asset','experiment','migration'].includes(after[1]))throw new Refusal(400,'invalid_schema',[{field:'cursor',reason:'invalid'}]);
 // Same view of the tree during the page; native writers use this lock.
 await lockWorkspace(s,ws);
 const query={limit:limit+1,...(after?{after}:{})};
 // A connection/transaction: the ports are serial, without competing consultations in the session.
 const assets=unwrap(await catalog.folderEntriesAfter(s,i,folderId,query,c));
 const experiments=context.experiments?unwrap(await context.experiments.folderEntriesAfter(s,i,folderId,query,c)):[];
 const migrations=unwrap(await migrationFolderEntriesAfter(catalog,s,i,folderId,query,c));
 const merged=[...assets,...experiments,...migrations].sort(compare),items=merged.slice(0,limit);
 return assertValid<FolderPage>('FolderPage',{items,nextCursor:merged.length>limit?signKeysetCursor(security.policy.versionKey,'workspace-cursor',binding,position(items.at(-1)!),now+600000):null});
}
