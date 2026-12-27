import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {ensureWorkspaceHome} from '@datacube/catalog';
import {buildWorld,A,WS,human} from '../../../catalog/test/pg/world.ts';
import {createCredential} from '../../../apps/src/credentials.ts';
import {buildApp} from '../../../api/src/app.ts';
import trackingModule from '../../../api/src/modules/experiments.ts';
import modelModule from '../../../api/src/modules/registered-models.ts';
test('Tracking HTTP/PAT: contract, identity and scope read/write without new grant',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),errors:unknown[]=[];
 const api=buildApp({context:{readiness:[],db:w.app,security:{catalog:w.catalog,search:w.search,policy:{versionKey:w.policyKey},identity:createIdentityService({config:idp.config()})}},modules:[trackingModule,modelModule],onError:e=>errors.push(e)});
 try{
  const ana=human('ana');await w.run(A,async s=>{for(const sub of ['ana','bob'])await grantMembership(s,{actor:human('system-installer').principal,requestId:'member'},{workspaceId:WS,subjectId:sub,subjectKind:'human',groups:[]});await ensureWorkspaceHome(s,WS,{subjectId:'ana',email:'ana@example.invalid'},{principal:ana.principal,requestId:'home'});});
  const tokens=[];for(const access of ['read','write'] as const){const issued=await w.run(A,s=>createCredential(s,ana,{name:'tracking-'+access,expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'tess',access}]},'credential-'+access,'pat'));assert.equal(issued.replayed,false);if(!('secret' in issued))throw Error('expected newly issued test credential');tokens.push(issued.secret);};
  const read={authorization:'Bearer '+tokens[0]!},write={authorization:'Bearer '+tokens[1]!,'idempotency-key':'create'};
  assert.equal((await api.inject({url:'/v1/tracking/experiments'})).statusCode,401);
  assert.equal((await api.inject({method:'POST',url:'/v1/tracking/experiments',headers:read,payload:{name:'denied'}})).statusCode,403);
  const created=await api.inject({method:'POST',url:'/v1/tracking/experiments',headers:write,payload:{name:'Humidity'}});assert.equal(created.statusCode,201,created.body);assert.ok(isValid('TrackingExperiment',created.json()));
  const exp=created.json().ref.id,r=await api.inject({method:'POST',url:'/v1/tracking/experiments/'+exp+'/runs',headers:{...write,'idempotency-key':'run'},payload:{name:'baseline'}});assert.equal(r.statusCode,201,r.body);const id=r.json().ref.id;
  const path='/v1/tracking/runs/'+id,headers={...write,'if-match':'"1"','idempotency-key':'batch'},body={params:[{key:'depth',value:'4'}],metrics:[{key:'rmse',value:.42,step:0,observedAt:new Date().toISOString()}]};
  assert.equal((await api.inject({method:'POST',url:path+'/log',headers,payload:{...body,tenantId:'forged'}})).statusCode,400);
  const logged=await api.inject({method:'POST',url:path+'/log',headers,payload:body});assert.equal(logged.statusCode,200,logged.body);assert.ok(isValid('TrackingRun',logged.json()));
  const detail=await api.inject({url:path,headers:read});assert.equal(detail.statusCode,200);assert.ok(isValid('TrackingRunDetail',detail.json()));assert.equal(detail.json().metrics[0].value,.42);
  assert.equal((await api.inject({url:'/v1/registered-models?registry=catalog',headers:read})).statusCode,200);
  const bob=await idp.token({sub:'bob',tenant:A,workspace:WS,scope:'datacube.read'});assert.equal((await api.inject({url:path,headers:{authorization:'Bearer '+bob}})).statusCode,404);
  assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.close();}
});
