import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import type {Database,TenantSession} from '../../../../platform/db/src/index.ts';
import type {Claim} from '../../../../platform/runs/src/worker.ts';
import type {DockerClient,Attached} from '../../src/docker-client.ts';
import {createComputeProcesses} from '../../src/compute-processes.ts';
import {loadProfiles} from '../../src/profiles.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
test('external reserve removes idle, respects lims and shares physical budget',async()=>{
 const profile=loadProfiles(root,{libs:'trust'}).find(p=>p.engineId==='python-sandbox')!;
 const pool={workspace_id:'ws',pool_id:'pool',engine_id:profile.engineId,runtime_digest:profile.digest,state:'ready',deleted_at:null,budget:{memoryBytes:256*1024**2},min_processes:1,max_concurrent_runs:1,demand:0};
 const session={tenantId:'tenant',subject:'worker',async query(sql:string){
  if(sql.includes('FROM fundacao.compute_pools p'))return {rows:[pool],rowCount:1};
  if(sql.includes('INSERT INTO fundacao.audit'))return {rows:[{audit_id:randomUUID(),occurred_at:new Date()}],rowCount:1};
  return {rows:[],rowCount:1};
 }} as unknown as TenantSession;
 const db={withTenant:async(_tenant:string,fn:(s:TenantSession)=>Promise<unknown>)=>fn(session)} as unknown as Database;
 const scanner={query:async()=>({rows:[{tenant_id:'tenant'}]})};
 let removed=0,denyRemoval=false,handler:(kind:'stdout'|'stderr',data:Buffer)=>void=()=>{};
 let finish=()=>{};const closed=new Promise<void>(resolve=>{finish=resolve;});
 const stream:Attached={closed,onData:fn=>{handler=fn;},destroy:()=>finish(),send(data){const job=JSON.parse(data.subarray(data.indexOf(10)+1).toString());handler('stderr',Buffer.from('DATACUBE_READY '+JSON.stringify({v:1,stage:'executor_initialized',memoryBytes:job.prepare.memoryBytes,threads:job.prepare.threads})+'\n'));}};
 const client={create:async()=>randomUUID(),attach:async()=>stream,start:async()=>{},inspect:async()=>({Running:true}),remove:async()=>{if(denyRemoval)throw Error('unavailable');removed++;},kill:async()=>{},listManaged:async()=>[]} as unknown as DockerClient;
 const manager=createComputeProcesses({db,scanner,client,profiles:[profile],worker:'worker',subject:'worker',maxMemoryBytes:512*1024**2,maxProcesses:2});
 try{
  await manager.tick();assert.equal(manager.stats().memoryBytes,256*1024**2);
  manager.reserveClaim('tenant',{workspaceId:'ws',poolId:'pool',attempt:{id:'attempt-1'},spec:{budget:{memoryBytes:256*1024**2}}} as Claim);
  assert.equal(await manager.reserveExternal('media-active',512*1024**2),false);assert.equal(removed,0);
  manager.releaseClaim('attempt-1');denyRemoval=true;
  assert.equal(await manager.reserveExternal('media-failed-remove',512*1024**2),false);assert.equal(manager.stats().memoryBytes,256*1024**2);
  denyRemoval=false;await manager.tick();await manager.tick();
  assert.equal(await manager.reserveExternal('media-job',512*1024**2),true);
  assert.equal(manager.stats().memoryBytes,512*1024**2);assert.equal(manager.stats().processes,1);
  await manager.tick();assert.equal(manager.stats().memoryBytes,512*1024**2,'tick cannot create while media owns capacity');
  manager.releaseExternal('media-other');assert.equal(manager.stats().memoryBytes,512*1024**2);
  manager.releaseClaim('external:media-job');assert.equal(manager.stats().memoryBytes,512*1024**2);
  manager.releaseExternal('media-job');assert.equal(manager.stats().memoryBytes,0);
  await assert.rejects(manager.reserveExternal('bad',512*1024**2),/invalid/);
  // The semantic search reserved 'semantic-<uid>' and was refused here, stopping the worker in silence.
  assert.equal(await manager.reserveExternal('semantic-'+randomUUID(),512*1024**2),true);
 }finally{denyRemoval=false;await manager.close();}
});
