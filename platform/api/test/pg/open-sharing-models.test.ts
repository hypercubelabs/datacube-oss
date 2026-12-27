// CAT-07: model registered within a Share. Selected versions enter by immutable reference to the portable artifact; local recipient lists
// and lowers the artifact; Open receiver low by protocol with a signed capacity of 60 s tied to tenant, credential, share, model and version.
// Later registered version does not enter alone; revocation, removal and loss of reading of the publisher cut on time. Disposable PostgreSQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import {dat100World,A,B,WS} from './dat100-world.ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {readSharingModelTicket,readSharingVolumeTicket,readSharingTicket,signSharingTicket} from '../../src/open-sharing-ticket.ts';

const previous=process.env.DATACUBE_DEFAULT_WORKSPACE;
process.env.DATACUBE_DEFAULT_WORKSPACE=WS;
test.after(()=>{if(previous===undefined)delete process.env.DATACUBE_DEFAULT_WORKSPACE;else process.env.DATACUBE_DEFAULT_WORKSPACE=previous;});
const origin='https://sharing.example.invalid';
const portable=(k:number)=>({format:'datacube-portable-model-v1',link:'linear',features:['temperature'],coefficients:[k],intercept:1});
const nsOps=['create','read','write','execute','use_catalog','use_schema','create_schema','create_volume'];

async function fixture(){
 const w=await dat100World({sqlGateway:{origin},sharingReader:{async *read(){yield [];}}});
 try{
  await w.app.withTenant(A,async s=>{for(const kind of ['catalog','schema'])await publishPolicy(s,adminContext(A,WS),{policyId:'ana-ns-'+kind,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:nsOps});});
  assert.equal((await w.call('POST','/v1/catalogs',{name:'sales'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/sales/schemas',{name:'ml'})).statusCode,201);
  let r=await w.call('POST','/v1/registered-models',{registry:'catalog',name:'sales.ml.churn'});assert.equal(r.statusCode,201,r.body);const model=r.json().ref.id as string;
  const revision=async()=>{const m=await w.call('GET','/v1/registered-models/'+model);assert.equal(m.statusCode,200,m.body);return m.json().model.revision as number;};
  const register=async(k:number)=>{const v=await w.call('POST','/v1/registered-models/'+model+'/versions',{portable:portable(k)},'ana',{'if-match':`"${await revision()}"`,'idempotency-key':'portable-'+k});assert.equal(v.statusCode,201,v.body);return v.json();};
  const v1=await register(2),v2=await register(3);
  const sh=await w.call('POST','/v1/open-sharing/shares',{name:'models_share',description:''},'admin');assert.equal(sh.statusCode,201,sh.body);const share=sh.json().id as string;
  await w.app.withTenant(A,s=>s.query('UPDATE dados.open_shares SET owner_subject_id=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND share_id=$3',[A,WS,share,'ana']));
  const root='/v1/open-sharing/shares/'+share+'/models',delivery='/v1/open-sharing/shares/'+share+'/delivery';
  return {w,model,share,root,delivery,register,v1,v2};
 }catch(e){await w.close();throw e;}
}

test('Share template: versions chosen by immutable reference; recipient lists and downloads the artifact; new version does not enter; cuts',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const recipientResponse=await w.call('POST','/v1/open-sharing/recipients',{name:'analytics',description:'',workspaceId:'ws-2',subjectId:'bob',subjectKind:'human'},'admin');assert.equal(recipientResponse.statusCode,201,recipientResponse.body);
  const recipient=recipientResponse.json().id as string;
  assert.equal((await w.call('POST',f.root,{modelId:f.model,alias:'churn'},'admin',{'if-match':'"1"','idempotency-key':'admin-add'})).statusCode,404,'administrator who is not share owner does not add');
  assert.equal((await w.call('POST',f.root,{modelId:'rm-missing',alias:'churn'},'ana',{'if-match':'"1"','idempotency-key':'missing'})).statusCode,404);
  assert.equal((await w.call('POST',f.root,{modelId:f.model,alias:'churn',versions:[9]},'ana',{'if-match':'"1"','idempotency-key':'v9'})).statusCode,404,'non-existent version');
  assert.equal((await w.call('POST',f.root,{modelId:f.model,alias:'churn',versions:[1,1]},'ana',{'if-match':'"1"','idempotency-key':'dup'})).statusCode,400);
  let r=await w.call('POST',f.root,{modelId:f.model,alias:'churn',versions:[1]},'ana',{'if-match':'"1"','idempotency-key':'add-v1'});assert.equal(r.statusCode,201,r.body);
  assert.equal(r.json().revision,2);assert.deepEqual(r.json().item.versions.map((v:any)=>[v.number,v.digest]),[[1,f.v1.digest]]);assert.deepEqual([r.json().item.catalog,r.json().item.schema,r.json().item.name],['sales','ml','churn']);
  r=await w.call('POST',f.root,{modelId:f.model,alias:'churn',versions:[1]},'ana',{'if-match':'"1"','idempotency-key':'add-v1'});assert.equal(r.statusCode,201,'replay');assert.equal(r.json().revision,2);
  assert.equal((await w.call('POST',f.root,{modelId:f.model,alias:'other'},'ana',{'if-match':'"2"','idempotency-key':'other'})).statusCode,409,'the same model does not enter under another alias');
  assert.equal((await w.call('POST',f.root,{modelId:f.model,alias:'churn',versions:[1]},'ana',{'if-match':'"2"','idempotency-key':'again-v1'})).statusCode,409,'already stuck version');
  r=await w.call('POST',f.root,{modelId:f.model,alias:'churn'},'ana',{'if-match':'"2"','idempotency-key':'add-all'});assert.equal(r.statusCode,201,r.body);
  assert.deepEqual(r.json().item.versions.map((v:any)=>v.number),[1,2],'all currents complete the alias');assert.equal(r.json().revision,3);
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[recipient]},'ana',{'if-match':'"3"'});assert.equal(r.statusCode,200,r.body);
  const base='/v1/open-sharing/received/'+WS+'/'+f.share+'/models/churn';
  const bob=(url:string,tenant=A)=>w.call('GET',url,undefined,'bob',{},tenant,'ws-2');
  r=await bob('/v1/open-sharing/models/received');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);assert.equal(r.json().items[0].alias,'churn');assert.deepEqual(r.json().items[0].versions.map((v:any)=>v.number),[1,2]);assert.equal(r.json().items[0].share.name,'models_share');
  r=await bob(base);assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().versions.map((v:any)=>[v.number,v.digest]),[[1,f.v1.digest],[2,f.v2.digest]]);
  r=await bob(base+'/versions/1/artifact');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json(),portable(2));assert.equal(r.headers['cache-control'],'no-store');assert.equal('sha256:'+r.headers['x-content-sha256'],f.v1.digest);
  r=await bob(base+'/versions/2/artifact');assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json(),portable(3));
  assert.equal((await bob(base+'/versions/3/artifact')).statusCode,404);assert.equal((await bob(base+'/versions/0/artifact')).statusCode,400);
  assert.equal((await bob(base,B)).statusCode,403,'tenant without membership does not access');
  assert.equal((await w.call('GET',base,undefined,'ana',{},A,'ws-2')).statusCode,404,'is not intended for use');
  assert.equal((await bob('/v1/registered-models/'+f.model)).statusCode,404,'normal record does not read the publisher\'s workspace');
  // New version later registered does not enter the share alone.
  await f.register(4);
  r=await bob(base);assert.equal(r.statusCode,200);assert.deepEqual(r.json().versions.map((v:any)=>v.number),[1,2]);assert.equal((await bob(base+'/versions/3/artifact')).statusCode,404);
  // Suspend cuts; reactivate returns.
  r=await w.call('PUT',f.delivery,{state:'suspended',assets:[],recipientIds:[]},'ana',{'if-match':'"4"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await bob(base+'/versions/1/artifact')).statusCode,404);assert.equal((await bob('/v1/open-sharing/models/received')).json().items.length,0);
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[recipient]},'ana',{'if-match':'"5"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await bob(base+'/versions/1/artifact')).statusCode,200);
  // Publisher loses the normal reading of the template (scheme rules): nothing comes out.
  // Publisher loses normal model reading: the catalog and schema rules (of the test world and of this fixture) win; then they return equal.
  const expire=(expiresAt:Date|undefined)=>w.app.withTenant(A,async s=>{for(const kind of ['catalog','schema'] as const)for(const policyId of ['ana-ns-'+kind,'ana-'+kind]){const mine=policyId.startsWith('ana-ns-');await publishPolicy(s,adminContext(A,WS),{policyId,workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind},operations:mine?nsOps:['create','read','write','execute'],...(mine?{}:{allowedColumns:['id']}),...(expiresAt?{expiresAt}:{})});}});
  await expire(new Date(0));
  assert.equal((await w.call('GET','/v1/registered-models/'+f.model)).statusCode,404,'the origin lost reading also in the native record');
  assert.equal((await bob(base+'/versions/1/artifact')).statusCode,404);assert.equal((await bob(base)).statusCode,404);assert.equal((await bob('/v1/open-sharing/models/received')).json().items.length,0);
  await expire(undefined);
  assert.equal((await bob(base+'/versions/1/artifact')).statusCode,200);
  // Removal of alias cuts; replay does not reopen.
  r=await w.call('DELETE',f.root+'/churn',undefined,'ana',{'if-match':'"6"','idempotency-key':'remove-churn'});assert.equal(r.statusCode,200,r.body);assert.equal(r.json().revision,7);
  assert.equal((await bob(base)).statusCode,404);assert.equal((await bob(base+'/versions/1/artifact')).statusCode,404);assert.equal((await bob('/v1/open-sharing/models/received')).json().items.length,0);
  assert.equal((await w.call('DELETE',f.root+'/churn',undefined,'ana',{'if-match':'"6"','idempotency-key':'remove-churn'})).statusCode,200,'removal replay');
  r=await w.call('GET',f.root,undefined,'ana');assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);assert.equal(r.json().items[0].active,false);
  for(const tenant of [A,B])await w.app.withTenant(tenant,async s=>{const members=await s.query('SELECT * FROM dados.open_share_models');assert.equal(members.rows.length,tenant===A?2:0);});
  const audit=await w.app.withTenant(A,s=>s.query<{operation:string;decision:string}>("SELECT operation,decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'open-sharing.share.models.%'",[A]));
  assert.ok(audit.rows.some(x=>x.operation==='open-sharing.share.models.artifact'&&x.decision==='allowed'),'Readings are on the trail');
 }finally{await w.close();}
});

test('Share template by protocol: only the assigned Open recipient lists the versions and lowers the artifact by capacity of 60 s',async()=>{
 const f=await fixture(),{w}=f;
 try{
  const setting=async(body:object)=>{const current=await w.call('GET','/v1/metastore',undefined,'admin');const r=await w.call('PATCH','/v1/metastore',body,'admin',{'if-match':current.headers.etag as string});assert.equal(r.statusCode,200,r.body);};
  const openRecipient=async(name:string)=>{const r=await w.call('POST','/v1/open-sharing/recipients/open',{name,description:''},'admin');assert.equal(r.statusCode,201,r.body);return r.json();};
  const activate=async(id:string)=>{const a=await w.call('GET','/v1/open-sharing/recipients/'+id+'/activation',undefined,'admin');assert.equal(a.statusCode,200,a.body);const u=new URL(a.json().activationLink);const d=await w.api.inject({method:'POST',url:u.pathname+u.search,payload:{}});assert.equal(d.statusCode,200,d.body);return JSON.parse(d.body).bearerToken as string;};
  await setting({externalSharingEnabled:true,recipientTokenLifetimeSeconds:3600});
  const assigned=await openRecipient('assigned'),outsider=await openRecipient('outsider');
  const pat=await activate(assigned.id),otherPat=await activate(outsider.id);
  let r=await w.call('POST',f.root,{modelId:f.model,alias:'churn'},'ana',{'if-match':'"1"','idempotency-key':'proto-churn'});assert.equal(r.statusCode,201,r.body);
  r=await w.call('PUT',f.delivery,{state:'active',assets:[],recipientIds:[assigned.id]},'ana',{'if-match':'"2"'});assert.equal(r.statusCode,200,r.body);
  const call=(url:string,secret=pat)=>w.api.inject({method:'GET',url,headers:{authorization:'Bearer '+secret}});
  const base='/v1/open-sharing/protocol/'+WS,models=base+'/shares/models_share/models';
  r=await call(models);assert.equal(r.statusCode,200,r.body);assert.equal(r.json().items.length,1);assert.equal(r.json().items[0].name,'churn');assert.deepEqual(r.json().items[0].versions.map((v:any)=>[v.number,v.digest]),[[1,f.v1.digest],[2,f.v2.digest]]);assert.ok(!r.body.includes(f.model),'model id does not exit by protocol');
  r=await call(models+'/churn/versions/2/artifact');assert.equal(r.statusCode,200,r.body);
  const file=r.json(),fileUrl=new URL(file.url);assert.equal(fileUrl.origin,origin);assert.equal(fileUrl.pathname,base+'/model-files');assert.equal(file.digest,f.v2.digest);assert.ok(file.expirationTimestamp-Date.now()<=60000);
  const ticket=fileUrl.searchParams.get('ticket')!,parsed=readSharingModelTicket(w.policy.versionKey,ticket);assert.equal(parsed.version,2);assert.ok(!ticket.includes(pat));
  assert.throws(()=>readSharingTicket(w.policy.versionKey,ticket),(e:any)=>e.status===401);assert.throws(()=>readSharingVolumeTicket(w.policy.versionKey,ticket),(e:any)=>e.status===401);
  for(const route of ['/files','/volume-files'])assert.equal((await w.api.inject({method:'GET',url:base+route+'?ticket='+encodeURIComponent(ticket)})).statusCode,401,'capacidade de modelo não abre '+route);
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search});assert.equal(r.statusCode,200,r.body);assert.deepEqual(JSON.parse(r.body),portable(3));assert.equal(r.headers['cache-control'],'no-store');
  const expired=signSharingTicket(w.policy.versionKey,parsed,Date.now()-61000);assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(expired)})).statusCode,401);
  const other=signSharingTicket(w.policy.versionKey,{...parsed,version:1});
  r=await w.api.inject({method:'GET',url:fileUrl.pathname+'?ticket='+encodeURIComponent(other)});assert.equal(r.statusCode,404,'the capacity is one version');assert.ok(!r.body.includes('"coefficients":[2]'));
  assert.equal((await call(models+'/churn/versions/3/artifact')).statusCode,404);
  assert.equal((await call(models,otherPat)).statusCode,404,'Unassigned Open does not view templates');assert.equal((await call(models+'/churn/versions/1/artifact',otherPat)).statusCode,404);
  assert.equal((await w.api.inject({method:'GET',url:models})).statusCode,401);
  assert.equal((await w.call('GET',models,undefined,'admin')).statusCode,403,'human session is not protocol credential');
  await setting({externalSharingEnabled:false});assert.equal((await call(models+'/churn/versions/1/artifact')).statusCode,404,'opt-out corta');assert.equal((await w.api.inject({method:'GET',url:fileUrl.pathname+fileUrl.search})).statusCode,404,'capacity issued before non-delivery');await setting({externalSharingEnabled:true});
  r=await w.call('DELETE',f.root+'/churn',undefined,'ana',{'if-match':'"3"','idempotency-key':'proto-remove'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(models)).statusCode,404,'removed from share');
  r=await w.call('POST','/v1/open-sharing/recipients/'+assigned.id+'/revoke',{},'admin',{'if-match':'"1"'});assert.equal(r.statusCode,200,r.body);
  assert.equal((await call(models)).statusCode,401,'Repealed recipient loses credentials');
  const audit=await w.app.withTenant(A,s=>s.query<{decision:string}>("SELECT decision FROM fundacao.audit WHERE tenant_id=$1 AND operation LIKE 'open-sharing.share.models.protocol%'",[A]));assert.ok(audit.rows.some(x=>x.decision==='allowed'));
 }finally{await w.close();}
});
