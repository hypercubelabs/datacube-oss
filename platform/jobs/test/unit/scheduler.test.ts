import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import type {Database} from '@datacube/db';
import {createJobsScheduler} from '../../src/scheduler.ts';

const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return {promise,resolve};};
const db={withTenant:async(_tenant:string,run:(s:unknown)=>Promise<unknown>)=>run({})} as Database;

test('Automate keeps the cadence while another family is blocked, without doubling their work',async()=>{
 const slow=deferred(),first=deferred(),second=deferred();let automated=0,slowCalls=0;
 const scheduler=createJobsScheduler({db,scanner:{tenants:async()=>['tenant']},independentKinds:['automate'],schedulables:[
  {kind:'data-quality',tick:async()=>{slowCalls++;await slow.promise;}},
  {kind:'automate',tick:async()=>{automated++;(automated===1?first:second).resolve();}},
 ]});
 const pass=scheduler.tick();await first.promise;await setImmediate();
 const next=scheduler.tick();await second.promise;
 assert.equal(automated,2);assert.equal(slowCalls,1,'Same family doesn\'t win second last competitor');
 slow.resolve();await Promise.all([pass,next]);await scheduler.close();
});

test('Automate\'s own evaluation remains serial and the gate closed does not perform effects',async()=>{
 const active=deferred(),done=deferred();let calls=0,enabled=true;
 const scheduler=createJobsScheduler({db,scanner:{tenants:async()=>['tenant']},independentKinds:['automate'],enabled:async()=>enabled,schedulables:[
  {kind:'automate',tick:async()=>{calls++;active.resolve();await done.promise;}},
 ]});
 const first=scheduler.tick();await active.promise;const second=scheduler.tick();
 done.resolve();await Promise.all([first,second]);assert.equal(calls,1);
 enabled=false;await scheduler.tick();assert.equal(calls,1);await scheduler.close();
});
