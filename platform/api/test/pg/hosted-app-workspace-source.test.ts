import test from 'node:test';
import assert from 'node:assert/strict';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {createFilesService,ensureWorkspaceHome,unwrap} from '@datacube/catalog';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import type {WorkspaceSourcePort} from '../../src/hosted-apps/workspace-source.ts';
import {A,WS,buildWorld,ctx,human} from '../../../catalog/test/pg/world.ts';

test('Apps: deploy from Workspace folder is immutable snapshot dealing with the identity of the person who deploys',async t=>{
 const w=await buildWorld();t.after(()=>w.close());
 const ana=human('ana'),bob=human('bob'),admin=human('admin',A,['admins']),actor={actor:admin.principal,requestId:ctx.requestId};
 const files=createFilesService(w.catalog);
 const port:WorkspaceSourcePort={readWorkspaceFolder:(s,i,id,c)=>w.catalog.readWorkspaceFolder(s,i,id,c),listFolder:(s,i,id,q,c)=>w.catalog.listFolder(s,i,id,q,c),readFile:(s,i,id,c)=>files.get(s,i,id,c)};
 const info={runtimes:[{id:'apps-python',runtime:'python' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};
 const apps=(s:any,who=ana)=>hostedAppsFor({session:s,identity:who,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,info,undefined,null,null,port);
 const home=await w.run(A,async s=>{
  for(const [id,groups] of [['ana',[]],['bob',[]],['admin',['admins']]] as const)await grantMembership(s,actor,{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[...groups]});
  await grantMembership(s,actor,{workspaceId:'ws-2',subjectId:'ana',subjectKind:'human',groups:[]});
  for(const id of ['ana','bob'])await publishPolicy(s,actor,{policyId:'create-apps-'+id,workspaceId:WS,subject:{kind:'human',id},resource:{kind:'hosted_app',id:WS},operations:['create']});
  await publishPolicy(s,actor,{policyId:'create-apps-ws2',workspaceId:'ws-2',subject:{kind:'human',id:'ana'},resource:{kind:'hosted_app',id:'ws-2'},operations:['create']});
  // ana creates files in the home itself (the test world only gives this to the admins group).
  await publishPolicy(s,actor,{policyId:'ana-files',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'file'},operations:['create','read','write']});
  return ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'});
 });
 const parent=(id:string)=>({tenantId:A,workspaceId:WS,kind:'folder',id,version:'current'});
 const folder=await w.run(A,async s=>unwrap(await w.catalog.createFolder(s,ana,{parent:parent(home.homeId),name:'my-app'},'folder-app',ctx)));
 const lib=await w.run(A,async s=>unwrap(await w.catalog.createFolder(s,ana,{parent:parent(folder.ref.id),name:'lib'},'folder-lib',ctx)));
 const app=await w.run(A,async s=>unwrap(await files.create(s,ana,{parentId:folder.ref.id,name:'app.py',content:'print("v1")\n'},'file-app',ctx)));
 await w.run(A,async s=>unwrap(await files.create(s,ana,{parentId:lib.ref.id,name:'util.py',content:'x = 1\n'},'file-util',ctx)));
 await w.run(A,async s=>unwrap(await files.create(s,ana,{parentId:folder.ref.id,name:'app.yaml',content:'command: [python, app.py]\n'},'file-yaml',ctx)));
 const hosted=await w.run(A,s=>apps(s).create({name:'ws-app'},'ws-app'));

 await t.test('folder turns into a deployment kind workspace with files, relative paths and digest',async()=>{
  const row=await w.run(A,s=>apps(s).command(hosted.name,'deploy',hosted.revision,'deploy-1',{workspace:{folderId:folder.ref.id}}));
  const d=row.pendingDeployment!;
  assert.equal(d.source.kind,'workspace');assert.deepEqual(d.source.folder,{id:folder.ref.id,path:folder.path});assert.equal(d.source.template,null);
  assert.deepEqual(d.source.files.map(f=>f.path),['app.py','app.yaml','lib/util.py']);
  assert.deepEqual(d.command,['python','app.py']);assert.equal(d.runtime,'python');
  const stored=(await w.run(A,s=>s.query<{source_kind:string;source_folder_id:string;files:{path:string;content:string}[]}>('SELECT source_kind,source_folder_id,files FROM aplicacoes.hosted_app_deployments WHERE deployment_id=$1',[d.id]))).rows[0]!;
  assert.equal(stored.source_kind,'workspace');assert.equal(stored.source_folder_id,folder.ref.id);
  assert.equal(Buffer.from(stored.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v1")\n');
 });
 await t.test('change file after does not change snapshot; a new deployment takes another snapshot with another digest',async()=>{
  await w.run(A,async s=>unwrap(await files.save(s,ana,app.ref.id,{content:'print("v2")\n'},app.revision,ctx)));
  const before=(await w.run(A,s=>apps(s).deployments(hosted.name))).items[0]!;
  const stored=(await w.run(A,s=>s.query<{files:{path:string;content:string}[]}>('SELECT files FROM aplicacoes.hosted_app_deployments WHERE deployment_id=$1',[before.id]))).rows[0]!;
  assert.equal(Buffer.from(stored.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v1")\n','unchangeable snapshot');
  const current=await w.run(A,s=>apps(s).get(hosted.name));
  const next=await w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'deploy-2',{workspace:{folderId:folder.ref.id}}));
  assert.notEqual(next.pendingDeployment!.sourceDigest,before.sourceDigest);
  assert.equal(next.pendingDeployment!.source.files.find(f=>f.path==='app.py')!.sha256===before.source.files.find(f=>f.path==='app.py')!.sha256,false);
 });
 await t.test('who only has Can use sees the font type, never the source folder of the person who implanted',async()=>{
  await w.run(A,s=>publishPolicy(s,actor,{policyId:'bob-use-ws-app',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'hosted_app',id:hosted.id},operations:['read','execute']}));
  const seen=(await w.run(A,s=>apps(s,bob).deployments(hosted.name))).items[0]!;
  assert.equal(seen.source.kind,'workspace');assert.equal(seen.source.folder,null);assert.equal(seen.env,undefined);
  const mine=(await w.run(A,s=>apps(s).deployments(hosted.name))).items[0]!;
  assert.deepEqual(mine.source.folder,{id:folder.ref.id,path:folder.path});
 });
 await t.test('who does not read the folder is refused; other workspace folder, nonexistent folder and mixed request as well',async()=>{
  const other=await w.run(A,s=>apps(s,bob).create({name:'bob-app'},'bob-app'));
  await assert.rejects(w.run(A,s=>apps(s,bob).command(other.name,'deploy',other.revision,'bob-deploy',{workspace:{folderId:folder.ref.id}})),(e:any)=>e.status===404);
  assert.equal((await w.run(A,s=>apps(s,bob).deployments(other.name))).items.length,0);
  const elsewhere=human('ana');elsewhere.principal.workspaceId='ws-2';
  const far=await w.run(A,s=>apps(s,elsewhere).create({name:'ws2-app'},'ws2-app'));
  await assert.rejects(w.run(A,s=>apps(s,elsewhere).command(far.name,'deploy',far.revision,'ws2-deploy',{workspace:{folderId:folder.ref.id}})),(e:any)=>e.status===404);
  const current=await w.run(A,s=>apps(s).get(hosted.name));
  await assert.rejects(w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'ghost',{workspace:{folderId:'folder-inexistente'}})),(e:any)=>e.status===404);
  await assert.rejects(w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'mixed',{workspace:{folderId:folder.ref.id},files:[{path:'app.py',content:'cHJpbnQoMSkK'}]})),(e:any)=>e.status===400);
 });
});
