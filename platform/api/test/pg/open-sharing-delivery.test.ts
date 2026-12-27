// Privacy: live derivative grants, isolation and revocation; no installation data is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {unwrap,ensureDefaultNamespaces,Denied} from '@datacube/catalog';
import {publishPolicy,ownerReadPolicyId,catalogExecutionPolicyVersion,shareDecisions,catalogBindingAllows,resolveCanonicalCatalog} from '@datacube/policy';
import {shareReads} from '@datacube/db';
import {grantMembership,revokeMembership} from '@datacube/identity';
import {adminContext} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});
async function fixture(){
 const w=await dat100World(),identity=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'sharing-seed'};
 const datasets=await w.app.withTenant(A,async s=>{
  await ensureDefaultNamespaces(s,WS,{principal:identity.principal,requestId:ctx.requestId});
  const ids:string[]=[];
  for(const name of ['orders','other']){
   const a=unwrap(await w.catalog.createAsset(s,identity,{parent:null,kind:'dataset',name,classification:'internal'},'asset-'+name,ctx));
   const dataset=a.ref.id;ids.push(dataset);
   await publishPolicy(s,adminContext(A,WS),{policyId:'writer-'+dataset,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:dataset},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,identity,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-'+name,metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'commit-'+name,validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:true}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:name,datasetId:dataset,createdBy:'ana',now:new Date(),ownershipActor:identity.principal});
  }
  return ids;
 });
 const sh=await w.call('POST','/v1/open-sharing/shares',{name:'orders_share',description:''},'admin');assert.equal(sh.statusCode,201,sh.body);
 const share=sh.json().id as string;
 // The fixture has a non-admin human publisher to prove that DENY wins its property.
 await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
 const r=await w.call('POST','/v1/open-sharing/recipients',{name:'analytics',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(r.statusCode,201,r.body);
 const recipient=r.json().id as string;
 const cat=await w.call('GET','/v1/catalogs/workspace');assert.equal(cat.statusCode,200,cat.body);
 const publicName=cat.json().publicName as string;
 const bindings=await w.call('GET','/v1/catalogs/workspace/workspaces');assert.equal(bindings.statusCode,200,bindings.body);
 const bound=await w.call('PUT','/v1/catalogs/workspace/workspaces',{mode:'isolated',workspaces:[{id:WS,access:'read_write'}]},'ana',{'if-match':String(bindings.headers.etag)});assert.equal(bound.statusCode,200,bound.body);
 const url='/v1/open-sharing/shares/'+share+'/delivery',body={state:'active',assets:[{datasetId:datasets[0]!,columns:['id']}],recipientIds:[recipient]};
 const remote=(table='orders')=>w.call('GET','/v1/tables/'+publicName+'/default/'+table,undefined,'bob',{},A,'ws-2');
 return {w,share,recipient,url,body,datasets,publicName,remote};
}

test('OpenSharing delivery: contract, two identities, projection of columns, CAS/recibo and suspension without extending binding',async()=>{
 const f=await fixture(),{w}=f;
 try{
  assert.equal((await f.remote()).statusCode,404);
  assert.equal((await w.call('GET',f.url,undefined,'bob')).statusCode,404);
  assert.equal((await w.call('PUT',f.url,f.body,'bob',{'if-match':'"1"'})).statusCode,404);
  assert.equal((await w.call('PUT',f.url,{...f.body,token:'forged'},'ana',{'if-match':'"1"'})).statusCode,400);
  let r=await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"','idempotency-key':'activate'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);
  r=await f.remote();assert.equal(r.statusCode,200,r.body);
  assert.deepEqual(r.json().columns.map((c:{name:string})=>c.name),['id']);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'unrelated-direct',subject:{kind:'human',id:'bob'},resource:{kind:'dataset',id:f.datasets[1]!},operations:['read'],allowedColumns:['id']}));
  await w.app.withTenant(A,async s=>{for(const [kind,id,operations] of [['catalog','workspace',['use_catalog','use_schema']],['schema','workspace.default',['use_schema']]] as const)await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'unrelated-namespace-'+kind,subject:{kind:'human',id:'bob'},resource:{kind,id},operations:[...operations]});});
  assert.equal((await f.remote('other')).statusCode,404);
  const schema=await w.call('POST','/v1/catalogs/workspace/schemas',{name:'not_shared'});assert.equal(schema.statusCode,201,schema.body);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'unrelated-schema',subject:{kind:'human',id:'bob'},resource:{kind:'schema',id:'workspace.not_shared'},operations:['read','use_schema']}));
  assert.equal((await w.call('GET','/v1/catalogs/'+f.publicName+'/schemas/not_shared',undefined,'bob',{},A,'ws-2')).statusCode,404,'share does not bind schema without shared asset');
  await w.app.withTenant(A,async s=>assert.equal(await catalogBindingAllows(s,(await resolveCanonicalCatalog(s,WS,'workspace'))!,'ws-2','read',identityOf(A,'bob',{workspaceId:'ws-2'}),{tenantId:A,workspaceId:WS,kind:'volume',id:'unshared-volume',version:'current'}),false,'Table share does not bind volumes'));
  assert.equal((await w.call('GET','/v1/catalogs/'+f.publicName,undefined,'bob',{},A,'ws-2')).json().workspaceAccess,'read_only');
  const listed=await w.call('GET','/v1/catalogs',undefined,'bob',{},A,'ws-2');assert.equal(listed.statusCode,200,listed.body);
  assert.equal(listed.json().items.find((c:{publicName:string})=>c.publicName===f.publicName).workspaceAccess,'read_only');
  assert.equal((await w.call('POST','/v1/catalogs/'+f.publicName+'/schemas',{name:'forbidden'},'bob',{},A,'ws-2')).statusCode,403);
  assert.equal((await w.call('GET','/v1/tables/'+f.publicName+'/default/orders',undefined,'bob',{},B,WS)).statusCode,404);
  await w.app.withTenant(A,s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob'}));
  assert.equal((await f.remote()).statusCode,404,'revoke origin membership cuts share');
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob',subjectKind:'human',groups:[]}));
  assert.equal((await f.remote()).statusCode,200);
  await w.app.withTenant(A,async s=>{
   await grantMembership(s,adminContext(A,'ws-2'),{workspaceId:'ws-2',subjectId:'bob',subjectKind:'human',groups:['source-secrets']});
   await s.query("INSERT INTO dados.marking_categories(tenant_id,workspace_id,category_id,name,created_by) VALUES($1,$2,'sharing-category','Compartilhamento','ana')",[A,WS]);
   await s.query("INSERT INTO dados.markings(tenant_id,workspace_id,marking_id,category_id,name,created_by) VALUES($1,$2,'sharing-private','sharing-category','Private','ana')",[A,WS]);
   await s.query("INSERT INTO dados.marking_members(tenant_id,workspace_id,marking_id,principal_kind,principal_id,role,added_by) VALUES($1,$2,'sharing-private','human','ana','member','ana'),($1,$2,'sharing-private','group','source-secrets','member','ana')",[A,WS]);
   await s.query("INSERT INTO dados.resource_markings(tenant_id,workspace_id,resource_kind,resource_id,marking_id,origin,applied_by) VALUES($1,$2,'dataset',$3,'sharing-private','direct','ana')",[A,WS,f.datasets[0]]);
  });
  assert.equal((await f.remote()).statusCode,404,'homonymous group in the consumer does not satisfy origin marking');
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:'bob',subjectKind:'human',groups:['source-secrets']}));
  assert.equal((await f.remote()).statusCode,200,'current membership in origin satisfies the marking');
  await w.app.withTenant(A,async s=>{
   shareReads(s);shareDecisions(s);const reader=identityOf(A,'bob',{workspaceId:'ws-2',groups:['source-secrets','users']});
   assert.ok(!(await w.catalog.datasetAccess(s,reader,f.datasets[0]!,{requestId:'mark-warm',datasetWorkspaceId:WS}) instanceof Denied));
   await w.app.withTenant(A,other=>other.query("DELETE FROM dados.marking_members WHERE tenant_id=$1 AND workspace_id=$2 AND marking_id='sharing-private' AND principal_kind='group' AND principal_id='source-secrets'",[A,WS]));
   assert.ok(await w.catalog.datasetAccess(s,reader,f.datasets[0]!,{requestId:'mark-revoked',datasetWorkspaceId:WS}) instanceof Denied,'tags are reread even with cache readings in the same transaction');
  });
  await w.app.withTenant(A,s=>s.query("INSERT INTO dados.marking_members(tenant_id,workspace_id,marking_id,principal_kind,principal_id,role,added_by) VALUES($1,$2,'sharing-private','group','source-secrets','member','ana')",[A,WS]));
  await w.app.withTenant(A,async s=>{
   const reader=identityOf(A,'bob',{workspaceId:'ws-2',groups:['users']}),head=(await w.catalog.datasetHeadDetail(s,WS,f.datasets[0]!))!;
   const schema={schemaVersion:'v1',columns:[head.schema.columns[0]!]};
   unwrap(await w.catalog.storeDerivedResult(s,reader,{resultId:'shared-result',run:{tenantId:A,workspaceId:'ws-2',kind:'run',id:'shared-result',version:'v1'},sources:[head.snapshot],schema,rows:[1,2].map(n=>[{type:'integer',value:String(n)}]),policyVersion:await catalogExecutionPolicyVersion(s,reader,[head.snapshot.resource],w.policy.versionKey)},{requestId:'sharing-result'}));
  });
  const result=await w.call('GET','/v1/results/shared-result?limit=1',undefined,'bob',{},A,'ws-2');assert.equal(result.statusCode,200,result.body);assert.equal(result.json().rows[0][0].value,'1');const cursor=result.json().page.nextCursor;
  r=await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"','idempotency-key':'activate'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);
  assert.equal((await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"'})).statusCode,409);
  const stop={state:'suspended',assets:[],recipientIds:[]};
  let interleaved=false;
  const raced=await w.app.withTenant(A,s=>{
   shareReads(s);shareDecisions(s);
   return w.catalog.datasetAccess(new Proxy(s,{get(target,prop,receiver){
    if(prop!=='query')return Reflect.get(target,prop,receiver);
    return async(...args:Parameters<typeof target.query>)=>{
     if(!interleaved&&args[0].startsWith('WITH matched AS')&&args[1]?.includes('bob')){
      interleaved=true;const stopped=await w.call('PUT',f.url,stop,'ana',{'if-match':'"2"'});assert.equal(stopped.statusCode,200,stopped.body);
     }
     return target.query(...args);
    };
   }}),identityOf(A,'bob',{workspaceId:'ws-2',groups:['users']}),f.datasets[0]!,{requestId:'share-race',datasetWorkspaceId:WS});
  });
  assert.equal(interleaved,true);assert.ok(raced instanceof Denied,'repeal between binding and closed fault rules even with shared readings');
  assert.equal((await f.remote()).statusCode,404);
  assert.equal((await w.call('GET','/v1/results/shared-result?limit=1',undefined,'bob',{},A,'ws-2')).statusCode,404);
  assert.equal((await w.call('GET','/v1/results/shared-result?limit=1&cursor='+encodeURIComponent(cursor),undefined,'bob',{},A,'ws-2')).statusCode,404);
  r=await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"','idempotency-key':'activate'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().state,'suspended');assert.equal((await f.remote()).statusCode,404,'non-reactive receipt');
  await w.app.withTenant(B,async s=>{
   const dataset=(await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 LIMIT 1",[B,WS])).rows[0]!.asset_id;
   await s.query("INSERT INTO dados.open_shares(tenant_id,workspace_id,share_id,name,description,owner_subject_id,owner_kind) VALUES($1,$2,'foreign-share','foreign_share','','admin','human')",[B,WS]);
   await s.query("INSERT INTO dados.open_share_recipients(tenant_id,workspace_id,recipient_id,name,description,consumer_workspace_id,subject_id,subject_kind,owner_subject_id,owner_kind) VALUES($1,$2,'foreign-recipient','foreign_recipient','',$2,'bob','human','admin','human')",[B,WS]);
   await s.query("INSERT INTO dados.open_share_assets(tenant_id,workspace_id,share_id,asset_id,source_workspace_id,catalog_id,catalog_name,schema_name,table_name,dataset_id,allowed_columns,owner_subject_id,owner_kind,publisher_purpose,active) VALUES($1,$2,'foreign-share','foreign-asset',$2,'foreign-catalog','foreign','default','foreign',$3,ARRAY['id'],'admin','human','interactive',false)",[B,WS,dataset]);
   await s.query("INSERT INTO dados.open_share_assignments(tenant_id,workspace_id,share_id,recipient_id) VALUES($1,$2,'foreign-share','foreign-recipient')",[B,WS]);
   await s.query("INSERT INTO dados.open_share_grants(tenant_id,workspace_id,share_id,recipient_id,asset_id,policy_workspace_id,policy_id,resource_kind,resource_id) VALUES($1,$2,'foreign-share','foreign-recipient','foreign-asset',$2,'foreign-policy','dataset',$3)",[B,WS,dataset]);
   await s.query("INSERT INTO dados.open_share_catalog_bindings(tenant_id,workspace_id,share_id,recipient_id,catalog_id,consumer_workspace_id) VALUES($1,$2,'foreign-share','foreign-recipient','foreign-catalog',$2)",[B,WS]);
   for(const table of ['open_share_assets','open_share_assignments','open_share_grants','open_share_catalog_bindings'])assert.equal((await s.query('SELECT tenant_id FROM dados.'+table)).rows.length,1);
  });
  await w.app.withTenant(A,async s=>{
   const manual=(await s.query('SELECT consumer_workspace_id FROM dados.catalog_workspace_bindings WHERE tenant_id=$1',[A])).rows;
   assert.ok(manual.every(row=>row.consumer_workspace_id!=='ws-2'),'no binding manual created');
   for(const table of ['open_share_assets','open_share_assignments','open_share_grants','open_share_catalog_bindings'])assert.ok((await s.query('SELECT tenant_id FROM dados.'+table)).rows.every(row=>row.tenant_id===A));
   const flags=(await s.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='dados' AND relname=ANY($1::text[])",[['open_share_assets','open_share_assignments','open_share_grants','open_share_catalog_bindings']])).rows;
   assert.equal(flags.length,4);assert.ok(flags.every(row=>row.relrowsecurity&&row.relforcerowsecurity));
  });
 }finally{await w.close();}
});

test('OpenSharing living authority: revoking source and exchanging owner cuts grants; independent policy remains independent',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const activated=await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"'});assert.equal(activated.statusCode,200,activated.body);
  assert.equal((await f.remote()).statusCode,200);
  await w.app.withTenant(A,s=>s.query("INSERT INTO dados.data_policies(tenant_id,workspace_id,policy_id,securable_kind,securable_id,name,definition,executable,created_by,revision) VALUES($1,$2,'sharing-deny','catalog','workspace','No sharing',$3,$4,'ana',1)",[A,WS,JSON.stringify({type:'deny',forType:'table',toPrincipals:['ana']}),JSON.stringify({tagCondition:{op:'true'}})]));
  assert.equal((await f.remote()).statusCode,404,'Existing DENY wins non-admin publisher property');
  assert.equal((await w.call('PUT',f.url,f.body,'ana',{'if-match':'"2"'})).statusCode,403,'DENY also prevents renewing the grants');
  await w.app.withTenant(A,s=>s.query("UPDATE dados.data_policies SET deleted_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id='sharing-deny'",[A,WS]));
  assert.equal((await f.remote()).statusCode,200);
  await w.app.withTenant(A,async s=>{
   // All normal rules of reading the source are revoked; the derived rule cannot support the publisher.
   const rows=(await s.query<{policy_id:string;resource_kind:string;resource_id:string|null;operations:string[];allowed_columns:string[]}>(`SELECT * FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id='ana' AND 'read'=ANY(operations)`,[A,WS])).rows;
   for(const r of rows)await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:r.policy_id,subject:{kind:'human',id:'ana'},resource:{kind:r.resource_kind,...(r.resource_id?{id:r.resource_id}:{})},operations:r.operations,allowedColumns:r.allowed_columns,expiresAt:new Date(0)});
  });
  assert.equal((await f.remote()).statusCode,404);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:ownerReadPolicyId(f.datasets[0]!),subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:f.datasets[0]!},operations:['read'],allowedColumns:['id','secret']}));
  assert.equal((await f.remote()).statusCode,200);
  await w.app.withTenant(A,s=>s.query("UPDATE fundacao.assets SET owner_subject_id='admin',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3",[A,WS,f.datasets[0]]));
  assert.equal((await f.remote()).statusCode,404,'mudar dono corta o share');
  // Direct access + binding manual is independent and cannot be revoked by share.
  await w.app.withTenant(A,async s=>{
   for(const kind of ['catalog','schema','dataset'])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'independent-'+kind,subject:{kind:'human',id:'bob'},resource:{kind,id:kind==='catalog'?'workspace':kind==='schema'?'workspace.default':f.datasets[0]!},operations:['read','use_catalog','use_schema'],allowedColumns:['id']});
   await s.query("INSERT INTO dados.catalog_workspace_bindings(tenant_id,catalog_id,consumer_workspace_id,access,updated_by) SELECT tenant_id,catalog_id,'ws-2','read_only','ana' FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name='workspace'",[A,WS]);
  });
  assert.equal((await f.remote()).statusCode,200);
  const stopped=await w.call('PUT',f.url,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"2"'});assert.equal(stopped.statusCode,200,stopped.body);
  assert.equal((await f.remote()).statusCode,200,'repeal preserves independent concession and binding');
 }finally{await w.close();}
});

test('OpenSharing screen: context does not expose directory to the consumer; received and cursor obey the current authority',async()=>{
 const f=await fixture(),{w}=f;
 try{
  assert.equal((await w.call('GET','/v1/open-sharing/context',undefined,null)).statusCode,401);
  const context=await w.call('GET','/v1/open-sharing/context',undefined,'admin');assert.equal(context.statusCode,200,context.body);
  assert.equal(context.json().canCreate,true);assert.ok(context.json().targets.some((v:{workspaceId:string;subjectId:string})=>v.workspaceId==='ws-2'&&v.subjectId==='bob'));
  const limited=await w.call('GET','/v1/open-sharing/context',undefined,'bob',{},A,'ws-2');assert.equal(limited.statusCode,200,limited.body);assert.equal(limited.json().canCreate,false);assert.deepEqual(limited.json().targets,[]);
  assert.match(limited.json().sharingIdentifier,/^local:[a-f0-9]{64}$/);assert.equal('token' in limited.json(),false);
  const received='/v1/open-sharing/received';
  const list=(suffix='')=>w.call('GET',received+suffix,undefined,'bob',{},A,'ws-2');
  assert.deepEqual((await list()).json().items,[]);
  const activated=await w.call('PUT',f.url,f.body,'ana',{'if-match':'"1"'});assert.equal(activated.statusCode,200,activated.body);
  let r=await list();assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items[0].share.id,f.share);assert.deepEqual(r.json().items[0].assets[0].columns,['id']);
  assert.deepEqual((await w.call('GET',received,undefined,'bob',{},B,WS)).json().items,[]);
  assert.deepEqual((await w.call('GET',received,undefined,'bob',{},A,WS)).json().items,[]);
  const second=await w.call('POST','/v1/open-sharing/shares',{name:'z_other_share',description:''},'admin');assert.equal(second.statusCode,201,second.body);const id=second.json().id;
  await w.app.withTenant(A,s=>s.query("UPDATE dados.open_shares SET owner_subject_id='ana' WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3",[A,WS,id]));
  r=await w.call('PUT','/v1/open-sharing/shares/'+id+'/delivery',f.body,'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  r=await list('?limit=1');assert.equal(r.statusCode,200,r.body);const cursor=r.json().nextCursor;assert.ok(cursor);
  const next=await list('?limit=1&cursor='+encodeURIComponent(cursor));assert.equal(next.statusCode,200,next.body);assert.equal(next.json().items[0].share.id,id);
  assert.notEqual((await w.call('GET',received+'?limit=1&cursor='+encodeURIComponent(cursor),undefined,'ana',{},A,'ws-2')).statusCode,200,'cursor does not cross identity');
  r=await w.call('PUT',f.url,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  assert.deepEqual((await list()).json().items.map((v:{share:{id:string}})=>v.share.id),[id],'Access by another Share does not resurrect suspended share');
  assert.notEqual((await list('?limit=1&cursor='+encodeURIComponent(cursor))).statusCode,200,'invalidation cursor');
  await w.app.withTenant(A,s=>s.query("UPDATE fundacao.assets SET owner_subject_id='admin',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3",[A,WS,f.datasets[0]]));
  assert.deepEqual((await list()).json().items,[],'source authority also governs discovery');
 }finally{await w.close();}
});
