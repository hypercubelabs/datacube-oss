import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {grantMembership,revokeMembership} from '@datacube/identity';
import {createPermissionsService,hostedAppCatalogResourcePolicyId,PermissionDenied,privilegePolicyId,publishPolicy,abacDeniesAccessControl} from '@datacube/policy';
import {catalogPermissionTarget,Denied,hostedTableResourceTarget,unwrap,grantWorkspaceCatalogDefaults,createDataPoliciesService} from '@datacube/catalog';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {A,B,WS,buildWorld,ctx,digestOf,human,service,salesSchema} from '../../../catalog/test/pg/world.ts';

test('UC Apps: atomic concession, isolation and revocation of captured generation',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const owner=human('admin',A,['admins']),actor={actor:owner.principal,requestId:ctx.requestId};
 const info={runtimes:[],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};
 const apps=(s:any)=>hostedAppsFor({session:s,identity:owner,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,info);
 await w.run(A,async s=>{
  await grantMembership(s,actor,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admins']});
  await grantMembership(s,actor,{workspaceId:WS,subjectId:'other',subjectKind:'human',groups:[]});
  await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});
 });
 await w.rule(A,{policyId:'create-apps',subject:{kind:'human',id:'admin'},resource:{kind:'hosted_app',id:WS},operations:['create']});
 const source=await w.asset(A,'dataset','UC source');await w.commit(A,source.ref.id,{expected:null,next:'source1'});
 const name={catalog:'workspace',schema:'default',table:'app_source'};
 await w.run(A,s=>w.catalog.registerTable(s,WS,{...name,datasetId:source.ref.id,createdBy:'admin',now:w.clock.current}));
 const binding={alias:'table',kind:'uc_table' as const,datasetId:source.ref.id,permission:'select' as const};
 const first=await w.run(A,s=>apps(s).create({name:'table-first',resources:[binding]},'first'));
 const second=await w.run(A,s=>apps(s).create({name:'table-second',resources:[binding]},'second'));
 const sp=service(first.servicePrincipal.id,A),sp2=service(second.servicePrincipal.id,A);
 const capture={datasetId:source.ref.id,...name};
 const id=(alias:string,kind:string,target:string,level:string)=>hostedAppCatalogResourcePolicyId(WS,first.id,alias,kind,target,level);
 const managed=id('table','dataset',source.ref.id,'SELECT');
 const access=(identity=sp)=>w.run(A,s=>w.catalog.hostedTableResourceAccess(s,identity,capture,ctx));
 const policies=()=>w.run(A,s=>s.query('SELECT * FROM fundacao.effective_policies WHERE subject_id=$1 AND policy_id LIKE $2 ORDER BY policy_id',[sp.principal.subjectId,'hosted-resource-%']));

 await t.test('An unrelated tenant or public PUT cannot change managed SELECT and USE grants',async()=>{
  assert.equal(first.revision,2);assert.equal(await access(),'workspace.default.app_source');
  assert.equal((await policies()).rows.length,3);
  assert.equal((await w.run(B,s=>s.query('SELECT * FROM aplicacoes.hosted_app_resources'))).rows.length,0);
  assert.equal(await w.run(B,s=>hostedTableResourceTarget(s,WS,source.ref.id)),null);
  const p=createPermissionsService({versionKey:w.policyKey},{target:catalogPermissionTarget});
  const before=await w.run(A,s=>p.get(s,owner,'dataset',source.ref.id,ctx));assert.ok(!(before instanceof PermissionDenied));
  assert.equal(before.grants.find(g=>g.policyId===managed)!.editable,false);
  const denied=await w.run(A,s=>p.put(s,owner,'dataset',source.ref.id,{changes:[{principal:{kind:'service',id:sp.principal.subjectId},policyId:managed,level:null}]},before.etag,'public-edit',ctx));assert.ok(denied instanceof PermissionDenied);
  const alias=await w.run(A,s=>apps(s).replaceResources(first.name,{items:[binding,{...binding,alias:'other-table'}]},2,'second-alias'));
  assert.equal(alias.revision,3);assert.equal((await policies()).rows.length,6);
  const removed=await w.run(A,s=>apps(s).replaceResources(first.name,{items:[{...binding,alias:'other-table'}]},3,'remove-first-alias'));
  assert.equal(removed.revision,4);assert.equal(await access(),'workspace.default.app_source');assert.equal(await access(sp2),'workspace.default.app_source');
 });
 await t.test('A third grant failure rolls back the app, service principal, table and catalog',async()=>{
  await w.rule(A,{policyId:'other-create-schema',subject:{kind:'human',id:'other'},resource:{kind:'schema'},operations:['create']});
  await w.run(A,s=>w.catalog.createSchema(s,human('other'), 'workspace',{name:'denied'},'other-schema',ctx)).then(unwrap);
  const denied=await w.asset(A,'dataset','UC denied');await w.commit(A,denied.ref.id,{expected:null,next:'denied1'});
  await w.run(A,s=>w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'denied',table:'denied',datasetId:denied.ref.id,createdBy:'admin',now:w.clock.current}));
  const counts=async()=>(await w.testDb.admin.query(`SELECT (SELECT count(*)::int FROM aplicacoes.hosted_apps WHERE tenant_id=$1) apps,(SELECT count(*)::int FROM fundacao.memberships WHERE tenant_id=$1 AND subject_id LIKE 'app-%') principals,(SELECT count(*)::int FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id LIKE 'hosted-resource-%') grants`,[A])).rows[0];
  const before=await counts();
  await assert.rejects(w.run(A,s=>apps(s).create({name:'table-denied',resources:[{...binding,datasetId:denied.ref.id}]},'table-denied')),error=>[403,404].includes((error as {status:number}).status));
  assert.deepEqual(await counts(),before);
 });
 await t.test('substitutions do not copy access and clean only your targets even with deleted SP',async()=>{
  await w.rule(A,{policyId:'manual-app-read',subject:{kind:'service',id:sp.principal.subjectId},resource:{kind:'dataset',id:source.ref.id},operations:['read'],allowedColumns:salesSchema.columns.map(c=>c.name)});
  const replacement=await w.asset(A,'dataset','UC replacement');await w.commit(A,replacement.ref.id,{expected:null,next:'replacement1'});
  let captured!:(value:string|null)=>void,release!:()=>void;
  const captureReady=new Promise<string|null>(resolve=>{captured=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
  const reading=w.run(A,async s=>{const value=await w.catalog.hostedTableResourceAccess(s,sp,capture,ctx);captured(value);await hold;return value;});
  assert.equal(await captureReady,'workspace.default.app_source');
  let movingPid!:(value:number)=>void;const pidReady=new Promise<number>(resolve=>{movingPid=resolve;});
  const moving=w.run(A,async s=>{movingPid((await s.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);return w.catalog.moveTable(s,WS,source.ref.id,replacement.ref.id,actor);});
  const pid=await pidReady;
  try{
   let waiting=false;for(let n=0;n<40;n++){waiting=(await w.testDb.admin.query('SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted) AS waiting',[pid])).rows[0].waiting;if(waiting)break;await delay(25);}
   assert.equal(waiting,true,'moveTable waits for the captured validation to end under the canonical lock');
  }finally{release();}
  assert.equal(await reading,'workspace.default.app_source');assert.equal(await moving,true);
  const next=await w.asset(A,'dataset','UC next');await w.commit(A,next.ref.id,{expected:null,next:'next1'});
  await w.run(A,s=>w.catalog.moveTable(s,WS,replacement.ref.id,next.ref.id,actor));
  assert.equal(await access(),null);assert.equal(await w.run(A,s=>hostedTableResourceTarget(s,WS,source.ref.id)),null);
  const copies=await w.run(A,s=>s.query(`SELECT policy_id FROM fundacao.effective_policies WHERE subject_id=$1 AND resource_kind='dataset' AND resource_id=ANY($2)`,[sp.principal.subjectId,[replacement.ref.id,next.ref.id]]));
  assert.equal(copies.rows.length,2,'only manual concession is preserved in both substitutions');
  await w.run(A,s=>revokeMembership(s,actor,{workspaceId:WS,subjectId:sp.principal.subjectId}));
  await w.run(A,s=>apps(s).replaceResources(first.name,{items:[]},4,'cleanup'));
  assert.ok((await policies()).rows.every(r=>r.expires_at?.getTime()===0));
  const manual=await w.run(A,s=>s.query("SELECT expires_at FROM fundacao.effective_policies WHERE policy_id='manual-app-read'"));assert.equal(manual.rows[0]!.expires_at,null);
  assert.equal((await w.run(A,s=>apps(s).resources(second.name))).items.length,1);
 });
});

test('Apps UC: Public USE allows for connection without opening public MANAGE or revoked source',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const owner=human('admin',A,['admins']),installer=service('system-installer',A),actor={actor:installer.principal,requestId:ctx.requestId};
 await w.run(A,async s=>{
  await grantMembership(s,actor,{workspaceId:WS,subjectId:'system-installer',subjectKind:'service',groups:[]});
  await grantMembership(s,actor,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admins']});
  await w.catalog.ensureDefaultNamespaces(s,WS,{principal:installer.principal,requestId:ctx.requestId});
  await grantWorkspaceCatalogDefaults(s,WS,{principal:installer.principal,requestId:ctx.requestId});
 });
 await w.rule(A,{policyId:'public-use-create-app',subject:{kind:'human',id:'admin'},resource:{kind:'hosted_app',id:WS},operations:['create']});
 const source=await w.asset(A,'dataset','Public USE source');await w.commit(A,source.ref.id,{expected:null,next:'public-use1'});
 const name={catalog:'workspace',schema:'default',table:'public_use'};
 await w.run(A,s=>w.catalog.registerTable(s,WS,{...name,datasetId:source.ref.id,createdBy:'admin',now:w.clock.current}));
 const resources=[{alias:'table',kind:'uc_table' as const,datasetId:source.ref.id,permission:'select' as const}];
 const apps=(s:any)=>hostedAppsFor({session:s,identity:owner,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,{runtimes:[],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0});
 const made=await w.run(A,s=>apps(s).create({name:'public-use-app',resources},'public-use-app'));
 assert.equal(await w.run(A,s=>w.catalog.hostedTableResourceAccess(s,service(made.servicePrincipal.id,A),{datasetId:source.ref.id,...name},ctx)),'workspace.default.public_use');
 const permissions=createPermissionsService({versionKey:w.policyKey},{target:catalogPermissionTarget});
 const publicPut=await w.run(A,s=>permissions.put(s,owner,'catalog','workspace',{changes:[{principal:{kind:'service',id:made.servicePrincipal.id},level:'ALL PRIVILEGES'}]},'"'+'0'.repeat(64)+'"','public-manage',ctx));assert.ok(publicPut instanceof PermissionDenied);
 const sourceId=privilegePolicyId(WS,'catalog','workspace',{kind:'group',id:'users'},'USE CATALOG');
 const publicSource={policyId:sourceId,subject:{kind:'group' as const,id:'users'},resource:{kind:'catalog',id:'workspace'},operations:['use_catalog']};
 const deniedCreate=(name:string)=>assert.rejects(w.run(A,s=>apps(s).create({name,resources},name)),error=>[403,404].includes((error as {status:number}).status));
 for(const [name,scope]of [['public-use-purpose',{purpose:'interactive'}],['public-use-expiring',{expiresAt:new Date(Date.now()+60000)}]] as const){await w.rule(A,{...publicSource,...scope});await deniedCreate(name);}
 await w.rule(A,{policyId:sourceId,subject:{kind:'group',id:'users'},resource:{kind:'catalog',id:'workspace'},operations:['use_catalog'],expiresAt:new Date(0)});
 await deniedCreate('public-use-denied');
 await w.rule(A,publicSource);
 await w.run(A,s=>s.query(`INSERT INTO fundacao.workspace_settings(tenant_id,workspace_id,name,default_timezone,query_limits,options) VALUES($1,$2,'Test','UTC','{}',$3) ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET options=EXCLUDED.options`,[A,WS,JSON.stringify({restrictSharingGroups:['users']})]));
 await deniedCreate('public-use-restricted');
 await w.run(A,s=>s.query("UPDATE fundacao.workspace_settings SET options='{}' WHERE tenant_id=$1 AND workspace_id=$2",[A,WS]));
 await w.run(A,s=>createDataPoliciesService({policy:{versionKey:w.policyKey}}).save(s,installer,null,{name:'Deny public catalog grants',type:'deny',securable:'catalog:workspace',forType:'catalog',toPrincipals:['admin']},null,'deny-public-catalog',ctx));
 assert.equal(await w.run(A,s=>abacDeniesAccessControl(s,owner,WS,'catalog','workspace')),true);
 await deniedCreate('public-use-abac');
 assert.equal((await w.run(A,s=>s.query('SELECT count(*)::int AS n FROM aplicacoes.hosted_apps'))).rows[0]!.n,1);
});

test('UC Apps: Can select and modify grants MODIFY only in the linked table; downgrade, removal and other workspace cut writing',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const owner=human('admin',A,['admins']),actor={actor:owner.principal,requestId:ctx.requestId};
 const info={runtimes:[],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};
 const apps=(s:any,identity=owner)=>hostedAppsFor({session:s,identity,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,info);
 await w.run(A,async s=>{
  await grantMembership(s,actor,{workspaceId:WS,subjectId:'admin',subjectKind:'human',groups:['admins']});
  await grantMembership(s,actor,{workspaceId:'ws-2',subjectId:'admin',subjectKind:'human',groups:['admins']});
  await w.catalog.ensureDefaultNamespaces(s,WS,{principal:owner.principal,requestId:ctx.requestId});
 });
 await w.rule(A,{policyId:'create-apps',subject:{kind:'human',id:'admin'},resource:{kind:'hosted_app',id:WS},operations:['create']});
 await w.run(A,s=>publishPolicy(s,actor,{policyId:'create-apps-ws2',workspaceId:'ws-2',subject:{kind:'human',id:'admin'},resource:{kind:'hosted_app',id:'ws-2'},operations:['create']}));
 const source=await w.asset(A,'dataset','UC modify source');await w.commit(A,source.ref.id,{expected:null,next:'modify1'});
 const name={catalog:'workspace',schema:'default',table:'app_modify'};
 await w.run(A,s=>w.catalog.registerTable(s,WS,{...name,datasetId:source.ref.id,createdBy:'admin',now:w.clock.current}));
 const select={alias:'table',kind:'uc_table' as const,datasetId:source.ref.id,permission:'select' as const},modify={...select,permission:'modify' as const};
 const app=await w.run(A,s=>apps(s).create({name:'table-modify',resources:[modify]},'table-modify'));
 const sp=service(app.servicePrincipal.id,A);
 const level=(level:string)=>hostedAppCatalogResourcePolicyId(WS,app.id,'table','dataset',source.ref.id,level);
 const live=async()=>(await w.run(A,s=>s.query<{policy_id:string}>("SELECT policy_id FROM fundacao.effective_policies WHERE subject_id=$1 AND policy_id LIKE 'hosted-resource-%' AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY policy_id",[sp.principal.subjectId]))).rows.map(r=>r.policy_id);
 const read=()=>w.run(A,s=>w.catalog.hostedTableResourceAccess(s,sp,{datasetId:source.ref.id,...name},ctx));
 // Real SP writing by the canonical path of the catalog: the snapshot commit requires the write policy (MODIFY) in the dataset.
 const write=(expected:string,next:string)=>w.run(A,s=>w.catalog.commitSnapshot(s,sp,{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:source.ref.id,version:'r1'},expectedSnapshotId:expected,newSnapshotId:next,metadataDigest:digestOf('1'),runId:'run-app',attemptId:'attempt-1',fencingToken:1,idempotencyKey:'app-commit-'+next,validatedOutputDigest:digestOf('2')},schema:salesSchema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:`binding-${source.ref.id}`,version:'v1'}},ctx));

 await t.test('modify = SELECT + MODIFY + USE, only in the table; SP writing works',async()=>{
  assert.equal(app.revision,2);
  assert.deepEqual((await w.run(A,s=>apps(s).resources(app.name))).items,[modify]);
  const held=await live();assert.equal(held.length,4);assert.ok(held.includes(level('SELECT')));assert.ok(held.includes(level('MODIFY')));
  assert.equal(await read(),'workspace.default.app_modify');
  const receipt=await write('modify1','sp-write-1');assert.ok(!(receipt instanceof Denied),'MODIFY allows SP commit');
  const manage=await w.run(A,s=>s.query("SELECT 1 FROM fundacao.effective_policies WHERE subject_id=$1 AND resource_kind='dataset' AND 'grant'=ANY(operations)",[sp.principal.subjectId]));
  assert.equal(manage.rows.length,0,'SP never gets MANAGE');
 });
 await t.test('downgrade to select expires only MODIFY; read continues and write is refused',async()=>{
  const page=await w.run(A,s=>apps(s).replaceResources(app.name,{items:[select]},2,'downgrade'));
  assert.equal(page.revision,3);assert.deepEqual(page.items,[select]);
  const held=await live();assert.equal(held.length,3);assert.ok(held.includes(level('SELECT')));assert.ok(!held.includes(level('MODIFY')));
  assert.equal(await read(),'workspace.default.app_modify');
  assert.ok(await write('sp-write-1','sp-write-2') instanceof Denied,'without MODIFY the SP commit is refused');
  const again=await w.run(A,s=>apps(s).replaceResources(app.name,{items:[modify]},3,'upgrade'));
  assert.equal(again.revision,4);assert.equal((await live()).length,4);
  assert.ok(!(await write('sp-write-1','sp-write-2') instanceof Denied),'MODIFY back reopens writing');
 });
 await t.test('unlinking cuts the writing; manual grant is preserved',async()=>{
  await w.rule(A,{policyId:'manual-app-modify-read',subject:{kind:'service',id:sp.principal.subjectId},resource:{kind:'dataset',id:source.ref.id},operations:['read'],allowedColumns:salesSchema.columns.map(c=>c.name)});
  const removed=await w.run(A,s=>apps(s).replaceResources(app.name,{items:[]},4,'unbind'));
  assert.equal(removed.revision,5);assert.deepEqual(await live(),[]);
  assert.ok(await write('sp-write-2','sp-write-3') instanceof Denied);
  const manual=await w.run(A,s=>s.query("SELECT expires_at FROM fundacao.effective_policies WHERE policy_id='manual-app-modify-read'"));assert.equal(manual.rows[0]!.expires_at,null);
 });
 await t.test('table of another workspace cannot be linked with modify',async()=>{
  const other=human('admin',A,['admins']);other.principal.workspaceId='ws-2';
  await assert.rejects(w.run(A,s=>apps(s,other).create({name:'table-modify-ws2',resources:[modify]},'table-modify-ws2')),error=>(error as {status:number}).status===404);
  assert.equal((await w.run(A,s=>s.query("SELECT count(*)::int AS n FROM aplicacoes.hosted_apps WHERE workspace_id='ws-2'"))).rows[0]!.n,0);
  assert.equal((await w.run(A,s=>s.query("SELECT count(*)::int AS n FROM fundacao.effective_policies WHERE policy_id LIKE 'hosted-resource-%' AND resource_kind='dataset' AND resource_id=$1 AND (expires_at IS NULL OR expires_at>clock_timestamp())",[source.ref.id]))).rows[0]!.n,0);
 });
});
