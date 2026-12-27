import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {startFakeServer,json,problem,TOKEN} from '../../sdk/test/fake-server.ts';

const ref=(kind:string,id:string)=>({tenantId:'tenant-a',workspaceId:'ws-a',kind,id,version:'v1'});
const object={resource:ref('object','o1'),typeId:'type1',objectId:'o1',revision:2,sourceSnapshot:{resource:ref('dataset','d1'),snapshotId:'s1',digest:`sha256:${'a'.repeat(64)}`}};
async function connection(host:string){
 const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../dist/bin.js',import.meta.url)),'mcp'],env:{DATACUBE_HOST:host,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-mcp-test-config'},stderr:'pipe'});
 let stderr='';transport.stderr?.on('data',chunk=>{stderr+=String(chunk);});
 const client=new Client({name:'datacube-contract-test',version:'1.0.0'});
 await client.connect(transport);
 return {client,transport,stderr:()=>stderr};
}

test('MCP studio: closed contract, fixed identity, uncaffed revocation and unaccredited exit',async()=>{
 let revoked=false;
 const api=await startFakeServer((req,res)=>{
  assert.equal(req.headers.authorization,`Bearer ${TOKEN}`);
  if(revoked)return json(res,403,{...problem(403,'FORBIDDEN'),detail:`private detail ${TOKEN}`});
  if(req.url.startsWith('/v1/search'))return json(res,200,{items:[{title:`data ${TOKEN}`}],nextCursor:null});
  if(req.url==='/v1/objects/o1')return json(res,200,{object,properties:{},state:'fresh',policyVersion:'p1'});
  return json(res,404,problem(404,'NOT_FOUND'));
 });
 const c=await connection(api.url);
 try{
  const tools=await c.client.listTools();
  assert.equal(tools.tools.length,9);
  assert.ok(tools.tools.every(t=>!/(approve|execute|delete|shell)/.test(t.name)));
  const call=(name:string,args:Record<string,unknown>)=>c.client.callTool({name,arguments:args});
  const search=await call('datacube_catalog_search',{q:'demo'});
  assert.equal(search.isError,false);assert.ok(!JSON.stringify(search).includes(TOKEN));
  const before=api.seen.length;
  const invalid=await call('datacube_catalog_search',{q:'demo',host:'https://evil.invalid',token:TOKEN});
  assert.equal(invalid.isError,true);assert.equal(api.seen.length,before);
  assert.equal((await call('datacube_object_get',{id:'o1'})).isError,false);
  revoked=true;
  const denied=await call('datacube_object_get',{id:'o1'});
  assert.equal(denied.isError,true);assert.ok(!JSON.stringify(denied).includes(TOKEN));assert.ok(!JSON.stringify(denied).includes('private detail'));
  assert.equal(api.seen.filter(r=>r.url==='/v1/objects/o1').length,2);
  assert.ok(!c.stderr().includes(TOKEN));
 }finally{await c.client.close();await api.close();}
});

test('MCP proposed uses current references, stable key and never approves; SQL does not repeat POST in failure',async()=>{
 let unavailable=false;
 const api=await startFakeServer((req,res)=>{
  if(req.url==='/v1/action-definitions/a1')return json(res,200,{ref:ref('action','a1'),rules:[]});
  if(req.url==='/v1/objects/o1')return json(res,200,{object,properties:{},state:'fresh',policyVersion:'p1'});
  if(req.url==='/v1/action-proposals')return json(res,201,{ref:ref('proposal','p1'),state:'pending'});
  if(req.url==='/v1/queries:save')return unavailable?json(res,503,problem(503,'UNAVAILABLE')):json(res,201,{ref:ref('query','q1')});
  if(req.url==='/v1/queries')return json(res,202,{ref:ref('run','r1'),state:'succeeded'});
  if(req.url.startsWith('/v1/results/r1'))return json(res,200,{columns:[],rows:[],nextCursor:null});
  return json(res,404,problem(404,'NOT_FOUND'));
 });
 const c=await connection(api.url);
 try{
  const p=await c.client.callTool({name:'datacube_action_propose',arguments:{definitionId:'a1',requestKey:'intent-1',values:{reason:{type:'string',value:'demo'}},objects:{target:'o1'}}});
  assert.equal(p.isError,false);
  const post=api.seen.find(r=>r.url==='/v1/action-proposals')!;
  assert.equal(post.headers['idempotency-key'],'intent-1');
  assert.deepEqual(JSON.parse(post.body),{definition:ref('action','a1'),input:{},readSet:[object],inputs:[{reason:{type:'string',value:'demo'},target:{object}}]});
  assert.ok(api.seen.every(r=>!/(approvals|invocations)/.test(r.url)));
  const invalid=await c.client.callTool({name:'datacube_sql_query',arguments:{statement:'select $x',parameters:{x:{type:'integer',value:'1'}}}});
  assert.equal(invalid.isError,true);assert.equal(api.seen.filter(r=>r.url==='/v1/queries:save').length,0);
  const sql=await c.client.callTool({name:'datacube_sql_query',arguments:{statement:'select 1',limit:1}});
  assert.equal(sql.isError,false);assert.match(JSON.stringify(sql),/r1/);
  const save=JSON.parse(api.seen.find(r=>r.url==='/v1/queries:save')!.body);assert.equal(save.sql,'select 1');
  const run=JSON.parse(api.seen.find(r=>r.url==='/v1/queries')!.body);assert.deepEqual(run.budget.egressHosts,[]);assert.equal(run.budget.maxCalls,0);
  unavailable=true;
  const failed=await c.client.callTool({name:'datacube_sql_query',arguments:{statement:'select 2'}});
  assert.equal(failed.isError,true);
  assert.equal(api.seen.filter(r=>r.url==='/v1/queries:save').length,2);
  assert.equal(api.seen.filter(r=>r.url==='/v1/queries').length,1);
 }finally{await c.client.close();await api.close();}
});

test('MCP cancels HTTP before the next POST, refuses competition and limits output',async()=>{
 let release!:()=>void;let entered!:()=>void;
 const ready=new Promise<void>(resolve=>{entered=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 const api=await startFakeServer((req,res)=>{
  if(req.url==='/v1/queries:save'){entered();void held.then(()=>json(res,201,{ref:ref('query','q1')}));return;}
  if(req.url.startsWith('/v1/search'))return json(res,200,{items:[{text:'x'.repeat(1024**2)}]});
  return json(res,404,problem(404,'NOT_FOUND'));
 });
 const c=await connection(api.url);
 try{
  const controller=new AbortController();
  const pending=c.client.callTool({name:'datacube_sql_query',arguments:{statement:'select 1'}},{signal:controller.signal}).catch(error=>error);
  await ready;
  const busy=await c.client.callTool({name:'datacube_object_get',arguments:{id:'o1'}});
  assert.equal(busy.isError,true);assert.match(JSON.stringify(busy),/Another tool/);
  controller.abort();await pending;
  // Negative return confirms that the server has filed the cancellation notification.
  let large;
  for(let i=0;i<20;i++){
   large=await c.client.callTool({name:'datacube_catalog_search',arguments:{}});
   if(!JSON.stringify(large).includes('Another tool'))break;
   await new Promise(resolve=>setTimeout(resolve,10));
  }
  release();
  assert.equal(large!.isError,true);assert.match(JSON.stringify(large),/exceeds 1 MiB/);
  assert.ok(api.seen.every(r=>r.url!=='/v1/queries'));
  assert.ok(api.seen.every(r=>r.url!=='/v1/objects/o1'));
 }finally{release();await c.client.close();await api.close();}
});

test('MCP accepts legacy handshake and stdout contains only JSON-RPC',async()=>{
 const child=spawn(process.execPath,[fileURLToPath(new URL('../dist/bin.js',import.meta.url)),'mcp'],{windowsHide:true,env:{...process.env,DATACUBE_HOST:'http://127.0.0.1:1',DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-mcp-test-config'},stdio:['pipe','pipe','pipe']});
 let output='',stderr='';child.stdout.on('data',chunk=>{output+=String(chunk);});child.stderr.on('data',chunk=>{stderr+=String(chunk);});
 const response=new Promise<void>((resolve,reject)=>{
  const timeout=setTimeout(()=>{child.kill();reject(new Error('legacy initialize timeout'));},5000);
  child.stdout.on('data',()=>{if(output.includes('\n')){clearTimeout(timeout);resolve();}});
  child.once('error',reject);
 });
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'legacy-test',version:'1'}}})+'\n');
 try{await response;const lines=output.trim().split('\n').map(line=>JSON.parse(line));assert.equal(lines[0].result.protocolVersion,'2025-11-25');assert.equal(lines[0].id,1);assert.ok(!output.includes(TOKEN));assert.ok(!stderr.includes(TOKEN));}
 finally{const closed=new Promise(resolve=>child.once('exit',resolve));child.stdin.end();await closed;}
});
