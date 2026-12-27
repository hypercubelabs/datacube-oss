import {randomUUID} from 'node:crypto';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {digest} from '@datacube/contracts-ts';
import {signCursor,verifyCursor} from '@datacube/search';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {checked,scope,ref,privateIdentity,missing,bad,conflict} from './logic-types.ts';
import type {Context,LogicDefinition,Options} from './logic-types.ts';

type FunctionRow={logic_function_id:string;subject_id:string;definition:LogicDefinition;revision:number;created_at:Date;updated_at:Date};
type VersionRow={logic_function_id:string;version:number;definition:LogicDefinition;created_at:Date};
export type PageQuery={limit?:number;cursor?:string};
export function pagination(options:Options,s:TenantSession,i:ResolvedIdentity,kind:string,q:PageQuery){
  const limit=q.limit??50;
  if(!Number.isInteger(limit)||limit<1||limit>100)throw bad();
  const binding={t:s.tenantId,w:i.principal.workspaceId,s:i.principal.subjectId,u:kind,f:digest({limit})};
  const key=options.cursorKey;
  if(q.cursor&&!key)throw bad();
  const offset=q.cursor?verifyCursor(key!,'ontology-cursor',q.cursor,binding,Date.now()):0;
  return {limit,offset,next:(more:boolean)=>more&&key?signCursor(key,'ontology-cursor',binding,offset+limit,Math.min(Date.now()+300000,Date.parse(i.principal.sessionExpiresAt))):null};
}
export function createLogicStore(options:Options){
  const view=(s:TenantSession,i:ResolvedIdentity,r:FunctionRow)=>({ref:ref(s,i,'logic-function',r.logic_function_id,`r${r.revision}`),
    ownerSubjectId:r.subject_id,revision:r.revision,definition:r.definition,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()});
  const versionView=(s:TenantSession,i:ResolvedIdentity,r:VersionRow)=>({ref:ref(s,i,'logic-function-version',r.logic_function_id,`v${r.version}`),
    function:ref(s,i,'logic-function',r.logic_function_id,`v${r.version}`),version:r.version,definition:r.definition,publishedAt:r.created_at.toISOString()});
  async function row(s:TenantSession,i:ResolvedIdentity,id:string,lock=false){
    privateIdentity(i);
    const r=(await s.query<FunctionRow>(`SELECT * FROM tess.logic_functions WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3 AND subject_id=$4 ${lock?'FOR UPDATE':''}`,
      [...scope(s,i),id,i.principal.subjectId])).rows[0];
    if(!r)throw missing();return r;
  }
  async function get(s:TenantSession,i:ResolvedIdentity,id:string,_ctx?:Context){return view(s,i,await row(s,i,id));}
  async function version(s:TenantSession,i:ResolvedIdentity,id:string,n:number){
    await row(s,i,id);
    const r=(await s.query<VersionRow>('SELECT * FROM tess.logic_versions WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3 AND version=$4 AND subject_id=$5',
      [...scope(s,i),id,n,i.principal.subjectId])).rows[0];
    if(!r)throw missing();return versionView(s,i,r);
  }
  async function create(s:TenantSession,i:ResolvedIdentity,input:unknown,key:string,_ctx?:Context){
    privateIdentity(i);assertIdempotencyKey(key);const definition=checked(input);
    const op='logic.create',hash=digest({workspace:i.principal.workspaceId,definition});
    const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
    if(prior.replay)return get(s,i,prior.replay.id);
    const id=randomUUID();
    await s.query('INSERT INTO tess.logic_functions(tenant_id,workspace_id,logic_function_id,subject_id,definition) VALUES($1,$2,$3,$4,$5)',
      [...scope(s,i),id,i.principal.subjectId,JSON.stringify(definition)]);
    await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});return get(s,i,id);
  }
  async function update(s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,expected:number,key:string,_ctx?:Context){
    privateIdentity(i);assertIdempotencyKey(key);const definition=checked(input);
    const op='logic.save',hash=digest({workspace:i.principal.workspaceId,id,expected,definition});
    const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
    if(prior.replay)return get(s,i,prior.replay.id);
    const current=await row(s,i,id,true);if(current.revision!==expected)throw conflict();
    await s.query('UPDATE tess.logic_functions SET definition=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3 AND subject_id=$4',
      [...scope(s,i),id,i.principal.subjectId,JSON.stringify(definition)]);
    await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});return get(s,i,id);
  }
  async function publish(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,key:string,_ctx?:Context){
    privateIdentity(i);assertIdempotencyKey(key);
    const op='logic.publish',hash=digest({workspace:i.principal.workspaceId,id,expected});
    const prior=await beginIdempotent<{id:string;version:number}>(s,i.principal.subjectId,op,key,hash);
    if(prior.replay)return version(s,i,id,prior.replay.version);
    const current=await row(s,i,id,true);if(current.revision!==expected)throw conflict();checked(current.definition,true);
    const n=(await s.query<{n:number}>('SELECT coalesce(max(version),0)+1 AS n FROM tess.logic_versions WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3',[...scope(s,i),id])).rows[0]!.n;
    await s.query('INSERT INTO tess.logic_versions(tenant_id,workspace_id,logic_function_id,version,subject_id,definition) VALUES($1,$2,$3,$4,$5,$6)',
      [...scope(s,i),id,n,i.principal.subjectId,JSON.stringify(current.definition)]);
    await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id,version:n});return version(s,i,id,n);
  }
  async function list(s:TenantSession,i:ResolvedIdentity,q:PageQuery={},_ctx?:Context){
    privateIdentity(i);const page=pagination(options,s,i,'logic-functions',q);
    const rows=(await s.query<FunctionRow>('SELECT * FROM tess.logic_functions WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 ORDER BY logic_function_id LIMIT $4 OFFSET $5',
      [...scope(s,i),i.principal.subjectId,page.limit+1,page.offset])).rows;
    return {items:rows.slice(0,page.limit).map(r=>view(s,i,r)),nextCursor:page.next(rows.length>page.limit)};
  }
  async function versions(s:TenantSession,i:ResolvedIdentity,id:string,q:PageQuery={},_ctx?:Context){
    await row(s,i,id);const page=pagination(options,s,i,'logic-versions:'+id,q);
    const rows=(await s.query<VersionRow>('SELECT * FROM tess.logic_versions WHERE tenant_id=$1 AND workspace_id=$2 AND logic_function_id=$3 AND subject_id=$4 ORDER BY version DESC LIMIT $5 OFFSET $6',
      [...scope(s,i),id,i.principal.subjectId,page.limit+1,page.offset])).rows;
    return {items:rows.slice(0,page.limit).map(r=>versionView(s,i,r)),nextCursor:page.next(rows.length>page.limit)};
  }
  return {get,row,version,create,update,publish,list,versions};
}
