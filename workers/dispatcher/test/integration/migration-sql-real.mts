// Local proof: Disposable PostgreSQL and two Docker volumes of their own, without active installation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dat100World} from '../../../../platform/api/test/pg/dat100-world.ts';
import {createDockerProxy} from '../../src/docker-proxy.ts';
import {createDockerClient} from '../../src/docker-client.ts';
import {createMigrationSqlRuntime} from '../../src/migration-sql.ts';
import {profileFromAdapter} from '../../src/profiles.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:120000}).trim();
test('SQLGlot: HTTP, PostgreSQL queue, Docker proxy, worker and persisted report',async()=>{
 const w=await dat100World(),stop=new AbortController(),tag='dc-migration-proof-'+randomUUID();
 const workerVolume=tag+'-worker',libsVolume=tag+'-libs';
 const profile=profileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/engines/migration-sql/adapter.json',import.meta.url),'utf8')),root);
 const volumes:string[]=[];
 const proxy=createDockerProxy({upstream:{socketPath:process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock')},profiles:[profile]});
 let runtime:ReturnType<typeof createMigrationSqlRuntime>,loop:Promise<void>|undefined;
 try{
  for(const volume of [workerVolume,libsVolume]){docker('volume','create','--label','hypercube.task=DAT-248',volume);volumes.push(volume);}
  docker('run','--rm','--mount','type=bind,src='+root+',dst=/repo,readonly','--mount','type=volume,src='+libsVolume+',dst=/proof/libs','--mount','type=volume,src='+workerVolume+',dst=/proof/worker',profile.image,
   'sh','-ec','cp /repo/workers/python/migration_sql.py /proof/worker/; python -I /repo/adapters/engines/duckdb/install_libs.py /repo/adapters/runtimes/python-3.12-migration/requirements.lock /proof/libs --expect '+profile.libs!.treeDigest);
  profile.workerDir=workerVolume;profile.libs!.dir=libsVolume;
  const endpoint=await proxy.listen({host:'127.0.0.1',port:0});
  const client=createDockerClient(endpoint);await client.ping();
  runtime=createMigrationSqlRuntime({db:w.app,systemUrl:w.db.systemUrl,worker:tag,client,profiles:[profile],reserve:async()=>true,release:()=>{}});
  assert.ok(runtime);assert.ok(await runtime.recover(stop.signal));
  const made=await w.call('POST','/v1/migration-projects',{name:'SQLGlot real',parentId:w.home,sourceDialect:'T-SQL',targetFramework:'Notebooks'});
  assert.equal(made.statusCode,201,made.body);
  const path='/v1/migration-projects/'+made.json().id;
  const headers={'if-match':'"1"'};
  const urls=[];
  for(const [name,sql] of [['valid.sql','SELECT TOP 5 id FROM dbo.orders'],['invalid.sql','SELECT (']]){
   const source=await w.call('POST',path+'/sources',{name,sql},'ana',headers);
   assert.equal(source.statusCode,201,source.body);
   const job=await w.call('POST',path+'/analyses',{sourceId:source.json().id,convert:true},'ana',headers);
   assert.equal(job.statusCode,202,job.body);
   urls.push(path+'/analyses/'+job.json().id);
  }
  loop=runtime.run(stop.signal);
  for(const [index,url] of urls.entries()){
   let final;
   for(let n=0;n<60;n++){
    const answer=await w.call('GET',url);assert.equal(answer.statusCode,200,answer.body);
    final=answer.json();
    if(!['queued','running'].includes(final.state))break;
    await new Promise(resolve=>setTimeout(resolve,500));
   }
   assert.equal(final?.state,'succeeded',JSON.stringify(final));
   if(index===0){assert.match(final.result.sql,/LIMIT 5/);assert.match(final.result.notebook,/^-- Datacube notebook source\n/);}
   else{assert.equal(final.result.issues[0].code,'parse_error');assert.equal(final.result.sql,null);}
  }
  assert.equal(proxy.stats.denied,0);
 }finally{
  stop.abort();await loop;await runtime?.close();
  await proxy.close();await w.close();
  for(const volume of volumes)docker('volume','rm',volume);
 }
});
