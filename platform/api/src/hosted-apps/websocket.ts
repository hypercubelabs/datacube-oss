import http from 'node:http';
import type {Duplex} from 'node:stream';
import type {Socket} from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import type {createAppsOrigin} from '@datacube/installation';
import type {ChannelClient} from '../../../apps/src/hosted-channel.ts';
import type {createAppAccess} from './access.ts';
import {isolatedAppTarget,checkAppOrigin,appSessionToken} from './origin-request.ts';
import {appRequestCookies,appResponseCookies} from './app-cookies.ts';

const maxConnections=64,leaseMs=5000;
const protocolPattern=/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const hasUpgrade=(value:string|undefined)=>value?.split(',').some(v=>v.trim().toLowerCase()==='upgrade');
/** Upgrade does not pass the HTTP hooks of Fastify: applies the same border and live authorization explicitly. */
export function registerAppWebSocket(app:FastifyInstance,access:ReturnType<typeof createAppAccess>,origins:NonNullable<ReturnType<typeof createAppsOrigin>>,channel:ChannelClient){
 const clients=new Map<Duplex,()=>void>(),slots=new Set<Duplex>();let ending=false;
 const upgrade=(request:http.IncomingMessage,client:Duplex,head:Buffer)=>{
  const deny=(status:number)=>client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n`,()=>client.destroy());
  client.on('error',()=>client.destroy());client.pause();
  if(ending||slots.size>=maxConnections){deny(429);return;}
  slots.add(client);let working=1,early=head;
  const release=()=>{if(client.destroyed&&working===0)slots.delete(client);};
  const finished=()=>{working--;release();};
  let remote:Socket|undefined,upstream:http.ClientRequest|undefined,lease:ReturnType<typeof setTimeout>|undefined,expiry:ReturnType<typeof setTimeout>|undefined,checkDeadline:ReturnType<typeof setTimeout>|undefined,upgraded=false;
  const close=()=>{clearTimeout(lease);clearTimeout(expiry);clearTimeout(checkDeadline);client.off('data',capture);upstream?.destroy();remote?.destroy();client.destroy();clients.delete(client);release();};
  const handshake=setTimeout(close,15000);
  const cleanup=()=>{clearTimeout(handshake);close();};
  // Consuming with limit allows you to perceive FIN during authorization. Pause would hide disconnection until timeout.
  const capture=(chunk:Buffer)=>{if(early.length+chunk.length>65536)return cleanup();early=Buffer.concat([early,chunk]);};
  clients.set(client,cleanup);client.once('close',cleanup);client.once('end',cleanup);client.on('data',capture);client.resume();
  void (async()=>{
   const target=isolatedAppTarget(origins,request.headers,request.url??'');
   if(request.method!=='GET'||request.httpVersion!=='1.1'||target.normalized==='/_dc'||target.normalized.startsWith('/_dc/')||head.length>65536)throw new Refusal(404,'not_found');
   checkAppOrigin('GET',request.headers.origin,target.origin,true);
   const key=request.headers['sec-websocket-key'],version=request.headers['sec-websocket-version'],rawProtocols=request.headers['sec-websocket-protocol'];
   if(request.headers.upgrade?.toLowerCase()!=='websocket'||!hasUpgrade(request.headers.connection)||version!=='13'||typeof key!=='string'||!/^[A-Za-z0-9+/]{22}==$/.test(key)||Buffer.from(key,'base64').length!==16||Buffer.from(key,'base64').toString('base64')!==key||request.headers['content-length']!==undefined||request.headers['transfer-encoding']!==undefined)throw new Refusal(404,'not_found');
   const protocols=typeof rawProtocols==='string'?rawProtocols.split(',').map(p=>p.trim()):[];
   if(rawProtocols!==undefined&&typeof rawProtocols!=='string'||typeof rawProtocols==='string'&&rawProtocols.length>2048||protocols.length>16||protocols.some(p=>!protocolPattern.test(p))||new Set(protocols).size!==protocols.length)throw new Refusal(404,'not_found');
   const token=appSessionToken(request.headers.cookie,origins.cookieName(target.id)),requestId=randomUUID();
   const viewer=await access.read(token,'origin',target.id,requestId);
   if(client.destroyed||ending)return cleanup();
   expiry=setTimeout(cleanup,Math.max(0,viewer.expiry-Date.now()));
   remote=await channel.connect({tenant:viewer.principal.tenantId,workspace:viewer.principal.workspaceId,app:viewer.id,deployment:viewer.deployment},'websocket')??undefined;
   if(!remote)throw new Refusal(503,'dependency_unavailable');
   if(client.destroyed||ending)return cleanup();
   const headers:Record<string,string>={host:target.host,origin:target.origin,connection:'Upgrade',upgrade:'websocket','sec-websocket-key':key,'sec-websocket-version':'13'};
   if(protocols.length)headers['sec-websocket-protocol']=protocols.join(', ');
   const cookie=appRequestCookies(request.headers.cookie);if(cookie)headers.cookie=cookie;
   // No Authorization, dc_*, CSRF of Datacube, X-Forwarded-* or compression extension reaches the process.
   const wire=remote;
   upstream=http.request({method:'GET',path:target.path,headers,createConnection:()=>wire});
   upstream.once('upgrade',(response,socket,remoteHead)=>{working++;void (async()=>{
    socket.pause();remote=socket;socket.once('error',cleanup);socket.once('close',cleanup);
    const expected=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64'),selected=response.headers['sec-websocket-protocol'];
    if(client.destroyed||ending){socket.destroy();return cleanup();}
    if(response.statusCode!==101||response.headers.upgrade?.toLowerCase()!=='websocket'||!hasUpgrade(response.headers.connection)||response.headers['sec-websocket-accept']!==expected||response.headers['sec-websocket-extensions']!==undefined||remoteHead.length>65536||selected!==undefined&&(typeof selected!=='string'||!protocols.includes(selected))){socket.destroy();deny(503);return;}
    await access.read(token,'origin',target.id,requestId);
    if(client.destroyed||ending)return cleanup();
    client.pause();client.off('data',capture);
    clearTimeout(handshake);upgraded=true;
    const output=['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade','Sec-WebSocket-Accept: '+expected];
    if(typeof selected==='string')output.push('Sec-WebSocket-Protocol: '+selected);
    for(const value of appResponseCookies(response.headers['set-cookie']))output.push('Set-Cookie: '+value);
    client.write(output.join('\r\n')+'\r\n\r\n');
    if(remoteHead.length)client.write(remoteHead);if(early.length)socket.write(early);early=Buffer.alloc(0);
    client.pipe(socket);socket.pipe(client);socket.setTimeout(0);
    const refresh=async()=>{
     if(client.destroyed||ending)return cleanup();
     working++;
     checkDeadline=setTimeout(cleanup,leaseMs);
     try{await access.read(token,'origin',target.id,requestId);clearTimeout(checkDeadline);if(!client.destroyed&&!ending)lease=setTimeout(()=>void refresh(),leaseMs);}
     catch{cleanup();}
     finally{finished();}
    };
    lease=setTimeout(()=>void refresh(),leaseMs);client.resume();socket.resume();
   })().catch(error=>{if(!client.destroyed&&!upgraded)deny(error instanceof Refusal&&error.status===404?404:503);else cleanup();}).finally(finished);});
   upstream.once('response',response=>{response.resume();deny(503);});
   upstream.once('error',()=>{if(!upgraded&&!client.destroyed)deny(503);else cleanup();});
   upstream.setTimeout(10000,cleanup);upstream.end();
  })().catch(error=>{if(!client.destroyed)deny(error instanceof Refusal&&[404,429,503].includes(error.status)?error.status:503);}).finally(finished);
 };
 app.server.on('upgrade',upgrade);
 app.addHook('preClose',async()=>{ending=true;app.server.off('upgrade',upgrade);for(const close of [...clients.values()])close();});
}
