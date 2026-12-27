import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {stripVTControlCharacters} from 'node:util';
import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {channelKeyFrom,readLine,verifyChannel} from '../../../platform/apps/src/hosted-channel.ts';
import type {ChannelEndpoint,ChannelInfo} from '../../../platform/apps/src/hosted-channel.ts';
import {HostedSecretEnvironmentInvalid,type HostedAppEnvironment,type HostedSecretVersion} from '../../../platform/apps/src/hosted-resources.ts';
import type {Database} from '../../../platform/db/src/index.ts';
import type {AppProfile} from './app-profiles.ts';
import type {AppLimits} from './docker-policy.ts';
import {appsWorkerOf,buildAppCreateBody} from './docker-policy.ts';
import type {Attached,DockerClient} from './docker-client.ts';
import {createAppResourceRequests,RESOURCE_REQUEST,RESOURCE_REPLY,RESOURCE_CANCEL} from './app-resources.ts';
import type {AppResourcesPort} from './app-resources.ts';
import {createAppSecretLogs} from './app-secret-logs.ts';

interface App {
 tenant_id:string; workspace_id:string; app_id:string; generation:number; desired_state:'running'|'stopped';
 target_deployment_id:string|null; active_deployment_id:string|null; compute_state:string;
}
interface Deployment {
 runtime:'python'|'node'; command:string[]; env:Record<string,string>; env_refs?:Record<string,string>; files:{path:string;content:string}[];
}
interface Instance {
 row:App; deployment:string; id:string; attach:Attached; ready:boolean; done:boolean; intentional:boolean;
 sockets:Map<number,net.Socket>; next:number; logs:{kind:string;line:string}[]; frame:Buffer; deadline:number;
 resources?:ReturnType<ReturnType<typeof createAppResourceRequests>['attach']>;
 secretVersions:readonly HostedSecretVersion[];
 secretLogs?:ReturnType<typeof createAppSecretLogs>;
 privateLogWindow?:{until:number;bytes:number};
}
interface Options {
 db:Database; systemUrl:string; worker:string; client:DockerClient; profiles:AppProfile[]; limits:AppLimits; maxRunning:number;
 endpoint:ChannelEndpoint; policyKey:Uint8Array; gate?:{check():Promise<{open:boolean}>};
 /** Resource narrow owner port. Absent: no RPC of resources is accepted. */
 resources?:AppResourcesPort;
}
const MAX_FRAME=65536,MAX_QUEUED=1<<20,MAX_STREAMS=64;
const keyOf=(row:App)=>[row.tenant_id,row.workspace_id,row.app_id].join('\0');
const label=(value:string)=>createHash('sha256').update(value).digest('hex').slice(0,32);
const OPEN=1,DATA=2,CLOSE=3,READY=16,LOG=17,EXIT=18,LOG_RAW=19;
function frame(kind:number,id:number,payload:Buffer=Buffer.alloc(0)){
 const out=Buffer.allocUnsafe(9+payload.length);out[0]=kind;out.writeUInt32BE(id,1);out.writeUInt32BE(payload.length,5);payload.copy(out,9);return out;
}
function wire(app:Deployment,resources=false,secrets:Record<string,Buffer>={},volumeResources=false){
 const files=app.files.map(f=>[f.path,Buffer.from(f.content,'base64')] as const).sort((a,b)=>Buffer.compare(Buffer.from(a[0]),Buffer.from(b[0])));
 const names=Object.keys(secrets).sort();
 const secretManifest=names.length?{secret_env:Object.fromEntries(names.map(name=>[name,secrets[name]!.length]))}:{};
 const data=Buffer.from(JSON.stringify({protocol:names.length?'datacube.app.secret.v1':'datacube.app.v1',runtime:app.runtime,command:app.command,env:app.env,port:8000,...(resources?{resources:true}:{}),...(volumeResources?{volume_resources:true}:{}),files:Object.fromEntries(files.map(([path,data])=>[path,data.length])),...secretManifest}));
 if(names.length&&data.length>MAX_QUEUED)throw new HostedSecretEnvironmentInvalid();
 return Buffer.concat([Buffer.from(data.length+'\n'),data,...files.map(([,data])=>data),...names.map(name=>secrets[name]!)]);
}

export function createAppsHost(o:Options){
 const {Pool}=createRequire(new URL('../../../platform/package.json',import.meta.url))('pg');
 const pool=new Pool({connectionString:o.systemUrl,max:1,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,statement_timeout:5000});
 const worker=appsWorkerOf(o.worker),channelKey=channelKeyFrom(o.policyKey);
 const live=new Map<string,Instance>(),nonces=new Map<string,number>(),connections=new Set<net.Socket>();
 const scope=(r:App)=>[r.tenant_id,r.workspace_id,r.app_id,r.generation];
 const allowed=async()=>!o.gate||(await o.gate.check()).open;
 const secretResources=Boolean(o.resources?.secretResources&&o.resources.environment&&o.resources.validate);
 const volume=o.resources?.environment&&o.resources.validate?o.resources.volume:undefined;
 const volumeWrites=volume?o.resources?.volumeWrites:undefined;
 function resourceInstance(target:{tenant:string;workspace:string;app:string;generation:number;deployment:string}){
  const instance=live.get([target.tenant,target.workspace,target.app].join('\0'));
  return instance&&!instance.done&&instance.row.generation===target.generation&&instance.deployment===target.deployment?instance:null;
 }
 let ending=false;
 const resources=o.resources?createAppResourceRequests({
  async authorize(target,resource,signal){
   const instance=resourceInstance(target);
   if(signal.aborted||!instance||!await allowed())return false;
   const current=await o.db.withTenant(target.tenant,s=>s.query(`SELECT 1 FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3
     AND generation=$4 AND desired_state='running' AND compute_state IN ('STARTING','ACTIVE') AND COALESCE(target_deployment_id,active_deployment_id)=$5`,
    [target.tenant,target.workspace,target.app,target.generation,target.deployment]));
   return Boolean(current.rows.length)&&(!instance.secretLogs||await checkResources(instance))&&!signal.aborted&&!instance.done&&await o.resources!.authorize(target,resource,signal);
  },
  query:(target,request,signal)=>o.resources!.query(target,request,signal),
  ...(volumeWrites?{volumeWrites,async allowVolumeWrite(target,signal){
   const instance=resourceInstance(target);
   if(signal.aborted||!instance||!await allowed())return false;
   if(instance.secretLogs&&!await checkResources(instance))return false;
   return !signal.aborted&&!instance.done;
  }}:{}),
  ...(volume?{volume:{
   ...volume,
   async authorize(target,alias,signal,capture){
    const instance=resourceInstance(target);
    if(signal.aborted||!instance||!await allowed())return false;
    if(instance.secretLogs&&!await checkResources(instance))return false;
    return !signal.aborted&&!instance.done&&await volume.authorize(target,alias,signal,capture);
   },
  }}:{}),
 }):null;
 const server=net.createServer(socket=>{
  socket.on('error',()=>{socket.destroy();});
  if(ending||connections.size>=256){socket.destroy();return;}
  connections.add(socket);socket.once('close',()=>connections.delete(socket));
  void (async()=>{
   const {line,rest}=await readLine(socket,5000);
   const now=Date.now();
   for(const [nonce,exp]of nonces)if(exp<now)nonces.delete(nonce);
   const request=verifyChannel(channelKey,line,now);
   if(!request||rest.length||nonces.has(request.nonce)||nonces.size>=4096){socket.end('REFUSED\n');return;}
   nonces.set(request.nonce,request.exp);
   if(!await allowed()){socket.end('UNAVAILABLE\n');return;}
   if(request.op==='info'){
    const info:ChannelInfo={runtimes:o.profiles.map(p=>({id:p.id,runtime:p.runtime,packages:p.packages})),...o.limits,maxRunning:o.maxRunning,running:live.size,eventStream:true,resources:Boolean(o.resources),...(secretResources?{secretResources:true}:{}),...(volume?{volumeResources:true}:{})};
    if(volumeWrites){
     info.volumeWriteResources=true;
     if(typeof volumeWrites.mutateEntry==='function')info.volumeEntryResources=true;
    }
    socket.end(JSON.stringify(info)+'\n');return;
   }
   const instance=live.get([request.tenant,request.workspace,request.app].join('\0'));
   if(!instance?.ready||instance.done||instance.deployment!==request.deployment||instance.sockets.size>=MAX_STREAMS){socket.end('UNAVAILABLE\n');return;}
   const active=await o.db.withTenant(request.tenant,s=>s.query(`SELECT 1 FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3
     AND generation=$4 AND desired_state='running' AND compute_state='ACTIVE' AND active_deployment_id=$5`,[...scope(instance.row),instance.deployment]));
   if(!active.rows.length||!await checkResources(instance)||instance.done||socket.destroyed){socket.end('UNAVAILABLE\n');return;}
   const id=instance.next++;
   if(id>0xffffffff){socket.end('UNAVAILABLE\n');return;}
   instance.sockets.set(id,socket);
   instance.attach.send(frame(OPEN,id));
   socket.write('OK\n');
   // Only the mode signed by API removes idle; the API renews authorization and closes by expiration/Stop/revogation.
   socket.setTimeout(request.transport==='websocket'||request.transport==='http-stream'?0:60_000,()=>socket.destroy());
   socket.on('data',(bytes:Buffer)=>{
    if((instance.attach.backlog?.()??0)>MAX_QUEUED){socket.destroy();return;}
    for(let at=0;at<bytes.length;at+=MAX_FRAME)instance.attach.send(frame(DATA,id,bytes.subarray(at,at+MAX_FRAME)));
   });
   socket.once('close',()=>{if(instance.sockets.delete(id)&&!instance.done)instance.attach.send(frame(CLOSE,id));});
   socket.resume();
  })().catch(()=>socket.destroy());
 });
 async function checkResources(instance:Instance){
  try{
   if(o.resources?.validate
    ?await o.resources.validate({tenant:instance.row.tenant_id,workspace:instance.row.workspace_id,app:instance.row.app_id,deployment:instance.deployment,generation:instance.row.generation},instance.secretVersions)
    :!instance.secretLogs)return true;
  }catch{/* Failure to authorize or dependency also removes the ticket and open streams. */}
  stopIngress(instance);
  return false;
 }
 function stopIngress(instance:Instance){
  instance.done=true;instance.resources?.close();
  for(const socket of instance.sockets.values())socket.destroy();
  instance.sockets.clear();
 }
 function consume(instance:Instance,chunk:Buffer){
  if(instance.done){if(instance.secretLogs)chunk.fill(0);return;}
  const previous=instance.frame;
  instance.frame=Buffer.concat([previous,chunk]);
  if(instance.secretLogs){previous.fill(0);chunk.fill(0);}
  while(instance.frame.length>=9){
   const kind=instance.frame[0],id=instance.frame.readUInt32BE(1),size=instance.frame.readUInt32BE(5);
   if(size>MAX_FRAME){instance.done=true;instance.resources?.close();break;}
   if(instance.frame.length<9+size)break;
   const body=instance.frame.subarray(9,9+size);
   instance.frame=instance.frame.subarray(9+size);
   if(kind===READY&&id===0&&size===0)instance.ready=true;
   else if(kind===EXIT&&id===0){instance.done=true;instance.resources?.close();break;}
   else if(kind===DATA&&id>0){
    const socket=instance.sockets.get(id);
    if(socket){if(socket.writableLength+size>MAX_QUEUED)socket.destroy();else socket.write(body);}
   }else if(kind===CLOSE&&id>0){const socket=instance.sockets.get(id);instance.sockets.delete(id);socket?.end();}
   else if(kind===LOG_RAW&&instance.secretLogs&&id===0&&size>=1&&(body[0]===1||body[0]===2)){
    try{
     const now=Date.now();
     if(!instance.privateLogWindow||instance.privateLogWindow.until<=now)instance.privateLogWindow={until:now+1000,bytes:0};
     instance.privateLogWindow.bytes+=size;
     if(instance.privateLogWindow.bytes>256*1024){stopIngress(instance);instance.attach.destroy();break;}
     instance.secretLogs.append(body[0],body.subarray(1));
    }finally{body.fill(0);}
   }else if(kind===LOG&&instance.secretLogs)body.fill(0);
   else if(kind===LOG&&id===0&&size>=1&&size<=4001&&instance.logs.length<256){
    const origin=body[0]===1?'stdout':body[0]===2?'stderr':'system';
    instance.logs.push({kind:origin,line:stripVTControlCharacters(body.subarray(1).toString('utf8')).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,4000)});
   }else if(kind===RESOURCE_REQUEST&&id>0&&instance.resources)instance.resources.request(id,body);
   else if(kind===RESOURCE_CANCEL&&id>0&&size===0&&instance.resources)instance.resources.cancel(id);
   else if(kind!==LOG){instance.done=true;instance.resources?.close();break;}
  }
 }
 async function mark(row:App,state:string,deployment:string|null,message:string|null){
  await o.db.withTenant(row.tenant_id,async s=>{
   const found=await s.query(`UPDATE aplicacoes.hosted_apps SET compute_state=$5,compute_message=$6,
      active_deployment_id=CASE WHEN $5='ACTIVE' THEN $7::uuid WHEN $5 IN ('STOPPED','ERROR') THEN NULL ELSE active_deployment_id END
      WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND generation=$4 RETURNING app_id`,[...scope(row),state,message,deployment]);
   if(found.rows.length&&deployment&&(state==='ACTIVE'||state==='ERROR'))await s.query(`UPDATE aplicacoes.hosted_app_deployments SET state=$5,message=$6,updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND deployment_id=$4 AND state='IN_PROGRESS'`,[row.tenant_id,row.workspace_id,row.app_id,deployment,state==='ACTIVE'?'SUCCEEDED':'FAILED',message]);
  });
 }
 async function flush(instance:Instance){
  const logs=instance.logs.splice(0,256);
  if(!logs.length)return;
  const r=instance.row;
  await o.db.withTenant(r.tenant_id,async s=>{
   await s.query(`INSERT INTO aplicacoes.hosted_app_logs(tenant_id,workspace_id,app_id,deployment_id,stream,line)
     SELECT $1::text,$2::text,$3::uuid,$4::uuid,entry.kind,entry.line FROM jsonb_to_recordset($5::jsonb) AS entry(kind text,line text)
     WHERE EXISTS (SELECT 1 FROM aplicacoes.hosted_app_deployments WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND deployment_id=$4)`,[r.tenant_id,r.workspace_id,r.app_id,instance.deployment,JSON.stringify(logs)]);
   await s.query(`DELETE FROM aplicacoes.hosted_app_logs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 AND seq < (
     SELECT seq FROM aplicacoes.hosted_app_logs WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3 ORDER BY seq DESC OFFSET 999 LIMIT 1)`,[r.tenant_id,r.workspace_id,r.app_id]);
  });
 }
 async function drop(instance:Instance){
  instance.done=true;instance.intentional=true;
  instance.resources?.close();
  if(instance.secretLogs){instance.secretLogs.clear();instance.frame.fill(0);}
  for(const socket of instance.sockets.values())socket.destroy();
  instance.sockets.clear();instance.attach.destroy();
  await o.client.remove(instance.id);
  live.delete(keyOf(instance.row));
 }
 async function retire(instance:Instance){
  instance.done=true;
  instance.resources?.close();
  // Logs belong to the historical deployment; Stop has already changed generation. Closed restore continues forbidding writing.
  try{if(await allowed()){instance.secretLogs?.finish();await flush(instance);}}finally{await drop(instance);}
 }
 async function launch(row:App,deployment:string){
  const source=(await o.db.withTenant(row.tenant_id,s=>s.query<Deployment>(`SELECT d.runtime,d.command,d.env,d.env_refs,d.files FROM aplicacoes.hosted_app_deployments d
    JOIN aplicacoes.hosted_apps a USING(tenant_id,workspace_id,app_id)
    WHERE d.tenant_id=$1 AND d.workspace_id=$2 AND d.app_id=$3 AND a.generation=$4 AND d.deployment_id=$5`,[...scope(row),deployment]))).rows[0];
  const profile=o.profiles.find(p=>p.runtime===source?.runtime);
  if(!source||!profile){await mark(row,'ERROR',deployment,'The deployment runtime is unavailable.');return;}
  let id:string|undefined,attached:Attached|undefined,environment:HostedAppEnvironment|undefined;
  try{
   if(Object.keys(source.env_refs??{}).length){
    if(!o.resources?.environment)throw new Error('app_resource_environment_unavailable');
    environment=await o.resources.environment({tenant:row.tenant_id,workspace:row.workspace_id,app:row.app_id,deployment,generation:row.generation},source.env_refs!);
    source.env={...source.env,...environment.values};
   }
   const secrets=Object.values(environment?.secrets??{});
   if(secrets.length&&!secretResources)throw new Error('app_secret_delivery_unavailable');
   const appLabel=label(keyOf(row))+'.'+label(deployment);
   id=await o.client.create(buildAppCreateBody(profile,o.limits,worker,appLabel),'dc-app-'+appLabel);
   attached=await o.client.attach(id);
   const instance:Instance={row,deployment,id,attach:attached,ready:false,done:false,intentional:false,sockets:new Map(),next:1,logs:[],frame:Buffer.alloc(0),deadline:Date.now()+190000,secretVersions:environment?.secretVersions??[]};
   if(secrets.length)instance.secretLogs=createAppSecretLogs(secrets,(kind,line)=>{if(instance.logs.length<256)instance.logs.push({kind,line});});
   live.set(keyOf(row),instance);
   if(resources)instance.resources=resources.attach({tenant:row.tenant_id,workspace:row.workspace_id,app:row.app_id,deployment,generation:row.generation},(id,payload)=>{
    if((instance.attach.backlog?.()??0)+payload.length+9>MAX_QUEUED){instance.done=true;instance.resources?.close();return;}
    instance.attach.send(frame(RESOURCE_REPLY,id,payload));
   },()=>!ending&&!instance.done&&live.get(keyOf(row))===instance);
   attached.onData((kind,bytes)=>{
    if(kind==='stdout')consume(instance,bytes);
    else if(instance.secretLogs)bytes.fill(0);
   });
   void attached.closed.finally(()=>{instance.done=true;instance.resources?.close();});
   await o.client.start(id);
   if(!await allowed()||!await checkResources(instance)||instance.done)throw new Error('app_resource_access_unavailable');
   if(instance.secretLogs){
    if(!attached.sendPrivate)throw new Error('app_secret_delivery_unavailable');
    const data=wire(source,Boolean(resources),environment!.secrets,Boolean(volume));
    for(const value of secrets)value.fill(0);
    try{await attached.sendPrivate(data);}finally{data.fill(0);}
   }else attached.send(wire(source,Boolean(resources),{},Boolean(volume)));
   await mark(row,'STARTING',deployment,null);
  }catch(error){
   const instance=live.get(keyOf(row));
   if(instance){try{await drop(instance);}catch{/* the next reconciliation retries cleanup */}}
   else{attached?.destroy();if(id)try{await o.client.remove(id);}catch{/* recovery retries cleanup */}}
   await mark(row,'ERROR',deployment,error instanceof HostedSecretEnvironmentInvalid
    ?'An App secret must be valid UTF-8, have no NUL characters, and fit in 4096 UTF-16 code units.'
    :'The app container could not start.');
  }finally{for(const value of Object.values(environment?.secrets??{}))value.fill(0);}
 }
 async function tick(){
  if(!await allowed()){
   for(const instance of live.values())await drop(instance);
   return;
  }
  const tenants=await pool.query(`SELECT DISTINCT tenant_id FROM aplicacoes.hosted_apps WHERE desired_state='running' OR compute_state<>'STOPPED' ORDER BY tenant_id`) as {rows:{tenant_id:string}[]};
  // Failed to recover SQL cannot prevent revalidation of live Apps.
  try{await o.resources?.reconcile?.();}catch{console.warn('apps_resource_reconcile_failed');}
  const seen=new Set<string>();
  for(const {tenant_id:tenant}of tenants.rows){
   const rows=(await o.db.withTenant(tenant,s=>s.query<App>(`SELECT tenant_id,workspace_id,app_id,generation,desired_state,target_deployment_id,active_deployment_id,compute_state
     FROM aplicacoes.hosted_apps WHERE tenant_id=$1 AND (desired_state='running' OR compute_state<>'STOPPED') ORDER BY created_at,app_id`,[tenant]))).rows;
   for(const row of rows){
    const key=keyOf(row),desired=row.target_deployment_id??row.active_deployment_id;
    let instance=live.get(key);
    seen.add(key);
    if(instance&&(row.desired_state==='stopped'||instance.row.generation!==row.generation||instance.deployment!==desired)){
     await retire(instance);instance=undefined;
    }
    if(row.desired_state==='stopped'){if(row.compute_state!=='STOPPED')await mark(row,'STOPPED',null,null);continue;}
    if(instance){
     const resourcesValid=await checkResources(instance);
     await flush(instance);
     if(instance.done||!instance.ready&&instance.deadline<Date.now()){
      await retire(instance);await mark(row,'ERROR',desired,resourcesValid?'The app stopped or did not become ready.':'The app resource access is no longer available.');
     }else if(instance.ready&&row.compute_state!=='ACTIVE')await mark(row,'ACTIVE',desired,null);
    }else if(row.compute_state!=='ERROR'&&desired&&live.size<o.maxRunning)await launch(row,desired);
   }
  }
  for(const [key,instance]of live)if(!seen.has(key))await retire(instance);
 }
 return {
  async recover(){
   for(const id of await o.client.listManaged(worker))await o.client.remove(id);
   await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(o.endpoint,()=>{server.off('error',reject);resolve();});});
   server.on('error',()=>console.warn('apps_channel_unavailable'));
  },
  async run(signal:AbortSignal){
   while(!signal.aborted){
    try{await tick();}catch{
     console.warn('apps_host_reconcile_failed');
     // Without reading the current estado/autoridade, no ticket remains available.
     for(const instance of live.values())try{await drop(instance);}catch{console.warn('apps_host_cleanup_failed');}
    }
    await delay(1000,undefined,{signal}).catch(()=>{});
   }
  },
  async close(){
   ending=true;resources?.close();for(const socket of connections)socket.destroy();
   if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
   await Promise.allSettled([...live.values()].map(retire));
   await o.resources?.close?.();
   await pool.end();
  },
  address:()=>server.address(),
 };
}
