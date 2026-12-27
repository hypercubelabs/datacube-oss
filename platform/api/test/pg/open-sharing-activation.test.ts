// Identity, single use and revocation: HTTP/PG proof with native emission without perfil/credencial on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {createIdentityService,revokeMembership,grantMembership} from '@datacube/identity';
import {createOpenRecipientActivationService,ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {openRecipientCredentials} from '../../../apps/src/open-recipient-credentials.ts';
import {resolveCredentialReference} from '../../../apps/src/credentials.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {adminContext} from '@datacube/runs/testing';
import {publishPolicy} from '@datacube/policy';
import {redactText} from '@datacube/telemetry';
import {wrapSession} from '@datacube/db';
import type {TenantSession} from '@datacube/db';
import type {LogicalSchema} from '@datacube/contracts-ts';
import type {Dat100World} from './dat100-world.ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const origin='https://sharing.example.invalid';
async function setting(w:Dat100World,body:object){
 const current=await w.call('GET','/v1/metastore',undefined,'admin');assert.equal(current.statusCode,200);
 const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);return r.json();
}
async function create(w:Dat100World,name:string){const r=await w.call('POST','/v1/open-sharing/recipients/open',{name,description:''},'admin');assert.equal(r.statusCode,201,r.body);return r.json();}
async function activation(w:Dat100World,id:string){const r=await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'admin');assert.equal(r.statusCode,200);return r.json();}
const local=(link:string)=>{const u=new URL(link);return u.pathname+u.search;};

test('Open recipe: opt-in, single concurrent download, restricted protocol, rotation and revocation preserve independent access',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false}]};
 const w=await dat100World({sqlGateway:{origin},sharingReader:{async *read(){yield [[{type:'integer',value:'9007199254740993'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  let r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'outside',description:''},'admin');assert.equal(r.statusCode,409);
  await setting(w,{externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/open',{name:'forbidden',description:''},'bob')).statusCode,403);
  const recipient=await create(w,'outside'),id=recipient.id,service=recipient.subjectId;
  assert.equal(recipient.authenticationType,'open');assert.equal(recipient.workspaceId,WS);
  const m=await w.app.withTenant(A,s=>s.query('SELECT groups FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3',[A,WS,service]));assert.deepEqual(m.rows[0]!.groups,[]);
  let access=await activation(w,id);const link=access.activationLink;assert.ok(link);assert.ok(!link.includes('dcpat.'));assert.ok(!redactText(link).includes('dcsra1.'));
  const expires=access.tokenExpiresAt;await setting(w,{recipientTokenLifetimeSeconds:7200});assert.equal((await activation(w,id)).tokenExpiresAt,expires,'New deadline is not retroactive');
  assert.equal((await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'admin',{},B)).statusCode,404);
  for(const method of ['GET','HEAD'] as const){r=await w.api.inject({method,url:local(link)});assert.equal(r.statusCode,200);assert.ok(!r.body.includes('dcpat.'));assert.equal(r.headers['referrer-policy'],'no-referrer');}
  assert.equal((await w.api.inject({method:'POST',url:local(link),payload:{extra:true}})).statusCode,400);
  assert.equal((await w.api.inject({method:'POST',url:local(link),headers:{origin:'https://other.example.invalid'},payload:{}})).statusCode,403);
  const results=await Promise.all([w.api.inject({method:'POST',url:local(link),headers:{'content-type':'application/x-www-form-urlencoded'},payload:''}),w.api.inject({method:'POST',url:local(link),payload:{}})]);
  assert.deepEqual(results.map(x=>x.statusCode).sort(),[200,404]);
  const delivered=results.find(x=>x.statusCode===200)!,profile=JSON.parse(delivered.body),pat=profile.bearerToken;
  assert.equal(profile.endpoint,origin+'/v1/open-sharing/protocol/'+WS);assert.equal(profile.expirationTime,expires);assert.equal(profile.shareCredentialsVersion,1);assert.ok(delivered.headers['content-disposition']?.includes('attachment'));assert.equal(delivered.headers['cache-control'],'no-store');
  assert.ok(!redactText(pat).includes(pat));assert.equal((await w.api.inject({method:'GET',url:local(link)})).statusCode,404);
  access=await activation(w,id);assert.equal(access.activationLink,null);assert.equal(access.state,'consumed');
  const stored=await w.app.withTenant(A,s=>s.query("SELECT credential_id,issuer_kind,issuer_ref FROM aplicacoes.credentials WHERE tenant_id=$1 AND subject_id=$2",[A,service]));assert.equal(stored.rows.length,1);assert.equal(stored.rows[0]!.issuer_kind,'open-sharing');
  const credentialId=stored.rows[0]!.credential_id;
  await assert.rejects(w.app.withTenant(A,s=>s.query("UPDATE aplicacoes.credentials SET issuer_kind='user',issuer_ref=NULL WHERE tenant_id=$1 AND credential_id=$2",[A,credentialId])),'proveniência imutável para o papel da aplicação');
  const call=(method:'GET'|'POST',url:string,body?:object,secret=pat)=>w.api.inject({method,url,headers:{authorization:'Bearer '+secret},...(body?{payload:body}:{})});
  for(const url of ['/v1/metastore','/v1/open-sharing/received','/v1/access-tokens'])assert.equal((await call('GET',url)).statusCode,403);
  assert.equal((await call('POST','/v1/open-sharing/recipients/open',{name:'escape',description:''})).statusCode,403);
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'activation-source'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_external',classification:'internal'},'activation-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'activation-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-external',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-external',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-external',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-external',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'orders_external',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  r=await w.call('POST','/v1/open-sharing/shares',{name:'external_share',description:''},'admin');assert.equal(r.statusCode,201);const share=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const base='/v1/open-sharing/protocol/'+WS,table=base+'/shares/external_share/schemas/default/tables/orders_external';
  for(const url of [base+'/shares',base+'/shares/external_share',base+'/shares/external_share/schemas',base+'/shares/external_share/all-tables',base+'/shares/external_share/schemas/default/tables',table+'/version',table+'/metadata']){r=await call('GET',url);assert.equal(r.statusCode,200,r.body);assert.ok(!r.body.includes('PRIVATE_COLUMN'));}
  r=await call('POST',table+'/query',{});assert.equal(r.statusCode,200,r.body);const fileUrl=new URL(JSON.parse(r.body.trim().split('\n').at(-1)!).file.url);
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search});assert.equal(r.statusCode,200);assert.ok(!r.rawPayload.includes(Buffer.from('PRIVATE_COLUMN')));
  // A manual PAT of the same service is not revoked by rotation or Open revocation.
  const manual=await w.app.withTenant(A,async s=>{
   const {createCredential}=await import('../../../apps/src/credentials.ts');const {servicePrincipal}=await import('../../../identity/src/api-principals.ts');
   const admin=identityOf(A,'admin',{workspaceId:WS}),current=await servicePrincipal(s,WS,service);
   return createCredential(s,admin,{name:'Independent credential',expiresAt:new Date(Date.now()+3600000).toISOString(),scopes:[{family:'dados',access:'read'}]},'independent-token','independent-request',service,current.etag);
  });
  if(manual.replayed)throw new Error('Fixture shall issue a new manual credentials');
  const rotate='/v1/open-sharing/recipients/'+id+'/rotate';
  assert.equal((await w.call('POST',rotate,{},'admin',{'if-match':'"99"'})).statusCode,409);
  r=await w.call('POST',rotate,{tokenLifetimeSeconds:1800},'admin',{'if-match':'"1"','idempotency-key':'rotate-once'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);
  assert.equal((await w.call('POST',rotate,{tokenLifetimeSeconds:1800},'admin',{'if-match':'"1"','idempotency-key':'rotate-once'})).json().revision,2);
  assert.equal((await call('GET',base+'/shares')).statusCode,401);assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search})).statusCode,401);
  assert.ok(await w.app.withTenant(A,s=>resolveCredentialReference(s,manual.token.id)),'Independent PAT remains valid');
  const rotated=await activation(w,id);assert.ok(rotated.activationLink);assert.ok(Math.abs(Date.parse(rotated.tokenExpiresAt)-Date.now()-1800000)<10000);
  await setting(w,{externalSharingEnabled:false});assert.equal((await w.api.inject({method:'POST',url:local(rotated.activationLink),payload:{}})).statusCode,404);
  await setting(w,{externalSharingEnabled:true});r=await w.api.inject({method:'POST',url:local(rotated.activationLink),payload:{}});assert.equal(r.statusCode,200);const newPat=JSON.parse(r.body).bearerToken;
  assert.equal((await call('GET',base+'/shares',undefined,newPat)).json().items.length,1);
  // Another local recipient of the same service does not extend Open credential or bypass opt-out.
  r=await w.call('POST','/v1/open-sharing/recipients',{name:'independent_local',description:'',workspaceId:WS,subjectId:service,subjectKind:'service'},'admin');assert.equal(r.statusCode,201);const alias=r.json().id;
  r=await w.call('POST','/v1/open-sharing/shares',{name:'independent_share',description:''},'admin');assert.equal(r.statusCode,201);const independentShare=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,independentShare,'ana']));
  r=await w.call('PUT','/v1/open-sharing/shares/'+independentShare+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[alias]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.deepEqual((await call('GET',base+'/shares',undefined,newPat)).json().items.map((x:any)=>x.name),['external_share']);
  const newQuery=await call('POST',table+'/query',{},newPat);assert.equal(newQuery.statusCode,200);const newFile=new URL(JSON.parse(newQuery.body.trim().split('\n').at(-1)!).file.url);
  await setting(w,{externalSharingEnabled:false});
  for(const url of [base+'/shares',base+'/shares/external_share',base+'/shares/external_share/schemas',base+'/shares/external_share/all-tables',base+'/shares/external_share/schemas/default/tables',table+'/version',table+'/metadata'])assert.equal((await call('GET',url,undefined,newPat)).statusCode,404,'opt-out cuts each Open route');
  assert.equal((await call('POST',table+'/query',{},newPat)).statusCode,404);
  assert.equal((await w.api.inject({method:'GET',url:newFile.pathname+newFile.search})).statusCode,404);
  assert.deepEqual((await call('GET',base+'/shares',undefined,manual.secret!)).json().items.map((x:any)=>x.name),['independent_share']);
  await setting(w,{externalSharingEnabled:true});
  await w.app.withTenant(A,s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:service}));
  assert.ok([401,403].includes((await call('GET',base+'/shares',undefined,newPat)).statusCode),'native service disabled cuts Open authentication');
  assert.ok([401,403].includes((await call('GET',base+'/shares',undefined,manual.secret!)).statusCode),'Deactivate the service also cuts the manual PAT without revoking it');
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:service,subjectKind:'service',groups:[]}));
  assert.equal((await call('GET',base+'/shares',undefined,newPat)).statusCode,200);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'independent-read',workspaceId:WS,subject:{kind:'service',id:service},resource:{kind:'dataset',id:dataset},operations:['read'],allowedColumns:['id']}));
  r=await w.call('POST','/v1/open-sharing/recipients/'+id+'/revoke',{},'admin',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);assert.ok(r.json().revokedAt);
  assert.equal((await call('GET',base+'/shares',undefined,newPat)).statusCode,401);
  assert.ok(await w.app.withTenant(A,s=>resolveCredentialReference(s,manual.token.id)));
  const preserved=await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id='independent-read' AND expires_at IS NULL",[A]));assert.equal(preserved.rows.length,1);
  const members=await w.app.withTenant(A,s=>s.query("SELECT state FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3",[A,WS,service]));assert.equal(members.rows[0]!.state,'active');
  assert.deepEqual((await call('GET',base+'/shares',undefined,manual.secret!)).json().items.map((x:any)=>x.name),['independent_share'],'grants derived from the revoked recipient were cut, independent alias preserved');
  assert.deepEqual((await call('GET','/v1/open-sharing/received',undefined,manual.secret!)).json().items.map((x:any)=>x.share.name),['independent_share']);
  assert.equal((await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[id]},'ana',{'if-match':'"2"'})).statusCode,404,'Repealed recipient cannot receive new deliveries');
  assert.equal((await call('GET','/v1/tables/workspace/default/orders_external',undefined,manual.secret!)).statusCode,200,'independent grant continues authorizing native reading');
  const receipts=await w.app.withTenant(A,s=>s.query('SELECT receipt FROM fundacao.idempotency WHERE tenant_id=$1',[A]));assert.ok(!JSON.stringify(receipts.rows).includes('dcpat.'));
 }finally{await w.close();}
});

test('Activation: real identity and audit failures undo issue and keep nonce available',async()=>{
 const w=await dat100World({sqlGateway:{origin}});
 try{
  await setting(w,{externalSharingEnabled:true});const recipient=await create(w,'rollback'),access=await activation(w,recipient.id),raw=new URL(access.activationLink).searchParams.get('ticket')!;
  const identity=createIdentityService({config:w.idp.config()}),credentials=openRecipientCredentials(identity),service=createOpenRecipientActivationService({key:w.policy.versionKey,origin,credentials});
  const assertUnused=async()=>{await w.app.withTenant(A,async s=>{assert.equal((await s.query('SELECT 1 FROM aplicacoes.credentials WHERE tenant_id=$1 AND subject_id=$2',[A,recipient.subjectId])).rows.length,0);assert.equal((await s.query('SELECT state FROM dados.open_share_recipient_activations WHERE tenant_id=$1 AND recipient_id=$2',[A,recipient.id])).rows[0]!.state,'unused');});};
  await w.app.withTenant(A,s=>revokeMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:recipient.subjectId}));
  await assert.rejects(w.app.withTenant(A,s=>service.consume(s,raw,'native-identity-failure')));await assertUnused();
  await w.app.withTenant(A,s=>grantMembership(s,adminContext(A,WS),{workspaceId:WS,subjectId:recipient.subjectId,subjectKind:'service',groups:[]}));
  await assert.rejects(w.app.withTenant(A,async s=>{
   const broken:TenantSession={...s,query:async(sql,values)=>{if(sql.includes('INSERT INTO fundacao.audit')&&values?.[3]==='developer.credential.open-sharing.issue')throw new Error('audit sink unavailable');return s.query(sql,values);}};wrapSession(broken,s);
   return service.consume(broken,raw,'native-audit-failure');
  }),{name:'AuditFailure'});await assertUnused();
  assert.equal((await w.api.inject({method:'POST',url:local(access.activationLink),payload:{}})).statusCode,200,'same link can be used after rollback');
 }finally{await w.close();}
});

test('Competing rotation and revocation use CAS without orphaned credentials; expiration and RLS maintain isolation',async()=>{
 const w=await dat100World({sqlGateway:{origin}});
 try{
  await setting(w,{externalSharingEnabled:true});const recipient=await create(w,'race'),access=await activation(w,recipient.id);
  assert.equal((await w.api.inject({method:'POST',url:local(access.activationLink),payload:{}})).statusCode,200);
  const base='/v1/open-sharing/recipients/'+recipient.id;
  const results=await Promise.all([w.call('POST',base+'/rotate',{},'admin',{'if-match':'"1"'}),w.call('POST',base+'/revoke',{},'admin',{'if-match':'"1"'})]);
  assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
  await w.app.withTenant(A,async s=>{
   const active=await s.query("SELECT 1 FROM aplicacoes.credentials WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL",[A,recipient.subjectId]);assert.equal(active.rows.length,0);
   const unused=await s.query("SELECT 1 FROM dados.open_share_recipient_activations WHERE tenant_id=$1 AND recipient_id=$2 AND state='unused'",[A,recipient.id]);assert.ok(unused.rows.length<=1);
   const orphan=await s.query("SELECT 1 FROM aplicacoes.credentials c LEFT JOIN dados.open_share_recipient_activations a ON a.tenant_id=c.tenant_id AND a.activation_id=c.issuer_ref AND a.credential_id=c.credential_id WHERE c.tenant_id=$1 AND c.issuer_kind='open-sharing' AND a.activation_id IS NULL",[A]);assert.equal(orphan.rows.length,0);
  });
  let r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'expires',description:'',tokenLifetimeSeconds:1},'admin');assert.equal(r.statusCode,201);
  const expiring=await activation(w,r.json().id);await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await w.api.inject({method:'POST',url:local(expiring.activationLink),payload:{}})).statusCode,401);
  r=await w.call('GET','/v1/metastore',undefined,'admin',{},B);assert.equal(r.statusCode,200);
  r=await w.call('PATCH','/v1/metastore',{externalSharingEnabled:true},'admin',{'if-match':r.headers.etag as string},B);assert.equal(r.statusCode,200);
  r=await w.call('POST','/v1/open-sharing/recipients/open',{name:'other_tenant',description:''},'admin',{},B);assert.equal(r.statusCode,201);
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{const rows=(await s.query('SELECT tenant_id FROM dados.open_share_recipient_activations')).rows;assert.ok(rows.length);assert.ok(rows.every(x=>x.tenant_id===tenant),'FORCE RLS without WHERE does not read another tenant');});
 }finally{await w.close();}
});
