// Isolation and resource channel privacy contracts; no simulated query counts as actual SQL proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait,setImmediate as turn} from 'node:timers/promises';
import {createAppResourceRequests} from '../../src/app-resources.ts';
import type {AppResourceTarget,AppSqlResult} from '../../src/app-resources.ts';
import {HostedResourceError,lakebaseResult} from '../../../../platform/apps/src/hosted-resources.ts';

const target={tenant:'own',workspace:'default',app:'own-app',deployment:'own-deployment',generation:1};
const input=Buffer.from(JSON.stringify({operation:'sql.query',resource:'sql-warehouse',sql:'SELECT 7'}));
const result:AppSqlResult={columns:[{name:'value',type:'INTEGER'}],rows:[[7]],truncated:false};
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};};
const settled=async()=>{await turn();await turn();};

test('identidade/URL/warehouse refusal on payload and delivers only the trusted Instance context',async()=>{
 const output:any[]=[],seen:Readonly<AppResourceTarget>[]=[],queue=createAppResourceRequests({authorize:async t=>{seen.push(t);return true;},query:async t=>{seen.push(t);return result;}});
 const source={...target},session=queue.attach(source,(_id,b)=>output.push(JSON.parse(b.toString())),()=>true);source.tenant='other';
 for(const field of ['tenant','workspace','app','deployment','generation','subject','warehouse','url'])session.request(1,Buffer.from(JSON.stringify({...JSON.parse(input.toString()),[field]:'other'})));
 assert.equal(seen.length,0);assert.ok(output.every(r=>r.code==='invalid_request'));
 output.length=0;session.request(2,input);await settled();
 assert.deepEqual(output,[{ok:true,value:result}]);assert.equal(seen.length,3);
 assert.ok(seen.every(t=>t.tenant==='own'&&t.app==='own-app'&&t.generation===1&&Object.isFrozen(t)));
 queue.close();
});

test('revocation between start and result cuts data; port error is never exported',async()=>{
 let allowed=true;const query=deferred<AppSqlResult>(),output:any[]=[];
 const queue=createAppResourceRequests({authorize:async()=>allowed,query:()=>query.promise});
 const session=queue.attach(target,(_id,b)=>output.push(JSON.parse(b.toString())),()=>true);
 session.request(1,input);await settled();allowed=false;query.resolve(result);await settled();
 assert.deepEqual(output,[{ok:false,code:'forbidden'}]);queue.close();
 const errors:any[]=[],broken=createAppResourceRequests({authorize:async()=>true,query:async()=>{throw Error('private SQL, token and host details');}});
 broken.attach(target,(_id,b)=>errors.push(JSON.parse(b.toString())),()=>true).request(1,input);await settled();
 assert.deepEqual(errors,[{ok:false,code:'unavailable'}]);broken.close();
});

test('timeout and redeploy do not release yet pending work slots; global quota is also limited',async()=>{
 const blocked=deferred<boolean>(),output:any[]=[],queue=createAppResourceRequests({authorize:()=>blocked.promise,query:async()=>result},{timeoutMs:10});
 const first=queue.attach(target,(_id,b)=>output.push(JSON.parse(b.toString())),()=>true);
 for(let id=1;id<=8;id++)first.request(id,input);await wait(25);
 assert.equal(queue.pending(),8);assert.equal(output.filter(r=>r.code==='timeout').length,8);
 first.close();const replacement=queue.attach({...target,deployment:'new',generation:2},(_id,b)=>output.push(JSON.parse(b.toString())),()=>true);
 replacement.request(9,input);assert.equal(output.at(-1).code,'quota_exceeded');
 for(let app=0;app<3;app++){const session=queue.attach({...target,app:'another-'+app},()=>{},()=>true);for(let id=1;id<=8;id++)session.request(id,input);}
 assert.equal(queue.pending(),32);
 queue.attach({...target,app:'last'},(_id,b)=>output.push(JSON.parse(b.toString())),()=>true).request(1,input);assert.equal(output.at(-1).code,'quota_exceeded');
 blocked.resolve(true);await settled();assert.equal(queue.pending(),0);assert.equal(output.filter(r=>r.ok).length,0);queue.close();
});

test('cancellation, stop and late response do not return data or confuse IDs in use',async()=>{
 const pending=deferred<AppSqlResult>(),output:any[]=[];let signal:AbortSignal|undefined,calls=0,alive=true;
 const queue=createAppResourceRequests({authorize:async()=>true,query:async(_t,_r,s)=>{signal=s;calls++;return pending.promise;}});
 const session=queue.attach(target,(_id,b)=>output.push(JSON.parse(b.toString())),()=>alive);
 session.request(1,input);await settled();session.cancel(1);session.request(1,input);assert.equal(calls,1);assert.equal(signal?.aborted,true);assert.equal(queue.pending(),1);
 alive=false;session.close();pending.resolve(result);await settled();assert.deepEqual(output,[]);assert.equal(queue.pending(),0);queue.close();
});

test('result only contains limited columns and JSON cells, without arbitrary object or data above 64KiB',async()=>{
 for(const value of [{...result,rows:[[{credential:'private'}]]},{...result,rows:[[Infinity]]},{...result,rows:Array.from({length:3},()=>['x'.repeat(32768)])}]){
  const output:any[]=[],queue=createAppResourceRequests({authorize:async()=>true,query:async()=>value as AppSqlResult});
  queue.attach(target,(_id,b)=>{assert.ok(b.length<=65536);output.push(JSON.parse(b.toString()));},()=>true).request(1,input);await settled();
  assert.deepEqual(output,[{ok:false,code:'result_too_large'}]);queue.close();
 }
});

test('volume conserves quota during physical reading, isolates handsles and clears memory when stopping',async()=>{
 const work=deferred<void>(),held=Buffer.alloc(40000,1),seen:Buffer[]=[];
 const capture={volumeId:'owned-volume',path:'payload.bin',version:1};
 const queue=createAppResourceRequests({
  authorize:async()=>false,query:async()=>result,
  volume:{
   authorize:async()=>true,list:async()=>({items:[],nextCursor:null}),
   async read(t){
    if(t.app===target.app){await work.promise;seen.push(held);return {capture,bytes:held,sha256:'fixture',contentType:'application/octet-stream'};}
    const bytes=Buffer.alloc(20,2);seen.push(bytes);return {capture,bytes,sha256:'fixture',contentType:'application/octet-stream'};
   },
  },
 });
 const firstOut:any[]=[],otherOut:any[]=[],thirdOut:any[]=[],replacementOut:any[]=[];
 const first=queue.attach(target,(_id,b)=>firstOut.push(JSON.parse(b.toString())),()=>true);
 const other=queue.attach({...target,app:'other'},(_id,b)=>otherOut.push(JSON.parse(b.toString())),()=>true);
 const third=queue.attach({...target,app:'third'},(_id,b)=>thirdOut.push(JSON.parse(b.toString())),()=>true);
 const replacement=queue.attach({...target,generation:2,deployment:'next'},(_id,b)=>replacementOut.push(JSON.parse(b.toString())),()=>true);
 const open=Buffer.from(JSON.stringify({operation:'volume.open',resource:'volume',path:'payload.bin'}));
 first.request(1,open);await settled();first.close();
 other.request(1,open);await settled();
 third.request(1,open);replacement.request(1,open);await settled();
 assert.deepEqual(thirdOut,[{ok:false,code:'quota_exceeded'}]);assert.deepEqual(replacementOut,[{ok:false,code:'quota_exceeded'}]);
 third.request(2,Buffer.from(JSON.stringify({operation:'volume.read',resource:'volume',handle:otherOut[0].value.handle,offset:0})));
 await settled();assert.deepEqual(thirdOut[1],{ok:false,code:'forbidden'});
 work.resolve();await settled();
 assert.equal(firstOut.length,0);assert.ok(held.every(byte=>byte===0));
 third.request(3,open);await settled();assert.equal(thirdOut[2]?.ok,true);
 queue.close();assert.ok(seen.every(bytes=>bytes.every(byte=>byte===0)));
});

test('database feature: expected errors reach the App with clear code; only query_failed takes Postgres message',async()=>{
 const run=async(error:Error)=>{const out:any[]=[],queue=createAppResourceRequests({authorize:async()=>true,query:async()=>{throw error;}});
  queue.attach(target,(_id,b)=>out.push(JSON.parse(b.toString())),()=>true).request(1,input);await settled();queue.close();return out;};
 assert.deepEqual(await run(new HostedResourceError('compute_suspended')),[{ok:false,code:'compute_suspended'}]);
 assert.deepEqual(await run(new HostedResourceError('not_found')),[{ok:false,code:'not_found'}]);
 assert.deepEqual(await run(new HostedResourceError('query_failed','permission denied for table t')),[{ok:false,code:'query_failed',message:'permission denied for table t'}]);
 assert.deepEqual(await run(new HostedResourceError('unavailable')),[{ok:false,code:'unavailable'}]);
});

test('lakebaseResult: Same shape as bridge, cuts lines, cells and bytes and truncated mark',()=>{
 const col=[{name:'a',type:'text'}];
 assert.deepEqual(lakebaseResult({columns:col,rows:[['x'],[null]],truncated:false}),{columns:col,rows:[['x'],[null]],truncated:false});
 const many=lakebaseResult({columns:col,rows:Array.from({length:1200},()=>['x']),truncated:false});
 assert.equal(many.rows.length,1000);assert.equal(many.truncated,true);
 const wide=lakebaseResult({columns:col,rows:Array.from({length:30},()=>['y'.repeat(5000)]),truncated:false});
 assert.ok(wide.rows.length<30&&wide.truncated);assert.ok(Buffer.byteLength(JSON.stringify({ok:true,value:wide}))<=65536);
 assert.equal(lakebaseResult({columns:col,rows:[['z'.repeat(40000)]],truncated:false}).rows[0]![0]!.toString().length,32768);
});
