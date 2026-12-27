import test from 'node:test';
import assert from 'node:assert/strict';
import {Denied,unwrap} from '../../src/index.ts';
import {fixtureTypes,fixtureDatasets} from '@datacube/ontology/fixture';
import {A,WS,buildWorld,ctx,modeler,human,everyDeliveryColumn,readRef,flow,day} from './world.ts';

test('interface action uses concrete proposal, approval and binding pin',async()=>{
 const w=await buildWorld();
 try{
  await w.seed(A);
  await w.rule(A,{policyId:'interface-create',subject:{kind:'human',id:'modeler'},resource:{kind:'object-interface'},operations:['create']});
  await w.rule(A,{policyId:'interface-action-use',subject:{kind:'human',id:'modeler'},resource:{kind:'action'},operations:['create','read','propose','approve','invoke']});
  const common=unwrap(await w.run(A,s=>w.ontology.saveInterface(s,modeler(),{id:'shipment',displayName:'Shipment',properties:[{column:{name:'code',type:'string',nullable:false},required:true}],links:[],actions:[{name:'schedule',required:false,parameters:[{column:{name:'date',type:'date',nullable:false},required:true}]}]},null,null,'interface',ctx)));
  const definition={actionId:'set-shipment-date',parameters:[{name:'target',kind:'object',typeId:'delivery',required:true},{name:'newDate',kind:'value',column:{name:'newDate',type:'date',nullable:true},required:true}],rules:[{kind:'modifyObject',target:'target',properties:{operationalDate:{parameter:'newDate'}}}]};
  const action=unwrap(await w.run(A,s=>w.actions.createDefinition(s,modeler(),definition,null,'action',ctx)));
  const head=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'delivery','current',ctx)));
  const request=fixtureTypes({tenantId:A,workspaceId:WS},{...fixtureDatasets,deliveries:head.projection.source.resource.id}).delivery;
  request.interfaceImplementations=[{interface:common.ref,properties:{code:'deliveryId'},links:{},actions:{schedule:{definition:action.value.ref,receiverParameter:'target',parameters:{date:'newDate'}}}}];
  unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'delivery',request,1,'implementation',ctx)));
  // Metadata writing cannot delete bindings omitted by ACL.
  for(const who of ['editor','blind']) await w.rule(A,{policyId:`${who}-delivery`,subject:{kind:'human',id:who},resource:{kind:'object-type',id:'delivery'},operations:['read','write'],allowedColumns:everyDeliveryColumn});
  await w.rule(A,{policyId:'editor-interface',subject:{kind:'human',id:'editor'},resource:{kind:'object-interface',id:'shipment'},operations:['read']});
  const editor=human('editor'), redacted=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,editor,'delivery','current',ctx)));
  assert.deepEqual(redacted.interfaceImplementations?.[0]?.actions,{});
  const partial=structuredClone(request);partial.displayName='New name';partial.interfaceImplementations![0]!.actions={};
  assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,editor,'delivery',partial,2,'partial-metadata',ctx)) instanceof Denied);
  const blind=human('blind'), hiddenView=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,blind,'delivery','current',ctx)));
  assert.equal(hiddenView.interfaceImplementations,undefined);
  const omitted=structuredClone(request);omitted.displayName='Other name';delete omitted.interfaceImplementations;
  assert.ok(await w.run(A,s=>w.ontology.createTypeVersion(s,blind,'delivery',omitted,2,'hidden-metadata',ctx)) instanceof Denied);
  assert.equal(unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'delivery','current',ctx))).ref.version,'v2');
  const object=await readRef(w,modeler(),'delivery:ENT-01');
  const body={interface:common.ref,action:'schedule',object,implementationVersion:'v2',input:{date:day('2026-12-12')}};
  await assert.rejects(w.run(A,s=>w.actions.createInterfaceProposal(s,modeler(),{...body,input:{date:{type:'null',value:null}}},'null-proposal',ctx)),{status:400});
  const propose=()=>w.run(A,s=>w.actions.createInterfaceProposal(s,modeler(),body,'proposal',ctx));
  const proposal=unwrap(await propose());assert.deepEqual(unwrap(await propose()),{...proposal,value:{...proposal.value,archived:false,archiveRevision:1,canArchive:true}});
  const approval=await flow(w).approve(modeler(),proposal),invocation=await flow(w).invoke(modeler(),proposal,approval);
  assert.equal(invocation.value.state,'committed');
  const now=unwrap(await w.run(A,s=>w.ontology.getObject(s,modeler(),object.objectId,ctx)));assert.deepEqual(now.properties.operationalDate,day('2026-12-12'));
  const replay=unwrap(await propose());assert.equal(replay.value.ref.id,proposal.value.ref.id);
  await assert.rejects(w.run(A,s=>w.actions.createInterfaceProposal(s,modeler(),{...body,input:{date:day('2026-12-13')}},'proposal',ctx)),{status:409,code:'idempotency_conflict'});
  await assert.rejects(w.run(A,s=>w.actions.createInterfaceProposal(s,modeler(),body,'new-key-stale-object',ctx)),{status:409});
  await w.run(A,s=>w.actions.createDefinition(s,modeler(),definition,1,'action-v2',ctx));
  assert.equal(unwrap(await propose()).value.ref.id,proposal.value.ref.id);
  const freshObject=await readRef(w,modeler(),'delivery:ENT-01');
  await assert.rejects(w.run(A,s=>w.actions.createInterfaceProposal(s,modeler(),{...body,object:freshObject},'new-key-stale-action',ctx)),{status:409});
  assert.ok(await w.run(A,s=>w.ontology.getInterface(s,modeler(),'shipment',ctx,'v999')) instanceof Denied);
 }finally{await w.close();}
});
