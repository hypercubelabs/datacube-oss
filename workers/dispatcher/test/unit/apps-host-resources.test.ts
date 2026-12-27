// Real installer installation of the reconciler with replaced DB/Docker ports; it is not SQL data proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createAppsHost} from '../../src/apps-host.ts';
import {appProfileFromAdapter} from '../../src/app-profiles.ts';
import type {Database} from '../../../../platform/db/src/index.ts';
import type {Attached,DockerClient} from '../../src/docker-client.ts';
import {RESOURCE_REQUEST,RESOURCE_REPLY} from '../../src/app-resources.ts';
import {channelClient,channelKeyFrom} from '../../../../platform/apps/src/hosted-channel.ts';
import type {AddressInfo,Socket} from 'node:net';
const {Pool}=createRequire(new URL('../../../../platform/package.json',import.meta.url))('pg');
const app='12345678-1234-5678-9012-123456789abc',deployment='23456789-1234-5678-9012-123456789abc';
const profile=appProfileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/apps/apps-node/adapter.json',import.meta.url),'utf8')),fileURLToPath(new URL('../../../../',import.meta.url)));
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};};
function frame(kind:number,id=0,payload=Buffer.alloc(0)){const b=Buffer.alloc(9+payload.length);b[0]=kind;b.writeUInt32BE(id,1);b.writeUInt32BE(payload.length,5);payload.copy(b,9);return b;}
for(const enabled of [true,false])test(enabled?'RPC da Instance: troca de geração durante query recusa resultado':'RPC sem porta: frame do child é recusado e Instance retirada',{timeout:8000},async()=>{
 const original=Pool.prototype.query,ready=deferred<void>(),answer=deferred<any>(),started=deferred<void>(),query=deferred<any>(),closed=deferred<void>(),removed=deferred<void>(),stop=new AbortController();
 let emit:Parameters<Attached['onData']>[0]=()=>{},generation=1;
 const row={tenant_id:'own',workspace_id:'default',app_id:app,generation:1,desired_state:'running',target_deployment_id:deployment,active_deployment_id:null,compute_state:'STARTING'};
 Pool.prototype.query=async()=>({rows:[{tenant_id:'own'}]});
 const db={withTenant:async(tenant:string,work:(s:any)=>Promise<unknown>)=>{assert.equal(tenant,'own');return work({query:async(sql:string,p:any[])=>{
  if(sql.startsWith('SELECT tenant_id,workspace_id'))return {rows:[row]};
  if(sql.startsWith('SELECT d.runtime'))return {rows:[{runtime:'node',command:['node','app.js'],env:{},env_refs:enabled?{WAREHOUSE_ID:'sql-warehouse'}:{},files:[{path:'app.js',content:'eA=='}]}]};
  if(sql.startsWith('UPDATE aplicacoes.hosted_apps')){if(p[4]==='ACTIVE')ready.resolve();return {rows:[{app_id:app}]};}
  if(sql.startsWith('SELECT 1 FROM aplicacoes.hosted_apps')){assert.deepEqual(p,['own','default',app,1,deployment]);return {rows:generation===1?[{}]:[]};}
  if(sql.startsWith('UPDATE aplicacoes.hosted_app_deployments')||sql.startsWith('DELETE FROM aplicacoes.hosted_app_logs'))return {rows:[]};
  throw Error('unexpected fixture query');
 }});}} as unknown as Database;
 const client={create:async()=> 'own-instance',attach:async()=>({send(b:Buffer){if(b[0]===RESOURCE_REPLY)answer.resolve(JSON.parse(b.subarray(9).toString()));else if(b[0]!==undefined&&b[0]>=48&&b[0]<=57){const end=b.indexOf(10),length=Number(b.subarray(0,end).toString()),job=JSON.parse(b.subarray(end+1,end+1+length).toString());assert.equal(job.resources,enabled?true:undefined);assert.deepEqual(job.env,enabled?{WAREHOUSE_ID:'pool-real'}:{});emit('stdout',frame(16));}},onData(fn:typeof emit){emit=fn;},closed:closed.promise,destroy(){closed.resolve();}} as Attached),start:async()=>{},remove:async()=>{removed.resolve();}} as unknown as DockerClient;
 const seen:any[]=[];
 const resourcePort={environment:async(t:any,refs:any)=>{seen.push(t);assert.deepEqual(refs,{WAREHOUSE_ID:'sql-warehouse'});return {values:{WAREHOUSE_ID:'pool-real'},secrets:{},secretVersions:[]};},authorize:async(t:any)=>{seen.push(t);return true;},query:async(t:any)=>{seen.push(t);started.resolve();return query.promise;}};
 const host=createAppsHost({db,systemUrl:'postgresql://unused.invalid/resource-fixture',worker:'resource-fixture',client,profiles:[profile],limits:{memoryBytes:268435456,nanoCpus:1_000_000_000},maxRunning:1,endpoint:{host:'127.0.0.1',port:0},policyKey:Buffer.alloc(32,1),...(enabled?{resources:resourcePort}:{})});
 const running=host.run(stop.signal);
 try{
  await ready.promise;
  emit('stdout',frame(RESOURCE_REQUEST,1,Buffer.from(JSON.stringify({operation:'sql.query',resource:'sql-warehouse',sql:'SELECT 7'}))));
  if(!enabled){await removed.promise;assert.equal(seen.length,0);return;}
  await started.promise;
  generation=2;query.resolve({columns:[{name:'private',type:'INTEGER'}],rows:[[7]],truncated:false});
  assert.deepEqual(await answer.promise,{ok:false,code:'forbidden'});
  assert.ok(seen.every(t=>t.tenant==='own'&&t.workspace==='default'&&t.app===app&&t.deployment===deployment&&t.generation===1));
 }finally{stop.abort();await running;await host.close();Pool.prototype.query=original;}
});

// Return of independent RPC SQL authorization. The instance needs to lose entrance
// and streams even if the application does not make any queries.
for(const mode of ['bootstrap','revoked','dependency','enumeration'] as const)test('Instance Authority without SQL:'+mode,{timeout:8000},async()=>{
 const original=Pool.prototype.query,ready=deferred<void>(),removed=deferred<void>(),closed=deferred<void>(),stop=new AbortController();
 let emit:Parameters<Attached['onData']>[0]=()=>{},permitted=mode!=='bootstrap',sent=0,checks=0,failedEnumeration=false;
 const row={tenant_id:'own',workspace_id:'default',app_id:app,generation:1,desired_state:'running',target_deployment_id:deployment,active_deployment_id:null as string|null,compute_state:'STARTING'};
 Pool.prototype.query=async()=>{if(failedEnumeration)throw Error('fixture unavailable');return {rows:[{tenant_id:'own'}]};};
 const db={withTenant:async(tenant:string,work:(s:any)=>Promise<unknown>)=>{
  assert.equal(tenant,'own');return work({query:async(sql:string,p:any[])=>{
   if(sql.startsWith('SELECT tenant_id,workspace_id'))return {rows:[{...row}]};
   if(sql.startsWith('SELECT d.runtime'))return {rows:[{runtime:'node',command:['node','app.js'],env:{},files:[]}]};
   if(sql.startsWith('UPDATE aplicacoes.hosted_apps')){
    row.compute_state=p[4];if(p[4]==='ACTIVE'){row.active_deployment_id=deployment;ready.resolve();}return {rows:[{app_id:app}]};
   }
   if(sql.startsWith('SELECT 1 FROM aplicacoes.hosted_apps'))return {rows:row.compute_state==='ACTIVE'?[{}]:[]};
   if(sql.startsWith('UPDATE aplicacoes.hosted_app_deployments'))return {rows:[]};
   throw Error('unexpected fixture query');
  }});
 }} as unknown as Database;
 const client={listManaged:async()=>[],create:async()=> 'own-instance',attach:async()=>({
  send(bytes:Buffer){const kind=bytes[0];if(kind!==undefined&&kind>=48&&kind<=57){sent++;emit('stdout',frame(16));}},
  onData(fn:typeof emit){emit=fn;},closed:closed.promise,destroy(){closed.resolve();},
 } as Attached),start:async()=>{},remove:async()=>{removed.resolve();stop.abort();}} as unknown as DockerClient;
 const target={tenant:'own',workspace:'default',app,deployment,generation:1},key=Buffer.alloc(32,1);
 const host=createAppsHost({db,systemUrl:'postgresql://unused.invalid/revalidation-fixture',worker:'revalidation-fixture',client,profiles:[profile],limits:{memoryBytes:268435456,nanoCpus:1e9},maxRunning:1,endpoint:{host:'127.0.0.1',port:0},policyKey:key,resources:{
  async validate(actual){checks++;assert.deepEqual(actual,target);if(mode==='dependency'&&!permitted)throw Error('fixture unavailable');return permitted;},
  async reconcile(){if(mode==='dependency'&&!permitted)throw Error('fixture SQL recovery failed');},
  async authorize(){assert.fail('nenhuma chamada SQL');},async query(){assert.fail('nenhuma chamada SQL');},
 }});
 let stream:Socket|undefined;let running:Promise<void>|undefined;
 try{
  await host.recover();running=host.run(stop.signal);
  if(mode==='bootstrap'){
   await removed.promise;await running;assert.equal(sent,0);assert.equal(checks,1);assert.equal(row.compute_state,'ERROR');return;
  }
  await ready.promise;
  const api=channelClient({host:'127.0.0.1',port:(host.address() as AddressInfo).port},channelKeyFrom(key));
  const channelTarget={tenant:target.tenant,workspace:target.workspace,app,deployment};
  stream=(await api.connect(channelTarget,'http-stream'))??undefined;assert.ok(stream);
  const disconnected=new Promise<void>(resolve=>stream!.once('close',resolve));
  permitted=false;failedEnumeration=mode==='enumeration';
  if(mode!=='enumeration')assert.equal(await api.connect(channelTarget),null,'new entry refuses access revoked');
  await removed.promise;await disconnected;
  assert.equal(sent,1);assert.ok(stream.destroyed);assert.ok(checks>=2);
  assert.equal(await api.connect(channelTarget),null);
 }finally{stream?.destroy();stop.abort();if(running)await running;await host.close();Pool.prototype.query=original;}
});
