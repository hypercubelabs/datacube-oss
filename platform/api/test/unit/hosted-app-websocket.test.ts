// Real border on the wire: HTTP Upgrade + masked frames without additional product API/PG/dispatcher.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {connect} from 'node:net';
import type {Socket} from 'node:net';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import Fastify from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {createAppsOrigin} from '@datacube/installation';
import {createAppAccess} from '../../src/hosted-apps/access.ts';
import {registerAppHttpRuntime} from '../../src/hosted-apps/runtime.ts';

const id='12345678-1234-5678-9012-123456789abc',hex=id.replaceAll('-',''),key=Buffer.alloc(16,3).toString('base64');
const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function fixture(expiryMs=60000){
 let connections=0,received:http.IncomingHttpHeaders={},live=true,gate=true,suspend:Promise<void>|undefined,checks=0;
 const pending64=deferred(),backSockets=new Set<Socket>(),handshakeSeen=deferred(),handshakeRelease=deferred();
 const backend=http.createServer();backend.on('upgrade',(r,socket:Socket)=>{
  received=r.headers;backSockets.add(socket);socket.once('close',()=>backSockets.delete(socket));socket.on('error',()=>socket.destroy());
  const answer=r.url==='/bad-accept'?'invalid':accept;
  const send=()=>{if(!socket.destroyed)socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+answer+'\r\nSec-WebSocket-Protocol: proof\r\nSet-Cookie: own=ws; Path=/\r\nSet-Cookie: dc_session_8470=bad; Path=/\r\nSet-Cookie: foreign=bad; Domain=localhost\r\n\r\n');};
  if(r.url==='/delayed'){handshakeSeen.resolve();void handshakeRelease.promise.then(send);}else send();
  let data=Buffer.alloc(0);socket.on('data',chunk=>{
   data=Buffer.concat([data,chunk]);if(data.length<6)return;
   assert.equal(data[0],0x81);const length=data[1]!&127;assert.equal(data[1]!&128,128);assert.ok(length<=125);
   if(data.length<length+6)return;const payload=Buffer.from(data.subarray(6,6+length));for(let n=0;n<length;n++)payload[n]=payload[n]!^data[2+n%4]!;
   data=data.subarray(6+length);socket.write(Buffer.concat([Buffer.from([0x81,payload.length]),payload]));
  });
 });
 await new Promise<void>(r=>backend.listen(0,'127.0.0.1',r));const backPort=(backend.address() as {port:number}).port;
 const origins=createAppsOrigin('http://127.0.0.1:8470')!,principal:Principal={tenantId:'own',workspaceId:'default',subjectId:'viewer',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+expiryMs).toISOString()};
 const access=createAppAccess(Buffer.alloc(32,4),async()=>{if(suspend){checks++;if(checks===64)pending64.resolve();await suspend;}if(!gate)throw new Refusal(503,'dependency_unavailable');return live;});
 const issued=access.issue(principal,'own-app',id,'deployment'),session=await access.redeem(issued.ticket,'origin',hex,'own-proof'),cookie=origins.cookieName(id)+'='+session.token;
 const app=Fastify();registerAppHttpRuntime(app,access,origins,{info:async()=>{throw Error('unused');},connect:async(target,transport)=>{connections++;assert.deepEqual(target,{tenant:'own',workspace:'default',app:id,deployment:'deployment'});assert.equal(transport,'websocket');return connect(backPort,'127.0.0.1');}});
 await app.listen({host:'127.0.0.1',port:0});const port=(app.server.address() as {port:number}).port;
 function open(headers:Record<string,string>={},path='/socket',signal?:AbortSignal){
  return new Promise<{status:number;socket?:Socket;headers:http.IncomingHttpHeaders;head:Buffer}>((resolve,reject)=>{
   const req=http.request({host:'127.0.0.1',port,method:'GET',path:origins.prefix(id)+path,agent:false,signal,headers:{host:origins.host(id),origin:origins.origin(id),cookie,connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':key,'sec-websocket-protocol':'proof',...headers}});
   req.once('upgrade',(res,socket:Socket,head)=>resolve({status:res.statusCode!,socket,headers:res.headers,head}));
   req.once('response',res=>{res.resume();resolve({status:res.statusCode!,headers:res.headers,head:Buffer.alloc(0)});});req.once('error',reject);req.setTimeout(12000,()=>req.destroy(Error('fixture timeout')));req.end();
  });
 }
 return {app,origins,cookie,open,connections:()=>connections,received:()=>received,revoke(){live=false;},gateClosed(){gate=false;},block(promise:Promise<void>){suspend=promise;},pending64:pending64.promise,handshakeSeen:handshakeSeen.promise,releaseHandshake:handshakeRelease.resolve,async close(){await app.close();for(const s of backSockets)s.destroy();await new Promise<void>((r,reject)=>backend.close(e=>e?reject(e):r()));}};
}
test('Apps WS verifies live origins and sessions, real frames, app cookies, idle periods over 60 seconds and rejection before opening a channel',{timeout:75000},async()=>{
 const f=await fixture(120000);
 try{
  const invalid:Record<string,string>[]=[{host:'127.0.0.1:8470'},{host:f.origins.host(id).toUpperCase()},{origin:'null'},{origin:'http://127.0.0.1:8470'},{cookie:''},{cookie:f.cookie+'; '+f.cookie},{'sec-websocket-key':'bad'},{'sec-websocket-protocol':'proof, proof'}];
  for(const headers of invalid)assert.equal((await f.open(headers)).status,404);
  assert.equal((await f.open({},'/%5fdc/bootstrap')).status,404);assert.equal(f.connections(),0);
  const result=await f.open({cookie:f.cookie+'; dc_session_8470=private; DC_CSRF=private; _streamlit_xsrf=own-xsrf',authorization:'Bearer private','x-datacube-csrf':'private','x-forwarded-host':'private','sec-websocket-extensions':'permessage-deflate'});
  assert.equal(result.status,101);assert.equal(result.headers['sec-websocket-accept'],accept);assert.deepEqual(result.headers['set-cookie'],['own=ws; Path=/; SameSite=Lax']);
  const headers=f.received();assert.equal(headers.cookie,'_streamlit_xsrf=own-xsrf');assert.equal(headers.origin,f.origins.origin(id));assert.equal(headers.host,f.origins.host(id));
  for(const name of ['authorization','x-datacube-csrf','x-forwarded-host','sec-websocket-extensions'])assert.equal(headers[name],undefined);
  const payload=Buffer.from('own proof'),mask=Buffer.from([1,2,3,4]),encoded=Buffer.from(payload);for(let n=0;n<encoded.length;n++)encoded[n]=encoded[n]!^mask[n%4]!;
  const data=once(result.socket!,'data');result.socket!.write(Buffer.concat([Buffer.from([0x81,0x80|payload.length]),mask,encoded]));const [reply]=await data as [Buffer];assert.deepEqual(reply,Buffer.concat([Buffer.from([0x81,payload.length]),payload]));
  // No heartbeat frame: the authorization is renewed internally and the user can stay uninteracted.
  await new Promise<void>(resolve=>setTimeout(resolve,65000));assert.equal(result.socket!.destroyed,false);
  const afterIdle=once(result.socket!,'data');result.socket!.write(Buffer.concat([Buffer.from([0x81,0x80|payload.length]),mask,encoded]));assert.deepEqual((await afterIdle)[0],Buffer.concat([Buffer.from([0x81,payload.length]),payload]));
  const closed=once(result.socket!,'close');await f.app.close();await closed;
 }finally{await f.close();}
});
for(const mode of ['revoke','gateClosed','expiry'] as const)test('Apps WS closes by'+mode,{timeout:9000},async()=>{
 const f=await fixture(mode==='expiry'?1500:60000);
 try{const result=await f.open();assert.equal(result.status,101);const closed=once(result.socket!,'close');result.socket!.resume();if(mode!=='expiry')f[mode]();await closed;}finally{await f.close();}
});
test('Apps WS: invalid process handshake is not promoted',{timeout:5000},async()=>{
 const f=await fixture();try{const result=await f.open({},'/bad-accept');assert.equal(result.status,503);assert.equal(result.headers['set-cookie'],undefined);}finally{await f.close();}
});
test('Apps WS: Revocation during handshake does not receive101',{timeout:5000},async()=>{
 const f=await fixture();try{const opening=f.open({},'/delayed');await f.handshakeSeen;f.revoke();f.releaseHandshake();assert.equal((await opening).status,404);}finally{f.releaseHandshake();await f.close();}
});
test('Apps WS: authorization that fails to respond closes the connection on time',{timeout:12500},async()=>{
 const f=await fixture(),pending=deferred();
 try{const result=await f.open();assert.equal(result.status,101);result.socket!.resume();const closed=once(result.socket!,'close');f.block(pending.promise);await closed;}
 finally{f.revoke();pending.resolve();await f.close();}
});
test('Apps WS: capacity includes pending authorization before await',{timeout:8000},async()=>{
 const f=await fixture(),pending=deferred();let requests:ReturnType<typeof f.open>[]=[];
 try{
  f.block(pending.promise);requests=Array.from({length:64},()=>f.open());const results=Promise.allSettled(requests);await f.pending64;
  assert.equal((await f.open()).status,429);assert.equal(f.connections(),0);f.revoke();pending.resolve();assert.ok((await results).every(x=>x.status==='fulfilled'&&x.value.status===404));
 }finally{pending.resolve();await Promise.allSettled(requests);await f.close();}
});
test('WS Apps: disconnected client does not release vacancy while authorization is still pending',{timeout:8000},async()=>{
 const f=await fixture(),pending=deferred(),controller=new AbortController();let requests:ReturnType<typeof f.open>[]=[];
 try{
  f.block(pending.promise);requests=Array.from({length:64},()=>f.open({},'/socket',controller.signal));const results=Promise.allSettled(requests);await f.pending64;controller.abort();await results;
  const deadline=Date.now()+2000;let count=64;
  while(count&&Date.now()<deadline){count=await new Promise<number>((resolve,reject)=>f.app.server.getConnections((e,n)=>e?reject(e):resolve(n)));if(count)await setImmediate();}
  assert.equal(count,0);assert.equal((await f.open()).status,429);assert.equal(f.connections(),0);
 }finally{f.revoke();pending.resolve();await Promise.allSettled(requests);await f.close();}
});
