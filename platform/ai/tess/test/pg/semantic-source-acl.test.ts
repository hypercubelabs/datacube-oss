import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createSemanticSource,createSemanticService,processSemanticWork} from '../../src/index.ts';
import {digest} from '@datacube/contracts-ts';
import {createMarkingsService,createCheckpointsService,registerRowFilter,unwrap} from '@datacube/catalog';
import {grantMembership} from '@datacube/identity';
import {A,WS,buildWorld,human,modeler,principal,str,ctx,everyDeliveryColumn} from '../../../../actions/test/pg/world.ts';

test('real Ontology source reauthorizes properties, rows, markings and justification before ranking',async()=>{
 const w=await buildWorld();
 try{
  await w.seed(A);
  const reader=human('semantic-real-reader'),admin=human('admin',A,['admin','admins']);
  // Ontology's fixture uses this controlled clock; justifications must use the same instant.
  const policy={versionKey:w.policyKey,now:()=>w.clock.current},cursorKey=randomBytes(32),modelDigest=digest('fictional-permission-test-model');
  const source=createSemanticSource({policy,ontology:w.ontology,cursorKey});
  const service=createSemanticService({source,policy,cursorKey,modelDigest});
  const grant=(columns:string[],rowFilterDigest?:string)=>w.rule(A,{policyId:'semantic-real-read',subject:{kind:'human',id:reader.principal.subjectId},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:columns,...rowFilterDigest?{rowFilterDigest}:{}});
  const allowed=['deliveryId','carrier','orderId'];await grant(allowed);
  await w.rule(A,{policyId:'semantic-real-create',subject:{kind:'human',id:reader.principal.subjectId},resource:{kind:'semantic-index'},operations:['create']});
  const config={kind:'object' as const,objectId:'delivery:ENT-01',properties:['carrier','orderId']};
  const chunks=await w.run(A,s=>source.expand(s,reader,config,ctx));
  assert.equal(chunks.length,2);assert.notEqual(chunks[0]!.key,chunks[1]!.key);
  const type=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'delivery','current',ctx)));
  const datasetId=type.projection.source.resource.id;
  const index=await w.run(A,s=>service.createIndex(s,reader,{name:'Fictional permission example',sources:[config]},'real-index',ctx));
  // Fixed vectors exercise authorization/ranking only. Real multilingual inference is a separate physical proof.
  const vector=Array.from({length:384},(_,n)=>n===0?1:0);
  const embedder={async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),modelDigest:input.modelDigest,truncated:input.texts.map(()=>false)};}};
  const worker={db:w.app,tenantId:A,subject:'worker',identityFor:async()=>reader,source,embedder,policy,cursorKey,modelDigest};
  assert.equal(await processSemanticWork(worker),true);
  const query=await w.run(A,s=>service.createSearch(s,reader,{query:'Example collection',indexIds:[index.ref.id],limit:2},'real-search',ctx));
  assert.equal(await processSemanticWork(worker),true);
  const result=()=>w.run(A,s=>service.getSearch(s,reader,query.id,ctx));
  assert.equal((await result()).results.length,2);
  await grant(['deliveryId','carrier']);
  const restricted=await result();assert.equal(restricted.state,'succeeded');
  assert.deepEqual(restricted.results.map(r=>r.location.property),['carrier']);
  const rowFilter=(await w.run(A,s=>registerRowFilter(s,{actor:principal('installer',A,'service'),requestId:'semantic-filter'},{column:'deliveryId',operator:'in',values:[str('ENT-02')]}))).digest;
  await grant(allowed,rowFilter);assert.deepEqual((await result()).results,[]);
  await grant(allowed);assert.equal((await result()).results.length,2);

  await w.run(A,s=>grantMembership(s,{actor:admin.principal,requestId:'semantic-admin'},{workspaceId:'default',subjectId:'admin',subjectKind:'human',groups:['admin']}));
  const checkpoints=createCheckpointsService(policy);
  unwrap(await w.run(A,s=>checkpoints.saveRule(s,admin,{scopeKind:'object-type',scopeId:'delivery',action:'view',promptType:'text',validityMinutes:10},ctx)));
  assert.deepEqual((await result()).results,[]);
  unwrap(await w.run(A,s=>checkpoints.justify(s,reader,{kind:'object-type',id:'delivery',action:'view',text:'Fictional audit of collection permissions.'},ctx)));
  assert.equal((await w.run(A,s=>source.expand(s,reader,config,ctx))).length,2,'current object source is readable after justification');
  assert.equal((await result()).results.length,2);

  await w.rule(A,{policyId:'semantic-admin-dataset',subject:{kind:'human',id:'admin'},resource:{kind:'dataset',id:datasetId},operations:['read','write'],allowedColumns:everyDeliveryColumn});
  const markings=createMarkingsService(policy);
  const category=unwrap(await w.run(A,s=>markings.createCategory(s,admin,{name:'Fictional archive access'},ctx)));
  const marking=unwrap(await w.run(A,s=>markings.createMarking(s,admin,{categoryId:category.id,name:'Fictional restricted'},ctx)));
  for(const who of ['admin',reader.principal.subjectId])await w.run(A,s=>grantMembership(s,{actor:admin.principal,requestId:'semantic-member'},{workspaceId:admin.principal.workspaceId,subjectId:who,subjectKind:'human',groups:[]}));
  for(const role of ['member','applier'])unwrap(await w.run(A,s=>markings.setMember(s,admin,marking.id,{principalKind:'human',principalId:'admin',role},true,ctx)));
  unwrap(await w.run(A,s=>markings.apply(s,admin,datasetId,marking.id,ctx)));
  assert.deepEqual((await result()).results,[]);
  unwrap(await w.run(A,s=>markings.setMember(s,admin,marking.id,{principalKind:'human',principalId:reader.principal.subjectId,role:'member'},true,ctx)));
  assert.equal((await result()).results.length,2);
  unwrap(await w.run(A,s=>markings.setMember(s,admin,marking.id,{principalKind:'human',principalId:reader.principal.subjectId,role:'member'},false,ctx)));
  assert.deepEqual((await result()).results,[]);
 }finally{await w.close();}
});
