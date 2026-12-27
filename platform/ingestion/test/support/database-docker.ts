// Real Docker/Unix/porteiro for local SQL tests. Do not change the function or tunnel of the connector.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createDockerProxy } from '../../../../workers/dispatcher/src/docker-proxy.ts';
import { createDockerClient } from '../../../../workers/dispatcher/src/docker-client.ts';
import { dockerSandbox } from '../../../../workers/dispatcher/src/sandbox.ts';
import type { RuntimeProfile } from '../../../../workers/dispatcher/src/profiles.ts';
import type { DatabaseCapability,DatabaseDestination } from '../../src/database-egress.ts';

export const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
export async function databaseDocker(options:{root:string;label:string;image:string;key:Buffer;profile:RuntimeProfile;destinations:DatabaseDestination[];hostEntries?:string[];authorize:(cap:DatabaseCapability)=>Promise<boolean>}){
  if(!/^dat286-[a-z0-9-]+$/.test(options.label))throw new Error('proof needs a first name');
  const volume=`${options.label}-socket`,gate=`${options.label}-gate`,local=join(options.root,'.local/dat286',gate),authorization=randomBytes(32).toString('hex');
  if(docker('ps','-aq','--filter',`name=^/${gate}$`)||docker('volume','ls','-q','--filter',`name=^${volume}$`))throw new Error('proof resource already exists');
  const checks={allowed:0,denied:0,connections:0},approvedNonces=new Set<string>();
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST'||req.headers.authorization!==`Bearer ${authorization}`){res.writeHead(403).end();return;}
    try{
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>4096)throw new Error('body');chunks.push(chunk);}
      const cap=JSON.parse(Buffer.concat(chunks).toString('utf8')) as DatabaseCapability;
      const allowed=await options.authorize(cap);
      if(allowed&&!approvedNonces.has(cap.nonce)){approvedNonces.add(cap.nonce);checks.connections++;}
      checks[allowed?'allowed':'denied']++;res.writeHead(allowed?204:403).end();
    }catch{checks.denied++;res.writeHead(403).end();}
  });
  await new Promise<void>(resolve=>server.listen(0,'0.0.0.0',resolve));
  let proxy:ReturnType<typeof createDockerProxy>|undefined;
  const close=async()=>{
    await proxy?.close();
    try{docker('rm','-f','-v',gate);}catch{/* not started */}
    try{docker('volume','rm',volume);}catch{/* not created */}
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  };
  try{
    mkdirSync(local,{recursive:true});
    writeFileSync(join(local,'gate.json'),JSON.stringify({key:options.key.toString('base64'),destinations:options.destinations,authorize:`http://host.docker.internal:${(server.address() as AddressInfo).port}`,authorization}));
    docker('volume','create',volume);
    docker('run','--rm','--network','none','--memory','32m','--user','0:0','-v',`${volume}:/socket`,'--entrypoint','node',options.image,'-e','require("fs").chmodSync("/socket",0o777)');
    const mount=JSON.parse(docker('volume','inspect',volume))[0].Mountpoint;
    docker('run','-d','--name',gate,...(options.hostEntries??[]).flatMap(entry=>['--add-host',entry]),'--memory','256m','--cpus','0.5','--pids-limit','32','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--user','10001:10001','-v',`${options.root}:/repo:ro`,'-v',`${local}:/proof:ro`,'-v',`${volume}:/socket`,'--entrypoint','node',options.image,'/repo/connectors/database/tests/live-gate.ts');
    for(let n=0;;n++){
      try{docker('exec',gate,'node','-e','require("fs").accessSync("/socket/ready")');break;}
      catch{if(n>=30)throw new Error('gateway didn\'t start');await new Promise(resolve=>setTimeout(resolve,200));}
    }
    options.profile.databaseSocket=`${mount}/database-egress.sock`;
    proxy=createDockerProxy({upstream:{socketPath:process.platform==='win32'?'//./pipe/dockerDesktopLinuxEngine':'/var/run/docker.sock'},profiles:[options.profile]});
    const sandbox=dockerSandbox(createDockerClient(await proxy.listen({host:'127.0.0.1',port:0})));
    return {sandbox,close,checks};
  }catch(error){await close();throw error;}
}
