// TCP input local Datacube Database. It is neither API nor executable: forward PostgreSQL only with the restorre gate open.
// Protocol credentials and bytes are never inspected or registered. PostgreSQL server continues without its own public port.
import net from 'node:net';
import {pathToFileURL} from 'node:url';
import {fileGate,gatePathFromEnvironment} from '../../backup/src/gate.ts';

export function lakebaseIngress(options:{open:()=>Promise<boolean>;connect:()=>net.Socket;maxClients?:number}){
 const clients=new Set<net.Socket>(),limit=options.maxClients??40;
 const server=net.createServer(client=>{
  if(clients.size>=limit){client.destroy();return;}
  clients.add(client);client.pause();client.setTimeout(300_000,()=>client.destroy());
  client.on('error',()=>client.destroy());client.once('close',()=>clients.delete(client));
  void options.open().then(open=>{
   if(!open||client.destroyed){client.destroy();return;}
   const upstream=options.connect();
   upstream.on('error',()=>client.destroy());client.once('close',()=>upstream.destroy());
   upstream.once('close',()=>client.destroy());
   upstream.setTimeout(300_000,()=>upstream.destroy());
   client.pipe(upstream).pipe(client);client.resume();
  }).catch(()=>client.destroy());
 });
 const timer=setInterval(()=>{void options.open().then(open=>{if(!open)for(const client of clients)client.destroy();}).catch(()=>{for(const client of clients)client.destroy();});},1000);
 timer.unref();
 return {server,close:async()=>{clearInterval(timer);for(const client of clients)client.destroy();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const path=gatePathFromEnvironment(process.env),gate=path?fileGate(path,{ttlMs:0}):null;
 const ingress=lakebaseIngress({open:async()=>process.env.DATACUBE_LAKEBASE==='on'&&(!gate||(await gate.check()).open),connect:()=>net.connect({host:'lakebase',port:5432})});
 ingress.server.on('error',()=>{console.error('lakebase_ingress_unavailable');process.exitCode=1;});
 ingress.server.listen(5432,'0.0.0.0');
 for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{void ingress.close().then(()=>process.exit(0));});
}
