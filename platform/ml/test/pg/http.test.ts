import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {unwrap} from '@datacube/catalog';
import {buildWorld,A,WS,human,ctx} from '../../../catalog/test/pg/world.ts';
import {buildApp} from '../../../api/src/app.ts';
import module from '../../../api/src/modules/registered-models.ts';
type World=Awaited<ReturnType<typeof buildWorld>>;
/** Catalog lab with schema ml, where those who are past read and write (the model inherits the access of schema). */
async function labSchema(w:World,...people:string[]){
 const admin=human('admin',A,['admins']);
 for(const kind of ['catalog','schema'])await w.rule(A,{policyId:'admin-'+kind,subject:{kind:'group',id:'admins'},resource:{kind},operations:['create','read','write','delete','use_catalog','use_schema','create_schema']});
 await w.run(A,async s=>{unwrap(await w.catalog.createCatalog(s,admin,{name:'lab'},'catalog',ctx));unwrap(await w.catalog.createSchema(s,admin,'lab',{name:'ml'},'schema-ml',ctx));});
 for(const who of people){await w.rule(A,{policyId:who+'-catalog',subject:{kind:'human',id:who},resource:{kind:'catalog',id:'lab'},operations:['use_catalog']});await w.rule(A,{policyId:who+'-schema',subject:{kind:'human',id:who},resource:{kind:'schema',id:'lab.ml'},operations:['read','write','use_schema']});}
}
test('HTTP models: session, contract, non-forging identity and replay/CAS',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),errors:unknown[]=[];
 const api=buildApp({context:{readiness:[],db:w.app,security:{catalog:w.catalog,search:w.search,policy:{versionKey:w.policyKey},identity:createIdentityService({config:idp.config()})}},modules:[module],onError:e=>errors.push(e)});
 try{
  await w.run(A,async s=>{for(const sub of ['ana','bob'])await grantMembership(s,{actor:human('system-installer').principal,requestId:'member'},{workspaceId:WS,subjectId:sub,subjectKind:'human',groups:[]});});
  await labSchema(w,'ana');
  const bearer=await idp.token({sub:'ana',tenant:A,workspace:WS,scope:'datacube.read'}),headers={authorization:'Bearer '+bearer,'idempotency-key':'http-create'};
  assert.equal((await api.inject({url:'/v1/registered-models'})).statusCode,401);
  assert.equal((await api.inject({method:'POST',url:'/v1/registered-models',headers,payload:{registry:'catalog',name:'lab.ml.humidity',tenantId:'forged'}})).statusCode,400);
  // DAT-248 (E6-23): the workspace record has been retired.
  assert.equal((await api.inject({method:'POST',url:'/v1/registered-models',headers,payload:{registry:'workspace',name:'humidity'}})).statusCode,400);
  assert.equal((await api.inject({url:'/v1/registered-models?registry=workspace',headers})).statusCode,400);
  const created=await api.inject({method:'POST',url:'/v1/registered-models',headers,payload:{registry:'catalog',name:'lab.ml.humidity'}});assert.equal(created.statusCode,201,created.body);assert.ok(isValid('RegisteredModel',created.json()));
  const id=created.json().ref.id,path='/v1/registered-models/'+id;
  const detail=await api.inject({url:path,headers});assert.equal(detail.statusCode,200);assert.ok(isValid('RegisteredModelDetail',detail.json()));
  const bad=await api.inject({method:'POST',url:path+'/commands',headers:{...headers,'if-match':'"1"','idempotency-key':'cmd'},payload:{op:'update',description:'Example humidity model'}});assert.equal(bad.statusCode,200,bad.body);assert.equal(bad.json().revision,2);
  const replay=await api.inject({method:'POST',url:path+'/commands',headers:{...headers,'if-match':'"1"','idempotency-key':'cmd'},payload:{op:'update',description:'Example humidity model'}});assert.equal(replay.statusCode,200);assert.equal(replay.json().revision,2);
  const stale=await api.inject({method:'POST',url:path+'/commands',headers:{...headers,'if-match':'"1"','idempotency-key':'stale'},payload:{op:'update',description:'stale'}});assert.equal(stale.statusCode,409);
  const bob=await idp.token({sub:'bob',tenant:A,workspace:WS,scope:'datacube.read'});assert.equal((await api.inject({url:path,headers:{authorization:'Bearer '+bob}})).statusCode,404);
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.close();}
});

// DAT-248 (MLX-08, MLX-10): Filters and Relevance from the Models screen come from the server; those who do not read schema see nothing.
test('HTTP Models: Relevance, owner, location, tag, certification and Discover domain',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),errors:unknown[]=[];
 const api=buildApp({context:{readiness:[],db:w.app,security:{catalog:w.catalog,search:w.search,policy:{versionKey:w.policyKey},identity:createIdentityService({config:idp.config()})}},modules:[module],onError:e=>errors.push(e)});
 try{
  await w.run(A,async s=>{for(const sub of ['ana','bob','cid'])await grantMembership(s,{actor:human('system-installer').principal,requestId:'member'},{workspaceId:WS,subjectId:sub,subjectKind:'human',groups:[]});});
  await labSchema(w,'ana','bob');
  const auth=async(sub:string)=>({authorization:'Bearer '+await idp.token({sub,tenant:A,workspace:WS,scope:'datacube.read'})});
  const ana=await auth('ana'),bob=await auth('bob'),cid=await auth('cid');
  const create=async(headers:Record<string,string>,name:string)=>{const r=await api.inject({method:'POST',url:'/v1/registered-models',headers:{...headers,'idempotency-key':'create-'+name},payload:{registry:'catalog',name:'lab.ml.'+name}});assert.equal(r.statusCode,201,r.body);return r.json();};
  const tag=async(headers:Record<string,string>,m:{ref:{id:string};revision:number},tags:Array<{key:string;value:string}>)=>api.inject({method:'POST',url:'/v1/registered-models/'+m.ref.id+'/commands',headers:{...headers,'if-match':`"${m.revision}"`,'idempotency-key':'tags-'+m.ref.id+tags.length},payload:{op:'update',tags}});
  const flow=await create(ana,'flow_forecast'),flowX=await create(bob,'flow'),rain=await create(ana,'rain_model');
  assert.equal((await tag(ana,flow,[{key:'domain',value:'Water'},{key:'team',value:'hydro'}])).statusCode,200);
  // Certified/Deprecated is the system tag: without the permission to assign it, the change is refused and nothing changes.
  assert.equal((await tag(bob,flowX,[{key:'system.certification_status',value:'certified'}])).statusCode,403);
  await w.run(A,s=>s.query("INSERT INTO dados.discover_domains(tenant_id,workspace_id,domain_id,name,tag_key,created_by,updated_by) VALUES($1,$2,'dom-water','Water','water_domain','admin','admin')",[A,WS]));
  const names=async(headers:Record<string,string>,query:string)=>{const r=await api.inject({url:'/v1/registered-models?'+query,headers});assert.equal(r.statusCode,200,r.body);assert.ok(isValid('RegisteredModelPage',r.json()));return r.json().items.map((m:{name:string})=>m.name);};
  assert.deepEqual(await names(ana,'sort=relevance&q=flow'),['flow','flow_forecast'],'name equals search first');
  assert.deepEqual(await names(ana,'sort=name&owner=bob'),['flow']);
  assert.deepEqual(await names(ana,'sort=name&location=lab'),['flow','flow_forecast','rain_model']);
  assert.deepEqual(await names(ana,'sort=name&location=lab.ml'),['flow','flow_forecast','rain_model']);
  assert.deepEqual(await names(ana,'sort=name&location=other'),[]);
  assert.deepEqual(await names(ana,'sort=name&tag=TEAM'),['flow_forecast']);
  assert.deepEqual(await names(ana,'sort=name&domain=water'),['flow_forecast']);
  assert.deepEqual(await names(ana,'sort=name&domain=unknown'),[]);
  assert.deepEqual(await names(ana,'sort=name&certification=certified'),[]);
  assert.equal((await api.inject({url:'/v1/registered-models?certification=approved',headers:ana})).statusCode,400);
  assert.equal((await api.inject({url:'/v1/registered-models?location=Lab',headers:ana})).statusCode,400);
  // Without schema reading, no filter reveals model.
  assert.deepEqual(await names(cid,'sort=name&location=lab'),[]);
  assert.deepEqual(await names(cid,'sort=relevance&q=flow'),[]);
  assert.equal(rain.registry,'catalog');
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.close();}
});
