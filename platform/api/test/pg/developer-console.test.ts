import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { grantMembership, revokeMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { buildWorld, A, B, WS1, installer } from './world.ts';
import type { World } from './world.ts';
let w:World, human:string, admin:string, other:string;
const all=['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'].map(family=>({family,access:'write'}));
const body=(scopes=all)=>({name:'Integração de teste',expiresAt:new Date(Date.now()+3600_000).toISOString(),scopes});
const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,token:string,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{authorization:`Bearer ${token}`,...headers},...(payload===undefined?{}:{payload:payload as object})});
async function issue(scopes=all,path='/v1/access-tokens',token=human){const match=path.startsWith('/v1/service-principals/')?(await call('GET',path.replace(/\/tokens$/,''),token)).json().etag:undefined;const result=await call('POST',path,token,body(scopes),{'idempotency-key':randomUUID(),...(match?{'if-match':match}:{})});assert.equal(result.statusCode,201,result.body);return result.json();}
before(async()=>{
 w=await buildWorld();human=await w.token();admin=await w.token({sub:'admin'});other=await w.token({sub:'bob'});
 await w.app.withTenant(A,async s=>{
  await grantMembership(s,{actor:installer(A),requestId:'setup'}, {workspaceId:WS1,subjectId:'admin',subjectKind:'human',groups:['admin']});
  await publishPolicy(s,{actor:installer(A),requestId:'setup'},{policyId:'ana-apps',workspaceId:WS1,subject:{kind:'human',id:'ana'},resource:{kind:'app'},operations:['create','read','write','publish','delete','grant']});
  await publishPolicy(s,{actor:installer(A),requestId:'setup'},{policyId:'admin-identity',workspaceId:WS1,subject:{kind:'human',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write']});
 });
});
after(async()=>{if(w){assert.deepEqual(w.unexpected,[]);await w.close();}});
test('PAT once, safe replay, owner and insulation, hash without secret in ledger/auditoria',async()=>{
 const input=body(),headers={'idempotency-key':'mint-once'};
 const first=await call('POST','/v1/access-tokens',human,input,headers);assert.equal(first.statusCode,201,first.body);
 const value=first.json(),secret=value.secret.split('.').at(-1),hash=createHash('sha256').update(secret).digest('hex');
 const replay=await call('POST','/v1/access-tokens',human,input,headers);assert.equal(replay.statusCode,200,replay.body);assert.equal(replay.json().secret,undefined);assert.equal(replay.json().token.id,value.token.id);
 assert.equal((await call('POST','/v1/access-tokens',human,{...input,name:'Outro'},headers)).statusCode,409);
 const list=await call('GET','/v1/access-tokens',human);assert.equal(list.statusCode,200);assert.ok(list.json().items.some((t:any)=>t.id===value.token.id));assert.ok(!list.body.includes(secret)&&!list.body.includes(hash));
 assert.ok(!(await call('GET','/v1/access-tokens',other)).json().items.some((t:any)=>t.id===value.token.id));
 assert.equal((await call('DELETE',`/v1/access-tokens/${value.token.id}`,other,undefined,{'if-match':value.token.etag,'idempotency-key':'foreign-delete'})).statusCode,404);
 const row=await w.testDb.admin.query('SELECT verifier FROM aplicacoes.credentials WHERE credential_id=$1',[value.token.id]);assert.equal(row.rows[0].verifier,hash);
 const ledger=JSON.stringify((await w.testDb.admin.query('SELECT receipt FROM fundacao.idempotency')).rows);assert.ok(!ledger.includes(secret)&&!ledger.includes(hash));
 const audits=JSON.stringify((await w.testDb.admin.query('SELECT * FROM fundacao.audit')).rows);assert.ok(!audits.includes(secret)&&!audits.includes(hash));
 assert.equal((await w.app.withTenant(B,s=>s.query('SELECT 1 FROM aplicacoes.credentials'))).rowCount,0);
 const session=await call('GET','/v1/session',value.secret);assert.equal(session.statusCode,200,session.body);assert.equal(session.json().authentication,'api-token');
 const wrong=value.secret.slice(0,-3)+'abc';assert.equal((await call('GET','/v1/session',wrong)).statusCode,401);
});
test('HTTP escopo/Approve refusals persist audit; write does not create access that the subject does not have',async()=>{
 const read=await issue([{family:'ontologia',access:'read'}]);
 const invalidQuery=await call('POST','/v1/objects:query',read.secret,{});assert.equal(invalidQuery.statusCode,400,invalidQuery.body);
 assert.equal((await call('GET','/v1/session',read.secret)).statusCode,403);
 const full=await issue();
 for(const path of ['/v1/action-proposals/proposal-a/approval','/v1/action-proposals/proposal-a/%61pproval','/v1/action-invocations','/v1/access-tokens','/v1/service-principals'])assert.equal((await call('POST',path,full.secret,{})).statusCode,403,path);
 const bob=await issue(all,'/v1/access-tokens',other);
 assert.equal((await call('POST','/v1/apps',bob.secret,{kind:'dashboard',title:'Sem grant',widgets:[]},{'idempotency-key':'bob-app'})).statusCode,403);
 const denied=await w.testDb.admin.query("SELECT count(*) FROM fundacao.audit WHERE operation='identity.api-token.authenticate' AND decision='denied'");assert.ok(Number(denied.rows[0].count)>=5);
});
test('revocation, expiration and membership stop in the next request; CAS and quota survive failure',async()=>{
 const value=await issue();
 assert.equal((await call('DELETE',`/v1/access-tokens/${value.token.id}`,human,undefined,{'idempotency-key':'stale-revoke','if-match':'"'+'0'.repeat(64)+'"'})).statusCode,409);
 const revoked=await call('DELETE',`/v1/access-tokens/${value.token.id}`,human,undefined,{'idempotency-key':'revoke','if-match':value.token.etag});assert.equal(revoked.statusCode,200,revoked.body);
 assert.equal((await call('GET','/v1/session',value.secret)).statusCode,401);
 const expired=await issue();await w.testDb.admin.query("UPDATE aplicacoes.credentials SET created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' WHERE credential_id=$1",[expired.token.id]);assert.equal((await call('GET','/v1/session',expired.secret)).statusCode,401);
 const member=await issue(all,'/v1/access-tokens',other);await w.app.withTenant(A,s=>revokeMembership(s,{actor:installer(A),requestId:'revoke-bob'},{workspaceId:WS1,subjectId:'bob'}));assert.equal((await call('GET','/v1/session',member.secret)).statusCode,403);
 const rate=await issue([{family:'ontologia',access:'read'}]);await w.testDb.admin.query('UPDATE aplicacoes.credentials SET rate_window=floor(extract(epoch FROM clock_timestamp())/60)::bigint,rate_count=119 WHERE credential_id=$1',[rate.token.id]);
 assert.equal((await call('POST','/v1/objects:query',rate.secret,{})).statusCode,400);
 const limited=await call('POST','/v1/objects:query',rate.secret,{});assert.equal(limited.statusCode,429,limited.body);assert.equal(limited.headers['retry-after'],'1');
 const state=await w.testDb.admin.query('SELECT rate_count FROM aplicacoes.credentials WHERE credential_id=$1',[rate.token.id]);assert.equal(state.rows[0].rate_count,121);
});
test('Canon service without grants; compartilhar/revogar via PermissionsRequest service and revoke service',async()=>{
 assert.equal((await call('POST','/v1/service-principals',human,{name:'Recusado'},{'idempotency-key':'nonadmin'})).statusCode,404);
 const created=await call('POST','/v1/service-principals',admin,{name:'Consumidor'},{'idempotency-key':'service'});assert.equal(created.statusCode,201,created.body);const service=created.json();
 const createdApp=await call('POST','/v1/apps',human,{kind:'dashboard',title:'Documento compartilhado',widgets:[]},{'idempotency-key':'app'});assert.equal(createdApp.statusCode,201,createdApp.body);const id=createdApp.json().application.ref.id;
 const token=await issue(all,`/v1/service-principals/${service.id}/tokens`,admin);
 assert.equal((await call('GET',`/v1/apps/${id}`,token.secret)).statusCode,404);
 const perms=await call('GET',`/v1/permissions/app/${id}`,human);assert.equal(perms.statusCode,200,perms.body);
 const grant=await call('PUT',`/v1/permissions/app/${id}`,human,{changes:[{principal:{kind:'service',id:service.id},level:'view'}]},{'idempotency-key':'grant-service','if-match':perms.json().etag});assert.equal(grant.statusCode,200,grant.body);
 assert.equal((await call('GET',`/v1/apps/${id}`,token.secret)).statusCode,200);
 const rule=grant.json().grants.find((g:any)=>g.principal.id===service.id);assert.equal(rule.editable,true);
 const revoke=await call('PUT',`/v1/permissions/app/${id}`,human,{changes:[{principal:{kind:'service',id:service.id},policyId:rule.policyId,level:null}]},{'idempotency-key':'revoke-service-grant','if-match':grant.json().etag});assert.equal(revoke.statusCode,200,revoke.body);
 assert.equal((await call('GET',`/v1/apps/${id}`,token.secret)).statusCode,404);
 const membership=await w.testDb.admin.query('SELECT groups FROM fundacao.memberships WHERE subject_id=$1',[service.id]);assert.deepEqual(membership.rows[0].groups,[]);
 const removed=await call('DELETE',`/v1/service-principals/${service.id}`,admin,undefined,{'idempotency-key':'remove-service','if-match':service.etag});assert.equal(removed.statusCode,200,removed.body);assert.equal((await call('GET','/v1/session',token.secret)).statusCode,403);
 await w.app.withTenant(A,s=>publishPolicy(s,{actor:installer(A),requestId:'revoke-admin-policy'},{policyId:'admin-identity',workspaceId:WS1,subject:{kind:'human',id:'admin'},resource:{kind:'workspace-identity'},operations:['read','write'],expiresAt:new Date(0)}));
 assert.equal((await call('GET','/v1/service-principals',admin)).statusCode,404);
 assert.equal((await call('POST','/v1/service-principals',admin,{name:'Não permitido'},{'idempotency-key':'revoked-admin'})).statusCode,404);
 assert.equal((await call('POST',`/v1/service-principals/${service.id}/tokens`,admin,body(),{'idempotency-key':'revoked-admin-token'})).statusCode,404);
});
test('revocation between hook and business transaction is revalidated',async()=>{
 const value=await issue();const original=w.identity.resolve;let revoked=false;
 w.identity.resolve=async(s,t,r)=>{
  const result=await original(s,t,r);
  if(!revoked){revoked=true;await w.testDb.admin.query('UPDATE aplicacoes.credentials SET revoked_at=clock_timestamp(),revision=revision+1 WHERE credential_id=$1',[value.token.id]);}
  return result;
 };
 try{assert.equal((await call('GET','/v1/session',value.secret)).statusCode,401);}finally{w.identity.resolve=original;}
});
