// Privacy, identity and limits on the wire. Small fixture servers; no additional product API/PG/dispatcher.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {connect} from 'node:net';
import type {Socket} from 'node:net';
import {once} from 'node:events';
import {setImmediate} from 'node:timers/promises';
import Fastify from 'fastify';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {createAppsOrigin} from '@datacube/installation';
import {createAppAccess} from '../../src/hosted-apps/access.ts';
import {registerAppHttpRuntime} from '../../src/hosted-apps/runtime.ts';

const id='12345678-1234-5678-9012-123456789abc',hex=id.replaceAll('-','');
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function fixture(expiryMs=120000){
 let live=true,gate=true,blocked:Promise<void>|undefined,connectBlocked:Promise<void>|undefined,checks=0,connections=0,received:http.IncomingHttpHeaders={};
 const pending64=deferred(),headerSeen=deferred(),headerRelease=deferred(),channelSeen=deferred(),backSockets=new Set<Socket>(),responses=new Set<http.ServerResponse>();
 const backend=http.createServer((req,res)=>{
  received=req.headers;responses.add(res);res.once('close',()=>responses.delete(res));
  const start=()=>{if(res.destroyed)return;res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','set-cookie':['own=state; Path=/','dc_session_8470=bad; Path=/']});res.write('data: first\n\n');
   if(req.url==='/oversize')void(async()=>{for(let n=0;n<257&&!res.destroyed;n++){if(!res.write(Buffer.alloc(65536,65)))await new Promise<void>(resolve=>{const done=()=>{res.off('drain',done);res.off('close',done);resolve();};res.once('drain',done);res.once('close',done);});}res.end();})().catch(()=>res.destroy());
  };
  if(req.url==='/delayed'){headerSeen.resolve();void headerRelease.promise.then(start);}else start();
 });
 backend.on('connection',(s:Socket)=>{backSockets.add(s);s.on('error',()=>s.destroy());s.once('close',()=>backSockets.delete(s));});
 await new Promise<void>(r=>backend.listen(0,'127.0.0.1',r));const backPort=(backend.address() as {port:number}).port;
 const origins=createAppsOrigin('http://127.0.0.1:8470')!,principal:Principal={tenantId:'own',workspaceId:'default',subjectId:'viewer',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+expiryMs).toISOString()};
 const access=createAppAccess(Buffer.alloc(32,4),async()=>{if(blocked){checks++;if(checks===64)pending64.resolve();await blocked;}if(!gate)throw new Refusal(503,'dependency_unavailable');return live;});
 const issued=access.issue(principal,'own-app',id,'deployment'),session=await access.redeem(issued.ticket,'origin',hex,'own-proof'),cookie=origins.cookieName(id)+'='+session.token;
 // The same real buildApp timesouts: fixture default hid the response socket cut in30s.
 const app=Fastify({requestTimeout:30000,connectionTimeout:30000});app.setErrorHandler((e,_r,reply)=>reply.code(e instanceof Refusal?e.status:500).send({error:'refused'}));
 registerAppHttpRuntime(app,access,origins,{info:async()=>{throw Error('unused');},connect:async(target,transport)=>{connections++;assert.deepEqual(target,{tenant:'own',workspace:'default',app:id,deployment:'deployment'});assert.equal(transport,'http-stream');channelSeen.resolve();if(connectBlocked)await connectBlocked;return connect(backPort,'127.0.0.1');}});
 await app.listen({host:'127.0.0.1',port:0});const port=(app.server.address() as {port:number}).port;
 function open(path='/events',headers:Record<string,string>={},signal?:AbortSignal){return new Promise<http.IncomingMessage>((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:origins.prefix(id)+path,agent:false,signal,headers:{host:origins.host(id),cookie,...headers}},res=>{res.on('error',()=>{});resolve(res);});req.on('error',reject);req.end();
 });}
 return {app,open,origins,cookie,received:()=>received,connections:()=>connections,pending64:pending64.promise,headerSeen:headerSeen.promise,releaseHeaders:headerRelease.resolve,channelSeen:channelSeen.promise,
  block(p:Promise<void>){blocked=p;},blockConnect(p:Promise<void>){connectBlocked=p;},revoke(){live=false;},gateClosed(){gate=false;},event(){for(const r of responses)r.write('data: after idle\n\n');},
  backCount:()=>backSockets.size,async close(){headerRelease.resolve();await app.close();for(const r of responses)r.destroy();for(const s of backSockets)s.destroy();await new Promise<void>((r,reject)=>backend.close(e=>e?reject(e):r()));}};
}
function closed(res:http.IncomingMessage){return new Promise<void>(r=>res.once('close',r));}

test('HTTP Stream Apps: Privacy and SSE without Accept; real idle plus30s and live authorization',{timeout:48000},async()=>{
 const f=await fixture();
 try{
  assert.equal((await f.open('/events',{cookie:''})).statusCode,404);assert.equal(f.connections(),0);
  const res=await f.open('/events',{cookie:f.cookie+'; dc_session_8470=private; own=state',authorization:'Bearer private','x-datacube-csrf':'private','x-forwarded-host':'private','last-event-id':'own-event'});
  assert.equal(res.statusCode,200);assert.equal(res.headers['x-accel-buffering'],'no');assert.deepEqual(res.headers['set-cookie'],['own=state; Path=/; SameSite=Lax']);
  assert.equal(f.received().accept,undefined);assert.equal(f.received().cookie,'own=state');assert.equal(f.received()['last-event-id'],'own-event');
  for(const name of ['authorization','x-datacube-csrf','x-forwarded-host'])assert.equal(f.received()[name],undefined);
  let text='';res.on('data',b=>{text+=b;});await new Promise<void>(r=>setTimeout(r,35000));assert.equal(res.destroyed,false);assert.equal(text,'data: first\n\n');
  const next=once(res,'data');f.event();await next;assert.match(text,/after idle/);
  const done=closed(res);f.revoke();await done;
 }finally{await f.close();}
});
for(const mode of ['gateClosed','expiry'] as const)test('HTTP Apps Stream Closes by'+mode,{timeout:12000},async()=>{
 const f=await fixture(mode==='expiry'?1500:120000);
 try{const res=await f.open();assert.equal(res.statusCode,200);const done=closed(res);res.resume();if(mode!=='expiry')f[mode]();await done;}finally{await f.close();}
});
test('HTTP Stream Apps: Revocation before headers does not transmit process response',{timeout:5000},async()=>{
 const f=await fixture();try{const opening=f.open('/delayed');await f.headerSeen;f.revoke();f.releaseHeaders();const res=await opening;assert.equal(res.statusCode,404);assert.equal(res.headers['set-cookie'],undefined);res.resume();}finally{f.releaseHeaders();await f.close();}
});
test('HTTP Stream Apps: Revocation during Channel opening does not send request to process',{timeout:5000},async()=>{
 const f=await fixture(),pending=deferred();try{f.blockConnect(pending.promise);const opening=f.open();await f.channelSeen;f.revoke();pending.resolve();const res=await opening;assert.equal(res.statusCode,404);res.resume();assert.deepEqual(f.received(),{});}finally{pending.resolve();await f.close();}
});
test('HTTP Apps stream: unanswered authorization closes the stream within time',{timeout:12500},async()=>{
 const f=await fixture(),pending=deferred();try{const res=await f.open(),done=closed(res);res.resume();f.block(pending.promise);await done;}finally{f.revoke();pending.resolve();await f.close();}
});
for(const phase of ['before-request','before-headers'] as const)test('HTTP Apps stream: End-to-end unanswered authorization closes in5s'+phase,{timeout:8000},async()=>{
 const f=await fixture(),auth=deferred(),channel=deferred();
 try{
  if(phase==='before-request')f.blockConnect(channel.promise);
  const opening=f.open(phase==='before-request'?'/events':'/delayed'),result=Promise.allSettled([opening]);
  if(phase==='before-request')await f.channelSeen;else await f.headerSeen;
  f.block(auth.promise);const started=Date.now();channel.resolve();f.releaseHeaders();
  const [outcome]=await result;assert.equal(outcome!.status,'rejected');assert.ok(Date.now()-started>=4500&&Date.now()-started<7000);
  const until=Date.now()+1000;while(f.backCount()&&Date.now()<until)await setImmediate();assert.equal(f.backCount(),0);
 }finally{f.revoke();auth.resolve();channel.resolve();f.releaseHeaders();await f.close();}
});
test('HTTP Apps stream: 64 pending authorizations include abandoned work',{timeout:8000},async()=>{
 const f=await fixture(),pending=deferred(),controller=new AbortController();let requests:ReturnType<typeof f.open>[]=[];
 try{
  f.block(pending.promise);requests=Array.from({length:64},()=>f.open('/events',{},controller.signal));const results=Promise.allSettled(requests);await f.pending64;
  const excess=await f.open();assert.equal(excess.statusCode,429);excess.resume();assert.equal(f.connections(),0);
  controller.abort();await results;const afterAbort=await f.open();assert.equal(afterAbort.statusCode,429);afterAbort.resume();
 }finally{f.revoke();pending.resolve();await Promise.allSettled(requests);await f.close();}
});
test('HTTP Apps stream: active quota and cancellation release Channel; late channel is discarded',{timeout:10000},async()=>{
 const f=await fixture(),pending=deferred(),controller=new AbortController();
 try{
  const streams=await Promise.all(Array.from({length:64},()=>f.open()));for(const res of streams)res.resume();assert.equal(f.connections(),64);
  const excess=await f.open();assert.equal(excess.statusCode,429);excess.resume();assert.equal(f.connections(),64);
  const ended=streams.map(closed);for(const res of streams)res.destroy();await Promise.all(ended);
  // Just wait for the actual closing events, no arbitrary sleeps.
  const until=Date.now()+2000;while(f.backCount()&&Date.now()<until)await setImmediate();assert.equal(f.backCount(),0);
  f.blockConnect(pending.promise);const opening=f.open('/events',{},controller.signal),result=Promise.allSettled([opening]);
  while(f.connections()<65)await setImmediate();controller.abort();await result;pending.resolve();
  const deadline=Date.now()+2000;do{await setImmediate();}while(f.backCount()&&Date.now()<deadline);assert.equal(f.backCount(),0);
 }finally{pending.resolve();await f.close();}
});
test('HTTP Apps stream: cumulative ceiling16MiB aborts response and upstream',{timeout:8000},async()=>{
 const f=await fixture();try{const res=await f.open('/oversize');let bytes=0;res.on('data',b=>{bytes+=b.length;});await closed(res);assert.ok(bytes>0&&bytes<=(16<<20));assert.equal(res.complete,false);const until=Date.now()+2000;while(f.backCount()&&Date.now()<until)await setImmediate();assert.equal(f.backCount(),0);}finally{await f.close();}
});
