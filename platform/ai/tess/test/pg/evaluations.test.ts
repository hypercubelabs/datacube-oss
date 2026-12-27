import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal,isValid,digest} from '@datacube/contracts-ts';
import type {ResolvedIdentity} from '@datacube/identity';
import type {EvaluationAuth,EvaluationTargetPort,EvalOutput} from '../../src/evaluation-target.ts';
import {createEvaluationsService} from '../../src/evaluations.ts';
import {createLogicService} from '../../src/logic.ts';
import {A,B,WS1,WS2,buildWorld} from '../../../../api/test/pg/world.ts';

const identity=(subjectId='ana',tenantId=A,workspaceId=WS1):ResolvedIdentity=>({
 principal:{tenantId,workspaceId,subjectId,subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},
 delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0},
});
const ctx=()=>({requestId:'evaluation-domain',deadlineAt:Date.now()+120000});
const refuses=(status:number)=>(e:unknown)=>e instanceof Refusal&&e.status===status;

test('Reviews: snapshots, CAS, durable receipt, cancellation, replays and complete privacy',async()=>{
 const w=await buildWorld();
 try{
  const ana=identity(),auth:EvaluationAuth=fn=>w.app.withTenant(A,s=>fn({session:s,identity:ana}));
  let calls=0,allowed=true,dependency=false,hold=false;
  let release!:()=>void,started!:()=>void;
  const gate=new Promise<void>(r=>release=r),entered=new Promise<void>(r=>started=r);
  const outputs=new Map<string,EvalOutput>();
  const targets:EvaluationTargetPort={
   async resolve(_auth,target){if(target.id==='unavailable')throw new Refusal(404,'not_found');},
   async execute(_auth,target,_input,key){
    calls++;if(hold){started();await gate;}
    const execution={tenantId:A,workspaceId:WS1,kind:'logic-run',id:key.slice(-64),version:'r1'};
    const value:EvalOutput={receipt:{owner:'logic',target,execution},output:'Acervo autorizado',durationMs:7,
     inputTokens:null,outputTokens:null,modelInvocations:[],state:'succeeded',error:null};
    outputs.set(execution.id,value);return value;
   },
   async read(_auth,receipt){if(dependency)throw new Refusal(503,'dependency_unavailable');if(!allowed)throw new Refusal(404,'not_found');return outputs.get(receipt.execution.id)!;},
  };
  const service=createEvaluationsService({targets,cursorKey:w.cursorKey});
  const definition={name:'Casos privados',target:{kind:'logic',id:'published'},cases:['one','two'].map(id=>({id,name:id,input:{kind:'logic',inputs:{}},evaluator:{kind:'contains',expected:'Acervo'}}))};
  const suite=await w.app.withTenant(A,s=>service.create(s,ana,definition,'suite'));
  assert.ok(isValid('UserEvaluationSuite',suite));
  assert.equal((await w.app.withTenant(A,s=>service.create(s,ana,definition,'suite'))).ref.id,suite.ref.id);
  const saved=await w.app.withTenant(A,s=>service.update(s,ana,suite.ref.id,definition,1,'suite-save'));
  await assert.rejects(w.app.withTenant(A,s=>service.update(s,ana,suite.ref.id,definition,1,'suite-stale')),refuses(409));
  const run=await service.createRun(auth,suite.ref.id,{version:'v1'},saved.revision,'run',ctx());
  assert.ok(isValid('UserEvaluationRun',run));assert.equal(calls,0);assert.equal(run.state,'pending');
  assert.equal((await service.createRun(auth,suite.ref.id,{version:'v1'},saved.revision,'run',ctx())).ref.id,run.ref.id);
  await w.app.withTenant(A,s=>service.update(s,ana,suite.ref.id,{...definition,name:'Nova revisão'},2,'suite-save2'));
  assert.equal((await service.getRun(auth,run.ref.id,ctx())).definition.name,'Casos privados');
  await w.app.withTenant(A,s=>service.update(s,ana,suite.ref.id,{...definition,target:{kind:'logic',id:'unavailable'}},3,'changed-target'));
  assert.equal((await service.createRun(auth,suite.ref.id,{version:'v1'},saved.revision,'run',ctx())).ref.id,run.ref.id);
  await assert.rejects(service.createRun(auth,suite.ref.id,{version:'v2'},saved.revision,'run',ctx()),refuses(409));
  await assert.rejects(service.createRun(auth,suite.ref.id,{version:'v1'},4,'new-run',ctx()),refuses(404));
  await assert.rejects(w.app.withTenant(A,s=>s.query('UPDATE tess.evaluation_runs SET definition=$1 WHERE tenant_id=$2',[{},A])));
  hold=true;const executing=service.executeCase(auth,run.ref.id,'one',1,'execute',ctx());await entered;
  const durable=await w.app.withTenant(A,s=>s.query("SELECT state FROM tess.evaluation_case_runs WHERE tenant_id=$1 AND case_id='one'",[A]));
  assert.equal(durable.rows[0]?.state,'running');
  const inflight=await service.getRun(auth,run.ref.id,ctx());
  await assert.rejects(service.executeCase(auth,run.ref.id,'one',inflight.revision,'different-key',ctx()),refuses(409));
  await assert.rejects(service.executeCase(auth,run.ref.id,'two',inflight.revision,'parallel',ctx()),refuses(409));
  const cancelled=await service.cancel(auth,run.ref.id,inflight.revision,'cancel',ctx());assert.equal(cancelled.state,'cancelled');
  release();const completed=await executing;assert.equal(calls,1);assert.equal(completed.cases[0]?.state,'passed');assert.equal(completed.cases[1]?.state,'cancelled');
  assert.equal(completed.metrics.inputTokens,null);assert.equal(completed.metrics.durationMs,7);assert.ok(isValid('UserEvaluationRun',completed));
  assert.equal((await service.executeCase(auth,run.ref.id,'one',1,'another-key',ctx())).cases[0]?.state,'passed');assert.equal(calls,1);
  assert.equal((await service.executeCase(auth,run.ref.id,'two',1,'cancelled-replay',ctx())).cases[1]?.state,'cancelled');assert.equal(calls,1);
  for(const who of [identity('bob'),identity('ana',B),identity('ana',A,WS2),{...identity(),principal:{...identity().principal,subjectKind:'service' as const}},
    {...identity(),principal:{...identity().principal,delegatedSubjectId:'ana'}}]){
   const other:EvaluationAuth=fn=>w.app.withTenant(who.principal.tenantId,s=>fn({session:s,identity:who}));
   await assert.rejects(service.getRun(other,run.ref.id,ctx()),refuses(404));
   await assert.rejects(w.app.withTenant(who.principal.tenantId,s=>service.get(s,who,suite.ref.id)),refuses(404));
  }
  dependency=true;await assert.rejects(service.getRun(auth,run.ref.id,ctx()),refuses(503));dependency=false;
  allowed=false;await assert.rejects(service.getRun(auth,run.ref.id,ctx()),refuses(404));
  await assert.rejects(service.executeCase(auth,run.ref.id,'one',1,'revoked',ctx()),refuses(404));assert.equal(calls,1);
  const listing=await w.app.withTenant(A,s=>service.runs(s,ana,suite.ref.id));
  assert.ok(isValid('UserEvaluationRunPage',listing));assert.equal('cases' in listing.items[0]!,false);assert.equal('metrics' in listing.items[0]!,false);
  for(const table of ['evaluations','evaluation_runs','evaluation_case_runs']){
   assert.equal((await w.app.withTenant(B,s=>s.query(`SELECT * FROM tess.${table}`))).rowCount,0);
   const flags=await w.testDb.admin.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',[`tess.${table}`]);
   assert.deepEqual(flags.rows[0],{relrowsecurity:true,relforcerowsecurity:true});
  }
 }finally{await w.close();}
});

test('Logic evaluated: empty query continues dependency and preview cannot create proposal',async()=>{
 const w=await buildWorld();
 try{
  const ana=identity(),auth:EvaluationAuth=fn=>w.app.withTenant(A,s=>fn({session:s,identity:ana}));
  const type={tenantId:A,workspaceId:WS1,kind:'object-type',id:'photograph',version:'v1'};
  let allowed=true,dependency=false;
  const logic=createLogicService({ontology:{
   async queryEvidence(){return {digest:digest('authorized-empty-fixture')};},
   async getTypeVersion(){return {ref:type,identifierProperty:'name',properties:[],interfaces:[],relations:[],policyVersion:digest('fixture'),projection:{source:{resource:{...type,kind:'dataset',id:'empty'},snapshotId:'empty',digest:digest('empty')},strategy:'materialized',watermark:null}};},
   async getObject(){throw new Refusal(404,'not_found');},
   async queryObjects(){if(dependency)throw new Refusal(503,'dependency_unavailable');if(!allowed)throw new Refusal(404,'not_found');return {items:[],page:{nextCursor:null,filterDigest:digest('empty'),order:'name:asc',expiresAt:new Date(Date.now()+60000).toISOString(),limit:1,partial:false},policyVersion:'fixture'};},
  }});
  const fn=await w.app.withTenant(A,s=>logic.create(s,ana,{name:'Ausência de evidência',inputs:[],blocks:[{id:'empty',kind:'object-query',objectType:type,select:['name'],filters:[],limit:1}],output:{blockId:'empty'}},'logic-create'));
  await w.app.withTenant(A,s=>logic.publish(s,ana,fn.ref.id,1,'publish'));
  const run=await logic.executeEvaluation(auth,fn.ref.id,'v1',{},'evaluation',ctx());
  assert.equal(run.output,'{"items":[]}');assert.equal(run.proposalReady,false);
  await assert.rejects(logic.createRunProposal(auth,run.ref.id,{blockId:'empty'},'proposal',ctx()),refuses(404));
  dependency=true;await assert.rejects(logic.getRun(auth,run.ref.id,ctx()),refuses(503));dependency=false;
  allowed=false;await assert.rejects(logic.getRun(auth,run.ref.id,ctx()),refuses(404));
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT * FROM acoes.proposals WHERE tenant_id=$1',[A]))).rowCount,0);
 }finally{await w.close();}
});

test('Expiation is terminal: new key and late completion do not repeat cost or overwrite interruption',async()=>{
 const w=await buildWorld();
 let release!:()=>void,started!:()=>void;
 const gate=new Promise<void>(resolve=>release=resolve),entered=new Promise<void>(resolve=>started=resolve);
 let pending:Promise<unknown>|undefined,calls=0;
 try{
  const ana=identity(),auth:EvaluationAuth=fn=>w.app.withTenant(A,s=>fn({session:s,identity:ana}));
  const service=createEvaluationsService({targets:{
   async resolve(){},
   async execute(_auth,target){
    calls++;started();await gate;
    return {receipt:{owner:'logic',target,execution:{tenantId:A,workspaceId:WS1,kind:'logic-run',id:'late-result',version:'r1'}},
     output:'Resposta tardia',durationMs:17,inputTokens:3,outputTokens:2,modelInvocations:[],state:'succeeded',error:null};
   },
   async read(){throw new Error('Late result cannot become receipt of the interrupted evaluation');},
  }});
  const suite=await w.app.withTenant(A,s=>service.create(s,ana,{name:'Expiração',target:{kind:'logic',id:'published'},
   cases:['first','second'].map(id=>({id,name:id,input:{kind:'logic',inputs:{}},evaluator:{kind:'exact',expected:'Resposta tardia'}}))},'expiry-suite'));
  const run=await service.createRun(auth,suite.ref.id,{version:'v1'},1,'expiry-run',ctx());
  pending=service.executeCase(auth,run.ref.id,'first',1,'expiry-execute',ctx());await entered;
  const durable=await w.app.withTenant(A,s=>s.query("SELECT state FROM tess.evaluation_case_runs WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4 AND case_id='first'",[A,WS1,'ana',run.ref.id]));
  assert.equal(durable.rows[0]?.state,'running');assert.equal(calls,1);
  // It only ages the persisted deadline of this fixture; no actual two-minute wait.
  await w.app.withTenant(A,s=>s.query("UPDATE tess.evaluation_case_runs SET deadline_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND evaluation_run_id=$4 AND case_id='first'",[A,WS1,'ana',run.ref.id]));
  const expired=await service.getRun(auth,run.ref.id,ctx());
  assert.equal(expired.state,'running');assert.equal(expired.cases[0]?.state,'interrupted');assert.equal(expired.cases[1]?.state,'pending');
  assert.equal(expired.cases[0]?.output,null);assert.equal(expired.cases[0]?.score,null);assert.equal(expired.metrics.errors,1);
  const replay=await service.executeCase(auth,run.ref.id,'first',1,'new-idempotency-key',ctx());
  assert.equal(replay.cases[0]?.state,'interrupted');assert.equal(calls,1);
  const cancelled=await service.cancel(auth,run.ref.id,expired.revision,'cancel-after-expiry',ctx());
  assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.cases[1]?.state,'cancelled');
  release();await pending;
  const final=await service.getRun(auth,run.ref.id,ctx());
  assert.deepEqual(final,cancelled,'the late conclusion does not change state, review, response or metrics.');assert.equal(calls,1);
  const history=await w.app.withTenant(A,s=>service.runs(s,ana,suite.ref.id));
  assert.equal(history.items[0]?.state,'cancelled');assert.equal('metrics' in history.items[0]!,false);
 }finally{release();try{await pending;}finally{await w.close();}}
});
