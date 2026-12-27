import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Denied,unwrap} from '@datacube/catalog';
import {isValid} from '@datacube/contracts-ts';
import {A,B,WS,admin,analyst,principal,identityOf,buildWorld,ctx,input,ref} from './world.ts';
import type {World} from './world.ts';
import {operationsFor,levelFor} from '@datacube/policy';
import {modelPermissionTarget} from '../../src/gateway.ts';
let w:World;
const actor=()=>identityOf(principal('admin',A,['admins','analysts']));
before(async()=>{w=await buildWorld();for(const tenant of [A,B]){await w.seed(tenant);for(const kind of ['model','routing-policy'])await w.rule(tenant,{policyId:'gateway-analyst-read-'+kind,subject:{kind:'group',id:'analysts'},resource:{kind},operations:['read']});}});
after(async()=>{await w?.close();});
const body={id:'gateway-copy',sourceModel:ref(A,'model','m-cloud'),sourcePolicy:ref(A,'routing-policy','default')};

test('Gateway: Atomic creation/replay on the owner, clone inherits restrictions; exact metric only of what the author can read without mensagens/segredos',async()=>{
 const before=w.cloud.observed.calls;
 const create=()=>w.run(A,s=>w.router.gatewayCreateModel(s,actor(),body,'create-gateway-212',ctx));
 const created=unwrap(await create());assert.ok(isValid('GatewayModelCreated',created));assert.deepEqual(unwrap(await create()),created);
 await assert.rejects(w.run(A,s=>w.router.gatewayCreateModel(s,actor(),{...body,id:'different-command'},'create-gateway-212',ctx)));
 assert.equal(w.cloud.observed.calls,before,'create configuration never infers');assert.equal(created.policy.budgetUsd,'1');assert.equal(created.policy.retention,'none');
 assert.deepEqual(created.policy.allowedModels,[created.model.ref]);
 const choices=await w.router.playgroundModels(w.auth(A,actor()),ctx,{model:created.model.ref.id,policy:created.policy.ref.id});assert.equal(choices.items[0]?.id,created.model.ref.id);assert.equal(choices.items[0]?.policy,created.policy.ref.id);assert.deepEqual(await w.router.playgroundModels(w.auth(B,admin(B)),ctx,{model:created.model.ref.id,policy:created.policy.ref.id}),{items:[]});
 await w.router.invoke(w.auth(A,actor()),input(A,{model:created.model.ref,policy:created.policy.ref.id,messages:[{role:'user',content:'private-gateway-probe-212'}]}),ctx);
 const detail=unwrap(await w.run(A,s=>w.router.gatewayModel(s,actor(),'gateway-copy',ctx)));assert.ok(isValid('GatewayModelDetail',detail));assert.equal(detail.usage.calls,1);assert.equal(detail.usage.costUsd,'0.000028');assert.equal(detail.usage.partial,true);
 const limited=unwrap(await w.run(A,s=>w.router.gatewayModel(s,analyst(A),'gateway-copy',ctx)));assert.equal(limited.usage.calls,0);
 assert.ok(!JSON.stringify(detail).includes('private-gateway-probe-212'));assert.ok(!JSON.stringify(detail).includes('canário'));
 assert.ok(await w.run(B,s=>w.router.gatewayModel(s,admin(B),'gateway-copy',ctx)) instanceof Denied);
 const listing=await w.run(A,s=>w.router.gatewayRegistry(s,actor(),'copy',ctx));assert.ok(isValid('GatewayRegistry',listing));assert.deepEqual(listing.models.map(m=>m.ref.id),['gateway-copy']);assert.ok(!JSON.stringify(listing).includes('sk-sentinela'));
 // Registered owner (SRV-01/AIM-07): creator = who recorded the first version, in model, policy and provider; name comes from account (null without account).
 const author=actor().principal.subjectId;assert.equal(listing.models[0]?.createdBy,author);assert.ok('createdByName' in listing.models[0]!);assert.equal(listing.policies.find(p=>p.ref.id==='gateway.gateway-copy')?.createdBy,author);assert.ok(listing.providers.every(p=>typeof p.createdBy==='string'&&p.createdBy.length>0));
 // Price with 8 houses / million generates cost of 13 houses: preserve ledger accuracy.
 const {ref:originalRef,createdBy:_by,createdByName:_name,...definition}=created.model;
 const cheap=unwrap(await w.run(A,s=>w.router.createModel(s,actor(),{id:'low-cost',...definition,price:{...definition.price,inputPerMillion:'0.00000001',outputPerMillion:'0'}},'low-cost-model',ctx)));
 const cheapPolicy=unwrap(await w.run(A,s=>w.router.createRoutingPolicy(s,actor(),{id:'gateway.low-cost',mode:'fixed',allowedModels:[cheap.ref],regions:['eu'],retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:cheap.ref.id,explain:cheap.ref.id,act:cheap.ref.id}}},'low-cost-policy',ctx)));
 await w.router.invoke(w.auth(A,actor()),input(A,{model:cheap.ref,policy:cheapPolicy.ref.id}),ctx);
 const tiny=unwrap(await w.run(A,s=>w.router.gatewayModel(s,actor(),cheap.ref.id,ctx)));assert.equal(tiny.usage.costUsd,'0.00000000000012');assert.ok(isValid('GatewayModelDetail',tiny));
 // AIM-09: series of model time, agents who called it and strokes; only what the author can read, without text.
 const act=unwrap(await w.run(A,s=>w.router.gatewayActivity(s,actor(),'gateway-copy','24h',ctx)));assert.ok(isValid('GatewayActivity',act));assert.equal(act.calls,1);assert.equal(act.points.reduce((n,p)=>n+p.calls,0),1);assert.equal(act.callers.length,1);assert.ok(!JSON.stringify(act).includes('private-gateway-probe-212'));
 assert.equal(unwrap(await w.run(A,s=>w.router.gatewayActivity(s,analyst(A),'gateway-copy','24h',ctx))).calls,0);
 await assert.rejects(w.run(A,s=>w.router.gatewayActivity(s,actor(),'gateway-copy','1y',ctx)));
 assert.ok(await w.run(B,s=>w.router.gatewayActivity(s,admin(B),'gateway-copy','24h',ctx)) instanceof Denied);
 const traces=await w.run(A,s=>w.router.gatewayInvocations(s,actor(),{model:'gateway-copy'},ctx));assert.ok(isValid('GatewayInvocationPage',traces));assert.equal(traces.items.length,1);assert.ok(!JSON.stringify(traces).includes('private-gateway-probe-212'));
 assert.equal((await w.run(A,s=>w.router.gatewayInvocations(s,analyst(A),{model:'gateway-copy'},ctx))).items.length,0);
 await assert.rejects(w.run(A,s=>w.router.gatewayInvocations(s,actor(),{state:'nope'},ctx)));
 // Model Service Permissions: The feature of the policy is the model and the owner is the one who recorded the first version.
 const target=await w.run(A,s=>modelPermissionTarget(s,WS,'gateway-copy'));assert.equal(target?.resourceKind,'model');assert.equal(target?.ownerSubjectId,author);
 assert.equal(await w.run(A,s=>modelPermissionTarget(s,WS,'no-such-model')),null);
 assert.deepEqual(operationsFor('model_service','use'),['read','invoke']);assert.equal(levelFor('model_service',['read','invoke'],true),'use');
});

test('Gateway: source outside fixed is refused and expiration between modelo/politic undo resource and whole idempotence',async()=>{
 const fixed=unwrap(await w.run(A,s=>w.router.createRoutingPolicy(s,admin(A),{id:'fixed-source',mode:'fixed',allowedModels:[ref(A,'model','m-cloud'),ref(A,'model','m-local')],regions:['eu'],retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:'m-cloud',explain:'m-cloud',act:'m-local'}}},'fixed-source-212',ctx)));
 for(const id of ['m-local','m-cloud'])await assert.rejects(w.run(A,s=>w.router.gatewayCreateModel(s,actor(),{id:'must-not-exist',sourceModel:ref(A,'model',id),sourcePolicy:fixed.ref},'fixed-deny-212-'+id,ctx)).then(value=>{if(value instanceof Denied)throw value.refusal;}));
 const expired=new Date(Date.now()+3000);let wroteModel=false;
 await w.rule(A,{policyId:'admins-routing-policy',subject:{kind:'group',id:'admins'},resource:{kind:'routing-policy'},operations:['create','write','read'],expiresAt:expired});
 const router=w.router;
 const prior=(await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.idempotency WHERE tenant_id=$1 AND (key LIKE 'gateway-%' OR operation='gateway.model.create')",[A])).rows[0].n;
 await assert.rejects(w.run(A,session=>{const traced=new Proxy(session,{get(target,key){if(key==='query')return async(sql:string,values?:unknown[])=>{const result=await target.query(sql,values);if(sql.includes('INSERT INTO tess.models')){wroteModel=true;await new Promise(resolve=>setTimeout(resolve,Math.max(0,expired.getTime()-Date.now()+100)));}return result;};return Reflect.get(target,key);}});return router.gatewayCreateModel(traced,actor(),{...body,id:'expiry-copy'},'expiry-212',ctx);}));
 assert.equal(wroteModel,true,'the authorization expires after first recording, not before composition');
 assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM tess.models WHERE tenant_id=$1 AND model_id=ANY($2)",[A,['expiry-copy','must-not-exist']])).rows[0].n,0);
 assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM tess.routing_policies WHERE tenant_id=$1 AND policy_id='gateway.expiry-copy'",[A])).rows[0].n,0);
 assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.idempotency WHERE tenant_id=$1 AND (key LIKE 'gateway-%' OR operation='gateway.model.create')",[A])).rows[0].n,prior);
});

test('Gateway: delete template refuses who cannot and model in use, takes model and policy proper to all reading, saves history and does not return name',async()=>{
 const source={id:'to-delete',sourceModel:ref(A,'model','m-cloud'),sourcePolicy:ref(A,'routing-policy','default')};
 await w.rule(A,{policyId:'admins-routing-policy',subject:{kind:'group',id:'admins'},resource:{kind:'routing-policy'},operations:['create','write','read']});
 const model=unwrap(await w.run(A,s=>w.router.gatewayCreateModel(s,actor(),source,'delete-source',ctx))).model;
 await w.router.invoke(w.auth(A,actor()),input(A,{model:model.ref,policy:'gateway.to-delete'}),ctx);
 const remove=(key:string,as=actor(),version=1)=>w.run(A,s=>w.router.gatewayDeleteModel(s,as,'to-delete',version,key,ctx));
 assert.ok(await remove('delete-no-rule') instanceof Denied,'without the operation delete no one deletes');
 await w.rule(A,{policyId:'gateway-admin-delete',subject:{kind:'group',id:'admins'},resource:{kind:'model'},operations:['delete']});
 assert.ok(await remove('delete-analyst',analyst(A)) instanceof Denied);
 assert.ok(await w.run(B,s=>w.router.gatewayDeleteModel(s,admin(B),'to-delete',1,'delete-other-tenant',ctx)) instanceof Denied);
 await assert.rejects(remove('delete-stale',actor(),2),(e:{status?:number})=>e.status===409);
 const refused=(field:string)=>(e:{status?:number;details?:Array<{field:string}>})=>e.status===409&&e.details?.length===1&&e.details[0]!.field===field;
 const other=unwrap(await w.run(A,s=>w.router.createRoutingPolicy(s,actor(),{id:'uses-it',mode:'fixed',allowedModels:[model.ref],regions:['eu'],retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:'to-delete',explain:'to-delete',act:'to-delete'}}},'uses-it-policy',ctx)));
 await assert.rejects(remove('delete-used-policy'),refused('routing-policies'));
 const m=ref(A,'model','m-cloud');
 unwrap(await w.run(A,s=>w.router.reviseRoutingPolicy(s,actor(),'uses-it',{mode:'fixed',allowedModels:[m],regions:other.regions,retention:'none',externalContextAllowed:false,budgetUsd:'1',rules:{pinnedByMode:{ask:m.id,explain:m.id,act:m.id}}},1,'uses-it-revise',ctx)));
 const agent=(policy:string)=>w.testDb.admin.query("INSERT INTO tess.genie_agents(tenant_id,workspace_id,agent_id,owner_subject_id,revision,body) VALUES($1,$2,'uses-model','admin',1,$3) ON CONFLICT(tenant_id,workspace_id,agent_id) DO UPDATE SET body=excluded.body",[A,WS,{definition:{modelPolicy:policy}}]);
 await agent('gateway.to-delete');await assert.rejects(remove('delete-used-agent'),refused('agents'));await agent('default');
 assert.deepEqual(unwrap(await remove('delete-ok')),{deleted:true});assert.deepEqual(unwrap(await remove('delete-ok')),{deleted:true},'repeat the same request confirms again');
 assert.ok(await remove('delete-again') instanceof Denied);
 assert.ok(await w.run(A,s=>w.router.gatewayModel(s,actor(),'to-delete',ctx)) instanceof Denied);assert.ok(await w.run(A,s=>w.router.getRoutingPolicy(s,actor(),'gateway.to-delete',ctx)) instanceof Denied);
 assert.equal(await w.run(A,s=>modelPermissionTarget(s,WS,'to-delete')),null);
 const listing=await w.run(A,s=>w.router.gatewayRegistry(s,actor(),'',ctx));
 assert.ok(!listing.models.some(x=>x.ref.id==='to-delete')&&!listing.policies.some(x=>x.ref.id==='gateway.to-delete')&&!listing.sources.some(x=>x.id==='to-delete'));assert.ok(listing.models.some(x=>x.ref.id==='m-cloud'));
 assert.ok(!(await w.router.playgroundModels(w.auth(A,actor()),ctx)).items.some(x=>x.id==='to-delete'));
 await assert.rejects(w.router.invoke(w.auth(A,actor()),input(A,{model:model.ref,policy:'gateway.to-delete'}),ctx));
 assert.equal((await w.run(A,s=>w.router.gatewayInvocations(s,actor(),{model:'to-delete'},ctx))).items.length,1,'call history stays');
 await assert.rejects(w.run(A,s=>w.router.gatewayCreateModel(s,actor(),source,'delete-reuse',ctx)).then(unwrap),(e:{status?:number})=>e.status===409);
});
