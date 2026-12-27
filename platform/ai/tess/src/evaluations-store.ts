import {randomUUID} from 'node:crypto';
import {assertIdempotencyKey,beginIdempotent,finishIdempotent} from '@datacube/catalog';
import {digest} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {pagination} from './logic-store.ts';
import type {PageQuery} from './logic-store.ts';
import {privateScope,ref,missing,conflict,checked} from './evaluations-types.ts';
import type {Options,Definition} from './evaluations-types.ts';

type SuiteRow={evaluation_id:string;definition:Definition;revision:number;created_at:Date;updated_at:Date};
export function createEvaluationStore(options:Options){
  const view=(s:TenantSession,i:ResolvedIdentity,r:SuiteRow)=>({ref:ref(s,i,'evaluation',r.evaluation_id,r.revision),
    revision:r.revision,definition:r.definition,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()});
  async function row(s:TenantSession,i:ResolvedIdentity,id:string,lock=false){
    const r=(await s.query<SuiteRow>(`SELECT * FROM tess.evaluations WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_id=$4 ${lock?'FOR UPDATE':''}`,
      [...privateScope(s,i),id])).rows[0];
    if(!r)throw missing();return r;
  }
  async function get(s:TenantSession,i:ResolvedIdentity,id:string){return view(s,i,await row(s,i,id));}
  async function list(s:TenantSession,i:ResolvedIdentity,q:PageQuery&{targetKind?:string;targetId?:string}={}){
    const scope=privateScope(s,i),page=pagination(options,s,i,'evaluations:'+digest({kind:q.targetKind??null,id:q.targetId??null}),q);
    const rows=(await s.query<SuiteRow>(`SELECT * FROM tess.evaluations WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND ($6::text IS NULL OR definition->'target'->>'kind'=$6) AND ($7::text IS NULL OR definition->'target'->>'id'=$7) ORDER BY evaluation_id LIMIT $4 OFFSET $5`,
      [...scope,page.limit+1,page.offset,q.targetKind??null,q.targetId??null])).rows;
    return {items:rows.slice(0,page.limit).map(r=>view(s,i,r)),nextCursor:page.next(rows.length>page.limit)};
  }
  async function create(s:TenantSession,i:ResolvedIdentity,input:unknown,key:string){
    const scope=privateScope(s,i);assertIdempotencyKey(key);const definition=checked(input);
    const op='evaluation.create',hash=digest({workspace:i.principal.workspaceId,definition});
    const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
    if(prior.replay)return get(s,i,prior.replay.id);
    const id=randomUUID();
    await s.query('INSERT INTO tess.evaluations(tenant_id,workspace_id,subject_id,evaluation_id,definition) VALUES($1,$2,$3,$4,$5)',[...scope,id,JSON.stringify(definition)]);
    await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});return get(s,i,id);
  }
  async function update(s:TenantSession,i:ResolvedIdentity,id:string,input:unknown,expected:number,key:string){
    const scope=privateScope(s,i);assertIdempotencyKey(key);const definition=checked(input);
    const op='evaluation.save',hash=digest({workspace:i.principal.workspaceId,id,expected,definition});
    const prior=await beginIdempotent<{id:string}>(s,i.principal.subjectId,op,key,hash);
    if(prior.replay)return get(s,i,prior.replay.id);
    if((await row(s,i,id,true)).revision!==expected)throw conflict();
    await s.query('UPDATE tess.evaluations SET definition=$5,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_id=$4',
      [...scope,id,JSON.stringify(definition)]);
    await finishIdempotent(s,i.principal.subjectId,op,key,hash,{id});return get(s,i,id);
  }
  return {row,get,list,create,update};
}
