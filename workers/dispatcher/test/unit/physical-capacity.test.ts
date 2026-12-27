import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import {createDockerClient} from '../../src/docker-client.ts';
import {appsWorkerOf,buildAppCreateBody,buildCreateBody,workerIdFrom} from '../../src/docker-policy.ts';
import {DockerError} from '../../src/docker-client.ts';
import {prepareFailure} from '../../src/compute-processes.ts';
import {loadProfiles} from '../../src/profiles.ts';
import {startFakeDocker} from '../fake-docker.ts';
import http from 'node:http';
import {mkdtempSync,existsSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('proxy aggregates physical reserves between dispatchers and ocioso/parado account until removal',async()=>{
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'}),profile=profiles.find(p=>p.engineId==='python-sandbox')!;
 const docker=await startFakeDocker(()=>({hang:true})),proxy=createDockerProxy({upstream:docker.endpoint,profiles,maxMemoryBytes:256*1024**2,maxContainers:2});
 try{
  const endpoint=await proxy.listen({host:'127.0.0.1',port:0}),a=createDockerClient(endpoint),b=createDockerClient(endpoint);
  const body=(worker:string,process:string)=>buildCreateBody(profile,{memoryBytes:128*1024**2,worker,process:true},process);
  const ids=await Promise.all([a.create(body('a','p1'),'dc-p1'),b.create(body('b','p2'),'dc-p2')]);
  await assert.rejects(a.create(body('a','p3'),'dc-p3'),/physical_capacity/);
  await a.remove(ids[0]!);await b.create(body('b','p4'),'dc-p4');
  assert.equal([...docker.containers.values()].filter(c=>!c.removed).length,2);
  assert.throws(()=>createDockerProxy({upstream:docker.endpoint,profiles,maxMemoryBytes:NaN}),/physical_capacity_invalid/);
 }finally{await proxy.close();await docker.close();}
});
test('latch ante create and restart preserves uncertain creation refusal',async()=>{
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'}),profile=profiles.find(p=>p.engineId==='python-sandbox')!;
 const folder=mkdtempSync(join(tmpdir(),'dat101-proxy-')),uncertainFile=join(folder,'pending');let sent!:()=>void;const sending=new Promise<void>(resolve=>{sent=resolve;});
 const upstream=http.createServer((req,res)=>{if(req.url?.startsWith('/containers/json')){res.writeHead(200,{'content-type':'application/json'});res.end('[]');}else if(req.url?.startsWith('/containers/create')){assert.equal(existsSync(uncertainFile),true,'Durable reserve before playing Docker');sent();}});
 await new Promise<void>(resolve=>upstream.listen(0,'127.0.0.1',resolve));const address=upstream.address() as {port:number};
 const options={upstream:{host:'127.0.0.1',port:address.port},profiles,maxMemoryBytes:256*1024**2,maxContainers:2,uncertainFile};
 const first=createDockerProxy(options),body=buildCreateBody(profile,{memoryBytes:128*1024**2,worker:'a',process:true},'pending');let second:ReturnType<typeof createDockerProxy>|undefined;
 try{
  const client=createDockerClient(await first.listen({host:'127.0.0.1',port:0}));const creating=client.create(body,'dc-pending');void creating.catch(()=>{});
  await sending;await first.close();await assert.rejects(creating);assert.equal(existsSync(uncertainFile),true);
  second=createDockerProxy(options);const restarted=createDockerClient(await second.listen({host:'127.0.0.1',port:0}));await assert.rejects(restarted.create(body,'dc-again'),/inventory_uncertain/);
 }finally{await second?.close();await first.close();upstream.closeAllConnections();await new Promise<void>(resolve=>upstream.close(()=>resolve()));rmSync(folder,{recursive:true,force:true});}
});
test('uncertain create latch is solved by inventory after shortage; orphaned executable is found by label',async()=>{
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'}),profile=profiles.find(p=>p.engineId==='python-sandbox')!;
 const folder=mkdtempSync(join(tmpdir(),'dat101-grace-')),uncertainFile=join(folder,'pending');writeFileSync(uncertainFile,'create_pending\n');
 const docker=await startFakeDocker(()=>({hang:true})),options={upstream:docker.endpoint,profiles,maxMemoryBytes:256*1024**2,maxContainers:2,uncertainFile};
 const body=buildCreateBody(profile,{memoryBytes:128*1024**2,worker:'a',process:true},'orphan');
 const strict=createDockerProxy({...options,uncertainGraceMs:3_600_000}),relaxed=createDockerProxy({...options,uncertainGraceMs:0});
 try{
  await assert.rejects(createDockerClient(await strict.listen({host:'127.0.0.1',port:0})).create(body,'dc-orphan'),/inventory_uncertain/,'dentro da carência recusa');
  const client=createDockerClient(await relaxed.listen({host:'127.0.0.1',port:0}));
  const id=await client.create(body,'dc-orphan');assert.equal(existsSync(uncertainFile),false,'Read inventory solves latch');
  assert.equal(await client.findManaged!('a','orphan'),id);assert.equal(await client.findManaged!('a','other'),null);
 }finally{await strict.close();await relaxed.close();await docker.close();rmSync(folder,{recursive:true,force:true});}
});
test('DAT-340: copy restored on the same machine does not take the turn of the main installation, nor is it touched by it',async()=>{
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'}),profile=profiles.find(p=>p.engineId==='python-sandbox')!;
 const app={runtime:'python',image:'python@sha256:'+'a'.repeat(64),command:['python'],user:'65534:65534',workerDir:'/w',mountPoint:'/opt/worker',libs:null,sandbox:{pidsLimit:64,nofile:64,tmpfsBytes:1024**2}} as never,limits={memoryBytes:128*1024**2,nanoCpus:1e9} as never;
 const docker=await startFakeDocker(()=>({hang:true}));
 const make=(worker:string)=>createDockerProxy({upstream:docker.endpoint,profiles,worker,maxMemoryBytes:256*1024**2,maxContainers:2,apps:{profiles:[app],limits,maxRunning:1}});
 const main=make('main-compact'),copy=make('copy-compact');
 try{
  const a=createDockerClient(await main.listen({host:'127.0.0.1',port:0})),b=createDockerClient(await copy.listen({host:'127.0.0.1',port:0}));
  const body=(worker:string,process:string)=>buildCreateBody(profile,{memoryBytes:128*1024**2,worker,process:true},process);
  const theirs=[await b.create(body('copy-compact','c1'),'dc-c1'),await b.create(body('copy-compact','c2'),'dc-c2')];
  await b.create(buildAppCreateBody(app,limits,appsWorkerOf('copy-compact'),'a'.repeat(32)+'.'+'b'.repeat(32)),'dc-app-c');
  // The copy is full; the main one still has its two places and its app.
  const mine=[await a.create(body('main-compact','m1'),'dc-m1'),await a.create(body('main-compact','m2'),'dc-m2')];
  await a.create(buildAppCreateBody(app,limits,appsWorkerOf('main-compact'),'a'.repeat(32)+'.'+'b'.repeat(32)),'dc-app-m');
  await assert.rejects(a.create(body('main-compact','m3'),'dc-m3'),/physical_capacity/,'os próprios, mesmo parados, contam');
  await assert.rejects(a.create(buildAppCreateBody(app,limits,appsWorkerOf('main-compact'),'a'.repeat(32)+'.'+'c'.repeat(32)),'dc-app-m2'),/app_capacity/);
  await assert.rejects(a.create(body('copy-compact','m4'),'dc-m4'),/worker_not_allowed/,'rótulo alheio não escapa da conta');
  await assert.rejects(a.create(body(appsWorkerOf('main-compact'),'m5'),'dc-m5'),/worker_not_allowed/,'executor não usa o rótulo dos apps');
  await assert.rejects(a.remove(theirs[0]!),/403/);await assert.rejects(a.listManaged('copy-compact'),/403/);
  await a.remove(mine[0]!);await a.create(body('main-compact','m6'),'dc-m6');
 }finally{await main.close();await copy.close();await docker.close();}
});
test('DAT-340: the reason for the proxy refusal reaches the log, without free text',()=>{
 assert.equal(prepareFailure(new DockerError('create: HTTP 409 (physical_capacity)',409)),'prepare_failed:physical_capacity');
 assert.equal(prepareFailure(new DockerError('create: HTTP 500 (No such image: x)',500)),'prepare_failed');
 assert.equal(prepareFailure(new Error('secret (abc)')),'prepare_failed');
 assert.equal(workerIdFrom('meu projeto-compact'),'meu-projeto-compact');
});
