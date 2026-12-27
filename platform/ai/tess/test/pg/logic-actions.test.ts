import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid,Refusal,digest} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import type {WithScope} from '@datacube/ai-router';
import {createLogicService} from '../../src/logic.ts';
import {A,WS,buildWorld,human,asTess,footprint,ctx} from '../../../../actions/test/pg/world.ts';

test('Logic stages typed Actions; explicit proposal is idempotent, private and never approves/applies',async()=>{
  const w=await buildWorld();
  try{
    await w.seed(A);const definition=await w.register(A);
    const ana=human('ana',A,['planners']),bia=human('bia',A,['planners']);
    let stale=false,snapshotChanged=false;
    const service=createLogicService({ontology:{queryObjects:w.ontology.queryObjects,getTypeVersion:w.ontology.getTypeVersion,
      async getObject(...args){
        const value=unwrap(await w.ontology.getObject(...args));
        // Close injection of the owner states: maintains revision/real values to prove the source guard.
        return {...value,...stale?{state:'stale' as const}:{},object:{...value.object,
          sourceSnapshot:snapshotChanged?{...value.object.sourceSnapshot,snapshotId:'fixture-new',digest:digest('fixture-new')}:value.object.sourceSnapshot}};
      }},actions:w.actions,cursorKey:w.policyKey});
    const auth:WithScope=fn=>w.run(A,s=>fn({session:s,identity:ana}));
    const other:WithScope=fn=>w.run(A,s=>fn({session:s,identity:bia}));
    const delegated:WithScope=fn=>w.run(A,s=>fn({session:s,identity:asTess('ana')}));
    const body={name:'Nova data de entrega',inputs:[{id:'delivery',name:'Entrega',kind:'object',required:true,
      objectType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'delivery',version:'current'},select:['operationalDate']}],
      blocks:[{id:'proposal',kind:'action-proposal',definition:definition.value.ref,parameters:{
        delivery:{input:'delivery',path:['objectId']},newDate:{literal:{type:'date',value:'2026-11-05'}}}}],
      output:{blockId:'proposal'}};
    const created=await w.run(A,s=>service.create(s,ana,body,'create-logic-action',ctx));
    await assert.rejects(service.run(delegated,created.ref.id,{expectedRevision:1,inputs:{delivery:{objectId:'delivery:ENT-01'}}},'delegated',ctx));
    const before=await footprint(w);
    const run=await service.run(auth,created.ref.id,{expectedRevision:1,inputs:{delivery:{objectId:'delivery:ENT-01'}}},'stage-action',ctx);
    assert.equal(run.state,'succeeded',JSON.stringify(run));assert.equal(run.proposalReady,true);assert.equal(run.proposal,null);
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0].n,0);
    assert.deepEqual(await footprint(w),before);
    await assert.rejects(service.createRunProposal(other,run.ref.id,{blockId:'proposal'},'other',{...ctx,expectedRunUpdatedAt:run.updatedAt}));
    await assert.rejects(service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'old',{...ctx,expectedRunUpdatedAt:'2000-01-01T00:00:00.000Z'}),
      (e:unknown)=>e instanceof Refusal&&e.status===409);
    const createdProposal=await service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'proposal-1',{...ctx,expectedRunUpdatedAt:run.updatedAt});
    assert.ok(isValid('LogicProposalResult',createdProposal));
    const replay=await service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'proposal-1',{...ctx,expectedRunUpdatedAt:run.updatedAt});
    assert.deepEqual(replay,createdProposal);
    const latest=await service.getRun(auth,run.ref.id,ctx);assert.notEqual(latest.updatedAt,run.updatedAt);
    const secondKey=await service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'proposal-2',{...ctx,expectedRunUpdatedAt:latest.updatedAt});
    assert.deepEqual(secondKey,createdProposal);
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0].n,1);
    assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.approvals')).rows[0].n,0);
    assert.deepEqual(await footprint(w),before);
    for(const changed of ['stale','snapshot']){
      stale=changed==='stale';snapshotChanged=changed==='snapshot';
      await assert.rejects(service.getRun(auth,run.ref.id,ctx),(e:unknown)=>e instanceof Refusal&&e.status===404);
      await assert.rejects(service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'proposal-1',{...ctx,expectedRunUpdatedAt:run.updatedAt}));
    }
    stale=false;snapshotChanged=false;
    await w.rule(A,{policyId:'planners-delivery-read',subject:{kind:'group',id:'planners'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:['deliveryId']});
    await assert.rejects(service.getRun(auth,run.ref.id,ctx),(e:unknown)=>e instanceof Refusal&&e.status===404);
    await assert.rejects(service.createRunProposal(auth,run.ref.id,{blockId:'proposal'},'proposal-1',{...ctx,expectedRunUpdatedAt:run.updatedAt}));
    assert.deepEqual(await footprint(w),before);
  }finally{await w.close();}
});
