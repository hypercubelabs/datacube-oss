import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createIdentityService, grantMembership, revokeMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { createSearchService } from '@datacube/search';
import { adminContext } from '@datacube/runs/testing';
import { buildApp } from '../../src/app.ts';
import regions from '../../src/modules/map-regions.ts';
import { regionDirectory, space, MapFileError, inspectRegion } from '../../../apps/src/map-region-files.ts';
import { createMapRegions } from '../../../apps/src/map-regions.ts';
import { createEgressProxy } from '../../../ai/router/src/egress-proxy.ts';
import type { EgressEvent } from '../../../ai/router/src/egress-proxy.ts';

test('HTTP/PG regions: admin, RLS, CAS, replay, full import, Range, restart and removal',async()=>{
  const db=await createTestDb(),app=db.openApp(6),idp=await TestIdp.start(),dir=await mkdtemp(path.join(os.tmpdir(),'dc129-map-'));
  const errors:unknown[]=[],key=randomBytes(32),identity=createIdentityService({config:idp.config()});
  const context={db:app,mapRegionsDirectory:dir,readiness:[],security:{identity,policy:{versionKey:key},search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:key})}};
  const make=()=>buildApp({modules:[regions],context,onError:e=>errors.push(e)});let api=make();
  const token:Record<string,string>={};
  const call=async(method:'GET'|'POST'|'DELETE',url:string,who='admin',body?:unknown,extra:Record<string,string>={})=>api.inject({method,url,headers:{...(token[who]?{authorization:`Bearer ${token[who]}`}:{ }),...extra},...(body===undefined?{}:{payload:body as object})});
  const headers=(key:string,revision?:number)=>({'idempotency-key':key,...(revision?{'if-match':`"${revision}"`}:{})});
  const list=async(who='admin')=>(await call('GET','/v1/map-regions',who)).json();
  async function settled(id:string){const until=Date.now()+15000;for(;;){const r=(await list()).items.find((v:{id:string})=>v.id===id);if(!['downloading','verifying'].includes(r.state))return r;if(Date.now()>until)throw Error('region timeout');await new Promise(r=>setTimeout(r,25));}}
  try{
    for(const [tenant,ws,who,groups] of [['maps-a','ws','admin',['admin']],['maps-a','ws','reader',[]],['maps-a','other','other',['admin']],['maps-b','ws','tenant-b',['admin']]] as [string,string,string,string[]][]){
      await app.withTenant(tenant,s=>grantMembership(s,adminContext(tenant,ws),{workspaceId:ws,subjectId:who,subjectKind:'human',groups}));
      token[who]=await idp.token({sub:who,tenant,workspace:ws,scope:'datacube.read'});
    }
    const data=await readFile(new URL('../fixtures/map/andorra-z0.pmtiles',import.meta.url));
    const doc={name:'Andorra offline',bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
    await inspectRegion(fileURLToPath(new URL('../fixtures/map/andorra-z0.pmtiles',import.meta.url)),doc);
    assert.equal((await call('GET','/v1/map-regions','anonymous')).statusCode,401);
    assert.equal((await call('POST','/v1/map-regions','reader',doc,headers('reader'))).statusCode,404);
    assert.equal((await call('POST','/v1/map-regions','admin',{...doc,source:'http://127.0.0.1'},headers('ssrf'))).statusCode,400);
    assert.equal((await call('POST','/v1/map-regions','admin',doc)).statusCode,400);
    const create=await call('POST','/v1/map-regions','admin',doc,headers('create'));assert.equal(create.statusCode,201,create.body);
    const first=create.json(),base=`/v1/map-regions/${first.id}`;
    assert.equal(create.headers.etag,'"1"');
    assert.deepEqual((await call('POST','/v1/map-regions','admin',doc,headers('create'))).json(),first);
    assert.equal((await call('POST','/v1/map-regions','admin',{...doc,name:'outro'},headers('create'))).statusCode,409);
    assert.deepEqual((await list('reader')).items,[]);assert.deepEqual((await list('other')).items,[]);assert.deepEqual((await list('tenant-b')).items,[]);
    const chunk={offset:0,data:data.toString('base64')};
    assert.equal((await call('POST',base+'/chunks','admin',chunk,headers('nocas'))).statusCode,400);
    assert.equal((await call('POST',base+'/chunks','reader',chunk,headers('readerchunk',1))).statusCode,404);
    assert.equal((await call('POST',base+'/chunks','other',chunk,headers('otherchunk',1))).statusCode,404);
    const uploaded=await call('POST',base+'/chunks','admin',chunk,headers('chunk',1));assert.equal(uploaded.statusCode,200,uploaded.body);
    assert.deepEqual((await call('POST',base+'/chunks','admin',chunk,headers('chunk',1))).json(),uploaded.json());
    assert.equal((await call('POST',base+'/complete','admin',undefined,headers('stale',1))).statusCode,409);
    assert.equal((await call('POST',base+'/complete','admin',undefined,headers('complete',2))).statusCode,200);
    const installed=await settled(first.id);assert.equal(installed.state,'installed',JSON.stringify(installed));assert.equal(installed.sha256,doc.sha256);
    const bytes=await call('GET',base+'/tiles','reader',undefined,{range:'bytes=0-126'});assert.equal(bytes.statusCode,206,bytes.body);assert.deepEqual(bytes.rawPayload,data.subarray(0,127));assert.equal(bytes.headers['accept-ranges'],'bytes');
    assert.equal((await call('GET',base+'/tiles','other')).statusCode,404);assert.equal((await call('GET',base+'/tiles','tenant-b')).statusCode,404);
    assert.equal((await call('GET',base+'/tiles','reader',undefined,{range:'bytes=999999-'})).statusCode,400);
    const rls=await app.withTenant('maps-a',s=>s.query('SELECT * FROM aplicacoes.map_regions'));assert.equal(rls.rowCount,0);
    const forced=await db.admin.query("SELECT relforcerowsecurity FROM pg_class WHERE oid='aplicacoes.map_regions'::regclass");assert.equal(forced.rows[0].relforcerowsecurity,true);
    await api.close();api=make();assert.equal((await list()).items[0].id,first.id);assert.equal((await call('GET',base+'/tiles','reader')).rawPayload.length,data.length);
    // Wrong checksum: does not publish or leave the file available to the reader.
    const bad=(await call('POST','/v1/map-regions','admin',{...doc,sha256:'0'.repeat(64)},headers('bad-create'))).json();
    await call('POST',`/v1/map-regions/${bad.id}/chunks`,'admin',chunk,headers('bad-chunk',1));await call('POST',`/v1/map-regions/${bad.id}/complete`,'admin',undefined,headers('bad-complete',2));
    const failed=await settled(bad.id);assert.equal(failed.state,'failed');assert.equal(failed.error,'integrity_failed');assert.equal((await call('GET',`/v1/map-regions/${bad.id}/tiles`,'reader')).statusCode,404);
    await assert.rejects(space(dir,Number.MAX_SAFE_INTEGER-1),e=>e instanceof MapFileError&&e.message==='insufficient_space');
    // Revalidates role before replay; revoking admin does not allow repeating removal/importation.
    await app.withTenant('maps-a',s=>grantMembership(s,adminContext('maps-a','ws'),{workspaceId:'ws',subjectId:'admin',subjectKind:'human',groups:[]}));
    assert.equal((await call('POST','/v1/map-regions','admin',doc,headers('create'))).statusCode,404);
    await app.withTenant('maps-a',s=>grantMembership(s,adminContext('maps-a','ws'),{workspaceId:'ws',subjectId:'admin',subjectKind:'human',groups:['admin']}));
    const remove=await call('DELETE',base,'admin',undefined,headers('remove',installed.revision));assert.equal(remove.statusCode,200,remove.body);
    assert.deepEqual((await call('DELETE',base,'admin',undefined,headers('remove',installed.revision))).json(),remove.json());
    assert.equal((await call('GET',base+'/tiles','reader')).statusCode,404);
    assert.deepEqual(await readdir(regionDirectory(dir,'maps-a','ws')),[]);
    // Simulates a drop between domain mutation and postcommit work, without changing the database by SQL test.
    const domain=createMapRegions(app,dir),verified=await identity.verify(`Bearer ${token.admin}`);
    const domainChange=async(id:string,revision:number,action:'complete'|'remove',key:string)=>app.withTenant('maps-a',async s=>{
      const who=await identity.resolve(s,verified,{scope:'read',callerKind:'any',allowDelegation:false});
      return domain.change(s,who,id,revision,key,action,undefined,'crash-proof');
    },{subject:'admin'});
    const interrupted=(await call('POST','/v1/map-regions','admin',doc,headers('interrupted-create'))).json();
    await call('POST',`/v1/map-regions/${interrupted.id}/chunks`,'admin',chunk,headers('interrupted-chunk',1));
    await domainChange(interrupted.id,2,'complete','interrupted-complete');
    const recovered=(await list()).items.find((r:{id:string})=>r.id===interrupted.id);assert.equal(recovered.state,'failed');assert.equal(recovered.error,'interrupted');
    const orphan=(await call('POST','/v1/map-regions','admin',doc,headers('orphan-create'))).json();
    await domainChange(orphan.id,1,'remove','orphan-remove');
    assert.ok((await readdir(regionDirectory(dir,'maps-a','ws'))).includes(orphan.id+'.part'));
    await list();assert.deepEqual(await readdir(regionDirectory(dir,'maps-a','ws')),[]);await domain.close();
    // Deliberate network test only when requested: public source + real CONNECT, never substitute.
    if(process.env.DATACUBE_MAP_NETWORK_TEST==='true'){
      const events:EgressEvent[]=[],proxy=createEgressProxy({hosts:['data.bbbike.org'],eventName:'map_egress',log:e=>events.push(e)});
      await new Promise<void>(resolve=>proxy.server.listen(0,'127.0.0.1',resolve));
      const previous=process.env.DATACUBE_MAP_EGRESS_PROXY;
      process.env.DATACUBE_MAP_EGRESS_PROXY=`http://127.0.0.1:${(proxy.server.address() as {port:number}).port}`;
      try{
        const remote=await call('POST','/v1/map-regions','admin',{catalogId:'andorra'},headers('real-download'));assert.equal(remote.statusCode,201,remote.body);
        const ready=await settled(remote.json().id);assert.equal(ready.state,'installed',JSON.stringify(ready));assert.ok(ready.bytes>1000000);
        const head=await call('GET',ready.url,'reader',undefined,{range:'bytes=0-126'});assert.equal(head.statusCode,206);assert.equal(head.rawPayload.subarray(0,7).toString(),'PMTiles');
        await call('DELETE',`/v1/map-regions/${ready.id}`,'admin',undefined,headers('remote-remove',ready.revision));
      }finally{if(previous===undefined)delete process.env.DATACUBE_MAP_EGRESS_PROXY;else process.env.DATACUBE_MAP_EGRESS_PROXY=previous;await proxy.shutdown();}
      assert.ok(events.length>=2,'checksum and ZIP crossed CONNECT');
      assert.ok(events.some(e=>e.receivedBytes>2000000),'the whole ZIP passed through the gateway');
    }
    await app.withTenant('maps-a',s=>revokeMembership(s,adminContext('maps-a','ws'),{workspaceId:'ws',subjectId:'reader'}));
    assert.equal((await call('GET','/v1/map-regions','reader')).statusCode,403);
    assert.deepEqual(errors,[]);
  }finally{await api.close();await idp.stop();await db.drop();await rm(dir,{recursive:true,force:true});}
});
