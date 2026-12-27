import test from 'node:test';
import assert from 'node:assert/strict';
import {createJobsService} from '@datacube/jobs';
import {createPipelinesService} from '@datacube/pipelines';
import {unwrap} from '@datacube/catalog';
import {publishPolicy,hostedAppCatalogResourcePolicyId} from '@datacube/policy';
import {adminContext,testBudget} from '@datacube/runs/testing';
import {buildWorld,A,WS,identityOf,ordersSchema} from '../../../queries/test/pg/world.ts';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';

test('Apps: Job feature grants view or run to SP, revokes and requires the same level of those who link',async t=>{
 const w=await buildWorld();t.after(()=>w.runs.close?.());
 const policy={versionKey:w.policyKey,now:()=>w.clock.current},ctx=adminContext(A,WS);
 const pipelines=createPipelinesService({catalog:w.catalog,runs:w.runs.runs,policy,now:()=>w.clock.current});
 const jobs=createJobsService({queries:w.queries,pipelines,runs:w.runs.runs,policy,now:()=>w.clock.current});
 const info={runtimes:[],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0};
 const ana=identityOf(A,'ana'),bob=identityOf(A,'bob'),sp=(app:{servicePrincipal:{id:string}})=>identityOf(A,app.servicePrincipal.id,{kind:'service'});
 const out=<T>(o:{ok:true;value:T}|{ok:false;refusal:Error}):T=>{if(!o.ok)throw o.refusal;return o.value;};
 const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 await run(async s=>{
  for(const subject of ['ana','bob'])await publishPolicy(s,ctx,{policyId:`job-app-${subject}`,workspaceId:WS,subject:{kind:'human',id:subject},resource:{kind:'hosted_app',id:WS},operations:['create']});
 });
 const data=await w.dataset(A,'JobData',ordersSchema);await w.allow(A,[{id:data.id,columns:['id']}]);
 const query=await run(async s=>unwrap(await w.queries.save(s,ana,{queryId:'job-app-query',sql:`SELECT id FROM "${data.id}"`,dialect:'duckdb',parameters:null,datasets:[data.snapshot.resource]},'job-app-query',{requestId:'job-app'})));
 const job=await run(async s=>out(await jobs.create(s,ana,{name:'App job',schedule:null,tasks:[{id:'query',kind:'query',query:query.ref,parameters:{},budget:{...testBudget,memoryBytes:256*1024**2}}]},'job-app-create',{requestId:'job-app'})));
 const jobId=job.ref.id;
 const apps=(who:typeof ana,s:any)=>hostedAppsFor({session:s,identity:who,security:{policy}},'job-'+who.principal.subjectId,info);
 const binding=(permission:'view'|'run')=>({alias:'job',kind:'job' as const,jobId,permission});
 let seq=0;
 const start=(who:typeof ana)=>run(async s=>out(await jobs.start(s,who,jobId,job.revision,'job-app-run-'+(++seq),{requestId:'job-app-run'}))).then(()=>true,(e:any)=>e.status===404?false:Promise.reject(e));
 const grant=(appId:string,permission:'view'|'run')=>hostedAppCatalogResourcePolicyId(WS,appId,'job','job',jobId,permission);
 const live=async(appId:string,permission:'view'|'run')=>(await run(s=>s.query('SELECT expires_at FROM fundacao.effective_policies WHERE policy_id=$1 ORDER BY policy_version DESC',[grant(appId,permission)]))).rows[0];

 const plain=await run(s=>apps(ana,s).create({name:'job-plain',resources:[]},'job-plain'));
 const runner=await run(s=>apps(ana,s).create({name:'job-run',resources:[binding('run')]},'job-run'));
 const viewer=await run(s=>apps(ana,s).create({name:'job-view',resources:[binding('view')]},'job-view'));
 await t.test('Can manage run shoots; Can view and App without feature not',async()=>{
  assert.equal(await start(sp(runner)),true);
  assert.equal(await start(sp(viewer)),false);
  assert.equal(await start(sp(plain)),false);
  assert.deepEqual((await run(s=>apps(ana,s).resources(runner.name))).items,[binding('run')]);
 });
 await t.test('those who do not see or only read the job cannot link run; nonexistent job is refused',async()=>{
  await assert.rejects(run(s=>apps(bob,s).create({name:'job-bob',resources:[binding('view')]},'job-bob')),(e:any)=>e.status===404);
  await run(s=>publishPolicy(s,ctx,{policyId:'job-bob-read',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'job',id:jobId},operations:['read']}));
  await assert.rejects(run(s=>apps(bob,s).create({name:'job-bob',resources:[binding('run')]},'job-bob-2')),(e:any)=>e.status===403);
  const seen=await run(s=>apps(bob,s).create({name:'job-bob-view',resources:[binding('view')]},'job-bob-3'));
  assert.equal(await start(sp(seen)),false);
  await assert.rejects(run(s=>apps(ana,s).create({name:'job-ghost',resources:[{...binding('run'),jobId:'job-inexistente'}]},'job-ghost')),(e:any)=>e.status===404);
 });
 await t.test('Unlink, change the level and exclude withdraw the concession',async()=>{
  const row=await run(s=>apps(ana,s).get(runner.name));
  const down=await run(s=>apps(ana,s).replaceResources(runner.name,{items:[binding('view')]},row.revision,'job-downgrade'));
  assert.equal(await start(sp(runner)),false);
  assert.equal((await live(runner.id,'run'))!.expires_at.getTime(),0);
  const none=await run(s=>apps(ana,s).replaceResources(runner.name,{items:[]},down.revision,'job-unbind'));
  assert.equal((await live(runner.id,'view'))!.expires_at.getTime(),0);
  const again=await run(s=>apps(ana,s).replaceResources(runner.name,{items:[binding('run')]},none.revision,'job-rebind'));
  assert.equal(await start(sp(runner)),true);
  await run(s=>apps(ana,s).remove(runner.name,again.revision));
  assert.equal((await live(runner.id,'run'))!.expires_at.getTime(),0);
  assert.equal(await start(sp(runner)),false);
 });
 await t.test('the concession of SP expires along with the rule with a deadline of those who bind',async()=>{
  const until=new Date(Date.now()+3_600_000);
  await run(s=>publishPolicy(s,ctx,{policyId:'job-bob-timed',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'job',id:jobId},operations:['read','execute'],expiresAt:until}));
  const timed=await run(s=>apps(bob,s).create({name:'job-timed',resources:[binding('run')]},'job-timed'));
  assert.equal((await live(timed.id,'run'))!.expires_at.getTime(),until.getTime());
  assert.equal(await start(sp(timed)),true);
 });
});
