import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createHmac} from 'node:crypto';
import {signChannel,verifyChannel,channelClient,readLine} from '../../src/hosted-channel.ts';
const key=Buffer.alloc(32,7),target={tenant:'own',workspace:'default',app:'12345678-1234-5678-9012-123456789abc',deployment:'23456789-1234-5678-9012-123456789abc'};
test('Channel Apps: legacy preserved; HTTP/WS exceptions require closed field within the signed preamble',()=>{
 const plain=verifyChannel(key,signChannel(key,{op:'connect',...target},1000).trim(),1000);assert.equal(plain?.op,'connect');assert.ok(plain&&!Object.hasOwn(plain,'transport'));
 const ws=verifyChannel(key,signChannel(key,{op:'connect',...target,transport:'websocket'},1000).trim(),1000);assert.ok(ws?.op==='connect'&&ws.transport==='websocket');
 const stream=verifyChannel(key,signChannel(key,{op:'connect',...target,transport:'http-stream'},1000).trim(),1000);assert.ok(stream?.op==='connect'&&stream.transport==='http-stream');
 for(const extra of [{transport:'tcp'},{transport:null},{transport:'websocket',extra:true},{transport:'http-stream',extra:true}]){
  const body=Buffer.from(JSON.stringify({v:1,op:'connect',...target,exp:31000,nonce:'1'.repeat(32),...extra})).toString('base64url');
  const signature=createHmac('sha256',key).update(body).digest('base64url');assert.equal(verifyChannel(key,body+'.'+signature,1000),null);
 }
 for(const transport of ['websocket','http-stream'] as const){const signed=signChannel(key,{op:'connect',...target,transport},1000).trim();assert.equal(verifyChannel(Buffer.alloc(32,8),signed,1000),null);}
});
test('Channel Apps: Real client leads to signed selection HTTP/WS; legacy gets no exception',async()=>{
 const seen:(string|undefined)[]=[],sockets=new Set<net.Socket>();
 const server=net.createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy());void(async()=>{
  const {line,rest}=await readLine(socket,1000);assert.equal(rest.length,0);const request=verifyChannel(key,line);assert.ok(request?.op==='connect');seen.push(request.transport);socket.end('OK\n');
 })().catch(()=>socket.destroy());});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const client=channelClient({host:'127.0.0.1',port:(server.address() as net.AddressInfo).port},key);
 try{for(const transport of [undefined,'websocket','http-stream'] as const){const socket=await client.connect(target,transport);assert.ok(socket);socket.destroy();}assert.deepEqual(seen,[undefined,'websocket','http-stream']);}
 finally{for(const socket of sockets)socket.destroy();await new Promise<void>((r,reject)=>server.close(e=>e?reject(e):r()));}
});

test('Apps Channel: SSE capabilities and features are boolean; legacy peer remains legible',async()=>{
 let flag:unknown=undefined,feature='eventStream';const sockets=new Set<net.Socket>();
 const server=net.createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy());void(async()=>{
  const {line}=await readLine(socket,1000);assert.equal(verifyChannel(key,line)?.op,'info');socket.end(JSON.stringify({runtimes:[],memoryBytes:268435456,nanoCpus:1_000_000_000,maxRunning:1,running:0,...(flag===undefined?{}:{[feature]:flag})})+'\n');
 })().catch(()=>socket.destroy());});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const client=channelClient({host:'127.0.0.1',port:(server.address() as net.AddressInfo).port},key);
 try{for(const name of ['eventStream','resources'] as const){feature=name;for(const value of [undefined,false,true]){flag=value;assert.equal((await client.info())[name],value);}flag='true';await assert.rejects(()=>client.info(),/channel_info_invalid/);}}
 finally{for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
