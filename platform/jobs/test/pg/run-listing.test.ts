// Public procurement, real isolation and pagination; world-controlled motor PG.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {unwrap} from '@datacube/catalog';
import {isValid} from '@datacube/contracts-ts';
import {createIdentityService,grantMembership} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createSearchService} from '@datacube/search';
import {createPipelinesService} from '@datacube/pipelines';
import {publishPolicy} from '@datacube/policy';
import {adminContext,testBudget} from '@datacube/runs/testing';
import {buildApp} from '../../../api/src/app.ts';
import runsModule from '../../../api/src/modules/runs.ts';
import jobsModule from '../../../api/src/modules/jobs.ts';
import pipelinesModule from '../../../api/src/modules/pipelines.ts';
import {A,B,WS,buildWorld,identityOf,ordersSchema} from '../../../queries/test/pg/world.ts';
import {must} from '../../../runs/test/pg/world.ts';
import {createJobsService} from '../../src/service.ts';
test('J-D: filters, cursor by kind, revocation, collision and CAS by owner',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),c={requestId:'listing'},who=identityOf(A,'ana'),bob=identityOf(A,'bob');
 const policy={versionKey:w.policyKey,now:()=>w.clock.current};
 const pipelines=createPipelinesService({catalog:w.catalog,policy,runs:w.runs.runs,now:()=>w.clock.current});
 const jobs=createJobsService({catalog:w.catalog,policy,runs:w.runs.runs,queries:w.queries,pipelines,now:()=>w.clock.current});
 const errors:unknown[]=[];
 const api=buildApp({modules:[runsModule,jobsModule,pipelinesModule],context:{readiness:[],db:w.app,runs:w.runs.runs,jobs,pipelines,security:{catalog:w.catalog,identity:createIdentityService({config:idp.config()}),policy,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey})}},onError:e=>errors.push(e)});
 const run=<T>(fn:Parameters<typeof w.app.withTenant<T>>[1])=>w.app.withTenant(A,fn);
 try{
  await run(async s=>{for(const subjectId of ['ana','bob'])await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId,subjectKind:'human',groups:['analysts']});});
  const ds=await w.dataset(A,'listing-data',ordersSchema);await w.allow(A,[{id:ds.id,columns:['id']}]);
  const query=await run(async s=>unwrap(await w.queries.save(s,who,{queryId:'listing-query',sql:`SELECT id FROM "${ds.id}"`,dialect:'duckdb',parameters:null,datasets:[ds.snapshot.resource]},'save',c)));
  const definition={name:'Filtro J-D',schedule:null,maxConcurrentRuns:0,tasks:[{id:'q',kind:'query' as const,query:query.ref,parameters:{},budget:{...testBudget,memoryBytes:268435456}}]};
  const job=must(await run(s=>jobs.create(s,who,definition,'create',c)));
  const first=must(await run(s=>jobs.start(s,who,job.ref.id,1,'one',{...c,launchTrigger:'api'},{parameters:{marker:'first'}})));
  const second=must(await run(s=>jobs.start(s,who,job.ref.id,1,'two',c)));
  const third=must(await run(s=>jobs.start(s,who,job.ref.id,1,'three',c)));
  // Unauthorised items prior to the target do not falsely empty the page.
  w.clock.current=new Date(w.clock.current.getTime()+1000);
  const hidden=must(await run(s=>jobs.create(s,bob,{...definition,name:'Oculto'},'hidden',c)));
  for(let n=0;n<5;n++)await run(s=>jobs.start(s,bob,hidden.ref.id,1,'hidden-'+n,c));
  const headers={authorization:'Bearer '+await idp.token({sub:'ana',tenant:A,workspace:WS})};
  const get=async(path:string,h=headers)=>{const res=await api.inject({method:'GET',url:path,headers:h});assert.equal(res.statusCode,200,res.body);assert.ok(isValid(path.startsWith('/v1/runs?')?'RunListingPage':'RunListingItem',res.json()));return res.json();};
  const base='/v1/runs?type=job&name=Filtro&status=skipped&runAs=ana&limit=1';
  const page=await get(base);assert.equal(page.items.length,1);assert.equal(page.items[0].name,'Filtro J-D');
  const page2=await get(base+'&cursor='+encodeURIComponent(page.nextCursor));assert.notEqual(page.items[0].ref.id,page2.items[0].ref.id);
  assert.equal((await api.inject({method:'GET',url:base.replace('Filtro','Outro')+'&cursor='+encodeURIComponent(page.nextCursor),headers})).statusCode,400);
  const specific=await get('/v1/runs?runId='+first.ref.id+'&from=2026-10-22T11:00:00Z&to=2026-10-22T12:00:00Z');assert.equal(specific.items.length,1);assert.equal(specific.items[0].trigger,'api');assert.deepEqual(specific.items[0].parameters,{marker:'first'});
  assert.equal((await get('/v1/runs?errorCode=lease_expired')).items.length,0);
  const other={authorization:'Bearer '+await idp.token({sub:'bob',tenant:A,workspace:WS})};
  assert.equal((await api.inject({method:'GET',url:'/v1/runs/'+first.ref.id,headers:other})).statusCode,404);
  const foreign={authorization:'Bearer '+await idp.token({sub:'ana',tenant:B,workspace:WS})};
  assert.equal((await api.inject({method:'GET',url:'/v1/runs/'+first.ref.id,headers:foreign})).statusCode,404);
  // Real collision between ledgers in the disposable database, without changing the physical protocol.
  w.clock.current=new Date(first.createdAt);
  const physical=await w.runs.accepted(A,'physical');
  w.clock.current=new Date(w.clock.current.getTime()+1000);
  await w.runs.testDb.admin.query('UPDATE jobs.job_runs SET run_id=$1 WHERE tenant_id=$2 AND run_id=$3',[physical.ref.id,A,third.ref.id]);
  assert.equal((await api.inject({method:'GET',url:'/v1/runs/'+physical.ref.id,headers})).statusCode,409);
  assert.equal((await get('/v1/runs/'+physical.ref.id+'?kind=job-run')).type,'job');
  assert.equal((await get('/v1/runs/'+physical.ref.id+'?kind=run')).ref.kind,'run');
  const visible=[];let cursor:string|null=null;
  do{const p=await get('/v1/runs?limit=2'+(cursor?'&cursor='+encodeURIComponent(cursor):''));visible.push(...p.items.map((x:any)=>x.ref.kind+':'+x.ref.id));cursor=p.nextCursor;}while(cursor);
  assert.equal(visible.filter(x=>x.endsWith(':'+physical.ref.id)).length,2);assert.equal(new Set(visible).size,visible.length);
  // Runs tab "All": only job and pipeline executions without generic physical execution of the same id.
  const all=await get('/v1/runs?type=all&limit=50');assert.ok(all.items.length>0);assert.ok(all.items.every((x:any)=>x.type==='job'||x.type==='pipeline'));
  assert.equal(all.items.filter((x:any)=>x.ref.id===physical.ref.id).length,1);
  await run(s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'cancel-without-read',subject:{kind:'human',id:'bob'},resource:{kind:'run',id:physical.ref.id},operations:['cancel']}));
  assert.equal((await api.inject({method:'GET',url:'/v1/runs/'+physical.ref.id+'?kind=run',headers:other})).statusCode,404);
  await run(s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'job-read-run',subject:{kind:'human',id:'bob'},resource:{kind:'job',id:job.ref.id},operations:['read','execute']}));
  const cancelHeaders={...other,'if-match':'"'+physical.revision+'"','idempotency-key':'cancel-without-read'},payload={reason:'user',expectedRevision:physical.revision};
  assert.equal((await api.inject({method:'POST',url:'/v1/runs/'+physical.ref.id+'/cancel',headers:cancelHeaders,payload})).statusCode,409);
  const physicalCancel=await api.inject({method:'POST',url:'/v1/runs/'+physical.ref.id+'/cancel?kind=run',headers:cancelHeaders,payload});
  assert.equal(physicalCancel.statusCode,202,physicalCancel.body);
  const enabled=must(await run(s=>jobs.update(s,who,job.ref.id,{...definition,maxConcurrentRuns:1},1,'enable',c)));
  const live=must(await run(s=>jobs.start(s,who,job.ref.id,enabled.revision,'live',c)));
  const cancel=(revision:number)=>api.inject({method:'POST',url:'/v1/runs/'+live.ref.id+'/cancel',headers:{...headers,'if-match':'"'+revision+'"','idempotency-key':'cancel-'+revision},payload:{reason:'user',expectedRevision:revision}});
  assert.equal((await cancel(1)).statusCode,409);const canceled=await cancel(enabled.revision);assert.equal(canceled.statusCode,202,JSON.stringify({body:canceled.json(),state:live.state,revision:enabled.revision}));
  // The current authorization prevails over the cursor issued before the tombstone.
  await run(s=>jobs.remove(s,who,job.ref.id,enabled.revision,'remove',c));
  const after=await get(base+'&cursor='+encodeURIComponent(page.nextCursor));assert.equal(after.items.length,0);
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.close();}
});
