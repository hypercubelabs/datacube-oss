import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { identityOf } from '@datacube/runs/pg-world';
import { unwrap } from '@datacube/catalog';
import { dat100World,A,B,WS } from './dat100-world.ts';

test('Shared Certification: CAS of Active, Can Manage/ASSIGN, preserved tags and current features',async()=>{
 const w=await dat100World();try{
  const notebook=await w.notebook('Certificação DAT101');
  const created=await w.call('POST','/v1/dashboards',{title:'Certificação dashboard',pages:[{id:'p',title:'Página',widgets:[{id:'text',title:'Texto',kind:'text',markdown:'Prova de certificação'}]}]});assert.equal(created.statusCode,201,created.body);
  const dashboard=created.json(),ids=[['notebook',notebook.ref.id],['dashboard',dashboard.application.ref.id]] as const;
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'publish-cert-dashboard',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'app',id:dashboard.application.ref.id},operations:['publish']}));
  const published=await w.call('POST',`/v1/dashboards/${dashboard.application.ref.id}/publish`,undefined,'ana',{'if-match':String(created.headers.etag)});assert.equal(published.statusCode,201,published.body);
  const publishedBefore=(await w.db.admin.query('SELECT document FROM aplicacoes.application_versions WHERE app_id=$1',[dashboard.application.ref.id])).rows[0].document;
  assert.equal((await w.call('GET',`/v1/certification/dashboard/${notebook.ref.id}`)).statusCode,404,'aliases does not accept notebook as dashboard');
  const assign=(subject:string,expiresAt?:Date)=>w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'cert-assign-'+subject,workspaceId:WS,subject:{kind:'human',id:subject},resource:{kind:'governed_tag',id:digest('system.certification_status').slice(7)},operations:['assign'],...(expiresAt?{expiresAt}:{})}));
  for(const [kind,id] of ids){
   const path=`/v1/certification/${kind}/${id}`,before=await w.call('GET',path);assert.equal(before.statusCode,200,before.body);assert.equal(before.json().certification,null);
   const noAssign=await w.call('PUT',path,{certification:'certified'},'ana',{'if-match':String(before.headers.etag)});assert.equal(noAssign.statusCode,403,noAssign.body);
  }
  await assign('ana');await assign('bob');
  for(const [kind,id] of ids){
   const raw=kind==='dashboard'?'app':kind,path=`/v1/certification/${kind}/${id}`,before=await w.call('GET',path);
   const dataBefore=kind==='notebook'?(await w.call('GET',`/v1/notebooks/${id}`)).json():(await w.call('GET',`/v1/dashboards/${id}/draft`)).json();
   const body={certification:'certified'},headers={'if-match':String(before.headers.etag),'idempotency-key':'cert-save-'+kind};
   const saved=await w.call('PUT',path,body,'ana',headers);assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().revision,before.json().revision+1);assert.equal(saved.json().certification,'certified');
   assert.deepEqual((await w.call('PUT',path,body,'ana',headers)).json(),saved.json());
   assert.equal((await w.call('PUT',path,{certification:'deprecated'},'ana',{'if-match':String(before.headers.etag)})).statusCode,409);
   assert.equal((await w.call('PUT',path,body)).statusCode,400,'Mandatory If-Match');
   const resource=(await w.call('GET',kind==='notebook'?`/v1/notebooks/${id}`:`/v1/dashboards/${id}/draft`)).json();
   assert.equal(kind==='notebook'?resource.certification:resource.application.certification,'certified');
   if(kind==='notebook'){assert.deepEqual(resource.cells,dataBefore.cells);assert.equal(resource.version.digest,dataBefore.version.digest);assert.equal(resource.version.ref.version,dataBefore.version.ref.version);}
   else{
    assert.deepEqual(resource.pages,dataBefore.pages);assert.equal(resource.documentDigest,dataBefore.documentDigest);assert.equal(resource.application.revision,dataBefore.application.revision,'Certification does not change review of the Apps document');
    assert.equal((await w.call('GET',`/v1/dashboards/${id}/versions/v1`)).json().application.certification,'certified');
    assert.deepEqual((await w.db.admin.query('SELECT document FROM aplicacoes.application_versions WHERE app_id=$1',[id])).rows[0].document,publishedBefore,'JSON published is not rewritten');
   }
   const entry=await w.call('GET','/v1/assets/'+id);assert.equal(entry.json().certification,'certified');assert.equal(entry.json().revision,saved.json().revision);
   const tags=await w.call('GET',`/v1/tags/${kind}/${id}`);assert.equal(tags.statusCode,200,tags.body);assert.equal(tags.json().tags[0].key,'system.certification_status');
   assert.equal((await w.call('PUT',`/v1/tags/${kind}/${id}`,{tags:[{key:'domain',value:'test'}]},'ana',{'if-match':String(tags.headers.etag)})).statusCode,200);
   assert.equal((await w.call('GET',path)).json().certification,'certified');
   const permissions=await w.call('GET',`/v1/permissions/${raw}/${id}`);
   const edit=await w.call('PUT',`/v1/permissions/${raw}/${id}`,{changes:[{principal:{kind:'human',id:'bob'},level:'edit'}]},'ana',{'if-match':String(permissions.headers.etag)});assert.equal(edit.statusCode,200,edit.body);
   const current=await w.call('GET',path,undefined,'bob');assert.equal(current.statusCode,200,current.body);
   assert.equal((await w.call('PUT',path,{certification:'deprecated'},'bob',{'if-match':String(current.headers.etag)})).statusCode,403,'edit is not Can Manage');
   const canManage=await w.call('GET',`/v1/permissions/${raw}/${id}`);
   assert.equal((await w.call('PUT',`/v1/permissions/${raw}/${id}`,{changes:[{principal:{kind:'human',id:'bob'},level:'manage'}]},'ana',{'if-match':String(canManage.headers.etag)})).statusCode,200);
   const managerHeaders={'if-match':String(current.headers.etag),'idempotency-key':'manager-cert-'+kind};
   const deprecated=await w.call('PUT',path,{certification:'deprecated'},'bob',managerHeaders);assert.equal(deprecated.statusCode,200,deprecated.body);
   await assign('bob',new Date(0));
   assert.equal((await w.call('PUT',path,{certification:'deprecated'},'bob',managerHeaders)).statusCode,403,'replay revalida ASSIGN');
   await assign('bob');
   const clear=await w.call('PUT',path,{certification:null},'ana',{'if-match':String(deprecated.headers.etag)});assert.equal(clear.statusCode,200,clear.body);
   const afterTags=(await w.call('GET',`/v1/tags/${kind}/${id}`)).json().tags;assert.deepEqual(afterTags.map((t:any)=>t.key),['domain']);
   assert.equal((await w.call('GET',path,undefined,'ana',{},B)).statusCode,404);
  }
  const list=await w.call('GET',`/v1/folders/${w.home}/items`);assert.equal(list.statusCode,200,list.body);assert.ok(list.json().items.filter((x:any)=>ids.some(([,id])=>id===x.ref.id)).every((x:any)=>x.certification===null));
  assert.equal((await w.call('GET','/v1/certification/notebook/missing',undefined,'bob')).statusCode,404);
  const canonical=(await w.db.admin.query("SELECT DISTINCT resource_kind FROM fundacao.object_metadata WHERE section='tags' AND resource_id=$1",[dashboard.application.ref.id])).rows;assert.deepEqual(canonical.map(r=>r.resource_kind),['app']);
 }finally{await w.close();}
});

test('Common catalog/schema/dataset path preserves metadataRevision and the same system tag as the original PUT',async()=>{
 const w=await dat100World();try{
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'certification-assign',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'governed_tag',id:digest('system.certification_status').slice(7)},operations:['assign']}));
  assert.equal((await w.call('POST','/v1/catalogs',{name:'certcommon'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/certcommon/schemas',{name:'data'})).statusCode,201);
  const created=await w.call('POST','/v1/assets',{kind:'dataset',parent:null,name:'certcommon.data.table',classification:'internal'});assert.equal(created.statusCode,201,created.body);const id=created.json().ref.id;
  // Physical snapshot is fixture only in the disposable PostgreSQL; API, CAS and authorization are real.
  const fixture=(assetId:string)=>w.app.withTenant(A,async s=>{unwrap(await w.catalog.commitSnapshot(s,identityOf(A,'ana',{groups:[]}),{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id:assetId,version:'r1'},expectedSnapshotId:null,newSnapshotId:'cert-snapshot-'+assetId,metadataDigest:'sha256:'+'1'.repeat(64),runId:'cert-fixture-'+assetId,attemptId:'attempt',fencingToken:1,idempotencyKey:'cert-fixture-'+assetId,validatedOutputDigest:'sha256:'+'2'.repeat(64)},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'cert-binding-'+assetId,version:'1'}},{requestId:'cert-fixture'}));});
  await fixture(id);
  await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'certcommon',schema:'data',table:'table',datasetId:id,createdBy:'ana',now:new Date()}));
  for(const [kind,key,original] of [['catalog','certcommon','/v1/catalogs/certcommon'],['schema','certcommon.data','/v1/catalogs/certcommon/schemas/data'],['dataset',id,'/v1/tables/certcommon/data/table']]){
   const path=`/v1/certification/${kind}/${key}`,before=await w.call('GET',path);assert.equal(before.statusCode,200,before.body);
   const saved=await w.call('PUT',path,{certification:'certified'},'ana',{'if-match':String(before.headers.etag)});assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().revision,before.json().revision+1);
   assert.equal((await w.call('GET',original!)).json().certification,'certified');
   assert.equal((await w.call('GET',`/v1/tags/${kind}/${key}`)).json().tags[0].key,'system.certification_status');
   assert.equal((await w.call('GET',path,undefined,'bob')).statusCode,404);
   assert.equal((await w.call('PUT',path,{certification:null},'ana',{'if-match':String(before.headers.etag)})).statusCode,409);
  }
  const oldPath='/v1/certification/dataset/'+id,current=await w.call('GET',oldPath);
  const clear=await w.call('PUT',oldPath,{certification:null},'ana',{'if-match':String(current.headers.etag)});assert.equal(clear.statusCode,200,clear.body);
  const successor=await w.call('POST','/v1/assets',{kind:'dataset',parent:null,name:'certcommon.data.successor',classification:'internal'});assert.equal(successor.statusCode,201,successor.body);const nextId=successor.json().ref.id;await fixture(nextId);
  const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
  const held=deferred(),release=deferred();
  const moving=w.app.withTenant(A,async s=>{
   for(const scope of ['metastore',WS])await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`policies\n${A}\n${scope}`]);
   held.resolve();await release.promise;
   return w.catalog.moveTable(s,WS,id,nextId,{actor:identityOf(A,'ana',{groups:[]}).principal,requestId:'cert-move'});
  });
  await held.promise;
  let readFinished=false;
  const readOld=w.call('GET',oldPath).then(r=>{readFinished=true;return r;});
  const writeOld=w.call('PUT',oldPath,{certification:'certified'},'ana',{'if-match':String(clear.headers.etag)});
  try{await new Promise(r=>setTimeout(r,100));assert.equal(readFinished,false,'GET awaits the ongoing identity exchange');}finally{release.resolve();}
  assert.equal(await moving,true);
  assert.equal((await readOld).statusCode,404);assert.equal((await writeOld).statusCode,404,'Old ID does not certify successor by same nome/revison');
  const next=await w.call('GET','/v1/certification/dataset/'+nextId);assert.equal(next.statusCode,200,next.body);assert.equal(next.json().certification,null);
 }finally{await w.close();}
});
