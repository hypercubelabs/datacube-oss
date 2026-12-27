// Physical proof HL7 v2. Publication uses the doubles of staging/Polaris from the connector suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parquetReadObjects } from 'hyparquet';
import { createSecrets,keyEntryOf } from '../../../secrets/src/index.ts';
import { grantMembership,createIdentityService } from '../../../identity/src/index.ts';
import { TestIdp } from '../../../identity/src/testing.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createSearchService } from '../../../search/src/index.ts';
import { createCatalogService } from '../../../catalog/src/index.ts';
import { createStorage,StorageGateway,PolarisSnapshotPublisher,commitPortsOf } from '../../../storage/src/index.ts';
import { createSnapshotCommitPublisher,createWorkScanner,registerEngine,registerComputePool,registerArtifact } from '../../../runs/src/index.ts';
import { adminContext,manifestFor,refOf,poolCeiling } from '../../../runs/src/testing.ts';
import { buildWorld,A,B,WS,identityOf } from '../../../runs/test/pg/world.ts';
import { buildApp,modules } from '../../../api/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { libsMatch,profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseCapabilityAuthorization,createDatabaseSandboxPreparation } from '../../../../workers/dispatcher/src/database.ts';
import { createIngestionService } from '../../src/service.ts';
import { createVolumesService } from '../../../volumes/src/index.ts';
import { hl7VolumeReader } from '../../../../workers/dispatcher/src/hl7-volume.ts';
import { unwrap } from '../../../catalog/src/index.ts';
import { databaseDocker } from '../support/database-docker.ts';

test('HL7 v2: volume gerenciado, sandbox, append restrito e cursor confirmado', {timeout:300000},async()=>{
  const need=(name:string)=>{const value=process.env[name];if(!value)throw new Error(`configure ${name}`);return value;};
  const root=fileURLToPath(new URL('../../../../',import.meta.url));
  const clock={current:new Date()},now=()=>{clock.current=new Date();return clock.current;};
  const destinations: import('../../src/database-egress.ts').DatabaseDestination[] = [];
  const key=randomBytes(32),policyKey=randomBytes(32),policy={versionKey:policyKey,now};
  const secrets=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]},now});
  const backend=await fakeBackend(),gateway=new StorageGateway({s3:backend.s3,polaris:backend.polaris});
  const endpoint = need('DATACUBE_TEST_HL7_S3_ENDPOINT');
  const storage = createStorage({
    endpoint,bucket:'hl7-proof',region:'us-east-1',
    accessKey:need('DATACUBE_TEST_HL7_S3_ACCESS'),secretKey:need('DATACUBE_TEST_HL7_S3_SECRET'),
    polarisEndpoint:endpoint,polarisCatalog:'unused',polarisCredentialFile:'unused',
    readerRoleArn:'arn:aws:iam::123456789012:role/reader',credentialTtlSeconds:900,
  });
  const volumeStorage = storage.s3;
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
  const physical=await databaseDocker({root,label:'dat286-hl7',image:need('DATACUBE_TEST_GATE_IMAGE'),key,profile,destinations,authorize}).catch(async error=>{await scanner.close();await backend.close();await world.close();throw error;});
  const files:Buffer[]=[],events:unknown[]=[],outcomes:string[]=[];
  const volumes = createVolumesService({ catalog, policy, s3:volumeStorage });
  const hooks = createIngestionService({ catalog, runs:world.runs, gateway, policy, now }).hooks({
    db:world.app,subject:'svc-dispatcher',readHl7Volume:hl7VolumeReader(catalog,policy,volumeStorage),
  });
  const dispatcher=createDispatcher({log:e=>events.push(e),db:world.app,runs:world.runs,scanner,secrets,profiles:[profile],actor:{subjectId:'svc-dispatcher',workerId:'dat286-hl7'},maxParallel:1,now,
    prepareSandbox:createDatabaseSandboxPreparation(opts),outputs:createOutputPreparer({gateway,stage:backend.stage}),
    files:{read:hooks.readFiles},results:{accept:hooks.acceptResult},
    sandbox:async args=>{
      const result=await physical.sandbox(args);outcomes.push(result.outcome);for(const file of result.files??[])files.push(file.bytes);return result;
    }});
  const idp=await TestIdp.start(),names=['DATACUBE_DATABASE_CONNECTORS','DATACUBE_CUSTOM_CONNECTORS','DATACUBE_DATABASE_DESTINATIONS'] as const;
  const saved=names.map(name=>process.env[name]);
  process.env.DATACUBE_DATABASE_CONNECTORS='on';process.env.DATACUBE_CUSTOM_CONNECTORS='on';process.env.DATACUBE_DATABASE_DESTINATIONS=JSON.stringify(destinations);
  const unexpected:unknown[]=[];
  const api=buildApp({modules:modules.filter(m=>m.name==='ingestion'),context:{readiness:[],db:world.app,runs:world.runs,secrets,security:{identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:key,policyVersionKey:policyKey}),policy,catalog,storage:storage.bind(catalog,key)}},onError:error=>unexpected.push(error)});
  let counter=0;
  const call=async(method:'POST'|'GET',url:string,body?:unknown,who='ana',tenant=A,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${await idp.token({sub:who,tenant,workspace:WS})}`,'idempotency-key':`custom-proof-${++counter}`,...headers},...(body!==undefined?{payload:body as object}:{})});
  const transaction=<T>(fn:Parameters<typeof world.app.withTenant<T>>[1],tenant=A)=>{now();return world.app.withTenant(tenant,fn);};
  const run=async()=>{now();await dispatcher.tick();await dispatcher.idle();};
  const get=async(id:string)=>{const r=await call('GET',`/v1/custom-ingestions/${id}`);assert.equal(r.statusCode,200,r.body);return r.json();};
  try{
    for(const tenant of [A,B])await transaction(async s=>{
      const admin=adminContext(tenant,WS);
      for(const who of ['ana','stranger','without-volume'])await grantMembership(s,admin,{workspaceId:WS,subjectId:who,subjectKind:'human',groups:who==='stranger'?[]:['analysts','users']});
      await registerEngine(s,admin,WS,adapter.engine);
      await registerComputePool(s,admin,WS,{poolId:'custom',engineId:'custom-python',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:poolCeiling});
      await registerArtifact(s,admin,{manifest:manifestFor(refOf(tenant,WS,'runtime','custom-python','2'),'runtime',adapter.engine.runtimeDigest)});
      for(const [kind,operations]of [['connector',['create']],['pipeline',['execute']],['compute_pool',['read','execute']],['dataset',['create','read','write','replace_snapshot']],['schema',['create','read','use_schema','create_volume']],['catalog',['read','use_catalog']]]as const)
        await publishPolicy(s,admin,{policyId:`custom-proof-${kind}`,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind},operations:[...operations],allowedColumns:['source_path','file_revision','message_index','message_control_id','segment_index','segment_type','segment']});
      await catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'custom-local-proof'});
    },tenant);
    const actor = identityOf(A,'ana',{groups:['analysts','users']});
    const context = {requestId:'hl7-proof'};
    const volume = unwrap(await transaction(s=>volumes.create(s,actor,'workspace','default',{name:'hl7_landing'},{...context,key:'hl7-create'})));
    const upload = async (path:string, value:string) => {
      const bytes = Buffer.from(value);
      const revision = unwrap(await transaction(s=>volumes.get(s,actor,volume.ref.id,context))).revision;
      const upload = unwrap(await transaction(s=>volumes.createUpload(s,actor,volume.ref.id,{path,sizeBytes:bytes.length},{...context,key:'hl7-upload-'+revision,revision})));
      const part = unwrap(await transaction(s=>volumes.putPart(s,actor,volume.ref.id,upload.ref.id,1,bytes,{...context,key:'hl7-part-'+revision,revision:upload.revision})));
      await transaction(async s=>unwrap(await volumes.complete(s,actor,volume.ref.id,upload.ref.id,{parts:[{partNumber:1,sha256:createHash('sha256').update(bytes).digest('hex')}]},{...context,key:'hl7-complete-'+revision,revision:part.revision})));
    };
    const header = (id:string) => ['MSH','^~'+String.fromCharCode(92)+'&','Synthetic','Origin','Receiver','Lab','202611030900','','ADT^A01',id,'P','2.5'].join('|');
    await upload('z-first.hl7',header('first')+'\rPID|1||Synthetic-A\r');
    const preset=await call('POST','/v1/custom-connectors/presets/hl7-v2',{});
    assert.equal(preset.statusCode,201,preset.body);
    assert.equal(preset.json().displayName,'HL7 v2');
    const created=await call('POST','/v1/custom-connections',{connector:preset.json().ref.id,name:'HL7 test',destination:null,options:{volume_id:volume.ref.id},secrets:{}});
    assert.equal(created.statusCode,201,created.body);
    const base='/v1/custom-connections/'+created.json().ref.id;
    assert.equal((await call('GET',base,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET',base,undefined,'ana',B)).statusCode,404);
    const submit=async(path:string,body:unknown)=>{
      const response=await call('POST',base+'/'+path,body,'ana',A,{'if-match':'"1"'});
      assert.equal(response.statusCode,202,response.body);
      await run();
      const status=await get(response.json().ref.id);
      assert.equal(status.state,'succeeded',JSON.stringify({status,events,outcomes}));
      return status;
    };
    const request = {connector:preset.json().ref.id,name:'Permission changed',destination:null,options:{volume_id:volume.ref.id},secrets:{}};
    assert.equal((await call('POST','/v1/custom-connections',request,'without-volume')).statusCode,404);
    const volumePolicy = { policyId:'hl7-test-read',workspaceId:WS,subject:{kind:'human' as const,id:'without-volume'},resource:{kind:'volume',id:volume.ref.id},operations:['read'] };
    await transaction(s=>publishPolicy(s,adminContext(A,WS),volumePolicy));
    const unauthorized = await call('POST','/v1/custom-connections',request,'without-volume');
    assert.equal(unauthorized.statusCode,201,unauthorized.body);
    await transaction(s=>publishPolicy(s,adminContext(A,WS),{...volumePolicy,expiresAt:new Date(0)}));
    const check = await call('POST','/v1/custom-connections/'+unauthorized.json().ref.id+'/test',{},'without-volume',A,{'if-match':'"1"'});
    assert.equal(check.statusCode,202,check.body);
    await run();
    const forbidden = await call('GET','/v1/custom-ingestions/'+check.json().ref.id,undefined,'without-volume');
    assert.equal(forbidden.statusCode,200,forbidden.body);
    assert.equal(forbidden.json().state,'failed');
    assert.ok((await submit('test',{})).tables.includes('PID'));
    const source = {table:'PID',tableOptions:{}};
    const discovery = await submit('describe',source);
    assert.equal(discovery.description.ingestionType,'append');
    const body = {source,discovery:discovery.ref.id,target:{catalog:'workspace',schema:'default',table:'hl7_patients'}};
    const first = await submit('ingestions',body);
    assert.equal(first.rows,1);
    const read = async () => {
      const file = files.at(-1)!;
      return parquetReadObjects({file:file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength) as ArrayBuffer});
    };
    assert.deepEqual((await read()).map(row=>row.message_control_id),['first']);
    await upload('a-second.hl7','BHS|batch\r'+header('second')+'\rPID|1||Synthetic-B\rBTS|1\r');
    const second = await submit('ingestions',body);
    assert.equal(second.rows,1);
    assert.deepEqual((await read()).map(row=>row.message_control_id),['second']);
    assert.equal((await submit('ingestions',body)).rows,0);
    const asset=await transaction(s=>s.query<{classification:string}>('SELECT classification FROM fundacao.assets WHERE asset_id=$1',[second.target.id]));
    assert.equal(asset.rows[0]?.classification,'restricted');
    assert.equal((await transaction(s=>s.query('SELECT 1 FROM dados.lineage WHERE run_id=$1',[second.run.id]))).rowCount,1);
    await upload('third.hl7',header('third')+'\rPID|1||Synthetic-C\r');
    const schedule = await call('POST','/v1/custom-schedules',{connection:created.json().ref.id,name:'HL7 hourly',ingestion:body,every:'hourly'});
    assert.equal(schedule.statusCode,201,schedule.body);
    await run();
    const scheduled = await get(schedule.json().lastIngestion.id);
    assert.equal(scheduled.state,'succeeded');
    assert.equal(scheduled.rows,1);
    assert.deepEqual((await read()).map(row=>row.message_control_id),['third']);
    await upload('broken.hl7','PID|1||Synthetic-Bad\r');
    const denied=await call('POST',base+'/ingestions',body,'ana',A,{'if-match':'"1"'});
    assert.equal(denied.statusCode,202,denied.body);
    const before = await transaction(s=>catalog.datasetHeadDetail(s,WS,second.target.id));
    await run();
    assert.equal((await get(denied.json().ref.id)).state,'failed');
    const after = await transaction(s=>catalog.datasetHeadDetail(s,WS,second.target.id));
    assert.equal(after?.snapshot.snapshotId,before?.snapshot.snapshotId);
    await transaction(s=>s.query("UPDATE dados.volumes SET volume_type='EXTERNAL',storage_location='s3://fixture/volume',external_location_id='fixture' WHERE volume_id=$1",[volume.ref.id]));
    assert.equal((await call('POST','/v1/custom-connections',request)).statusCode,422);
    const incompatible = await call('POST',base+'/test',{},'ana',A,{'if-match':'"1"'});
    assert.equal(incompatible.statusCode,202,incompatible.body);
    await run();
    assert.equal((await get(incompatible.json().ref.id)).state,'failed');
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
