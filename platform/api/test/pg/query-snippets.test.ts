// DAT-287: HTTP and actual PostgreSQL; no usage installation is selected.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers';
import type {TestDb} from '@datacube/db/pg-helpers';
import {createIdentityService,grantMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createSearchService} from '@datacube/search';
import {adminContext} from '@datacube/runs/testing';
import {isValid} from '@datacube/contracts-ts';
import {buildApp} from '../../src/index.ts';
import type {FastifyInstance} from 'fastify';

let db:TestDb,idp:TestIdp,api:FastifyInstance;
const errors:unknown[]=[],A='snippets-a',B='snippets-b',WS='ws-1';
const draft={trigger:'filter_amount',description:'Filtro de teste',code:'WHERE amount > ${1:100}'};
const token=(sub='ana',tenant=A)=>idp.token({sub,tenant,workspace:sub==='other-workspace'?'ws-2':WS,scope:'datacube.read'});
async function call(method:'GET'|'POST'|'PUT'|'DELETE',url:string,auth:string|null,body?:unknown,headers:Record<string,string>={}){
 const r=await api.inject({method,url,headers:{...(auth?{authorization:'Bearer '+auth}:{}),...headers},...(body!==undefined?{payload:body as object}:{})});
 return {status:r.statusCode,body:r.json(),etag:r.headers.etag};
}
const write=(key:string,revision?:number)=>({'idempotency-key':key,...(revision?{'if-match':`"${revision}"`}:{})});
before(async()=>{
 db=await createTestDb();const app=db.openApp();idp=await TestIdp.start();const policyKey=randomBytes(32);
 api=buildApp({context:{readiness:[],db:app,security:{identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policyKey}),policy:{versionKey:policyKey}}},onError:e=>errors.push(e)});
 for(const tenant of [A,B])await app.withTenant(tenant,async s=>{for(const subjectId of ['ana','bob'])await grantMembership(s,{actor:adminContext(tenant,WS).actor,requestId:'setup'},{workspaceId:WS,subjectId,subjectKind:'human',groups:[]});});
 await app.withTenant(A,s=>grantMembership(s,{actor:adminContext(A,'ws-2').actor,requestId:'setup'},{workspaceId:'ws-2',subjectId:'other-workspace',subjectKind:'human',groups:[]}));
});
after(async()=>{await api?.close();await idp?.stop();await db?.drop();assert.deepEqual(errors,[]);});

test('HTTP snippets: authentication, CRUD, CAS, current replay, pagination and restoration',async()=>{
 for(const [m,p] of [['GET','/v1/query-snippets'],['GET','/v1/query-snippets/missing'],['POST','/v1/query-snippets'],['PUT','/v1/query-snippets/missing'],['DELETE','/v1/query-snippets/missing'],['POST','/v1/query-snippets/missing/restore']] as const)assert.equal((await call(m,p,null)).status,401);
 const spec=JSON.parse(readFileSync(new URL('../../../../contracts/v1/openapi.json',import.meta.url),'utf8'));
 for(const [method,path] of [['get','/v1/query-snippets'],['get','/v1/query-snippets/{id}'],['post','/v1/query-snippets'],['put','/v1/query-snippets/{id}'],['delete','/v1/query-snippets/{id}'],['post','/v1/query-snippets/{id}/restore']] as const){const op=spec.paths[path][method];assert.equal(op['x-implementation-status'],'implemented');const parameters=op.parameters.map((p:{$ref?:string;name?:string;in?:string})=>p.$ref??p.in+':'+p.name);assert.equal(new Set(parameters).size,parameters.length);assert.ok(op.responses[method==='post'&&path==='/v1/query-snippets'?'201':'200'].content['application/json'].schema.$ref);}
 const auth=await token();
 assert.equal((await call('POST','/v1/query-snippets',auth,draft)).status,400);
 assert.equal((await call('POST','/v1/query-snippets',auth,{...draft,ownerSubjectId:'bob'},write('bad-owner'))).status,400);
 const made=await call('POST','/v1/query-snippets',auth,draft,write('create'));
 assert.equal(made.status,201);assert.equal(made.etag,'"1"');assert.ok(isValid('QuerySnippet',made.body));
 const path='/v1/query-snippets/'+made.body.id;
 assert.equal((await call('POST','/v1/query-snippets',auth,draft,write('create'))).body.id,made.body.id);
 assert.equal((await call('POST','/v1/query-snippets',auth,{...draft,description:'other'},write('create'))).status,409);
 assert.equal((await call('POST','/v1/query-snippets',auth,draft,write('duplicate'))).status,409);
 assert.equal((await call('PUT',path,auth,draft,write('no-match'))).status,400);
 const changed=await call('PUT',path,auth,{...draft,code:'WHERE amount > ${1:200}'},write('edit',1));
 assert.equal(changed.status,200);assert.equal(changed.etag,'"2"');
 assert.equal((await call('PUT',path,auth,draft,write('stale',1))).status,409);
 const replay=await call('POST','/v1/query-snippets',auth,draft,write('create'));assert.equal(replay.body.revision,2);assert.equal(replay.body.code,changed.body.code);
 await call('POST','/v1/query-snippets',auth,{...draft,trigger:'z_second'},write('second'));
 const page=await call('GET','/v1/query-snippets?limit=1',auth);assert.equal(page.status,200,JSON.stringify(page.body));assert.equal(page.body.items.length,1);assert.ok(page.body.nextCursor);assert.ok(isValid('QuerySnippetPage',page.body));
 const next=await call('GET','/v1/query-snippets?limit=1&cursor='+encodeURIComponent(page.body.nextCursor),auth);assert.equal(next.body.items.length,1);assert.notEqual(next.body.items[0].id,page.body.items[0].id);
 assert.equal((await call('GET','/v1/query-snippets?prefix=filter_',auth)).body.items.length,1);
 const removed=await call('DELETE',path,auth,undefined,write('delete',2));assert.equal(removed.status,200);assert.ok(isValid('QuerySnippet',removed.body));assert.ok(removed.body.deletedAt);assert.equal(removed.body.revision,3);
 assert.equal((await call('DELETE',path,auth,undefined,write('delete',2))).body.revision,3);
 assert.equal((await call('GET','/v1/query-snippets?prefix=filter_',auth)).body.items.length,0);
 assert.equal((await call('GET','/v1/query-snippets?includeDeleted=true&prefix=filter_',auth)).body.items.length,1);
 assert.equal((await call('POST',path+'/restore',auth,undefined,write('restore',3))).body.deletedAt,null);
});

test('Real permissions: private, share, refuse writing, revoke and isolate tenant/workspace/cursor/replay',async()=>{
 const ana=await token(),bob=await token('bob'),foreign=await token('ana',B),otherWs=await token('other-workspace');
 const made=await call('POST','/v1/query-snippets',ana,{...draft,trigger:'private_acl'},write('acl-create'));const id=made.body.id,path='/v1/query-snippets/'+id;
 for(const who of [bob,foreign,otherWs]){
  const unavailable=await call('GET',path,who);assert.equal(unavailable.status,404,JSON.stringify(unavailable.body));
  assert.equal((await call('GET','/v1/query-snippets?prefix=private_acl',who)).body.items.length,0);
  assert.equal((await call('PUT',path,who,draft,write('refused-edit',1))).status,404);
  assert.equal((await call('DELETE',path,who,undefined,write('refused-delete',1))).status,404);
 }
 const permissions='/v1/permissions/query_snippet/'+id;
 const current=await call('GET',permissions,ana);assert.equal(current.status,200);
 const grant=await call('PUT',permissions,ana,{changes:[{principal:{kind:'human',id:'bob'},level:'view'}]},{...write('share'), 'if-match':current.etag!});assert.equal(grant.status,200);
 const visible=await call('GET',path,bob);assert.equal(visible.status,200);assert.equal(visible.body.canEdit,false);assert.equal(visible.body.canDelete,false);
 assert.equal((await call('PUT',path,bob,draft,write('viewer-edit',1))).status,404);
 const edit=await call('PUT',permissions,ana,{changes:[{principal:{kind:'human',id:'bob'},level:'edit'}]},{...write('edit-share'),'if-match':grant.etag!});assert.equal(edit.status,200);
 const changed=await call('PUT',path,bob,{...draft,trigger:'private_acl',description:'Shared edit'},write('bob-edit',1));assert.equal(changed.status,200);
 assert.equal((await call('DELETE',path,bob,undefined,write('editor-delete',2))).status,404);
 const page=await call('GET','/v1/query-snippets?limit=1',ana);assert.ok(page.body.nextCursor);
 assert.equal((await call('GET','/v1/query-snippets?limit=1&cursor='+encodeURIComponent(page.body.nextCursor),bob)).status,400);
 const fresh=await call('GET',permissions,ana);
 const revoke=await call('PUT',permissions,ana,{changes:[{principal:{kind:'human',id:'bob'},level:null}]},{...write('revoke'),'if-match':fresh.etag!});assert.equal(revoke.status,200);
 assert.equal((await call('GET',path,bob)).status,404);
 assert.equal((await call('PUT',path,bob,{...draft,trigger:'private_acl',description:'Shared edit'},write('bob-edit',1))).status,404);
 assert.equal((await call('GET','/v1/query-snippets?prefix=private_acl',bob)).body.items.length,0);
 const audit=await db.admin.query("SELECT payload_digest FROM fundacao.audit WHERE tenant_id=$1 AND resource_id=$2",[A,id]);assert.ok(audit.rows.length);assert.ok(audit.rows.every(r=>/^sha256:[a-f0-9]{64}$/.test(r.payload_digest)));
});

test('migration: FORCE RLS no owner, tenant not refused and preserved data',async()=>{
 const flags=(await db.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='transformacao.query_snippets'::regclass")).rows[0];assert.deepEqual(flags,{relrowsecurity:true,relforcerowsecurity:true});
 const client=await db.admin.connect();
 try{await client.query('BEGIN');await client.query('SET LOCAL ROLE transformacao_owner');assert.equal((await client.query('SELECT * FROM transformacao.query_snippets')).rowCount,0);await client.query("SELECT set_config('app.tenant_id',$1,true)",[B]);assert.equal((await client.query('SELECT * FROM transformacao.query_snippets')).rowCount,0);await assert.rejects(client.query('INSERT INTO transformacao.query_snippets(tenant_id,workspace_id,snippet_id,owner_subject_id,trigger,description,code) VALUES($1,$2,$3,$4,$5,$6,$7)',[A,WS,'bad','ana','bad','','SELECT 1']),/row-level security/);}
 finally{await client.query('ROLLBACK');client.release();}
 assert.ok(Number((await db.admin.query('SELECT count(*) FROM transformacao.query_snippets WHERE tenant_id=$1',[A])).rows[0].count)>0);
});
