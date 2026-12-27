import test from 'node:test';
import assert from 'node:assert/strict';
import { Denied, unwrap } from '../../src/index.ts';
import { fixtureTypes, fixtureDatasets } from '@datacube/ontology/fixture';
import type { RulesActionDefinitionRequest, TypedValue } from '@datacube/contracts-ts';
import { A, WS, buildWorld, ctx, modeler, human, readRef, flow, day } from './world.ts';

test('Rich action conserves values and media is checked in reading, replaying and approval', async () => {
  const w = await buildWorld();
  try {
    await w.seed(A);
    await w.rule(A,{policyId:'rich-modeler-action',subject:{kind:'human',id:'modeler'},resource:{kind:'action'},operations:['create','read','propose','approve','invoke']});
    await w.run(A, async s => {
      await w.catalog.ensureDefaultNamespaces(s, WS, {principal:modeler().principal, requestId:ctx.requestId});
      await s.query("INSERT INTO dados.volumes (tenant_id,workspace_id,volume_id,catalog_name,schema_name,name,owner_subject_id,owner_kind) VALUES ($1,$2,'private-vol','workspace','default','private_vol','modeler','human')", [A,WS]);
      await s.query("INSERT INTO dados.volume_entries (tenant_id,workspace_id,volume_id,path,entry_kind,object_key,size_bytes,sha256) VALUES ($1,$2,'private-vol','private.png','file','fictional-object',1,$3)", [A,WS,'a'.repeat(64)]);
    });
    await w.rule(A,{policyId:'rich-volume-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'volume',id:'private-vol'},operations:['read']});
    const media: TypedValue = {type:'media',value:{volume:{tenantId:A,workspaceId:WS,kind:'volume',id:'private-vol',version:'r1'},path:'private.png',revision:1,digest:`sha256:${'a'.repeat(64)}`}};
    const head=unwrap(await w.run(A,s=>w.ontology.getTypeVersion(s,modeler(),'delivery','current',ctx)));
    const spec=fixtureTypes({tenantId:A,workspaceId:WS},{...fixtureDatasets,deliveries:head.projection.source.resource.id}).delivery;
    spec.properties.push(
      {column:{name:'metadata',type:'struct',nullable:true,fields:[{name:'label',type:{type:'string'},nullable:false}]},owner:'operational',derivation:null},
      {column:{name:'tags',type:'array',nullable:true,elementType:{type:'string'}},owner:'operational',derivation:null},
      {column:{name:'area',type:'geometry',nullable:true,crs:'EPSG:4326'},owner:'operational',derivation:null},
    );
    unwrap(await w.run(A,s=>w.ontology.createTypeVersion(s,modeler(),'delivery',spec,1,'rich-action-type',ctx)));
    const definition: RulesActionDefinitionRequest={actionId:'rich-media-action',parameters:[
      {name:'d',kind:'object',typeId:'delivery',required:true},
      {name:'metadata',kind:'value',column:{name:'metadata',type:'struct',nullable:true,fields:[{name:'label',type:{type:'string'},nullable:false}]},required:true},
      {name:'tags',kind:'value',column:{name:'tags',type:'array',nullable:true,elementType:{type:'string'}},required:true},
      {name:'area',kind:'value',column:{name:'area',type:'geometry',nullable:true,crs:'EPSG:4326'},required:true},
      {name:'photo',kind:'value',column:{name:'photo',type:'media',nullable:true,allowedVolumeIds:[]},required:false,default:{static:media}},
    ],rules:[{kind:'modifyObject',target:'d',properties:{metadata:{parameter:'metadata'},tags:{parameter:'tags'},area:{parameter:'area'},operationalDate:{static:day('2026-11-01')}}}]};
    const create = () => w.run(A,s=>w.actions.createDefinition(s,modeler(),definition,null,'rich-definition',ctx));
    const created=unwrap(await create());
    const outsider=human('lia',A,['readers']);
    assert.ok(await w.run(A,s=>w.actions.getDefinition(s,outsider,created.value.ref.id,ctx)) instanceof Denied);
    assert.ok(!(await w.run(A,s=>w.actions.listDefinitions(s,outsider,{},ctx))).items.some(item=>item.ref.id===definition.actionId));
    const object=await readRef(w,modeler(),'delivery:ENT-01');
    const body={definition:{tenantId:A,workspaceId:WS,kind:'action',id:definition.actionId,version:'current'},input:{},inputs:[{d:{object},metadata:{type:'struct',value:{label:{type:'string',value:'example'}}},tags:{type:'array',value:[{type:'string',value:'one'}]},area:{type:'geometry',encoding:'wkt',crs:'EPSG:4326',value:'POINT (1 2)'}}],readSet:[object]};
    const propose=()=>w.run(A,s=>w.actions.createProposal(s,modeler(),body,'rich-proposal',ctx));
    const proposal=unwrap(await propose());
    assert.equal(proposal.value.edits?.[0]?.kind,'modifyObject');
    const approval=await flow(w).approve(modeler(),proposal);
    const invocation=await flow(w).invoke(modeler(),proposal,approval,{key:'rich-invoke'});
    assert.equal(invocation.value.state,'committed');
    const updated=unwrap(await w.run(A,s=>w.ontology.getObject(s,modeler(),object.objectId,ctx)));
    assert.deepEqual(updated.properties.metadata,body.inputs[0]!.metadata);
    assert.deepEqual(updated.properties.tags,body.inputs[0]!.tags);
    assert.deepEqual(updated.properties.area,body.inputs[0]!.area);
    await w.rule(A,{policyId:'rich-volume-reader',subject:{kind:'human',id:'lia'},resource:{kind:'volume',id:'private-vol'},operations:['read']});
    assert.equal(unwrap(await w.run(A,s=>w.actions.getDefinition(s,outsider,definition.actionId,ctx))).value.ref.id,definition.actionId);
    await w.rule(A,{policyId:'rich-volume-modeler',subject:{kind:'human',id:'modeler'},resource:{kind:'volume',id:'private-vol'},operations:['write']});
    assert.ok(await create() instanceof Denied);
    assert.ok(await propose() instanceof Denied);
    assert.ok(await w.run(A,s=>w.actions.invoke(s,modeler(),{proposal:proposal.value.ref,approval:approval.value.ref,expectedPreviewDigest:proposal.value.previewDigest},'rich-invoke',ctx)) instanceof Denied);
    assert.ok(await w.run(A,s=>w.actions.getInvocation(s,modeler(),invocation.value.ref.id,ctx)) instanceof Denied);
    assert.ok(await w.run(A,s=>w.actions.getProposal(s,modeler(),proposal.value.ref.id,ctx)) instanceof Denied);
    assert.ok(await w.run(A,s=>w.actions.getApproval(s,modeler(),approval.value.ref.id,ctx)) instanceof Denied);
    assert.ok(!(await w.run(A,s=>w.actions.listProposals(s,modeler(),{},ctx))).items.some(item=>item.ref.id===proposal.value.ref.id));
    assert.ok(!(await w.run(A,s=>w.actions.listApprovals(s,modeler(),{},ctx))).items.some(item=>item.ref.id===approval.value.ref.id));
  } finally { await w.close(); }
});
