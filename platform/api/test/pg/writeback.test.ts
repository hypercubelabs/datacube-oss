import test from 'node:test';
import assert from 'node:assert/strict';
import {A,WS1,buildWorld} from './world.ts';

test('HTTP writeback requires session and headers and hide nonexistent type',async()=>{
 const w=await buildWorld();
 try{
  const token=await w.token({sub:'ana',tenant:A,workspace:WS1});
  const payload={destination:{catalog:'workspace',schema:'default',table:'overlay',mode:'create'}};
  const post=(headers:Record<string,string>)=>w.fastify.inject({method:'POST',url:'/v1/object-types/missing/writeback',headers:{'content-type':'application/json',...headers},payload:JSON.stringify(payload)});
  assert.equal((await post({'idempotency-key':'no-session','if-match':'"1"'})).statusCode,401);
  assert.equal((await post({authorization:`Bearer ${token}`,'idempotency-key':'missing-match'})).statusCode,400);
  assert.equal((await post({authorization:`Bearer ${token}`,'if-match':'"1"'})).statusCode,400);
  assert.equal((await post({authorization:`Bearer ${token}`,'idempotency-key':'unknown','if-match':'"1"'})).statusCode,404);
  const status=await w.fastify.inject({method:'GET',url:'/v1/object-types/missing/writeback',headers:{authorization:`Bearer ${token}`}});assert.equal(status.statusCode,404);
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
import {unwrap} from '@datacube/catalog';
import {isValid} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {digestRow,installer} from './world.ts';

test('HTTP writeback creates unique destination, reexecuts and returns authorized status',async()=>{
 const w=await buildWorld();
 try{
  const actor=installer(A),context={requestId:'wb-http'};
  const identity={principal:{tenantId:A,workspaceId:WS1,subjectId:'ana',subjectKind:'human' as const,groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}};
  const service={...identity,principal:{...identity.principal,subjectId:'svc-worker',subjectKind:'service' as const}};
  await w.app.withTenant(A,async s=>{
   for(const [id,kind,operations,columns] of [['type','object-type',['create','read','write'],['code','note']],['dataset','dataset',['create','read'],['code']],['schema','schema',['create'],[]],['worker','dataset',['write'],['code']]] as const)
    await publishPolicy(s,{actor,requestId:context.requestId},{workspaceId:WS1,policyId:`wb-http-${id}`,subject:id==='worker'?{kind:'service',id:'svc-worker'}:{kind:'human',id:'ana'},resource:kind==='schema'?{kind,id:'workspace.default'}:{kind},operations:[...operations],allowedColumns:[...columns]});
   await w.catalog.ensureDefaultNamespaces(s,WS1,{principal:identity.principal,requestId:context.requestId});
  });
  const asset=unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,identity,{parent:null,kind:'dataset',name:'wb-http-source',classification:'internal'},'wb-http-source',context)));
  const schema={schemaVersion:'v1',columns:[{name:'code',type:'string' as const,nullable:false}]};
  const snapshot=unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,service,{commit:{dataset:asset.ref,expectedSnapshotId:null,newSnapshotId:'http-s1',metadataDigest:digestRow('1'),runId:'wb-http-run',attemptId:'wb-http-attempt',fencingToken:1,idempotencyKey:'wb-http-commit',validatedOutputDigest:digestRow('2')},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS1,kind:'iceberg-binding',id:'wb-http-binding',version:'v1'}},context)));
  const definition={typeId:'httpWb',identifierProperty:'code',properties:[{column:schema.columns[0]!,owner:'source',derivation:null},{column:{name:'note',type:'string',nullable:true},owner:'operational',derivation:null}],interfaces:[],relations:[],projection:{dataset:snapshot.outputs[0]!.resource,strategy:'materialized'}};
  unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,identity,definition,'wb-http-type',context)));
  const token=await w.token({sub:'ana',tenant:A,workspace:WS1});const auth={authorization:`Bearer ${token}`};
  const payload={destination:{catalog:'workspace',schema:'default',table:'http_wb_overlay',mode:'create'}};
  const post=(key:string,match:string)=>w.fastify.inject({method:'POST',url:'/v1/object-types/httpWb/writeback',headers:{...auth,'idempotency-key':key,'if-match':match,'content-type':'application/json'},payload:JSON.stringify(payload)});
  const created=await post('wb-http-config','"1"');assert.equal(created.statusCode,201,created.body);assert.equal(created.headers.etag,'"2"');assert.ok(isValid('ObjectTypeVersion',created.json()));
  const replay=await post('wb-http-config','"1"');assert.equal(replay.statusCode,201,replay.body);assert.deepEqual(replay.json(),created.json());
  assert.equal((await post('wb-http-stale','"1"')).statusCode,409);
  const status=await w.fastify.inject({method:'GET',url:'/v1/object-types/httpWb/writeback',headers:auth});assert.equal(status.statusCode,200,status.body);assert.ok(isValid('ObjectWritebackStatus',status.json()));assert.equal(status.json().state,'pending');
  const bob=await w.token({sub:'bob',tenant:A,workspace:WS1});assert.equal((await w.fastify.inject({method:'GET',url:'/v1/object-types/httpWb/writeback',headers:{authorization:`Bearer ${bob}`}})).statusCode,404);
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
