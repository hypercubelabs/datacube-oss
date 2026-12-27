import test,{before,after} from 'node:test'; import assert from 'node:assert/strict'; import {randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers'; import type {TestDb} from '@datacube/db/pg-helpers'; import type {Database} from '@datacube/db';
import {createIdentityService,grantMembership} from '@datacube/identity'; import {TestIdp} from '@datacube/identity/testing'; import {createSearchService} from '@datacube/search'; import {publishPolicy} from '@datacube/policy'; import {adminContext} from '@datacube/runs/testing'; import {buildApp} from '../../src/app.ts'; import usage,{parseDays} from '../../src/modules/usage.ts'; import session from '../../src/modules/session.ts'; import settings from '../../src/modules/settings.ts'; import type {FastifyInstance} from 'fastify';
const T='usage-tenant', WS='usage-ws'; let db:TestDb, app:Database,idp:TestIdp,api:FastifyInstance; const token:Record<string,string>={}; const errors:unknown[]=[];
const call=(url:string,who?:string)=>api.inject({method:'GET',url,headers:who?{authorization:`Bearer ${token[who]}`}:{}});
const day=(offset:number)=>new Date(Date.now()-offset*86400000).toISOString().slice(0,10);
const ref=(kind:string,id:string)=>JSON.stringify({tenantId:T,workspaceId:WS,kind,id,version:'v1'});
before(async()=>{db=await createTestDb();app=db.openApp(6);idp=await TestIdp.start();const key=randomBytes(32);
 await app.withTenant(T,async s=>{const c=adminContext(T,WS);for(const [id,groups] of [['admin',['admin']],['plain',[]]] as [string,string[]][])await grantMembership(s,c,{workspaceId:WS,subjectId:id,subjectKind:'human',groups});await publishPolicy(s,c,{policyId:'admin-project',workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind:'project',id:WS},operations:['read']});});
 for(const who of ['admin','plain'])token[who]=await idp.token({sub:who,tenant:T,workspace:WS,scope:'datacube.read'});
 api=buildApp({modules:[usage,session,settings],context:{readiness:[],db:app,security:{identity:createIdentityService({config:idp.config()}),policy:{versionKey:key},search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:key})}},onError:e=>errors.push(e)});});
after(async()=>{await api.close();await idp.stop();await db.drop();assert.deepEqual(errors,[]);});

test('parseDays takes 1 to 90 and refuses the rest',()=>{assert.equal(parseDays(undefined),30);assert.equal(parseDays('7'),7);for(const bad of ['0','91','abc','-1','1.5'])assert.throws(()=>parseDays(bad));});

test('Usage: admin only; one day per line; sums Tess processes and tokens/custo measured; another tenant does not appear',async()=>{
 assert.equal((await call('/v1/usage')).statusCode,401);
 assert.equal((await call('/v1/usage','plain')).statusCode,404);
 assert.equal((await call('/v1/usage?days=0','admin')).statusCode,400);
 const empty=await call('/v1/usage?days=7','admin');assert.equal(empty.statusCode,200,empty.body);
 const body=empty.json();assert.equal(body.days.length,7);assert.equal(body.to,day(0));assert.equal(body.from,day(6));
 assert.ok(body.days.every((d:any)=>d.queries===0&&d.tessCalls===0&&d.tessCostUsd===null&&d.computeHours===0));
 // Sow as superuser: two today processes (1:30 in total) and two calls from Tess (one without measurement), and one from another tenant.
 const now=new Date();const at=(h:number)=>new Date(now.getTime()-h*3600000).toISOString();
 for(const [tenant,id,from,to] of [[T,'p1',at(2),at(1)],[T,'p2',at(0.5),at(0)],['other',WS,at(3),at(0)]] as [string,string,string,string][])
  await db.admin.query(`INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,fingerprint,memory_bytes,state,created_at,heartbeat_at) VALUES($1,$2,$3,'pool','w','g1','fp',1024,'ready',$4,$5)`,[tenant,WS,id,from,to]);
 const inv=`INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids, policy_version, budget, provider, model, reproducibility, routing, usage, state)
  VALUES ($1, $2, $3, 'ask', 'admin', 'req-1', $4, $4, $4, $5, '{}', '[]', '[]', 'pv1', '{}', $4, $4, 'pinned', '{}', $6, 'failed')`;
 await db.admin.query('SET session_replication_role = replica');
 try{
  await db.admin.query(inv,[T,WS,'i1',ref('agent','a'),`sha256:${'a'.repeat(64)}`,JSON.stringify({inputTokens:1000,outputTokens:200,costUsd:'0.0123',costKind:'observed'})]);
  await db.admin.query(inv,[T,WS,'i2',ref('agent','a'),`sha256:${'a'.repeat(64)}`,JSON.stringify({inputTokens:null,outputTokens:null,costUsd:null,costKind:'not_measured'})]);
  await db.admin.query(inv,['other',WS,'i3',ref('agent','a'),`sha256:${'a'.repeat(64)}`,JSON.stringify({inputTokens:5,outputTokens:5,costUsd:9,costKind:'measured'})]);
 }finally{await db.admin.query('SET session_replication_role = DEFAULT');}
 const full=(await call('/v1/usage?days=7','admin')).json();const last=full.days.at(-1);
 // Processes created yesterday near meia-noite UTC fall the day before; the total of the week is what matters.
 const hours=full.days.reduce((a:number,d:any)=>a+d.computeHours,0);assert.ok(Math.abs(hours-1.5)<0.01,`horas ${hours}`);
 assert.equal(last.date,day(0));assert.equal(last.tessCalls,2);assert.equal(last.tessInputTokens,1000);assert.equal(last.tessOutputTokens,200);assert.equal(last.tessCostUsd,0.0123);
 const audit=await db.admin.query("SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation='operacao.usage.read'",[T]);assert.ok(audit.rows.some(r=>r.decision==='denied'));
});

test('GET /v1/session brings the workspace name to any member',async()=>{
 const before=(await call('/v1/session','plain')).json();assert.equal(before.workspaceName,WS,'without configuration, the name is ID');
 await app.withTenant(T,s=>s.query(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,trash_retention_days,creation_permissions,revision,updated_by) VALUES($1,$2,'Teste Workspace','UTC','{"timeoutSeconds":300,"maxRows":10000}',30,'{}',2,'admin')`,[T,WS])).catch(async()=>{
  // Columns change over time: record the product path if the direct INSERT does not serve.
  const {writeWorkspaceSettings}=await import('../../../settings/src/service.ts');
  await app.withTenant(T,s=>writeWorkspaceSettings(s,WS,'admin',{name:'Teste Workspace',defaultTimezone:'UTC',queryLimits:{timeoutSeconds:300,maxRows:10000},trashRetentionDays:30,creationPermissions:{}} as any,1,'usage-test-name'));
 });
 const after=(await call('/v1/session','plain')).json();assert.equal(after.workspaceName,'Teste Workspace');
});
