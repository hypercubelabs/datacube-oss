// Single-use empty executable stock. Only confirmed Docker.remove returns capacity.
import { randomUUID } from 'node:crypto';
import type { Database, TenantSession } from '../../../platform/db/src/index.ts';
import {record,NO_POLICY} from '../../../platform/audit/src/index.ts';
import {systemPrincipal} from '../../../platform/runs/src/deps.ts';
import type { RuntimeProfile } from './profiles.ts';
import {DockerError} from './docker-client.ts';
import type { DockerClient, Attached } from './docker-client.ts';
import { buildCreateBody } from './docker-policy.ts';
import { frameJob } from './sandbox.ts';
import type { SandboxArgs, PreparedSandbox } from './sandbox.ts';
import type {Claim} from '../../../platform/runs/src/worker.ts';

/** The proxy refuses to create with a code in parentheses (e.g.: physical_capacity). Without it in the log, the queue is stopped. Only code, never free text. */
export function prepareFailure(error:unknown):string{
 const reason=error instanceof DockerError?/\(([a-z_]{1,64})\)$/.exec(error.message)?.[1]:undefined;
 return reason?`prepare_failed:${reason}`:'prepare_failed';
}

interface Pool {tenantId:string; workspace_id:string;pool_id:string;engine_id:string;runtime_digest:string;state:string;deleted_at:Date|null;budget:{memoryBytes:number};min_processes:number;max_concurrent_runs:number;demand:number}
interface Process {key:string;processId:string;pool:Pool;profile:RuntimeProfile;memory:number;id?:string;stream?:Attached;reservedBy?:string;since?:number;state:'creating'|'ready'|'bound'|'removing'}
export interface ProcessOptions {
 db:Database; scanner:{query(text:string):Promise<{rows:Array<{tenant_id:string}>}>};client:DockerClient;profiles:readonly RuntimeProfile[];
 worker:string;subject:string;maxMemoryBytes:number;maxProcesses:number;gate?:{check():Promise<{open:boolean}>};
 onError?:(code:string)=>void;
 /** Lack of an unsolved create before concluding, by the inventory, that Docker did not create it (standard 60 s). */
 uncertainGraceMs?:number;
 /** DAT-142: How long (ms) an empty and prepared executable remains turned on and idle after the last use of the pool (0 = shut down as soon as before). Each executable continues running a job only. */
 idleMs?:number;
 /** Clock for injection (tests). */
 now?:()=>number;
}
const keyOf=(tenant:string,workspace:string,pool:string)=>JSON.stringify([tenant,workspace,pool]);
export function createComputeProcesses(options:ProcessOptions){
 for(const n of [options.maxMemoryBytes,options.maxProcesses])if(!Number.isSafeInteger(n)||n<1)throw new RangeError('physical_capacity_invalid');
 const {db,client,worker,subject}=options,generation=randomUUID(),processes=new Map<string,Process>();
 let coldPools:Pool[]=[];
 const idleMs=Math.max(0,options.idleMs??0),clock=options.now??Date.now,lastUse=new Map<string,number>();
 const touch=(key:string)=>{lastUse.set(key,clock());};
 const coldReservations=new Map<string,number>();
 const externalReservations=new Map<string,string>();
 let serial:Promise<unknown>=Promise.resolve(),healthy=true;
 const exclusive=<T>(fn:()=>Promise<T>):Promise<T>=>{const task=serial.then(fn);serial=task.catch(()=>{});return task;};
 const tenant=<T>(p:Pool,fn:(s:TenantSession)=>Promise<T>)=>db.withTenant(p.tenantId,fn,{subject});
 const audit=(s:TenantSession,p:Process,operation:string,payload:Record<string,unknown>)=>record(s,{principal:systemPrincipal(s.tenantId,p.pool.workspace_id,subject,new Date(),'execution'),operation,resource:{kind:'compute_pool',id:p.pool.pool_id},decision:'allowed',policyVersion:NO_POLICY,requestId:'compute-process',payload:{processId:p.processId,...payload}});
 const error=(code:string)=>options.onError?.(code);
 const count=()=>processes.size+coldReservations.size;
 const memory=()=>[...processes.values()].reduce((sum,p)=>sum+p.memory,0)+[...coldReservations.values()].reduce((a,b)=>a+b,0);
 const members=(key:string)=>[...processes.values()].filter(p=>p.key===key);
 async function remove(p:Process){
  p.state='removing';
  // Even if the database fails, it destroys the executable. The reserve remains until Docker confirms.
  await tenant(p.pool,s=>s.query("UPDATE fundacao.compute_processes SET state='removing',heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3",[s.tenantId,p.pool.workspace_id,p.processId])).catch(()=>{});
  try{
   if(!p.id){
    // Create without an outcome (Slow Docker): Finds the executable by process label and destroys it; if it does not appear after the
    // deficiency, Docker did not create it and the reservation returns. Without reliable inventory, it crashes as before.
    const found=client.findManaged?await client.findManaged(worker,p.processId):undefined;
    if(found===undefined){healthy=false;error('create_uncertain');return;}
    if(found)p.id=found;
    else if(Date.now()-(p.since??0)<(options.uncertainGraceMs??60_000)){error('create_uncertain');return;}
    else{await tenant(p.pool,s=>s.query("UPDATE fundacao.compute_processes SET state='removed',heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3",[s.tenantId,p.pool.workspace_id,p.processId]));processes.delete(p.processId);return;}
   }
   await client.remove(p.id);
   p.stream?.destroy();
   await tenant(p.pool,async s=>{await s.query("UPDATE fundacao.compute_processes SET state='removed',heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3",[s.tenantId,p.pool.workspace_id,p.processId]);await audit(s,p,'compute.process.removed',{containerId:p.id});});
   processes.delete(p.processId);
  }catch{error('remove_pending');}
 }
 async function create(pool:Pool,profile:RuntimeProfile,bytes:number,coldAttempt?:string):Promise<Process>{
  if(!healthy||(!profile.prepare&&!coldAttempt)||count()>=options.maxProcesses||memory()+bytes>options.maxMemoryBytes)throw new Error('physical_capacity');
  const processId=randomUUID(),p:Process={key:keyOf(pool.tenantId,pool.workspace_id,pool.pool_id),processId,pool,profile,memory:bytes,since:Date.now(),state:'creating'};
  // Reserve before create. Never expires for time or disconnection.
  processes.set(processId,p);
  try{
   await tenant(pool,async s=>{
    // The management uses the same lock on the line. After the reservation, the exchange sees the process creating.
    const eligible=await s.query(`SELECT 1 FROM fundacao.compute_pools p JOIN fundacao.engines e USING(tenant_id,workspace_id,engine_id)
     WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.pool_id=$3 AND p.deleted_at IS NULL
       AND p.state IN ('starting','ready') AND p.engine_id=$4 AND e.state='enabled'
       AND e.capabilities->>'runtimeDigest'=$5 AND (p.budget->>'memoryBytes')::bigint=$6
     FOR UPDATE OF p`,[s.tenantId,pool.workspace_id,pool.pool_id,profile.engineId,profile.digest,pool.budget.memoryBytes]);
    if(!eligible.rowCount)throw new Error('pool_changed');
    await s.query(`INSERT INTO fundacao.compute_processes(tenant_id,workspace_id,process_id,pool_id,worker_id,generation,fingerprint,memory_bytes,state)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,'creating')`,[s.tenantId,pool.workspace_id,processId,pool.pool_id,worker,generation,profile.prepare?.fingerprint??profile.digest,bytes]);
    await audit(s,p,'compute.process.reserve',{memoryBytes:bytes,generation});
   });
  }catch(e){processes.delete(processId);throw e;}
  try{
   p.id=await client.create(buildCreateBody(profile,{memoryBytes:bytes,worker,...(profile.prepare?{process:true}:{})},coldAttempt??processId),`dc-${processId}`);
   await tenant(pool,s=>s.query('UPDATE fundacao.compute_processes SET container_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3',[s.tenantId,pool.workspace_id,processId,p.id]));
   p.stream=await client.attach(p.id);
   if(!profile.prepare){await client.start(p.id);p.state='ready';return p;}
   const threads=Math.max(1,Math.floor(profile.sandbox.nanoCpus/1e9));
   let text='',done=false,timer:ReturnType<typeof setTimeout>|undefined;
   const ready=new Promise<void>((resolve,reject)=>{
    timer=setTimeout(()=>reject(new Error('prepare_timeout')),30000);
    p.stream!.closed.then(()=>{if(!done)reject(new Error('prepare_closed'));});
    p.stream!.onData((kind,chunk)=>{
     if(done)return;
     if(kind!=='stderr'){reject(new Error('prepare_output'));return;}
     text+=chunk.toString('utf8');
     if(text.length>1024){reject(new Error('prepare_output'));return;}
     if(!text.includes('\n'))return;
     try{
      if(!text.startsWith('DATACUBE_READY ')||text.indexOf('\n')!==text.length-1)throw new Error('prepare_output');
      const value=JSON.parse(text.slice(15));
      const expected={v:1,stage:profile.dialect==='duckdb'?'engine_initialized':'executor_initialized',memoryBytes:bytes,threads};
      if(Object.keys(value).length!==4||Object.entries(expected).some(([k,v])=>value[k]!==v))throw new Error('prepare_profile');
      done=true;resolve();
     }catch(e){reject(e);}
    });
   });
   // Install the handle before start; readinss cannot come from user code.
   void ready.catch(()=>{});
   try{
    await client.start(p.id);
    p.stream.send(frameJob(JSON.stringify({v:1,prepare:{protocol:profile.prepare.protocol,memoryBytes:bytes,threads}})));
    await ready;
   }finally{if(timer)clearTimeout(timer);}
   p.stream.onData(()=>{});
   if(!(await client.inspect(p.id)).Running)throw new Error('prepare_dead');
   await tenant(pool,s=>s.query("UPDATE fundacao.compute_processes SET state='ready',heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3",[s.tenantId,pool.workspace_id,processId]));
   if(!healthy)throw new Error('host_lost');
   p.state='ready';return p;
  }catch(e){
   if(!p.id&&e instanceof DockerError&&e.status>=400&&e.status<500){
    await tenant(pool,s=>s.query("UPDATE fundacao.compute_processes SET state='removed' WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3",[s.tenantId,pool.workspace_id,processId]));processes.delete(processId);
   }else await remove(p);
   throw e;
  }
 }
 async function pools():Promise<Pool[]>{
  const found=await options.scanner.query('SELECT tenant_id FROM fundacao.compute_process_tenants()');
  const result:Pool[]=[];
  for(const {tenant_id} of found.rows){
   const rows=await db.withTenant(tenant_id,s=>s.query<Omit<Pool,'tenantId'>>(`SELECT p.workspace_id,p.pool_id,p.engine_id,e.capabilities->>'runtimeDigest' runtime_digest,p.state,p.deleted_at,p.budget,p.min_processes,p.max_concurrent_runs,
    (SELECT count(*)::int FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id AND r.state IN ('accepted','queued','preparing','running','committing','cancel_requested')) demand
    FROM fundacao.compute_pools p JOIN fundacao.engines e USING(tenant_id,workspace_id,engine_id) WHERE e.state='enabled' ORDER BY p.created_at,p.pool_id`),{subject});
   result.push(...rows.rows.map(p=>({...p,tenantId:tenant_id})));
  }return result;
 }
 async function tick(){return exclusive(async()=>{
  if(options.gate&&!(await options.gate.check()).open){for(const p of processes.values())if(p.state!=='bound')await remove(p);return;}
  const rows=await pools(),byKey=new Map(rows.map(p=>[keyOf(p.tenantId,p.workspace_id,p.pool_id),p]));
  coldPools=rows.filter(p=>p.state==='ready'&&!p.deleted_at&&options.profiles.some(profile=>profile.engineId===p.engine_id&&profile.digest===p.runtime_digest&&!profile.prepare));
  for(const p of [...processes.values()]){
   const pool=byKey.get(p.key);
   if(p.state==='removing'){await remove(p);continue;}
   if(p.state==='bound'||p.reservedBy){
    if(!p.id||!(await client.inspect(p.id)).Running)continue;
    await tenant(p.pool,s=>s.query('UPDATE fundacao.compute_processes SET heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3',[s.tenantId,p.pool.workspace_id,p.processId]));continue;
   }
   if(!pool||pool.deleted_at||!['ready','starting'].includes(pool.state)||p.memory!==pool.budget.memoryBytes||
      p.profile.engineId!==pool.engine_id||p.profile.digest!==pool.runtime_digest){await remove(p);continue;}
   if(!(await client.inspect(p.id!)).Running){await remove(p);continue;}
   await tenant(p.pool,s=>s.query('UPDATE fundacao.compute_processes SET heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND process_id=$3',[s.tenantId,p.pool.workspace_id,p.processId]));
  }
  const coldWaiting=coldPools.some(pool=>pool.demand>0);
  for(const pool of rows){
   const profile=options.profiles.find(p=>p.engineId===pool.engine_id&&p.digest===pool.runtime_digest&&p.prepare);
   if(!profile)continue;
   const key=keyOf(pool.tenantId,pool.workspace_id,pool.pool_id),list=members(key);
   // DAT-142: with recent demand, keeps an empty backup executable (the next job finds it ready); without use by idleMs, the reserve exits.
   if(pool.demand>0||list.some(p=>p.state==='bound'||p.reservedBy))touch(key);
   const warm=idleMs>0&&clock()-(lastUse.get(key)??-Infinity)<idleMs?1:0;
   if(warm===0)lastUse.delete(key);
   const desired=pool.deleted_at||!['ready','starting'].includes(pool.state)?0:Math.min(pool.max_concurrent_runs,Math.max(pool.min_processes,pool.demand+warm));
   for(const p of list.filter(p=>p.state==='ready'&&!p.reservedBy).slice(Math.max(0,desired-list.filter(p=>p.state!=='ready'||p.reservedBy).length)))await remove(p);
   // There is no place to meet real demand: idle reserves of OUTROS pools without demand come out first.
   while(members(key).length<Math.min(desired,pool.demand)&&(count()>=options.maxProcesses||memory()+pool.budget.memoryBytes>options.maxMemoryBytes)){
    const idle=[...processes.values()].find(o=>o.key!==key&&o.state==='ready'&&!o.reservedBy&&!(byKey.get(o.key)?.demand));
    if(!idle)break;
    const before=processes.size;await remove(idle);if(processes.size===before)break;
   }
   while(!(coldWaiting&&pool.demand===0)&&members(key).length<desired&&count()<options.maxProcesses&&memory()+pool.budget.memoryBytes<=options.maxMemoryBytes){
    try{await create(pool,profile,pool.budget.memoryBytes);}catch(e){error(prepareFailure(e));break;}
   }
   const observed=members(key).some(p=>(p.state==='ready'||p.state==='bound')&&p.profile.prepare?.fingerprint===profile.prepare?.fingerprint);
   await tenant(pool,s=>s.query(`UPDATE fundacao.compute_pools p SET runtime_required=true,
    state=CASE WHEN p.state IN ('starting','ready') THEN CASE WHEN $4 THEN 'ready' ELSE 'starting' END ELSE p.state END,
    revision=p.revision+CASE WHEN NOT p.runtime_required OR (p.state='starting' AND $4) OR (p.state='ready' AND NOT $4) THEN 1 ELSE 0 END
    FROM fundacao.engines e WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.pool_id=$3 AND p.deleted_at IS NULL
      AND p.engine_id=$5 AND e.tenant_id=p.tenant_id AND e.workspace_id=p.workspace_id AND e.engine_id=p.engine_id
      AND e.state='enabled' AND e.capabilities->>'runtimeDigest'=$6`,
    [s.tenantId,pool.workspace_id,pool.pool_id,observed||pool.min_processes===0&&pool.demand===0,profile.engineId,profile.digest]));
  }
  // Functions in non-preparable runtimes also need capacity: an idle warm SQL reserve must not starve them.
  for(const pool of coldPools.filter(pool=>pool.demand>0)){
   while(count()>=options.maxProcesses||memory()+pool.budget.memoryBytes>options.maxMemoryBytes){
    const idle=[...processes.values()].find(p=>p.state==='ready'&&!p.reservedBy&&!(byKey.get(p.key)?.demand));
    if(!idle)break;
    const before=processes.size;await remove(idle);if(processes.size===before)break;
   }
  }
 });}
 async function take(args:SandboxArgs):Promise<PreparedSandbox>{return exclusive(async()=>{
  if(!healthy||!args.pool||args.signal?.aborted)throw new Error('prepare_unavailable');
  const scope=args.pool,key=keyOf(scope.tenantId,scope.workspaceId,scope.poolId);
  if(!args.attempt.startsWith('external:'))coldReservations.delete(args.attempt);
  let p=members(key).find(p=>p.state==='ready'&&(!p.reservedBy||p.reservedBy===args.attempt)&&p.memory===args.memoryBytes&&p.profile.prepare?.fingerprint===args.profile.prepare?.fingerprint);
  if(!p){
   for(const old of members(key).filter(p=>p.state==='ready'&&(!p.reservedBy||p.reservedBy===args.attempt)))await remove(old);
   const pool=(await pools()).find(p=>keyOf(p.tenantId,p.workspace_id,p.pool_id)===key);
   if(!pool||pool.deleted_at||pool.state!=='ready'||members(key).length>=pool.max_concurrent_runs)throw new Error('pool_unavailable');
   p=await create(pool,args.profile,args.memoryBytes,args.profile.prepare?undefined:args.attempt);
  }
  const selected=p;
  try{
   if(!healthy||args.signal?.aborted||!(await client.inspect(p.id!)).Running)throw new Error('executor_lost');
   if(!healthy)throw new Error('host_lost');
   const bound=await tenant(p.pool,async s=>{const result=await s.query(`UPDATE fundacao.compute_processes x SET state='bound',run_id=$4,attempt_id=$5,fencing_token=$6,heartbeat_at=clock_timestamp()
    WHERE x.tenant_id=$1 AND x.workspace_id=$2 AND x.process_id=$3 AND x.state IN ('ready','creating') AND x.generation=$7
    AND EXISTS(SELECT 1 FROM fundacao.run_attempts a JOIN fundacao.runs r USING(tenant_id,workspace_id,run_id)
     WHERE a.tenant_id=$1 AND a.workspace_id=$2 AND a.run_id=$4 AND a.attempt_id=$5 AND a.fencing_token=$6 AND r.fencing_counter=$6
       AND r.pool_id=$8 AND a.worker_id=$9 AND a.claimed_by=$10 AND a.state IN ('preparing','running') AND a.expires_at>clock_timestamp() AND a.deadline_at>clock_timestamp()) RETURNING process_id`,[s.tenantId,p.pool.workspace_id,p.processId,scope.runId,args.attempt,scope.fencingToken,generation,scope.poolId,worker,subject]);
    if(result.rowCount===1)await audit(s,selected,'compute.process.bind',{containerId:selected.id,runId:scope.runId,attemptId:args.attempt,fencingToken:scope.fencingToken});return result;});
   if(bound.rowCount!==1||args.signal?.aborted||!healthy)throw new Error('fence_stale');
   p.state='bound';
   return {id:p.id!,stream:p.stream!,active:()=>healthy&&selected.state==='bound',remove:()=>exclusive(()=>remove(selected))};
  }catch(e){await remove(selected);throw e;}
 });}
 async function recover(){return exclusive(async()=>{
  // Called under host lock before admitting work. Never adopts old executor.
  for(const id of await client.listManaged(worker))await client.remove(id);
  for(const {tenant_id} of (await options.scanner.query('SELECT tenant_id FROM fundacao.compute_process_tenants()')).rows)await db.withTenant(tenant_id,s=>s.query("UPDATE fundacao.compute_processes SET state='removed',heartbeat_at=clock_timestamp() WHERE tenant_id=$1 AND worker_id=$2 AND state<>'removed'",[s.tenantId,worker]),{subject});
 });}
 return {tick,take,recover,
  reserveExternal:(id:string,bytes:number)=>exclusive(async()=>{
   if(!/^(media|semantic|migration)-[A-Za-z0-9-]{1,64}$/.test(id)||!Number.isInteger(bytes)||bytes<1||bytes>512*1024**2)throw new RangeError('external_reservation_invalid');
   if(!healthy||externalReservations.has(id)||bytes>options.maxMemoryBytes)return false;
   while(count()>=options.maxProcesses||memory()+bytes>options.maxMemoryBytes){
    const idle=[...processes.values()].find(p=>p.state==='ready'&&!p.reservedBy);
    if(!idle)return false;
    const before=processes.size;await remove(idle);if(processes.size===before||!healthy)return false;
   }
   const key=`external:${id}`;externalReservations.set(id,key);coldReservations.set(key,bytes);return true;
  }),
  releaseExternal:(id:string)=>{const key=externalReservations.get(id);if(key){externalReservations.delete(id);coldReservations.delete(key);}},
  readyPools:(tenantId:string)=>healthy?[...new Map([...processes.values()].filter(p=>p.pool.tenantId===tenantId&&p.state==='ready'&&!p.reservedBy).map(p=>[p.key,{workspaceId:p.pool.workspace_id,poolId:p.pool.pool_id}] as const).concat(coldPools.filter(p=>p.tenantId===tenantId&&count()<options.maxProcesses&&memory()+p.budget.memoryBytes<=options.maxMemoryBytes).map(p=>[keyOf(p.tenantId,p.workspace_id,p.pool_id),{workspaceId:p.workspace_id,poolId:p.pool_id}] as const))).values()]:[],
  reserveClaim:(tenantId:string,claim:Claim)=>{
   if(claim.attempt.id.startsWith('external:'))throw new Error('physical_capacity_invalid');
   const p=members(keyOf(tenantId,claim.workspaceId,claim.poolId!)).find(p=>p.state==='ready'&&!p.reservedBy);
   if(p)p.reservedBy=claim.attempt.id;else coldReservations.set(claim.attempt.id,claim.spec.budget.memoryBytes);
  },
  releaseClaim:(attempt:string)=>{if(!attempt.startsWith('external:'))coldReservations.delete(attempt);for(const p of processes.values())if(p.reservedBy===attempt)delete p.reservedBy;},
  invalidate:()=>{healthy=false;for(const p of processes.values()){p.stream?.destroy();if(p.id)void client.kill(p.id).catch(()=>{});}},
  async close(){await exclusive(async()=>{for(const p of [...processes.values()])await remove(p);});},stats:()=>({processes:count(),memoryBytes:memory(),healthy})};
}

