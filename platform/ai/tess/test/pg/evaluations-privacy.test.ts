import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,Refusal} from '@datacube/contracts-ts';
import {unwrap,registerRowFilter} from '@datacube/catalog';
import type {EvaluationAuth,EvaluationTargetPort,EvalOutput,EvalReceipt} from '../../src/evaluation-target.ts';
import {createLogicService} from '../../src/logic.ts';
import {createEvaluationsService} from '../../src/evaluations.ts';
import {buildWorld as actionWorld,A,WS,human,ctx} from '../../../../actions/test/pg/world.ts';
import {buildWorld as ontologyWorld,datasetIdOf,everyDeliveryColumn,principal,str} from '../../../../ontology/test/pg/world.ts';
import {seedAccess} from '../../../../ontology/test/pg/access.ts';
import {fixtureRows,fixtureSchemas} from '@datacube/ontology/fixture';

const context=()=>({...ctx,deadlineAt:Date.now()+120000});
const refuses=(status:number)=>(error:unknown)=>error instanceof Refusal&&error.status===status;
function targetPort(logic:ReturnType<typeof createLogicService>):EvaluationTargetPort{
 const result=(view:Awaited<ReturnType<typeof logic.getRun>>,receipt:EvalReceipt):EvalOutput=>({receipt,output:view.output??'',durationMs:view.debug.durationMs,
  inputTokens:view.debug.inputTokens,outputTokens:view.debug.outputTokens,modelInvocations:[],state:view.state==='running'?'interrupted':view.state,error:null});
 return {
  async resolve(auth,target){await auth(async({session,identity})=>{await logic.version(session,identity,target.id,Number(target.version.slice(1)));});},
  async execute(auth,target,input,key,ctx){const view=await logic.executeEvaluation(auth,target.id,target.version,(input as {inputs:unknown}).inputs,key,ctx);return result(view,{owner:'logic',target,execution:view.ref});},
  async read(auth,receipt,ctx){return result(await logic.getEvaluationRun(auth,receipt.execution.id,ctx),receipt);},
 };
}

test('Eval does not reuse common Logic receipt reserved in predictable key or releases proposal',async()=>{
 const w=await actionWorld();
 try{
  await w.seed(A);const action=await w.register(A),ana=human('ana',A,['planners']);
  const auth:EvaluationAuth=fn=>w.run(A,s=>fn({session:s,identity:ana}));
  const logic=createLogicService({ontology:w.ontology,actions:w.actions,cursorKey:w.policyKey});
  const fn=await w.run(A,s=>logic.create(s,ana,{name:'Preview',inputs:[{id:'delivery',name:'Entrega',kind:'object',required:true,
   objectType:{tenantId:A,workspaceId:WS,kind:'object-type',id:'delivery',version:'current'},select:['operationalDate']}],
   blocks:[{id:'proposal',kind:'action-proposal',definition:action.value.ref,parameters:{delivery:{input:'delivery',path:['objectId']},newDate:{literal:{type:'date',value:'2026-11-05'}}}}],output:{blockId:'proposal'}},'logic',ctx));
  await w.run(A,s=>logic.publish(s,ana,fn.ref.id,1,'publish',ctx));
  const evaluations=createEvaluationsService({targets:targetPort(logic)}),inputs={delivery:{objectId:'delivery:ENT-01'}};
  const suite=await w.run(A,s=>evaluations.create(s,ana,{name:'Privada',target:{kind:'logic',id:fn.ref.id},cases:[{id:'first',name:'Preview',input:{kind:'logic',inputs},evaluator:{kind:'contains',expected:'definition'}}]},'suite'));
  const run=await evaluations.createRun(auth,suite.ref.id,{version:'v1'},1,'run',context());
  const reservedKey=`evaluation:${digest({id:run.ref.id,caseId:'first'}).slice(7)}`;
  const ordinary=await logic.run(auth,fn.ref.id,{expectedRevision:1,version:'v1',inputs},reservedKey,ctx);
  assert.equal(ordinary.state,'succeeded');assert.equal(ordinary.proposalReady,true);
  await assert.rejects(logic.executeEvaluation(auth,fn.ref.id,'v1',inputs,reservedKey,context()),refuses(409));
  await assert.rejects(logic.getEvaluationRun(auth,ordinary.ref.id,context()),refuses(404));
  await assert.rejects(evaluations.executeCase(auth,run.ref.id,'first',1,'execute',context()),refuses(409));
  await assert.rejects(evaluations.getRun(auth,run.ref.id,context()),refuses(404));
  const evaluated=await logic.executeEvaluation(auth,fn.ref.id,'v1',inputs,'separate-evaluation',context());
  assert.equal(evaluated.state,'succeeded');assert.equal(evaluated.proposalReady,false);
  await assert.rejects(logic.createRunProposal(auth,evaluated.ref.id,{blockId:'proposal'},'forbidden',{...ctx,expectedRunUpdatedAt:evaluated.updatedAt}),refuses(404));
  const ordinaryBody=(await w.run(A,s=>s.query<{body:{evaluation?:boolean}}>('SELECT body FROM tess.logic_runs WHERE tenant_id=$1 AND logic_run_id=$2',[A,ordinary.ref.id]))).rows[0]!.body;
  assert.equal(ordinaryBody.evaluation,undefined,'does not promote the common receipt for evaluation');
  assert.equal((await w.testDb.admin.query('SELECT count(*)::int n FROM acoes.proposals')).rows[0]!.n,0);
 }finally{await w.close();}
});

test('Empty Eval refuse metrics after filtro/colunas change or snapshot advance without designing',async()=>{
 const w=await ontologyWorld();
 try{
  await w.seedDatasets(A);await w.seedTypes(A);await w.project(A);await seedAccess(w,A);
  const ana=human('ana',A),auth:EvaluationAuth=fn=>w.run(A,s=>fn({session:s,identity:ana}));
  const logic=createLogicService({ontology:w.ontology,cursorKey:w.policyKey});
  const type={tenantId:A,workspaceId:WS,kind:'object-type',id:'delivery',version:'v1'};
  const filters=[{property:'carrier',operator:'eq' as const,value:str('absent-evaluation-fixture')}];
  const fn=await w.run(A,s=>logic.create(s,ana,{name:'Vazio real',inputs:[],blocks:[{id:'empty',kind:'object-query',objectType:type,filters,select:['operationalDate'],limit:1}],output:{blockId:'empty'}},'logic',ctx));
  await w.run(A,s=>logic.publish(s,ana,fn.ref.id,1,'publish',ctx));
  const evaluations=createEvaluationsService({targets:targetPort(logic)});
  const suite=await w.run(A,s=>evaluations.create(s,ana,{name:'Sem evidência',target:{kind:'logic',id:fn.ref.id},cases:[{id:'empty',name:'Vazio',input:{kind:'logic',inputs:{}},evaluator:{kind:'exact',expected:'{"items":[]}'}}]},'suite'));
  const run=await evaluations.createRun(auth,suite.ref.id,{version:'v1'},1,'run',context());
  const done=await evaluations.executeCase(auth,run.ref.id,'empty',1,'execute',context());assert.equal(done.metrics.passed,1);
  const policy=(columns:string[],rowFilterDigest:string|null=null)=>w.rule(A,{policyId:'ana-delivery-read',subject:{kind:'human',id:'ana'},resource:{kind:'object-type',id:'delivery'},operations:['read'],allowedColumns:columns,rowFilterDigest});
  await w.rule(A,{policyId:'unrelated',subject:{kind:'human',id:'other'},resource:{kind:'file',id:'unrelated'},operations:['read']});
  await w.run(A,s=>logic.publish(s,ana,fn.ref.id,1,'publish-next',ctx));
  assert.equal((await evaluations.getRun(auth,run.ref.id,context())).metrics.passed,1,'global season and new publication do not change receipt');
  await policy(everyDeliveryColumn.filter(name=>name!=='delayDays'));
  await assert.rejects(evaluations.getRun(auth,run.ref.id,context()),refuses(404));
  await policy(everyDeliveryColumn);assert.equal((await evaluations.getRun(auth,run.ref.id,context())).metrics.passed,1);
  const filter=await w.run(A,s=>registerRowFilter(s,{actor:principal('system-installer',A,'service'),requestId:ctx.requestId},{column:'deliveryId',operator:'in',values:[str('ENT-01')]}));
  await policy(everyDeliveryColumn,filter.digest);
  const query={type,filters,select:['operationalDate'],orderBy:[{property:'deliveryId',direction:'asc' as const}],limit:1,cursor:null};
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryObjects(s,ana,query,ctx))).items.length,0);
  await assert.rejects(evaluations.getRun(auth,run.ref.id,context()),refuses(404));
  await policy(everyDeliveryColumn);
  assert.equal((await evaluations.getRun(auth,run.ref.id,context())).metrics.passed,1);
  await w.commit(A,datasetIdOf(A,'deliveries'),{expected:'s1',next:'s2',rows:fixtureRows().deliveries,schema:fixtureSchemas.deliveries,digestChar:'3',emit:false});
  assert.equal(unwrap(await w.run(A,s=>w.ontology.queryObjects(s,ana,query,ctx))).items.length,0,'empty page alone does not denounce expired projection');
  await assert.rejects(evaluations.getRun(auth,run.ref.id,context()),refuses(404));
  await assert.rejects(evaluations.executeCase(auth,run.ref.id,'empty',1,'replay-stale',context()),refuses(404));
 }finally{await w.close();}
});
