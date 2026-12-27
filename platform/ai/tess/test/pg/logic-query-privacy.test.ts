import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,Refusal} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import type {WithScope} from '@datacube/ai-router';
import {createLogicService} from '../../src/logic.ts';
import {createSemanticService,processSemanticWork} from '../../src/semantic-search.ts';
import {A,WS,buildWorld,human,everyDeliveryColumn,ctx} from '../../../../actions/test/pg/world.ts';

const hidden=(e:unknown)=>e instanceof Refusal&&e.status===404;
test('Logic query dependencies cover filter-only columns and an empty authorized result',async()=>{
  const w=await buildWorld();
  try{
    await w.seed(A);const ana=human('ana',A,['planners']);
    const auth:WithScope=fn=>w.run(A,s=>fn({session:s,identity:ana}));
    const service=createLogicService({ontology:w.ontology,cursorKey:w.policyKey});
    const record=unwrap(await w.run(A,s=>w.ontology.getObject(s,ana,'delivery:ENT-01',ctx)));
    const policy=(allowedColumns:string[])=>w.rule(A,{policyId:'planners-delivery-read',subject:{kind:'group',id:'planners'},
      resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns});
    for(const empty of [false,true]){
      await policy(everyDeliveryColumn);
      const body={name:'Consulta governada',inputs:[],blocks:[{id:'query',kind:'object-query',
        objectType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'delivery',version:'current'},
        filters:[{property:'carrier',operator:'eq',value:empty?{type:'string',value:'missing-carrier-fixture'}:record.properties.carrier}],
        select:['operationalDate'],limit:50}],output:{blockId:'query'}};
      const fn=await w.run(A,s=>service.create(s,ana,body,`filter-${empty}`,ctx));
      const query=body.blocks[0]!;
      const preflight=unwrap(await w.run(A,s=>w.ontology.queryObjects(s,ana,{type:query.objectType,
        filters:query.filters,select:query.select,orderBy:[{property:'deliveryId',direction:'asc'}],cursor:null,limit:query.limit},ctx)));
      assert.equal(preflight.items.length===0,empty,'fixture owner query');
      const request={expectedRevision:1,inputs:{}};
      const run=await service.run(auth,fn.ref.id,request,`filter-run-${empty}`,ctx);
      assert.equal(run.state,'succeeded',JSON.stringify(run));assert.equal(JSON.parse(run.output!).items.length===0,empty);
      const evidence=await w.run(A,s=>s.query<{body:{evidence:Array<{kind:string;classification?:string}>}}>('SELECT body FROM tess.logic_runs WHERE tenant_id=$1 AND logic_run_id=$2',[A,run.ref.id]));
      assert.ok(evidence.rows[0]!.body.evidence.some(e=>e.kind==='object-query'&&e.classification==='restricted'));
      await policy(['deliveryId','operationalDate']); // chave/seletion remains legible; only the predicate loses authorization.
      await assert.rejects(service.getRun(auth,run.ref.id,ctx),hidden);
      await assert.rejects(service.run(auth,fn.ref.id,request,`filter-run-${empty}`,ctx),hidden);
    }
  }finally{await w.close();}
});

test('Logic empty semantic result remains bound to every index ACL and generation',async()=>{
  const w=await buildWorld();
  try{
    await w.seed(A);const ana=human('ana',A,['planners']);
    const auth:WithScope=fn=>w.run(A,s=>fn({session:s,identity:ana}));
    await w.rule(A,{policyId:'logic-semantic-create',subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index'},operations:['create']});
    // Synthetic Fonte/embedding: the persistence and decisions of the semantic owner are real.
    const source={async expand(){return [];},async revalidate(){return null;}};
    const modelDigest=digest('logic-empty-semantic-fixture');
    const options={source,policy:{versionKey:w.policyKey},cursorKey:w.policyKey,modelDigest};
    const semantic=createSemanticService(options),service=createLogicService({semantic,cursorKey:w.policyKey});
    const vector=Array.from({length:384},(_,i)=>i===0?1:0);
    const worker={...options,db:w.app,tenantId:A,subject:'logic-test-worker',identityFor:async()=>ana,
      embedder:{async embed(input:{texts:string[];modelDigest:string}){return {vectors:input.texts.map(()=>vector),truncated:input.texts.map(()=>false),modelDigest:input.modelDigest};}}};
    const index=await w.run(A,s=>semantic.createIndex(s,ana,{name:'Índice vazio',sources:[{kind:'document',documentId:'empty-fixture'}]},'empty-index',ctx));
    assert.equal(await processSemanticWork(worker),true);
    const body={name:'Busca vazia',inputs:[],blocks:[{id:'search',kind:'semantic-search',indexIds:[index.ref],query:'nothing',maxChunks:1}],output:{blockId:'search'}};
    const fn=await w.run(A,s=>service.create(s,ana,body,'empty-semantic-logic',ctx));
    const execute=async(key:string)=>{
      let done=false;
      const pending=service.run(auth,fn.ref.id,{expectedRevision:1,inputs:{}},key,ctx).finally(()=>{done=true;});
      const processing=(async()=>{while(!done){await processSemanticWork(worker);await new Promise(resolve=>setTimeout(resolve,10));}})();
      try{return await pending;}finally{done=true;await processing;}
    };
    const run=await execute('empty-semantic-run');assert.equal(run.state,'succeeded');assert.deepEqual(JSON.parse(run.output!),{items:[]});
    const ownerPolicy=(operations:string[])=>w.rule(A,{policyId:`semantic-owner-${index.ref.id}`,subject:{kind:'human',id:'ana'},resource:{kind:'semantic-index',id:index.ref.id},operations});
    await ownerPolicy(['write']);
    await assert.rejects(service.getRun(auth,run.ref.id,ctx),hidden);
    await ownerPolicy(['read','write']);
    const second=await execute('empty-semantic-rebuild');assert.equal(second.state,'succeeded');
    await w.run(A,s=>semantic.rebuild(s,ana,index.ref.id,1,'empty-rebuild',ctx));
    assert.equal(await processSemanticWork(worker),true);
    await assert.rejects(service.getRun(auth,second.ref.id,ctx),hidden);
    await assert.rejects(service.run(auth,fn.ref.id,{expectedRevision:1,inputs:{}},'empty-semantic-rebuild',ctx),hidden);
  }finally{await w.close();}
});
