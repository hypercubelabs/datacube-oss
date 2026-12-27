// CON-02: Real PostgreSQL and SQL source; HTTP API, safe, live authorization, Unix gateway and networkless Docker worker.
// Staging and Polaris are doubles in process; the Parquet driver files are read separately byte a byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parquetReadObjects } from 'hyparquet';
import { createSecrets,keyEntryOf } from '../../../secrets/src/index.ts';
import { grantMembership,revokeMembership,createIdentityService } from '../../../identity/src/index.ts';
import { TestIdp } from '../../../identity/src/testing.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createSearchService } from '../../../search/src/index.ts';
import { createJobScanner,createJobsScheduler } from '../../../jobs/src/index.ts';
import type { Schedulable } from '../../../jobs/src/index.ts';
import { createCatalogService,Denied } from '../../../catalog/src/index.ts';
import { StorageGateway,PolarisSnapshotPublisher,commitPortsOf } from '../../../storage/src/index.ts';
import { createSnapshotCommitPublisher,createWorkScanner,registerEngine,registerComputePool,registerArtifact } from '../../../runs/src/index.ts';
import { adminContext,manifestFor,refOf,poolCeiling } from '../../../runs/src/testing.ts';
import { buildWorld,A,B,WS,identityOf } from '../../../runs/test/pg/world.ts';
import { buildApp,modules } from '../../../api/src/index.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { createOutputPreparer } from '../../../../workers/dispatcher/src/staging.ts';
import { createDispatcher } from '../../../../workers/dispatcher/src/dispatcher.ts';
import { profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDatabaseCapabilityAuthorization,createDatabaseSandboxPreparation } from '../../../../workers/dispatcher/src/database.ts';
import { createDatabaseService } from '../../src/database-service.ts';
import { createDatabaseSchedules } from '../../src/database-schedules.ts';
import { verifyDatabaseCapability } from '../../src/database-egress.ts';
import { databaseDocker,docker } from '../support/database-docker.ts';

test('local database: discovery, full/incremental, schedule, lineage, isolation, credential and revocation', {timeout:300000},async()=>{
  const need=(name:string)=>{const value=process.env[name];if(!value)throw new Error(`configure ${name}`);return value;};
  const driver=need('DATACUBE_TEST_DATABASE_DRIVER');
  assert.ok(['sqlserver','oracle'].includes(driver));
  const container=need('DATACUBE_TEST_DATABASE_CONTAINER');
  assert.ok(container.startsWith('dat286-'));
  const host=JSON.parse(docker('inspect',container))[0].NetworkSettings.Networks.bridge.IPAddress as string;
  const port=driver==='sqlserver'?1433:1521,sourceSchema=driver==='sqlserver'?'dbo':need('DATACUBE_TEST_DATABASE_USER').toUpperCase(),sourceTable=driver==='sqlserver'?'sales':'SALES';
  assert.equal(need('DATACUBE_TEST_DATABASE_USER').toLowerCase(),'dat286_reader');
  const sourceSQL=(sql:string)=>{
    if(driver==='sqlserver'){
      const prior=process.env.SQLCMDPASSWORD;process.env.SQLCMDPASSWORD=need('DATACUBE_TEST_DATABASE_ADMIN_PASSWORD');
      try{execFileSync('docker',['exec','-e','SQLCMDPASSWORD',container,'/opt/mssql-tools18/bin/sqlcmd','-S','localhost','-U','sa','-C','-b','-d','dat286_source','-Q',sql],{stdio:['ignore','ignore','ignore']});}
      finally{if(prior===undefined)delete process.env.SQLCMDPASSWORD;else process.env.SQLCMDPASSWORD=prior;}
    }else execFileSync('docker',['exec','-i',container,'sqlplus','-s','/','as','sysdba'],{input:`WHENEVER SQLERROR EXIT SQL.SQLCODE\nALTER SESSION SET CONTAINER=FREEPDB1;\n${sql.replace(/;\s*/g,';\n')};\nCOMMIT;\nEXIT\n`,stdio:['pipe','ignore','ignore']});
  };
  sourceSQL(driver==='sqlserver'?'DELETE FROM dbo.sales WHERE id>2':'DELETE FROM DAT286_READER.SALES WHERE ID>2');
  if(driver==='oracle')sourceSQL("DELETE FROM DAT286_READER.DECIMAL_CURSOR WHERE \"VALUE\"='new'; DELETE FROM DAT286_READER.TIME_CURSOR WHERE \"VALUE\"='new'; DELETE FROM DAT286_READER.TZ_CURSOR WHERE \"VALUE\"='new'");
  const root=fileURLToPath(new URL('../../../../',import.meta.url)),clock={current:new Date()},now=()=>{clock.current=new Date();return clock.current;};
  const key=randomBytes(32),policyKey=randomBytes(32),policy={versionKey:policyKey,now},destinations=[{host,port,addresses:[host],tls:false}];
  const secrets=createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]},now});
  const backend=await fakeBackend(),gateway=new StorageGateway({s3:backend.s3,polaris:backend.polaris});
  const catalog=createCatalogService({cursorKey:key,policy,now,publisher:new PolarisSnapshotPublisher({s3:backend.s3,polaris:backend.polaris})});
  const ports=commitPortsOf({gateway,polaris:backend.polaris},catalog);
  const world=await buildWorld({clock,policyKey,secrets,outputs:ports.outputs,publisher:createSnapshotCommitPublisher(ports.publication)});
  const service=createDatabaseService({catalog,runs:world.runs,policy,now,destinations,enabled:true,secrets}),schedules=createDatabaseSchedules(service);
  const adapter=JSON.parse(readFileSync(new URL('../../../../adapters/engines/database-python/adapter.json',import.meta.url),'utf8'));
  const profile=profileFromAdapter(adapter,root),opts={db:world.app,policy,capabilityKey:key,destinations,subject:'svc-dispatcher',now};
  const authorize=createDatabaseCapabilityAuthorization(opts),scanner=createWorkScanner({connectionString:world.testDb.systemUrl});
  const physical=await databaseDocker({root,label:`dat286-${driver}`,image:need('DATACUBE_TEST_GATE_IMAGE'),key,profile,destinations,authorize});
  const files:Buffer[]=[],events:unknown[]=[],outcomes:string[]=[];
  const dispatcher=createDispatcher({log:e=>events.push(e),db:world.app,runs:world.runs,scanner,secrets,profiles:[profile],actor:{subjectId:'svc-dispatcher',workerId:`dat286-${driver}`},maxParallel:1,now,
    prepareSandbox:createDatabaseSandboxPreparation(opts),outputs:createOutputPreparer({gateway,stage:backend.stage}),
    results:{accept:(scope,spec,value)=>world.app.withTenant(scope.tenantId,s=>service.acceptResult(s,scope.workspaceId,scope.runId,scope.attemptId,spec,value))},
    sandbox:async args=>{
      const cap=verifyDatabaseCapability(key,args.job.secrets.__database_egress!,now().getTime());assert.ok(cap);
      for(const patch of [{tenantId:B},{host:'169.254.169.254'},{fencingToken:cap.fencingToken+1}])assert.equal(await authorize({...cap,...patch}),false);
      const result=await physical.sandbox(args);outcomes.push(result.outcome);for(const file of result.files??[])files.push(file.bytes);return result;
    }});
  const idp=await TestIdp.start(),saved={enabled:process.env.DATACUBE_DATABASE_CONNECTORS,destinations:process.env.DATACUBE_DATABASE_DESTINATIONS};
  process.env.DATACUBE_DATABASE_CONNECTORS='on';process.env.DATACUBE_DATABASE_DESTINATIONS=JSON.stringify(destinations);
  const unexpected:unknown[]=[],schedulables:Schedulable[]=[];
  const api=buildApp({modules:modules.filter(m=>m.name==='ingestion'),context:{readiness:[],db:world.app,runs:world.runs,secrets,schedulables,security:{identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:key,policyVersionKey:policyKey}),policy,catalog}},onError:error=>unexpected.push(error)});
  let jobScanner:ReturnType<typeof createJobScanner>|undefined,jobsScheduler:ReturnType<typeof createJobsScheduler>|undefined;
  let counter=0;
  const call=async(method:'POST'|'GET',url:string,body?:unknown,who='ana',tenant=A,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${await idp.token({sub:who,tenant,workspace:WS})}`,'idempotency-key':`local-${++counter}`,...headers},...(body!==undefined?{payload:body as any}:{})});
  const transaction=<T>(fn:Parameters<typeof world.app.withTenant<T>>[1],tenant=A)=>{now();return world.app.withTenant(tenant,fn);};
  const run=async()=>{now();await dispatcher.tick();await dispatcher.idle();};
  const get=async(id:string)=>{const r=await call('GET',`/v1/database-ingestions/${id}`);assert.equal(r.statusCode,200,r.body);return r.json();};
  try{
    for(const tenant of [A,B])await transaction(async s=>{
      const admin=adminContext(tenant,WS);
      for(const who of ['ana','stranger'])await grantMembership(s,admin,{workspaceId:WS,subjectId:who,subjectKind:'human',groups:who==='ana'?['analysts']:[]});
      await registerEngine(s,admin,WS,adapter.engine);
      await registerComputePool(s,admin,WS,{poolId:'database',engineId:'database-python',state:'ready',maxConcurrentRuns:1,maxQueuedRuns:10,budget:poolCeiling});
      await registerArtifact(s,admin,{manifest:manifestFor(refOf(tenant,WS,'runtime','database-python'),'runtime',adapter.engine.runtimeDigest)});
      for(const [kind,operations]of [['connector',['create']],['pipeline',['execute']],['compute_pool',['read','execute']],['dataset',['create','read','write','replace_snapshot']],['schema',['create','read','use_schema']],['catalog',['read','use_catalog']]]as const)
        await publishPolicy(s,admin,{policyId:`local-${kind}`,workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind},operations:[...operations],allowedColumns:['id','value','amount','occurred_at','active','payload','ID','VALUE','AMOUNT','OCCURRED_AT','ACTIVE','PAYLOAD','CURSOR_VALUE','CURSOR_AT']});
      await catalog.ensureDefaultNamespaces(s,WS,{principal:admin.actor,requestId:'local-proof'});
    },tenant);
    const password=need('DATACUBE_TEST_DATABASE_PASSWORD'),request={name:driver,driver,host,port,database:need('DATACUBE_TEST_DATABASE_NAME'),username:need('DATACUBE_TEST_DATABASE_USER'),password};
    assert.equal((await call('POST','/v1/database-connections',request,'stranger')).statusCode,403);
    let r=await call('POST','/v1/database-connections',request);assert.equal(r.statusCode,201,r.body);assert.ok(!r.body.includes(password));
    const connection=r.json(),base=`/v1/database-connections/${connection.ref.id}`;
    assert.equal((await call('GET',base,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET',base,undefined,'ana',B)).statusCode,404);
    r=await call('POST',`${base}/test`,{},'ana',A,{'if-match':'"1"'});assert.equal(r.statusCode,202,r.body);
    await run();const tested=await get(r.json().ref.id);assert.equal(tested.state,'succeeded',JSON.stringify(tested));
    r=await call('GET',`${base}/tables?schema=${sourceSchema}`);assert.equal(r.statusCode,200,r.body);assert.ok(r.json().items.some((t:any)=>t.name===sourceTable));
    const watermark=driver==='oracle'?'ID':'id',body={sourceSchema,sourceTable,target:{catalog:'workspace',schema:'default',table:`local_${driver}`},mode:'full',watermarkColumn:watermark};
    r=await call('POST',`${base}/ingestions`,body,'ana',A,{'if-match':'"1"'});assert.equal(r.statusCode,202,r.body);
    await run();const full=await get(r.json().ref.id);assert.equal(full.state,'succeeded',JSON.stringify({full,outcomes,events}));assert.equal(full.rows,3);assert.equal(full.watermark.value,'2');
    assert.ok(files.length>0);const bytes=files.at(-1)!;assert.equal(bytes.subarray(0,4).toString(),'PAR1');
    const rows=await parquetReadObjects({file:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer});
    assert.equal(rows.length,3);assert.deepEqual(rows.map((row:any)=>String(row[watermark])).sort(),['1','2','2']);
    const value=driver==='oracle'?'VALUE':'value';assert.deepEqual(rows.map((row:any)=>row[value]).sort(),['one','tie','two']);
    const first=rows.find((row:any)=>row[value]==='one') as any;
    assert.equal(String(first[driver==='oracle'?'AMOUNT':'amount']),'12.34');
    const binary=first[driver==='oracle'?'PAYLOAD':'payload'];
    assert.deepEqual(typeof binary==='string'?Buffer.from(binary,'latin1'):Buffer.from(binary),Buffer.from([1,2]));
    const micros=Buffer.alloc(8);micros.writeBigInt64LE(BigInt(Date.parse('2026-11-02T12:00:00Z'))*1000n+123456n);
    assert.ok(bytes.includes(micros),'Parquet saves the six digits of the timestamp');
    const facts=await transaction(s=>s.query('SELECT run_id,outputs FROM dados.lineage WHERE run_id=$1',[full.run.id]));assert.equal(facts.rowCount,1);assert.ok(facts.rows[0]!.outputs.some((output:any)=>output.snapshotId===full.snapshot.snapshotId));
    const incremental={...body,mode:'incremental'};
    if(driver==='oracle'){
      // Refusals of driver accuracy and conversions cannot produce approximate watermark or duplicate the same second.
      for(const scenario of [
        {table:'DECIMAL_CURSOR',column:'CURSOR_VALUE',initial:'1234567890123456.78',next:'1234567890123456.79',sql:"INSERT INTO DAT286_READER.DECIMAL_CURSOR VALUES(1234567890123456.79,'new')"},
        {table:'TIME_CURSOR',column:'CURSOR_AT',initial:'2026-11-02T15:00:00.234567Z',next:'2026-11-02T15:00:00.345678Z',sql:"INSERT INTO DAT286_READER.TIME_CURSOR VALUES(TIMESTAMP '2026-11-02 15:00:00.345678','new')"},
        {table:'TZ_CURSOR',column:'CURSOR_AT',initial:'2026-11-02T15:00:00.234567Z',next:'2026-11-02T15:00:00.345678Z',sql:"INSERT INTO DAT286_READER.TZ_CURSOR VALUES(TO_TIMESTAMP_TZ('2026-11-02 09:00:00.345678 -06:00','YYYY-MM-DD HH24:MI:SS.FF6 TZH:TZM'),'new')"},
      ]){
        const initial={...body,sourceTable:scenario.table,watermarkColumn:scenario.column,target:{...body.target,table:scenario.table.toLowerCase()}};
        let response=await call('POST',`${base}/ingestions`,initial,'ana',A,{'if-match':'"1"'});assert.equal(response.statusCode,202,response.body);await run();
        let operation=await get(response.json().ref.id);assert.equal(operation.state,'succeeded',JSON.stringify({operation,scenario:scenario.table,outcomes,events}));assert.equal(operation.rows,2);assert.equal(operation.watermark.value,scenario.initial);
        sourceSQL(scenario.sql);
        response=await call('POST',`${base}/ingestions`,{...initial,mode:'incremental'},'ana',A,{'if-match':'"1"'});assert.equal(response.statusCode,202,response.body);await run();
        operation=await get(response.json().ref.id);assert.equal(operation.state,'succeeded',JSON.stringify(operation));assert.equal(operation.rows,1,scenario.table);assert.equal(operation.watermark.value,scenario.next);
        response=await call('POST',`${base}/ingestions`,{...initial,mode:'incremental'},'ana',A,{'if-match':'"1"'});assert.equal(response.statusCode,202,response.body);await run();
        operation=await get(response.json().ref.id);assert.equal(operation.state,'succeeded',JSON.stringify(operation));assert.equal(operation.rows,0,scenario.table);assert.equal(operation.watermark.value,scenario.next);
      }
    }
    // Tenant C has only the connection and a due schedule: no Job or other service can make it appear on the scanner.
    const C='database-only',onlyId='only-database-schedule';
    await transaction(async s=>{
      const admin=adminContext(C,WS),identity=identityOf(C,'ana');
      await grantMembership(s,admin,{workspaceId:WS,subjectId:'ana',subjectKind:'human',groups:['analysts']});
      await publishPolicy(s,admin,{policyId:'only-create',workspaceId:WS,subject:{kind:'group',id:'analysts'},resource:{kind:'connector'},operations:['create']});
      const source=await service.create(s,identity,request,'only-source',{requestId:'only-source'});assert.ok(!(source instanceof Denied));
      await s.query("INSERT INTO dados.database_schedules(tenant_id,workspace_id,schedule_id,connection_id,ingestion,every,principal,next_run_at,created_at) VALUES($1,$2,$3,$4,$5::jsonb,'15m',$6::jsonb,$7,$7)",[C,WS,onlyId,source.ref.id,JSON.stringify(incremental),JSON.stringify(identity.principal),new Date(Date.now()-1000)]);
    },C);
    jobScanner=createJobScanner({connectionString:world.testDb.systemUrl});assert.ok((await jobScanner.tenants()).includes(C),'scanner should discover tenant with SQL schedule only');
    jobsScheduler=createJobsScheduler({db:world.app,scanner:jobScanner,schedulables,now,onError:error=>unexpected.push(error)});
    await jobsScheduler.tick();
    assert.equal((await transaction(s=>s.query('SELECT failures FROM dados.database_schedules WHERE schedule_id=$1',[onlyId]),C)).rows[0]!.failures,1,'the calendar registered in the API was called by the actual scheduler');
    await transaction(s=>s.query("UPDATE dados.database_schedules SET state='paused' WHERE schedule_id=$1",[onlyId]),C);
    assert.equal((await transaction(s=>s.query('SELECT 1 FROM dados.database_schedules WHERE schedule_id=$1',[onlyId]))).rowCount,0,'RLS oculta o tenant C');
    const scheduleBody={connection:connection.ref.id,ingestion:incremental,every:'15m'};
    r=await call('POST','/v1/database-schedules',scheduleBody,'ana',A,{'idempotency-key':'schedule-once'});assert.equal(r.statusCode,201,r.body);
    const schedule=r.json();await run();assert.equal((await get(schedule.lastIngestion.id)).rows,0,'the agenda resumes the confirmed brand');
    assert.equal((await call('POST','/v1/database-schedules',scheduleBody,'ana',A,{'idempotency-key':'schedule-once'})).json().ref.id,schedule.ref.id,'replay does not create another agenda or run');
    assert.equal((await call('GET',`/v1/database-schedules/${schedule.ref.id}`,undefined,'stranger')).statusCode,404);
    assert.equal((await call('GET',`/v1/database-schedules/${schedule.ref.id}`,undefined,'ana',B)).statusCode,404);
    sourceSQL(driver==='sqlserver'?"INSERT INTO dbo.sales VALUES(3,N'new',42.35,'2026-11-02T12:00:03.123456',1,0x04),(3,N'same watermark',0.02,'2026-11-02T12:00:04.000001',0,NULL)":"INSERT INTO DAT286_READER.SALES VALUES(3,'new',42.35,TIMESTAMP '2026-11-02 12:00:03.123456',1,HEXTORAW('04')); INSERT INTO DAT286_READER.SALES VALUES(3,'same watermark',0.02,TIMESTAMP '2026-11-02 12:00:04.000001',0,NULL)");
    await transaction(s=>s.query('UPDATE dados.database_schedules SET next_run_at=$2 WHERE schedule_id=$1',[schedule.ref.id,new Date(Date.now()-1000)]));
    await transaction(s=>schedules.tick(s));await run();
    r=await call('GET',`/v1/database-schedules/${schedule.ref.id}`);assert.equal(r.statusCode,200,r.body);assert.notEqual(r.json().lastIngestion.id,schedule.lastIngestion.id);
    const freshSchedule=r.json(),added=await get(freshSchedule.lastIngestion.id);assert.equal(added.state,'succeeded');assert.equal(added.rows,2);assert.equal(added.watermark.value,'3');
    const addedBytes=files.at(-1)!,addedRows=await parquetReadObjects({file:addedBytes.buffer.slice(addedBytes.byteOffset,addedBytes.byteOffset+addedBytes.byteLength)as ArrayBuffer});
    assert.deepEqual(addedRows.map((row:any)=>row[value]).sort(),['new','same watermark']);
    assert.equal((await call('POST',`/v1/database-schedules/${schedule.ref.id}/pause`,{},'ana',A,{'if-match':'"1"'})).statusCode,409,'CAS refusal revision prior to shooting');
    r=await call('GET',`/v1/database-schedules/${schedule.ref.id}`);
    r=await call('POST',`/v1/database-schedules/${schedule.ref.id}/pause`,{},'ana',A,{'if-match':`"${r.json().revision}"`});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'paused');
    for(const table of ['dados.database_connections','dados.database_operations','dados.database_schedules','fundacao.audit','fundacao.idempotency'])assert.equal((await world.testDb.admin.query(`SELECT 1 FROM ${table} WHERE to_jsonb(${table.split('.')[1]})::text LIKE $1`,[`%${password}%`])).rowCount,0,table);
    assert.equal((await transaction(s=>s.query('SELECT 1 FROM dados.database_schedules'),B)).rowCount,0);
    r=await call('POST','/v1/database-connections',{...request,name:'wrong',password:randomBytes(24).toString('hex')});assert.equal(r.statusCode,201,r.body);
    r=await call('POST',`/v1/database-connections/${r.json().ref.id}/test`,{},'ana',A,{'if-match':'"1"'});assert.equal(r.statusCode,202,r.body);await run();assert.equal((await get(r.json().ref.id)).state,'failed');
    assert.ok(physical.checks.allowed>0);
    // After a run bem-sucedido, admissions that fail by review without discovery accumulate and pause in the fifth attempt.
    r=await call('POST',`/v1/database-schedules/${schedule.ref.id}/resume`,{},'ana',A,{'if-match':`"${(await call('GET',`/v1/database-schedules/${schedule.ref.id}`)).json().revision}"`});assert.equal(r.statusCode,200,r.body);
    const rotated=await api.inject({method:'PUT',url:`${base}/password`,headers:{authorization:`Bearer ${await idp.token({sub:'ana',tenant:A,workspace:WS})}`,'idempotency-key':'rotate-source','if-match':'"1"'},payload:{password}});assert.equal(rotated.statusCode,200,rotated.body);
    for(let failures=1;failures<=5;failures++){
      await transaction(s=>s.query('UPDATE dados.database_schedules SET next_run_at=$2 WHERE schedule_id=$1',[schedule.ref.id,new Date(Date.now()-1000)]));await transaction(s=>schedules.tick(s));
      const stored=(await transaction(s=>s.query('SELECT failures,state FROM dados.database_schedules WHERE schedule_id=$1',[schedule.ref.id]))).rows[0]!;
      assert.equal(stored.failures,failures);assert.equal(stored.state,failures===5?'paused':'active');
    }
    // Revoking identity prevents new execution and pauses the agenda; the secret does not authorize itself.
    r=await call('POST',`/v1/database-schedules/${schedule.ref.id}/resume`,{},'ana',A,{'if-match':`"${(await call('GET',`/v1/database-schedules/${schedule.ref.id}`)).json().revision}"`});assert.equal(r.statusCode,200,r.body);
    await transaction(s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'ana'}));
    await transaction(s=>s.query('UPDATE dados.database_schedules SET next_run_at=$2 WHERE schedule_id=$1',[schedule.ref.id,new Date(Date.now()-1000)]));await transaction(s=>schedules.tick(s));
    assert.equal((await transaction(s=>s.query('SELECT state FROM dados.database_schedules WHERE schedule_id=$1',[schedule.ref.id]))).rows[0]!.state,'paused');
    assert.deepEqual(unexpected,[]);
  }finally{
    await jobsScheduler?.close();await jobScanner?.close();await api.close();await idp.stop();await physical.close();await scanner.close();await backend.close();await world.close();
    for(const [name,value]of [['DATACUBE_DATABASE_CONNECTORS',saved.enabled],['DATACUBE_DATABASE_DESTINATIONS',saved.destinations]]as const)if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
});
