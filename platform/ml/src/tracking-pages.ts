import {digest,Refusal} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {currentPolicyVersion} from '@datacube/policy';
import {signCursor,verifyCursor} from '@datacube/search';
import type {Dependencies} from './model-namespace.ts';
export const trackingLimit=(n:number|undefined,max=100)=>{const limit=n??50;if(!Number.isInteger(limit)||limit<1||limit>max)throw new Refusal(400,'invalid_schema',[{field:'limit',reason:'invalid'}]);return limit;};
export async function trackingCursor(d:Dependencies,s:TenantSession,i:ResolvedIdentity,query:unknown,cursor?:string){
 const binding={f:'ml-tracking',t:s.tenantId,w:i.principal.workspaceId,s:i.principal.subjectId,g:digest({groups:i.principal.groups,delegate:i.delegate}),p:await currentPolicyVersion(s,i.principal.workspaceId,d.policy.versionKey),q:digest(query)},now=(d.now??(()=>new Date()))().getTime();
 return {offset:cursor?verifyCursor(d.cursorKey,'object-cursor',cursor,binding,now,{staleKeys:['p']}):0,next:(offset:number)=>signCursor(d.cursorKey,'object-cursor',binding,offset,now+600000)};
}
/** It only contains truly examined candidates, including when ACL filters part of a block. */
export async function trackingPage<T,U>(limit:number,start:number,fetch:(offset:number,size:number)=>Promise<T[]>,accept:(row:T)=>Promise<U|null>){
 let offset=start,more=true;const items:U[]=[];
 for(let block=0;block<10&&items.length<limit&&more;block++){
  const rows=await fetch(offset,limit);more=rows.length===limit;
  for(const row of rows){if(items.length>=limit){more=true;break;}offset++;const value=await accept(row);if(value!==null)items.push(value);}
 }
 return {items,offset,more};
}
