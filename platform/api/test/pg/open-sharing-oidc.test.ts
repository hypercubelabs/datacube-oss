// CAT-07. Test OIDC federation with a mock loopback IdP and JWKS fetched through the injected egress guard.
// Only administrators can create recipients after opt-in. Datacube sets the audience. The recipient's JWT grants protocol access.
// Reject invalid signatures, alg none, incorrect iss/aud, expired tokens, future nbf, wrong subjects and tokens for other recipients.
// File URLs expire and bind to one file. Opt-out or revocation ends access. Keep tokens and secrets out of responses, audit trails and receipts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {localEgress} from '@datacube/ai-router';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {TestIdp,rawToken} from '@datacube/identity/testing';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {redactText} from '@datacube/telemetry';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {signSharingTicket,readSharingTicket} from '../../src/open-sharing-ticket.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const origin='https://sharing.example.invalid';

test('OIDC federation: registration, policy, IdP\'s ZWT protocol, refusals, signed URLs, opt-out and repeal',async()=>{
 const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false}]};
 const idp=await TestIdp.start(),issuer=new URL(idp.jwksUri).origin;
 const w=await dat100World({sqlGateway:{origin},openSharingOidc:{client:{egress:domains=>localEgress({hosts:domains}),timeoutMs:2000},allowInsecureIssuer:true},
  sharingReader:{async *read(){yield [[{type:'integer',value:'1'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  const request={name:'partner',description:'',issuer,jwksUri:idp.jwksUri,subject:'sharing-client@partner.invalid'};
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/oidc',request,'admin')).statusCode,409,'without opt-in');
  await setting({externalSharingEnabled:true});
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/oidc',request,'bob')).statusCode,403);
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,jwksUri:'http://127.0.0.1:1/jwks.json'},'admin')).statusCode,400,'JWKS out of the emitter host');
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,issuer:'https://user:pw@idp.partner.invalid'},'admin')).statusCode,400);
  const port=await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,issuer:'https://idp.partner.invalid:8443',jwksUri:undefined},'admin');assert.equal(port.statusCode,400,'https outside 443 would never pass through the barrier');assert.equal(port.json().details[0].reason,'unsupported');
  const big=await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,requiredClaims:Object.fromEntries(Array.from({length:20},(_,n)=>['claim_'+n,'x'.repeat(500)]))},'admin');assert.equal(big.statusCode,400,'templates above the database limit');assert.equal(big.json().details[0].field,'requiredClaims');
  let r=await w.call('POST','/v1/open-sharing/recipients/oidc',request,'admin');assert.equal(r.statusCode,201,r.body);const recipient=r.json();
  assert.equal(recipient.authenticationType,'oidc');assert.equal(recipient.subjectKind,'service');assert.ok(!r.body.includes('dcpat.'));
  r=await w.call('GET','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',undefined,'admin');assert.equal(r.statusCode,200,r.body);const policy=r.json();
  assert.equal(policy.audience,'datacube:open-sharing:'+A+':'+recipient.id);assert.equal(policy.issuer,issuer);assert.equal(policy.subjectClaim,'sub');
  assert.equal((await w.call('GET','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',undefined,'bob')).statusCode,404);
  assert.equal((await w.call('GET','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',undefined,'admin',{},B)).statusCode,404);
  // Engager registered with final bar (Auth0 issues `iss` thus): stored exactly and authentic token.
  r=await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,name:'slashed',issuer:issuer+'/'},'admin');assert.equal(r.statusCode,201,r.body);const slashed=r.json();
  assert.equal((await w.call('GET','/v1/open-sharing/recipients/'+slashed.id+'/oidc-policy',undefined,'admin')).json().issuer,issuer+'/');
  // Another OIDC recipient of the same IdP, without assigning to share.
  r=await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,name:'outsider',subject:'other@partner.invalid'},'admin');assert.equal(r.statusCode,201,r.body);const outsider=r.json();
  const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'oidc-fixture'};
  const dataset=await w.app.withTenant(A,async s=>{
   await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
   const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name:'orders_oidc',classification:'internal'},'oidc-asset',ctx));
   await publishPolicy(s,adminContext(A,WS),{policyId:'oidc-owner',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
   unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-oidc',metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-oidc',attemptId:'a1',fencingToken:1,idempotencyKey:'commit-oidc',validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-oidc',version:'v1'}},ctx));
   await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:'orders_oidc',datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
  });
  r=await w.call('POST','/v1/open-sharing/shares',{name:'oidc_share',description:''},'admin');assert.equal(r.statusCode,201);const share=r.json().id;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  r=await w.call('PUT','/v1/open-sharing/shares/'+share+'/delivery',{state:'active',assets:[{datasetId:dataset,columns:['id']}],recipientIds:[recipient.id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  const jwt=(spec:Parameters<TestIdp['token']>[0]={})=>idp.token({issuer,audience:policy.audience,sub:request.subject,tenant:null,workspace:null,scope:null,jti:null,...spec});
  const call=(method:'GET'|'POST',url:string,token:string,body?:object)=>w.api.inject({method,url,headers:{authorization:'Bearer '+token},...(body?{payload:body}:{})});
  const base='/v1/open-sharing/protocol/'+WS,table=base+'/shares/oidc_share/schemas/default/tables/orders_oidc';
  const good=await jwt();
  r=await call('GET',base+'/shares',good);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((x:any)=>x.name),['oidc_share']);
  assert.ok(idp.requests>=1,'the JWKS of the emitter was read by the injected barrier');
  const slashedJwt=await idp.token({issuer:issuer+'/',audience:'datacube:open-sharing:'+A+':'+slashed.id,sub:request.subject,tenant:null,workspace:null,scope:null,jti:null});
  r=await call('GET',base+'/shares',slashedJwt);assert.equal(r.statusCode,200,'emissor com barra final autentica: '+r.body);assert.deepEqual(r.json().items,[]);
  // Out of the air sender JWKS: unavailability (503), invalid non-credit; recipient does not cache yet.
  r=await w.call('POST','/v1/open-sharing/recipients/oidc',{...request,name:'down',subject:'down@partner.invalid'},'admin');assert.equal(r.statusCode,201,r.body);const down=r.json();
  idp.failing=true;
  r=await call('GET',base+'/shares',await idp.token({issuer,audience:'datacube:open-sharing:'+A+':'+down.id,sub:'down@partner.invalid',tenant:null,workspace:null,scope:null,jti:null}));assert.equal(r.statusCode,503,r.body);
  idp.failing=false;
  for(const url of [base+'/shares/oidc_share',base+'/shares/oidc_share/all-tables',table+'/version',table+'/metadata']){r=await call('GET',url,good);assert.equal(r.statusCode,200,r.body);assert.ok(!r.body.includes('PRIVATE_COLUMN'));}
  r=await call('POST',table+'/query',good,{});assert.equal(r.statusCode,200,r.body);const file=JSON.parse(r.body.trim().split('\n').at(-1)!).file,fileUrl=new URL(file.url);
  const ticket=fileUrl.searchParams.get('ticket')!,parsed=readSharingTicket(w.policy.versionKey,ticket);assert.equal(parsed.credential,'oidc:'+recipient.id);assert.ok(!ticket.includes(good)&&!JSON.stringify(parsed).includes(good));
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search});assert.equal(r.statusCode,200,r.body);assert.ok(!r.rawPayload.includes(Buffer.from('PRIVATE_COLUMN')));
  // Signed URL: wins in 60 s, does not open another file and does not serve another publisher.
  const expired=signSharingTicket(w.policy.versionKey,{tenant:parsed.tenant,credential:parsed.credential,publisher:parsed.publisher,share:parsed.share,schema:parsed.schema,table:parsed.table,identity:parsed.identity,stamp:parsed.stamp,hash:parsed.hash,size:parsed.size},Date.now()-61000);
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(expired)})).statusCode,401,'capacidade vencida');
  const other=signSharingTicket(w.policy.versionKey,{tenant:parsed.tenant,credential:parsed.credential,publisher:parsed.publisher,share:parsed.share,schema:parsed.schema,table:'other_table',identity:parsed.identity,stamp:parsed.stamp,hash:parsed.hash,size:parsed.size});
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(other)})).statusCode,404,'one table\'s capability does not open another');
  const tampered=ticket.slice(0,ticket.lastIndexOf('.')+1)+(ticket.at(-43)==='A'?'B':'A')+ticket.slice(-42);
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(tampered)})).statusCode,401,'signature of tampered capacity');
  // Token refusals: each closes with 401 and none opens session.
  const bad:Array<[string,Promise<string>|string]>=[
   ['emissor errado',idp.token({audience:policy.audience,sub:request.subject,tenant:null,workspace:null,scope:null})],
   ['audiência errada',jwt({audience:'datacube-api'})],
   ['audiência de outro destinatário com o sujeito dele',jwt({audience:'datacube:open-sharing:'+A+':'+outsider.id,sub:'other@partner.invalid'})],
   ['vencido',jwt({expiresIn:-120})],
   ['nbf no futuro',jwt({notBefore:600})],
   ['vida maior que um dia',jwt({expiresIn:90000})],
   ['sujeito errado',jwt({sub:'someone-else@partner.invalid'})],
   ['sem iat',jwt({claims:{iat:undefined}})],
   ['assinatura adulterada',good.slice(0,-2)+(good.endsWith('AA')?'BB':'AA')],
   ['alg none',rawToken({alg:'none',kid:'x',typ:'JWT'},{iss:issuer,aud:policy.audience,sub:request.subject,exp:Math.floor(Date.now()/1000)+600,iat:Math.floor(Date.now()/1000)})],
   ['cabeçalho jwk embutido',idp.token({issuer,audience:policy.audience,sub:request.subject,tenant:null,workspace:null,scope:null,header:{jwk:{kty:'oct'}}})],
   ['tenant inexistente na audiência',jwt({audience:'datacube:open-sharing:nope:'+recipient.id})],
  ];
  for(const [name,token] of bad){const t=await token;const res=await call('GET',base+'/shares',t);assert.ok(res.statusCode===401||name.includes('outro destinatário')&&res.statusCode===200,name+': '+res.statusCode+' '+res.body);
   if(name.includes('outro destinatário')){assert.deepEqual(res.json().items,[],'the other recipient does not see share');assert.equal((await call('GET',table+'/version',t)).statusCode,404);}}
  assert.equal((await w.api.inject({method:'GET',url:base+'/shares'})).statusCode,401);
  assert.equal((await w.call('GET',base+'/shares',undefined,'admin')).statusCode,403,'human session is not protocol credential');
  assert.equal((await call('GET','/v1/metastore',good)).statusCode,401,'Federated JWT does not authenticate general APIs');
  assert.equal((await call('GET','/v1/open-sharing/received',good)).statusCode,401);
  // Policy with CAS: change the subject cuts the old token; receipt and trail without token.
  r=await w.call('PUT','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',{issuer,jwksUri:idp.jwksUri,subject:'rotated@partner.invalid'},'admin',{'if-match':'"9"'});assert.equal(r.statusCode,409);
  r=await w.call('PUT','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',{issuer,jwksUri:idp.jwksUri,subject:'rotated@partner.invalid',requiredClaims:{tier:'gold'}},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,2);
  assert.equal((await call('GET',base+'/shares',good)).statusCode,401,'sujeito antigo recusado');
  assert.equal((await call('GET',base+'/shares',await jwt({sub:'rotated@partner.invalid'}))).statusCode,401,'requirement for the absence of a claim');
  const rotated=await jwt({sub:'rotated@partner.invalid',claims:{tier:'gold'}});
  assert.equal((await call('GET',base+'/shares',rotated)).statusCode,200);
  await setting({externalSharingEnabled:false});
  assert.equal((await call('GET',base+'/shares',rotated)).statusCode,401,'opt-out cuts the federation');
  assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search})).statusCode,401,'opt-out cuts the already issued URL');
  await setting({externalSharingEnabled:true});
  r=await call('POST',table+'/query',rotated,{});assert.equal(r.statusCode,200,r.body);const lastUrl=new URL(JSON.parse(r.body.trim().split('\n').at(-1)!).file.url);
  assert.equal((await w.call('POST','/v1/open-sharing/recipients/'+recipient.id+'/rotate',{},'admin',{'if-match':'"2"'})).statusCode,409,'OIDC has no credentials to run');
  r=await w.call('POST','/v1/open-sharing/recipients/'+recipient.id+'/revoke',{},'admin',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);assert.ok(r.json().revokedAt);
  assert.equal((await call('GET',base+'/shares',rotated)).statusCode,401,'revogado');
  assert.equal((await w.api.inject({method:'GET',url:lastUrl.pathname+lastUrl.search})).statusCode,401,'revocation cuts the URL issued before');
  assert.equal((await w.call('PUT','/v1/open-sharing/recipients/'+recipient.id+'/oidc-policy',{issuer,subject:'x'},'admin',{'if-match':'"3"'})).statusCode,409,'repealed does not change policy');
  await w.app.withTenant(A,async s=>{
   const trail=await s.query<{decision:string}>("SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation='open-sharing.recipient.oidc.authenticate'",[A]);
   assert.ok(trail.rows.some(x=>x.decision==='allowed')&&trail.rows.some(x=>x.decision==='denied'));
   const receipts=await s.query('SELECT receipt::text AS r FROM fundacao.idempotency WHERE tenant_id=$1',[A]);assert.ok(receipts.rows.every(x=>!x.r.includes(good)&&!x.r.includes(rotated)));
   const stored=await s.query('SELECT * FROM dados.open_share_recipient_oidc');assert.ok(!JSON.stringify(stored.rows).includes(good));
  });
  assert.ok(!redactText(good).includes(good),'token is written in telemetry');
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{const rows=(await s.query('SELECT tenant_id FROM dados.open_share_recipient_oidc')).rows;assert.ok(rows.every(x=>x.tenant_id===tenant),'FORCE RLS');});
 }finally{await w.close();await idp.stop();}
});
