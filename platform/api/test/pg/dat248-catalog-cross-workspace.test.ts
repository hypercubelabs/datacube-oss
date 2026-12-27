// DAT-248 (6a, ADR-28): catalogue between workspaces of the same account. `open` (without link) is accessible from all workspace, also for those who
// are NOT a member of the original workspace; what the person sees inside comes only from the grants recorded at source (direct to it; the groups of
// Consumer workspace never applies). `isolated` without bond remains hidden. read_only link refuses all writing from linked workspace
// (403), even with privilege and even for the administrator of metastore; read_write allows according to privileges. The Tab
// Workspaces says who edits (`editable`) and PUT refuses the others. "All workspaces" of the search follows the same rule in the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService,catalogSearchScope,unwrap } from '@datacube/catalog';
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

test('open catalog in every workspace only with grant in source; hidden isolated; read_only blocks writing; Workspaces tab only for those editing',async()=>{
 const db=await createTestDb(),sql=db.openApp(8),idp=await TestIdp.start(),policy={versionKey:randomBytes(32)};
 const catalog=createCatalogService({cursorKey:randomBytes(32),policy,publisher:new FakeSnapshotPublisher()}),errors:unknown[]=[];
 const actions=createActionsService({ontology:createOntologyService({catalog,cursorKey:randomBytes(32),policy}),policy});
 const api=buildApp({context:{readiness:[],db:sql,security:{identity:createIdentityService({config:idp.config()}),policy,catalog,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey,catalogScope:(s,i)=>catalogSearchScope(s,i,policy.versionKey),revalidate:searchRevalidators(catalog,actions,policy.versionKey),filters:searchFilters(catalog,policy)})}},onError:e=>errors.push(e)});
 const tenant='xws-tenant',a='ws-a',b='ws-b';
 try{
  await sql.withTenant(tenant,async s=>{
   // owner manages catalogues in A (A manager group). bob and carol are ONLY B: bob in the group managers of B (A group homonym), carol
   // without group. root is administrator of metastore (default admin group) and common member of B.
   for(const [ws,sub,groups] of [[a,'owner',['managers']],[b,'bob',['managers']],[b,'carol',[]],[b,'dave',[]],['default','root',['admin']],[b,'root',[]]] as const)
    await grantMembership(s,adminContext(tenant,ws),{workspaceId:ws,subjectId:sub,subjectKind:'human',groups:[...groups]});
   for(const kind of ['catalog','schema'])
    await publishPolicy(s,adminContext(tenant,a),{policyId:'manage-'+kind,workspaceId:a,subject:{kind:'group',id:'managers'},resource:{kind},operations:['create','read','write','execute','grant','use_catalog','use_schema','read_metadata','apply_tag']});
  });
  const tokens:Record<string,string>={};
  for(const [key,sub,ws] of [['ownerA','owner',a],['bobB','bob',b],['carolB','carol',b],['daveB','dave',b],['rootB','root',b]] as const)tokens[key]=await idp.token({sub,tenant,workspace:ws,scope:'datacube.read'});
  let seq=0;
  const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,who:string,payload?:object,etag?:string)=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[who]}`,'idempotency-key':`xws-${++seq}`,...(etag?{'if-match':etag}:{})},...(payload?{payload}:{})});
  const names=async(who:string)=>{const r=await call('GET','/v1/catalogs?limit=100',who);assert.equal(r.statusCode,200,r.body);return r.json().items.map((c:{name:string})=>c.name).sort();};
  const found=async(who:string,scope:'all'|'current')=>{const r=await call('GET',`/v1/search?type=catalog&scope=${scope}&limit=50`,who);assert.equal(r.statusCode,200,r.body);return r.json().items.map((v:{name:string})=>v.name).sort();};
  const bind=async(who:string,name:string,mode:'open'|'isolated',workspaces:{id:string;access:'read_only'|'read_write'}[])=>{
   const current=await call('GET',`/v1/catalogs/${name}/workspaces`,who);assert.equal(current.statusCode,200,current.body);
   const written=await call('PUT',`/v1/catalogs/${name}/workspaces`,who,{mode,workspaces:workspaces.map(w=>({...w,name:w.id}))},String(current.headers.etag));
   assert.equal(written.statusCode,200,written.body);return written;
  };
  const grant=(policyId:string,subject:{kind:'human'|'group'|'service';id:string},resource:{kind:string;id?:string},operations:string[],allowedColumns?:string[])=>sql.withTenant(tenant,s=>publishPolicy(s,adminContext(tenant,a),{policyId,workspaceId:a,subject,resource,operations,...(allowedColumns?{allowedColumns}:{})}));
  // Table in A (shared.sample.orders) with published version, sown as in the insight test: active, name and snapshot.
  const identityA=(subjectId:string,subjectKind:'human'|'service',groups:string[]):any=>({principal:{tenantId:tenant,workspaceId:a,subjectId,subjectKind,groups,purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3_600_000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:Math.floor(Date.now()/1000)+3600}});
  const seedTable=async(schema:string,table:string)=>sql.withTenant(tenant,async s=>{
   const asset=unwrap(await catalog.createAsset(s,identityA('owner','human',['managers']),{parent:null,kind:'dataset',name:table,classification:'internal'},'seed-'+table,{requestId:'seed'}));
   await s.query("INSERT INTO dados.table_names (tenant_id,workspace_id,catalog_name,schema_name,table_name,dataset_id,created_by,created_at) VALUES ($1,$2,'shared',$3,$4,$5,'owner',clock_timestamp())",[tenant,a,schema,table,asset.ref.id]);
   unwrap(await catalog.commitSnapshot(s,identityA('svc-writer','service',[]),{commit:{dataset:{tenantId:tenant,workspaceId:a,kind:'dataset',id:asset.ref.id,version:'r1'},expectedSnapshotId:null,newSnapshotId:'snap-'+table,metadataDigest:`sha256:${'1'.repeat(64)}`,runId:'seed-'+table,attemptId:'a1',fencingToken:1,idempotencyKey:'commit-'+table,validatedOutputDigest:`sha256:${'2'.repeat(64)}`},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:tenant,workspaceId:a,kind:'iceberg-binding',id:'b-'+table,version:'v1'}},{requestId:'seed'}));
   return asset.ref.id as string;
  });
  await grant('owner-datasets',{kind:'human',id:'owner'},{kind:'dataset'},['create','read','write']);
  await grant('writer-datasets',{kind:'service',id:'svc-writer'},{kind:'dataset'},['read','write']);

  // 1. `shared` is born open in A. bob and carol (only B) do not see it: no grant in origin. The group managers of B does not count in A, same name.
  assert.equal((await call('POST','/v1/catalogs','ownerA',{name:'shared'})).statusCode,201);
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','ownerA',{name:'sample'})).statusCode,201);
  assert.deepEqual(await names('bobB'),[]);
  assert.deepEqual(await names('carolB'),[]);
  assert.equal((await call('GET','/v1/catalogs/shared','bobB')).statusCode,404);
  assert.deepEqual(await found('bobB','all'),[]);
  // USE CATALOG straight to bob, recorded in A: the catalog appears in B (list, detail and search "All workspaces") without membership in A; carol goes on with nothing.
  await grant('bob-use-catalog',{kind:'human',id:'bob'},{kind:'catalog',id:'shared'},['use_catalog']);
  assert.deepEqual(await names('bobB'),['shared']);
  assert.equal((await call('GET','/v1/catalogs/shared','bobB')).statusCode,200);
  assert.deepEqual(await found('bobB','all'),['shared']);
  assert.deepEqual(await found('bobB','current'),[]);
  assert.deepEqual(await names('carolB'),[]);
  assert.equal((await call('GET','/v1/catalogs/shared','carolB')).statusCode,404);
  // The content follows the privileges: without USE SCHEMA/SELECT the scheme does not appear; with a straight grant in the scheme, appears.
  const noSchemas=await call('GET','/v1/catalogs/shared/schemas?limit=50','bobB');
  assert.ok(noSchemas.statusCode===404||noSchemas.statusCode===200&&noSchemas.json().items.length===0,noSchemas.body);
  await grant('bob-read-schemas',{kind:'human',id:'bob'},{kind:'schema'},['read','use_schema']);
  const schemas=await call('GET','/v1/catalogs/shared/schemas?limit=50','bobB');
  assert.equal(schemas.statusCode,200,schemas.body);assert.deepEqual(schemas.json().items.map((x:{name:string})=>x.name),['sample']);
  // Scheme tables (review #780, P3b): with USE CATALOG + USE SCHEMA + SELECT (here is `read` in the schema, which goes down to tables as in
  // Datacube Catalog) the list shows the visible tables, such as detail; carol with USE CATALOG + USE SCHEMA only opens the list, but empty.
  await seedTable('sample','orders');
  const tables=await call('GET','/v1/catalogs/shared/schemas/sample/tables?limit=50','bobB');
  assert.equal(tables.statusCode,200,tables.body);assert.deepEqual(tables.json().items.map((x:{name:string})=>x.name),['orders']);
  // The detail asks for columns allowed (SELECT in the table with columns); only the `read` of the scheme, without column, is 403 per drawing (access.ts).
  await grant('bob-select',{kind:'human',id:'bob'},{kind:'dataset'},['read'],['id']);
  assert.equal((await call('GET','/v1/tables/shared/sample/orders','bobB')).statusCode,200);
  assert.equal((await call('GET','/v1/catalogs/shared/schemas/sample/tables?limit=50','carolB')).statusCode,404,'without privilege in the scheme the list follows 404');
  await grant('carol-use',{kind:'human',id:'carol'},{kind:'catalog',id:'shared'},['use_catalog','use_schema']);
  const useOnly=await call('GET','/v1/catalogs/shared/schemas/sample/tables?limit=50','carolB');
  assert.equal(useOnly.statusCode,200,useOnly.body);assert.deepEqual(useOnly.json().items,[],'without SELECT table does not appear');

  // 2. Isolated without bond with B: some of B even with grant (list, detail, search), also for the administrator of the metastore.
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'}]);
  assert.deepEqual(await names('bobB'),[]);
  assert.equal((await call('GET','/v1/catalogs/shared','bobB')).statusCode,404);
  assert.deepEqual(await found('bobB','all'),[]);
  assert.deepEqual(await names('rootB'),[]);
  assert.deepEqual(await found('rootB','all'),[]);
  // 6a-2: by SQL governance the catalog also does not exist (404), nor for the administrator of the metastore.
  const sqlCommand=(who:string,statement:string)=>call('POST','/v1/sql-commands',who,{statement});
  assert.equal((await sqlCommand('bobB','CREATE TABLE shared.sample.from_b (id INT)')).statusCode,404,'unbound isolate: CREATE TABLE of B');
  assert.equal((await sqlCommand('rootB','CREATE TABLE shared.sample.from_root (id INT)')).statusCode,404,'unbound isolate: CREATE TABLE from administrator');

  // 3. read_only to B: bob (now with MANAGE direct in the catalog and in the A schemes) reads, but no writing passes; neither does the metastore administrator.
  await grant('bob-manage-catalog',{kind:'human',id:'bob'},{kind:'catalog',id:'shared'},['read','execute','write','delete','publish','grant','replace_snapshot','create_volume','create_function','use_catalog','use_schema','read_metadata','apply_tag','create_schema','create']);
  await grant('bob-manage-schemas',{kind:'human',id:'bob'},{kind:'schema'},['read','execute','write','delete','publish','grant','use_schema','read_metadata','apply_tag','create']);
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_only'}]);
  assert.deepEqual(await names('bobB'),['shared']);
  assert.deepEqual(await found('bobB','all'),['shared']);
  const detail=await call('GET','/v1/catalogs/shared','bobB');assert.equal(detail.statusCode,200);assert.equal(detail.json().workspaceAccess,'read_only');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','bobB',{name:'from_b'})).statusCode,403,'read_only: Create scheme');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','rootB',{name:'from_root'})).statusCode,403,'read_only applies to the metastore administrator');
  const tags=await call('GET','/v1/tags/catalog/shared','bobB');assert.equal(tags.statusCode,200,tags.body);
  assert.equal((await call('PUT','/v1/tags/catalog/shared','bobB',{tags:[{key:'team',value:'b'}]},String(tags.headers.etag))).statusCode,403,'read_only: tags');
  assert.equal((await call('PUT','/v1/catalogs/shared','bobB',{description:'from B'},String(detail.headers.etag))).statusCode,403,'read_only: description');
  // 6a-2: All written by the SQL of governance (/v1/sql-commands) refuses in read_only, even with MANAGE (bob) and for the administrator of the metastore (root).
  for(const [who,statement] of [['bobB','CREATE TABLE shared.sample.from_b (id INT)'],['rootB','CREATE TABLE shared.sample.from_root (id INT)'],['bobB',"CREATE FUNCTION shared.sample.is_one(v INT) RETURNS BOOLEAN RETURN v = 1"],['bobB','DROP FUNCTION shared.sample.is_one'],['bobB','CREATE POLICY from_b ON CATALOG shared GRANT SELECT TO `bob` FOR TABLES'],['bobB','DROP POLICY nothing ON CATALOG shared'],['bobB','ALTER TABLE shared.sample.orders DROP ROW FILTER']] as const){
   const r=await sqlCommand(who,statement);assert.equal(r.statusCode,403,`read_only: ${who} ${statement} -> ${r.body}`);
  }
  assert.equal((await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM dados.table_names WHERE tenant_id=$1 AND table_name IN ('from_b','from_root')",[tenant]))).rows[0]!.n,0,'Nothing was created in A or B');
  // Revision of #780 (P2): managing the link is also written. From B in read_only, neither MANAGE (bob) nor the Metastore administrator (root) exchange
  // the links; the tab says `editable:false` and PUT refuses, without changing anything.
  for(const who of ['bobB','rootB']){
   const tab=await call('GET','/v1/catalogs/shared/workspaces',who);assert.equal(tab.statusCode,200,tab.body);
   assert.equal(tab.json().editable,false,who+': read_only não edita o vínculo');
   assert.equal((await call('PUT','/v1/catalogs/shared/workspaces',who,{mode:'open',workspaces:[]},String(tab.headers.etag))).statusCode,403,who+': PUT de B em read_only');
  }
  const unchanged=await call('GET','/v1/catalogs/shared/workspaces','ownerA');
  assert.equal(unchanged.json().mode,'isolated');assert.deepEqual(unchanged.json().workspaces.map((w:{id:string;access:string})=>[w.id,w.access]),[[a,'read_write'],[b,'read_only']]);
  // read_write: the same writings pass through Bob's privileges.
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_write'}]);
  assert.equal((await call('GET','/v1/catalogs/shared','bobB')).json().workspaceAccess,'read_write');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','bobB',{name:'from_b'})).statusCode,201,'read_write: Create scheme');
  const tagsRw=await call('GET','/v1/tags/catalog/shared','bobB');
  assert.equal((await call('PUT','/v1/tags/catalog/shared','bobB',{tags:[{key:'team',value:'b'}]},String(tagsRw.headers.etag))).statusCode,200,'read_write: tags');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','carolB',{name:'from_carol'})).statusCode,403,'read_write without privilege remains refused');
  // 6a-2: read_write CREATE TABLE from B in A by the governance SQL does not yet exist (422); never creates copy in B.
  const rw=await sqlCommand('bobB','CREATE TABLE shared.sample.from_b (id INT)');assert.equal(rw.statusCode,422,rw.body);assert.equal(rw.json().code,'capability_unsupported');
  assert.equal((await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM dados.table_names WHERE tenant_id=$1 AND table_name='from_b'",[tenant]))).rows[0]!.n,0,'read_write does not record yet, and does not create copy in B');
  // 6a-2c: functions. bob (CREATE FUNCTION in the A scheme, direct grant) creates the function of B in read_write: it is born in A (function_names and artifact),
  // appears in the list and in DESCRIBE from B; carol (without grant) does not see it; A the owner (catalogue manager) sees it.
  await grant('bob-create-function',{kind:'human',id:'bob'},{kind:'schema'},['create_function']);
  const fnCreated=await sqlCommand('bobB',"CREATE FUNCTION shared.sample.is_one(v INT) RETURNS BOOLEAN RETURN v = 1");assert.equal(fnCreated.statusCode,200,fnCreated.body);
  assert.deepEqual((await sql.withTenant(tenant,s=>s.query("SELECT workspace_id FROM dados.function_names WHERE tenant_id=$1 AND function_name='is_one' AND deleted_at IS NULL",[tenant]))).rows.map(r=>r.workspace_id),[a],'function lives in A');
  assert.deepEqual((await sql.withTenant(tenant,s=>s.query("SELECT workspace_id FROM fundacao.artifacts WHERE tenant_id=$1 AND kind='function' AND artifact_id=(SELECT artifact_id FROM dados.function_names WHERE tenant_id=$1 AND function_name='is_one' AND deleted_at IS NULL)",[tenant]))).rows.map(r=>r.workspace_id),[a],'o artefato vive em A');
  const fnList=await call('GET','/v1/functions?catalog=shared&schema=sample','bobB');assert.equal(fnList.statusCode,200,fnList.body);assert.deepEqual(fnList.json().items.map((f:{name:string})=>f.name),['shared.sample.is_one']);
  const fnGet=await call('GET','/v1/functions/shared/sample/is_one','bobB');assert.equal(fnGet.statusCode,200,fnGet.body);assert.equal(fnGet.json().body,'v = 1');
  const described=await sqlCommand('bobB','DESCRIBE FUNCTION shared.sample.is_one');assert.equal(described.statusCode,200,described.body);
  assert.equal((await call('GET','/v1/functions/shared/sample/is_one','carolB')).statusCode,404,'without grant function does not exist for carol');
  assert.equal((await call('GET','/v1/functions/shared/sample/is_one','ownerA')).statusCode,200,'A o owner reads the created function of B');
  // Returning to read_only: read and DESCRIBE continue; DROP and CREATE OR REPLACE refuse with 403, also for the administrator of the metastore.
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_only'}]);
  assert.equal((await call('GET','/v1/functions/shared/sample/is_one','bobB')).statusCode,200);
  assert.equal((await sqlCommand('bobB','DESCRIBE FUNCTION shared.sample.is_one')).statusCode,200);
  assert.equal((await sqlCommand('bobB','DROP FUNCTION shared.sample.is_one')).statusCode,403);
  assert.equal((await sqlCommand('rootB',"CREATE OR REPLACE FUNCTION shared.sample.is_one(v INT) RETURNS BOOLEAN RETURN v = 2")).statusCode,403);
  // Revision (P2): without any grant in A, dave does not find out what exists: PUT and DELETE function respond 404, equal to the nonexistent scheme,
  // not 403 of the link. carol (USE CATALOG/USE SCHEMA, without CREATE FUNCTION) receives 403, the same answer from the workspace itself.
  const fnBody={language:'sql',parameters:[{name:'v',type:'integer'}],returnType:'boolean',body:'v = 1',deterministic:true};
  for(const path of ['shared/sample/zz','shared/nosuch/zz','shared/sample/is_one']){
   assert.equal((await call('PUT',`/v1/functions/${path}`,'daveB',fnBody)).statusCode,404,'dave PUT '+path);
   assert.equal((await call('DELETE',`/v1/functions/${path}`,'daveB',undefined,'"1"')).statusCode,404,'dave DELETE '+path);
  }
  assert.equal((await call('PUT','/v1/functions/shared/sample/zz','carolB',fnBody)).statusCode,403,'carol with USE and without CREATE FUNCTION');
  await bind('ownerA','shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_write'}]);
  assert.equal((await sqlCommand('bobB','DROP FUNCTION shared.sample.is_one')).statusCode,200,'read_write: bob (function owner) deletes from B');
  assert.equal((await call('GET','/v1/functions/shared/sample/is_one','ownerA')).statusCode,404);
  assert.equal((await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM dados.schemas WHERE catalog_name='shared' AND schema_name='from_b' AND workspace_id=$1",[a]))).rows[0]!.n,1,'the scheme lives at source');

  // 4. Workspaces tab: `editable` says who edits (owner, metastore administrator, MANAGE); carol with READ METADATA sees and PUT refuses.
  await grant('carol-read-metadata',{kind:'human',id:'carol'},{kind:'catalog',id:'shared'},['read_metadata']);
  const forCarol=await call('GET','/v1/catalogs/shared/workspaces','carolB');assert.equal(forCarol.statusCode,200,forCarol.body);
  assert.equal(forCarol.json().editable,false);
  assert.deepEqual(forCarol.json().workspaces.map((w:{id:string;access:string})=>[w.id,w.access]),[[a,'read_write'],[b,'read_write']]);
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','carolB',{mode:'open',workspaces:[]},String(forCarol.headers.etag))).statusCode,403);
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','ownerA')).json().editable,true);
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','rootB')).json().editable,true);
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','bobB')).json().editable,true,'MANAGE in the catalogue edits as in the reference');
  // From B to read_write PUT passes (bob with MANAGE); the tab audit does not gain writing line just by calculating `editable`.
  const before=(await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'policy.%' AND subject_id='carol'",[tenant]))).rows[0]!.n;
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','carolB')).statusCode,200);
  const after=(await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'policy.%' AND subject_id='carol'",[tenant]))).rows[0]!.n;
  assert.equal(after-before,1,'the GET of the tab reads only (read_metadata), not the six administrative decisions');
  const fromB=await call('GET','/v1/catalogs/shared/workspaces','bobB');
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','bobB',{mode:'isolated',workspaces:[{id:a,name:a,access:'read_write'},{id:b,name:b,access:'read_write'}]},String(fromB.headers.etag))).statusCode,200,'read_write: MANAGE of B manages the bond');

  // 5. All worksspaces, again with the open: bob catalogue and the metastore administrator see it from B; the unbound A isolate (`private_a`)
  // does not appear in B for anyone, nor for the metastore administrator; carol, without privilege, sees nothing.
  await bind('ownerA','shared','open',[{id:a,access:'read_write'}]);
  assert.equal((await call('POST','/v1/catalogs','ownerA',{name:'private_a'})).statusCode,201);
  await bind('ownerA','private_a','isolated',[{id:a,access:'read_write'}]);
  assert.deepEqual(await found('bobB','all'),['shared']);
  assert.deepEqual(await names('bobB'),['shared']);
  assert.deepEqual(await found('rootB','all'),['shared']);
  assert.deepEqual(await names('rootB'),['shared']);
  assert.deepEqual(await found('carolB','all'),['shared'],'USE CATALOG is enough to see the catalog; the insulated does not appear');
  assert.deepEqual(await names('ownerA'),['private_a','shared']);
 }finally{await api.close();await idp.stop();await db.drop();assert.deepEqual(errors,[]);}
});
