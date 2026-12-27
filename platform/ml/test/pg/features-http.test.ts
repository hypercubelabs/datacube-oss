import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWorld,A,WS,human} from '../../../catalog/test/pg/world.ts';
import {ensureWorkspaceHome} from '@datacube/catalog';
import {grantMembership,createIdentityService} from '@datacube/identity';
import {TestIdp} from '@datacube/identity/testing';
import {isValid} from '@datacube/contracts-ts';
import {createCredential} from '../../../apps/src/credentials.ts';
import {buildApp} from '../../../api/src/app.ts';
import featureModule from '../../../api/src/modules/features.ts';
test('HTTP/PAT features: contract, scope and non-forging identity',async()=>{
 const w=await buildWorld(),idp=await TestIdp.start(),errors:unknown[]=[],qa=human('qa',A,['admins']);
 const api=buildApp({context:{db:w.app,readiness:[],security:{catalog:w.catalog,search:w.search,policy:{versionKey:w.policyKey},identity:createIdentityService({config:idp.config()})}},modules:[featureModule],onError:e=>errors.push(e)});
 try{
  await w.run(A,async s=>{await grantMembership(s,{actor:human('system-installer').principal,requestId:'member'},{workspaceId:WS,subjectId:'qa',subjectKind:'human',groups:['admins']});await ensureWorkspaceHome(s,WS,{subjectId:'qa',email:'qa@example.invalid'},{principal:qa.principal,requestId:'home'});});
  const ds=await w.asset(A,'dataset','Example source'),table={catalog:'workspace',schema:'default',table:'humidity'};await w.commit(A,ds.ref.id,{expected:null,next:'snapshot1'});await w.run(A,async s=>{await w.catalog.ensureDefaultNamespaces(s,WS,{principal:qa.principal,requestId:'namespace'});await w.catalog.registerTable(s,WS,{...table,datasetId:ds.ref.id,createdBy:'qa',now:w.clock.current});});
  const issued=await w.run(A,s=>createCredential(s,qa,{name:'features',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'tess',access:'write'}]},'pat','qa'));if(!('secret' in issued))throw Error('expected new test credential');const headers={authorization:'Bearer '+issued.secret,'idempotency-key':'feature'};
  assert.equal((await api.inject({method:'POST',url:'/v1/features/sources/resolve',headers:{authorization:headers.authorization},payload:{table}})).statusCode,400);
  const source=await api.inject({method:'POST',url:'/v1/features/sources/resolve',headers,payload:{table}});assert.equal(source.statusCode,200,source.body);assert.ok(isValid('FeatureSource',source.json()));const {tableId,dataset,snapshot}=source.json(),payload={name:'Humidity',config:{kind:'view',source:{tableId,dataset,snapshot},entities:['id'],features:[{name:'humidity',column:'amount'}]}};
  assert.equal((await api.inject({method:'POST',url:'/v1/features',headers,payload:{...payload,tenantId:'forged'}})).statusCode,400);
  const created=await api.inject({method:'POST',url:'/v1/features',headers,payload});assert.equal(created.statusCode,201,created.body);assert.ok(isValid('FeatureDefinition',created.json()));const id=created.json().ref.id;
  const list=await api.inject({url:'/v1/features?kind=view',headers});assert.equal(list.statusCode,200);assert.ok(isValid('FeaturePage',list.json()));assert.equal(list.json().items.length,1);
  const changed=await api.inject({method:'POST',url:'/v1/features/'+id+'/commands',headers:{...headers,'idempotency-key':'metadata','if-match':'"1"'},payload:{op:'update',description:'Persisted'}});assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.json().description,'Persisted');
  const noWrite=await w.run(A,s=>createCredential(s,qa,{name:'read',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'tess',access:'read'}]},'read-pat','qa'));if(!('secret' in noWrite))throw Error('expected new test credential');const read={authorization:'Bearer '+noWrite.secret};assert.equal((await api.inject({url:'/v1/features/'+id,headers:read})).statusCode,200);assert.equal((await api.inject({method:'POST',url:'/v1/features',headers:read,payload})).statusCode,403);
  assert.equal((await api.inject({url:'/v1/features/'+id})).statusCode,401);assert.deepEqual(errors,[]);
 }finally{await api.close();await idp.stop();await w.close();}
});
