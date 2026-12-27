import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createTestDb} from '@datacube/db/pg-helpers';
import type {TestDb} from '@datacube/db/pg-helpers';
import type {Database} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {grantMembership} from '@datacube/identity';
import {createPermissionsService,operationsFor,PermissionDenied,publishPolicy} from '@datacube/policy';
import {createSecrets,keyEntryOf} from '@datacube/secrets';
import {Refusal} from '@datacube/contracts-ts';
import {createNotificationsService,authorizeNotificationAdmin,notificationDestinationPermissionTarget} from '../../src/index.ts';
import {notificationVault} from '../../src/vault.ts';
import {createNotificationTransport,NotificationTransportError} from '../../src/transport.ts';
import {createNotificationScanner,createNotificationWorker} from '../../src/worker.ts';
let testDb:TestDb,db:Database;
const policy={versionKey:randomBytes(32)},ctx={requestId:'notifications-test'};
const identity=(tenant='a',ws='ws',who='ana',admin=true):ResolvedIdentity=>({principal:{tenantId:tenant,workspaceId:ws,subjectId:who,subjectKind:'human',groups:admin?['admin']:[],purpose:'interactive',sessionExpiresAt:'2099-01-01T00:00:00Z'},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const secretService=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}),vault=notificationVault(secretService);
const transport=createNotificationTransport({proxy:'http://localhost:8080',hosts:['notify.example.test:443']});
const source={read:async(_s:unknown,i:ResolvedIdentity,ref:{kind:string;id:string})=>i.principal.subjectId==='ana'&&ref.id==='allowed'?{name:'Alert',state:'triggered',link:'/#/alerts/allowed'}:null};
const service=createNotificationsService({policy,vault,transport,source});
const body={name:'Operations',type:'webhook',config:{type:'webhook',url:'https://notify.example.test/secret-sentinel-token'}};
const run=<T>(i:ResolvedIdentity,fn:(s:Parameters<Database['withTenant']>[1] extends (s:infer S)=>unknown?S:never)=>Promise<T>)=>db.withTenant(i.principal.tenantId,fn);
const denied=(e:unknown)=>e instanceof Refusal&&e.status===404;
before(async()=>{testDb=await createTestDb();db=testDb.openApp();for(const [tenant,ws] of [['a','ws'],['a','other'],['b','ws']])await db.withTenant(tenant!,async s=>{
 const i=identity(tenant,ws);await grantMembership(s,{actor:i.principal,requestId:'setup'},{workspaceId:ws!,subjectId:'ana',subjectKind:'human',groups:['admin']});
 await publishPolicy(s,{actor:i.principal,requestId:'setup'},{policyId:'workspace-admin',workspaceId:ws!,subject:{kind:'group',id:'admin'},resource:{kind:'project'},operations:['read','create','write','delete']});
});});
after(async()=>{await testDb?.drop();});

test('CRUD: safe, replay, conflict, CAS and pessoa/tenant/workspace insulation',async()=>{
 const i=identity();const created=await run(i,s=>service.create(s,i,body,'create',ctx));
 assert.equal((await run(i,s=>service.create(s,i,body,'create',ctx))).id,created.id);
 await assert.rejects(run(i,s=>service.create(s,i,{...body,name:'different'},'create',ctx)),(e:unknown)=>e instanceof Refusal&&e.code==='idempotency_conflict');
 assert.ok(!JSON.stringify(created).includes('secret-sentinel'));
 const stored=await testDb.admin.query('SELECT * FROM acoes.notification_destinations WHERE destination_id=$1',[created.id]);assert.ok(!JSON.stringify(stored.rows).includes('secret-sentinel'));
 const ciphertext=await testDb.admin.query('SELECT * FROM fundacao.secrets WHERE secret_id=$1',[`notification.${created.id}`]);assert.ok(!JSON.stringify(ciphertext.rows).includes('secret-sentinel'));
 assert.equal(await run(i,s=>secretService.lookup(s,'ws',stored.rows[0].secret_ref)),null);
 for(const outsider of [identity('b'),identity('a','other'),identity('a','ws','bob',false)])await assert.rejects(run(outsider,s=>service.get(s,outsider,created.id,ctx)),denied);
 const updated=await run(i,s=>service.update(s,i,created.id,{...body,name:'Renamed'},1,'edit',ctx));assert.equal(updated.revision,2);
 assert.equal((await run(i,s=>service.update(s,i,created.id,{...body,name:'Renamed'},1,'edit',ctx))).revision,2);
 await assert.rejects(run(i,s=>service.update(s,i,created.id,body,1,'stale',ctx)),(e:unknown)=>e instanceof Refusal&&e.code==='revision_conflict');
 await assert.rejects(run(i,s=>service.update(s,i,'missing',body,1,'missing',ctx)),denied);
 await run(i,s=>service.remove(s,i,created.id,2,'delete',ctx));await run(i,s=>service.remove(s,i,created.id,2,'delete',ctx));await assert.rejects(run(i,s=>service.get(s,i,created.id,ctx)),denied);
 const rls=await testDb.admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname LIKE 'notification_%' AND relkind='r'");assert.equal(rls.rows.length,3);assert.ok(rls.rows.every(r=>r.relrowsecurity&&r.relforcerowsecurity));
});
test('queue: authorized source, closed payload, retry/tentativas, durable limit rate and revocation before bytes',async()=>{
 const i=identity(),d=await run(i,s=>service.create(s,i,body,'queue-destination',ctx));
 await assert.rejects(run(i,s=>service.enqueue(s,i,{destinationId:d.id,source:{kind:'alert',id:'forbidden'}},'forbidden',ctx)),denied);
 await assert.rejects(run(i,s=>service.enqueue(s,i,{destinationId:d.id,source:{kind:'alert',id:'allowed'},rows:[['secret']]},'rows',ctx)),(e:unknown)=>e instanceof Refusal&&e.status===400);
 const queued=await run(i,s=>service.test(s,i,d.id,1,'test',ctx));assert.equal((await run(i,s=>service.test(s,i,d.id,1,'test',ctx))).id,queued.id);
 const scanner=createNotificationScanner({connectionString:testDb.systemUrl});let attempts=0,sent=0,revoked=false;
 const worker=createNotificationWorker({db,scanner,ratePerMinute:2,prepare:async(s,c,context)=>{
  if(revoked)throw new Refusal(404,'not_found');await authorizeNotificationAdmin(s,i,'write',context,policy);return{config:await vault.open(s,i.principal,context.requestId,c.secretRef),event:{name:'Datacube',state:'test',link:'/'}};
 },transport:{send:async(_config,event,hooks)=>{attempts++;await hooks.beforeSend();assert.deepEqual(Object.keys(event).sort(),['link','name','state']);if(attempts===1)throw new NotificationTransportError('network');sent++;}}});
 try{
  await worker.tick();let current=await run(i,s=>service.getDelivery(s,i,queued.id,ctx));assert.equal(current.state,'queued');assert.equal(current.attemptLog[0]!.errorCode,'network');
  await testDb.admin.query("UPDATE acoes.notification_deliveries SET next_at=clock_timestamp()-interval '1 second' WHERE delivery_id=$1",[queued.id]);await worker.tick();current=await run(i,s=>service.getDelivery(s,i,queued.id,ctx));assert.equal(current.state,'delivered');assert.equal(current.attemptLog.length,2);assert.equal(sent,1);
  const limited=await run(i,s=>service.test(s,i,d.id,1,'rate',ctx));await worker.tick();assert.equal((await run(i,s=>service.getDelivery(s,i,limited.id,ctx))).attempts,0);assert.equal(sent,1);
  await testDb.admin.query("UPDATE acoes.notification_attempts SET occurred_at=clock_timestamp()-interval '2 minutes'");await testDb.admin.query("UPDATE acoes.notification_deliveries SET next_at=clock_timestamp()-interval '1 second' WHERE delivery_id=$1",[limited.id]);revoked=true;await worker.tick();assert.equal((await run(i,s=>service.getDelivery(s,i,limited.id,ctx))).state,'failed');assert.equal(sent,1);
 }finally{await worker.close();await scanner.close();}
});
const openSource={read:async(_s:unknown,_i:ResolvedIdentity,ref:{kind:string;id:string})=>ref.id==='allowed'?{name:'Alert',state:'triggered',link:'/#/alerts/allowed'}:null};
const open=createNotificationsService({policy,vault,transport,source:openSource});
const status=(code:number)=>(e:unknown)=>e instanceof Refusal&&e.status===code;
test('queue requires to be able to use the destination (Can use = run): without rule, only read or rule expired the destination some; creator and administrator have management',async()=>{
 const i=identity(),bob=identity('a','ws','bob',false),d=await run(i,s=>open.create(s,i,body,'use-destination',ctx));
 const req={destinationId:d.id,source:{kind:'alert',id:'allowed'}};
 await assert.rejects(run(bob,s=>open.enqueue(s,bob,req,'bob-1',ctx)),denied);
 const grant=(operations:string[],expiresAt?:Date)=>run(i,s=>publishPolicy(s,{actor:i.principal,requestId:'grant'},{policyId:`bob-${d.id}`,workspaceId:'ws',subject:{kind:'human',id:'bob'},resource:{kind:'notification_destination',id:d.id},operations,...(expiresAt?{expiresAt}:{})}));
 await grant(operationsFor('notification_destination','view'));
 await assert.rejects(run(bob,s=>open.enqueue(s,bob,req,'bob-2',ctx)),denied);
 await grant(operationsFor('notification_destination','run'));
 const queued=await run(bob,s=>open.enqueue(s,bob,req,'bob-3',ctx));assert.equal(queued.state,'queued');
 assert.equal((await run(bob,s=>open.enqueue(s,bob,req,'bob-3',ctx))).id,queued.id);
 // Destination of another workspace remains nonexistent for those who have the rule here.
 const other=identity('a','other','bob',false);await assert.rejects(run(other,s=>open.enqueue(s,other,req,'bob-4',ctx)),denied);
 await grant(operationsFor('notification_destination','run'),new Date(0));
 await assert.rejects(run(bob,s=>open.enqueue(s,bob,req,'bob-5',ctx)),denied);
 // Creator (administrator) uses its own destination; the creator's management rule appears in the permission API, and the owner is only authored.
 assert.equal((await run(i,s=>open.enqueue(s,i,req,'ana-1',ctx))).state,'queued');
 const permissions=createPermissionsService(policy,{target:(s,ws,_kind,id)=>notificationDestinationPermissionTarget(s,ws,id)});
 const view=await run(i,s=>permissions.get(s,i,'notification_destination',d.id,ctx));
 assert.ok(!(view instanceof PermissionDenied));
 const grants=(view as {grants:Array<{policyId:string;level:string|null;owner:boolean}>}).grants;
 assert.equal(grants.find(g=>g.owner)?.level,'view');
 assert.equal(grants.find(g=>g.policyId===`notification-manager-${d.id}`)?.level,'manage');
 // Who does not have the read rule in the item or see it in the permission API.
 assert.ok(await run(bob,s=>permissions.get(s,bob,'notification_destination',d.id,ctx)) instanceof PermissionDenied);
});
test('line limit per person and minute: exceeded, 429; idempotent replica does not consume; other person is not affected',async()=>{
 const limited=createNotificationsService({policy,vault,transport,source:openSource,enqueuePerMinute:3});
 assert.throws(()=>createNotificationsService({policy,vault,transport,source:openSource,enqueuePerMinute:0}),RangeError);
 const cara=identity('a','ws','cara'),dan=identity('a','ws','dan',false),d=await run(cara,s=>limited.create(s,cara,body,'rate-destination',ctx));
 await run(cara,s=>publishPolicy(s,{actor:cara.principal,requestId:'grant'},{policyId:`dan-${d.id}`,workspaceId:'ws',subject:{kind:'human',id:'dan'},resource:{kind:'notification_destination',id:d.id},operations:operationsFor('notification_destination','run')}));
 const req={destinationId:d.id,source:{kind:'alert',id:'allowed'}};
 const first=await run(cara,s=>limited.enqueue(s,cara,req,'rate-1',ctx));
 for(const key of ['rate-2','rate-3'])await run(cara,s=>limited.enqueue(s,cara,req,key,ctx));
 await assert.rejects(run(cara,s=>limited.enqueue(s,cara,req,'rate-4',ctx)),status(429));
 assert.equal((await run(cara,s=>limited.enqueue(s,cara,req,'rate-1',ctx))).id,first.id);
 await assert.rejects(run(cara,s=>limited.test(s,cara,d.id,1,'rate-test',ctx)),status(429));
 assert.equal((await run(dan,s=>limited.enqueue(s,dan,req,'dan-1',ctx))).state,'queued');
 const count=await testDb.admin.query("SELECT count(*)::int AS n FROM acoes.notification_deliveries WHERE created_by='cara' AND destination_id=$1",[d.id]);assert.equal(count.rows[0].n,3);
 // After the minute, the person re-lines.
 await testDb.admin.query("UPDATE acoes.notification_deliveries SET created_at=clock_timestamp()-interval '2 minutes' WHERE created_by='cara'");
 assert.equal((await run(cara,s=>limited.enqueue(s,cara,req,'rate-5',ctx))).state,'queued');
});
test('fate locked does not delay other tenants: deadline for sending and competing service',async()=>{
 const a=identity('a'),b=identity('b'),da=await run(a,s=>open.create(s,a,body,'hang-a',ctx)),db2=await run(b,s=>open.create(s,b,body,'hang-b',ctx));
 const qa=await run(a,s=>open.enqueue(s,a,{destinationId:da.id,source:{kind:'alert',id:'allowed'}},'hang-a-1',ctx));
 const qb=await run(b,s=>open.enqueue(s,b,{destinationId:db2.id,source:{kind:'alert',id:'allowed'}},'hang-b-1',ctx));
 // Only these two deliveries are due; the previous tests are out of line.
 await testDb.admin.query("UPDATE acoes.notification_deliveries SET state='failed',lease_until=NULL,claim_token=NULL WHERE delivery_id<>ALL($1::text[]) AND state IN ('queued','sending')",[[qa.id,qb.id]]);
 const scanner=createNotificationScanner({connectionString:testDb.systemUrl});const sentAt=new Map<string,number>();let calls=0;
 // The first shipment (tenant a, in the order of the scanner) stops forever; the tenant b needs to leave in the meantime without waiting for the time limit of a.
 const worker=createNotificationWorker({db,scanner,sendTimeoutMs:700,concurrency:2,
  prepare:async(s,c)=>({config:await vault.open(s,identity(c.tenantId).principal,'hang',c.secretRef),event:{name:'Datacube',state:'x',link:'/'}}),
  transport:{send:async(_config,_event,hooks)=>{await hooks.beforeSend();calls++;if(calls===1)return new Promise<void>(()=>{});sentAt.set('other',Date.now());}}});
 const start=Date.now();
 try{
  await worker.tick();
  const elapsed=Date.now()-start;
  assert.ok(sentAt.has('other'),'the other tenant was attended');assert.ok(sentAt.get('other')!-start<500,`the other tenant waited ${sentAt.get('other')!-start} ms`);
  assert.ok(elapsed>=600&&elapsed<5000,`scan finished in ${elapsed} ms (load time locked)`);
  const states=[await run(a,s=>open.getDelivery(s,a,qa.id,ctx)),await run(b,s=>open.getDelivery(s,b,qb.id,ctx))];
  const hung=states.find(v=>v.state==='queued'),done=states.find(v=>v.state==='delivered');
  assert.ok(hung&&done,JSON.stringify(states.map(v=>v.state)));assert.equal(hung.attemptLog[0]!.errorCode,'timeout');
 }finally{await worker.close();await scanner.close();}
});

test('Internal e-mail (data quality): no e-mail destination released is 422; to be completed, the queue saves the recipients of the origin; the public route never accepts `to`',async()=>{
 const i=identity('a','ws','ana'),bob=identity('a','ws','bob',false),mailBody={name:'SMTP',type:'email',config:{type:'email',host:'notify.example.test',port:443,username:'u',password:'p',from:'dq@example.com',recipients:['fixo@example.com']}};
 const source={kind:'data_quality' as const,id:'allowed'};
 await assert.rejects(run(i,s=>open.enqueueMail(s,i,{to:['x@example.com'],source},'mail-none',ctx)),(e:unknown)=>e instanceof Refusal&&e.status===422);
 const d=await run(i,s=>open.create(s,i,mailBody,'mail-destination',ctx));
 await assert.rejects(run(i,s=>open.enqueueMail(s,i,{to:['sem-arroba'],source},'mail-bad',ctx)),status(400));
 await assert.rejects(run(bob,s=>open.enqueueMail(s,bob,{to:['x@example.com'],source},'mail-bob',ctx)),(e:unknown)=>e instanceof Refusal&&e.status===422);
 const queued=await run(i,s=>open.enqueueMail(s,i,{to:['x@example.com','x@example.com','sales@example.com'],source},'mail-ok',ctx));
 assert.equal(queued.destinationId,d.id);assert.equal(queued.state,'queued');assert.deepEqual(queued.source.to,['x@example.com','sales@example.com']);
 assert.equal((await run(i,s=>open.enqueueMail(s,i,{to:['x@example.com','sales@example.com'],source},'mail-ok',ctx))).id,queued.id,'Same key, same delivery');
 await assert.rejects(run(i,s=>open.enqueue(s,i,{destinationId:d.id,source:{kind:'alert',id:'allowed',to:['x@example.com']}},'mail-public',ctx)),status(400));
 await assert.rejects(run(i,s=>open.enqueueMail(s,i,{to:['x@example.com'],source:{kind:'action',id:'allowed'}},'mail-kind',ctx)),denied);
 // R2A (ALR-10/14, SQL-05): people alerted by an alert or a job go by the same internal e-mail; delivery guard the evaluation and event.
 const alertMail=await run(i,s=>open.enqueueMail(s,i,{to:['x@example.com'],source:{kind:'alert',id:'allowed',runId:'eval-1',event:'triggered'}},'mail-alert',ctx));
 assert.deepEqual(alertMail.source,{kind:'alert',id:'allowed',runId:'eval-1',event:'triggered',to:['x@example.com']});
 await assert.rejects(run(i,s=>open.enqueueMail(s,i,{to:['x@example.com'],source:{kind:'alert',id:'outro'}},'mail-alert-hidden',ctx)),denied);
 await assert.rejects(run(bob,s=>open.enqueueMail(s,bob,{to:['x@example.com'],source:{kind:'alert',id:'allowed'}},'mail-alert-bob',ctx)),(e:unknown)=>e instanceof Refusal&&e.status===422);
 const viaDestination=await run(i,s=>open.enqueueAlert(s,i,{destinationId:d.id,alertId:'allowed',evaluationId:'eval-1',event:'ok'},'alert-destination',ctx));
 assert.equal((await run(i,s=>open.getDelivery(s,i,viaDestination,ctx))).source.event,'ok');
 await assert.rejects(run(i,s=>open.enqueueAlert(s,i,{destinationId:d.id,alertId:'allowed',evaluationId:'eval-1',event:'onStart' as never},'alert-bad-event',ctx)),denied);
 await assert.rejects(run(bob,s=>open.enqueueAlert(s,bob,{destinationId:d.id,alertId:'allowed',evaluationId:'eval-1',event:'ok'},'alert-bob',ctx)),denied);
 // The public route continues without warning assessment.
 await assert.rejects(run(i,s=>open.enqueue(s,i,{destinationId:d.id,source:{kind:'alert',id:'allowed',runId:'eval-1',event:'triggered'}},'alert-public',ctx)),status(400));
});
test('SET-29: webhook with Basic Auth guard user and password in the vault; incomplete pair refused; open configuration brings the pair',async()=>{
 const i=identity();const auth={name:'Basic',type:'webhook',config:{type:'webhook',url:'https://notify.example.test/hook',username:'datacube',password:'senha-sentinela-basic'}};
 const created=await run(i,s=>service.create(s,i,auth,'basic-create',ctx));assert.ok(!JSON.stringify(created).includes('senha-sentinela'));
 const stored=await testDb.admin.query('SELECT * FROM acoes.notification_destinations WHERE destination_id=$1',[created.id]);
 assert.ok(!JSON.stringify(stored.rows).includes('senha-sentinela'));
 assert.ok(!JSON.stringify((await testDb.admin.query('SELECT * FROM fundacao.secrets WHERE secret_id=$1',[`notification.${created.id}`])).rows).includes('senha-sentinela'));
 const opened=await run(i,s=>vault.open(s,i.principal,'open',stored.rows[0].secret_ref));
 assert.deepEqual(opened,auth.config);
 for(const config of [{type:'webhook',url:'https://notify.example.test/hook',username:'só'},{type:'webhook',url:'https://notify.example.test/hook',username:'a:b',password:'x'}])
  await assert.rejects(run(i,s=>service.create(s,i,{name:'Ruim',type:'webhook',config},`bad-${config.username}`,ctx)),(e:unknown)=>e instanceof Refusal&&e.status===400);
 // Those who do not manage do not create fate with credentials.
 const bob=identity('a','ws','bob',false);await assert.rejects(run(bob,s=>service.create(s,bob,auth,'bob-basic',ctx)),denied);
});
// R3B (ALR-10, SQL-05, DSH-18, JOB): Teams and PagerDuty enter as webhooks below; selectors list only the destinations that a person can use.
// The operator must allow events.pagerduty.com:443. Otherwise reject creation before saving the integration key.
const pagerOpen=createNotificationsService({policy,vault,transport:createNotificationTransport({proxy:'http://localhost:8080',hosts:['notify.example.test:443','events.pagerduty.com:443']}),source:openSource});
test('R3B: Teams and PagerDuty store URL and key in the vault; the list of usables brings only what the person can use, without setting',async()=>{
 const ana=identity('a','other'),bob=identity('a','other','bob',false),key='k'.repeat(16)+'7'.repeat(16);
 const teams=await run(ana,s=>open.create(s,ana,{name:'Teams',type:'teams',config:{type:'teams',url:'https://notify.example.test/teams-sentinel'}},'r3b-teams',ctx));
 await assert.rejects(run(ana,s=>open.create(s,ana,{name:'PagerDuty',type:'pagerduty',config:{type:'pagerduty',integrationKey:key}},'r3b-pager-closed',ctx)),NotificationTransportError);
 const pager=await run(ana,s=>pagerOpen.create(s,ana,{name:'PagerDuty',type:'pagerduty',config:{type:'pagerduty',integrationKey:key}},'r3b-pager',ctx));
 assert.equal(teams.type,'teams');assert.equal(pager.type,'pagerduty');
 for(const d of [teams,pager]){const stored=await testDb.admin.query('SELECT * FROM acoes.notification_destinations WHERE destination_id=$1',[d.id]);
  assert.ok(!JSON.stringify(stored.rows).includes('teams-sentinel')&&!JSON.stringify(stored.rows).includes(key));
  assert.ok(!JSON.stringify((await testDb.admin.query('SELECT * FROM fundacao.secrets WHERE secret_id=$1',[`notification.${d.id}`])).rows).includes(key));}
 const opened=await run(ana,async s=>vault.open(s,ana.principal,'open',(await s.query<{secret_ref:never}>('SELECT secret_ref FROM acoes.notification_destinations WHERE destination_id=$1',[pager.id])).rows[0]!.secret_ref));
 assert.deepEqual(opened,{type:'pagerduty',integrationKey:key});
 for(const config of [{type:'pagerduty',integrationKey:'curta'},{type:'pagerduty',integrationKey:key,url:'https://x.example.test/'},{type:'teams',url:'https://notify.example.test/x',username:'a',password:'b'}])
  await assert.rejects(run(ana,s=>open.create(s,ana,{name:'Ruim',type:config.type,config},`r3b-bad-${JSON.stringify(config).length}`,ctx)),status(400));
 // The one who manages sees the two; the one who has no rule does not see any; only "view" is not enough; "run" (Can use) is enough; the rule that has expired disappears.
 const usable=async(who:ResolvedIdentity,q={})=>(await run(who,s=>open.listUsable(s,who,q))) as {items:Array<Record<string,unknown>>;nextCursor:string|null};
 assert.deepEqual((await usable(ana)).items.map(d=>d.name).sort(),['PagerDuty','Teams']);
 assert.deepEqual((await usable(bob)).items,[]);
 const grant=(id:string,operations:string[],expiresAt?:Date)=>run(ana,s=>publishPolicy(s,{actor:ana.principal,requestId:'grant'},{policyId:`bob-r3b-${id}`,workspaceId:'other',subject:{kind:'human',id:'bob'},resource:{kind:'notification_destination',id},operations,...(expiresAt?{expiresAt}:{})}));
 await grant(pager.id,operationsFor('notification_destination','view'));await grant(teams.id,operationsFor('notification_destination','run'));
 const page=await usable(bob);assert.deepEqual(page.items.map(d=>d.id),[teams.id]);assert.equal(page.nextCursor,null);
 assert.deepEqual(Object.keys(page.items[0]!).sort(),Object.keys(teams).sort());assert.ok(!JSON.stringify(page).includes('sentinel'));
 // Page: limit 1 returns one at a time and the cursor leads to the other.
 const first=await usable(ana,{limit:1});assert.equal(first.items.length,1);assert.ok(first.nextCursor);
 const second=await usable(ana,{limit:1,cursor:first.nextCursor!});assert.equal(second.items.length,1);assert.notEqual(second.items[0]!.id,first.items[0]!.id);assert.equal(second.nextCursor,null);
 await assert.rejects(run(ana,s=>open.listUsable(s,ana,{limit:0})),status(400));await assert.rejects(run(ana,s=>open.listUsable(s,ana,{cursor:"x' OR 1=1"})),status(400));
 // Another workspace and other tenant do not see; delegation does not list.
 assert.ok(!(await usable(identity('a','ws'))).items.some(d=>d.id===teams.id||d.id===pager.id));
 assert.deepEqual((await usable(identity('b','other'))).items,[]);
 const delegated:ResolvedIdentity={...bob,delegate:{subjectId:'agent',groups:[]}};await assert.rejects(run(bob,s=>open.listUsable(s,delegated)),denied);
 await grant(teams.id,operationsFor('notification_destination','run'),new Date(0));assert.deepEqual((await usable(bob)).items,[]);
 await run(ana,s=>open.remove(s,ana,pager.id,1,'r3b-remove',ctx));assert.deepEqual((await usable(ana)).items.map(d=>d.id),[teams.id]);
});
test('R3B (DSH-18): Dashboard warning goes to the destination that the person can use and by the internal e-mail; invisible dashboard is 404',async()=>{
 const ana=identity('b','ws'),bob=identity('b','ws','bob',false);
 const hook=await run(ana,s=>open.create(s,ana,body,'dsh-hook',ctx));
 const queued=await run(ana,s=>open.enqueueDashboard(s,ana,{destinationId:hook.id,dashboardId:'allowed'},'dsh-1',ctx));
 const delivery=await run(ana,s=>open.getDelivery(s,ana,queued,ctx));assert.deepEqual(delivery.source,{kind:'dashboard',id:'allowed'});assert.equal(delivery.state,'queued');
 assert.equal(await run(ana,s=>open.enqueueDashboard(s,ana,{destinationId:hook.id,dashboardId:'allowed'},'dsh-1',ctx)),queued,'Same key, same delivery');
 await assert.rejects(run(ana,s=>open.enqueueDashboard(s,ana,{destinationId:hook.id,dashboardId:'escondido'},'dsh-2',ctx)),denied);
 await assert.rejects(run(bob,s=>open.enqueueDashboard(s,bob,{destinationId:hook.id,dashboardId:'allowed'},'dsh-3',ctx)),denied);
 // E-mail of subscribers: no target of e-mail usable is 422 (clear message on screen); with destination, the queue saves the recipients.
 await assert.rejects(run(ana,s=>open.enqueueMail(s,ana,{to:['pessoa@example.com'],source:{kind:'dashboard',id:'allowed'}},'dsh-mail-none',ctx)),status(422));
 await run(ana,s=>open.create(s,ana,{name:'SMTP',type:'email',config:{type:'email',host:'notify.example.test',port:443,username:'u',password:'p',from:'dash@example.com',recipients:['fixo@example.com']}},'dsh-mail-destination',ctx));
 const mail=await run(ana,s=>open.enqueueMail(s,ana,{to:['pessoa@example.com'],source:{kind:'dashboard',id:'allowed'}},'dsh-mail',ctx));
 assert.deepEqual(mail.source,{kind:'dashboard',id:'allowed',to:['pessoa@example.com']});
 await assert.rejects(run(ana,s=>open.enqueueMail(s,ana,{to:['pessoa@example.com'],source:{kind:'dashboard',id:'escondido'}},'dsh-mail-hidden',ctx)),denied);
});
