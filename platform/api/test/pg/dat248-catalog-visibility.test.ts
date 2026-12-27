// DAT-248 (W01 proof, ADR-28): `isolated` catalog without link to the current workspace does not appear in the list (`/v1/catalogs`, same path
// from the Catalog Explorer tree) neither in the search, nor for the metastore administrator; `open` appears in every workspace; link
// read_only or read_write makes the catalog appear in the linked workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService,catalogSearchScope } from '@datacube/catalog';
import { createOntologyService } from '@datacube/ontology';
import { createActionsService } from '@datacube/actions';
import { searchRevalidators } from '../../src/search-revalidators.ts';
import { searchFilters } from '../../src/search-filters.ts';
import { FakeSnapshotPublisher } from '@datacube/catalog/testing';
import { createIdentityService,grantMembership } from '@datacube/identity';
import { TestIdp } from '@datacube/identity/testing';
import { publishPolicy } from '@datacube/policy';
import { createSearchService } from '@datacube/search';
import { adminContext } from '@datacube/runs/testing';
import { buildApp } from '../../src/index.ts';

test('isolated catalog without link becomes invisible in the other workspace; open and linked appear',async()=>{
 const db=await createTestDb(),sql=db.openApp(8),idp=await TestIdp.start(),policy={versionKey:randomBytes(32)};
 const catalog=createCatalogService({cursorKey:randomBytes(32),policy,publisher:new FakeSnapshotPublisher()}),errors:unknown[]=[];
 const actions=createActionsService({ontology:createOntologyService({catalog,cursorKey:randomBytes(32),policy}),policy});
 const api=buildApp({context:{readiness:[],db:sql,security:{identity:createIdentityService({config:idp.config()}),policy,catalog,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey,catalogScope:(s,i)=>catalogSearchScope(s,i,policy.versionKey),revalidate:searchRevalidators(catalog,actions,policy.versionKey),filters:searchFilters(catalog,policy)})}},onError:e=>errors.push(e)});
 const tenant='vis-tenant',a='ws-a',b='ws-b';
 try{
  await sql.withTenant(tenant,async s=>{
   // owner manages catalogs in A and B; root is administrator of metastore (workspace default admin group) and common member of B; bob is only B.
   for(const [ws,sub,groups] of [[a,'owner',['managers']],[b,'owner',['managers']],['default','root',['admin']],[b,'root',[]],[b,'bob',['managers']]] as const)
    await grantMembership(s,adminContext(tenant,ws),{workspaceId:ws,subjectId:sub,subjectKind:'human',groups:[...groups]});
   for(const ws of [a,b])for(const kind of ['catalog','schema'])
    await publishPolicy(s,adminContext(tenant,ws),{policyId:'manage-'+kind,workspaceId:ws,subject:{kind:'group',id:'managers'},resource:{kind},operations:['create','read','write','execute','grant']});
  });
  const tokens:Record<string,string>={};
  for(const [key,sub,ws] of [['ownerA','owner',a],['ownerB','owner',b],['rootB','root',b],['bobB','bob',b]] as const)tokens[key]=await idp.token({sub,tenant,workspace:ws,scope:'datacube.read'});
  let seq=0;
  const call=(method:'GET'|'POST'|'PUT',url:string,who:string,payload?:object,etag?:string)=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[who]}`,'idempotency-key':`vis-${++seq}`,...(etag?{'if-match':etag}:{})},...(payload?{payload}:{})});
  const names=async(who:string)=>{const r=await call('GET','/v1/catalogs?limit=100',who);assert.equal(r.statusCode,200,r.body);return r.json().items.map((c:{name:string})=>c.name).sort();};
  const found=async(who:string,scope:'all'|'current')=>{const r=await call('GET',`/v1/search?type=catalog&scope=${scope}&limit=50`,who);assert.equal(r.statusCode,200,r.body);return r.json().items.map((v:{name:string})=>v.name).sort();};
  const bind=async(who:string,name:string,mode:'open'|'isolated',workspaces:{id:string;access:'read_only'|'read_write'}[])=>{
   const current=await call('GET',`/v1/catalogs/${name}/workspaces`,who);assert.equal(current.statusCode,200,current.body);
   const written=await call('PUT',`/v1/catalogs/${name}/workspaces`,who,{mode,workspaces:workspaces.map(w=>({...w,name:w.id}))},String(current.headers.etag));
   assert.equal(written.statusCode,200,written.body);
  };
  // The `shared` (open by default): appears in both workspaces, including in the search for B.
  assert.equal((await call('POST','/v1/catalogs','ownerA',{name:'shared'})).statusCode,201);
  assert.deepEqual(await names('ownerA'),['shared']);
  assert.deepEqual(await names('ownerB'),['shared']);
  assert.deepEqual(await found('ownerB','all'),['shared']);
  // Isolated only in A: some of B (list and search in any scope), also for the metastore administrator. The detail by name continues
  // 404 for those who are neither owner nor metastore administrator; owner and administrator still open it by name (recovery of the
  // link, audited in catalog.metadata.control), just do not see it on the list.
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'}]);
  assert.deepEqual(await names('ownerA'),['shared']);
  assert.deepEqual(await names('ownerB'),[]);
  assert.deepEqual(await names('rootB'),[]);
  assert.deepEqual(await found('ownerB','all'),[]);
  assert.deepEqual(await found('ownerB','current'),[]);
  assert.deepEqual(await found('rootB','all'),[]);
  assert.deepEqual(await names('bobB'),[]);
  assert.equal((await call('GET','/v1/catalogs/shared','bobB')).statusCode,404);
  assert.equal((await call('GET','/v1/catalogs/shared','ownerB')).statusCode,200);
  assert.equal((await call('GET','/v1/catalogs/shared','rootB')).statusCode,200);
  // The reverse: B-insulated catalogue does not appear in A.
  assert.equal((await call('POST','/v1/catalogs','ownerB',{name:'blocal'})).statusCode,201);
  assert.deepEqual(await names('ownerA'),['blocal','shared']);
  await bind('ownerB','blocal','isolated',[{id:b,access:'read_write'}]);
  assert.deepEqual(await names('ownerA'),['shared']);
  assert.deepEqual(await names('ownerB'),['blocal']);
  // read_only link and then read_write to B: `shared` appears again in B (list and search).
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_only'}]);
  assert.deepEqual(await names('ownerB'),['blocal','shared']);
  assert.deepEqual(await found('ownerB','all'),['blocal','shared']);
  assert.deepEqual(await found('ownerB','current'),['blocal']);
  assert.equal((await call('GET','/v1/catalogs/shared','ownerB')).statusCode,200);
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_write'}]);
  assert.deepEqual(await names('ownerB'),['blocal','shared']);
  // Unlink B again hides (the list follows the link, not a cache).
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'}]);
  assert.deepEqual(await names('ownerB'),['blocal']);
 }finally{await api.close();await idp.stop();await db.drop();assert.deepEqual(errors,[]);}
});
