import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceClient, collect } from '../src/index.ts';
import { startFakeServer,json,problem,TOKEN } from './fake-server.ts';
const message={id:'m1',prompt:'pergunta',answer:'Ação validada',sql:null,queryId:null,run:null,result:null,feedback:null,createdAt:'2030-01-01T00:00:00Z'};
const client=(host:string)=>new WorkspaceClient({host,token:TOKEN,env:{},retry:{maxRetries:4,baseDelayMs:1}});
const frame=(value:unknown)=>`data: ${JSON.stringify(value)}\r\n\r\n`;
test('Public SSE: incremental progress, divided UTF8, mensagem/done and same revision/key',async()=>{
 let release:()=>void=()=>{};const held=new Promise<void>(r=>{release=r;});
 const server=await startFakeServer((_req,res)=>{
  res.writeHead(200,{'content-type':'text/event-stream'});res.write(': heartbeat\r\n\r\n'+frame({type:'progress',stage:'model_pending'}));
  void held.then(()=>{const body=Buffer.from(frame({type:'message',message})+frame({type:'done'}));const split=body.indexOf(Buffer.from('ç'))+1;res.write(body.subarray(0,split));res.end(body.subarray(split));});
 });
 try{
  const iterator=client(server.url).tessAgents.sendMessageStream('a','c','pergunta',{etag:'"9"',idempotencyKey:'stable-key'});
  assert.deepEqual((await iterator.next()).value,{type:'progress',stage:'model_pending'});release();
  const rest=[];for await(const event of iterator)rest.push(event);
  assert.deepEqual(rest,[{type:'message',message},{type:'done'}]);
  assert.equal(server.seen.length,1);assert.equal(server.seen[0]!.headers['if-match'],'"9"');assert.equal(server.seen[0]!.headers['idempotency-key'],'stable-key');
 }finally{release();await server.close();}
});
test('Previous JSON works in the same writing; SSE refused, truncated and unknown never repeats',async()=>{
 for(const mode of ['json','refused','truncated','unknown','large'] as const){
  const server=await startFakeServer((_req,res)=>{
   if(mode==='json')return json(res,200,message);
   if(mode==='refused')return json(res,503,problem(503,'dependency_unavailable'));
   res.writeHead(200,{'content-type':'text/event-stream'});
   if(mode==='large')return void res.end('data: '+ 'x'.repeat(1024*1024+1));
   res.end(frame(mode==='truncated'?{type:'progress',stage:'saving'}:{type:'progress',stage:'private_dataset_name'}));
  });
  try{const result=()=>collect(client(server.url).tessAgents.sendMessageStream('a','c','p',{etag:'"1"'}));if(mode==='json')assert.deepEqual(await result(),[{type:'message',message},{type:'done'}]);else await assert.rejects(result());assert.equal(server.seen.length,1,mode);}
  finally{await server.close();}
 }
});
test('abort during wait closes the connection and does not repeat; SSE error is typed and mask secret',async()=>{
 let closed:()=>void=()=>{};const disconnected=new Promise<void>(r=>{closed=r;});
 const server=await startFakeServer((_req,res)=>{res.once('close',closed);res.writeHead(200,{'content-type':'text/event-stream'});res.write(frame({type:'progress',stage:'model_pending'}));});
 try{
  const controller=new AbortController(),iterator=client(server.url).tessAgents.sendMessageStream('a','c','p',{etag:'"1"',signal:controller.signal});
  await iterator.next();controller.abort();await assert.rejects(iterator.next());await disconnected;assert.equal(server.seen.length,1);
 }finally{await server.close();}
 const denied=await startFakeServer((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(frame({type:'error',problem:{...problem(404,'not_found'),message:TOKEN}}));});
 try{await assert.rejects(collect(client(denied.url).tessAgents.sendMessageStream('a','c','p',{etag:'"1"'})),(e:unknown)=>e instanceof Error&&!e.message.includes(TOKEN)&&'status' in e&&e.status===404);}
 finally{await denied.close();}
});

test('cancel GET suspend revision is immediate and never starts POST',async()=>{
 let received:()=>void=()=>{};const ready=new Promise<void>(r=>{received=r;});
 const server=await startFakeServer(()=>received());
 try{
  const controller=new AbortController();
  const pending=client(server.url).tessAgents.sendMessageStream('a','c','p',{signal:controller.signal}).next();
  await ready;controller.abort();
  await assert.rejects(Promise.race([pending,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('abort did not complete')),1000);t.unref();})]),{name:'AbortError'});
  assert.equal(server.seen.length,1);assert.equal(server.seen[0]!.method,'GET');
 }finally{await server.close();}
});
