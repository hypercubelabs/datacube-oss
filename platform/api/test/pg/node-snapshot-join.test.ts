// DAT-148: the Node API uses the production reader over actual PyArrow Parquet bytes.
// Polaris and S3 are protocol doubles; the two endpoint object sets use the existing memory projection fixture.
import test from 'node:test';
import {syntheticManifests} from '../../../storage/test/fixtures/synthetic-manifests.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {digest} from '@datacube/contracts-ts';
import type {LogicalSchema,Principal,ResourceRef} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {relationIdOf} from '@datacube/ontology';
import {attemptPaths,expectedTableKey,icebergSnapshotId,summaryKeys,tableIdentifier,sha256Hex} from '@datacube/storage';
import type {Storage,IcebergSnapshot} from '@datacube/storage';
import {buildApp} from '../../src/app.ts';
import ontologyModule from '../../src/modules/ontology.ts';
import {securityFromEnv} from '../../src/security-env.ts';
import {A,WS1,buildWorld,digestRow,installer} from './world.ts';

const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:subjectId==='ana'?['analysts']:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const ref=(kind:string,id:string,version='v1'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});
const ctx={requestId:'physical-join'};
const fixture=(name:string)=>readFileSync(new URL(`../../../storage/test/fixtures/dat148-${name}.parquet`,import.meta.url));
const joinSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'source_id',type:'string',nullable:true},{name:'target_id',type:'string',nullable:true},{name:'large_integer',type:'integer',nullable:true},{name:'amount',type:'decimal',precision:38,scale:18,nullable:true},{name:'observed_at',type:'timestamp',timezone:'UTC',nullable:true},{name:'sample_date',type:'date',nullable:true},{name:'flag',type:'boolean',nullable:true},{name:'payload',type:'binary',nullable:true}]};

test('HTTP type version uses Node Parquet join reader: append, duplicate rollback, empty replace',async()=>{
 const w=await buildWorld();let api:ReturnType<typeof buildApp>|undefined;
 try{
  const ana=identity('ana'),worker=identity('svc-worker','service');
  await w.app.withTenant(A,async s=>{
   for(const [policyId,subject,kind,ops,columns] of [
    ['physical-ana-type','ana','object-type',['create','read','write'],['source_id','target_id']],
    ['physical-ana-data','ana','dataset',['create','read'],joinSchema.columns.map(c=>c.name)],
    ['physical-worker','svc-worker','dataset',['write'],joinSchema.columns.map(c=>c.name)],
   ] as const)await publishPolicy(s,{actor:installer(A),requestId:ctx.requestId},{workspaceId:WS1,policyId,subject:{kind:subject==='svc-worker'?'service':'human',id:subject},resource:{kind},operations:[...ops],allowedColumns:[...columns]});
  });
  const makeDataset=async(name:string)=>unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name,classification:'internal'},`asset-${name}`,ctx)));
  const src=await makeDataset('join_source'),dst=await makeDataset('join_target'),join=await makeDataset('join_backing');
  const commit=async(dataset:ResourceRef,next:string,expected:string|null,schema:LogicalSchema,metadataDigest:string)=>unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,worker,{commit:{dataset,expectedSnapshotId:expected,newSnapshotId:next,metadataDigest,runId:`commit-${next}-${dataset.id}`,attemptId:'attempt-1',fencingToken:1,idempotencyKey:`commit-${next}-${dataset.id}`,validatedOutputDigest:digestRow('2')},schema,format:'iceberg',physicalBinding:ref('iceberg-binding',`binding-${dataset.id}`)},ctx)));
  const sourceSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'source_id',type:'string',nullable:false}]},targetSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'target_id',type:'string',nullable:false}]};
  const sourceSnap=await commit(src.ref,'src1',null,sourceSchema,digestRow('1')),targetSnap=await commit(dst.ref,'dst1',null,targetSchema,digestRow('1'));
  w.reader.seed({tenantId:A,workspaceId:WS1},src.ref.id,'src1',[[{type:'string',value:'EX-I001'}],[{type:'string',value:'EX-I002'}]]);
  w.reader.seed({tenantId:A,workspaceId:WS1},dst.ref.id,'dst1',[[{type:'string',value:'EX-E001'}],[{type:'string',value:'EX-E002'}]]);
  const typeSpec=(typeId:string,column:LogicalSchema['columns'][number],dataset:ResourceRef)=>({typeId,identifierProperty:column.name,properties:[{column,owner:'source',derivation:null}],interfaces:[],relations:[],projection:{dataset,strategy:'materialized'}});
  const sourceDef=typeSpec('physicalItem',sourceSchema.columns[0]!,sourceSnap.outputs[0]!.resource),targetDef=typeSpec('physicalExhibition',targetSchema.columns[0]!,targetSnap.outputs[0]!.resource);
  unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,ana,sourceDef,'physical-source-type',ctx)));
  unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,ana,targetDef,'physical-target-type',ctx)));
  await w.app.withTenant(A,s=>w.ontology.projectType(s,WS1,'physicalItem',ctx));await w.app.withTenant(A,s=>w.ontology.projectType(s,WS1,'physicalExhibition',ctx));

  const objects=new Map<string,Uint8Array>(),live=new Map<string,Array<{path:string;size:number;rows:number}>>(),table={uuid:'physical-fixture-uuid',location:`s3://bucket/${expectedTableKey(join.ref)}`,metadataLocation:'',currentSchemaId:0,mainSnapshotId:null as string|null,snapshots:[] as IcebergSnapshot[]};
  const publish=async(id:string,parent:string|null,operation:'append'|'replace_snapshot',data?:Uint8Array)=>{
   const runId=`stage-${id}`,attemptId=`attempt-${id}`,paths=attemptPaths(expectedTableKey(join.ref),runId,attemptId),manifestUri=`s3://bucket/${paths.metadata}snapshot.avro`,manifestPath=`s3://bucket/${paths.metadata}manifest.avro`;
   const current=operation==='append'&&parent?[...(live.get(parent)??[])]:[];if(data)current.push({path:`s3://bucket/${paths.data}part.parquet`,size:data.length,rows:1});live.set(id,current);const {manifest,list}=syntheticManifests(manifestPath,current);
   const previous=operation==='append'&&parent?table.snapshots.find(s=>s.id===icebergSnapshotId(parent)):undefined;
   const fileCount=Number(previous?.summary['total-data-files']??0)+(data?1:0),rowCount=Number(previous?.summary['total-records']??0)+(data?1:0);
   const summary={operation:operation==='append'?'append':'overwrite','datacube.operation':operation,[summaryKeys.snapshotId]:id,[summaryKeys.runId]:runId,[summaryKeys.attemptId]:attemptId,'total-delete-files':'0','total-data-files':String(fileCount),'total-records':String(rowCount),...(data?{'added-data-files':'1','added-records':'1'}:{})};
   const snapshot={id:icebergSnapshotId(id),parentId:parent?icebergSnapshotId(parent):null,sequenceNumber:table.snapshots.length+1,timestampMs:1000+table.snapshots.length,manifestList:manifestUri,summary,schemaId:0};
   const content={version:1 as const,dataset:{tenantId:A,workspaceId:WS1,id:join.ref.id},table:{...tableIdentifier(join.ref),uuid:table.uuid,location:table.location},runId,attemptId,snapshotId:id,expectedSnapshotId:parent,snapshot,schemaUpdate:null,files:[{path:manifestUri,size:list.length,sha256:sha256Hex(list)},{path:manifestPath,size:manifest.length,sha256:sha256Hex(manifest)},...(data?[{path:`s3://bucket/${paths.data}part.parquet`,size:data.length,sha256:sha256Hex(data)}]:[])]};
   const hash=digest(content);objects.set(paths.descriptor,Buffer.from(JSON.stringify({content,digest:hash})));objects.set(`${paths.metadata}snapshot.avro`,list);objects.set(`${paths.metadata}manifest.avro`,manifest);if(data)objects.set(`${paths.data}part.parquet`,data);
   table.snapshots.push({...snapshot,summary:{...summary,[summaryKeys.metadataDigest]:hash,'datacube.fencing-token':'1'}});table.mainSnapshotId=snapshot.id;
   return commit(join.ref,id,parent,joinSchema,hash);
  };
  const initial=await publish('join1',null,'append',fixture('join-base-snappy'));
  const s3={bucket:'bucket',async getObject(key:string){const value=objects.get(key);if(!value)throw Error('missing fixture object');return value;}};
  const storage={publisher:w.publisher,polaris:{loadTable:async()=>table},s3,bind:()=>({s3})} as unknown as Storage;
  const security=securityFromEnv({DATACUBE_OIDC_ISSUER:w.idp.issuer,DATACUBE_OIDC_AUDIENCE:w.idp.audience,DATACUBE_OIDC_JWKS_URI:w.idp.jwksUri,DATACUBE_OIDC_ALLOW_INSECURE_HTTP:'true',DATACUBE_CURSOR_KEY:w.cursorKey.toString('base64'),DATACUBE_POLICY_KEY:randomBytes(32).toString('base64')},storage)!;
  api=buildApp({context:{readiness:[],db:w.app,security},modules:[ontologyModule]});
  const token=await w.token({sub:'ana',tenant:A,workspace:WS1}),url='/v1/object-types/physicalItem/versions';
  const body={...sourceDef,relations:[{name:'exhibitions',targetType:ref('object-type','physicalExhibition','current'),cardinality:'many',onDelete:'unlink',backing:{kind:'dataset',dataset:initial.outputs[0]!.resource,sourceColumn:'source_id',targetColumn:'target_id',properties:[]}}]};
  const post=(revision:number,key:string)=>api!.inject({method:'POST',url,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':key,'if-match':`"${revision}"`},payload:body});
  const first=await post(1,'physical-join-1');assert.equal(first.statusCode,201,first.body);
  const relation=(item:string,exhibition:string)=>`/v1/relations/${relationIdOf('exhibitions',`physicalItem:${item}`,`physicalExhibition:${exhibition}`)}`;
  assert.equal((await api.inject({method:'GET',url:relation('EX-I001','EX-E001'),headers:{authorization:`Bearer ${token}`}})).statusCode,200);
  await publish('join2','join1','append',fixture('join-append-snappy'));const second=await post(2,'physical-join-2');assert.equal(second.statusCode,201,second.body);
  assert.equal((await api.inject({method:'GET',url:relation('EX-I002','EX-E002'),headers:{authorization:`Bearer ${token}`}})).statusCode,200);
  await publish('join3','join2','append',fixture('join-append-snappy'));const duplicate=await post(3,'physical-join-duplicate');assert.notEqual(duplicate.statusCode,201);
  const unchanged=await api.inject({method:'GET',url:'/v1/object-types/physicalItem/versions/v3',headers:{authorization:`Bearer ${token}`}});assert.equal(unchanged.statusCode,200,unchanged.body);
  assert.equal((await api.inject({method:'GET',url:relation('EX-I001','EX-E001'),headers:{authorization:`Bearer ${token}`}})).statusCode,200);
  await publish('join4','join3','replace_snapshot');const empty=await post(3,'physical-join-empty');assert.equal(empty.statusCode,201,empty.body);
  assert.equal((await api.inject({method:'GET',url:relation('EX-I001','EX-E001'),headers:{authorization:`Bearer ${token}`}})).statusCode,404);
 }finally{await api?.close();await w.close();}
});
