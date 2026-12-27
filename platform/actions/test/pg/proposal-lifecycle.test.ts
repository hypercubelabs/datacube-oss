import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {createSearchService} from '@datacube/search';
import {buildApp} from '../../../api/src/index.ts';
import {lazyActionPorts} from '../../../api/src/action-ports.ts';
import {unwrap} from '../../src/index.ts';
import {A,B,WS,buildWorld,flow,human,modeler,ctx,refusalOf,rows} from './world.ts';

test('archived proposal: owner/admin API, preserved business review, replay/approve/invoke closed and Restore without applying',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start();await w.seed(A);await w.seed(B);await w.register(A);
 const ana=human('ana',A,['planners']),bia=human('bia',A,['planners']),admin=human('archive-admin',A,['planners']);
 const policy={versionKey:w.policyKey},api=buildApp({context:{readiness:[],db:w.app,security:{identity:createIdentityService({config:idp.config()}),policy,catalog:w.catalog,ontology:w.ontology,actions:w.actions,actionPorts:lazyActionPorts(),search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:w.policyKey})}}});
 try{
  await w.run(A,async s=>{for(const subjectId of ['ana','bia','archive-admin'])await grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId,subjectKind:'human',groups:subjectId==='archive-admin'?['planners','admin']:['planners']});});
  const f=flow(w),p=await f.propose(ana,{key:'create-lifecycle'}),id=p.value.ref.id;
  async function call(path:string,body?:unknown,who='ana',headers:Record<string,string>={}){const token=await idp.token({sub:who,tenant:A,workspace:WS,scope:'datacube.read'});return api.inject({method:body?'POST':'GET',url:path,headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{}),...headers},...(body?{payload:JSON.stringify(body)}:{})});}
  const url='/v1/action-proposals/'+id+'/lifecycle',head={'if-match':'"1"','idempotency-key':'archive'},body={archived:true,expectedProposalRevision:1};
  assert.equal((await call(url,body,'ana',{'if-match':'"1"'})).statusCode,400);
  assert.equal((await call(url,body,'ana',{'idempotency-key':'no-match'})).statusCode,400);
  assert.equal((await call(url,body,'bia',head)).statusCode,403);
  assert.equal((await call(url,body,'ana',head)).statusCode,409);
  const rejected=await f.approve(bia,p,{decision:'reject',key:'reject-original'}),fresh=unwrap(await w.run(A,s=>w.actions.getProposal(s,ana,id,ctx)));
  assert.equal(fresh.revision,2);const before=await rows(w,'SELECT state,revision,input,effects,read_set FROM acoes.proposals WHERE proposal_id=$1',[id]);
  const gone=await call(url,{archived:true,expectedProposalRevision:2},'ana',head);assert.equal(gone.statusCode,201,gone.body);assert.equal(gone.json().archiveRevision,2);assert.equal(gone.json().ref.version,'r2');
  assert.deepEqual(await rows(w,'SELECT state,revision,input,effects,read_set FROM acoes.proposals WHERE proposal_id=$1',[id]),before);
  assert.equal((await call('/v1/action-proposals?mine=true')).json().items.length,0);
  assert.equal((await call('/v1/action-proposals?archived=true')).json().items.length,1);
  assert.equal((await call('/v1/action-proposals?archived=true',undefined,'bia')).json().items.length,0);
  assert.equal((await call('/v1/action-proposals/'+id,undefined,'bia')).statusCode,404);
  assert.equal((await refusalOf(f.propose(ana,{key:'create-lifecycle'}))).status,404);
  assert.equal((await refusalOf(f.approve(bia,p,{decision:'reject',key:'reject-original'}))).status,404);
  assert.equal((await refusalOf(f.invoke(bia,p,rejected,{key:'invoke-archived'}))).status,404);
  assert.equal((await w.run(B,s=>w.actions.listProposals(s,human('ana',B,['planners']),{archived:true},ctx))).items.length,0);
  const restored=await call(url,{archived:false,expectedProposalRevision:2},'archive-admin',{'if-match':'"2"','idempotency-key':'restore'});assert.equal(restored.statusCode,201,restored.body);assert.equal(restored.json().archiveRevision,3);assert.equal(restored.json().state,'rejected');
  await w.run(A,s=>grantMembership(s,{actor:modeler().principal,requestId:ctx.requestId},{workspaceId:WS,subjectId:'archive-admin',subjectKind:'human',groups:['planners']}));
  assert.equal((await call(url,{archived:false,expectedProposalRevision:2},'archive-admin',{'if-match':'"2"','idempotency-key':'restore'})).statusCode,403);
  assert.equal((await call(url,{archived:true,expectedProposalRevision:2},'ana',head)).statusCode,409);
  assert.equal((await rows(w,'SELECT count(*)::int AS n FROM acoes.invocations WHERE proposal_id=$1',[id]))[0].n,0);
  assert.ok((await rows(w,"SELECT 1 FROM fundacao.audit WHERE operation='actions.proposal.archived' AND resource_id=$1",[id])).length);
 }finally{await api.close();await idp.stop();await w.close();}
});
