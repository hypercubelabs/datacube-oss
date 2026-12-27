// CON-14: API, PostgreSQL, safe, live authorization, gateway and real Docker execution.
// The publisher uses the staging/Polaris doubles shared by OData physical tests.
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
import { createJobScanner,createJobsScheduler } from '../../../jobs/src/index.ts';
import type { Schedulable } from '../../../jobs/src/index.ts';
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
import { acceptCustomResult } from '../../src/custom-run.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
import { databaseDocker,docker } from '../support/database-docker.ts';

const source=`import json
import urllib.request
from pyspark.sql.types import StructType, StructField, LongType, StringType
class LakeflowConnect:
    def __init__(self, options):
        self.url=options["url"]
        self.token=options["token"]
    def fetch(self, path):
        req=urllib.request.Request(self.url+path,headers={"Authorization":"Bearer "+self.token})
        with urllib.request.urlopen(req,timeout=5) as response:
            return json.load(response)
    def list_tables(self):
        return self.fetch("/tables")
    def get_table_schema(self, name, options):
        return StructType([StructField("id",LongType(),False),StructField("value",StringType(),False)])
    def read_table_metadata(self, name, options):
        return {"ingestion_type":"append","primary_keys":["id"],"cursor_field":"id"}
    def read_table(self, name, offset, options):
        last=offset.get("id",0)
        rows=self.fetch("/rows?after="+str(last))
        return iter(rows), {"id": max((row["id"] for row in rows),default=last)}
`;

test('Custom Connector: HTTP, safe, sandbox, Parquet, publication, cursor, schedule and lineage', {timeout:300000},async()=>{
  const need=(name:string)=>{const value=process.env[name];if(!value)throw new Error(`configure ${name}`);return value;};
  const container=need('DATACUBE_TEST_CUSTOM_SOURCE');
  assert.equal(container,'dat286-custom-source');
  const host=JSON.parse(docker('inspect',container))[0].NetworkSettings.Networks.bridge.IPAddress as string;
  const port=8080;
  const root=fileURLToPath(new URL('../../../../',import.meta.url));
  const clock={current:new Date()},now=()=>{clock.current=new Date();return clock.current;};
  const key=randomBytes(32),policyKey=randomBytes(32),policy={versionKey:policyKey,now},destinations=[{host,port,addresses:[host],tls:false}];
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
  const physical=await databaseDocker({root,label:'dat286-custom',image:need('DATACUBE_TEST_GATE_IMAGE'),key,profile,destinations,authorize}).catch(async error=>{await scanner.close();await backend.close();await world.close();throw error;});
  const files:Buffer[]=[],events:unknown[]=[],outcomes:string[]=[];
  const dispatcher=createDispatcher({log:e=>events.push(e),db:world.app,runs:world.runs,scanner,secrets,profiles:[profile],actor:{subjectId:'svc-dispatcher',workerId:'dat286-custom'},maxParallel:1,now,
    prepareSandbox:createDatabaseSandboxPreparation(opts),outputs:createOutputPreparer({gateway,stage:backend.stage}),
    results:{accept:(scope,spec,value)=>world.app.withTenant(scope.tenantId,s=>acceptCustomResult(s,scope.workspaceId,scope.runId,scope.attemptId,spec,value))},
    sandbox:async args=>{
      const cap=verifyDatabaseCapability(key,JSON.parse(args.job.secrets.__custom_egress!)[0],now().getTime());assert.ok(cap);
      for(const patch of [{tenantId:B},{host:'169.254.169.254'},{fencingToken:cap.fencingToken+1}])assert.equal(await authorize({...cap,...patch}),false);
      const result=await physical.sandbox(args);outcomes.push(result.outcome);for(const file of result.files??[])files.push(file.bytes);return result;
    }});
  const idp=await TestIdp.start(),names=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS','DATACUBE_DATABASE_DESTINATIONS'] as const;
  const saved=names.map(name=>process.env[name]);
  process.env.DATACUBE_DATABASE_CONNECTORS='on';process.env.DATACUBE_CUSTOM_CONNECTORS='on';process.env.DATACUBE_DATABASE_DESTINATIONS=JSON.stringify(destinations);
  const unexpected:unknown[]=[],schedulables:Schedulable[]=[];
  const api=buildApp({modules:modules.filter(m=>m.name==='ingestion'),context:{readiness:[],db:world.app,runs:world.runs,secrets,schedulables,security:{identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:key,policyVersionKey:policyKey}),policy,catalog}},onError:error=>unexpected.push(error)});
  let counter=0;
  const call=async(method:'POST'|'GET',url:string,body?:unknown,who='ana',tenant=A,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${await idp.token({sub:who,tenant,workspace:WS})}`,'idempotency-key':`custom-proof-${++counter}`,...headers},...(body!==undefined?{payload:body as object}:{})});
  const transaction=<T>(fn:Parameters<typeof world.app.withTenant<T>>[1],tenant=A)=>{now();return world.app.withTenant(tenant,fn);};
  const run=async()=>{now();await dispatcher.tick();await dispatcher.idle();};
  const get=async(id:string)=>{const r=await call('GET',`/v1/custom-ingestions/${id}`);assert.equal(r.statusCode,200,r.body);return r.json();};
  let jobScanner:ReturnType<typeof createJobScanner>|undefined, scheduler:ReturnType<typeof createJobsScheduler>|undefined;
  try{
    for(const tenant of [A,B])await transaction(async s=>{
      const admin=adminContext(tenant,WS);
      for(const who of ['ana','stranger'])await grantMembership(s,admin,{workspaceId:WS,subjectId:who,subjectKind:'human',groups:who==='ana'?['analysts','users']:[]});
      await registerEngine(s,admin,WS,adapter.engine);
      await registerComputePool(s,admin,WS,{poolId:'custom',engineId:'custom-python',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:poolCeiling});
      await registerArtifact(s,admin,{manifest:manifestFor(refOf(tenant,WS,'runtime','custom-python','2'),'runtime',adapter.engine.runtimeDigest)});
      for(const [kind,operations]of [['connector',['create']],['pipeline',['execute']],['compute_pool',['read','execute']],['dataset',['create','read','write','replace_snapshot']],['schema',['create','read','use_schema']],['catalog',['read','use_catalog']]]as const)
        await publishPolicy(s,admin,{policyId:`custom-proof-${kind}`,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind},operations:[...operations],allowedColumns:['id','value']});
      await catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'custom-local-proof'});
    },tenant);
    const credential=need('DATACUBE_TEST_CUSTOM_TOKEN');
    const registration={sourceName:'orders',source,connectionSpec:'display_name: Orders\nconnection:\n  parameters:\n    - {name: url, type: string, required: true}\n    - {name: token, type: string, required: true, secret: true}'};
    assert.equal((await call('POST','/v1/custom-connectors',registration,'stranger')).statusCode,403);
    const registered=await call('POST','/v1/custom-connectors',registration);
    assert.equal(registered.statusCode,201,registered.body);
    assert.ok(!registered.body.includes('urllib'));
    const created=await call('POST','/v1/custom-connections',{connector:registered.json().ref.id,name:'Orders',destination:{host,port,tls:false},options:{url:`http://${host}:${port}`},secrets:{token:credential}});
    assert.equal(created.statusCode,201,created.body);
    assert.ok(!created.body.includes(credential));
    const connection=created.json(),base=`/v1/custom-connections/${connection.ref.id}`;
    assert.equal((await call('GET',base,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET',base,undefined,'ana',B)).statusCode,404);
    const submit=async(path:string,body:unknown,endpoint=base)=>{
      const response=await call('POST',endpoint+'/'+path,body,'ana',A,{'if-match':'"1"'});
      assert.equal(response.statusCode,202,response.body);await run();
      const status=await get(response.json().ref.id);
      assert.equal(status.state,'succeeded',JSON.stringify({status,events,outcomes}));return status;
    };
    assert.deepEqual((await submit('test',{})).tables,['orders']);
    const input={table:'orders',tableOptions:{}};
    const described=await submit('describe',input);
    assert.equal(described.description.ingestionType,'append');
    const ingestion={source:input,discovery:described.ref.id,target:{catalog:'workspace',schema:'default',table:'custom_orders'}};
    const first=await submit('ingestions',ingestion);
    assert.equal(first.rows,2);
    assert.ok(first.snapshot.snapshotId);
    const firstFile=files.at(-1)!;
    const rows=await parquetReadObjects({file:firstFile.buffer.slice(firstFile.byteOffset,firstFile.byteOffset+firstFile.byteLength) as ArrayBuffer});
    assert.deepEqual(rows.map(row=>[String(row.id),row.value]),[['1','one'],['2','two']]);
    assert.equal((await transaction(s=>s.query('SELECT run_id FROM dados.lineage WHERE run_id=$1',[first.run.id]))).rowCount,1);
    docker('exec',container,'node','-e',"require('fs').writeFileSync('/data/count','3')");
    const next=await submit('ingestions',ingestion);
    assert.equal(next.rows,1);
    assert.notEqual(next.snapshot.snapshotId,first.snapshot.snapshotId);
    const listed=await call('GET','/v1/connectors');
    assert.equal(listed.statusCode,200,listed.body+' '+unexpected.map(error=>error instanceof Error?error.stack:String(error)).join(' '));
    const pipeline=listed.json().items.find((item:{adapter:string})=>item.adapter==='custom');
    assert.ok(pipeline);
    assert.equal(pipeline.dataset.id,first.target.id);
    assert.equal(pipeline.secret,null);
    assert.equal(pipeline.cursor,null);
    assert.equal((await call('GET','/v1/connectors/'+pipeline.ref.id,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET','/v1/connectors/'+pipeline.ref.id,undefined,'ana',B)).statusCode,404);
    const started=await call('POST','/v1/connectors/'+pipeline.ref.id+'/start',{},'ana',A,{'if-match':'"'+pipeline.ref.version+'"'});
    assert.equal(started.statusCode,202,started.body);
    await run();
    const startedRow=await transaction(s=>s.query<{operation_id:string}>('SELECT operation_id FROM dados.custom_operations WHERE run_id=$1',[started.json().ref.id]));
    assert.equal((await get(startedRow.rows[0]!.operation_id)).state,'succeeded');

    assert.ok(!JSON.stringify({events,next}).includes(credential));
    const schedule=await call('POST','/v1/custom-schedules',{connection:connection.ref.id,name:'Orders hourly',ingestion,every:'hourly'});
    assert.equal(schedule.statusCode,201,schedule.body);
    await run();
    assert.equal((await get(schedule.json().lastIngestion.id)).state,'succeeded');
    await transaction(s=>s.query('UPDATE dados.custom_schedules SET next_run_at=clock_timestamp() WHERE tenant_id=$1 AND schedule_id=$2',[A,schedule.json().ref.id]));
    jobScanner=createJobScanner({connectionString:world.testDb.systemUrl});
    scheduler=createJobsScheduler({db:world.app,scanner:jobScanner,now,schedulables});
    await scheduler.tick();
    await run();
    const scheduled=await call('GET','/v1/custom-schedules/'+schedule.json().ref.id);
    assert.equal(scheduled.statusCode,200,scheduled.body);
    assert.notEqual(scheduled.json().lastIngestion.id,schedule.json().lastIngestion.id);
    assert.equal((await get(scheduled.json().lastIngestion.id)).state,'succeeded');

    const snapshotDefinition=await call('POST','/v1/custom-connectors',{...registration,sourceName:'orders_snapshot',source:source.replace('"append"','"snapshot"')});
    assert.equal(snapshotDefinition.statusCode,201,snapshotDefinition.body);
    const snapshotConnection=await call('POST','/v1/custom-connections',{connector:snapshotDefinition.json().ref.id,name:'Orders snapshot',destination:{host,port,tls:false},options:{url:'http://'+host+':'+port},secrets:{token:credential}});
    assert.equal(snapshotConnection.statusCode,201,snapshotConnection.body);
    const endpoint='/v1/custom-connections/'+snapshotConnection.json().ref.id;
    const snapshotSource=await submit('describe',input,endpoint);
    assert.equal(snapshotSource.description.ingestionType,'snapshot');
    const snapshot=await submit('ingestions',{...ingestion,discovery:snapshotSource.ref.id,target:{...ingestion.target,table:'custom_orders_snapshot'}},endpoint);
    assert.equal(snapshot.rows,3);
    assert.ok(snapshot.snapshot.snapshotId);
    assert.ok(physical.checks.connections>=4);
    assert.deepEqual(unexpected,[]);
  } finally {
    await scheduler?.close();
    await jobScanner?.close();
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
