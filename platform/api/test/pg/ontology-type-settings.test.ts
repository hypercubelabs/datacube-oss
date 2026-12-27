// DAT-248 (front ONT): keys of the type of object that the rest of the system respects, Health issues, Cleanup, "Sync now", panel view and favorite of the type.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {emitSnapshotCommitted} from '@datacube/ontology/testing';
import type {Principal,ResourceRef} from '@datacube/contracts-ts';
import {A,B,WS1,buildWorld,digestRow,installer} from './world.ts';

const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const ref=(kind:string,id:string,version='current'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});
const s=(value:string)=>({type:'string' as const,value});
const d=(value:number)=>({type:'double' as const,value:String(value)});

test('Object Type (DAT-248): Health, Cleanup, Sync now, Properties and Capabilities keys, panel and favorite',async()=>{
 const w=await buildWorld();try{
  const actor=installer(A),ctx={requestId:'ont-settings'};
  const columns=['code','note','lat','lon'];
  await w.app.withTenant(A,async x=>{
   for(const [id,subject,kind,ops,cols] of [
    ['ana-type','ana','object-type',['create','read','write','delete'],columns],['ana-data','ana','dataset',['create','read'],columns],
    ['worker','svc-worker','dataset',['write'],columns],['bob-type','bob','object-type',['read'],columns],
   ] as const)await publishPolicy(x,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:`ont-${id}`,subject:{kind:subject==='svc-worker'?'service':'human',id:subject},resource:{kind},operations:[...ops],allowedColumns:[...cols]});
  });
  const data=unwrap(await w.app.withTenant(A,x=>w.catalog.createAsset(x,identity('ana'),{parent:null,kind:'dataset',name:'ont-settings',classification:'internal'},'ont-asset',ctx)));
  const schema={schemaVersion:'v1',columns:[{name:'code',type:'string' as const,nullable:false},{name:'note',type:'string' as const,nullable:true},{name:'lat',type:'double' as const,nullable:true},{name:'lon',type:'double' as const,nullable:true}]};
  const commit=(snapshot:string,expected:string|null,n:number)=>w.app.withTenant(A,async x=>{
   const receipt=unwrap(await w.catalog.commitSnapshot(x,identity('svc-worker','service'),{commit:{dataset:data.ref,expectedSnapshotId:expected,newSnapshotId:snapshot,metadataDigest:digestRow(String(n)),runId:`run-${n}`,attemptId:`attempt-${n}`,fencingToken:n,idempotencyKey:`commit-${n}`,validatedOutputDigest:digestRow(String(n+4))},schema,format:'iceberg',physicalBinding:ref('iceberg-binding',`binding-${n}`,'v1')},ctx));
   await emitSnapshotCommitted(x,{workspaceId:WS1,receipt,requestId:`emit-${n}`});return receipt;
  });
  const first=await commit('ont-s1',null,1);
  w.reader.seed({tenantId:A,workspaceId:WS1},data.ref.id,'ont-s1',[[s('one'),{type:'null',value:null},d(-23.5),d(-46.6)],[s('two'),{type:'null',value:null},d(-22.9),d(-47.1)]] as never);
  const definition={typeId:'post',identifierProperty:'code',properties:schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:first.outputs[0]!.resource,strategy:'materialized' as const}};
  let type=unwrap(await w.app.withTenant(A,x=>w.ontology.createType(x,identity('ana'),definition,'ont-type',ctx)));
  await w.app.withTenant(A,x=>w.ontology.projectType(x,WS1,'post',ctx));
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1}),carol=await w.token({sub:'carol',tenant:A,workspace:WS1}),zed=await w.token({sub:'zed',tenant:B,workspace:WS1});
  const send=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,token:string,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{authorization:`Bearer ${token}`,...(payload===undefined?{}:{'content-type':'application/json'}),...headers},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
  const version=async(body:object,key:string)=>{const r=await send('POST','/v1/object-types/post/versions',ana,body,{'if-match':`"${type.ref.version.slice(1)}"`,'idempotency-key':key});if(r.statusCode===201)type=r.json();return r;};

  // ONT-01: Health issues only of the types that a person reads.
  const health=await send('GET','/v1/ontology-health',ana);assert.equal(health.statusCode,200,health.body);
  const codes=health.json().items.filter((i:{typeId:string})=>i.typeId==='post').map((i:{code:string})=>i.code).sort();
  assert.deepEqual(codes,['no_description','no_title']);
  for(const token of [carol,zed]){const other=await send('GET','/v1/ontology-health',token);assert.equal(other.statusCode,200,other.body);assert.deepEqual(other.json().items,[]);}
  assert.equal((await w.fastify.inject({method:'GET',url:'/v1/ontology-health'})).statusCode,401);

  // ONT-02: Cleanup lists the worthless property for those who edit the type; reader and other tenant do not see candidates.
  const cleanup=await send('GET','/v1/ontology-cleanup',ana);assert.equal(cleanup.statusCode,200,cleanup.body);
  assert.deepEqual(cleanup.json().items.map((i:{kind:string;property?:string})=>[i.kind,i.property]),[['property','note']]);
  for(const token of [bob,carol,zed])assert.deepEqual((await send('GET','/v1/ontology-cleanup',token)).json().items,[]);

  // ONT-06 to ONT-10: keys per property. The definition refuses impossible combination; mandatory with valueless object is refused before publishing.
  const withProps=(changes:Record<string,object>)=>({...definition,properties:definition.properties.map(p=>({...p,...(changes[p.column.name]??{})}))});
  assert.equal((await version(withProps({lat:{searchable:true}}),'bad-searchable')).statusCode,400);
  assert.equal((await version(withProps({code:{sensitive:true}}),'bad-sensitive')).statusCode,400);
  const required=await version(withProps({note:{required:true}}),'bad-required');assert.equal(required.statusCode,422,required.body);assert.match(required.json().message,/2 objects have no value for note/);
  const settings=await version(withProps({lat:{sensitive:true,visibility:'hidden'},note:{searchable:false,editable:false,visibility:'prominent'}}),'settings');assert.equal(settings.statusCode,201,settings.body);
  const lat=settings.json().properties.find((p:{column:{name:string}})=>p.column.name==='lat'),note=settings.json().properties.find((p:{column:{name:string}})=>p.column.name==='note');
  assert.deepEqual([lat.sensitive,lat.visibility,note.searchable,note.editable,note.visibility],[true,'hidden',false,false,'prominent']);
  // Sensitive: Only those who edit the guy read the value.
  assert.ok('lat' in (await send('GET','/v1/objects/post:one',ana)).json().properties);
  const bobObject=await send('GET','/v1/objects/post:one',bob);assert.equal(bobObject.statusCode,200,bobObject.body);assert.equal('lat' in bobObject.json().properties,false);
  assert.equal((await send('GET','/v1/object-types/post/versions/current',bob)).json().properties.some((p:{column:{name:string}})=>p.column.name==='lat'),false);

  // ONT-11: Sync now. Without type writing is 404; old If-Match is 409; no key is 400; the right call saves the order in the outbox.
  const sync=(token:string,match:string,key='sync-1')=>send('POST','/v1/object-types/post/sync',token,undefined,{'if-match':match,'idempotency-key':key});
  const current=`"${type.ref.version.slice(1)}"`;
  assert.equal((await sync(bob,current)).statusCode,404);
  assert.equal((await sync(zed,current)).statusCode,404);
  assert.equal((await sync(ana,'"1"','sync-stale')).statusCode,409);
  assert.equal((await send('POST','/v1/object-types/post/sync',ana,undefined,{'if-match':current})).statusCode,400);
  // Manual sync: the new snapshot awaits Sync now.
  const manual=await version({...withProps({lat:{sensitive:true,visibility:'hidden'},note:{searchable:false,editable:false,visibility:'prominent'}}),sourceSync:'manual'},'manual');assert.equal(manual.statusCode,201,manual.body);assert.equal(manual.json().sourceSync,'manual');
  await w.app.withTenant(A,x=>w.ontology.projectPending(x,{requestId:'drain'}));
  await commit('ont-s2','ont-s1',2);
  w.reader.seed({tenantId:A,workspaceId:WS1},data.ref.id,'ont-s2',[[s('one'),s('first note'),d(-23.5),d(-46.6)],[s('two'),{type:'null',value:null},d(-22.9),d(-47.1)],[s('three'),{type:'null',value:null},d(-21),d(-45)]] as never);
  await w.app.withTenant(A,x=>w.ontology.projectPending(x,{requestId:'manual-wait'}));
  assert.equal((await send('GET','/v1/objects/post:three',ana)).statusCode,404,'manual sync applied the new snapshot without Sync now');
  const waiting=(await send('GET','/v1/ontology-health',ana)).json().items.find((i:{code:string})=>i.code==='sync_waiting');assert.equal(waiting?.count,1);
  const synced=await sync(ana,`"${type.ref.version.slice(1)}"`,'sync-ok');assert.equal(synced.statusCode,201,synced.body);assert.equal(synced.json().ref.version,type.ref.version);
  assert.equal((await sync(ana,`"${type.ref.version.slice(1)}"`,'sync-ok')).statusCode,201,'replay');
  const events=await w.app.withTenant(A,x=>x.query("SELECT 1 FROM fundacao.outbox WHERE event_type='ontology.type_sync_requested' AND aggregate_id='post'"));assert.equal(events.rowCount,1);
  await w.app.withTenant(A,x=>w.ontology.projectPending(x,{requestId:'manual-sync'}));
  assert.equal((await send('GET','/v1/objects/post:three',ana)).statusCode,200,'Sync now did not apply the current snapshot');

  // ONT-12: Search and indexing offline takes the objects from the search type.
  const searchOf=async()=>(await send('GET','/v1/search?q=three',ana)).json().items?.filter((i:{resource:{kind:string}})=>i.resource.kind==='object')??[];
  const base={...withProps({lat:{sensitive:true,visibility:'hidden'},note:{searchable:false,editable:false,visibility:'prominent'}}),sourceSync:'manual' as const};
  assert.ok((await searchOf()).length>0,'the object is not searchable before the switch');
  assert.equal((await version({...base,searchEnabled:false},'search-off')).statusCode,201);
  assert.deepEqual(await searchOf(),[]);

  // ONT-15: Off geospatial refuses the map with message; latitude/longitude chosen must be numerical and distinct.
  assert.equal((await version({...base,searchEnabled:false,geoProperties:{latitude:'lat',longitude:'note'}},'geo-bad')).statusCode,400);
  assert.equal((await version({...base,searchEnabled:false,geoEnabled:false,geoProperties:{latitude:'lat',longitude:'lon'}},'geo-off')).statusCode,201);
  const geo=await send('POST','/v1/objects:geo',ana,{type:{...ref('object-type','post'),version:'current'},bounds:{west:-50,south:-30,east:-40,north:-20},latitudeProperty:'lat',longitudeProperty:'lon',filters:[]});
  assert.equal(geo.statusCode,422,geo.body);assert.match(geo.json().message,/Geospatial is turned off/);

  // ONT-17 and ONT-13: panel view with own revisions; Object views turned off back to default view and refuse to publish.
  const panel=await send('GET','/v1/object-types/post/view-layout?view=panel',ana);assert.equal(panel.statusCode,200,panel.body);
  assert.deepEqual([panel.json().revision,panel.json().isDefault,panel.json().layout.tabs[0].id],[0,true,'panel']);
  const layout={typeVersion:type.ref,tabs:[{id:'panel',name:'Overview',widgets:[{id:'p',kind:'properties',width:12,binding:{properties:['code']}}]}]};
  const viewPost=(token:string,url:string,key:string)=>send('POST',url,token,{...layout,typeVersion:type.ref},{'if-match':'"0"','idempotency-key':key});
  assert.equal((await viewPost(bob,'/v1/object-types/post/view-layout/versions?view=panel','panel-bob')).statusCode,404);
  assert.equal((await viewPost(ana,'/v1/object-types/post/view-layout/versions?view=side','panel-bad')).statusCode,400);
  const published=await viewPost(ana,'/v1/object-types/post/view-layout/versions?view=panel','panel-ana');assert.equal(published.statusCode,201,published.body);assert.equal(published.json().revision,1);
  assert.equal((await send('GET','/v1/object-types/post/view-layout',ana)).json().revision,0,'the full view shares the panel revision');
  assert.equal((await send('GET','/v1/object-types/post/view-layout?view=panel',ana)).json().revision,1);
  assert.equal((await version({...base,searchEnabled:false,geoEnabled:false,geoProperties:{latitude:'lat',longitude:'lon'},objectViewsEnabled:false},'views-off')).statusCode,201);
  const off=await send('GET','/v1/object-types/post/view-layout?view=panel',ana);assert.deepEqual([off.json().isDefault,off.json().canEdit],[true,false]);
  const refused=await send('POST','/v1/object-types/post/view-layout/versions?view=panel',ana,{...layout,typeVersion:type.ref},{'if-match':'"1"','idempotency-key':'panel-off'});
  assert.equal(refused.statusCode,422,refused.body);assert.match(refused.json().message,/Object views is turned off/);

  // ONT-03: favourite of the type of object; those who do not read the type receive 404.
  const fav=await send('PUT','/v1/favorites/object-type/post',ana);assert.equal(fav.statusCode,200,fav.body);assert.deepEqual([fav.json().kind,fav.json().favorite,fav.json().title],['object_type',true,'post']);
  assert.ok((await send('GET','/v1/favorites',ana)).json().items.some((i:{resource:{kind:string;id:string}})=>i.resource.kind==='object-type'&&i.resource.id==='post'));
  assert.equal((await send('PUT','/v1/favorites/object-type/post',carol)).statusCode,404);
  assert.equal((await send('PUT','/v1/favorites/object-type/post',zed)).statusCode,404);
  // ONT-04: the empty operative changes the base type; with value in some object, the exchange is refused with the count.
  const memo={column:{name:'memo',type:'string' as const,nullable:true},owner:'operational' as const,derivation:null};
  const last={...base,searchEnabled:false,geoEnabled:false,geoProperties:{latitude:'lat',longitude:'lon'},objectViewsEnabled:false};
  assert.equal((await version({...last,properties:[...last.properties,memo]},'memo-add')).statusCode,201);
  const integerMemo={...last,properties:[...last.properties,{...memo,column:{name:'memo',type:'integer' as never,nullable:true}}]};
  const retyped=await version(integerMemo,'memo-int');assert.equal(retyped.statusCode,201,retyped.body);
  await w.testDb.admin.query(`UPDATE ontologia.objects SET properties=properties||'{"memo":{"type":"integer","value":"7"}}'::jsonb WHERE tenant_id=$1 AND object_id='post:one'`,[A]);
  // String history cannot prevent subsequent versions that keep Integer already published, even with value in this format.
  const renamed=await version({...integerMemo,displayName:'After conversion'},'memo-next');assert.equal(renamed.statusCode,201,renamed.body);
  assert.deepEqual((await send('GET','/v1/objects/post:one',ana)).json().properties.memo,{type:'integer',value:'7'});
  const blocked=await version({...last,properties:[...last.properties,memo]},'memo-back');assert.equal(blocked.statusCode,422,blocked.body);assert.match(blocked.json().message,/1 object has a value for memo. Only an empty operational property/);
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
