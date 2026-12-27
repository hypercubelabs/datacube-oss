// DAT-248 (6a-2b, ADR-28). Test volumes in a catalog from another workspace in the same account.
// Resolve the source by name or ID and check bindings and direct source grants before accessing paths or bytes.
// An unbound isolated catalog returns 404 in B. A read_only binding forbids writes (403), while read_write
// writes only to A. No row, policy or remote volume object is created in B.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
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
import { createStorage } from '@datacube/storage';
import { adminContext } from '@datacube/runs/testing';
import { FakeAws } from '../../../storage/test/support/fake-aws.ts';
import { buildApp } from '../../src/index.ts';

const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');

test('catalogue volumes of other workspace: reading only with grant in origin; hidden isolated; read_only written refusal; read_write only records in source',async()=>{
 const db=await createTestDb(),sql=db.openApp(8),idp=await TestIdp.start(),aws=new FakeAws(),policy={versionKey:randomBytes(32)};
 aws.addStatic('xwsv','xwsv-secret');await aws.start();
 const catalog=createCatalogService({cursorKey:randomBytes(32),policy,publisher:new FakeSnapshotPublisher()}),errors:unknown[]=[];
 const storage=createStorage({endpoint:aws.url,bucket:aws.bucket,region:'us-east-1',accessKey:'xwsv',secretKey:'xwsv-secret',polarisEndpoint:aws.url,polarisCatalog:'datacube',polarisCredentialFile:'unused',readerRoleArn:'arn:aws:iam::123456789012:role/reader',credentialTtlSeconds:900}).bind(catalog,policy.versionKey);
 const actions=createActionsService({ontology:createOntologyService({catalog,cursorKey:randomBytes(32),policy}),policy});
 const api=buildApp({context:{readiness:[],db:sql,security:{identity:createIdentityService({config:idp.config()}),policy,catalog,storage,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey,catalogScope:(s,i)=>catalogSearchScope(s,i,policy.versionKey),revalidate:searchRevalidators(catalog,actions,policy.versionKey),filters:searchFilters(catalog,policy)})}},onError:e=>errors.push(e)});
 const tenant='xwsv-tenant',a='ws-a',b='ws-b';
 try{
  await sql.withTenant(tenant,async s=>{
   for(const [ws,sub,groups] of [[a,'owner',['managers']],[b,'bob',[]],[b,'carol',[]],['default','root',['admin']],[b,'root',[]]] as const)
    await grantMembership(s,adminContext(tenant,ws),{workspaceId:ws,subjectId:sub,subjectKind:'human',groups:[...groups]});
   for(const kind of ['catalog','schema'])
    await publishPolicy(s,adminContext(tenant,a),{policyId:'manage-'+kind,workspaceId:a,subject:{kind:'group',id:'managers'},resource:{kind},operations:['create','read','write','execute','grant','use_catalog','use_schema','read_metadata','apply_tag','create_volume']});
  });
  const tokens:Record<string,string>={};
  for(const [key,sub,ws] of [['ownerA','owner',a],['bobB','bob',b],['carolB','carol',b],['rootB','root',b]] as const)tokens[key]=await idp.token({sub,tenant,workspace:ws,scope:'datacube.read'});
  let seq=0;
  const call=(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,who:string,payload?:object|Buffer,headers:Record<string,string>={})=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[who]}`,'idempotency-key':`xwsv-${++seq}`,...headers},...(payload?{payload:payload as object}:{})});
  const mut=(revision:number|string)=>({'if-match':`"${revision}"`});
  const bind=async(name:string,mode:'open'|'isolated',workspaces:{id:string;access:'read_only'|'read_write'}[])=>{
   const current=await call('GET',`/v1/catalogs/${name}/workspaces`,'ownerA');assert.equal(current.statusCode,200,current.body);
   const written=await call('PUT',`/v1/catalogs/${name}/workspaces`,'ownerA',{mode,workspaces:workspaces.map(w=>({...w,name:w.id}))},{'if-match':String(current.headers.etag)});
   assert.equal(written.statusCode,200,written.body);
  };
  const grant=(policyId:string,subject:{kind:'human';id:string},resource:{kind:string;id?:string},operations:string[])=>sql.withTenant(tenant,s=>publishPolicy(s,adminContext(tenant,a),{policyId,workspaceId:a,subject,resource,operations}));
  const volumeRevision=async(who:string,id:string)=>{const r=await call('GET',`/v1/volumes/${id}`,who);assert.equal(r.statusCode,200,r.body);return r.json().revision as number;};
  // upload 1 part + complete, like `who` (of A or B); returns the status of the complete or the first stage refused.
  const send=async(who:string,id:string,path:string,bytes:Buffer)=>{
   const created=await call('POST',`/v1/volumes/${id}/uploads`,who,{path,sizeBytes:bytes.length,contentType:'text/plain'},mut(await volumeRevision(who,id)));
   if(created.statusCode!==201)return created;
   const up=created.json();
   const part=await call('PUT',`/v1/volumes/${id}/uploads/${up.ref.id}/parts/1`,who,bytes,{...mut(up.revision),'content-type':'application/octet-stream'});
   assert.equal(part.statusCode,200,part.body);
   return call('POST',`/v1/volumes/${id}/uploads/${up.ref.id}/complete`,who,{parts:[{partNumber:1,sha256:sha(bytes)}]},mut(part.json().revision));
  };
  const listNames=async(who:string)=>{const r=await call('GET','/v1/catalogs/shared/schemas/sample/volumes?limit=50',who);return r.statusCode===200?r.json().items.map((v:{name:string})=>v.name).sort():r.statusCode;};
  const count=async(table:string,ws:string)=>(await sql.withTenant(tenant,s=>s.query(`SELECT count(*)::int AS n FROM dados.${table} WHERE tenant_id=$1 AND workspace_id=$2`,[tenant,ws]))).rows[0]!.n as number;

  // 1. owner creates in A the `shared` catalog (open), the `sample` schema and a volume managed with a file.
  assert.equal((await call('POST','/v1/catalogs','ownerA',{name:'shared'})).statusCode,201);
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','ownerA',{name:'sample'})).statusCode,201);
  const created=await call('POST','/v1/catalogs/shared/schemas/sample/volumes','ownerA',{name:'docs'});assert.equal(created.statusCode,201,created.body);
  const id=created.json().ref.id as string,hello=Buffer.from('olá do workspace A');
  assert.equal((await send('ownerA',id,'hello.txt',hello)).statusCode,201);

  // 2. bob (B only) with DIRETOS grants in A reads all of B; carol (USE only) does not see the volume. Without grant in origin, nor does the list open to bob.
  assert.notEqual(await listNames('bobB'),200);
  await grant('bob-use',{kind:'human',id:'bob'},{kind:'catalog',id:'shared'},['use_catalog','use_schema']);
  await grant('carol-use',{kind:'human',id:'carol'},{kind:'catalog',id:'shared'},['use_catalog','use_schema']);
  for(const who of ['bob','carol'])await grant(who+'-use-schema',{kind:'human',id:who},{kind:'schema'},['use_schema']);
  await grant('bob-read-volume',{kind:'human',id:'bob'},{kind:'volume',id},['read']);
  assert.deepEqual(await listNames('bobB'),['docs']);
  assert.deepEqual(await listNames('carolB'),[],'without read in volume the list comes empty');
  const seen=await call('GET',`/v1/volumes/${id}`,'bobB');assert.equal(seen.statusCode,200,seen.body);assert.equal(seen.json().ref.workspaceId,a,'o volume mora na origem');
  const entries=await call('GET',`/v1/volumes/${id}/entries`,'bobB');assert.equal(entries.statusCode,200,entries.body);assert.deepEqual(entries.json().items.map((e:{path:string})=>e.path),['hello.txt']);
  const file=await call('GET',`/v1/volumes/${id}/files?path=hello.txt`,'bobB');assert.equal(file.statusCode,200);assert.deepEqual(file.rawPayload,hello);
  for(const url of [`/v1/volumes/${id}`,`/v1/volumes/${id}/entries`,`/v1/volumes/${id}/files?path=hello.txt`])assert.equal((await call('GET',url,'carolB')).statusCode,404,'carol: '+url);
  // Revision (P2): Without reading, no writing reveals that the volume exists: the same answer of the nonexistent id (404), not 403 of the bond.
  const leakProbe=async(who:string,volume:string)=>[
   (await call('DELETE',`/v1/volumes/${volume}`,who,undefined,mut(1))).statusCode,
   (await call('POST',`/v1/volumes/${volume}/directories`,who,{path:'x'},mut(1))).statusCode,
   (await call('POST',`/v1/volumes/${volume}/uploads`,who,{path:'x.txt',sizeBytes:1,contentType:'text/plain'},mut(1))).statusCode,
   (await call('DELETE',`/v1/volumes/${volume}/entries?path=hello.txt`,who,undefined,mut(1))).statusCode,
   (await call('PATCH',`/v1/volumes/${volume}`,who,{name:'renamed'},mut(1))).statusCode,
  ];
  assert.deepEqual(await leakProbe('carolB',id),[404,404,404,404,404],'carol without read: written respond as nonexistent volume');
  assert.deepEqual(await leakProbe('carolB','vol-00000000-0000-4000-8000-000000000000'),[404,404,404,404,404],'id inexistente');

  // 3. Isolated without bond with B: the volume disappears by name and id, also for bob (with grants) and for the administrator of the metastore.
  await bind('shared','isolated',[{id:a,access:'read_write'}]);
  assert.equal(await listNames('bobB'),404);assert.equal(await listNames('rootB'),404);
  for(const who of ['bobB','rootB'])for(const url of [`/v1/volumes/${id}`,`/v1/volumes/${id}/entries`,`/v1/volumes/${id}/files?path=hello.txt`])assert.equal((await call('GET',url,who)).statusCode,404,who+': '+url);

  // 4. read_only for B: bob (with write in volume and create_volume) reads, but no writing passes.
  await grant('bob-write-volume',{kind:'human',id:'bob'},{kind:'volume',id},['write']);
  await grant('bob-create-volume',{kind:'human',id:'bob'},{kind:'schema'},['create_volume']);
  await bind('shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_only'}]);
  assert.deepEqual(await listNames('bobB'),['docs']);
  assert.equal((await call('GET',`/v1/volumes/${id}`,'bobB')).statusCode,200);
  assert.equal((await call('GET',`/v1/volumes/${id}/files?path=hello.txt`,'bobB')).statusCode,200);
  let rev=await volumeRevision('bobB',id);
  assert.equal((await call('POST',`/v1/volumes/${id}/directories`,'bobB',{path:'ro'},mut(rev))).statusCode,403,'read_only: directory');
  assert.equal((await call('POST',`/v1/volumes/${id}/uploads`,'bobB',{path:'ro.txt',sizeBytes:3,contentType:'text/plain'},mut(rev))).statusCode,403,'read_only: upload');
  assert.equal((await call('DELETE',`/v1/volumes/${id}/entries?path=hello.txt`,'bobB',undefined,mut(rev))).statusCode,403,'read_only: Delete file');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas/sample/volumes','bobB',{name:'from_b'})).statusCode,403,'read_only: criar volume');
  assert.equal((await call('GET',`/v1/volumes/${id}/files?path=hello.txt`,'bobB')).statusCode,200,'a leitura segue');

  // 5. read_write: bob writes in origin (A); carol (read only) remains refused; nothing is born in B.
  await bind('shared','isolated',[{id:a,access:'read_write'},{id:b,access:'read_write'}]);
  await grant('carol-read-volume',{kind:'human',id:'carol'},{kind:'volume',id},['read']);
  rev=await volumeRevision('bobB',id);
  assert.equal((await call('POST',`/v1/volumes/${id}/directories`,'carolB',{path:'carol'},mut(rev))).statusCode,403,'carol without write');
  const dir=await call('POST',`/v1/volumes/${id}/directories`,'bobB',{path:'inbox'},mut(rev));assert.equal(dir.statusCode,201,dir.body);
  const fromB=Buffer.from('escrito por bob, de B');
  const done=await send('bobB',id,'inbox/from_b.txt',fromB);assert.equal(done.statusCode,201,done.body);
  const seenByOwner=await call('GET',`/v1/volumes/${id}/entries?path=inbox`,'ownerA');assert.equal(seenByOwner.statusCode,200,seenByOwner.body);
  assert.deepEqual(seenByOwner.json().items.map((e:{path:string})=>e.path),['inbox/from_b.txt']);
  assert.deepEqual((await call('GET',`/v1/volumes/${id}/files?path=inbox/from_b.txt`,'ownerA')).rawPayload,fromB);
  const owners=(await sql.withTenant(tenant,s=>s.query("SELECT workspace_id FROM dados.volume_entries WHERE tenant_id=$1 AND path='inbox/from_b.txt'",[tenant]))).rows.map(r=>r.workspace_id);
  assert.deepEqual(owners,[a],'the entry is at source');
  // New volume created from B is born in A (owner bob, owner policy in A); remote EXTERNAL is refused (422).
  const remote=await call('POST','/v1/catalogs/shared/schemas/sample/volumes','bobB',{name:'from_b'});assert.equal(remote.statusCode,201,remote.body);
  assert.equal(remote.json().ref.workspaceId,a);
  const external=await call('POST','/v1/catalogs/shared/schemas/sample/volumes','bobB',{name:'ext_b',volumeType:'EXTERNAL',storageLocation:'s3://bucket/path'});
  assert.equal(external.statusCode,422,external.body);assert.equal(external.json().code,'capability_unsupported');
  const ownerPolicy=(await sql.withTenant(tenant,s=>s.query("SELECT workspace_id FROM fundacao.policies WHERE tenant_id=$1 AND policy_id=$2",[tenant,'owner-read-'+remote.json().ref.id]))).rows.map(r=>r.workspace_id);
  assert.deepEqual(ownerPolicy,[a],'the remote volume owner policy is recorded at source of the data.');
  for(const table of ['volumes','volume_entries','volume_uploads','volume_upload_parts','volume_cleanup'])assert.equal(await count(table,b),0,`No ${table} in B`);
  // Delete remote volume remains possible to the owner (bob) with read_write link, and only disappears at source.
  assert.equal((await call('DELETE',`/v1/volumes/${remote.json().ref.id}`,'bobB',undefined,mut(remote.json().revision))).statusCode,204);
  assert.equal(await count('volumes',b),0);
 }finally{await api.close();await idp.stop();await aws.stop();await db.drop();assert.deepEqual(errors,[]);}
});
