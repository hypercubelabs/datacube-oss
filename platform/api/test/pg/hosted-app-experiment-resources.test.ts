import test from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership} from '@datacube/identity';
import {publishPolicy,hostedAppCatalogResourcePolicyId} from '@datacube/policy';
import {Denied,ensureWorkspaceHome,unwrap} from '@datacube/catalog';
import {createRunsService} from '@datacube/runs';
import {createRegisteredModelsService,createExperimentsService} from '../../../ml/src/index.ts';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import {A,WS,buildWorld,ctx,human,service} from '../../../catalog/test/pg/world.ts';

test('Apps: MLflow experiment feature grants Can read or Can edit to SP only in the linked experiment, revokes and requires to be able to edit from those who link',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const ana=human('ana'),bob=human('bob'),admin=human('admin',A,['admins']),actor={actor:admin.principal,requestId:ctx.requestId};
 const options={catalog:w.catalog,policy:{versionKey:w.policyKey},cursorKey:w.cursorKey},models=createRegisteredModelsService(options),runs=createRunsService({policy:options.policy});
 const tracking=createExperimentsService({...options,models,runs});
 const info={runtimes:[],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};
 const apps=(s:any,who=ana)=>hostedAppsFor({session:s,identity:who,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,info,undefined,null,tracking);
 const home=await w.run(A,async s=>{
  for(const [id,groups] of [['ana',[]],['bob',[]],['admin',['admins']]] as const)await grantMembership(s,actor,{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[...groups]});
  await grantMembership(s,actor,{workspaceId:'ws-2',subjectId:'ana',subjectKind:'human',groups:[]});
  const created=await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'});
  for(const id of ['ana','bob'])await publishPolicy(s,actor,{policyId:'create-apps-'+id,workspaceId:WS,subject:{kind:'human',id},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await publishPolicy(s,actor,{policyId:'create-apps-ws2',workspaceId:'ws-2',subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:'ws-2'},operations:['create']});
  // Ana creates, reads and erases subfolders from Home itself (the test world only gives this to the admins group); bob gets only what each case publishes.
  await publishPolicy(s,actor,{policyId:'ana-folders',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'folder'},operations:['create','read','write','delete']});
  return created;
 });
 const exp=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'App experiment'},'exp',ctx)));
 const neighbour=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Neighbour experiment'},'exp-2',ctx)));
 const binding=(permission:'can_read'|'can_edit')=>({alias:'experiment',kind:'experiment' as const,experimentId:exp.ref.id,permission});
 const sp=(app:{servicePrincipal:{id:string}})=>service(app.servicePrincipal.id,A);
 let seq=0;
 const canRead=(who:ReturnType<typeof service>,id=exp.ref.id)=>w.run(A,async s=>!(await tracking.getExperiment(s,who,id,ctx) instanceof Denied));
 const canEdit=(who:ReturnType<typeof service>)=>w.run(A,async s=>{seq++;return !(await tracking.createRun(s,who,exp.ref.id,{name:'run-'+seq},'run-'+seq,ctx) instanceof Denied);});
 const grant=(appId:string,permission:'can_read'|'can_edit')=>hostedAppCatalogResourcePolicyId(WS,appId,'experiment','ml-experiment',exp.ref.id,permission);
 const live=async(appId:string,permission:'can_read'|'can_edit')=>(await w.run(A,s=>s.query<{expires_at:Date|null}>('SELECT expires_at FROM fundacao.effective_policies WHERE policy_id=$1 ORDER BY policy_version DESC',[grant(appId,permission)]))).rows[0];

 const editor=await w.run(A,s=>apps(s).create({name:'exp-edit',resources:[binding('can_edit')]},'exp-edit'));
 const reader=await w.run(A,s=>apps(s).create({name:'exp-read',resources:[binding('can_read')]},'exp-read'));
 const plain=await w.run(A,s=>apps(s).create({name:'exp-plain',resources:[]},'exp-plain'));
 await t.test('Can edit creates runs; Can read only read; no link is 404; no paste or neighboring experiment',async()=>{
  assert.equal(await canRead(sp(editor)),true);assert.equal(await canEdit(sp(editor)),true);
  assert.equal(await canRead(sp(reader)),true);assert.equal(await canEdit(sp(reader)),false);
  assert.equal(await canRead(sp(plain)),false);
  assert.deepEqual((await w.run(A,s=>apps(s).resources(editor.name))).items,[binding('can_edit')]);
  // The rule is only managed in the experiment: SP does not list Home or read the next-door experiment of the same folder.
  const managed=await w.run(A,s=>s.query<{resource_kind:string;resource_id:string;operations:string[]}>("SELECT resource_kind,resource_id,operations FROM fundacao.effective_policies WHERE subject_id=$1 AND policy_id LIKE 'hosted-resource-%'",[editor.servicePrincipal.id]));
  assert.deepEqual(managed.rows.map(r=>[r.resource_kind,r.resource_id,[...r.operations].sort()]),[['ml-experiment',exp.ref.id,['read','write']]]);
  assert.ok(await w.run(A,s=>w.catalog.readWorkspaceFolder(s,sp(editor),home.homeId,ctx)) instanceof Denied);
  assert.ok(await w.run(A,s=>w.catalog.listFolder(s,sp(editor),home.homeId,{},ctx)) instanceof Denied);
  assert.equal(await canRead(sp(editor),neighbour.ref.id),false);
  // The narrow source is only valid for the SP App: a human with the same direct rule continues under the ascendancy of the folder.
  await w.run(A,s=>publishPolicy(s,actor,{policyId:'bob-direct',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'ml-experiment',id:exp.ref.id},operations:['read','write']}));
  assert.equal(await canRead(bob),false);
 });
 await t.test('those who do not see the experiment receive 404; those who only read do not link; nonexistent id and other workspace are refused',async()=>{
  await assert.rejects(w.run(A,s=>apps(s,bob).create({name:'exp-bob',resources:[binding('can_read')]},'exp-bob')),(e:any)=>e.status===404);
  // bob starts to see the home of ana (whole ascendancy) only with reading: sees the experiment, but cannot edit it or bind it.
  const users=(await w.run(A,s=>s.query<{parent_id:string}>('SELECT parent_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[A,WS,home.homeId]))).rows[0]!.parent_id;
  await w.run(A,async s=>{for(const id of [home.rootId,users,home.homeId])await publishPolicy(s,actor,{policyId:'exp-bob-folder-'+id,workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id},operations:['read']});});
  assert.equal(await canRead(bob),true);
  await assert.rejects(w.run(A,s=>apps(s,bob).create({name:'exp-bob',resources:[binding('can_read')]},'exp-bob-2')),(e:any)=>e.status===403);
  await w.run(A,s=>publishPolicy(s,actor,{policyId:'exp-bob-folder-'+home.homeId,workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:home.homeId},operations:['read','write']}));
  const seen=await w.run(A,s=>apps(s,bob).create({name:'exp-bob-read',resources:[binding('can_read')]},'exp-bob-3'));
  assert.equal(await canRead(sp(seen)),true);assert.equal(await canEdit(sp(seen)),false);
  await assert.rejects(w.run(A,s=>apps(s).create({name:'exp-ghost',resources:[{...binding('can_read'),experimentId:'exp-inexistente'}]},'exp-ghost')),(e:any)=>e.status===404);
  const elsewhere=human('ana');elsewhere.principal.workspaceId='ws-2';
  await assert.rejects(w.run(A,s=>apps(s,elsewhere).create({name:'exp-ws2',resources:[binding('can_read')]},'exp-ws2')),(e:any)=>e.status===404);
  assert.equal((await w.run(A,s=>s.query("SELECT count(*)::int AS n FROM aplicacoes.hosted_apps WHERE workspace_id='ws-2'"))).rows[0]!.n,0);
 });
 await t.test('inherited period only from real ancestry: non-contaminated folder; temporary rule in Home is inherited',async()=>{
  const until=new Date(Date.now()+3_600_000);
  // ana: temporary rule in a shared folder unrelated to her home experiment.
  const shared=await w.run(A,async s=>unwrap(await w.catalog.createFolder(s,admin,{parent:{tenantId:A,workspaceId:WS,kind:'folder',id:home.sharedId,version:'current'},name:'unrelated'},'folder-unrelated',ctx)));
  await w.run(A,s=>publishPolicy(s,actor,{policyId:'ana-unrelated-timed',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'folder',id:shared.ref.id},operations:['read','write'],expiresAt:until}));
  const clean=await w.run(A,s=>apps(s).create({name:'exp-ana-clean',resources:[binding('can_edit')]},'exp-ana-clean'));
  assert.equal((await live(clean.id,'can_edit'))!.expires_at,null,'temporary rule outside of ancestry does not contaminate SP');
  assert.equal(await canEdit(sp(clean)),true);
  // bob: only temporary rules in real ancestry (Home of ana) → SP inherits the deadline.
  const users=(await w.run(A,s=>s.query<{parent_id:string}>('SELECT parent_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3',[A,WS,home.homeId]))).rows[0]!.parent_id;
  await w.run(A,async s=>{
   for(const id of [home.rootId,users,home.homeId])await publishPolicy(s,actor,{policyId:'exp-bob-folder-'+id,workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id},operations:id===home.homeId?['read','write']:['read'],expiresAt:until});
  });
  const timed=await w.run(A,s=>apps(s,bob).create({name:'exp-bob-timed',resources:[binding('can_read')]},'exp-bob-timed'));
  assert.equal((await live(timed.id,'can_read'))!.expires_at!.getTime(),until.getTime(),'period of real ancestry is inherited');
 });
 await t.test('Home in the trash hides the experiment also from SP; restore returns',async()=>{
  const folder=await w.run(A,async s=>unwrap(await w.catalog.createFolder(s,ana,{parent:{tenantId:A,workspaceId:WS,kind:'folder',id:home.homeId,version:'current'},name:'trashable'},'folder-trashable',ctx)));
  const inner=await w.run(A,async s=>unwrap(await tracking.create(s,ana,{name:'Inner experiment',parentId:folder.ref.id},'exp-inner',ctx)));
  const app=await w.run(A,s=>apps(s).create({name:'exp-trash',resources:[{alias:'experiment',kind:'experiment' as const,experimentId:inner.ref.id,permission:'can_read' as const}]},'exp-trash'));
  assert.equal(await canRead(sp(app),inner.ref.id),true);
  // Delete the folder is moving to Recycle Bin (tombstone in the whole tree); the current revision comes from reading, as creating the experiment inside may have advanced it.
  const current=await w.run(A,async s=>unwrap(await w.catalog.readWorkspaceFolder(s,ana,folder.ref.id,ctx)));
  await w.run(A,async s=>unwrap(await w.catalog.deleteFolder(s,ana,folder.ref.id,current.revision,ctx)));
  assert.equal(await canRead(ana,inner.ref.id),false,'the human does not see the experiment with the paste in the trash');
  assert.equal(await canRead(sp(app),inner.ref.id),false,'o SP tampouco');
  await w.run(A,async s=>unwrap(await w.catalog.restoreFromTrash(s,ana,folder.ref.id,undefined,ctx)));
  assert.equal(await canRead(sp(app),inner.ref.id),true);
 });
 await t.test('to change the level, unlink and exclude withdraw the concession',async()=>{
  const row=await w.run(A,s=>apps(s).get(editor.name));
  const down=await w.run(A,s=>apps(s).replaceResources(editor.name,{items:[binding('can_read')]},row.revision,'exp-downgrade'));
  assert.equal(await canEdit(sp(editor)),false);assert.equal(await canRead(sp(editor)),true);
  assert.equal((await live(editor.id,'can_edit'))!.expires_at!.getTime(),0);
  const none=await w.run(A,s=>apps(s).replaceResources(editor.name,{items:[]},down.revision,'exp-unbind'));
  assert.equal(await canRead(sp(editor)),false);
  assert.equal((await live(editor.id,'can_read'))!.expires_at!.getTime(),0);
  const again=await w.run(A,s=>apps(s).replaceResources(editor.name,{items:[binding('can_edit')]},none.revision,'exp-rebind'));
  assert.equal(await canEdit(sp(editor)),true);
  await w.run(A,s=>apps(s).remove(editor.name,again.revision));
  assert.equal((await live(editor.id,'can_edit'))!.expires_at!.getTime(),0);
  assert.equal(await canRead(sp(editor)),false);
 });
});
