import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Denied,registerRowFilter,unwrap} from '@datacube/catalog';
import {createStorage} from '@datacube/storage';
import {createVolumesService} from '@datacube/volumes';
import type {ObjectTypeRequest} from '@datacube/contracts-ts';
import {FakeAws} from '../../../storage/test/support/fake-aws.ts';
import {A,B,WS,buildWorld,ctx,human,modeler,principal,str} from './world.ts';

const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

test('resolveMediaSource revalidates current object, column, filter, volume and digest',async()=>{
 const w=await buildWorld(),aws=new FakeAws();aws.addStatic('media-test','media-test-secret');
 try{
  await aws.start();
  const storage=createStorage({endpoint:aws.url,bucket:aws.bucket,region:'us-east-1',accessKey:'media-test',secretKey:'media-test-secret',polarisEndpoint:aws.url,polarisCatalog:'datacube',polarisCredentialFile:'unused',readerRoleArn:'arn:aws:iam::123456789012:role/reader',credentialTtlSeconds:900}).bind(w.catalog,w.policyKey);
  const volumes=createVolumesService({policy:{versionKey:w.policyKey},s3:storage.s3,catalog:w.catalog});
  const owner=modeler(),ownerCtx={...ctx,principal:owner.principal};
  await w.run(A,s=>w.catalog.ensureDefaultNamespaces(s,WS,ownerCtx));
  await w.rule(A,{policyId:'media-source-schema',subject:{kind:'human',id:'modeler'},resource:{kind:'schema',id:'workspace.default'},operations:['read','create_volume']});
  const volume=unwrap(await w.run(A,s=>volumes.create(s,owner,'workspace','default',{name:'media_source'}, {...ctx,key:'media-source-volume'})));
  const id=volume.ref.id,path='fixture.pdf';
  const upload=async(bytes:Buffer,key:string)=>{
   const current=unwrap(await w.run(A,s=>volumes.get(s,owner,id,ctx)));
   const started=unwrap(await w.run(A,s=>volumes.createUpload(s,owner,id,{path,sizeBytes:bytes.length,contentType:'application/pdf'},{...ctx,key:key+'-open',revision:current.revision})));
   const part=unwrap(await w.run(A,s=>volumes.putPart(s,owner,id,started.ref.id,1,bytes,{...ctx,key:key+'-part',revision:started.revision})));
   unwrap(await w.run(A,s=>volumes.complete(s,owner,id,started.ref.id,{parts:[{partNumber:1,sha256:sha(bytes)}]},{...ctx,key:key+'-complete',revision:part.revision})));
   return unwrap(await w.run(A,s=>volumes.get(s,owner,id,ctx)));
  };
  const bytes=Buffer.from('fictional original file'),current=await upload(bytes,'media-source-first');
  const file={volume:current.ref,path,revision:current.revision,digest:`sha256:${sha(bytes)}`};
  const dataset=await w.dataset(A,'media-source-dataset');
  const schema={schemaVersion:'s1',columns:[{name:'orderId',type:'string' as const,nullable:false},{name:'region',type:'string' as const,nullable:false}]};
  const snapshot=await w.commit(A,dataset,{expected:null,next:'s1',schema,rows:[[str('one'),str(JSON.stringify(file))]]});
  const spec:ObjectTypeRequest={typeId:'mediaItem',identifierProperty:'orderId',properties:[{column:schema.columns[0]!,owner:'source',derivation:null},{column:{name:'region',type:'media',nullable:false,allowedVolumeIds:[]},owner:'source',sourceEncoding:'json',derivation:null}],interfaces:[],relations:[],projection:{dataset:snapshot.outputs[0]!.resource,strategy:'materialized'}};
  await w.createType(A,spec,'media-source-type');await w.run(A,s=>w.ontology.projectType(s,WS,'mediaItem',ctx));
  for(const [subject,columns] of [['reader',['orderId','region']],['restricted',['orderId']],['filtered',['orderId','region']]] as const){
   await w.rule(A,{policyId:`media-source-${subject}`,subject:{kind:'human',id:subject},resource:{kind:'object-type',id:'mediaItem'},operations:['read'],allowedColumns:[...columns]});
   await w.rule(A,{policyId:`media-volume-${subject}`,subject:{kind:'human',id:subject},resource:{kind:'volume',id},operations:['read']});
  }
  const source=(who:string,object='mediaItem:one',property='region',tenant=A)=>w.run(tenant,s=>w.ontology.resolveMediaSource(s,human(who,tenant),object,property,ctx));
  const found=unwrap(await source('reader'));assert.deepEqual(found.value,{type:'media',value:file});assert.equal(found.revision,1);assert.equal(found.typeId,'mediaItem');
  assert.ok(await source('restricted') instanceof Denied,'hidden property must not reveal its binding');
  assert.ok(await source('reader','mediaItem:missing') instanceof Denied);
  assert.ok(await source('reader','mediaItem:one','orderId') instanceof Denied,'only direct media/attachment is accepted');
  assert.ok(await source('reader','mediaItem:one','region',B) instanceof Denied);
  const filter=unwrap(await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:ctx.requestId},{column:'orderId',operator:'in',values:[str('another')]})));
  await w.rule(A,{policyId:'media-source-filtered',subject:{kind:'human',id:'filtered'},resource:{kind:'object-type',id:'mediaItem'},operations:['read'],allowedColumns:['orderId','region'],rowFilterDigest:filter.digest});
  assert.ok(await source('filtered') instanceof Denied,'row-filtered object is hidden');
  await w.rule(A,{policyId:'media-volume-reader',subject:{kind:'human',id:'reader'},resource:{kind:'volume',id},operations:['write']});
  assert.ok(await source('reader') instanceof Denied,'revoked volume access immediately hides the source');
  await w.rule(A,{policyId:'media-volume-reader',subject:{kind:'human',id:'reader'},resource:{kind:'volume',id},operations:['read']});
  assert.deepEqual(unwrap(await source('reader')).value,{type:'media',value:file});
  await upload(Buffer.from('different file bytes'),'media-source-replace');
  assert.ok(await source('reader') instanceof Denied,'replacement does not follow the old digest');
  assert.ok(await w.run(A,s=>w.ontology.resolveMediaSource(s,owner,'mediaItem:one','region',{...ctx,lock:true})) instanceof Denied);
 }finally{await aws.stop();await w.close();}
});
