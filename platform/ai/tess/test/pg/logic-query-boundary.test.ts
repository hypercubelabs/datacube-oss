import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import {registerRowFilter,unwrap} from '@datacube/catalog';
import type {WithScope} from '@datacube/ai-router';
import {createLogicService} from '../../src/logic.ts';
import {A,WS,buildWorld,ctx,human,principal,str,everyDeliveryColumn,datasetIdOf} from '../../../../ontology/test/pg/world.ts';
import {seedAccess} from '../../../../ontology/test/pg/access.ts';
import {fixtureRows,fixtureSchemas} from '@datacube/ontology/fixture';

const hidden=(error:unknown)=>error instanceof Refusal&&error.status===404;
test('Common Logic: empty border depends on ACL/frescura; legacy receipt closed failure without rerun',async()=>{
 const w=await buildWorld();
 try{
  await w.seedDatasets(A);await w.seedTypes(A);await w.project(A);await seedAccess(w,A);
  const ana=human('ana',A),auth:WithScope=fn=>w.run(A,s=>fn({session:s,identity:ana}));
  const service=createLogicService({ontology:w.ontology});
  // Old door produces a real receipt without the new fingerprint, as before the update.
  const legacy=createLogicService({ontology:{getObject:w.ontology.getObject,getTypeVersion:w.ontology.getTypeVersion,queryObjects:w.ontology.queryObjects}});
  const type={tenantId:A,workspaceId:WS,kind:'object-type',id:'delivery',version:'v1'};
  const filters=[{property:'carrier',operator:'eq' as const,value:str('absent-normal-query-fixture')}];
  const definition={name:'Consulta comum vazia',inputs:[],blocks:[{id:'empty',kind:'object-query',objectType:type,filters,select:['operationalDate'],limit:1}],output:{blockId:'empty'}};
  const fn=await w.run(A,s=>service.create(s,ana,definition,'normal-query',ctx));
  await w.run(A,s=>service.publish(s,ana,fn.ref.id,1,'publish',ctx));
  const input={expectedRevision:1,version:'v1',inputs:{}};
  const current=await service.run(auth,fn.ref.id,input,'current-run',ctx);
  assert.equal(current.state,'succeeded');assert.equal(current.output,'{"items":[]}');
  const old=await legacy.run(auth,fn.ref.id,input,'legacy-run',ctx);assert.equal(old.state,'succeeded');
  await assert.rejects(service.getRun(auth,old.ref.id,ctx),hidden);
  await assert.rejects(service.run(auth,fn.ref.id,input,'legacy-run',ctx),hidden);
  const rows=()=>w.run(A,s=>s.query('SELECT logic_run_id,state,body FROM tess.logic_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 ORDER BY logic_run_id',[A,WS,'ana']));
  const before=(await rows()).rows;
  await w.rule(A,{policyId:'unrelated-normal-query',subject:{kind:'human',id:'other'},resource:{kind:'file',id:'unrelated'},operations:['read']});
  assert.equal((await service.getRun(auth,current.ref.id,ctx)).output,current.output);
  const filter=await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:ctx.requestId},{column:'deliveryId',operator:'in',values:[str('ENT-01')]}));
  const policy=(rowFilterDigest:string|null)=>w.rule(A,{policyId:'ana-delivery-read',subject:{kind:'human',id:'ana'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:everyDeliveryColumn,rowFilterDigest});
  await policy(filter.digest);
  const query={type,filters,select:['operationalDate'],orderBy:[{property:'deliveryId',direction:'asc' as const}],limit:1,cursor:null};
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryObjects(s,ana,query,ctx))).items.length,0);
  await assert.rejects(service.getRun(auth,current.ref.id,ctx),hidden);
  await assert.rejects(service.run(auth,fn.ref.id,input,'current-run',ctx),hidden);
  await policy(null);assert.equal((await service.getRun(auth,current.ref.id,ctx)).output,current.output);
  await w.commit(A,datasetIdOf(A,'deliveries'),{expected:'s1',next:'s2',rows:fixtureRows().deliveries,schema:fixtureSchemas.deliveries,digestChar:'3',emit:false});
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryObjects(s,ana,query,ctx))).items.length,0);
  await assert.rejects(service.getRun(auth,current.ref.id,ctx),hidden);
  await assert.rejects(service.run(auth,fn.ref.id,input,'current-run',ctx),hidden);
  assert.deepEqual((await rows()).rows,before,'the refusals preserve the two original receipts without further execution');
 }finally{await w.close();}
});
