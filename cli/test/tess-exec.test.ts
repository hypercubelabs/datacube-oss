import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {run} from '../src/main.ts';
import {startFakeServer,json,problem,TOKEN} from '../../sdk/test/fake-server.ts';
const message={id:'m1',prompt:'Pedidos?',answer:'Consulta preparada',sql:'SELECT id FROM pedidos',queryId:'q1',run:{kind:'run',id:'r1'},result:null,feedback:null,createdAt:'2030-01-01T00:00:00Z'};
async function invoke(host:string,args:string[]){let stdout='',stderr='';const code=await run(args,{stdout:t=>{stdout+=t;},stderr:t=>{stderr+=t;},env:{DATACUBE_HOST:host,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},stdin:Readable.from([])});return {stdout,stderr,code};}
test('script contract: texto/JSON without TUI, revision/key in the requests and a single message',async()=>{
 const server=await startFakeServer((req,res)=>{
  if(req.url==='/v1/tess-agents?limit=2')return json(res,200,{items:[{ref:{id:'a1'}}],nextCursor:null});
  if(req.url==='/v1/tess-agents/a1')return json(res,200,{ref:{id:'a1'},revision:2},{etag:'"2"'});
  if(req.url==='/v1/tess-agents/a1/conversations')return json(res,201,{id:'c1',revision:1});
  if(req.url==='/v1/tess-agents/a1/conversations/c1')return json(res,200,{id:'c1',revision:1},{etag:'"1"'});
  return json(res,200,message);
 });
 try{
  assert.deepEqual(await invoke(server.url,['tess','exec','Pedidos?']),{stdout:'Consulta preparada\n',stderr:'',code:0});
  const result=await invoke(server.url,['tess','exec','Pedidos?','--agent','a1','--output','json']);assert.equal(result.code,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{agentId:'a1',conversationId:'c1',message});assert.equal(result.stderr,'');
  const posts=server.seen.filter(x=>x.method==='POST');assert.equal(posts.length,4);
  for(const post of posts){assert.ok(post.headers['idempotency-key']);assert.equal(post.headers['if-match'],post.url.endsWith('/messages')?'"1"':'"2"');}
 }finally{await server.close();}
});
test('invalid/ambiguuous question does not create conversation; refusal returns1 without repeating or leaking token',async()=>{
 let refuse=false;
 const server=await startFakeServer((_req,res)=>refuse?json(res,503,{...problem(503,'dependency_unavailable'),message:TOKEN}):json(res,200,{items:[{ref:{id:'a1'}},{ref:{id:'a2'}}],nextCursor:null}));
 try{
  const empty=await invoke(server.url,['tess','exec','   ']);assert.equal(empty.code,1);assert.equal(server.seen.length,0);
  const ambiguous=await invoke(server.url,['tess','exec','Pedidos?']);assert.equal(ambiguous.code,1);assert.match(ambiguous.stderr,/--agent/);assert.equal(server.seen.filter(x=>x.method==='POST').length,0);
  refuse=true;const before=server.seen.length;const denied=await invoke(server.url,['tess','exec','Pedidos?','--agent','a1','-o','json']);assert.equal(denied.code,1);assert.equal(denied.stdout,'');assert.ok(!denied.stderr.includes(TOKEN));assert.equal(server.seen.length,before+1);
 }finally{await server.close();}
});
