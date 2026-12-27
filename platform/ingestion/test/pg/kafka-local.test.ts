// Physical proof Kafka. Publication uses staging/Polaris doubles from the connector suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parquetReadObjects } from 'hyparquet';
import { createSecrets,keyEntryOf } from '../../../secrets/src/index.ts';
import { grantMembership,createIdentityService } from '../../../identity/src/index.ts';
import { TestIdp } from '../../../identity/src/testing.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createSearchService } from '../../../search/src/index.ts';
import { createCatalogService } from '../../../catalog/src/index.ts';
import { StorageGateway,PolarisSnapshotPublisher,commitPortsOf } from '../../../storage/src/index.ts';
import { createSnapshotCommitPublisher,createWorkScanner,registerEngine,registerComputePool,registerArtifact } from '../../../runs/src/index.ts';
import { adminContext,manifestFor,refOf,poolCeiling } from '../../../runs/src/testing.ts';
import { buildWorld,A,B,WS } from '../../../runs/test/pg/world.ts';
import { buildApp,modules } from '../../../api/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { libsMatch,profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseCapabilityAuthorization,createDatabaseSandboxPreparation } from '../../../../workers/dispatcher/src/database.ts';
import { createJobScanner,createJobsScheduler } from '../../../jobs/src/index.ts';
import type { Schedulable } from '../../../jobs/src/index.ts';
import { acceptCustomResult } from '../../src/custom-run.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
import { databaseDocker,docker } from '../support/database-docker.ts';

test('Kafka: broker, two partitions, gateway and resume in the continuous schedule', {timeout:300000},async()=>{
  const need=(name:string)=>{const value=process.env[name];if(!value)throw new Error(`configure ${name}`);return value;};
  const container=need('DATACUBE_TEST_KAFKA_SOURCE');
  assert.equal(container,'dat286-kafka-source');
  const host=JSON.parse(docker('inspect',container))[0].NetworkSettings.Networks.bridge.IPAddress as string;
  const port=9092;
  const root=fileURLToPath(new URL('../../../../',import.meta.url));
  const clock={current:new Date()},now=()=>{clock.current=new Date();return clock.current;};
  const broker='kafka-proof.test';
  const key=randomBytes(32),policyKey=randomBytes(32),policy={versionKey:policyKey,now},destinations=[{host:broker,port,addresses:[host],tls:false}];
  const secrets=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]},now});
  const backend=await fakeBackend(),gateway=new StorageGateway({s3:backend.s3,polaris:backend.polaris});
  const catalog=createCatalogService({cursorKey:key,policy,now,publisher:new PolarisSnapshotPublisher({s3:backend.s3,polaris:backend.polaris})});
  const ports=commitPortsOf({gateway,polaris:backend.polaris},catalog);
  const world=await buildWorld({clock,policyKey,secrets,outputs:ports.outputs,publisher:createSnapshotCommitPublisher(ports.publication)});
  const adapter=JSON.parse(readFileSync(new URL('../../../../adapters/engines/custom-python/adapter.json',import.meta.url),'utf8'));
  const profile=profileFromAdapter(adapter,root,need('DATACUBE_TEST_CUSTOM_LIBS'));
  assert.ok(libsMatch(profile));
  profile.workerDir=need('DATACUBE_TEST_CUSTOM_WORKER_VOLUME');
  profile.libs!.dir=need('DATACUBE_TEST_CUSTOM_LIBS_VOLUME');
  const opts={db:world.app,policy,capabilityKey:key,destinations,subject:'svc-dispatcher',now,customEnabled:true};
  const authorize=createDatabaseCapabilityAuthorization(opts),scanner=createWorkScanner({connectionString:world.testDb.systemUrl});
  const physical=await databaseDocker({root,label:'dat286-kafka',image:need('DATACUBE_TEST_GATE_IMAGE'),key,profile,destinations,hostEntries:[broker+":"+host],authorize}).catch(async error=>{await scanner.close();await backend.close();await world.close();throw error;});
  const files:Buffer[]=[],events:unknown[]=[],outcomes:string[]=[];
  const dispatcher=createDispatcher({log:e=>events.push(e),db:world.app,runs:world.runs,scanner,secrets,profiles:[profile],actor:{subjectId:'svc-dispatcher',workerId:'dat286-kafka'},maxParallel:1,now,
    prepareSandbox:createDatabaseSandboxPreparation(opts),outputs:createOutputPreparer({gateway,stage:backend.stage}),
    results:{accept:(scope,spec,value)=>world.app.withTenant(scope.tenantId,s=>acceptCustomResult(s,scope.workspaceId,scope.runId,scope.attemptId,spec,value))},
    sandbox:async args=>{
      const cap=verifyDatabaseCapability(key,JSON.parse(args.job.secrets.__custom_egress!)[0],now().getTime());assert.ok(cap);
      for(const patch of [{tenantId:B},{host:'169.254.169.254'},{fencingToken:cap.fencingToken+1}])assert.equal(await authorize({...cap,...patch}),false);
      const result=await physical.sandbox(args);outcomes.push(result.outcome + (result.error ? ": "+JSON.stringify(result.error) : ""));for(const file of result.files??[])files.push(file.bytes);return result;
    }});
  const idp=await TestIdp.start(),names=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS','DATACUBE_DATABASE_DESTINATIONS'] as const;
  const saved=names.map(name=>process.env[name]);
  process.env.DATACUBE_DATABASE_CONNECTORS='on';process.env.DATACUBE_CUSTOM_CONNECTORS='on';process.env.DATACUBE_DATABASE_DESTINATIONS=JSON.stringify(destinations);
  const unexpected:unknown[]=[];
  const schedulables:Schedulable[]=[];
  const api=buildApp({modules:modules.filter(m=>m.name==='ingestion'),context:{readiness:[],db:world.app,runs:world.runs,secrets,schedulables,security:{identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:key,policyVersionKey:policyKey}),policy,catalog}},onError:error=>unexpected.push(error)});
  let counter=0;
  const call=async(method:'POST'|'GET',url:string,body?:unknown,who='ana',tenant=A,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${await idp.token({sub:who,tenant,workspace:WS})}`,'idempotency-key':`custom-proof-${++counter}`,...headers},...(body!==undefined?{payload:body as object}:{})});
  const transaction=<T>(fn:Parameters<typeof world.app.withTenant<T>>[1],tenant=A)=>{now();return world.app.withTenant(tenant,fn);};
  const run=async()=>{now();await dispatcher.tick();await dispatcher.idle();};
  const get=async(id:string)=>{const r=await call('GET',`/v1/custom-ingestions/${id}`);assert.equal(r.statusCode,200,r.body);return r.json();};
  try{
    for(const tenant of [A,B])await transaction(async s=>{
      const admin=adminContext(tenant,WS);
      for(const who of ['ana','stranger'])await grantMembership(s,admin,{workspaceId:WS,subjectId:who,subjectKind:'human',groups:who==='ana'?['analysts','users']:[]});
      await registerEngine(s,admin,WS,adapter.engine);
      await registerComputePool(s,admin,WS,{poolId:'custom',engineId:'custom-python',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:poolCeiling});
      await registerArtifact(s,admin,{manifest:manifestFor(refOf(tenant,WS,'runtime','custom-python','2'),'runtime',adapter.engine.runtimeDigest)});
      for(const [kind,operations]of [['connector',['create']],['pipeline',['execute']],['compute_pool',['read','execute']],['dataset',['create','read','write','replace_snapshot']],['schema',['create','read','use_schema']],['catalog',['read','use_catalog']]]as const)
        await publishPolicy(s,admin,{policyId:`custom-proof-${kind}`,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind},operations:[...operations],allowedColumns:['topic','partition','offset','timestamp','key','value','headers_json']});
      await catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'custom-local-proof'});
    },tenant);
    const topic='dat248-kafka-proof';
    const preset=await call('POST','/v1/custom-connectors/presets/kafka',{});
    assert.equal(preset.statusCode,201,preset.body);
    assert.equal(preset.json().displayName,'Apache Kafka');
    const request={connector:preset.json().ref.id,name:'Kafka proof',destination:{host:broker,port,tls:false},options:{topic},secrets:{}};
    assert.equal((await call('POST','/v1/custom-connections',{...request,options:{topic:'../bad'}})).statusCode,400);
    assert.equal((await call('POST','/v1/custom-connections',{...request,options:{topic,username:'proof'},secrets:{password:'fixture'}})).statusCode,400);
    const created=await call('POST','/v1/custom-connections',request);
    assert.equal(created.statusCode,201,created.body);
    const base='/v1/custom-connections/'+created.json().ref.id;
    assert.equal((await call('GET',base,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET',base,undefined,'ana',B)).statusCode,404);
    const submit=async(path:string,body:unknown)=>{
      const response=await call('POST',base+'/'+path,body,'ana',A,{'if-match':'"1"'});
      assert.equal(response.statusCode,202,response.body);
      await run();
      const status=await get(response.json().ref.id);
      assert.equal(status.state,'succeeded',JSON.stringify({status,events,outcomes,gate:physical.checks}));
      return status;
    };
    assert.deepEqual((await submit('test',{})).tables,[topic]);
    const source={table:topic,tableOptions:{starting_offsets:'earliest'}};
    const discovery=await submit('describe',source);
    assert.equal(discovery.description.ingestionType,'append');
    const ingestion={source,discovery:discovery.ref.id,target:{catalog:'workspace',schema:'default',table:'kafka_events'}};
    const schedule=await call('POST','/v1/custom-schedules',{connection:created.json().ref.id,name:'Kafka continuous',ingestion,every:'continuous'});
    assert.equal(schedule.statusCode,201,schedule.body);
    await run();
    const first=await get(schedule.json().lastIngestion.id);
    assert.equal(first.state,'succeeded',JSON.stringify({first,events,outcomes}));
    assert.equal(first.rows,2);
    const report=await transaction(s=>s.query('SELECT report FROM dados.custom_operations WHERE operation_id=$1',[first.ref.id]));
    assert.deepEqual(report.rows[0]?.report.offset,{topic,partitions:{'0':'1','1':'1'}});
    const file=files.at(-1)!;
    const rows=await parquetReadObjects({file:file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength) as ArrayBuffer});
    assert.deepEqual(rows.map(row=>Number(row.partition)).sort(),[0,1]);
    assert.equal((await transaction(s=>s.query('SELECT run_id FROM dados.lineage WHERE run_id=$1',[first.run.id]))).rowCount,1);
    const jobScanner=createJobScanner({connectionString:world.testDb.systemUrl});
    try {
      await transaction(s=>s.query('UPDATE dados.custom_schedules SET next_run_at=clock_timestamp() WHERE schedule_id=$1',[schedule.json().ref.id]));
      await createJobsScheduler({db:world.app,scanner:jobScanner,now,schedulables}).tick();
      await run();
      const after=await call('GET','/v1/custom-schedules/'+schedule.json().ref.id);
      assert.equal(after.statusCode,200,after.body);
      assert.notEqual(after.json().lastIngestion.id,first.ref.id);
      const next=await get(after.json().lastIngestion.id);
      assert.equal(next.state,'succeeded',JSON.stringify({next,events,outcomes}));
      assert.equal(next.rows,0);
    } finally { await jobScanner.close(); }
    assert.ok(physical.checks.connections>=4);
    assert.deepEqual(unexpected,[]);
  } finally {
    await dispatcher.idle();
    await physical.close();
    await scanner.close();
    await api.close();
    await idp.stop();
    await backend.close();
    await world.close();
    names.forEach((name,index)=>{const value=saved[index];if(value===undefined)delete process.env[name];else process.env[name]=value;});
  }
});
