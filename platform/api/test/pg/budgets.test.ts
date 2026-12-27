import test,{before,after} from 'node:test'; import assert from 'node:assert/strict'; import {randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers'; import type {TestDb} from '@datacube/db/pg-helpers'; import type {Database} from '@datacube/db';
import {createIdentityService,grantMembership} from '@datacube/identity'; import {TestIdp} from '@datacube/identity/testing'; import {createSearchService} from '@datacube/search'; import {publishPolicy} from '@datacube/policy'; import {adminContext} from '@datacube/runs/testing'; import {buildApp} from '../../src/app.ts'; import budgets,{parseBudget,budgetsTick,budgetEvent} from '../../src/modules/budgets.ts'; import type {FastifyInstance} from 'fastify'; import type {ApiContext} from '../../src/module.ts';
const T='budget-tenant', WS='budget-ws'; let db:TestDb, app:Database,idp:TestIdp,api:FastifyInstance; const token:Record<string,string>={}; const errors:unknown[]=[];
const mails:{to:string[];source:any;key:string}[]=[]; let smtp=true;
const ctx={notifications:{async enqueueMail(_s:unknown,i:any,body:any,key:string){if(!smtp)throw Object.assign(new (await import('@datacube/contracts-ts')).Refusal(422,'capability_unsupported'));mails.push({...body,key,who:i.principal.subjectId});return {id:'d'+mails.length};}}} as unknown as ApiContext;
let n=0; const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,who?:string,body?:unknown,etag?:string)=>api.inject({method,url,headers:{...(who?{authorization:`Bearer ${token[who]}`}:{}),...(method==='GET'?{}:{'idempotency-key':'k'+(++n)}),...(etag?{'if-match':etag}:{})},...(body!==undefined?{payload:body as object}:{})});
const ref=(kind:string,id:string)=>JSON.stringify({tenantId:T,workspaceId:WS,kind,id,version:'v1'});
async function tess(id:string,cost:number|null,at=new Date()){
 await db.admin.query('SET session_replication_role = replica');
 try{await db.admin.query(`INSERT INTO tess.invocations (tenant_id, workspace_id, invocation_id, mode, requester_id, request_id, agent, conversation, prompt_template, prompt_digest, parameters, sources, memory_ids, policy_version, budget, provider, model, reproducibility, routing, usage, state, created_at)
  VALUES ($1, $2, $3, 'ask', 'admin', 'req-1', $4, $4, $4, $5, '{}', '[]', '[]', 'pv1', '{}', $4, $4, 'pinned', '{}', $6, 'failed', $7)`,[T,WS,id,ref('agent','a'),`sha256:${'a'.repeat(64)}`,JSON.stringify({inputTokens:1,outputTokens:1,costUsd:cost===null?null:String(cost),costKind:cost===null?'not_measured':'observed'}),at]);}
 finally{await db.admin.query('SET session_replication_role = DEFAULT');}
}
before(async()=>{db=await createTestDb();app=db.openApp(6);idp=await TestIdp.start();const key=randomBytes(32);
 await app.withTenant(T,async s=>{const c=adminContext(T,WS);for(const [id,groups] of [['admin',['admin']],['plain',[]]] as [string,string[]][])await grantMembership(s,c,{workspaceId:WS,subjectId:id,subjectKind:'human',groups});await publishPolicy(s,c,{policyId:'admin-project',workspaceId:WS,subject:{kind:'human',id:'admin'},resource:{kind:'project',id:WS},operations:['read','write']});});
 for(const who of ['admin','plain'])token[who]=await idp.token({sub:who,tenant:T,workspace:WS,scope:'datacube.read datacube.write'});
 api=buildApp({modules:[budgets],context:{...ctx,readiness:[],db:app,security:{identity:createIdentityService({config:idp.config()}),policy:{versionKey:key},search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:key})}},onError:e=>errors.push(e)});});
after(async()=>{await api.close();await idp.stop();await db.drop();assert.deepEqual(errors,[]);});

test('parseBudget normalizes values and e-mails, orders and refuses repeated limit, zero or more than four',()=>{
 assert.deepEqual(parseBudget({name:' Tess ',thresholds:[{amountUsd:'100',emails:['Sales@Example.com','sales@example.com']},{amountUsd:'50.5',emails:[]}]}),{name:'Tess',thresholds:[{amountUsd:'50.50',emails:[]},{amountUsd:'100.00',emails:['sales@example.com']}]});
 for(const bad of [{name:'x',thresholds:[{amountUsd:'10',emails:[]},{amountUsd:'10.00',emails:[]}]},{name:'x',thresholds:[{amountUsd:'0',emails:[]}]},{name:'  ',thresholds:[{amountUsd:'1',emails:[]}]},{name:'x',thresholds:[1,2,3,4,5].map(v=>({amountUsd:String(v),emails:[]}))}])assert.throws(()=>parseBudget(bad));
});

test('Budgets: admin only; create, read with month\'s expense, edit with If-Match and delete',async()=>{
 assert.equal((await call('GET','/v1/budgets')).statusCode,401);
 assert.equal((await call('GET','/v1/budgets','plain')).statusCode,404);
 assert.equal((await call('POST','/v1/budgets','plain',{name:'x',thresholds:[{amountUsd:'1',emails:[]}]})).statusCode,404);
 assert.equal((await call('POST','/v1/budgets','admin',{name:'x',thresholds:[]})).statusCode,400);
 await tess('i1',1.25);await tess('i2',null);
 const made=await call('POST','/v1/budgets','admin',{name:'Tess do mês',thresholds:[{amountUsd:'10',emails:['finance@example.com']}]});
 assert.equal(made.statusCode,201,made.body);const b=made.json();
 assert.equal(b.spentUsd,1.25);assert.equal(b.measured,true);assert.equal(b.month,new Date().toISOString().slice(0,7));assert.equal(b.daily.at(-1).date,new Date().toISOString().slice(0,10));assert.equal(b.daily.at(-1).spentUsd,1.25);
 const list=(await call('GET','/v1/budgets','admin')).json();assert.equal(list.items.length,1);assert.equal(list.items[0].id,b.id);
 assert.equal((await call('PUT',`/v1/budgets/${b.id}`,'admin',{name:'Novo',thresholds:[{amountUsd:'5',emails:[]}]},'"'+'0'.repeat(64)+'"')).statusCode,409);
 const put=await call('PUT',`/v1/budgets/${b.id}`,'admin',{name:'Novo',thresholds:[{amountUsd:'5',emails:[]},{amountUsd:'1',emails:['ops@example.com']}]},b.etag);
 assert.equal(put.statusCode,200,put.body);assert.equal(put.json().revision,2);assert.deepEqual(put.json().thresholds.map((t:any)=>t.amountUsd),['1.00','5.00']);
 const gone=await call('DELETE',`/v1/budgets/${b.id}`,'admin',undefined,put.json().etag);assert.equal(gone.statusCode,200,gone.body);
 assert.equal((await call('GET',`/v1/budgets/${b.id}`,'admin')).statusCode,404);
 const audit=await db.admin.query("SELECT operation,decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'operacao.budget.%' ORDER BY 1",[T]);
 for(const op of ['create','update','delete'])assert.ok(audit.rows.some(r=>r.operation===`operacao.budget.${op}`&&r.decision==='allowed'),op);
});

test('warning: each past limit warns once in the month; without SMTP try again after 1 h; without e-mail does not warn',async()=>{
 const made=(await call('POST','/v1/budgets','admin',{name:'Aviso',thresholds:[{amountUsd:'1',emails:['a@example.com']},{amountUsd:'2',emails:[]},{amountUsd:'100',emails:['b@example.com']}]})).json();
 // Spend of the month: 1.25 (previous test). It passed from 1 (avisa) and 2? No. 100? No.
 mails.length=0;smtp=false;const t0=new Date();
 await app.withTenant(T,s=>budgetsTick(ctx,s,{requestId:'t'},t0));
 assert.equal(mails.length,0);
 await app.withTenant(T,s=>budgetsTick(ctx,s,{requestId:'t'},new Date(t0.getTime()+60_000)));
 smtp=true;await app.withTenant(T,s=>budgetsTick(ctx,s,{requestId:'t'},new Date(t0.getTime()+120_000)));
 assert.equal(mails.length,0,'wait 1 h before trying again');
 await app.withTenant(T,s=>budgetsTick(ctx,s,{requestId:'t'},new Date(t0.getTime()+3_700_000)));
 assert.equal(mails.length,1);assert.deepEqual(mails[0]!.to,['a@example.com']);assert.equal(mails[0]!.source.kind,'budget');assert.equal(mails[0]!.source.id,made.id);assert.equal(mails[0]!.source.runId,`${made.month}:1.00`);
 await tess('i3',1);
 await app.withTenant(T,s=>budgetsTick(ctx,s,{requestId:'t'},new Date(t0.getTime()+3_800_000)));
 assert.equal(mails.length,1,'2,25 is over 2, but this limit has no e-mail; 1 has already warned');
 // e-mail reads the name and limit at the time; those who are not administrators do not read.
 const who=(sub:string,groups:string[])=>({principal:{tenantId:T,workspaceId:WS,subjectId:sub,subjectKind:'human',groups,purpose:'p',sessionExpiresAt:new Date(Date.now()+60_000).toISOString()},delegate:null}) as any;
 const ev=await app.withTenant(T,s=>budgetEvent(s,who('admin',['admin']),made.id,`${made.month}:1.00`));
 assert.deepEqual(ev,{name:'Aviso',state:`${made.month}: spend $2.25 passed $1.00`});
 assert.equal(await app.withTenant(T,s=>budgetEvent(s,who('plain',[]),made.id,`${made.month}:1.00`)),null);
 assert.equal(await app.withTenant(T,s=>budgetEvent(s,who('admin',['admin']),made.id,`${made.month}:3.00`)),null);
});
