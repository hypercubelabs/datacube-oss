import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { A,buildWorld } from '../../../../platform/runs/test/pg/world.ts';
import { createComputeProcesses } from '../../src/compute-processes.ts';
import { createComputeProcessScanner } from '../../../../platform/runs/src/compute-host.ts';
import { loadProfiles } from '../../src/profiles.ts';
import { DockerError } from '../../src/docker-client.ts';
import type { Attached,DockerClient } from '../../src/docker-client.ts';
// Slow Docker: Create bursts time but the container exists (or not). Stock unlocks itself without restarting the dispatcher.
test('create without outcome: orphan found by label is destroyed; absent releases the reserve after lack',async()=>{
 const w=await buildWorld({clock:{current:new Date()}}),scanner=createComputeProcessScanner(w.testDb.systemUrl);
 const profiles=loadProfiles(fileURLToPath(new URL('../../../../',import.meta.url)),{libs:'trust'});
 const containers=new Map<string,{process:string;running:boolean;removed:boolean;handler:(kind:'stdout'|'stderr',chunk:Buffer)=>void;close:()=>void}>();
 let number=0,mode:'orphan'|'absent'|'ok'='orphan';
 const client:DockerClient={ping:async()=>{},
  create:async body=>{const id=(++number).toString(16).padStart(64,'b'),process=(body as any).Labels['datacube.process'];
   if(mode==='absent')throw new DockerError('docker_timeout',504);
   containers.set(id,{process,running:false,removed:false,handler:()=>{},close:()=>{}});if(mode==='orphan')throw new DockerError('docker_timeout',504);return id;},
  attach:async id=>{const c=containers.get(id)!;const closed=new Promise<void>(resolve=>{c.close=resolve;});return {closed,onData:handler=>{c.handler=handler;},destroy:()=>c.close(),send:data=>{
   const document=JSON.parse(data.subarray(data.indexOf(10)+1).toString());
   c.handler('stderr',Buffer.from('DATACUBE_READY '+JSON.stringify({v:1,stage:'executor_initialized',memoryBytes:document.prepare.memoryBytes,threads:document.prepare.threads})+'\n'));
  }} satisfies Attached;},
  start:async id=>{containers.get(id)!.running=true;},wait:async()=>0,kill:async()=>{},inspect:async id=>({Running:containers.get(id)!.running,OOMKilled:false,ExitCode:0,Error:''}),
  remove:async id=>{const c=containers.get(id)!;c.running=false;c.removed=true;c.close();},
  listManaged:async()=>[...containers].filter(([,c])=>!c.removed).map(([id])=>id),
  findManaged:async(_worker,process)=>[...containers].find(([,c])=>!c.removed&&c.process===process)?.[0]??null};
 let grace=3_600_000;
 const manager=createComputeProcesses({db:w.app,scanner,client,profiles,worker:'worker-1',subject:'svc-dispatcher',maxMemoryBytes:256*1024**2,maxProcesses:2,get uncertainGraceMs(){return grace;}});
 try{
  await w.testDb.admin.query("UPDATE fundacao.compute_pools SET budget=jsonb_set(budget,'{memoryBytes}','134217728'),min_processes=CASE WHEN tenant_id=$1 THEN 1 ELSE 0 END",[A]);
  await manager.recover();
  await manager.tick();
  assert.equal([...containers.values()].filter(c=>!c.removed).length,0,'orphan of the cut create is destroyed');
  assert.equal(manager.stats().healthy,true,'does not lock stock');assert.equal(manager.stats().processes,0);
  mode='absent';await manager.tick();assert.equal(manager.stats().processes,1,'without container, the reservation stays during the deficiency');
  grace=0;mode='ok';await manager.tick();await manager.tick();
  assert.equal(manager.stats().processes,1);assert.equal(manager.stats().healthy,true);
  assert.equal([...containers.values()].filter(c=>c.running).length,1,'Next match creates the executable');
  const ledger=await w.testDb.admin.query("SELECT state,count(*)::int n FROM fundacao.compute_processes GROUP BY state ORDER BY state");
  assert.deepEqual(ledger.rows,[{state:'ready',n:1},{state:'removed',n:2}]);
 }finally{await manager.close();await w.close();}
});
