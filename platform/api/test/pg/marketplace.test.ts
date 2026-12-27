// Real PostgreSQL and HTTP in disposable database. Fixtures are only in this test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {digest,isValid} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import {identityOf} from '@datacube/runs/pg-world';
import {grantMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';

test('Marketplace: real source, consent, canon SELECT/USE, isolation, CAS, replay and revocation after new_version',async()=>{
 const w=await dat100World(),ana=identityOf(A,'ana',{groups:[]}),ctx={requestId:'marketplace-fixture'};
 try{
  // Marketplace restricted role; no account or installation of use is changed.
  await w.db.admin.query("INSERT INTO fundacao.marketplace_admins(tenant_id,subject_id,granted_by) VALUES($1,'ana','test-fixture')",[A]);
  let r=await w.call('POST','/v1/catalogs',{name:'market'});assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST','/v1/catalogs/market/schemas',{name:'data'});assert.equal(r.statusCode,201,r.body);
  async function dataset(name:string){
   const made=await w.call('POST','/v1/assets',{kind:'dataset',name,parent:null,classification:'internal'});assert.equal(made.statusCode,201,made.body);const id=made.json().ref.id;
   unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,ana,{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id,version:'r1'},expectedSnapshotId:null,newSnapshotId:'snapshot-'+id,metadataDigest:digest('meta'),runId:'import-'+id,attemptId:'a1',fencingToken:1,idempotencyKey:'import-'+id,validatedOutputDigest:digest('output')},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+id,version:'1'}},ctx)));
   return id;
  }
  const source=await dataset('Orders');
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'market',schema:'data',table:'orders',datasetId:source,createdBy:'ana',now:new Date()}));
  const root='/v1/marketplace';
  assert.equal((await w.call('GET',root+'/listings',undefined,null)).statusCode,401);
  assert.equal((await w.call('POST',root+'/providers',{name:'Forbidden',description:'',website:''},'bob')).statusCode,403);
  r=await w.call('POST',root+'/providers',{name:'Equipe',description:'Dados reais',website:''});assert.equal(r.statusCode,201,r.body);assert.ok(isValid('MarketplaceProvider',r.json()));const provider=r.json();
  const draft={providerId:provider.id,name:'Orders',description:'Tabela de pedidos',category:'Retail and consumer goods',access:'instant',source:{catalog:'market',schema:'data',table:'orders'},terms:'Somente uso de teste.',licenseUrl:''};
  r=await w.call('POST',root+'/listings',{...draft,publisher:'bob'});assert.equal(r.statusCode,400,r.body);
  r=await w.call('POST',root+'/listings',draft);assert.equal(r.statusCode,201,r.body);const listing=r.json(),path=root+'/listings/'+listing.id;
  assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
  assert.equal((await w.call('POST',path+'/publish',undefined,'bob',{'if-match':'"1"'})).statusCode,403);
  r=await w.call('POST',path+'/publish',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.ok(isValid('MarketplaceListing',r.json()));const published=r.json();
  assert.equal(published.revision,2);
  r=await w.call('GET',root+'/listings?q=Orders',undefined,'bob');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);assert.ok(isValid('MarketplaceListingPage',r.json()));
  for(const [tenant,workspace]of [[B,WS],[A,'ws-2']])assert.equal((await w.call('GET',path,undefined,'ana',{},tenant,workspace)).statusCode,404);
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  const consent={listingRevision:2,acceptedTerms:true,company:'',intendedUse:'',additionalComments:''};
  assert.equal((await w.call('POST',path+'/access',{...consent,acceptedTerms:false},'bob')).statusCode,400);
  assert.equal((await w.call('POST',path+'/access',{...consent,listingRevision:1},'bob')).statusCode,409);
  const headers={'idempotency-key':'install-once'};
  r=await w.call('POST',path+'/access',consent,'bob',headers);assert.equal(r.statusCode,200,r.body);const installed=r.json();assert.ok(isValid('MarketplaceAccess',installed));assert.equal(installed.status,'Installed');
  assert.equal((await w.call('POST',path+'/access',consent,'bob',headers)).json().id,installed.id);
  r=await w.call('GET','/v1/tables/market/data/orders',undefined,'bob');assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('GET',root+'/access',undefined,'ana')).json().items.length,0,'someone else\'s recesses don\'t show up');
  const accessPath=root+'/access/'+installed.id;
  assert.equal((await w.call('POST',accessPath+'/uninstall',undefined,'ana',{'if-match':'"1"'})).statusCode,404);
  r=await w.call('POST',accessPath+'/uninstall',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Removed');
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  r=await w.call('POST',path+'/access',consent,'bob');assert.equal(r.statusCode,200,r.body);const another=r.json();
  assert.equal((await w.call('POST',accessPath+'/restore',undefined,'bob',{'if-match':'"2"'})).statusCode,409,'other active access prevents Restore without SQL error');
  const oldActive=(await w.db.admin.query("SELECT p.policy_id FROM dados.marketplace_grants g JOIN fundacao.effective_policies p ON p.tenant_id=g.tenant_id AND p.workspace_id=g.policy_workspace_id AND p.policy_id=g.policy_id WHERE g.tenant_id=$1 AND g.access_id=$2 AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp())",[A,installed.id])).rows;
  assert.equal(oldActive.length,0,'Refused non-reactive concessions');
  r=await w.call('POST',root+'/access/'+another.id+'/uninstall',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',accessPath+'/restore',undefined,'bob',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,200);
  // Real new_version keeps the grants and moves the logical name; the provenance also accompanies the copies.
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'carol',subjectKind:'human',groups:[]}));
  r=await w.call('POST',path+'/access',consent,'carol');assert.equal(r.statusCode,200,r.body);const carolAccess=r.json();
  const replacement=await dataset('Orders new version');
  assert.equal(await w.app.withTenant(A,s=>w.catalog.moveTable(s,WS,source,replacement,{actor:ana.principal,requestId:'marketplace-replacement'})),true);
  const copied=(await w.db.admin.query("SELECT policy_id FROM dados.marketplace_grants WHERE tenant_id=$1 AND access_id=$2 AND resource_id=$3",[A,installed.id,replacement])).rows;
  assert.equal(copied.length,1);assert.match(copied[0].policy_id,/^replacement-/);
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'carol')).statusCode,200);
  assert.equal((await w.call('POST',path+'/access',consent,'admin')).statusCode,409,'Replaced font requires republishing before new Installed');
  r=await w.call('POST',accessPath+'/uninstall',undefined,'bob',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('POST',accessPath+'/restore',undefined,'bob',{'if-match':'"4"'})).statusCode,409,'Restore non-reactive concession for old dataset');
  r=await w.call('POST',path+'/unpublish',undefined,'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  const active=(await w.db.admin.query("SELECT p.policy_id FROM dados.marketplace_grants g JOIN fundacao.effective_policies p ON p.tenant_id=g.tenant_id AND p.workspace_id=g.policy_workspace_id AND p.policy_id=g.policy_id WHERE g.tenant_id=$1 AND g.access_id=$2 AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp())",[A,installed.id])).rows;
  assert.equal(active.length,0,'withdrawal repeals original and copied grants');
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'carol')).statusCode,404,'withdraw cuts the still active copy of the other person');
  assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
  assert.equal((await w.call('POST',path+'/access',consent,'bob',headers)).json().status,'Removed','replay only projects current state without restoring grants');
  const flags=(await w.db.admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='dados.marketplace_access'::regclass")).rows[0];assert.deepEqual(flags,{relrowsecurity:true,relforcerowsecurity:true});
  // Draft can be saved before choosing fonte/termos; publish continues demanding everything.
  r=await w.call('POST',root+'/listings',{...draft,name:'Incomplete',category:'',terms:'',source:{catalog:'',schema:null,table:null}});assert.equal(r.statusCode,201,r.body);const incomplete=r.json();
  assert.equal((await w.call('POST',root+'/listings/'+incomplete.id+'/publish',undefined,'ana',{'if-match':'"1"'})).statusCode,400);
  r=await w.call('PUT',root+'/providers/'+provider.id,{name:'Equipe de dados',description:'Atualizado',website:''},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('PUT',root+'/providers/'+provider.id,{name:'Outro',description:'',website:''},'ana',{'if-match':'"1"'})).statusCode,409);
  r=await w.call('POST',root+'/listings',{...draft,name:'Requests',access:'request'});assert.equal(r.statusCode,201,r.body);const requestedListing=r.json(),requestedPath=root+'/listings/'+requestedListing.id;
  r=await w.call('POST',requestedPath+'/publish',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('PUT',requestedPath,{...draft,name:'Modified',access:'request'},'ana',{'if-match':'"2"'})).statusCode,409,'published needs to be removed before editing');
  assert.equal((await w.call('POST',requestedPath+'/access',consent,'bob')).statusCode,400,'request requires company and intended use');
  r=await w.call('POST',requestedPath+'/access',{...consent,company:'Acme',intendedUse:'Análise'},'bob');assert.equal(r.statusCode,200,r.body);const pending=r.json(),pendingPath=root+'/access/'+pending.id;assert.equal(pending.status,'Pending');
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('POST',pendingPath+'/approve',undefined,'bob',{'if-match':'"1"'})).statusCode,403);
  assert.equal((await w.call('GET',root+'/access?manage=true',undefined,'bob')).statusCode,403);
  await w.db.admin.query("INSERT INTO fundacao.marketplace_admins(tenant_id,subject_id,granted_by) VALUES($1,'admin','test-fixture')",[A]);
  // DAT-324: the person who administers does not approve the request itself, and the refusal does not change the request.
  await w.db.admin.query("INSERT INTO fundacao.marketplace_admins(tenant_id,subject_id,granted_by) VALUES($1,'bob','test-fixture')",[A]);
  r=await w.call('POST',pendingPath+'/approve',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,403,'no one approves of the request itself');assert.match(r.json().message,/cannot approve your own request/);
  // Whoever manages Marketplace without being the source owner gets motive, and the refusal does not publish the announcement.
  r=await w.call('POST',root+'/listings',{...draft,name:'Not mine'},'bob');assert.equal(r.statusCode,201,r.body);const foreign=root+'/listings/'+r.json().id;
  r=await w.call('POST',foreign+'/publish',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,403,r.body);assert.match(r.json().message,/must own the catalog, the schema and every table/);
  assert.equal((await w.call('GET',foreign+'?manage=true',undefined,'bob')).json().state,'draft');
  r=await w.call('DELETE',foreign,undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.db.admin.query("SELECT status FROM dados.marketplace_access WHERE tenant_id=$1 AND access_id=$2",[A,pending.id])).rows[0].status,'Pending');
  await w.db.admin.query("DELETE FROM fundacao.marketplace_admins WHERE tenant_id=$1 AND subject_id='bob'",[A]);
  await w.db.admin.query("UPDATE fundacao.marketplace_admins SET revoked_at=clock_timestamp() WHERE tenant_id=$1 AND subject_id='ana'",[A]);
  r=await w.call('POST',pendingPath+'/approve',undefined,'admin',{'if-match':'"1"'});assert.equal(r.statusCode,403,'other manager does not lend authority to the revoked publisher');assert.match(r.json().message,/can no longer share its data/);
  await w.db.admin.query("UPDATE fundacao.marketplace_admins SET revoked_at=NULL WHERE tenant_id=$1 AND subject_id='ana'",[A]);
  r=await w.call('POST',pendingPath+'/approve',undefined,'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Installed');
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,200);
  r=await w.call('POST',pendingPath+'/uninstall',undefined,'bob',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',requestedPath+'/access',{...consent,company:'Acme',intendedUse:'Outro pedido'},'bob');assert.equal(r.statusCode,200,r.body);const cancelled=r.json();
  r=await w.call('POST',root+'/access/'+cancelled.id+'/cancel',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Cancelled');
  r=await w.call('POST',requestedPath+'/access',{...consent,company:'Acme',intendedUse:'Revisar'},'bob');assert.equal(r.statusCode,200,r.body);const rejected=r.json();
  r=await w.call('POST',root+'/access/'+rejected.id+'/reject',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Rejected');
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  // DAT-324: Remove and restore in the same publication still applies; after removing and publishing again, only with new approved request.
  r=await w.call('POST',pendingPath+'/restore',undefined,'bob',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Installed');
  r=await w.call('POST',requestedPath+'/unpublish',undefined,'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',requestedPath+'/publish',undefined,'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',pendingPath+'/restore',undefined,'bob',{'if-match':'"5"'});assert.equal(r.statusCode,409,r.body);assert.match(r.body,/new request/);
  assert.equal((await w.call('GET','/v1/tables/market/data/orders',undefined,'bob')).statusCode,404);
  // DAT-324: the manager withdraws access from a person; it does not recover it by restor, nor by the instant product, only with approved request.
  const orders=async(who:string)=>(await w.call('GET','/v1/tables/market/data/orders',undefined,who)).statusCode;
  r=await w.call('POST',root+'/listings',{...draft,name:'Revocable'});assert.equal(r.statusCode,201,r.body);const revocable=root+'/listings/'+r.json().id;
  r=await w.call('POST',revocable+'/publish',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',revocable+'/access',consent,'bob');assert.equal(r.statusCode,200,r.body);const older=root+'/access/'+r.json().id;
  r=await w.call('POST',older+'/uninstall',undefined,'bob',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',revocable+'/access',consent,'bob');assert.equal(r.json().status,'Installed',r.body);const held=root+'/access/'+r.json().id;
  r=await w.call('POST',revocable+'/access',consent,'carol');assert.equal(r.json().status,'Installed',r.body);
  assert.equal(await orders('bob'),200);
  assert.equal((await w.call('POST',held+'/revoke',undefined,'bob',{'if-match':'"1"'})).statusCode,403,'only the manager revokes');
  assert.equal((await w.call('POST',held+'/revoke',undefined,'ana',{'if-match':'"9"'})).statusCode,409);
  r=await w.call('POST',held+'/revoke',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Revoked');assert.ok(r.json().reviewedAt);assert.ok(isValid('MarketplaceAccess',r.json()));
  assert.equal(await orders('bob'),404);assert.equal(await orders('carol'),200,'other people\'s access continues');
  assert.equal((await w.call('POST',held+'/restore',undefined,'bob',{'if-match':'"2"'})).statusCode,409);
  r=await w.call('POST',older+'/restore',undefined,'bob',{'if-match':'"2"'});assert.equal(r.statusCode,409,'an old installation does not bypass the revocation');assert.match(r.body,/new request/);
  r=await w.call('GET',root+'/access?manage=true&status=Revoked',undefined,'ana');assert.equal(r.json().items.length,1,r.body);
  r=await w.call('POST',revocable+'/access',consent,'bob');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Pending','the instant product asks for approval again');const again=root+'/access/'+r.json().id;
  assert.equal(await orders('bob'),404);
  r=await w.call('GET',root+'/access?mode=request&status=Pending',undefined,'bob');assert.deepEqual(r.json().items.map((x:{id:string})=>root+'/access/'+x.id),[again],'o pedido aparece em Requests');
  r=await w.call('POST',again+'/approve',undefined,'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(await orders('bob'),200);
  r=await w.call('POST',again+'/uninstall',undefined,'bob',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',revocable+'/access',consent,'bob');assert.equal(r.json().status,'Installed','approved again, the person installs it alone again');
  r=await w.call('DELETE',root+'/listings/'+incomplete.id,undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'archived');
 }finally{await w.close();}
});

test('Marketplace remote: aliases workspace homonyms, real eligibility and DENY inherited from group at source',async()=>{
 const w=await dat100World(),sourceWs='ws-2',anaSource=identityOf(A,'ana',{workspaceId:sourceWs,groups:['source-child']}),root='/v1/marketplace';
 try{
  for(const workspace of [WS,sourceWs]){
   await w.app.withTenant(A,s=>w.catalog.ensureDefaultNamespaces(s,workspace,{principal:identityOf(A,'ana',{workspaceId:workspace}).principal,requestId:'remote-defaults'}));
   const catalogRead=await w.call('GET','/v1/catalogs/workspace',undefined,'ana',{},A,workspace);assert.equal(catalogRead.statusCode,200,catalogRead.body);
  }
  await w.app.withTenant(A,async s=>{
   await grantMembership(s,adminContext(A,sourceWs),{workspaceId:sourceWs,subjectId:'ana',subjectKind:'human',groups:['source-child']});
   await grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'carol',subjectKind:'human',groups:[]});
  });
  await w.db.admin.query("INSERT INTO fundacao.marketplace_admins(tenant_id,subject_id,granted_by) VALUES($1,'ana','test-fixture')",[A]);
  await w.db.admin.query("UPDATE dados.catalogs SET owner_subject_id='ana',owner_kind='human',isolation_mode='isolated' WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name='workspace'",[A,sourceWs]);
  await w.db.admin.query("UPDATE dados.schemas SET owner_subject_id='ana',owner_kind='human' WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name='workspace' AND schema_name='default'",[A,sourceWs]);
  const catalog=(await w.db.admin.query("SELECT catalog_id,public_name FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name='workspace'",[A,sourceWs])).rows[0];
  for(const workspace of [WS,sourceWs])await w.db.admin.query("INSERT INTO dados.catalog_workspace_bindings(tenant_id,catalog_id,consumer_workspace_id,access,updated_by) VALUES($1,$2,$3,'read_write','ana') ON CONFLICT(tenant_id,catalog_id,consumer_workspace_id) DO UPDATE SET access='read_write'",[A,catalog.catalog_id,workspace]);
  let r=await w.call('POST','/v1/assets',{kind:'dataset',name:'Remote orders',parent:null,classification:'internal'},'ana',{},A,sourceWs);assert.equal(r.statusCode,201,r.body);const datasetId=r.json().ref.id;
  unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,anaSource,{commit:{dataset:{tenantId:A,workspaceId:sourceWs,kind:'dataset',id:datasetId,version:'r1'},expectedSnapshotId:null,newSnapshotId:'remote-marketplace',metadataDigest:digest('meta'),runId:'remote-import',attemptId:'a1',fencingToken:1,idempotencyKey:'remote-import',validatedOutputDigest:digest('out')},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:sourceWs,kind:'iceberg-binding',id:'remote-marketplace',version:'1'}},{requestId:'remote-fixture'})));
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,sourceWs,{catalog:'workspace',schema:'default',table:'market_orders',datasetId,createdBy:'ana',now:new Date()}));
  r=await w.call('POST',root+'/providers',{name:'Remote provider',description:'',website:''});assert.equal(r.statusCode,201,r.body);const providerId=r.json().id;
  r=await w.call('POST',root+'/listings',{providerId,name:'Remote listing',description:'',category:'Other',access:'instant',source:{catalog:catalog.public_name,schema:'default',table:'market_orders'},terms:'Internal use',licenseUrl:''});assert.equal(r.statusCode,201,r.body);const path=root+'/listings/'+r.json().id;
  r=await w.call('POST',path+'/publish',undefined,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().dataAssets[0].catalog,catalog.public_name,'local aliases does not capture remote source');
  const consent={listingRevision:2,acceptedTerms:true,company:'',intendedUse:'',additionalComments:''};
  r=await w.call('POST',path+'/access',consent,'carol');assert.equal(r.statusCode,403,'no membership in source does not receive Installed');assert.match(r.json().message,/active member of the workspace that holds the data/);
  assert.equal(Number((await w.db.admin.query("SELECT count(*) AS n FROM dados.marketplace_access WHERE tenant_id=$1 AND subject_id='carol'",[A])).rows[0].n),0);
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,sourceWs),{workspaceId:sourceWs,subjectId:'carol',subjectKind:'human',groups:[]}));
  r=await w.call('POST',path+'/access',consent,'carol');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().status,'Installed');
  assert.equal((await w.call('GET','/v1/tables/'+catalog.public_name+'/default/market_orders',undefined,'carol')).statusCode,200);
  await w.db.admin.query("INSERT INTO fundacao.workspace_groups(tenant_id,workspace_id,group_id,name,created_by) VALUES($1,$2,'source-parent','Source parent','ana')",[A,sourceWs]);
  await w.db.admin.query("INSERT INTO dados.group_nesting(tenant_id,workspace_id,parent_group,child_group,created_by) VALUES($1,$2,'source-parent','source-child','ana')",[A,sourceWs]);
  await w.db.admin.query("INSERT INTO dados.data_policies(tenant_id,workspace_id,policy_id,securable_kind,securable_id,name,definition,executable,created_by,revision) VALUES($1,$2,'market-deny','catalog','workspace','No sharing',$3,$4,'ana',1)",[A,sourceWs,JSON.stringify({type:'deny',forType:'table',toPrincipals:[{kind:'group',id:'source-parent'}],exceptPrincipals:[]}),JSON.stringify({tagCondition:{op:'true'}})]);
  assert.equal((await w.call('POST',path+'/access',consent,'bob')).statusCode,403,'DENY of parent group in origin blocks a new installation');
  r=await w.call('POST',path+'/unpublish',undefined,'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('POST',path+'/publish',undefined,'ana',{'if-match':'"3"'});assert.equal(r.statusCode,403,'remote owner does not ignore DENY per nested group');assert.match(r.json().message,/access rule or a workspace restriction/);
  assert.equal((await w.call('GET','/v1/tables/'+catalog.public_name+'/default/market_orders',undefined,'carol')).statusCode,404);
 }finally{await w.close();}
});
