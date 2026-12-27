import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import type {Database,TenantSession} from '../../../../platform/db/src/index.ts';
import type {Claim} from '../../../../platform/runs/src/worker.ts';
import type {DockerClient,Attached} from '../../src/docker-client.ts';
import {createComputeProcesses} from '../../src/compute-processes.ts';
import {loadProfiles} from '../../src/profiles.ts';
test('queued cold runtime reclaims only idle warm capacity and prevents reserve recreation',async()=>{
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'});
 const warm=profiles.find(p=>p.engineId==='python-sandbox')!,cold=profiles.find(p=>p.engineId==='node-22')!;
 const base={workspace_id:'ws',state:'ready',deleted_at:null,min_processes:0,max_concurrent_runs:1,demand:0};
 const sql={...base,pool_id:'sql',engine_id:warm.engineId,runtime_digest:warm.digest,budget:{memoryBytes:512*1024**2},min_processes:1};
 const fn={...base,pool_id:'function',engine_id:cold.engineId,runtime_digest:cold.digest,budget:{memoryBytes:256*1024**2}};
 const session={tenantId:'tenant',subject:'worker',async query(queryText:string){if(queryText.includes('FROM fundacao.compute_pools p'))return {rows:[sql,fn],rowCount:2};if(queryText.includes('INSERT INTO fundacao.audit'))return {rows:[{audit_id:randomUUID(),occurred_at:new Date()}],rowCount:1};return {rows:[],rowCount:1};}} as unknown as TenantSession;
 const db={withTenant:async(_id:string,fn:(s:TenantSession)=>Promise<unknown>)=>fn(session)} as unknown as Database;
 let handler:(kind:'stdout'|'stderr',data:Buffer)=>void=()=>{};
 let finish=()=>{};const closed=new Promise<void>(resolve=>{finish=resolve;});
 const stream:Attached={closed,onData:fn=>{handler=fn;},destroy:()=>finish(),send(data){const job=JSON.parse(data.subarray(data.indexOf(10)+1).toString());handler('stderr',Buffer.from('DATACUBE_READY '+JSON.stringify({v:1,stage:'executor_initialized',memoryBytes:job.prepare.memoryBytes,threads:job.prepare.threads})+'\n'));}};
 let removed=0,created=0;
 const client={create:async()=>{created++;return randomUUID();},attach:async()=>stream,start:async()=>{},inspect:async()=>({Running:true}),remove:async()=>{removed++;},kill:async()=>{},listManaged:async()=>[]} as unknown as DockerClient;
 const manager=createComputeProcesses({db,scanner:{query:async()=>({rows:[{tenant_id:'tenant'}]})},client,profiles:[warm,cold],worker:'worker',subject:'worker',maxMemoryBytes:512*1024**2,maxProcesses:2,idleMs:300000});
 try{
  await manager.tick();assert.equal(manager.stats().memoryBytes,512*1024**2);
  fn.demand=1;await manager.tick();assert.equal(removed,1);assert.equal(manager.stats().memoryBytes,0);
  assert.ok(manager.readyPools('tenant').some(p=>p.poolId==='function'));
  await manager.tick();assert.equal(created,1,'warm reserve must not steal capacity while cold work waits');
  manager.reserveClaim('tenant',{workspaceId:'ws',poolId:'function',attempt:{id:'cold-attempt'},spec:{budget:{memoryBytes:256*1024**2}}} as Claim);
  await manager.tick();assert.equal(manager.stats().memoryBytes,256*1024**2);assert.equal(removed,1);
  manager.releaseClaim('cold-attempt');
 }finally{await manager.close();}
});
