// CAT-07 + ACC-07/CAT-19: table whose scheme has managed location within an external location, shared with Open recipient.
// The protocol only delivers the signed capacity of Datacube (60 s, only the file of that table); location URL and credentials never leave.
// Location or removed credentials removes the table from share and invalidates the already issued capacity. Disposable PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,WS} from './dat100-world.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {readSharingTicket,signSharingTicket} from '../../src/open-sharing-ticket.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const origin='https://sharing.example.invalid',ROLE='arn:aws:iam::123456789012:role/landing-role-secret';

test('External storage in share: short file capacity only of table; location/credencial removed cuts; nothing from location exits',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false}]};
 const w=await dat100World({sqlGateway:{origin},sharingReader:{async *read(){yield [[{type:'integer',value:'7'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  await setting({externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  let r=await w.call('POST','/v1/storage-credentials',{name:'landing_role',purpose:'storage',type:'aws_iam_role',roleArn:ROLE},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST','/v1/external-locations',{name:'landing',url:'s3://landing-bucket/raw',credential:'landing_role'},'admin');assert.equal(r.statusCode,201,r.body);const landing=r.json();
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'ext-ana-landing',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'external-location',id:landing.ref.id},operations:['read','use']}));
  assert.equal((await w.call('POST','/v1/catalogs',{name:'ext'})).statusCode,201);
  r=await w.call('POST','/v1/catalogs/ext/schemas',{name:'s1',storageRoot:'s3://landing-bucket/raw/s1'});assert.equal(r.statusCode,201,r.body);
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'external-fixture'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_ext',classification:'internal'},'external-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'external-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-ext',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-ext',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-ext',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-ext',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'ext',schema:'s1',table:'orders_ext',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'outside',description:''},'admin');assert.equal(r.statusCode,201,r.body);const recipient=r.json().id;
  r=await w.call('GET','/v1/open-sharing/recipients/'+recipient+'/activation',undefined,'admin');const link=new URL(r.json().activationLink);
  r=await w.api.inject({method:'POST',url:link.pathname+link.search,payload:{}});assert.equal(r.statusCode,200,r.body);const pat=JSON.parse(r.body).bearerToken as string;
  r=await w.call('POST','/v1/open-sharing/shares',{name:'ext_share',description:''},'admin');assert.equal(r.statusCode,201);const share=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[recipient]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const call=(method:'GET'|'POST',url:string,body?:object)=>w.api.inject({method,url,headers:{authorization:'Bearer '+pat},...(body?{payload:body}:{})});
  const base='/v1/open-sharing/protocol/'+WS,table=base+'/shares/ext_share/schemas/s1/tables/orders_ext';
  const leaks=(text:string)=>['s3://','landing-bucket',ROLE,'landing_role'].filter(v=>text.includes(v));
  for(const url of [base+'/shares',base+'/shares/ext_share/all-tables',table+'/version',table+'/metadata']){r=await call('GET',url);assert.equal(r.statusCode,200,r.body);assert.deepEqual(leaks(r.body),[],url);}
  r=await call('POST',table+'/query',{});assert.equal(r.statusCode,200,r.body);assert.deepEqual(leaks(r.body),[]);
  const file=JSON.parse(r.body.trim().split('\n').at(-1)!).file,fileUrl=new URL(file.url);
  assert.equal(fileUrl.origin,origin);assert.equal(fileUrl.pathname,base+'/files');assert.ok(file.expirationTimestamp-Date.now()<=60000,'short-term capacity');
  const ticket=fileUrl.searchParams.get('ticket')!,parsed=readSharingTicket(w.policy.versionKey,ticket);assert.deepEqual(leaks(JSON.stringify(parsed)),[]);
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search});assert.equal(r.statusCode,200,r.body);assert.ok(!r.rawPayload.includes(Buffer.from('PRIVATE_COLUMN')));assert.ok(!r.rawPayload.includes(Buffer.from('landing-bucket')));
  // Beat, or another table of the same share, does not open.
  const expired=signSharingTicket(w.policy.versionKey,parsed,Date.now()-61000);
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(expired)})).statusCode,401);
  const other=signSharingTicket(w.policy.versionKey,{tenant:parsed.tenant,credential:parsed.credential,publisher:parsed.publisher,share:parsed.share,schema:'default',table:'other',identity:parsed.identity,stamp:parsed.stamp,hash:parsed.hash,size:parsed.size});
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(other)})).statusCode,404);
  // Location removed: the table leaves the share and the capacity issued before does not deliver.
  await w.app.withTenant(A,s=>s.query('UPDATE dados.external_locations SET deleted_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND location_id=$3',[A,WS,landing.ref.id]));
  assert.equal((await call('POST',table+'/query',{})).statusCode,404,'location removida');
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search})).statusCode,404);
  assert.equal((await call('GET',base+'/shares/ext_share/all-tables')).statusCode,404,'share without visible table');
  await w.app.withTenant(A,s=>s.query('UPDATE dados.external_locations SET deleted_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND location_id=$3',[A,WS,landing.ref.id]));
  r=await call('POST',table+'/query',{});assert.equal(r.statusCode,200,r.body);const again=new URL(JSON.parse(r.body.trim().split('\n').at(-1)!).file.url);
  assert.notEqual(readSharingTicket(w.policy.versionKey,again.searchParams.get('ticket')!).stamp,parsed.stamp,'new location revision changes stamp');
  // Location credentials removed: same cut.
  await w.app.withTenant(A,s=>s.query("UPDATE dados.storage_credentials SET deleted_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND name='landing_role'",[A,WS]));
  assert.equal((await call('POST',table+'/query',{})).statusCode,404,'credencial removida');
  assert.equal((await w.api.inject({method:'GET',url:again.pathname+again.search})).statusCode,404);
  // Retreating the recipient cuts everything.
  await w.app.withTenant(A,s=>s.query("UPDATE dados.storage_credentials SET deleted_at=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND name='landing_role'",[A,WS]));
  assert.equal((await call('POST',table+'/query',{})).statusCode,200);
  r=await w.call('POST','/v1/open-sharing/recipients/'+recipient+'/revoke',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call('GET',base+'/shares')).statusCode,401);
 }finally{await w.close();}
});
