// Integrity in the actual withdrawal of the reconciler: frames -> buffer -> writing -> removal. No additional Docker/API/PG.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createAppsHost} from '../../src/apps-host.ts';
import {appProfileFromAdapter} from '../../src/app-profiles.ts';
import type {Database} from '../../../../platform/db/src/index.ts';
import type {Attached,DockerClient} from '../../src/docker-client.ts';
import {createAppSecretLogs} from '../../src/app-secret-logs.ts';

const {Pool}=createRequire(new URL('../../../../platform/package.json',import.meta.url))('pg');
const appId='12345678-1234-5678-9012-123456789abc',deployment='23456789-1234-5678-9012-123456789abc';
const profile=appProfileFromAdapter(JSON.parse(readFileSync(new URL('../../../../adapters/apps/apps-node/adapter.json',import.meta.url),'utf8')),fileURLToPath(new URL('../../../../',import.meta.url)));
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}
function frame(kind:number,text='',origin=1){
 const body=kind===17||kind===19?Buffer.concat([Buffer.from([origin]),Buffer.from(text)]):Buffer.alloc(0),out=Buffer.alloc(9+body.length);
 out[0]=kind;out.writeUInt32BE(body.length,5);body.copy(out,9);return out;
}
type Scenario='stop'|'redeploy'|'deleted'|'database-failure'|'gate-closed'|'shutdown'|'secret-revoked'|'secret-stale'|'secret-write-failed';
async function scenario(mode:Scenario,testSignal:AbortSignal){
 const ready=deferred(),removed=deferred(),controller=new AbortController(),trace:string[]=[],stored:string[]=[];
 let current:any={tenant_id:'own',workspace_id:'default',app_id:appId,generation:1,desired_state:'running',target_deployment_id:deployment,active_deployment_id:null,compute_state:'STARTING'};
 let deploymentExists=true,gateOpen=true,insertCalls=0,number=0,failInsert=false,closed=false;
 const attachments=new Map<string,{emit:(kind:number,text?:string,origin?:number)=>void;attached:Attached}>();
 const protectedJob=mode.startsWith('secret-'),secret=Buffer.from('test-private-λ'),capture={alias:'key',id:'fixture-key',revision:'1'};
 let wire:Buffer|undefined,validatedRevision=mode==='secret-stale'?'2':'1';
 const originalQuery=Pool.prototype.query;
 // The list pool of tenants is replaced only in this test process; withTenant and Docker are explicit doors of the reconciler.
 Pool.prototype.query=async()=>({rows:current?[{tenant_id:'own'}]:[]});
 const query=async(sql:string,params:any[]=[])=>{
  if(sql.startsWith('SELECT tenant_id,workspace_id'))return {rows:current?[{...current}]:[]};
  if(sql.startsWith('SELECT d.runtime'))return {rows:[{runtime:'node',command:['node','app.js'],env:{},env_refs:protectedJob?{PRIVATE:'key'}:{},files:[{path:'app.js',content:Buffer.from('own fixture').toString('base64')}]}]};
  if(sql.startsWith('UPDATE aplicacoes.hosted_apps SET compute_state')){
   if(!current||current.generation!==params[3])return {rows:[]};
   current.compute_state=params[4];if(params[4]==='ACTIVE'){current.active_deployment_id=params[6];current.target_deployment_id=null;ready.resolve();}
   return {rows:[{app_id:appId}]};
  }
  if(sql.startsWith('UPDATE aplicacoes.hosted_app_deployments'))return {rows:[]};
  if(sql.startsWith('INSERT INTO aplicacoes.hosted_app_logs')){
   insertCalls++;trace.push('write');
   assert.match(sql,/EXISTS \(SELECT 1 FROM aplicacoes\.hosted_app_deployments/);assert.match(sql,/deployment_id=\$4/);assert.ok(!sql.includes('generation='));
   assert.deepEqual(params.slice(0,4),['own','default',appId,deployment]);assert.equal(params.length,5);
   if(failInsert)throw Error('injected dependency failure');
   if(deploymentExists)stored.push(...JSON.parse(params[4]).map((x:any)=>x.line));return {rows:[]};
  }
  if(sql.startsWith('DELETE FROM aplicacoes.hosted_app_logs'))return {rows:[]};
  throw Error('unexpected fixture query');
 };
 const db={withTenant:async(tenant:string,work:(session:any)=>Promise<unknown>)=>{assert.equal(tenant,'own');return work({query});}} as unknown as Database;
 const client={
  async create(){return 'instance'+ ++number;},
  async attach(id:string){
   const closed=deferred();let handler:Parameters<Attached['onData']>[0]=()=>{};
   const attached:Attached={
    send(){assert.ok(!protectedJob);handler('stdout',frame(16));},
    async sendPrivate(data){
     assert.ok(protectedJob);
     wire=data;
     const end=data.indexOf(10),length=Number(data.subarray(0,end).toString()),manifest=JSON.parse(data.subarray(end+1,end+1+length).toString());
     assert.equal(manifest.protocol,'datacube.app.secret.v1');assert.deepEqual(manifest.secret_env,{PRIVATE:15});
     assert.deepEqual(manifest.env,{});assert.equal(data.subarray(end+1+length).toString(),'own fixturetest-private-λ');
     assert.ok(secret.every(byte=>byte===0));
     if(mode==='secret-write-failed')throw Error('fixture transport failure');
     handler('stdout',frame(16));
    },
    onData(value){handler=value;},closed:closed.promise,destroy(){closed.resolve();},
   };
   attachments.set(id,{attached,emit:(kind,text,origin)=>handler('stdout',frame(kind,text,origin))});return attached;
  },
  async start(){},async remove(id:string){trace.push('remove:'+id);removed.resolve();controller.abort();},
 } as unknown as DockerClient;
 const host=createAppsHost({db,systemUrl:'postgresql://unused.invalid/fixture',worker:'log-fixture',client,profiles:[profile],limits:{memoryBytes:268435456,nanoCpus:1_000_000_000},maxRunning:1,endpoint:{host:'127.0.0.1',port:0},policyKey:Buffer.alloc(32,1),gate:{check:async()=>({open:gateOpen})},...(protectedJob?{resources:{
  secretResources:true,
  async environment(){return {values:{},secrets:{PRIVATE:secret},secretVersions:[capture]};},
  async validate(_target:unknown,versions?:readonly typeof capture[]){assert.deepEqual(versions,[capture]);return validatedRevision===capture.revision;},
  async authorize(){return false;},async query(){throw Error('unexpected query');},
 }}:{})});
 const abort=()=>controller.abort();testSignal.addEventListener('abort',abort,{once:true});
 const run=host.run(controller.signal);
 try{
  if(mode==='secret-stale'||mode==='secret-write-failed'){
   await removed.promise;await run;
   assert.equal(current.compute_state,'ERROR');assert.ok(secret.every(byte=>byte===0));assert.deepEqual(stored,[]);
   if(mode==='secret-stale')assert.equal(wire,undefined);
   else assert.ok(wire?.length&&wire.every(byte=>byte===0));
   return;
  }
  await Promise.race([ready.promise,new Promise<never>((_r,reject)=>testSignal.addEventListener('abort',()=>reject(Error('test ended')),{once:true}))]);
  if(mode==='secret-revoked'){
   assert.ok(wire?.length&&wire.every(byte=>byte===0));
   const attach=attachments.get('instance1')!;
   attach.emit(17,'forged system log test-private-λ',3);
   attach.emit(19,'prefix test-pri');
   attach.emit(19,'vate-λ suffix\n');
   attach.emit(19,'ok test-private-',2);
   validatedRevision='2';
   await removed.promise;await run;
   assert.deepEqual(stored,['prefix [REDACTED] suffix','ok ']);
   assert.equal(current.compute_state,'ERROR');assert.ok(trace.indexOf('write')<trace.indexOf('remove:instance1'));
   return;
  }
  attachments.get('instance1')!.emit(17,'\u001b[31mfinal proof\u001b[0m');
  if(mode==='shutdown'){controller.abort();await run;await host.close();closed=true;}
  else{
   if(mode==='deleted'){current=null;deploymentExists=false;}
   else if(mode==='gate-closed')gateOpen=false;
   else{current={...current,generation:2,desired_state:mode==='redeploy'?'running':'stopped',compute_state:mode==='redeploy'?'STARTING':'STOPPING',target_deployment_id:mode==='redeploy'?'34567890-1234-5678-9012-123456789abc':null};}
   failInsert=mode==='database-failure';await Promise.race([removed.promise,new Promise<never>((_r,reject)=>testSignal.addEventListener('abort',()=>reject(Error('test ended')),{once:true}))]);await run;
  }
  assert.ok(trace.includes('remove:instance1'));
  if(mode==='gate-closed'){assert.equal(insertCalls,0);assert.deepEqual(stored,[]);}
  else{
   assert.ok(insertCalls>=1);assert.ok(trace.indexOf('write')<trace.indexOf('remove:instance1'));
   assert.deepEqual(stored,mode==='deleted'||mode==='database-failure'?[]:['final proof']);
  }
 }finally{controller.abort();await run;try{if(!closed)await host.close();}finally{Pool.prototype.query=originalQuery;testSignal.removeEventListener('abort',abort);}}
}
for(const mode of ['stop','redeploy','deleted','database-failure','gate-closed','shutdown','secret-revoked','secret-stale','secret-write-failed'] as const)test('Apps logs: '+mode,{timeout:8000},t=>scenario(mode,t.signal));

test('Apps private logs scan before truncation, preserve ANSI boundaries and match escaped Unicode',()=>{
 const values=['split\nsecret','abcd','α🔐','aba'].map(value=>Buffer.from(value));
 const stored:string[]=[];
 const logs=createAppSecretLogs(values,(_kind,line)=>stored.push(line));
 for(const chunk of ['safe split\n','secret done\n','ab\u001b[0mcd\n','encoded \\u03b1\\ud83d','\\udd10\n','ab','aba\n','x'.repeat(3999)+'s','plit\nsecret\n','pending spli']){
  logs.append(1,Buffer.from(chunk));
 }
 logs.finish();
 assert.deepEqual(stored,['safe [REDACTED] done','ab\\x1b[0mcd','encoded [REDACTED]','[REDACTED]','x'.repeat(3999)+'[','pending ']);
});

test('Private Apps logs keep UTF-8 bytes distributed and the border of each stream',()=>{
 const value=Buffer.from('λ🔐'),stored:string[]=[];
 const logs=createAppSecretLogs([value],(kind,line)=>stored.push(kind+':'+line));
 logs.append(1,Buffer.from('stdout '));
 logs.append(1,value.subarray(0,1));
 logs.append(2,Buffer.from('stderr\n'));
 logs.append(1,value.subarray(1,4));
 logs.append(2,Buffer.concat([value,Buffer.from('\n')]));
 logs.append(1,Buffer.concat([value.subarray(4),Buffer.from('\n')]));
 logs.finish();
 assert.deepEqual(stored,['stderr:stderr','stderr:[REDACTED]','stdout:stdout [REDACTED]']);
});
