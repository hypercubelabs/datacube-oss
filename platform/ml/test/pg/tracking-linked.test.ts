import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld,A,WS,identityOf} from '../../../runs/test/pg/world.ts';
import {createCatalogService,ensureWorkspaceHome,Denied,unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {createRegisteredModelsService,createExperimentsService} from '../../src/index.ts';
test('Tracking: linked execution is reread by owner Runs also in the list and after revocation',async()=>{
 const w=await buildWorld();try{
  const ana=identityOf(A,'ana'),bia=identityOf(A,'bia'),context={requestId:'tracking-linked'},policy={versionKey:w.policyKey},catalog=createCatalogService({cursorKey:w.policyKey,policy}),models=createRegisteredModelsService({catalog,cursorKey:w.policyKey,policy}),tracking=createExperimentsService({catalog,policy,cursorKey:w.policyKey,models,runs:w.runs});
  const run=<T>(fn:(s:import('@datacube/db').TenantSession)=>Promise<T>)=>w.app.withTenant(A,fn);
  const home=await run(s=>ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home-ana'}));await run(s=>ensureWorkspaceHome(s,WS,{subjectId:'bia',email:'bia@example.invalid'},{principal:bia.principal,requestId:'home-bia'}));
  const rule=(id:string,kind:string,target:string,operations:string[],expired=false)=>run(s=>publishPolicy(s,{actor:ana.principal,requestId:'grant'},{policyId:id,workspaceId:WS,subject:{kind:'human',id:'bia'},resource:{kind,id:target},operations,...(expired?{expiresAt:new Date(0)}:{})}));
  await rule('shared-home','folder',home.homeId,['read','write']);
  const execution=await w.accepted(A,'actual-execution'),exp=await run(async s=>unwrap(await tracking.create(s,ana,{name:'Linked'},'exp',context))),tracked=await run(async s=>unwrap(await tracking.createRun(s,ana,exp.ref.id,{name:'Observed execution',execution:execution.ref},'tracked',context)));
  assert.equal(tracked.execution?.state,execution.state);assert.equal(tracked.statusOrigin,'reported');
  assert.ok(await run(s=>tracking.getRun(s,bia,tracked.ref.id,context)) instanceof Denied);assert.equal((await run(async s=>unwrap(await tracking.runs(s,bia,exp.ref.id,{},context)))).items.length,0);
  await rule('read-execution','run',execution.ref.id,['read']);assert.ok(!(await run(s=>tracking.getRun(s,bia,tracked.ref.id,context)) instanceof Denied));
  await rule('read-execution','run',execution.ref.id,['read'],true);assert.ok(await run(s=>tracking.getRun(s,bia,tracked.ref.id,context)) instanceof Denied);assert.equal((await run(async s=>unwrap(await tracking.runs(s,bia,exp.ref.id,{},context)))).items.length,0);
 }finally{await w.close();}
});
