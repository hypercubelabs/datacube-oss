// CON-06 consumer tests use the running Datacube API as a loopback provider. The same tenant imports the profile.
// Keep profile tokens out of responses, audit records, receipts and rows. Only metastore administrators can import
// or read profiles. Other workspaces and tenants have no visibility. Reject private endpoints, HTTP, non-443 ports
// and expired profiles before network access. Read shares, schemas and tables with credentials from the vault.
// Replacing a profile revokes its old token. Report expiry and publisher revocation. Removal revokes and deletes credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import net from 'node:net';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {createSecrets,keyEntryOf} from '@datacube/secrets';
import {adminContext} from '@datacube/runs/testing';
import {redactText} from '@datacube/telemetry';
import {dat100World,A,B,WS} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {sharingEgress} from '../../src/open-sharing-consumer.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const freePort=()=>new Promise<number>((resolve,reject)=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const port=(s.address() as net.AddressInfo).port;s.close(()=>resolve(port));});s.on('error',reject);});
async function setting(w:Dat100World,body:object){const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);}
/** Open recipient profile by activation (single download), as the partner would. */
async function profileOf(w:Dat100World,recipientId:string){
 const access=await w.call('GET','/v1/open-sharing/recipients/'+recipientId+'/activation',undefined,'admin');assert.equal(access.statusCode,200,access.body);
 const u=new URL(access.json().activationLink);const r=await w.api.inject({method:'POST',url:u.pathname+u.search,payload:{}});assert.equal(r.statusCode,200,r.body);
 return JSON.parse(r.body) as {shareCredentialsVersion:number;endpoint:string;bearerToken:string;expirationTime:string};
}
export const consumerOptions={allowInsecureLoopback:true,client:{egress:(_kind:'endpoint'|'file')=>sharingEgress({allowInsecureLoopback:true,allowQuery:true}),protocolTimeoutMs:5000,fileTimeoutMs:5000}};

test('Consumer barrier: Real presigned URL (S3/GCS/Azure, %2F in query) passes; crossing on the path and literal IP not',()=>{
 const policy=sharingEgress({allowQuery:true});
 const signed='https://bucket.s3.us-east-1.amazonaws.com/warehouse/part-0001.parquet?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE%2F20261110%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261110T120000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=0123456789abcdef';
 const target=policy.check(signed);assert.equal(target.hostname,'bucket.s3.us-east-1.amazonaws.com');assert.equal(target.port,443);assert.ok(target.url.search.includes('%2F'),'consultation intact, without decode');
 policy.check('https://account.blob.core.windows.net/container/file.parquet?sv=2024-05-04&sr=b&sig=abc%2Fdef%3D&se=2026-11-10T13%3A00%3A00Z');
 for(const bad of ['https://bucket.s3.amazonaws.com/a/..%2Fb.parquet?x=1','https://10.0.0.1/file.parquet?sig=1','http://bucket.s3.amazonaws.com/file.parquet','https://bucket.s3.amazonaws.com:8443/file.parquet','https://user:pw@bucket.s3.amazonaws.com/file.parquet'])assert.throws(()=>policy.check(bad),bad);
 assert.throws(()=>policy.admit(target,['10.255.255.1']),'endereço privado');assert.throws(()=>policy.admit(target,['52.1.2.3','169.254.169.254']),'metadados da nuvem');assert.deepEqual(policy.admit(target,['52.1.2.3']),['52.1.2.3']);
});

test('Imported OpenSharing Provider: profile in the vault, lists by protocol, refusals, exchange, maturity, revocation and removal',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false}]};
 const port=await freePort(),origin='http://127.0.0.1:'+port;
 const w=await dat100World({secrets:createSecrets({keyring:{current:keyEntryOf(randomBytes(32)),previous:[]}}),sqlGateway:{origin},openSharingConsumer:consumerOptions,
  sharingReader:{async *read(){yield [[{type:'integer',value:'1'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  await w.api.listen({port,host:'127.0.0.1'});
  // --- publisher (same installation): share with a table and open receiver with profile ---
  await setting(w,{externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'providers-fixture'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_shared',classification:'internal'},'providers-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'providers-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-providers',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-providers',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-providers',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-providers',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'orders_shared',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  let r=await w.call('POST','/v1/open-sharing/shares',{name:'partner_share',description:''},'admin');assert.equal(r.statusCode,201,r.body);const share=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'outside_consumer',description:''},'admin');assert.equal(r.statusCode,201,r.body);const recipient=r.json();
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[recipient.id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const profile=await profileOf(w,recipient.id),token=profile.bearerToken;
  assert.equal(profile.endpoint,origin+'/v1/open-sharing/protocol/'+WS);
  // --- consumer: import profile ---
  const base='/v1/open-sharing/providers',request={name:'partner',description:'Partner shares',profile};
  assert.equal((await w.call('POST',base,request,'bob')).statusCode,403,'only the metastore admin matters');
  for(const [label,bad,status] of [
   ['endpoint em IP privado',{...profile,endpoint:'https://10.0.0.7/v1/open-sharing/protocol/ws'},400],
   ['endpoint http público',{...profile,endpoint:'http://sharing.partner.invalid/v1'},400],
   ['endpoint fora da 443',{...profile,endpoint:'https://sharing.partner.invalid:8443/v1'},400],
   ['endpoint com credencial',{...profile,endpoint:'https://user:pw@sharing.partner.invalid/v1'},400],
   ['endpoint com consulta',{...profile,endpoint:'https://sharing.partner.invalid/v1?x=1'},400],
   ['versão do perfil desconhecida',{...profile,shareCredentialsVersion:2},400],
   ['perfil vencido',{...profile,expirationTime:new Date(Date.now()-60000).toISOString()},400],
  ] as const){const res=await w.call('POST',base,{...request,profile:bad},'admin');assert.equal(res.statusCode,status,label+': '+res.body);assert.ok(!res.body.includes(token),label+' ecoou o token');}
  const expired=await w.call('POST',base,{...request,profile:{...profile,expirationTime:new Date(Date.now()-60000).toISOString()}},'admin');assert.equal(expired.json().details[0].reason,'expired');
  r=await w.call('POST',base,request,'admin');assert.equal(r.statusCode,201,r.body);const provider=r.json();
  assert.equal(r.headers.etag,'"1"');assert.equal(provider.name,'partner');assert.equal(provider.endpointHost,'127.0.0.1:'+port);assert.equal(provider.credentialState,'valid');assert.equal(provider.tokenExpiresAt,profile.expirationTime);
  assert.ok(!r.body.includes(token)&&!r.body.includes('bearerToken'),'untokened answer');
  assert.equal((await w.call('POST',base,request,'admin')).statusCode,409,'single name in the tenant');
  // Visibility: workspace admin sees; bob (not admin), other workspace and other tenant does not.
  r=await w.call('GET',base,undefined,'admin');assert.equal(r.statusCode,200);assert.deepEqual(r.json().items.map((x:any)=>x.id),[provider.id]);
  assert.deepEqual((await w.call('GET',base,undefined,'bob')).json().items,[]);
  assert.equal((await w.call('GET',base+'/'+provider.id,undefined,'bob')).statusCode,404);
  assert.equal((await w.call('GET',base+'/'+provider.id,undefined,'admin',{},A,'ws-2')).statusCode,404,'other workspace');
  assert.equal((await w.call('GET',base+'/'+provider.id,undefined,'admin',{},B)).statusCode,404,'other tenant');
  assert.deepEqual((await w.call('GET',base,undefined,'admin',{},B)).json().items,[]);
  // --- lists by protocol, with the vault credential, by the injected barrier (loopback) ---
  r=await w.call('GET',base+'/'+provider.id+'/shares',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items,[{name:'partner_share'}]);
  r=await w.call('GET',base+'/'+provider.id+'/shares/partner_share/schemas',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items,[{name:'default',share:'partner_share'}]);
  r=await w.call('GET',base+'/'+provider.id+'/shares/partner_share/schemas/default/tables',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items,[{name:'orders_shared',schema:'default',share:'partner_share'}]);
  assert.equal((await w.call('GET',base+'/'+provider.id+'/shares/nope/schemas',undefined,'admin')).statusCode,404,'share inexistente no provedor');
  assert.equal((await w.call('GET',base+'/'+provider.id+'/shares',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('GET',base+'/'+provider.id+'/shares',undefined,'admin',{},B)).statusCode,404);
  // --- the token never gets on track, receipt, line or text written ---
  await w.app.withTenant(A,async s=>{
   // The guard trail only the payload fingerprint (fundacao.audit.payload_digest): the token has nowhere to stay; we checked that the operations were registered.
   const audit=await s.query<{operation:string;decision:string}>("SELECT operation,decision FROM fundacao.audit WHERE tenant_id=$1 AND (operation LIKE 'open-sharing.provider.%' OR operation='secret.open' OR operation='secret.put')",[A]);
   assert.ok(audit.rows.some(x=>x.operation==='open-sharing.provider.import'&&x.decision==='allowed'));assert.ok(audit.rows.some(x=>x.operation==='open-sharing.provider.import'&&x.decision==='denied'),'bob denied on the trail');
   assert.ok(audit.rows.some(x=>x.operation==='secret.put'),'token recorded in the safe');assert.ok(audit.rows.some(x=>x.operation==='secret.open'&&x.decision==='allowed'),'audited token opening');
   const receipts=await s.query<{r:string}>('SELECT receipt::text AS r FROM fundacao.idempotency WHERE tenant_id=$1',[A]);assert.ok(receipts.rows.every(x=>!x.r.includes(token)));
   const rows=await s.query('SELECT * FROM dados.open_sharing_providers WHERE tenant_id=$1',[A]);assert.ok(!JSON.stringify(rows.rows).includes(token));assert.equal((rows.rows[0] as {token_secret:{id:string}}).token_secret.id,'sharing.provider.'+provider.id);
  });
  assert.ok(!redactText(token).includes(token));
  // --- change of profile (rotation in publisher): new token in new revision, the previous repealed ---
  r=await w.call('POST','/v1/open-sharing/recipients/'+recipient.id+'/rotate',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const rotated=await profileOf(w,recipient.id);assert.notEqual(rotated.bearerToken,token);
  assert.equal((await w.call('PUT',base+'/'+provider.id+'/profile',{profile:rotated},'admin',{'if-match':'"9"'})).statusCode,409);
  assert.equal((await w.call('PUT',base+'/'+provider.id+'/profile',{profile:rotated},'bob',{'if-match':'"1"'})).statusCode,404);
  r=await w.call('PUT',base+'/'+provider.id+'/profile',{profile:rotated},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);assert.ok(!r.body.includes(rotated.bearerToken));
  await w.app.withTenant(A,async s=>{const secrets=await s.query<{revision:string;revoked:boolean}>("SELECT revision,revoked_at IS NOT NULL AS revoked FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2 ORDER BY revision",[A,'sharing.provider.'+provider.id]);assert.deepEqual(secrets.rows,[{revision:'1',revoked:true},{revision:'2',revoked:false}]);});
  r=await w.call('GET',base+'/'+provider.id+'/shares',undefined,'admin');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);
  // --- time-limit expired refusal before the network, with clear reason ---
  await w.app.withTenant(A,s=>s.query("UPDATE dados.open_sharing_providers SET token_expires_at=clock_timestamp()-interval '1 minute' WHERE tenant_id=$1 AND provider_id=$2",[A,provider.id]));
  r=await w.call('GET',base+'/'+provider.id+'/shares',undefined,'admin');assert.equal(r.statusCode,403,r.body);assert.equal(r.json().code,'credential_missing');assert.equal(r.json().details[0].reason,'expired');
  assert.equal((await w.call('GET',base+'/'+provider.id,undefined,'admin')).json().credentialState,'expired');
  await w.app.withTenant(A,s=>s.query("UPDATE dados.open_sharing_providers SET token_expires_at=clock_timestamp()+interval '1 hour' WHERE tenant_id=$1 AND provider_id=$2",[A,provider.id]));
  // --- revocation in the publisher cuts with credential_rejected (401 provider), without provider text ---
  r=await w.call('POST','/v1/open-sharing/recipients/'+recipient.id+'/revoke',{},'admin',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  r=await w.call('GET',base+'/'+provider.id+'/shares',undefined,'admin');assert.equal(r.statusCode,403,r.body);assert.ok(r.json().message.includes('credential_rejected'));assert.ok(!r.body.includes(rotated.bearerToken));
  // --- removal: revoke the token and delete the line ---
  assert.equal((await w.call('DELETE',base+'/'+provider.id,undefined,'admin',{'if-match':'"1"'})).statusCode,409);
  r=await w.call('DELETE',base+'/'+provider.id,undefined,'admin',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await w.call('GET',base+'/'+provider.id,undefined,'admin')).statusCode,404);
  await w.app.withTenant(A,async s=>{const secrets=await s.query<{n:string}>("SELECT count(*) AS n FROM fundacao.secrets WHERE tenant_id=$1 AND secret_id=$2 AND revoked_at IS NULL",[A,'sharing.provider.'+provider.id]);assert.equal(secrets.rows[0]!.n,'0');});
  // Tenant isolation with FORCE RLS: each tenant's session only sees itself.
  r=await w.call('POST',base,{name:'other_tenant',profile},'admin',{},B);assert.equal(r.statusCode,201,r.body);
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{const rows=(await s.query<{tenant_id:string}>('SELECT tenant_id FROM dados.open_sharing_providers')).rows;assert.ok(rows.every(x=>x.tenant_id===tenant),'FORCE RLS');});
 }finally{await w.close();}
});
