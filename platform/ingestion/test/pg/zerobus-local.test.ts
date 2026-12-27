import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { zerobusScope } from '../../src/zerobus.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parquetReadObjects } from 'hyparquet';
import { buildApp, modules } from '../../../api/src/index.ts';
import { createIdentityService, grantMembership } from '../../../identity/src/index.ts';
import { TestIdp } from '../../../identity/src/testing.ts';
import { publishPolicy } from '../../../policy/src/index.ts';
import { createSearchService } from '../../../search/src/index.ts';
import { adminContext } from '../../../runs/src/testing.ts';
import { fakeBackend } from '../../../../workers/dispatcher/test/support/fake-backend.ts';
import { buildTableWorld, A, WS } from '../../../../workers/dispatcher/test/support/tabelas.ts';
import { profileFromAdapter } from '../../../../workers/dispatcher/src/profiles.ts';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';

test('Streaming Ingestion REST: authenticated service, staging, replay, publication and cleaning', {timeout:120000}, async () => {
  const worker = process.env.DATACUBE_TEST_ZEROBUS_WORKER;
  assert.ok(worker, 'Configure disposable Worker Docker volume');
  const profile=profileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/engines/python-sandbox/adapter.json',import.meta.url),'utf8')),fileURLToPath(new URL('../../../../',import.meta.url)));
  profile.workerDir=worker;
  const proxy=createDockerProxy({upstream:{socketPath:process.platform==='win32'?'//./pipe/dockerDesktopLinuxEngine':'/var/run/docker.sock'},profiles:[profile]});
  const execute=dockerSandbox(createDockerClient(await proxy.listen({host:'127.0.0.1',port:0})));
  const outputs:Buffer[]=[];
  const world=await buildTableWorld(await fakeBackend(),{ingestion:{},profiles:[profile],sandbox:async args=>{
    const result=await execute(args);
    for(const file of result.files??[])outputs.push(file.bytes);
    return result;
  }});
  const idp=await TestIdp.start();
  const policy={versionKey:world.policyKey,now:()=>world.clock.current};
  const api=buildApp({modules:modules.filter(module=>module.name==='ingestion'),context:{
    readiness:[],db:world.app,runs:world.runs.runs,ingestion:world.ingestion,
    security:{policy,catalog:world.catalog,identity:createIdentityService({config:idp.config()}),search:createSearchService({cursorKey:world.policyKey,policyVersionKey:world.policyKey})},
  }});
  try {
    const ctx=adminContext(A,WS);
    const columnNames=['id','amount'];
    const schema={schemaVersion:'1',columns:[{name:'id',type:'integer',nullable:false},{name:'amount',type:'decimal',nullable:false,precision:18,scale:9}]} as const;
    const dataset=await world.dataset('Streaming Ingestion proof',{schema:{...schema,columns:[...schema.columns]},rows:[]});
    await world.app.withTenant(A,async s=>{
      await world.catalog.ensureDefaultNamespaces(s,WS,{principal:ctx.actor,requestId:ctx.requestId});
      await world.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'zerobus_proof',datasetId:dataset.id,createdBy:ctx.actor.subjectId,now:world.clock.current,ownershipActor:ctx.actor,requestId:ctx.requestId});
      for(const sub of ['zerobus-writer','zerobus-reader']) {
        await grantMembership(s,ctx,{workspaceId:WS,subjectId:sub,subjectKind:'service',groups:[]});
        for(const [kind,operations] of [['catalog',['read','use_catalog']],['schema',['read','use_schema']],['dataset',sub==='zerobus-writer'?['read','write']:['read']],['pipeline',['execute']],['compute_pool',['read','execute']]] as const)
          await publishPolicy(s,ctx,{policyId:sub+'-'+kind,workspaceId:WS,subject:{kind:'service',id:sub},resource:{kind},operations:[...operations],allowedColumns:columnNames});
      }
    });
    const path='/zerobus/v1/tables/workspace.default.zerobus_proof/insert';
    const credential=async (access:'read'|'write')=>{
      const id=randomUUID(),secret=randomBytes(32).toString('base64url');
      await world.app.withTenant(A,s=>s.query(
        "INSERT INTO aplicacoes.credentials(tenant_id,workspace_id,credential_id,subject_id,subject_kind,name,verifier,expires_at,scopes) VALUES($1,$2,$3,'zerobus-writer','service','Streaming Ingestion proof',$4,clock_timestamp()+interval '1 hour',$5)",
        [A,WS,id,createHash('sha256').update(secret).digest('hex'),JSON.stringify([{family:'dados',access}])]));
      return 'dcpat.'+Buffer.from(A).toString('base64url')+'.'+id+'.'+secret;
    };
    const writeToken=await credential('write'), readToken=await credential('read');
    const post=async (sub:string,key:string,body:string,token?:string)=>api.inject({method:'POST',url:path,headers:{
      authorization:'Bearer '+(token??await idp.token({sub,tenant:A,workspace:WS})),'content-type':'application/json','idempotency-key':key,
    },payload:body});
    const body='[{"id":9223372036854775807,"amount":123456789.123456789}]';
    assert.equal((await post('zerobus-reader','zerobus-denied',body)).statusCode,404);
    assert.equal((await post('zerobus-writer','zerobus-invalid','[{"id":1,"extra":2}]')).statusCode,400);
    assert.equal((await post('zerobus-writer','zerobus-token-read',body,readToken)).statusCode,403);
    const accepted=await post('zerobus-writer','zerobus-first',body,writeToken);
    assert.equal(accepted.statusCode,200,accepted.body);
    assert.deepEqual(accepted.json(),{});
    const location=String(accepted.headers.location);
    assert.match(location,/^\/v1\/runs\//);
    assert.equal((await post('zerobus-writer','zerobus-first',body)).headers.location,location);
    assert.equal((await post('zerobus-writer','zerobus-first','[{"id":1,"amount":0}]')).statusCode,409);
    assert.equal((await post('zerobus-writer','zerobus-busy',body)).statusCode,429);
    await world.dispatcher.tick();
    await world.dispatcher.idle();
    const projected=await api.inject({method:'GET',url:'/v1/connectors',headers:{
      authorization:'Bearer '+await idp.token({sub:'zerobus-writer',tenant:A,workspace:WS}),
    }});
    assert.equal(projected.statusCode,200,projected.body);
    assert.ok(projected.json().items.some((item:{adapter:string;dataset?:{id:string}})=>item.adapter==='zerobus'&&item.dataset?.id===dataset.id),projected.body);
    const runId=location.split('/').at(-1)!;
    const snapshot=await world.app.withTenant(A,s=>world.catalog.receiptOfRun(s,WS,dataset.id,runId));
    assert.ok(snapshot,JSON.stringify(world.events));
    const bytes=outputs[0]!;
    const rows=await parquetReadObjects({file:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer});
    assert.equal(String(rows[0]?.id),'9223372036854775807');
    const orphanId='zerobus-orphan-proof';
    const orphanScope=zerobusScope(A,WS,orphanId);
    await world.app.withTenant(A,s=>s.query(
      "INSERT INTO dados.zerobus_batches(tenant_id,workspace_id,batch_id,dataset_id,created_at) VALUES($1,$2,$3,$4,clock_timestamp()-interval '11 minutes')",
      [A,WS,orphanId,dataset.id]));
    const orphanBytes=Buffer.from('disposable');
    const orphan=await world.gateway.putStaged(orphanScope,'file',orphanBytes,createHash('sha256').update(orphanBytes).digest('hex'));
    assert.ok(await world.gateway.readStaged(orphan));
    const cleaned=await world.app.withTenant(A,s=>world.ingestion!.reconcile(s,{requestId:'zerobus-cleanup'}));
    assert.ok(cleaned>=2);
    await assert.rejects(world.gateway.readStaged(orphan));
    assert.equal((await world.app.withTenant(A,s=>s.query('SELECT staged_key FROM dados.zerobus_batches WHERE run_id=$1',[runId]))).rows[0]?.staged_key,null);
  } finally {
    await api.close();
    await idp.stop();
    await world.close();
    await proxy.close();
  }
});
