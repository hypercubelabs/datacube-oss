// Private capacidade/isolamento contract: fixture lister with DB/Docker replaced, no extra product server.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {createAppsHost} from '../../src/apps-host.ts';
import type {DockerClient} from '../../src/docker-client.ts';
import type {Database} from '../../../../platform/db/src/index.ts';
import {channelClient,channelKeyFrom} from '../../../../platform/apps/src/hosted-channel.ts';

test('Apps dispatcher announces SSE via authenticated channel; gate closed or wrong key do not advertise',async()=>{
 let open=true;const policyKey=Buffer.alloc(32,7);
 const db={withTenant:async()=>{throw Error('unexpected database access');}} as unknown as Database;
 const client={listManaged:async()=>[],remove:async()=>{}} as unknown as DockerClient;
 const host=createAppsHost({db,systemUrl:'postgresql://unused.invalid/info-fixture',worker:'info-fixture',client,profiles:[],limits:{memoryBytes:268435456,nanoCpus:1_000_000_000},maxRunning:1,endpoint:{host:'127.0.0.1',port:0},policyKey,gate:{check:async()=>({open})}});
 try{
  await host.recover();const endpoint={host:'127.0.0.1',port:(host.address() as AddressInfo).port},api=channelClient(endpoint,channelKeyFrom(policyKey));
  const info=await api.info();assert.equal(info.eventStream,true);assert.equal(info.maxRunning,1);
  await assert.rejects(()=>channelClient(endpoint,Buffer.alloc(32,9)).info());
  open=false;await assert.rejects(()=>api.info());
 }finally{await host.close();}
});
