import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { Principal,ResourceRef,TypedValue } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { A,B,WS1,buildWorld,digestRow,installer } from './world.ts';

const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:subjectId==='ana'?['analysts']:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const str=(value:string):TypedValue=>({type:'string',value});
const ref=(kind:string,id:string,version='current'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});

test('HTTP interfaces: authentication, versions, CAS and authorized polymorphic query',async()=>{
 const w=await buildWorld();
 try{
  const actor=installer(A), context={requestId:'interface-http'};
  await w.app.withTenant(A,async s=>{
   for(const [kind,operations,allowedColumns] of [['object-interface',['create'],[]],['object-type',['create','read','write'],['code']],['dataset',['create','read','write'],['code']]] as const)
    await publishPolicy(s,{actor,requestId:context.requestId},{workspaceId:WS1,policyId:`http-interface-${kind}`,subject:{kind:'human',id:'ana'},resource:{kind},operations:[...operations],allowedColumns:[...allowedColumns]});
   await publishPolicy(s,{actor,requestId:context.requestId},{workspaceId:WS1,policyId:'http-interface-worker',subject:{kind:'service',id:'svc-worker'},resource:{kind:'dataset'},operations:['read','write'],allowedColumns:['code']});
  });
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1}),zed=await w.token({sub:'zed',tenant:B,workspace:WS1});
  const send=(method:'GET'|'POST',url:string,token:string|null,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{...(token?{authorization:`Bearer ${token}`} : {}),...(payload===undefined?{}:{'content-type':'application/json'}),...headers},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
  const body={id:'asset',displayName:'Asset',properties:[{column:{name:'code',type:'string',nullable:false},required:true}],links:[],actions:[]};
  assert.equal((await send('POST','/v1/object-interfaces',null,body,{'idempotency-key':'no-session'})).statusCode,401);
  assert.equal((await send('POST','/v1/object-interfaces',bob,body,{'idempotency-key':'denied'})).statusCode,403);
  const badName=await send('POST','/v1/object-interfaces',ana,{...body,id:'with-hyphen'},{'idempotency-key':'bad-name'});
  assert.equal(badName.statusCode,400,badName.body);assert.equal(badName.json().details[0].field,'id');assert.match(badName.json().message,/letters, numbers or underscores/);
  const created=await send('POST','/v1/object-interfaces',ana,body,{'idempotency-key':'create'});
  assert.equal(created.statusCode,201,created.body);assert.equal(created.headers.etag,'"1"');assert.ok(isValid('ObjectInterface',created.json()));
  const replay=await send('POST','/v1/object-interfaces',ana,body,{'idempotency-key':'create'});assert.deepEqual(replay.json(),created.json());
  const version=await send('POST','/v1/object-interfaces/asset/versions',ana,{...body,description:'example'}, {'idempotency-key':'version','if-match':'"1"'});
  assert.equal(version.statusCode,201,version.body);assert.equal(version.headers.etag,'"2"');
  assert.equal((await send('POST','/v1/object-interfaces/asset/versions',ana,body,{'idempotency-key':'stale','if-match':'"1"'})).statusCode,409);
  const old=await send('GET','/v1/object-interfaces/asset?version=v1',ana);assert.equal(old.statusCode,200,old.body);assert.equal(old.json().ref.version,'v1');
  assert.deepEqual((await send('GET','/v1/object-interfaces',bob)).json().items,[]);
  assert.equal((await send('GET','/v1/object-interfaces/asset',zed)).statusCode,404);

  const dataset=unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,identity('ana'),{parent:null,kind:'dataset',name:'interface-http-fixture',classification:'internal'},'fixture-dataset',context)));
  const schema={schemaVersion:'v1',columns:[{name:'code',type:'string' as const,nullable:false}]};
  const snapshot=unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,identity('svc-worker','service'),{commit:{dataset:ref('dataset',dataset.ref.id,'r1'),expectedSnapshotId:null,newSnapshotId:'s1',metadataDigest:digestRow('1'),runId:'interface-http-run',attemptId:'attempt-1',fencingToken:1,idempotencyKey:'interface-http-commit',validatedOutputDigest:digestRow('2')},schema,format:'iceberg',physicalBinding:ref('iceberg-binding','interface-http-binding','v1')},context)));
  w.reader.seed({tenantId:A,workspaceId:WS1},dataset.ref.id,'s1',[[str('EX-1')],[str('EX-2')]]);
  for(const typeId of ['document','photo','plan','artifact']){
   const definition={typeId,identifierProperty:'code',properties:[{column:schema.columns[0]!,owner:'source',derivation:null}],interfaces:[],interfaceImplementations:[{interface:created.json().ref,properties:{code:'code'},links:{},actions:{}}],relations:[],projection:{dataset:snapshot.outputs[0]!.resource,strategy:'materialized'}};
   unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,identity('ana'),definition,`type-${typeId}`,context)));
   await w.app.withTenant(A,s=>w.ontology.projectType(s,WS1,typeId,context));
  }
  const query={interface:created.json().ref,filters:[{property:'code',operator:'contains',value:str('EX')}],orderBy:[{property:'code',direction:'asc'}],limit:3};
  const first=await send('POST','/v1/object-interfaces/asset/query',ana,query);assert.equal(first.statusCode,200,first.body);assert.ok(isValid('InterfaceObjectPage',first.json()));assert.equal(first.json().items.length,3);assert.ok(first.json().nextCursor);
  const second=await send('POST','/v1/object-interfaces/asset/query',ana,{...query,cursor:first.json().nextCursor});assert.equal(second.statusCode,200,second.body);assert.equal(second.json().items.length,3);
  const types=new Set([...first.json().items,...second.json().items].map((item:{object:{typeId:string}})=>item.object.typeId));assert.equal(types.size,4);
  assert.equal((await send('POST','/v1/object-interfaces/asset/query',bob,query)).statusCode,404);
  assert.equal((await send('GET','/v1/object-interfaces/asset/objects/document:EX-1/links/missing?version=v1',ana)).statusCode,404);
  assert.equal((await send('POST','/v1/interface-action-proposals',null,{}, {'idempotency-key':'bridge'})).statusCode,401);
  assert.equal((await send('POST','/v1/interface-action-proposals',ana,{}, {'idempotency-key':'bridge'})).statusCode,400);
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
