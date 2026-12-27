import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {publishPolicy,hostedAppCatalogResourcePolicyId} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {createHostedAppResources} from '../../../apps/src/hosted-resources.ts';
import {buildWorld,A,WS,identityOf} from '../../../queries/test/pg/world.ts';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';

test('Apps: Datacube Database feature grants Can connect and create to SP, revokes and requires access to use of those who link',async t=>{
 const w=await buildWorld();
 const domain=createHostedAppResources({db:w.app,systemUrl:w.runs.testDb.systemUrl,runs:w.runs.runs,queries:w.queries,catalog:w.catalog});
 t.after(async()=>{try{await domain.close();}finally{await w.close();}});
 const policy={versionKey:w.policyKey,now:()=>w.clock.current},ctx=adminContext(A,WS);
 const info={runtimes:[{id:'node',runtime:'node' as const,packages:{}}],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0,resources:true};
 const ana=identityOf(A,'ana'),bob=identityOf(A,'bob');
 const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 const apps=(who:typeof ana,s:any)=>hostedAppsFor({session:s,identity:who,security:{policy}},'lb-'+who.principal.subjectId,info);
 const projectId=randomUUID();
 const binding={alias:'database',kind:'database' as const,lakebaseProjectId:projectId,permission:'can_connect_and_create' as const};
 const grant=(appId:string)=>hostedAppCatalogResourcePolicyId(WS,appId,'database','lakebase_project',projectId,'can_connect_and_create');
 const live=async(appId:string)=>(await run(s=>s.query('SELECT operations,expires_at FROM fundacao.effective_policies WHERE policy_id=$1 ORDER BY policy_version DESC',[grant(appId)]))).rows[0]!;
 await run(async s=>{
  for(const subject of ['ana','bob'])await publishPolicy(s,ctx,{policyId:`lb-app-${subject}`,workspaceId:WS,subject:{kind:'human',id:subject},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await s.query(`INSERT INTO dados.lakebase_projects(tenant_id,workspace_id,project_id,name,pg_version,physical,state,created_by,created_by_kind)
   VALUES($1,$2,$3,'orders-db','17','lb_0123456789abcdef','ready','ana','human')`,[A,WS,projectId]);
  await publishPolicy(s,ctx,{policyId:'lb-ana-use',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'lakebase_project',id:projectId},operations:['read','execute']});
 });

 const bound=await run(s=>apps(ana,s).create({name:'lb-app',resources:[binding]},'lb-app'));
 await t.test('with access to use the link works and SP receives read+execut only in this project',async()=>{
  assert.deepEqual((await run(s=>apps(ana,s).resources(bound.name))).items,[binding]);
  const rule=await live(bound.id);
  assert.deepEqual([...rule.operations].sort(),['execute','read']);
  assert.equal(rule.expires_at,null);
 });
 await t.test('without access to the project the refusal is 404; only reading is 403; nonexistent project is 404;',async()=>{
  await assert.rejects(run(s=>apps(bob,s).create({name:'lb-bob',resources:[binding]},'lb-bob')),(e:any)=>e.status===404);
  await run(s=>publishPolicy(s,ctx,{policyId:'lb-bob-read',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'lakebase_project',id:projectId},operations:['read']}));
  await assert.rejects(run(s=>apps(bob,s).create({name:'lb-bob',resources:[binding]},'lb-bob-2')),(e:any)=>e.status===403);
  await assert.rejects(run(s=>apps(ana,s).create({name:'lb-ghost',resources:[{...binding,lakebaseProjectId:randomUUID()}]},'lb-ghost')),(e:any)=>e.status===404);
 });
 await t.test('the alias variable receives the project id',async()=>{
  const row=await run(s=>apps(ana,s).get(bound.name));
  const deployed=await run(s=>apps(ana,s).command(bound.name,'deploy',row.revision,'lb-deploy',{files:[
   {path:'app.js',content:Buffer.from('console.log("fixture")').toString('base64')},
   {path:'app.yaml',content:Buffer.from('command: [node, app.js]\nenv:\n  - name: LAKEBASE_PROJECT\n    valueFrom: database\n').toString('base64')},
  ]}));
  const target={tenant:A,workspace:WS,app:bound.id,deployment:deployed.pendingDeployment!.id,generation:deployed.revision};
  assert.equal(await domain.validate(target),true);
  assert.deepEqual({...((await domain.environment(target,{LAKEBASE_PROJECT:'database'})).values)},{LAKEBASE_PROJECT:projectId});
 });
 await t.test('detach and exclude withdraw the concession',async()=>{
  const row=await run(s=>apps(ana,s).get(bound.name));
  const none=await run(s=>apps(ana,s).replaceResources(bound.name,{items:[]},row.revision,'lb-unbind'));
  assert.equal((await live(bound.id)).expires_at.getTime(),0);
  const again=await run(s=>apps(ana,s).replaceResources(bound.name,{items:[binding]},none.revision,'lb-rebind'));
  assert.equal((await live(bound.id)).expires_at,null);
  await run(s=>apps(ana,s).remove(bound.name,again.revision));
  assert.equal((await live(bound.id)).expires_at.getTime(),0);
 });
});
