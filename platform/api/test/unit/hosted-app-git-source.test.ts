// App Deploy from Git repository: against a repository served in the test itself (git http-backend on HTTPS behind a CONNECT gateway).
// Proof: Resolved reference for commit, subfolder, symbolic/submodule/LFS link denied, nonexistent ref, large repository, URLs outside the barrier
// refused before opening connection, and token only in header, never error, origin or snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {Refusal} from '@datacube/contracts-ts';
import {appFilesOf,gitSnapshot} from '../../src/hosted-apps/git-source.ts';
import type {GitSourcePort} from '../../src/hosted-apps/git-source.ts';
import {startGitServer} from '../fixtures/git-server.ts';

const s={} as any,i={principal:{workspaceId:'ws'}} as any,ctx={requestId:'t'};
const status=(code:number,reason?:string)=>(e:unknown)=>e instanceof Refusal&&e.status===code&&(!reason||e.code===reason);
const snap=(files:Record<string,{mode?:string;content?:string|null}>)=>({files:new Map(Object.entries(files).map(([p,v])=>[p,{mode:v.mode??'100644',sha:'0'.repeat(40),content:v.content===null?null:Buffer.from(v.content??'x')}]))}) as any;

test('git Apps: commit files, subfolder and point names; symbolic link, submodule and LFS refuse whole deploy',()=>{
 const files=appFilesOf(snap({'app.py':{content:'print(1)'},'lib/util.py':{},'.gitignore':{},'.github/workflows/ci.yml':{},'docs/readme.md':{}}),null);
 assert.deepEqual(files.map(f=>f.path),['app.py','docs/readme.md','lib/util.py']);
 assert.deepEqual(appFilesOf(snap({'src/app.py':{},'other/x.py':{}}),'src').map(f=>f.path),['app.py']);
 assert.throws(()=>appFilesOf(snap({'app.py':{},'link':{mode:'120000'}}),null),status(422,'capability_unsupported'));
 assert.throws(()=>appFilesOf(snap({'app.py':{},'vendor':{mode:'160000',content:null}}),null),status(422,'capability_unsupported'));
 // The link inside metadata folder is also refused: nothing ambiguous in what the deploy takes.
 assert.throws(()=>appFilesOf(snap({'app.py':{},'.github/link':{mode:'120000'}}),null),status(422,'capability_unsupported'));
 assert.throws(()=>appFilesOf(snap({'app.py':{},'model.bin':{content:'version https://git-lfs.github.com/spec/v1\noid sha256:aa\nsize 9\n'}}),null),status(422,'capability_unsupported'));
 assert.throws(()=>appFilesOf(snap({'only/.hidden':{}}),null),status(422,'capability_unsupported'),'sem arquivo nenhum');
 for(const bad of ['my file.py','a b/c.py'])assert.throws(()=>appFilesOf(snap({[bad]:{}}),null),status(422,'capability_unsupported'),bad);
 const many=Object.fromEntries(Array.from({length:201},(_,n)=>['f'+n+'.py',{}]));
 assert.throws(()=>appFilesOf(snap(many),null),status(422,'quota_exceeded'));
 assert.throws(()=>appFilesOf(snap({'a.bin':{content:'x'.repeat(3_000_000)},'b.bin':{content:'y'.repeat(1_500_000)}}),null),status(422,'quota_exceeded'));
});

test('Git Apps: shallow clone of a reference, nonexistent ref, large repository, URL outside the barrier and token only in header',async()=>{
 const token='ghp_apps_'+randomBytes(12).toString('hex'),auth={username:'ana-git',token};
 const server=await startGitServer({auth,anonymousRead:false});
 try{
  server.repo('app',{'app.py':'print("v1")\n','src/main.py':'print("main")\n','.env':'SEGREDO=1\n','README.md':'# app\n'});
  const first=server.git('app','rev-parse','main');
  server.git('app','tag','v1','main');
  server.commitRemote('app','main',{'app.py':'print("v2")\n'},'Segunda versão');
  const head=server.git('app','rev-parse','main');
  assert.notEqual(first,head);
  let opened=0;
  const port=(withAuth:boolean):GitSourcePort=>({network:server.network,async authorize(){if(!withAuth)return null;opened++;return {...auth,credentialId:'cred-1'};}});
  const request=(over:object={})=>({url:server.url('app'),provider:'gitHub' as const,ref:{kind:'branch' as const,value:'main'},...over});
  // Private repository without credentials: the provider asks for a credit card (403 with guidance), without leaking anything.
  await assert.rejects(gitSnapshot(port(false),s,i,request(),ctx),status(403));
  const byBranch=await gitSnapshot(port(true),s,i,request(),ctx);
  assert.equal(byBranch.origin.commit,head);assert.equal(byBranch.credentialId,'cred-1');
  assert.deepEqual(byBranch.files.map(f=>f.path),['README.md','app.py','src/main.py'],'.env stays out');
  assert.equal(Buffer.from(byBranch.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v2")\n');
  assert.equal(byBranch.origin.url,server.url('app'));assert.equal(byBranch.origin.path,null);
  // Tag and commit reach the content of the time when they were solved; the subfolder turns the root of the app.
  const byTag=await gitSnapshot(port(true),s,i,request({ref:{kind:'tag',value:'v1'}}),ctx);
  assert.equal(byTag.origin.commit,first);assert.equal(Buffer.from(byTag.files.find(f=>f.path==='app.py')!.content,'base64').toString(),'print("v1")\n');
  const byCommit=await gitSnapshot(port(true),s,i,request({ref:{kind:'commit',value:first}}),ctx);
  assert.equal(byCommit.origin.commit,first);
  const sub=await gitSnapshot(port(true),s,i,request({path:'src'}),ctx);
  assert.deepEqual(sub.files.map(f=>f.path),['main.py']);assert.equal(sub.origin.path,'src');
  await assert.rejects(gitSnapshot(port(true),s,i,request({path:'nao-existe'}),ctx),status(422,'capability_unsupported'));
  // Nonexistent ref, nonexistent repository.
  await assert.rejects(gitSnapshot(port(true),s,i,request({ref:{kind:'branch',value:'nao-existe'}}),ctx),status(404));
  await assert.rejects(gitSnapshot(port(true),s,i,request({ref:{kind:'tag',value:'nao-existe'}}),ctx),status(404));
  await assert.rejects(gitSnapshot(port(true),s,i,request({url:server.url('nao-existe')}),ctx),status(404));
  // Too big a repository: one object above the limit and too many files.
  server.repo('big',{'app.py':'x\n','blob.bin':randomBytes(6*1024*1024)});
  await assert.rejects(gitSnapshot(port(true),s,i,request({url:server.url('big')}),ctx),status(422,'quota_exceeded'));
  server.repo('many',Object.fromEntries(Array.from({length:230},(_,n)=>['f'+n+'.py','x'])));
  await assert.rejects(gitSnapshot(port(true),s,i,request({url:server.url('many')}),ctx),status(422,'quota_exceeded'));
  // URLs outside the barrier: refused before opening connection (no new request arrives at the server, no credentials are opened).
  const before=server.requests.length;
  const bad=['http://git.datacube.test/org/app.git','https://127.0.0.1/org/app.git','https://localhost/org/app.git','https://[::1]/org/app.git','https://10.0.0.5/org/app.git','https://169.254.169.254/latest/meta-data',
   'https://other.example/org/app.git','https://git.datacube.test:8443/org/app.git','https://ana:tok@git.datacube.test/org/app.git','https://git.datacube.test/org/app.git?x=1','https://git.datacube.test/org/app.git#frag','file:///etc/passwd','https://git.datacube.test/org/../etc'];
  const openedBefore=opened;
  for(const url of bad)await assert.rejects(gitSnapshot(port(true),s,i,request({url}),ctx),(e:unknown)=>e instanceof Refusal&&(e.status===400||e.status===403),url);
  assert.equal(server.requests.length,before);assert.equal(opened,openedBefore);
  // No network configured (operator did not release Git): 503, no connection.
  await assert.rejects(gitSnapshot({network:null,authorize:async()=>null},s,i,request(),ctx),status(503));
  // Token only travels in the Authorization header; never in URL, path, source, snapshot or error message.
  const encoded=Buffer.from(`${auth.username}:${token}`).toString('base64'),basic='Basic '+encoded;
  assert.ok(server.requests.some(r=>r.authorization===basic));
  assert.ok(server.requests.every(r=>!r.path.includes(token)));
  const errors:string[]=[];
  for(const input of [request({ref:{kind:'branch',value:'nao-existe'}}),request({url:server.url('nao-existe')}),request({url:server.url('big')}),request({url:'https://ana:'+token+'@git.datacube.test/org/app.git'})])
   await gitSnapshot(port(true),s,i,input,ctx).catch(e=>errors.push(JSON.stringify({m:e.message,d:e.details,x:String(e.stack)})));
  assert.equal(errors.length,4);
  assert.ok(errors.every(text=>!text.includes(token)&&!text.includes(encoded)));
  assert.ok(!JSON.stringify(byBranch).includes(token));
 }finally{await server.close();}
});
