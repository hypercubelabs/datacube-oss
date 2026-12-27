import test from 'node:test';
import assert from 'node:assert/strict';
import {Session} from '../src/interactive/session.ts';
import {run} from '../src/main.ts';
import {startFakeServer,json,TOKEN} from '../../sdk/test/fake-server.ts';
const principal={tenantId:'t1',workspaceId:'ws1',subjectId:'ana',subjectKind:'human',groups:[],purpose:'p',sessionExpiresAt:'2030-01-01T00:00:00Z'};
const hit=(kind:string,id:string,workspaceId='ws1',tenantId='t1')=>({resource:{kind,id,workspaceId,tenantId,version:'1'},title:'Pedidos',snippet:'NOT ATTACHED',kind});
test('references use prefix and current scope; deleted selection is refused without reading content/model',async()=>{
 let revoked=false;
 const server=await startFakeServer((req,res)=>{
  const url=new URL(req.url,'http://x');
  if(url.pathname==='/v1/session')return json(res,200,{principal});
  if(url.pathname==='/v1/principals')return json(res,200,{items:[]});
  assert.equal(url.pathname,'/v1/search');assert.equal(url.searchParams.get('q'),'ped');assert.equal(url.searchParams.get('mode'),'prefix');assert.equal(url.searchParams.get('types'),'object,table,dataset,notebook');
  return json(res,200,{items:revoked?[]:[hit('table','table-1'),hit('object','O:1'),hit('notebook','n1'),hit('notebook','other','ws2'),hit('table','other-tenant','ws1','t2'),hit('folder','hidden-type')],page:{nextCursor:null},policyVersion:'p1'});
 });
 try{
  const s=new Session({DATACUBE_HOST:server.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},run);await s.connect();
  const found=await s.references('ped');assert.deepEqual(found.map(x=>x.resource.id),['table-1','O:1','n1']);assert.ok(!JSON.stringify(found).includes('NOT ATTACHED'));
  revoked=true;await assert.rejects(s.confirmReference('ped',found[0]!),/no longer available/);
  assert.ok(server.seen.every(x=>x.method==='GET'));
 }finally{await server.close();}
});
test('search delayed after logout does not return references of old identity',async()=>{
 let release:()=>void=()=>{},requested:()=>void=()=>{};const held=new Promise<void>(r=>{release=r;}),ready=new Promise<void>(r=>{requested=r;});
 const server=await startFakeServer((req,res)=>{
  if(req.url==='/v1/session')return json(res,200,{principal});
  if(req.url.startsWith('/v1/principals'))return json(res,200,{items:[]});
  requested();void held.then(()=>json(res,200,{items:[hit('notebook','private')],page:{nextCursor:null},policyVersion:'p1'}));
 });
 try{
  const s=new Session({DATACUBE_HOST:server.url,DATACUBE_TOKEN:TOKEN,DATACUBE_CONFIG_FILE:'missing-config'},run);await s.connect();
  const pending=s.references('ped');await ready;s.logout();release();await assert.rejects(pending,{name:'AbortError'});
 }finally{release();await server.close();}
});
