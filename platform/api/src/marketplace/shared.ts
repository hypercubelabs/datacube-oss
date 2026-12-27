import {createHmac} from 'node:crypto';
import {record} from '@datacube/audit';
import {Denied,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {Refusal,digest,isValid} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {QueryResultRow} from 'pg';
import {identityWorkspace,identityWorkspaceLock} from '@datacube/identity';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion} from '@datacube/policy';
import type {DecideOptions} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';
import {hasMarketplaceAdminRole} from '@datacube/settings';
import {executionIdentity} from '@datacube/runs';

export interface Context {s:TenantSession;i:ResolvedIdentity;requestId:string;policy:DecideOptions;lockedWorkspaces?:ReadonlySet<string>}
export interface PageQuery {limit?:number;cursor?:string;manage?:boolean}
export const stamp=(row:{revision:number;created_at:Date;updated_at:Date})=>({revision:row.revision,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString()});
export const invalid=()=>new Refusal(400,'invalid_schema');
export const conflict=()=>new Refusal(409,'revision_conflict');
export function input<T>(schema:Parameters<typeof isValid>[0],value:unknown):T {
 const hasNull=(v:unknown):boolean=>typeof v==='string'?v.includes('\u0000'):!!v&&typeof v==='object'?Object.values(v).some(hasNull):false;
 if(!isValid(schema,value)||hasNull(value))throw invalid();return value as T;
}
export function expected(actual:number,revision:number){if(actual!==revision)throw conflict();}
export function publicUrl(value:string){
 if(!value)return;
 try{const parsed=new URL(value);if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw invalid();}catch{throw invalid();}
}
export async function audit(c:Context,operation:string,id:string,allowed:boolean,payload:Record<string,unknown>={}){
 await record(c.s,{principal:c.i.principal,operation:'marketplace.'+operation,resource:{kind:'marketplace',id},decision:allowed?'allowed':'denied',policyVersion:await currentPolicyVersion(c.s,c.i.principal.workspaceId,c.policy.versionKey),requestId:c.requestId,payload});
}
export async function human(c:Context):Promise<Denied|null>{
 if(c.i.principal.subjectKind==='human'&&!c.i.delegate&&!c.i.principal.delegatedSubjectId){
  const fresh=await executionIdentity(c.s,c.i.principal,{refreshPrincipal:true});
  if(fresh){c.i={...c.i,principal:fresh.principal};return null;}
 }
 await audit(c,'session','marketplace',false);return new Denied(403,'forbidden');
}
export async function manager(c:Context):Promise<Denied|null>{
 const denied=await human(c);if(denied)return denied;
 if(await hasMarketplaceAdminRole(c.s,c.i.principal))return null;
 await audit(c,'manage','provider-console',false);return new Denied(403,'forbidden',[],{message:'Only a Marketplace admin can manage providers and listings.'});
}
/** Canon worksspaces are identified before locks; the sources are later revalidated. */
export async function lock(c:Context,workspaces:string[]=[]){
 await c.s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`account-roles\n${c.s.tenantId}`]);
 c.lockedWorkspaces=new Set([c.i.principal.workspaceId,...workspaces]);
 for(const ws of [...c.lockedWorkspaces].sort())await identityWorkspaceLock(c.s,ws);
 await identityWorkspace(c.s,c.i.principal.workspaceId);
 await c.s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${c.s.tenantId}\nmetastore`]);
}
export async function replay(c:Context,operation:string,key:string,payload:unknown){
 const op=`marketplace.${operation}:${c.i.principal.workspaceId}`,hash=digest(payload);
 const prior=await beginIdempotent<{id:string}>(c.s,c.i.principal.subjectId,op,key,hash);
 return {id:prior.replay?.id??null,finish:(id:string)=>finishIdempotent(c.s,c.i.principal.subjectId,op,key,hash,{id})};
}
type Table='marketplace_providers'|'marketplace_listings'|'marketplace_access';
export async function page<R extends QueryResultRow>(c:Context,table:Table,idColumn:'provider_id'|'listing_id'|'access_id',q:PageQuery,where:string,values:unknown[],binding:unknown,order?:string):Promise<{rows:R[];nextCursor:string|null;total:number}>{
 const limit=q.limit??20;if(!Number.isInteger(limit)||limit<1||limit>100)throw invalid();
 const scope=[c.s.tenantId,c.i.principal.workspaceId,...values];
 const epoch=(await c.s.query<{epoch:string}>(`SELECT count(*)::text||':'||coalesce(sum(revision),0)::text||':'||coalesce(max(updated_at)::text,'') AS epoch FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND (${where})`,scope)).rows[0]!.epoch;
 const bound={t:c.s.tenantId,w:c.i.principal.workspaceId,s:c.i.principal.subjectId,v:await currentPolicyVersion(c.s,c.i.principal.workspaceId,c.policy.versionKey),f:digest(binding),epoch,l:String(limit)};
 const key=createHmac('sha256',c.policy.versionKey).update('datacube/marketplace-cursors/v1').digest();
 const offset=q.cursor?verifyCursor(key,'workspace-cursor',q.cursor,bound,Date.now(),{staleKeys:['v','epoch']}):0;
 const rows=(await c.s.query<R>(`SELECT * FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2 AND (${where}) ORDER BY ${order??`lower(name),${idColumn}`} OFFSET $${scope.length+1} LIMIT $${scope.length+2}`,[...scope,offset,limit+1])).rows;
 return {rows:rows.slice(0,limit),total:Number(epoch.split(':')[0]),nextCursor:rows.length>limit?signCursor(key,'workspace-cursor',bound,offset+limit,Date.now()+600000):null};
}
