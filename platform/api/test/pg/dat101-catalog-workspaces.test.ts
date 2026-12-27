// C-A: two real memberships; no consumer group turns into grant of origin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { createCatalogService,unwrap,ensureDefaultNamespaces,catalogSearchScope } from '@datacube/catalog';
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
import { identityOf } from '../../../runs/test/pg/world.ts';
import { Denied } from '@datacube/catalog';
import { digest } from '@datacube/contracts-ts';
import { buildApp } from '../../src/index.ts';

test('canonical bindings: CAS, directory names, origin membership, read_only and empty isolation prevail over grants',async()=>{
 const db=await createTestDb(),sql=db.openApp(8),idp=await TestIdp.start(),policy={versionKey:randomBytes(32)};
 const catalog=createCatalogService({cursorKey:randomBytes(32),policy,publisher:new FakeSnapshotPublisher()}),errors:unknown[]=[];
 const actions=createActionsService({ontology:createOntologyService({catalog,cursorKey:randomBytes(32),policy}),policy});
 const api=buildApp({context:{readiness:[],db:sql,security:{identity:createIdentityService({config:idp.config()}),policy,catalog,search:createSearchService({cursorKey:randomBytes(32),policyVersionKey:policy.versionKey,catalogScope:(s,i)=>catalogSearchScope(s,i,policy.versionKey),revalidate:searchRevalidators(catalog,actions,policy.versionKey),filters:searchFilters(catalog,policy)})}},onError:e=>errors.push(e)});
 const tenant='ca-tenant',source='origin',consumer='consumer';
 try{
  await sql.withTenant(tenant,async s=>{
   for(const [ws,sub,groups] of [[source,'owner',['managers']],[consumer,'owner',[]],[source,'reader',['readers']],[consumer,'reader',['managers']],[consumer,'outsider',['managers']],[source,'grantor',[]]] as const)
    await grantMembership(s,adminContext(tenant,ws),{workspaceId:ws,subjectId:sub,subjectKind:'human',groups:[...groups]});
   for(const kind of ['catalog','schema']){
    await publishPolicy(s,adminContext(tenant,source),{policyId:'manage-'+kind,workspaceId:source,subject:{kind:'group',id:'managers'},resource:{kind},operations:['create','read','write','execute','grant']});
    await publishPolicy(s,adminContext(tenant,source),{policyId:'read-'+kind,workspaceId:source,subject:{kind:'group',id:'readers'},resource:{kind},operations:['read']});
   }
  });
  const tokens:Record<string,string>={};
  for(const [key,sub,ws,t] of [['local','owner',source,tenant],['remote','owner',consumer,tenant],['reader','reader',consumer,tenant],['outsider','outsider',consumer,tenant],['grantor','grantor',source,tenant],['foreign','owner',source,'ca-foreign']] as const){
   if(key==='foreign')await sql.withTenant(t,s=>grantMembership(s,adminContext(t,ws),{workspaceId:ws,subjectId:sub,subjectKind:'human',groups:['managers']}));
   tokens[key]=await idp.token({sub,tenant:t,workspace:ws,scope:'datacube.read'});
  }
  let seq=0;
  const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,who='local',payload?:object,etag?:string,key?:string)=>api.inject({method,url,headers:{authorization:`Bearer ${tokens[who]}`,'idempotency-key':key??`ca-${++seq}`,...(etag?{'if-match':etag}:{})},...(payload?{payload}:{})});
  assert.equal((await call('POST','/v1/catalogs','local',{name:'shared'})).statusCode,201);
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','local',{name:'sample'})).statusCode,201);
  const first=await call('GET','/v1/catalogs/shared/workspaces');
  assert.equal(first.statusCode,200);assert.equal(first.json().mode,'open');
  const id=first.json().catalogId;assert.match(id,/^cat:[a-f0-9]{32}$/);
  const body={mode:'isolated',workspaces:[{id:source,name:'forged-origin',access:'read_write'},{id:consumer,name:'forged-consumer',access:'read_only'}]};
  const written=await call('PUT','/v1/catalogs/shared/workspaces','local',body,String(first.headers.etag),'same-write');
  assert.equal(written.statusCode,200,written.body);assert.equal(written.json().revision,2);
  assert.equal(written.json().workspaces.find((w:{id:string})=>w.id===consumer).name,consumer);
  assert.deepEqual((await call('PUT','/v1/catalogs/shared/workspaces','local',body,String(first.headers.etag),'same-write')).json(),written.json());
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','local',body,String(first.headers.etag))).statusCode,409);
  assert.equal((await call('GET','/v1/catalogs/'+encodeURIComponent(id)+'/workspaces')).statusCode,200);
  assert.equal((await call('GET','/v1/catalogs/shared','remote')).statusCode,200);
  assert.equal((await call('GET','/v1/catalogs/shared','reader')).statusCode,200);
  const search=await call('GET','/v1/search?type=schema&sort=title','remote');assert.equal(search.statusCode,200,search.body);assert.deepEqual(search.json().items.map((v:{resource:{workspaceId:string};path:string;name:string})=>[v.resource.workspaceId,v.path,v.name]),[[source,'shared','sample']]);
  assert.deepEqual((await call('GET','/v1/search?type=schema','outsider')).json().items,[]);
  // DAT-248 (GOV-06): Scope=current leaves out the catalog on; all (default) returns it with the source workspace; no membership does not appear; the cursor of one scope does not count in the other.
  assert.deepEqual((await call('GET','/v1/search?type=schema&scope=all','remote')).json().items.map((v:{resource:{workspaceId:string}})=>v.resource.workspaceId),[source]);
  assert.deepEqual((await call('GET','/v1/search?type=schema&scope=current','remote')).json().items,[]);
  assert.deepEqual((await call('GET','/v1/search?type=schema&scope=all','outsider')).json().items,[]);
  assert.deepEqual((await call('GET','/v1/search?type=schema&scope=current','local')).json().items.map((v:{resource:{workspaceId:string}})=>v.resource.workspaceId),[source]);
  assert.equal((await call('GET','/v1/search?type=schema&scope=other','remote')).statusCode,400);
  assert.equal((await call('GET','/v1/search?type=schema&scope=%73ource','remote')).statusCode,400);
  const paged=await call('GET','/v1/search?types=catalog,schema&scope=all&limit=1','remote');assert.equal(paged.statusCode,200,paged.body);
  assert.ok(paged.json().page.nextCursor,'the first page needs to continue');
  assert.equal((await call('GET','/v1/search?types=catalog,schema&scope=all&limit=1&cursor='+encodeURIComponent(paged.json().page.nextCursor),'remote')).statusCode,200);
  const pagedCurrent=await call('GET','/v1/search?types=catalog,schema&scope=current&limit=1','local');assert.ok(pagedCurrent.json().page.nextCursor);
  assert.equal((await call('GET','/v1/search?types=catalog,schema&scope=all&limit=1&cursor='+encodeURIComponent(pagedCurrent.json().page.nextCursor),'local')).statusCode,400);
  assert.equal((await call('GET','/v1/search?types=catalog,schema&scope=current&limit=1&cursor='+encodeURIComponent(paged.json().page.nextCursor),'remote')).statusCode,400);
  assert.equal((await call('GET','/v1/catalogs/shared','outsider')).statusCode,404);
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','foreign')).statusCode,404);
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','remote',{name:'blocked'})).statusCode,403);
  const empty=await call('PUT','/v1/catalogs/shared/workspaces','local',{mode:'isolated',workspaces:[]},String(written.headers.etag));
  assert.equal(empty.statusCode,200);
  const grey=await call('GET','/v1/catalogs/shared');assert.equal(grey.statusCode,200);assert.equal(grey.json().workspaceAccess,'none','owner sees control metadata without releasing data');
  assert.equal((await call('GET','/v1/catalogs/shared/schemas')).statusCode,404,'owner does not use catalog without binding');
  assert.deepEqual((await call('GET','/v1/search?type=schema','remote')).json().items,[],'search applies binding before counting');
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces')).statusCode,200,'owner recovers isolated bindings');
  const restored=await call('PUT','/v1/catalogs/shared/workspaces','local',{...body,workspaces:body.workspaces.map(w=>({...w,access:'read_write'}))},String(empty.headers.etag));
  assert.equal(restored.statusCode,200);
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','reader',{name:'group_escalation'})).statusCode,403,'Consumer managers group is not valid at source');
  assert.equal((await call('POST','/v1/catalogs/shared/schemas','remote',{name:'remote_created'})).statusCode,201);
  const policyCreated=await call('POST','/v1/policies','local',{name:'canonical filter',type:'row_filter',securable:'catalog:'+id,expression:'false'});assert.equal(policyCreated.statusCode,201,policyCreated.body);
  assert.equal(policyCreated.json().securable,'catalog:shared');
  assert.equal((await call('GET','/v1/policies?securable='+encodeURIComponent('catalog:'+id))).json().items[0].securable,'catalog:shared');
  assert.equal((await call('DELETE','/v1/policies/'+policyCreated.json().id,'local',undefined,String(policyCreated.headers.etag))).statusCode,204);
  const remoteSchema=await call('GET','/v1/catalogs/shared/schemas/remote_created','remote');
  assert.equal((await call('DELETE','/v1/catalogs/shared/schemas/remote_created','reader',undefined,String(remoteSchema.headers.etag))).statusCode,403);
  assert.equal((await call('GET','/v1/catalogs/shared/schemas/remote_created')).statusCode,200);
  assert.equal((await sql.withTenant(tenant,s=>s.query("SELECT count(*)::int AS n FROM dados.schemas WHERE catalog_name='shared' AND schema_name='remote_created' AND workspace_id='origin'"))).rows[0]!.n,1);
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','local',{mode:'isolated',workspaces:[{id:'not-real',access:'read_write'}]},String(restored.headers.etag))).statusCode,400);
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','reader')).statusCode,404,'read does not equal READ METADATA');
  await sql.withTenant(tenant,async s=>{
    await publishPolicy(s,adminContext(tenant,source),{policyId:'reader-metadata',workspaceId:source,subject:{kind:'group',id:'readers'},resource:{kind:'catalog',id:'shared'},operations:['read_metadata']});
    await publishPolicy(s,adminContext(tenant,source),{policyId:'grant-only',workspaceId:source,subject:{kind:'human',id:'grantor'},resource:{kind:'catalog',id:'shared'},operations:['grant']});
  });
  assert.equal((await call('GET','/v1/catalogs/shared/workspaces','reader')).statusCode,200);
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','reader',body,String(restored.headers.etag))).statusCode,403);
  assert.equal((await call('PUT','/v1/catalogs/shared/workspaces','grantor',body,String(restored.headers.etag))).statusCode,403,'grant alone does not administer bindings');
  let interleaved=false;
  const raced=await sql.withTenant(tenant,s=>catalog.getCatalogMetadata(new Proxy(s,{get(target,prop,receiver){
    if(prop!=='query')return Reflect.get(target,prop,receiver);
    return async(...args:Parameters<typeof target.query>)=>{
      if(!interleaved&&args[0].startsWith('WITH matched AS')){
        interleaved=true;
        const revoked=await call('PUT','/v1/catalogs/shared/workspaces','local',{mode:'isolated',workspaces:[]},String(restored.headers.etag));
        assert.equal(revoked.statusCode,200,revoked.body);
      }
      return target.query(...args);
    };
  }}),identityOf(tenant,'reader',{workspaceId:consumer,groups:['managers','users']}),'shared',{requestId:'interleaved-binding-revocation'}));
  assert.equal(interleaved,true);assert.ok(raced instanceof Denied,'old binding does not get the new version of the policy');
  // The local workspace alias on each side cannot capture metadata from the remote catalog.
  await sql.withTenant(tenant,async s=>{
    for(const ws of [source,consumer])await ensureDefaultNamespaces(s,ws,{principal:identityOf(tenant,'owner',{workspaceId:ws}).principal,requestId:'ca-defaults'});
  });
  const canonical=await call('GET','/v1/catalogs/workspace');
  assert.equal(canonical.statusCode,200);
  const publicName=canonical.json().publicName as string;
  assert.ok(publicName.startsWith('workspace_'));
  let defaultBinding=await call('GET','/v1/catalogs/workspace/workspaces');
  const updateDefault=async(access:'read_only'|'read_write')=>{
    defaultBinding=await call('PUT','/v1/catalogs/workspace/workspaces','local',{mode:'isolated',workspaces:[{id:source,access:'read_write'},{id:consumer,access}]},String(defaultBinding.headers.etag));
    assert.equal(defaultBinding.statusCode,200,defaultBinding.body);
  };
  await updateDefault('read_only');
  const tags=await call('GET','/v1/tags/catalog/'+publicName,'remote');assert.equal(tags.statusCode,200,tags.body);
  assert.equal((await call('PUT','/v1/tags/catalog/'+publicName,'remote',{tags:[{key:'remote_origin',value:'source'}]},String(tags.headers.etag))).statusCode,403,'read_only refuses to write tags with 403 (DAT-248 6a)');
  const permissions=await call('GET','/v1/permissions/catalog/'+publicName,'remote');assert.equal(permissions.statusCode,200,permissions.body);
  assert.equal((await call('PUT','/v1/permissions/catalog/'+publicName,'remote',{changes:[{principal:{kind:'human',id:'reader'},level:'SELECT'}]},String(permissions.headers.etag))).statusCode,403);
  const destinations=await call('GET','/v1/access-request-destinations/catalog/'+publicName,'remote');assert.equal(destinations.statusCode,200,destinations.body);
  assert.equal((await call('PUT','/v1/access-request-destinations/catalog/'+publicName,'remote',{destinations:[{type:'redirect_url',value:'https://example.invalid/request'}]},String(destinations.headers.etag))).statusCode,403);
  await updateDefault('read_write');
  const updatedTags=await call('PUT','/v1/tags/catalog/'+publicName,'remote',{tags:[{key:'remote_origin',value:'source'}]},String(tags.headers.etag));
  assert.equal(updatedTags.statusCode,200,updatedTags.body);
  assert.deepEqual((await call('GET','/v1/tags/catalog/workspace')).json().tags,[{key:'remote_origin',value:'source',governed:false,system:false}]);
  assert.deepEqual((await call('GET','/v1/tags/catalog/workspace','remote')).json().tags,[]);
  const changed=await call('PUT','/v1/catalogs/'+publicName,'remote',{description:'Descrição da origem'},String(canonical.headers.etag));
  assert.equal(changed.statusCode,200,changed.body);
  assert.equal((await call('GET','/v1/catalogs/workspace')).json().description,'Descrição da origem');
  assert.equal((await call('GET','/v1/catalogs/workspace','remote')).json().description,null);
  const changedDestination=await call('PUT','/v1/access-request-destinations/catalog/'+publicName,'remote',{destinations:[{type:'redirect_url',value:'https://example.invalid/request'}]},String(destinations.headers.etag));
  assert.equal(changedDestination.statusCode,200,changedDestination.body);
  assert.deepEqual((await call('GET','/v1/access-request-destinations/catalog/workspace')).json().destinations,[{type:'redirect_url',value:'https://example.invalid/request'}]);
  assert.deepEqual((await call('GET','/v1/access-request-destinations/catalog/workspace','remote')).json().destinations,[]);
  const latestPermissions=await call('GET','/v1/permissions/catalog/'+publicName,'remote');
  const granted=await call('PUT','/v1/permissions/catalog/'+publicName,'remote',{changes:[{principal:{kind:'human',id:'reader'},level:'SELECT'}]},String(latestPermissions.headers.etag));
  assert.equal(granted.statusCode,200,granted.body);
  const grants=(await sql.withTenant(tenant,s=>s.query("SELECT workspace_id,resource_id FROM fundacao.effective_policies WHERE tenant_id=$1 AND resource_kind='catalog' AND resource_id='workspace' AND policy_id LIKE 'share-%' AND subject_id='reader'",[tenant]))).rows;
  assert.deepEqual(grants,[{workspace_id:source,resource_id:'workspace'}]);
  await sql.withTenant(tenant,s=>publishPolicy(s,adminContext(tenant,source),{policyId:'assign-certification',workspaceId:'metastore',subject:{kind:'human',id:'owner'},resource:{kind:'governed_tag',id:digest('system.certification_status').slice(7)},operations:['assign']}));
  const certified=await call('PUT','/v1/certification/catalog/'+publicName,'remote',{certification:'certified'},String(changed.headers.etag));
  assert.equal(certified.statusCode,200,certified.body);
  assert.equal((await call('GET','/v1/catalogs/workspace')).json().certification,'certified');
  assert.equal((await call('GET','/v1/catalogs/workspace','remote')).json().certification,null);
  const cleared=await call('PUT','/v1/certification/catalog/'+publicName,'remote',{certification:null},String(certified.headers.etag));assert.equal(cleared.statusCode,200,cleared.body);
  const changedOwner=await call('PUT','/v1/catalogs/'+publicName,'remote',{owner:{kind:'human',id:'reader'}},String(cleared.headers.etag));
  assert.equal(changedOwner.statusCode,200,changedOwner.body);
  assert.equal((await call('GET','/v1/catalogs/workspace')).json().ownerSubjectId,'reader');
  assert.equal((await call('GET','/v1/catalogs/workspace','remote')).json().ownerSubjectId,'owner');
  const doomed=await call('POST','/v1/catalogs','local',{name:'ca_delete_only'});assert.equal(doomed.statusCode,201,doomed.body);
  assert.equal((await call('POST','/v1/catalogs/ca_delete_only/schemas','local',{name:'contents'})).statusCode,201);
  const beforeDelete=await call('GET','/v1/catalogs/ca_delete_only','remote');
  assert.equal((await call('DELETE','/v1/catalogs/ca_delete_only','remote',undefined,String(beforeDelete.headers.etag))).statusCode,409);
  assert.equal((await call('DELETE','/v1/catalogs/ca_delete_only?force=true','remote',undefined,String(beforeDelete.headers.etag),'delete-replay')).statusCode,204);
  assert.equal((await call('DELETE','/v1/catalogs/ca_delete_only?force=true','remote',undefined,String(beforeDelete.headers.etag),'delete-replay')).statusCode,204);
  assert.equal((await call('GET','/v1/catalogs/ca_delete_only')).statusCode,404);
  const raceA=await call('POST','/v1/catalogs','local',{name:'ca_identity_race'});assert.equal(raceA.statusCode,201,raceA.body);
  let replaced=false;
  const race=await sql.withTenant(tenant,s=>catalog.deleteNamespace(new Proxy(s,{get(target,prop,receiver){
   if(prop!=='query')return Reflect.get(target,prop,receiver);
   return async(...args:Parameters<typeof target.query>)=>{
    if(!replaced&&args[0].includes('pg_advisory_xact_lock')&&JSON.stringify(args[1]).includes('policies')){
     replaced=true;
     assert.equal((await call('DELETE','/v1/catalogs/ca_identity_race','local',undefined,'"1"')).statusCode,204);
     assert.equal((await call('POST','/v1/catalogs','local',{name:'ca_identity_race'})).statusCode,201);
    }
    return target.query(...args);
   };
  }}),identityOf(tenant,'owner',{workspaceId:source,groups:['managers']}),{catalog:raceA.json().catalogId},1,'race-delete',false,{requestId:'canonical-race'}));
  assert.ok(race instanceof Denied&&race.refusal.status===404,'Ancient canonical ID does not erase catalog recreated with even nome/revison');
  const raceB=await call('GET','/v1/catalogs/ca_identity_race');assert.equal(raceB.statusCode,200);assert.notEqual(raceB.json().catalogId,raceA.json().catalogId);
  assert.equal((await call('DELETE','/v1/catalogs/ca_identity_race','local',undefined,'"1"')).statusCode,204);
 }finally{await api.close();await idp.stop();await db.drop();assert.deepEqual(errors,[]);}
});
