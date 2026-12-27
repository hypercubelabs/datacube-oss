// CAT-07: Volume within a Share. Local addressee lists and reads live through the Volume port; Open receiver reads by protocol with signed
// capacity of 60 s tied to tenant, credentials, share, volume and path. Repeal, removal and loss of reading of the publisher cut on time;
// without crossing; external volume responds 422 and leaves the share when the location goes away. Disposable PostgreSQL and false S3; no real identity.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {createStorage} from '@datacube/storage';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {FakeAws} from '../../../storage/test/support/fake-aws.ts';
import {readSharingVolumeTicket,readSharingTicket,signSharingTicket} from '../../src/open-sharing-ticket.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const origin='https://sharing.example.invalid',hello=Buffer.from('hello from the shared volume'),q1=Buffer.from('Q1 PRIVATE REPORT');

async function fixture(){
 const aws=new FakeAws();aws.addStatic('cat07','cat07-secret');await aws.start();
 // Table reader present (empty) only for the TABELA file route to respond 401 to volume capacity, not 503 by absent dependency.
 const w=await dat100World({sqlGateway:{origin},sharingReader:{async *read(){yield [];}},storageFactory:(catalog,key)=>createStorage({endpoint:aws.url,bucket:aws.bucket,region:'us-east-1',accessKey:'cat07',secretKey:'cat07-secret',polarisEndpoint:aws.url,polarisCatalog:'datacube',polarisCredentialFile:'unused',readerRoleArn:'arn:aws:iam::123456789012:role/reader',credentialTtlSeconds:900}).bind(catalog,key)});
 const close=async()=>{try{await w.close();}finally{await aws.stop();}};
 try{
  await w.app.withTenant(A,async s=>{for(const kind of ['catalog','schema'])await publishPolicy(s,adminContext(A,WS),{policyId:'ana-ns-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute','use_catalog','use_schema','create_schema','create_volume']});});
  assert.equal((await w.call('POST','/v1/catalogs',{name:'sales'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/sales/schemas',{name:'docs'})).statusCode,201);
  let r=await w.call('POST','/v1/catalogs/sales/schemas/docs/volumes',{name:'files'});assert.equal(r.statusCode,201,r.body);const volume=r.json().ref.id as string;
  const revision=async()=>{const v=await w.call('GET','/v1/volumes/'+volume);assert.equal(v.statusCode,200,v.body);return v.json().revision as number;};
  const mut=(rev:number|string)=>({'if-match':`"${rev}"`});
  const send=async(path:string,bytes:Buffer)=>{
   const created=await w.call('POST',`/v1/volumes/${volume}/uploads`,{path,sizeBytes:bytes.length,contentType:'text/plain'},'ana',mut(await revision()));assert.equal(created.statusCode,201,created.body);
   const up=created.json();
   const part=await w.call('PUT',`/v1/volumes/${volume}/uploads/${up.ref.id}/parts/1`,bytes,'ana',{...mut(up.revision),'content-type':'application/octet-stream'});assert.equal(part.statusCode,200,part.body);
   const done=await w.call('POST',`/v1/volumes/${volume}/uploads/${up.ref.id}/complete`,{parts:[{partNumber:1,sha256:sha(bytes)}]},'ana',mut(part.json().revision));assert.equal(done.statusCode,201,done.body);
  };
  await send('hello.txt',hello);
  r=await w.call('POST',`/v1/volumes/${volume}/directories`,{path:'reports'},'ana',mut(await revision()));assert.equal(r.statusCode,201,r.body);
  await send('reports/q1.txt',q1);
  const sh=await w.call('POST','/v1/open-sharing/shares',{name:'docs_share',description:''},'admin');assert.equal(sh.statusCode,201,sh.body);const share=sh.json().id as string;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  const root='/v1/open-sharing/shares/'+share+'/volumes',delivery='/v1/open-sharing/shares/'+share+'/delivery';
  return {w,aws,close,volume,share,root,delivery,mut,revision,send};
 }catch(e){await close();throw e;}
}

test('Share Volume (local): share owner adds, recipient lists and reads live; no crossing; revocation, loss of reading and removal cut',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const recipientResponse=await w.call('POST','/v1/open-sharing/recipients',{name:'analytics',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(recipientResponse.statusCode,201,recipientResponse.body);
  const recipient=recipientResponse.json().id as string;
  assert.equal((await w.call('POST',f.root,{volumeId:f.volume,alias:'files'},'admin',{'if-match':'"1"','idempotency-key':'admin-add'})).statusCode,404,'administrator who is not share owner does not add');
  assert.equal((await w.call('POST',f.root,{volumeId:'vol-missing',alias:'files'},'ana',{'if-match':'"1"','idempotency-key':'missing'})).statusCode,404);
  let r=await w.call('POST',f.root,{volumeId:f.volume,alias:'files'},'ana',{'if-match':'"1"','idempotency-key':'add-files'});assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().revision,2);assert.equal(r.json().item.volumeType,'MANAGED');assert.deepEqual([r.json().item.catalog,r.json().item.schema,r.json().item.name],['sales','docs','files']);
  r=await w.call('POST',f.root,{volumeId:f.volume,alias:'files'},'ana',{'if-match':'"1"','idempotency-key':'add-files'});assert.equal(r.statusCode,201,'replay');assert.equal(r.json().revision,2);
  assert.equal((await w.call('POST',f.root,{volumeId:f.volume,alias:'again'},'ana',{'if-match':'"2"','idempotency-key':'add-twice'})).statusCode,409,'the same volume does not enter twice');
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[recipient]},'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  const base='/v1/open-sharing/received/'+WS+'/'+f.share+'/volumes/files';
  const bob=(url:string,tenant=A)=>w.call('GET',url,undefined,'bob',{},tenant,'ws-2');
  r=await bob('/v1/open-sharing/volumes/received');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);assert.equal(r.json().items[0].alias,'files');assert.equal(r.json().items[0].share.name,'docs_share');
  r=await bob(base+'/entries');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((e:any)=>[e.path,e.kind]),[['hello.txt','file'],['reports','directory']]);
  r=await bob(base+'/entries?path=reports');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((e:any)=>e.path),['reports/q1.txt']);
  r=await bob(base+'/entries?path=reports&limit=1');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().nextCursor,null);
  r=await bob(base+'/files?path=hello.txt');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.rawPayload,hello);assert.equal(r.headers['x-content-sha256'],sha(hello));assert.equal(r.headers['cache-control'],'no-store');
  r=await bob(base+'/files?path=reports/q1.txt');assert.equal(r.statusCode,200);assert.deepEqual(r.rawPayload,q1);
  for(const bad of ['../hello.txt','reports/../hello.txt','/hello.txt','hello.txt/','a\\b'])assert.equal((await bob(base+'/files?path='+encodeURIComponent(bad))).statusCode,400,'travessia: '+bad);
  assert.equal((await bob(base+'/files?path=reports')).statusCode,404,'directory is not file');assert.equal((await bob(base+'/files?path=missing.txt')).statusCode,404);
  assert.equal((await bob(base+'/entries?path=hello.txt')).statusCode,404,'file not listed');
  assert.equal((await bob(base+'/files?path=hello.txt',B)).statusCode,403,'tenant without membership does not access');
  assert.equal((await w.call('GET',base+'/files?path=hello.txt',undefined,'ana',{},A,'ws-2')).statusCode,404,'is not intended for use');
  assert.equal((await bob('/v1/volumes/'+f.volume+'/files?path=hello.txt')).statusCode,404,'the normal volume service does not read the publisher\'s workspace');
  assert.equal((await bob('/v1/open-sharing/received/'+WS+'/'+f.share+'/volumes/other/entries')).statusCode,404);
  // Suspend cuts; reactivate returns.
  r=await w.call('PUT',f.delivery,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await bob(base+'/files?path=hello.txt')).statusCode,404);assert.equal((await bob('/v1/open-sharing/volumes/received')).json().items.length,0);
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[recipient]},'ana',{'if-match':'"4"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await bob(base+'/files?path=hello.txt')).statusCode,200);
  // Publisher loses normal volume reading: nothing comes out, even with active share.
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'owner-read-'+f.volume,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'volume',id:f.volume},operations:['read'],expiresAt:new Date(0)}));
  assert.equal((await w.call('GET','/v1/volumes/'+f.volume+'/files?path=hello.txt')).statusCode,404,'the origin lost reading also in the native service');
  assert.equal((await bob(base+'/files?path=hello.txt')).statusCode,404);assert.equal((await bob(base+'/entries')).statusCode,404);assert.equal((await bob('/v1/open-sharing/volumes/received')).json().items.length,0);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'owner-read-'+f.volume,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'volume',id:f.volume},operations:['read','write']}));
  assert.equal((await bob(base+'/files?path=hello.txt')).statusCode,200);
  // New file in volume appears live; removal of alias cuts and replay does not reopen.
  await f.send('late.txt',Buffer.from('late'));
  r=await bob(base+'/entries');assert.equal(r.statusCode,200);assert.ok(r.json().items.some((e:any)=>e.path==='late.txt'),'leitura ao vivo');
  r=await w.call('DELETE',f.root+'/files',undefined,'ana',{'if-match':'"5"','idempotency-key':'remove-files'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,6);
  assert.equal((await bob(base+'/files?path=hello.txt')).statusCode,404);assert.equal((await bob('/v1/open-sharing/volumes/received')).json().items.length,0);
  assert.equal((await w.call('DELETE',f.root+'/files',undefined,'ana',{'if-match':'"5"','idempotency-key':'remove-files'})).statusCode,200,'removal replay');
  r=await w.call('GET',f.root,undefined,'ana');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items[0].active,false);
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{const members=await s.query('SELECT * FROM dados.open_share_volumes');assert.equal(members.rows.length,tenant===A?1:0);});
  const audit=await w.app.withTenant(A,s=>s.query<{operation:string;decision:string}>("SELECT operation,decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'open-sharing.share.volumes.%'",[A]));
  assert.ok(audit.rows.some(x=>x.operation==='open-sharing.share.volumes.read'&&x.decision==='allowed'),'Readings are on the trail');
 }finally{await f.close();}
});

test('Share Volume by protocol: only the Open recipient assigned list and low by capacity of 60 s; external responds 422 and leaves without location',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  const openRecipient=async(name:string)=>{const r=await w.call('POST','/v1/open-sharing/recipients/open',{name,description:''},'admin');assert.equal(r.statusCode,201,r.body);return r.json();};
  const activate=async(id:string)=>{const a=await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'admin');assert.equal(a.statusCode,200,a.body);const u=new URL(a.json().activationLink);const d=await w.api.inject({method:'POST',url:u.pathname+u.search,payload:{}});assert.equal(d.statusCode,200,d.body);return JSON.parse(d.body).bearerToken as string;};
  await setting({externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  // External volume: real location and credentials (no third party bucket), only for share list and cut.
  const ROLE='arn:aws:iam::123456789012:role/landing-role-secret';
  let r=await w.call('POST','/v1/storage-credentials',{name:'landing_role',purpose:'storage',type:'aws_iam_role',roleArn:ROLE},'admin');assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST','/v1/external-locations',{name:'landing',url:'s3://landing-bucket/raw',credential:'landing_role'},'admin');assert.equal(r.statusCode,201,r.body);const landing=r.json();
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'ext-ana-landing',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'external-location',id:landing.ref.id},operations:['read','use']}));
  r=await w.call('POST','/v1/catalogs/sales/schemas/docs/volumes',{name:'landing_files',volumeType:'EXTERNAL',storageLocation:'s3://landing-bucket/raw/files'});assert.equal(r.statusCode,201,r.body);const external=r.json().ref.id as string;
  const assigned=await openRecipient('assigned'),outsider=await openRecipient('outsider');
  const pat=await activate(assigned.id),otherPat=await activate(outsider.id);
  r=await w.call('POST',f.root,{volumeId:f.volume,alias:'files'},'ana',{'if-match':'"1"','idempotency-key':'proto-files'});assert.equal(r.statusCode,201,r.body);
  r=await w.call('POST',f.root,{volumeId:external,alias:'landing'},'ana',{'if-match':'"2"','idempotency-key':'proto-landing'});assert.equal(r.statusCode,201,r.body);assert.equal(r.json().item.volumeType,'EXTERNAL');
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[assigned.id]},'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  const call=(url:string,secret=pat)=>w.api.inject({method:'GET',url,headers:{authorization:'Bearer '+secret}});
  const base='/v1/open-sharing/protocol/'+WS,volumes=base+'/shares/docs_share/volumes';
  const leaks=(text:string)=>['s3://','landing-bucket',ROLE,'landing_role',f.volume,external].filter(v=>text.includes(v));
  r=await call(volumes);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items,[{name:'files',share:'docs_share',volumeType:'MANAGED'},{name:'landing',share:'docs_share',volumeType:'EXTERNAL'}]);assert.deepEqual(leaks(r.body),[],'ids and location do not leave');
  r=await call(volumes+'/files/entries');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((e:any)=>e.path),['hello.txt','reports']);
  r=await call(volumes+'/files/entries?path=reports&maxResults=1');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((e:any)=>e.path),['reports/q1.txt']);assert.equal(r.json().nextPageToken,undefined);
  assert.equal((await call(volumes+'/landing/entries')).statusCode,422,'external: bytes live in third party bucket');
  assert.equal((await call(volumes+'/landing/files?path=x.txt')).statusCode,422);
  assert.equal((await call(volumes+'/files/entries?path=..%2Fhello.txt')).statusCode,400);
  r=await call(volumes+'/files/files?path=hello.txt');assert.equal(r.statusCode,200,r.body);assert.deepEqual(leaks(r.body),[]);
  const file=r.json(),fileUrl=new URL(file.url);assert.equal(fileUrl.origin,origin);assert.equal(fileUrl.pathname,base+'/volume-files');assert.equal(file.size,hello.length);assert.equal(file.digest,'sha256:'+sha(hello));assert.ok(file.expirationTimestamp-Date.now()<=60000);
  const ticket=fileUrl.searchParams.get('ticket')!,parsed=readSharingVolumeTicket(w.policy.versionKey,ticket);assert.equal(parsed.path,'hello.txt');assert.deepEqual(leaks(JSON.stringify(parsed)),[]);
  assert.throws(()=>readSharingTicket(w.policy.versionKey,ticket),(e:any)=>e.status===401,'capacidade de volume não abre a rota de tabela');
  assert.equal((await w.api.inject({method:'GET',url:base+'/files?ticket='+encodeURIComponent(ticket)})).statusCode,401);
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search});assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.rawPayload,hello);assert.equal(r.headers['cache-control'],'no-store');
  const expired=signSharingTicket(w.policy.versionKey,parsed,Date.now()-61000);assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(expired)})).statusCode,401);
  const other=signSharingTicket(w.policy.versionKey,{...parsed,path:'reports/q1.txt'});
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(other)});assert.equal(r.statusCode,404,'the capacity is one way');assert.ok(!r.rawPayload.includes(q1));
  assert.equal((await w.api.inject({method:'GET',url:base+'/volume-files?ticket='+encodeURIComponent(signSharingTicket(w.policy.versionKey,{...parsed,publisher:'ws-2'}))})).statusCode,404);
  assert.equal((await call(volumes,otherPat)).statusCode,404,'Unassigned Open does not view volumes');assert.equal((await call(volumes+'/files/files?path=hello.txt',otherPat)).statusCode,404);
  assert.equal((await w.api.inject({method:'GET',url:volumes})).statusCode,401);
  assert.equal((await w.call('GET',volumes,undefined,'admin')).statusCode,403,'human session is not protocol credential');
  // Location removed: the external volume leaves the share; the managed follows.
  await w.app.withTenant(A,s=>s.query('UPDATE dados.external_locations SET deleted_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND location_id=$3',[A,WS,landing.ref.id]));
  r=await call(volumes);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().items.map((v:any)=>v.name),['files']);
  await setting({externalSharingEnabled:false});assert.equal((await call(volumes+'/files/files?path=hello.txt')).statusCode,404,'opt-out corta');assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search})).statusCode,404,'capacity issued before non-delivery');await setting({externalSharingEnabled:true});
  r=await w.call('POST','/v1/open-sharing/recipients/'+assigned.id+'/revoke',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(volumes+'/files/files?path=hello.txt')).statusCode,401,'Repealed recipient loses credentials');
  const audit=await w.app.withTenant(A,s=>s.query<{decision:string}>("SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'open-sharing.share.volumes.protocol%'",[A]));assert.ok(audit.rows.some(x=>x.decision==='allowed'));
  assert.ok(randomBytes(1));
 }finally{await f.close();}
});
