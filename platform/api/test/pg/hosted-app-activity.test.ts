import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {identityOf} from '@datacube/runs/pg-world';
import {adminContext} from '@datacube/runs/testing';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {rebuildSearchWorkspace} from '../../src/search-rebuild.ts';
import {dat100World,A,B,WS} from './dat100-world.ts';

test('Apps activity: own reference, isolation and revocation also hide the name',async()=>{
 const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
 const w=await dat100World();
 try{
  const ctx=adminContext(A,WS),identity=identityOf(A,'ana',{groups:[]});
  const created=await w.app.withTenant(A,async session=>{
   await publishPolicy(session,ctx,{policyId:'create-activity-app',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:WS},operations:['create']});
   return hostedAppsFor({session,identity,security:{policy:w.policy}},'create-activity-app',{runtimes:[],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0}).create({name:'activity-proof'},'create-activity-app');
  });
  const resource={tenantId:A,workspaceId:WS,kind:'hosted_app',id:created.id,version:'current'};
  assert.equal(created.canStart,false);
  // DAT-248 (GOV-01): Discover Apps filter is kind hosted_app, read only by those who can use the App.
  const search=async(who='ana')=>{
   const response=await w.call('GET','/v1/search?types=hosted_app&q=activity-proof',undefined,who);
   assert.equal(response.statusCode,200,response.body);
   return response.json().items.map((item:{resource:{id:string}})=>item.resource.id);
  };
  assert.deepEqual(await search(),[created.id]);
  assert.deepEqual(await search('bob'),[]);
  const path='/v1/favorites/hosted_app/'+created.id;
  const list=async(activity:string,who='ana',tenant=A)=>(await w.call('GET','/v1/'+activity+'?kind=hosted_app',undefined,who,{},tenant)).json().items;
  const recent=await w.call('POST','/v1/recents',{resource});
  assert.equal(recent.statusCode,201,recent.body);assert.equal(isValid('ActivityItem',recent.json()),true);
  assert.equal(recent.json().kind,'hosted_app');assert.equal(recent.json().name,created.name);assert.equal(recent.json().resource.id,created.id);
  assert.equal((await w.call('PUT',path)).statusCode,200);assert.equal((await list('favorites'))[0].name,created.name);
  assert.equal((await list('recents')).length,1);
  const denied=await w.call('PUT',path,undefined,'bob');assert.equal(denied.statusCode,404);assert.doesNotMatch(denied.body,/activity-proof/);
  assert.deepEqual(await list('favorites','ana',B),[]);
  assert.equal((await w.call('PUT',path,undefined,'ana',{},B)).statusCode,404);
  assert.equal((await w.call('POST','/v1/recents',{resource:{...resource,workspaceId:'ws-2'}})).statusCode,404);
  assert.equal((await w.call('GET','/v1/favorites',undefined,null)).statusCode,401);
  const grant=(operations:string[])=>w.app.withTenant(A,session=>publishPolicy(session,ctx,{policyId:'bob-app-use',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'hosted_app',id:created.id},operations}));
  await grant(['read','execute']);
  assert.deepEqual(await search('bob'),[created.id]);
  assert.equal((await w.call('PUT',path,undefined,'bob')).statusCode,200);
  assert.equal((await w.call('POST','/v1/recents',{resource},'bob')).statusCode,201);
  assert.equal((await list('favorites','bob')).length,1);
  await grant(['read']);
  assert.deepEqual(await search('bob'),[]);
  assert.deepEqual(await list('favorites','bob'),[]);assert.deepEqual(await list('recents','bob'),[]);
  const revoked=await w.call('PUT',path,undefined,'bob');assert.equal(revoked.statusCode,404);assert.doesNotMatch(revoked.body,/activity-proof/);
  assert.equal((await list('favorites'))[0].resource.id,created.id);
  assert.equal((await w.call('PUT','/v1/favorites/hosted_app/not-a-uuid')).statusCode,404);
  await w.app.withTenant(A,async session=>{
   const info={runtimes:[{id:'apps-python',runtime:'python' as const,packages:{flask:'3.1.0'}}],memoryBytes:256*1024**2,nanoCpus:1e9,maxRunning:1,running:0};
   const service=hostedAppsFor({session,identity,security:{policy:w.policy}},'restart-activity-app',info);
   await service.command(created.name,'deploy',created.revision,'deploy-activity-app',{template:'hello-world-flask'});
   // It represents the state persisted by the dispatcher after stopping the container.
   await session.query("UPDATE aplicacoes.hosted_app_deployments SET state='SUCCEEDED' WHERE app_id=$1",[created.id]);
   await session.query("UPDATE aplicacoes.hosted_apps SET desired_state='stopped',compute_state='STOPPED',active_deployment_id=NULL WHERE app_id=$1",[created.id]);
   const stopped=(await service.list()).items.find(app=>app.id===created.id);
   assert.equal(stopped?.activeDeployment,null);
   assert.equal(stopped?.pendingDeployment,null);
   assert.equal(stopped?.canStart,true);
   await session.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind='hosted_app'",[A]);
   assert.equal((await rebuildSearchWorkspace(session,WS,w.catalog)).hostedApps,1);
  });
  assert.deepEqual(await search(),[created.id]);
  await w.app.withTenant(A,async session=>{
   const service=hostedAppsFor({session,identity,security:{policy:w.policy}},'remove-activity-app',null);
   await service.remove(created.name,(await service.get(created.name)).revision);
  });
  assert.deepEqual(await search(),[]);
 }finally{try{await w.close();}finally{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;}}
});
