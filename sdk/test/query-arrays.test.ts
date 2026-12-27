import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkspaceClient} from '../src/index.ts';
import type {QueryParameters} from '../src/index.ts';
import {startFakeServer,json,TOKEN} from './fake-server.ts';

test('repeatable query: preserves values, commas and escapes without joining arrays',async()=>{
 const server=await startFakeServer((req,res)=>{const q=new URL(req.url,'http://fixture.invalid').searchParams;json(res,200,{owners:q.getAll('owners'),domains:q.getAll('domains'),tags:q.getAll('tagAny'),limit:q.get('limit'),keep:q.get('keep')});});
 try{
  const client=new WorkspaceClient({host:server.url,token:TOKEN,env:{}});
  const query={owners:['ana','bob'],domains:['Finance,Sales','Ops'],tagAny:['domain\\:finance:approved,yes','path\\\\name'],limit:2};
  const result=await client.apiClient.do('GET','/v1/search?owners=old&limit=99&keep=1',{query});
  assert.deepEqual(result,{owners:query.owners,domains:query.domains,tags:query.tagAny,limit:'2',keep:'1'});
  assert.equal(server.seen.length,1);
 }finally{await server.close();}
});

test('invalid query: empty or nested array does not turn call without filter',async()=>{
 const server=await startFakeServer((_req,res)=>json(res,200,{}));
 try{
  const client=new WorkspaceClient({host:server.url,token:TOKEN,env:{}});
  for(const query of [{owners:[]},{owners:[['ana']]},{owners:[undefined]},{owners:Array(1)},{limit:Infinity}] as unknown as QueryParameters[]){
   await assert.rejects(()=>client.apiClient.do('GET','/v1/search',{query}),TypeError);
  }
  assert.equal(server.seen.length,0);
 }finally{await server.close();}
});
