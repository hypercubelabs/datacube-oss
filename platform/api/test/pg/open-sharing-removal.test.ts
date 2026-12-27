// CAT-07: Delete share and delete recipient. Proof that deletion cuts the local reading, protocol by PAT, OIDC and signed
// capacity issued before; that another user, workspace or tenant does not exclude; that old If-Match gives 409; that excludes a
// recipient only cuts access to it (the other recipient of the same share keeps reading); and that no token enters in response or trail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {localEgress} from '@datacube/ai-router';
import {ensureDefaultNamespaces,unwrap} from '@datacube/catalog';
import {TestIdp} from '@datacube/identity/testing';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';
import {identityOf} from '../../../runs/test/pg/world.ts';
import type {LogicalSchema} from '@datacube/contracts-ts';

const prior=process.env.DATACUBE_DEFAULT_WORKSPACE;process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(prior===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=prior;});
const origin='https://sharing.example.invalid';
const schema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'secret',type:'string',nullable:false}]};

async function fixture(w:Dat100World,name:string){
 const ana=identityOf(A,'ana',{workspaceId:WS}),ctx={requestId:'removal-'+name};
 const dataset=await w.app.withTenant(A,async s=>{
  await ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:ctx.requestId});
  const a=unwrap(await w.catalog.createAsset(s,ana,{parent:null,kind:'dataset',name,classification:'internal'},'removal-asset-'+name,ctx));
  await publishPolicy(s,adminContext(A,WS),{policyId:'removal-owner-'+name,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'dataset',id:a.ref.id},operations:['read','write'],allowedColumns:['id','secret']});
  unwrap(await w.catalog.commitSnapshot(s,ana,{commit:{dataset:a.ref,expectedSnapshotId:null,newSnapshotId:'snapshot-'+name,metadataDigest:'sha256:'+'1'.repeat(64),runId:'run-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'commit-'+name,validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema,format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'v1'}},ctx));
  await w.catalog.registerTable(s,WS,{catalog:'workspace',schema:'default',table:name,datasetId:a.ref.id,createdBy:'ana',now:new Date(),ownershipActor:ana.principal});return a.ref.id;
 });
 const current=await w.call('GET','/v1/metastore',undefined,'admin');
 const setting=await w.call('PATCH','/v1/metastore',{externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600},'admin',{'if-match':current.headers.etag as string});assert.equal(setting.statusCode,200,setting.body);
 let r=await w.call('POST','/v1/open-sharing/shares',{name:name+'_share',description:''},'admin');assert.equal(r.statusCode,201,r.body);const share=r.json().id as string;
 await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
 r=await w.call('POST','/v1/open-sharing/recipients',{name:name+'_bob',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(r.statusCode,201,r.body);const local=r.json().id as string;
 r=await w.call('POST','/v1/open-sharing/recipients/open',{name:name+'_open',description:''},'admin');assert.equal(r.statusCode,201,r.body);const open=r.json();
 r=await w.call('GET','/v1/open-sharing/recipients/'+open.id+'/activation',undefined,'admin');assert.equal(r.statusCode,200,r.body);const link=new URL(r.json().activationLink);
 r=await w.api.inject({method:'POST',url:link.pathname+link.search,payload:{}});assert.equal(r.statusCode,200,r.body);const pat=JSON.parse(r.body).bearerToken as string;
 const cat=await w.call('GET','/v1/catalogs/workspace');assert.equal(cat.statusCode,200,cat.body);const publicName=cat.json().publicName as string;
 const base='/v1/open-sharing/protocol/'+WS,table=base+'/shares/'+name+'_share/schemas/default/tables/'+name;
 const bearer=(method:'GET'|'POST',url:string,token:string,body?:object)=>w.api.inject({method,url,headers:{authorization:'Bearer '+token},...(body?{payload:body}:{})});
 const localRead=()=>w.call('GET','/v1/tables/'+publicName+'/default/'+name,undefined,'bob',{},A,'ws-2');
 const fileUrl=async(token:string)=>{const q=await bearer('POST',table+'/query',token,{});assert.equal(q.statusCode,200,q.body);const u=new URL(JSON.parse(q.body.trim().split('\n').at(-1)!).file.url);return u.pathname+u.search;};
 const etag=async(path:string)=>{const g=await w.call('GET',path,undefined,'admin');assert.equal(g.statusCode,200,g.body);return g.headers.etag as string;};
 return {dataset,share,local,open,pat,base,table,bearer,localRead,fileUrl,etag};
}

test('Delete share: cuts local reading, PAT, OIDC and emitted capacity; only dono/admin of the same workspace and tenant; CAS; track without token',async()=>{
 const idp=await TestIdp.start(),issuer=new URL(idp.jwksUri).origin;
 const w=await dat100World({sqlGateway:{origin},openSharingOidc:{client:{egress:domains=>localEgress({hosts:domains}),timeoutMs:2000},allowInsecureIssuer:true},
  sharingReader:{async *read(){yield [[{type:'integer',value:'1'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  const f=await fixture(w,'orders_del');
  let r=await w.call('POST','/v1/open-sharing/recipients/oidc',{name:'orders_del_oidc',description:'',issuer,jwksUri:idp.jwksUri,subject:'partner@idp.invalid'},'admin');assert.equal(r.statusCode,201,r.body);const oidc=r.json();
  const jwt=()=>idp.token({issuer,audience:'datacube:open-sharing:'+A+':'+oidc.id,sub:'partner@idp.invalid',tenant:null,workspace:null,scope:null,jti:null});
  const delivery='/v1/open-sharing/shares/'+f.share+'/delivery';
  r=await w.call('PUT',delivery,{state:'active',assets:[{datasetId:f.dataset,columns:['id']}],recipientIds:[f.local,f.open.id,oidc.id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  // All live before: local, PAT, OIDC and two file capabilities issued now.
  assert.equal((await f.localRead()).statusCode,200);
  assert.deepEqual((await f.bearer('GET',f.base+'/shares',f.pat)).json().items.map((x:{name:string})=>x.name),['orders_del_share']);
  const token=await jwt();assert.deepEqual((await f.bearer('GET',f.base+'/shares',token)).json().items.map((x:{name:string})=>x.name),['orders_del_share']);
  const patFile=await f.fileUrl(f.pat),oidcFile=await f.fileUrl(token);
  assert.equal((await w.api.inject({method:'GET',url:patFile})).statusCode,200);
  assert.deepEqual((await w.call('GET','/v1/open-sharing/received',undefined,'bob',{},A,'ws-2')).json().items.map((x:{share:{name:string}})=>x.share.name),['orders_del_share']);
  const path='/v1/open-sharing/shares/'+f.share,revision=await f.etag(path);assert.equal(revision,'"2"');
  // Who can't: another user, admin from another workspace, admin from another tenant, PAT from the recipient; without If-Match and old If-Match.
  assert.equal((await w.call('DELETE',path,undefined,'bob',{'if-match':revision})).statusCode,404);
  assert.equal((await w.call('DELETE',path,undefined,'admin',{'if-match':revision},A,'ws-2')).statusCode,404);
  assert.equal((await w.call('DELETE',path,undefined,'admin',{'if-match':revision},B)).statusCode,404);
  assert.ok([401,403].includes((await w.api.inject({method:'DELETE',url:path,headers:{authorization:'Bearer '+f.pat,'if-match':revision,'idempotency-key':'pat-delete'}})).statusCode),'PAT of the recipient does not exclude');
  assert.equal((await w.call('DELETE',path,undefined,'ana')).statusCode,400);
  assert.equal((await w.call('DELETE',path,undefined,'ana',{'if-match':'"1"'})).statusCode,409);
  assert.equal((await f.localRead()).statusCode,200,'Rejections don\'t cut anything');
  const denied=await w.app.withTenant(A,s=>s.query("SELECT 1 FROM fundacao.audit WHERE tenant_id=$1 AND operation='open-sharing.share.delete' AND decision='denied'",[A]));assert.ok(denied.rowCount,'audited refusal');
  // Deleting by the owner with CAS; replay of the same key responds equal without second effect.
  r=await w.call('DELETE',path,undefined,'ana',{'if-match':revision,'idempotency-key':'share-delete'});assert.equal(r.statusCode,204,r.body);assert.equal(r.body,'');
  assert.equal((await w.call('DELETE',path,undefined,'ana',{'if-match':revision,'idempotency-key':'share-delete'})).statusCode,204);
  assert.equal((await w.call('DELETE',path,undefined,'ana',{'if-match':revision,'idempotency-key':'share-delete-2'})).statusCode,404);
  // Immediately cut all doors, including the capabilities issued before.
  assert.equal((await w.call('GET',path,undefined,'ana')).statusCode,404);
  assert.deepEqual((await w.call('GET','/v1/open-sharing/shares',undefined,'admin')).json().items,[]);
  assert.equal((await w.call('GET',delivery,undefined,'ana')).statusCode,404);
  assert.equal((await f.localRead()).statusCode,404,'leitura local cortada');
  assert.deepEqual((await w.call('GET','/v1/open-sharing/received',undefined,'bob',{},A,'ws-2')).json().items,[]);
  assert.deepEqual((await f.bearer('GET',f.base+'/shares',f.pat)).json().items,[],'PAT protocol does not see share');
  assert.equal((await f.bearer('GET',f.base+'/shares/orders_del_share',f.pat)).statusCode,404);
  assert.equal((await f.bearer('POST',f.table+'/query',f.pat,{})).statusCode,404);
  assert.deepEqual((await f.bearer('GET',f.base+'/shares',token)).json().items,[],'OIDC does not see share');
  assert.equal((await f.bearer('POST',f.table+'/query',token,{})).statusCode,404);
  assert.equal((await w.api.inject({method:'GET',url:patFile})).statusCode,404,'PAT capacity issued before non-delivery');
  assert.equal((await w.api.inject({method:'GET',url:oidcFile})).statusCode,404,'OIDC capacity issued before non-delivery');
  assert.equal((await f.bearer('GET',f.base+'/shares',f.pat)).statusCode,200,'the recipient\'s credentials remains valid: only the share is gone');
  await w.app.withTenant(A,async s=>{
   for(const table of ['open_shares','open_share_assets','open_share_assignments','open_share_grants','open_share_catalog_bindings','open_share_notebooks','open_share_volumes','open_share_models'])
    assert.equal((await s.query(`SELECT 1 FROM dados.${table} WHERE tenant_id=$1 AND share_id=$2`,[A,f.share])).rows.length,0,'nenhuma linha órfã em '+table);
   assert.equal((await s.query("SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id LIKE 'open-sharing-%' AND (expires_at IS NULL OR expires_at>clock_timestamp())",[A])).rows.length,0,'policies derived expired');
   assert.equal((await s.query('SELECT 1 FROM dados.open_share_recipients WHERE tenant_id=$1',[A])).rows.length,3,'recipients preserved');
   const trail=await s.query<{decision:string;payload:string}>("SELECT decision,payload_digest AS payload FROM fundacao.audit WHERE tenant_id=$1 AND operation='open-sharing.share.delete'",[A]);
   assert.ok(trail.rows.some(x=>x.decision==='allowed'),'evento na trilha');assert.ok(trail.rows.every(x=>!x.payload.includes('dcpat.')&&!x.payload.includes(token)));
   const receipts=await s.query<{r:string}>('SELECT receipt::text AS r FROM fundacao.idempotency WHERE tenant_id=$1',[A]);assert.ok(receipts.rows.every(x=>!x.r.includes('dcpat.')&&!x.r.includes(token)));
  });
  // The name is free again.
  assert.equal((await w.call('POST','/v1/open-sharing/shares',{name:'orders_del_share',description:''},'admin')).statusCode,201);
 }finally{await w.close();await idp.stop();}
});

test('Delete recipient: only his falls (local and Open), the other recipient of the same share follows; CAS, isolation and track without token',async()=>{
 const w=await dat100World({sqlGateway:{origin},sharingReader:{async *read(){yield [[{type:'integer',value:'1'},{type:'string',value:'PRIVATE_COLUMN'}]];}}});
 try{
  const f=await fixture(w,'orders_rcp');
  let r=await w.call('PUT','/v1/open-sharing/shares/'+f.share+'/delivery',{state:'active',assets:[{datasetId:f.dataset,columns:['id']}],recipientIds:[f.local,f.open.id]},'ana',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await f.localRead()).statusCode,200);
  const patFile=await f.fileUrl(f.pat);assert.equal((await w.api.inject({method:'GET',url:patFile})).statusCode,200);
  const localPath='/v1/open-sharing/recipients/'+f.local,localEtag=await f.etag(localPath);
  assert.equal((await w.call('DELETE',localPath,undefined,'bob',{'if-match':localEtag})).statusCode,404);
  assert.equal((await w.call('DELETE',localPath,undefined,'admin',{'if-match':localEtag},B)).statusCode,404);
  assert.equal((await w.call('DELETE',localPath,undefined,'admin',{'if-match':localEtag},A,'ws-2')).statusCode,404);
  assert.equal((await w.call('DELETE',localPath,undefined,'admin',{'if-match':'"99"'})).statusCode,409);
  r=await w.call('DELETE',localPath,undefined,'admin',{'if-match':localEtag,'idempotency-key':'local-delete'});assert.equal(r.statusCode,204,r.body);
  assert.equal((await w.call('DELETE',localPath,undefined,'admin',{'if-match':localEtag,'idempotency-key':'local-delete'})).statusCode,204,'replay');
  assert.equal((await f.localRead()).statusCode,404,'local recipient excluded no longer reads');
  assert.deepEqual((await w.call('GET','/v1/open-sharing/received',undefined,'bob',{},A,'ws-2')).json().items,[]);
  assert.equal((await w.call('GET',localPath,undefined,'admin')).statusCode,404);
  assert.ok(!(await w.call('GET','/v1/open-sharing/recipients',undefined,'admin')).json().items.some((x:{id:string})=>x.id===f.local),'list');
  r=await w.call('GET','/v1/open-sharing/shares/'+f.share+'/delivery',undefined,'ana');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().recipientIds,[f.open.id],'share continues with the other recipient');
  assert.deepEqual((await f.bearer('GET',f.base+'/shares',f.pat)).json().items.map((x:{name:string})=>x.name),['orders_rcp_share'],'Open recipient is not affected');
  const patFile2=await f.fileUrl(f.pat);assert.equal((await w.api.inject({method:'GET',url:patFile2})).statusCode,200,'the other recipient keeps reading');
  // Now the recipient Open: PAT revoked, activation and concessions fall; capacity issued before the time.
  const openPath='/v1/open-sharing/recipients/'+f.open.id,openEtag=await f.etag(openPath);
  r=await w.call('DELETE',openPath,undefined,'admin',{'if-match':openEtag,'idempotency-key':'open-delete'});assert.equal(r.statusCode,204,r.body);
  assert.equal((await f.bearer('GET',f.base+'/shares',f.pat)).statusCode,401,'PAT revogado');
  assert.equal((await w.api.inject({method:'GET',url:patFile2})).statusCode,401,'capacity issued before non-delivery');
  assert.equal((await w.call('GET',openPath+'/activation',undefined,'admin')).statusCode,404);
  r=await w.call('GET','/v1/open-sharing/shares/'+f.share+'/delivery',undefined,'ana');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().recipientIds,[]);
  assert.equal((await w.call('GET','/v1/open-sharing/shares/'+f.share,undefined,'ana')).statusCode,200,'o share em si continua');
  await w.app.withTenant(A,async s=>{
   for(const id of [f.local,f.open.id])for(const table of ['open_share_recipients','open_share_assignments','open_share_grants','open_share_catalog_bindings','open_share_recipient_activations','open_share_recipient_oidc'])
    assert.equal((await s.query(`SELECT 1 FROM dados.${table} WHERE tenant_id=$1 AND recipient_id=$2`,[A,id])).rows.length,0,'nenhuma linha órfã em '+table);
   assert.equal((await s.query("SELECT 1 FROM aplicacoes.credentials WHERE tenant_id=$1 AND subject_id=$2 AND revoked_at IS NULL",[A,f.open.subjectId])).rows.length,0,'credencial Open revogada');
   assert.equal((await s.query("SELECT 1 FROM fundacao.effective_policies WHERE tenant_id=$1 AND policy_id LIKE 'open-sharing-%' AND (expires_at IS NULL OR expires_at>clock_timestamp())",[A])).rows.length,0);
   const trail=await s.query<{decision:string;payload:string}>("SELECT decision,payload_digest AS payload FROM fundacao.audit WHERE tenant_id=$1 AND operation='open-sharing.recipient.delete'",[A]);
   assert.ok(trail.rows.some(x=>x.decision==='allowed')&&trail.rows.some(x=>x.decision==='denied'));assert.ok(trail.rows.every(x=>!x.payload.includes('dcpat.')));
   const receipts=await s.query<{r:string}>('SELECT receipt::text AS r FROM fundacao.idempotency WHERE tenant_id=$1',[A]);assert.ok(receipts.rows.every(x=>!x.r.includes('dcpat.')));
  });
  assert.equal((await w.call('POST','/v1/open-sharing/recipients',{name:'orders_rcp_bob',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin')).statusCode,201,'name goes back to free');
 }finally{await w.close();}
});
