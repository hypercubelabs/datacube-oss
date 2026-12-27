import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {grantMembership} from '@datacube/identity';
import {publishPolicy} from '@datacube/policy';
import {hostedAppsFor} from '../../src/hosted-apps/service.ts';
import type {GitSourcePort} from '../../src/hosted-apps/git-source.ts';
import {startGitServer} from '../fixtures/git-server.ts';
import {A,WS,buildWorld,ctx,human} from '../../../catalog/test/pg/world.ts';

test('Apps: deploy from Git repository is unchanging snapshot, source only for Can manage and token out of database and audit',async t=>{
 const token='ghp_appspg_'+randomBytes(12).toString('hex'),auth={username:'ana-git',token};
 const server=await startGitServer({auth});
 const w=await buildWorld();t.after(async()=>{await w.close();await server.close();});
 server.repo('app',{'app.py':'print("v1")\n','app.yaml':'command: [python, app.py]\n','lib/util.py':'x = 1\n'});
 const first=server.git('app','rev-parse','main');
 const ana=human('ana'),bob=human('bob'),admin=human('admin',A,['admins']),actor={actor:admin.principal,requestId:ctx.requestId};
 const info={runtimes:[{id:'apps-python',runtime:'python' as const,packages:{}}],memoryBytes:268435456,nanoCpus:1e9,maxRunning:1,running:0};
 let opened=0;
 const port:GitSourcePort={network:server.network,async authorize(){opened++;return {...auth,credentialId:'cred-pg'};}};
 const apps=(s:any,who=ana,git:GitSourcePort|null=port)=>hostedAppsFor({session:s,identity:who,security:{policy:{versionKey:w.policyKey}}},ctx.requestId,info,undefined,null,null,null,git);
 await w.run(A,async s=>{
  for(const [id,groups] of [['ana',[]],['bob',[]],['admin',['admins']]] as const)await grantMembership(s,actor,{workspaceId:WS,subjectId:id,subjectKind:'human',groups:[...groups]});
  for(const id of ['ana','bob'])await publishPolicy(s,actor,{policyId:'create-apps-'+id,workspaceId:WS,subject:{kind:'human',id},resource:{kind:'hosted_app',id:WS},operations:['create']});
 });
 const hosted=await w.run(A,s=>apps(s).create({name:'git-app'},'git-app'));
 const request={git:{url:server.url('app'),provider:'gitHub' as const,ref:{kind:'branch' as const,value:'main'}}};

 await t.test('the repository turns into a deployment kind git with files, the resolved commit and the uncredited origin',async()=>{
  const row=await w.run(A,s=>apps(s).command(hosted.name,'deploy',hosted.revision,'git-1',request));
  const d=row.pendingDeployment!;
  assert.equal(d.source.kind,'git');assert.equal(d.source.template,null);assert.equal(d.source.folder,null);
  assert.deepEqual(d.source.git,{url:server.url('app'),provider:'gitHub',ref:{kind:'branch',value:'main'},commit:first,path:null});
  assert.deepEqual(d.source.files.map(f=>f.path),['app.py','app.yaml','lib/util.py']);assert.deepEqual(d.command,['python','app.py']);
  assert.equal(opened,1);
  const stored=(await w.run(A,s=>s.query<{source_kind:string;source_git:unknown;files:{path:string;content:string}[]}>('SELECT source_kind,source_git,files FROM aplicacoes.hosted_app_deployments WHERE deployment_id=$1',[d.id]))).rows[0]!;
  assert.equal(stored.source_kind,'git');
  assert.equal(Buffer.from(stored.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v1")\n');
 });
 await t.test('the token is not in any line of employment, in the audit or in the responses',async()=>{
  const dump=await w.run(A,async s=>JSON.stringify([(await s.query('SELECT * FROM aplicacoes.hosted_app_deployments')).rows,(await s.query('SELECT * FROM fundacao.audit')).rows,await apps(s).get(hosted.name),await apps(s).deployments(hosted.name)]));
  assert.ok(!dump.includes(token));assert.ok(!dump.includes(Buffer.from(`${auth.username}:${token}`).toString('base64')));
  assert.match(dump,/hosted-app\.deploy-git/);
 });
 await t.test('change the repository after does not change snapshot; new deploy takes another with another commit',async()=>{
  server.commitRemote('app','main',{'app.py':'print("v2")\n'},'v2');
  const before=(await w.run(A,s=>apps(s).deployments(hosted.name))).items[0]!;
  const stored=(await w.run(A,s=>s.query<{files:{path:string;content:string}[]}>('SELECT files FROM aplicacoes.hosted_app_deployments WHERE deployment_id=$1',[before.id]))).rows[0]!;
  assert.equal(Buffer.from(stored.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v1")\n');
  const current=await w.run(A,s=>apps(s).get(hosted.name));
  const next=await w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'git-2',request));
  assert.notEqual(next.pendingDeployment!.source.git!.commit,first);assert.notEqual(next.pendingDeployment!.sourceDigest,before.sourceDigest);
 });
 await t.test('who only uses the app does not see Git source',async()=>{
  await w.run(A,s=>publishPolicy(s,actor,{policyId:'bob-app-use',workspaceId:WS,subject:{kind:'human',id:'bob'},resource:{kind:'hosted_app',id:hosted.id},operations:['read','execute']}));
  const seen=(await w.run(A,s=>apps(s,bob).deployments(hosted.name))).items;
  assert.ok(seen.length>=2);assert.ok(seen.every(d=>d.source.kind==='git'&&d.source.git===null&&d.source.folder===null));
  const own=(await w.run(A,s=>apps(s).deployments(hosted.name))).items;
  assert.ok(own.every(d=>d.source.git!==null));
  await assert.rejects(w.run(A,s=>apps(s,bob).command(hosted.name,'deploy',1,'bob-git',request)),(e:any)=>e.status===403||e.status===404||e.status===409);
 });
 await t.test('Mixed request is 400; without network Git is 503; nonexistent ref is 404 and nothing is recorded',async()=>{
  const current=await w.run(A,s=>apps(s).get(hosted.name));
  const count=async()=>(await w.run(A,s=>apps(s).deployments(hosted.name))).items.length;
  const n=await count();
  await assert.rejects(w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'mix',{...request,workspace:{folderId:'x'}})),(e:any)=>e.status===400);
  await assert.rejects(w.run(A,s=>apps(s,ana,null).command(hosted.name,'deploy',current.revision,'nogit',request)),(e:any)=>e.status===503);
  await assert.rejects(w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'noref',{git:{...request.git,ref:{kind:'branch',value:'nao-existe'}}})),(e:any)=>e.status===404);
  await assert.rejects(w.run(A,s=>apps(s).command(hosted.name,'deploy',current.revision,'priv',{git:{...request.git,url:'https://127.0.0.1/org/app.git'}})),(e:any)=>e.status===400||e.status===403);
  assert.equal(await count(),n);
 });
});
