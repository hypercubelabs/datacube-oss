import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {Denied,unwrap} from '@datacube/catalog';
import {isValid,Refusal} from '@datacube/contracts-ts';
import type {PlaygroundRequest} from '@datacube/contracts-ts';
import {A,B,WS,admin,analyst,buildWorld,ctx,ref} from './world.ts';
import type {World} from './world.ts';
let w:World;
before(async()=>{w=await buildWorld();for(const tenant of [A,B]){
 await w.seed(tenant);
 for(const kind of ['model','routing-policy'])await w.rule(tenant,{policyId:'playground-read-'+kind,subject:{kind:'group',id:'analysts'},resource:{kind},operations:['read']});
}});
after(async()=>{await w.close();});
const body=(tenant=A):PlaygroundRequest=>({model:ref(tenant,'model','m-cloud'),policy:'default',messages:[{role:'system',content:'private-system-pg211'},{role:'user',content:'private-prompt-pg211'}],maxOutputTokens:64,parameters:{temperature:.4,topP:.8}});

test('Playground: Competition and replay use a real contrato/uso admission, no prompt on the database and no other autor/tenant',async()=>{
 w.behavior.cloud='slow';const start=w.cloud.observed.calls;
 const auth=w.auth(A,analyst(A)),key='same-key-211',input=body();
 const replies=await Promise.all([w.router.playgroundSubmit(auth,input,key,ctx),w.router.playgroundSubmit(auth,input,key,ctx)]);
 for(const reply of replies)assert.ok(isValid('PlaygroundReply',unwrap(reply)));
 const result=unwrap(await w.router.playgroundSubmit(auth,input,key,ctx));
 assert.equal(result.state,'succeeded');assert.match(result.invocation.answer!,/canário/);
 assert.equal(w.cloud.observed.calls-start,1);
 const request=JSON.parse(w.cloud.observed.lastBody);
 assert.equal(request.top_p,.8);assert.equal(request.temperature,.4);
 assert.equal(result.invocation.model.id,'m-cloud');assert.equal(result.invocation.attempts.length,1);
 assert.ok(await w.router.playgroundRead(w.auth(A,analyst(A,'outro')),key,ctx) instanceof Denied);
 assert.ok(await w.router.playgroundRead(w.auth(B,analyst(B)),key,ctx) instanceof Denied);
 assert.ok(await w.run(A,s=>w.router.getInvocation(s,analyst(A),result.invocation.ref.id,ctx)) instanceof Denied,'generic route not bypass guard Playground');
 await assert.rejects(w.router.playgroundSubmit(auth,{...input,maxOutputTokens:65},key,ctx),error=>error instanceof Refusal&&error.status===409);
 const stored=(await w.testDb.admin.query("SELECT row_to_json(t)::text AS j FROM tess.invocations t WHERE tenant_id=$1 AND conversation->>'kind'='playground-request'",[A])).rows.map(r=>r.j).join('');
 assert.ok(!stored.includes('private-prompt-pg211'));assert.ok(!stored.includes('private-system-pg211'));
 // Stop aborts the transport; repeat the same order only returns the failed receipt.
 const controller=new AbortController();w.behavior.onCloud=()=>{controller.abort();};
 await assert.rejects(w.router.playgroundSubmit(auth,input,'stop-211',ctx,{signal:controller.signal}));
 delete w.behavior.onCloud;
 const stopped=unwrap(await w.router.playgroundRead(auth,'stop-211',ctx));assert.equal(stopped.state,'failed');
 const stoppedCalls=w.cloud.observed.calls;
 assert.equal(unwrap(await w.router.playgroundSubmit(auth,input,'stop-211',ctx)).state,'failed');
 assert.equal(w.cloud.observed.calls,stoppedCalls);w.behavior.cloud='ok';
});

test('Playground: authorized catalog, closed body, revoked access hides replay and never calls another model',async()=>{
 const auth=w.auth(B,analyst(B)),key='revoke-211';
 const models=await w.router.playgroundModels(auth,ctx);assert.equal(models.items.length,2);assert.ok(isValid('PlaygroundModels',models));
 assert.ok(!(JSON.stringify(models).includes('endpoint')));
 const count=w.cloud.observed.calls;
 await assert.rejects(w.router.playgroundSubmit(auth,{...body(B),tenantId:A},key,ctx),error=>error instanceof Refusal&&error.status===400);
 await assert.rejects(w.router.playgroundSubmit(auth,body(A),key,ctx));assert.equal(w.cloud.observed.calls,count);
 unwrap(await w.router.playgroundSubmit(auth,body(B),key,ctx));
 await w.rule(B,{policyId:'analysts-invoke',subject:{kind:'group',id:'analysts'},resource:{kind:'model'},operations:['invoke'],expiresAt:new Date('2020-01-01T00:00:00Z')});
 await assert.rejects(w.router.playgroundRead(auth,key,ctx));
 await assert.rejects(w.router.playgroundSubmit(auth,body(B),key,ctx));
 assert.equal(w.cloud.observed.calls,count+1);
 assert.deepEqual(await w.router.playgroundModels(auth,ctx),{items:[]});
});
