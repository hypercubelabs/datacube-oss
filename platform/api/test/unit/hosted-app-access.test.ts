import test from 'node:test';
import assert from 'node:assert/strict';
import {Refusal} from '@datacube/contracts-ts';
import type {Principal} from '@datacube/contracts-ts';
import {createAppAccess} from '../../src/hosted-apps/access.ts';
const id='12345678-1234-5678-9012-123456789abc',hex=id.replaceAll('-','');
const principal=(expiry:number):Principal=>({tenantId:'own',workspaceId:'default',subjectId:'viewer',subjectKind:'human',groups:[],purpose:'interactive',sessionExpiresAt:new Date(expiry).toISOString()});
const missing=(e:unknown)=>e instanceof Refusal&&e.status===404;
test('Apps: MAC, App and linked mode; concurrent ticket rescue wins only once',async()=>{
 let clock=1_000,calls=0;const access=createAppAccess(Buffer.alloc(32,1),async v=>{calls++;assert.equal(v.principal.subjectId,'viewer');return true;},()=>clock);
 const issued=access.issue(principal(clock+7_200_000),'own-app',id,'deployment');
 const damaged=issued.ticket.slice(0,-1)+(issued.ticket.endsWith('A')?'B':'A');
 await assert.rejects(access.inspect(damaged,'r'),missing);
 await assert.rejects(access.redeem(issued.ticket,'origin','f'.repeat(32),'r'),missing);
 const outcomes=await Promise.allSettled([access.redeem(issued.ticket,'origin',hex,'r'),access.redeem(issued.ticket,'origin',hex,'r')]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.filter(x=>x.status==='rejected').length,1);
 const session=outcomes.find(x=>x.status==='fulfilled')!;if(session.status!=='fulfilled')throw Error('missing session');
 assert.equal((await access.read(session.value.token,'origin',hex,'r')).deployment,'deployment');
 await assert.rejects(access.read(session.value.token,'path',undefined,'r'),missing);
 await assert.rejects(access.read(session.value.token,'origin','f'.repeat(32),'r'),missing);
 await assert.rejects(access.inspect(issued.ticket,'r'),missing);assert.equal(calls,2);
 clock+=3_600_001;await assert.rejects(access.read(session.value.token,'origin',hex,'r'),missing);
});
test('Apps: Authorization and deployment are alive; refusal to revoke session, transitory failure remains closed without destroying session',async()=>{
 let live=true,unavailable=false;const clock=1_000;
 const access=createAppAccess(Buffer.alloc(32,2),async()=>{if(unavailable)throw new Refusal(503,'dependency_unavailable');return live;},()=>clock);
 const issued=access.issue(principal(clock+20_000),'own-app',id,'deployment');
 const session=await access.redeem(issued.ticket,'origin',hex,'r');
 unavailable=true;await assert.rejects(access.read(session.token,'origin',hex,'r'),e=>e instanceof Refusal&&e.status===503);
 unavailable=false;await access.read(session.token,'origin',hex,'r');
 live=false;await assert.rejects(access.read(session.token,'origin',hex,'r'),missing);
 live=true;await assert.rejects(access.read(session.token,'origin',hex,'r'),missing);
});
test('Apps: Ticket and Main deadline limit sessions; expired credentials or invalid deadline does not issue capacity',async()=>{
 let clock=1_000;const access=createAppAccess(Buffer.alloc(32,3),async()=>true,()=>clock);
 const short=access.issue(principal(clock+5_000),'own-app',id,'deployment');
 const session=await access.redeem(short.ticket,'path',undefined,'r');assert.equal(session.viewer.expiry,6_000);
 clock=6_000;await assert.rejects(access.read(session.token,'path',undefined,'r'),missing);
 const expired=access.issue(principal(clock+90_000),'own-app',id,'deployment');clock+=60_000;
 await assert.rejects(access.redeem(expired.ticket,'origin',hex,'r'),missing);
 assert.throws(()=>access.issue(principal(clock-1),'own-app',id,'deployment'),missing);
 assert.throws(()=>access.issue({...principal(clock+1),sessionExpiresAt:'bad'},'own-app',id,'deployment'),missing);
});
test('Apps: quota booking competing orders and preserves ticket refused by lottion',async()=>{
 let release!:()=>void,revoked=false;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const access=createAppAccess(Buffer.alloc(32,5),async v=>{if(v.name==='pending')await gate;return !(revoked&&v.name==='slot0');},()=>1_000);
 let first='';
 for(let i=0;i<1023;i++){const issued=access.issue(principal(7_200_000),'slot'+i,id,'deployment');const session=await access.redeem(issued.ticket,'origin',hex,'r');if(i===0)first=session.token;}
 const one=access.issue(principal(7_200_000),'pending',id,'deployment'),two=access.issue(principal(7_200_000),'keep-ticket',id,'deployment');
 const pending=access.redeem(one.ticket,'origin',hex,'r');
 const full=(e:unknown)=>e instanceof Refusal&&e.status===429;
 await assert.rejects(access.redeem(two.ticket,'origin',hex,'r'),full);
 await access.inspect(two.ticket,'r');release();await pending;
 await assert.rejects(access.redeem(two.ticket,'origin',hex,'r'),full);
 revoked=true;await assert.rejects(access.read(first,'origin',hex,'r'),missing);
 assert.equal((await access.redeem(two.ticket,'origin',hex,'r')).viewer.name,'keep-ticket');
});
