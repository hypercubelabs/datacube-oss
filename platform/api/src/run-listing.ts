// Union of public projections; no Jobs/Pipelines SQL crosses this composition.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { digest, assertValid, Refusal } from '@datacube/contracts-ts';
import type { RunListingItem, RunListingPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RunListingSource, ListingPosition, ListingWindow } from '@datacube/runs';
export interface RunFilters {name?:string;runAs?:string;type?:string;pipelineType?:string;errorCode?:string;status?:string;runId?:string;from?:string;to?:string;limit?:number;cursor?:string}
const invalid=()=>new Refusal(400,'invalid_schema');
const compare=(a:ListingPosition,b:ListingPosition)=>b.at.localeCompare(a.at)|| (a.id===b.id?0:a.id<b.id?1:-1)||(a.kind===b.kind?0:a.kind<b.kind?1:-1);
function matches(item:RunListingItem,q:RunFilters):boolean{
  if(q.status&&item.state!==q.status)return false;
  if(q.runId&&!item.ref.id.includes(q.runId))return false;
  if('type' in item)return (!q.name||item.name.toLowerCase().includes(q.name.toLowerCase()))&&(!q.type||q.type==='all'||q.type===item.type)&&(!q.pipelineType||q.pipelineType===item.pipelineType)&&(!q.runAs||q.runAs===item.runAs)&&(!q.errorCode||q.errorCode===item.errorCode);
  // type=all is 'All' of the Jobs & Pipelines Runs tab: only job and pipeline executions (as in reference); without type, the general list includes the others.
  return !q.name&&!q.runAs&&!q.type&&!q.pipelineType&&(!q.errorCode||q.errorCode===item.failure?.code);
}
export async function listRunActivities(s:TenantSession,i:ResolvedIdentity,sources:RunListingSource[],q:RunFilters,key:Uint8Array|string,now:Date,requestId:string):Promise<RunListingPage>{
  const limit=q.limit??25;
  if(!Number.isInteger(limit)||limit<1||limit>200)throw invalid();
  for(const date of [q.from,q.to])if(date!==undefined&&(!/^\d{4}-\d\d-\d\dT/.test(date)||!Number.isFinite(Date.parse(date))))throw invalid();
  if(q.from&&q.to&&Date.parse(q.from)>Date.parse(q.to))throw invalid();
  const {cursor:_,...filter}=q;
  const binding=digest({tenant:s.tenantId,principal:i.principal.subjectId,kind:i.principal.subjectKind,workspace:i.principal.workspaceId,groups:[...i.principal.groups].sort(),purpose:i.principal.purpose,delegate:i.delegate,filter,order:'created-ms,id,kind:desc'});
  let position:ListingPosition|null=null,window:ListingWindow={from:q.from?new Date(q.from).toISOString():new Date(now.getTime()-60*86400000).toISOString(),to:q.to?new Date(q.to).toISOString():now.toISOString()};
  // The position may belong to a denied line: authenticate without ciphering would leak ID/data.
  const cipherKey=createHash('sha256').update('run-listing/v1\n').update(key).digest();
  if(q.cursor){
    try{
      if(q.cursor.length>2048)throw invalid();
      if(!/^[A-Za-z0-9_-]+$/.test(q.cursor))throw invalid();
      const data=Buffer.from(q.cursor,'base64url');if(data.length<29)throw invalid();
      const decipher=createDecipheriv('aes-256-gcm',cipherKey,data.subarray(0,12));decipher.setAuthTag(data.subarray(12,28));
      const saved=JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString());
      if(saved.binding!==binding||saved.expires<now.getTime()||!saved.position||!sources.some(x=>x.kind===saved.position.kind))throw invalid();
      position=saved.position;window=saved.window;
    }catch{throw invalid();}
  }
  // With a name filter, Run as, type or type of pipeline, physical execution (without name or type) never goes on matches(): read
  // this source only spent the page blocks and returned almost empty pages with cursor (the Runs tab showed 1 run per page).
  const wanted=q.name||q.runAs||q.type||q.pipelineType?sources.filter(x=>x.kind!=='run'):sources;
  const items:RunListingItem[]=[];
  let more=false;
  for(let block=0;block<10&&items.length<limit;block++){
    // Serial: the same tenant/identidade connection should not receive competing operations.
    const candidates=[];
    for(const source of wanted)candidates.push(...await source.scan(s,i,position,window,limit,{requestId}));
    candidates.sort((a,b)=>compare(a.position,b.position));
    const batch=candidates.slice(0,limit);
    more=candidates.length>=limit;
    for(let n=0;n<batch.length;n++){
      const candidate=batch[n]!;
      const item=await candidate.read();position=candidate.position;
      if(item&&matches(item,q))items.push(item);
      if(items.length===limit){more=more||n<batch.length-1;break;}
    }
    if(!more)break;
  }
  let nextCursor:string|null=null;
  if(more&&position){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',cipherKey,iv);const data=Buffer.concat([cipher.update(JSON.stringify({binding,position,window,expires:now.getTime()+600000})),cipher.final()]);nextCursor=Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');}
  return assertValid('RunListingPage',{items,nextCursor});
}
export async function resolveRunActivity(s:TenantSession,i:ResolvedIdentity,sources:RunListingSource[],id:string,kind:string|undefined,requestId:string){
  const matches=[];
  for(const source of sources){if(kind&&kind!==source.kind)continue;const item=await source.get(s,i,id,{requestId});if(item)matches.push({source,item});}
  if(matches.length>1)throw new Refusal(409,'revision_conflict');
  return matches[0]??null;
}
