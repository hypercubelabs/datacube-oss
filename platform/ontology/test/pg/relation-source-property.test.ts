import test from 'node:test';
import assert from 'node:assert/strict';
import {Denied,unwrap,readObjectForFunction} from '../../src/index.ts';
import {graphObjects} from '../../src/analysis.ts';
import {fixtureTypes} from '../../src/fixture.ts';
import type {Runtime} from '../../src/runtime.ts';
import {A,WS,buildWorld,ctx,modeler,human,datasetIdsOf,refusalOf} from './world.ts';

test('Explicit FK uses API name, preserves legacy and hides edge when FK is not visible',async()=>{
 const w=await buildWorld();
 try{
  await w.seedDatasets(A);const types=fixtureTypes({tenantId:A,workspaceId:WS},datasetIdsOf(A));
  await w.createType(A,types.customer);await w.createType(A,types.supplier);
  const order=structuredClone(types.order);order.relations[0]={...order.relations[0]!,name:'unit',sourceProperty:'customerId'};
  const created=await w.createType(A,order,'explicit-fk');assert.equal(created.relations.find(r=>r.name==='unit')?.sourceProperty,'customerId');
  await w.project(A);
  const list=unwrap(await w.run(A,s=>w.ontology.listRelations(s,modeler(),'order:PED-1001',{limit:10},ctx)));
  const unit=list.items.find(r=>r.relationType==='unit');assert.ok(unit);assert.equal(unit.target.objectId,'customer:C-001');
  assert.ok(list.items.some(r=>r.relationType==='supplierId'));
  const fromFunction=await w.run(A,s=>readObjectForFunction(w.ontology,s,modeler(),{objectId:'order:PED-1001',objectType:'order',links:['unit','supplierId']},ctx));
  assert.equal(fromFunction?.links.unit?.[0]?.objectId,'customer:C-001');assert.equal(fromFunction?.links.supplierId?.[0]?.objectId,'supplier:S-01');
  await w.rule(A,{policyId:'hidden-fk-order',subject:{kind:'human',id:'partial'},resource:{kind:'object-type',id:'order'},operations:['read'],allowedColumns:['orderId','supplierId']});
  for(const [type,columns] of [['customer',['customerId']],['supplier',['supplierId']]] as const)await w.rule(A,{policyId:`hidden-fk-${type}`,subject:{kind:'human',id:'partial'},resource:{kind:'object-type',id:type},operations:['read'],allowedColumns:[...columns]});
  const partial=human('partial');const hidden=unwrap(await w.run(A,s=>w.ontology.listRelations(s,partial,'order:PED-1001',{limit:1},ctx)));
  assert.deepEqual(hidden.items.map(r=>r.relationType),['supplierId']);assert.equal(hidden.nextCursor,null);
  assert.ok(await w.run(A,s=>w.ontology.getRelation(s,partial,unit.ref.id,ctx)) instanceof Denied);
  const view=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,partial,'order','current',ctx)));assert.ok(!view.relations.some(r=>r.name==='unit'));
  const rt:Runtime={policy:{versionKey:w.policyKey},catalog:w.catalog,cursorKey:w.cursorKey,reader:null,cursorTtlSeconds:600,now:()=>w.clock.current};
  const graph=unwrap(await w.run(A,s=>graphObjects(rt,s,partial,{startObjectId:'order:PED-1001',maxHops:1,maxNodes:20},ctx)));assert.ok(graph.edges.every(e=>e.relationType!=='unit'));
  await w.rule(A,{policyId:'hidden-fk-order-write',subject:{kind:'human',id:'partial'},resource:{kind:'object-type',id:'order'},operations:['write'],allowedColumns:['orderId','supplierId']});
  const partialRequest=structuredClone(order);partialRequest.relations=partialRequest.relations.filter(r=>r.name!=='unit');
  assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,partial,'order',partialRequest,1,'partial-save',ctx)) instanceof Denied);
  await w.rule(A,{policyId:'target-hidden-order',subject:{kind:'human',id:'targetHidden'},resource:{kind:'object-type',id:'order'},operations:['read','write'],allowedColumns:order.properties.map(p=>p.column.name)});
  await w.rule(A,{policyId:'target-hidden-dataset',subject:{kind:'human',id:'targetHidden'},resource:{kind:'dataset',id:order.projection.dataset.id},operations:['read'],allowedColumns:order.properties.filter(p=>p.owner==='source').map(p=>p.column.name)});
  await w.rule(A,{policyId:'target-hidden-supplier',subject:{kind:'human',id:'targetHidden'},resource:{kind:'object-type',id:'supplier'},operations:['read'],allowedColumns:['supplierId']});
  const targetHidden=human('targetHidden');const redacted=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,targetHidden,'order','current',ctx)));assert.ok(!redacted.relations.some(r=>r.name==='unit'));
  const omitted=structuredClone(order);omitted.relations=omitted.relations.filter(r=>r.name!=='unit');
  assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,targetHidden,'order',omitted,1,'hidden-target-save',ctx)) instanceof Denied);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'order','current',ctx))).ref.version,'v1');
  const revised={...order,displayName:'Updated'};const v2=unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',revised,1,'explicit-meta',ctx)));assert.equal(v2.relations.find(r=>r.name==='unit')?.sourceProperty,'customerId');
  const changed=structuredClone(revised);changed.relations[0]!.sourceProperty='supplierId';assert.equal((await refusalOf(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',changed,2,'fk-change',ctx)))).status,400);
  const mixed=structuredClone(revised);mixed.relations[0]!.backing={kind:'dataset',dataset:order.projection.dataset,sourceColumn:'orderId',targetColumn:'customerId',properties:[]};assert.equal((await refusalOf(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',mixed,2,'fk-backing',ctx)))).status,400);
  const missing=structuredClone(revised);missing.relations[0]!.sourceProperty='missing';assert.equal((await refusalOf(w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'order',missing,2,'fk-missing',ctx)))).status,400);
 }finally{await w.close();}
});
