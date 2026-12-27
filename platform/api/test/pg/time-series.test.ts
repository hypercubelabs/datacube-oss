import test from 'node:test';
import assert from 'node:assert/strict';
import {A,WS1,buildWorld} from './world.ts';

test('HTTP time series authenticate and does not disclose nonexistent configuration',async()=>{
 const w=await buildWorld();
 try{
  const body={from:'2026-10-29T09:00:00Z',to:'2026-10-29T17:00:00Z'};
  const send=(token:string|null,payload:unknown)=>w.fastify.inject({method:'POST',url:'/v1/objects/unit:unknown/time-series/humidity/query',headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},payload:JSON.stringify(payload)});
  assert.equal((await send(null,body)).statusCode,401);
  const token=await w.token({sub:'ana',tenant:A,workspace:WS1});assert.equal((await send(token,body)).statusCode,404);
  assert.equal((await send(token,{})).statusCode,400);assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
