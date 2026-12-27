import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { identityOf } from '@datacube/runs/pg-world';
import { adminContext,seedDuckdbEngine } from '@datacube/runs/testing';
import { dat100World,A,B,WS } from './dat100-world.ts';

test('S7 HTTP: tags/certifica current before page, namespaces, queryableOnly and isolation',async()=>{
 const w=await dat100World(),who=identityOf(A,'ana',{groups:[]}),ctx={requestId:'s7'};
 try{
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'assign-system',subject:{kind:'human',id:'ana'},resource:{kind:'governed_tag',id:digest('system.certification_status').slice(7)},operations:['assign']}));
  assert.equal((await w.call('POST','/v1/catalogs',{name:'s7'})).statusCode,201);assert.equal((await w.call('POST','/v1/catalogs/s7/schemas',{name:'data'})).statusCode,201);
  const data=[];
  for(const name of ['alpha','beta','zeta']){
   const created=await w.call('POST','/v1/assets',{kind:'dataset',name:'S7 '+name,parent:null,classification:'internal'});assert.equal(created.statusCode,201,created.body);const id=created.json().ref.id;
   const receipt=unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,who,{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id,version:'r1'},expectedSnapshotId:null,newSnapshotId:'s7-'+name,metadataDigest:digest('meta'),runId:'import-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'import-'+name,validatedOutputDigest:digest('output')},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'1'}},ctx)));
   await w.app.withTenant(A,s=>w.catalog.registerTable(s,WS,{catalog:'s7',schema:'data',table:name,datasetId:id,createdBy:'ana',now:new Date()}));
   const tagged=await w.call('PUT',`/v1/tags/dataset/${id}`,{tags:[{key:'domain',value:name==='alpha'?'ops':'finance'},{key:'reviewed'}]},'ana',{'if-match':'"1"'});assert.equal(tagged.statusCode,200,tagged.body);
   const url=`/v1/tables/s7/data/${name}`,read=await w.call('GET',url);
   const certified=await w.call('PUT',url,{certification:name==='alpha'?'deprecated':'certified'},'ana',{'if-match':String(read.headers.etag)});assert.equal(certified.statusCode,200,certified.body);
   data.push({name,id,snapshot:receipt.outputs[0]!});
  }
  const notebook=await w.notebook('S7 notebook');assert.equal((await w.call('PUT',`/v1/tags/notebook/${notebook.ref.id}`,{tags:[{key:'domain',value:'finance'}]},'ana',{'if-match':'"1"'})).statusCode,200);
  // Old installation: indexed dataset without revalidador/path and without table projection.
  // The current reading still needs the owner and must rebuild authorized nome/caminho.
  await w.db.admin.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='table' AND resource_id='s7.data.beta'",[A,WS]);
  // Maintains table title for the pagination test; authorization/path fields remain late.
  await w.db.admin.query("UPDATE fundacao.search_index SET title='beta',revalidate_check=NULL,resource_path=NULL,owner_subject_id='stale-owner' WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='dataset' AND resource_id=$3",[A,WS,data[1]!.id]);
  await w.db.admin.query("UPDATE fundacao.search_index SET owner_subject_id='stale-owner' WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='table' AND resource_id='s7.data.zeta'",[A,WS]);
  const get=(params:string,sub='ana')=>w.call('GET','/v1/search?'+params,undefined,sub),names=(response:any)=>response.json().items.map((x:any)=>x.name);
  let result=await get('type=table&certification=certified&catalog=s7&schema=data&sort=title&limit=1');assert.equal(result.statusCode,200,result.body);assert.deepEqual(names(result),['beta']);const cursor=result.json().page.nextCursor;assert.ok(cursor);
  result=await get(`type=table&certification=certified&catalog=s7&schema=data&sort=title&limit=1&cursor=${encodeURIComponent(cursor)}`);assert.deepEqual(names(result),['zeta']);assert.equal(result.json().page.nextCursor,null);
  assert.equal((await get(`type=table&certification=deprecated&cursor=${encodeURIComponent(cursor)}`)).statusCode,400);
  assert.deepEqual(names(await get('tag=domain:finance&queryableOnly=true&sort=title')),['beta','zeta']);
  assert.equal((await get('tag=domain:finance')).json().items.length,3);
  assert.equal((await get('tag=domain&tag=reviewed&queryableOnly=true')).json().items.length,3);
  assert.deepEqual(names(await get('type=table&schema=s7.data&certification=deprecated')),['alpha']);
  assert.deepEqual(names(await get('type=table&catalog=missing')),[]);
  result=await get('type=table&owner=me');assert.deepEqual(names(result).sort(),['alpha','beta','zeta']);assert.ok(result.json().items.every((v:any)=>v.ownerSubjectId==='ana'),'DTO uses current owner, not index');
  // Browse Selections: OR in the group, AND between old groups and filters; current names before the page.
  const grouped='type=table&owners=me&owners=bob&certifications=certified&certifications=deprecated&domains=finance&domains=ops&locations=s7.data&locations=missing&tagAny=reviewed&tagAny=missing&tag=reviewed&sort=title';
  assert.deepEqual(names(await get(grouped)),['alpha','beta','zeta']);
  assert.deepEqual(names(await get(grouped+'&certification=certified')),['beta','zeta']);
  assert.deepEqual(names(await get(grouped+'&tag=domain:finance')),['beta','zeta'],'legacy tag continues AND');
  assert.deepEqual(names(await get(grouped+'&owner=absent')),[],'the new group does not expand legacy owner');
  result=await get(grouped+'&limit=1');assert.equal(result.statusCode,200,result.body);assert.deepEqual(names(result),['alpha']);
  const multiCursor=result.json().page.nextCursor;assert.ok(multiCursor);
  const reordered='type=table&owners=bob&owners=ana&owners=me&certifications=deprecated&certifications=certified&domains=ops&domains=finance&locations=missing&locations=s7.data&tagAny=missing&tagAny=reviewed&tag=reviewed&sort=title';
  result=await get(reordered+'&limit=1&cursor='+encodeURIComponent(multiCursor));assert.equal(result.statusCode,200,result.body);assert.deepEqual(names(result),['beta']);
  assert.equal((await get(grouped.replace('&tagAny=reviewed','')+'&limit=1&cursor='+encodeURIComponent(multiCursor))).statusCode,400,'cursor linked to all groups');
  assert.deepEqual(names(await get(grouped,'bob')),[],'OR does not extend permission');
  assert.equal((await w.call('GET','/v1/search?'+grouped,undefined,'ana',{},B)).json().items.length,0);
  for(const query of ['owners=','owners=bad%00','certifications=unknown','locations=a.b.c','domains=%00','tagAny=key%5C','tagAny=%3Avalue',Array(21).fill('owners=ana').join('&')])assert.equal((await get(query)).statusCode,400,query);
  assert.deepEqual(names(await get('q='+encodeURIComponent('type:table owner:me tag:domain:finance certificationStatus:certified'))),['beta','zeta']);
  assert.deepEqual(names(await get('owner=ana&q='+encodeURIComponent('type:table owner:me tag:domain:finance certificationStatus:certified'))),['beta','zeta']);
  assert.deepEqual(names(await get('certification=certified','bob')),[]);
  assert.equal((await w.call('GET','/v1/search?certification=certified',undefined,'ana',{},B)).json().items.length,0);
  for(const query of ['certification=other','queryableOnly=yes','tag=:value','tag='+encodeURIComponent('x'.repeat(257)),'catalog=a.b.c','q='+encodeURIComponent('owner:ana owner:bob')])assert.equal((await get(query)).statusCode,400,query);
  // Canon metadata changes without reindexing: the same search uses the present value.
  const zeta=data[2]!,zetaUrl='/v1/tables/s7/data/zeta',before=await w.call('GET',zetaUrl);
  assert.equal((await w.call('PUT',zetaUrl,{certification:'deprecated'},'ana',{'if-match':String(before.headers.etag)})).statusCode,200);
  assert.deepEqual(names(await get('type=table&certification=certified')),['beta']);
  assert.deepEqual(names(await get('type=table&certification=deprecated')),['alpha','zeta']);
  const priorOwner=await w.call('GET',zetaUrl);assert.equal((await w.call('PUT',zetaUrl,{owner:'bob'},'ana',{'if-match':String(priorOwner.headers.etag)})).statusCode,200);
  assert.deepEqual(names(await get('type=table&owner=me')).sort(),['alpha','beta']);assert.deepEqual(names(await get('type=table&owner=bob')),['zeta']);
  assert.deepEqual(names(await get('type=table&owners=me&owners=absent')).sort(),['alpha','beta']);
  assert.deepEqual(names(await get('type=table&owners=bob&owners=absent')),['zeta'],'uses downloaded owner without reindexing');
 }finally{await w.close();}
});

test('S7 popularity: authorised queries30days and exact definition with identical SQL',async()=>{
 const w=await dat100World(),ctx=adminContext(A,WS),who=identityOf(A,'ana',{groups:[]});
 try{
  await w.app.withTenant(A,s=>seedDuckdbEngine(s,ctx,WS));
  const refs=[];
  for(const name of ['alpha','zeta']){
   const asset=await w.call('POST','/v1/assets',{kind:'dataset',name,parent:null,classification:'internal'});assert.equal(asset.statusCode,201,asset.body);const id=asset.json().ref.id;
   unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,who,{commit:{dataset:{tenantId:A,workspaceId:WS,kind:'dataset',id,version:'r1'},expectedSnapshotId:null,newSnapshotId:name,metadataDigest:digest('meta'),runId:'import-'+name,attemptId:'a1',fencingToken:1,idempotencyKey:'import-'+name,validatedOutputDigest:digest('out')},schema:{schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false}]},format:'iceberg',physicalBinding:{tenantId:A,workspaceId:WS,kind:'iceberg-binding',id:'binding-'+name,version:'1'}},{requestId:'s7'})));
   refs.push({tenantId:A,workspaceId:WS,kind:'dataset',id,version:'current'});
  }
  const saved=[];
  for(const [id,ref]of [['q-alpha',refs[0]!],['q-zeta',refs[1]!],['q-zeta-same',refs[1]!]] as const){
   const query=await w.call('POST','/v1/queries:save',{queryId:id,sql:`SELECT id FROM "${ref.id}"`,dialect:'duckdb',parameters:null,datasets:[ref]});assert.equal(query.statusCode,201,query.body);saved.push(query.json());
  }
  // History Fixtures without running engine: counting, windows and authorization are real.
  for(const [id,q,daysAgo]of [['a',saved[0],1],['z1',saved[1],1],['z2',saved[2],2],['old',saved[0],31]] as const){
   const artifact=(await w.db.admin.query("SELECT manifest->>'digest' AS digest FROM fundacao.artifacts WHERE tenant_id=$1 AND workspace_id=$2 AND artifact_id=$3 AND version='1'",[A,WS,q.ref.id])).rows[0];
   await w.db.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,state,engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id,receipt,finished_at,created_at,definition_ref)
    VALUES($1,$2,$3,'succeeded','duckdb','pool-duckdb','ana',$4,$5,'seed','trace','{}',clock_timestamp()-$6::int*interval '1 day',clock_timestamp()-$6::int*interval '1 day',$7)`,[A,WS,id,JSON.stringify({definitionDigest:artifact.digest,engineCapability:'duckdb'}),digest(id),daysAgo,JSON.stringify(q.ref)]);
  }
  const result=await w.call('GET','/v1/search?types=table&sort=popularity&limit=1');assert.equal(result.statusCode,200,result.body);assert.equal(result.json().items[0].resource.id,refs[1]!.id);assert.equal(result.json().page.order,'popularity:desc');
  const cursor=result.json().page.nextCursor;assert.ok(cursor);
  const next=await w.call('GET','/v1/search?types=table&sort=popularity&limit=1&cursor='+encodeURIComponent(cursor));assert.equal(next.json().items[0].resource.id,refs[0]!.id);
  await w.db.admin.query(`INSERT INTO fundacao.runs(tenant_id,workspace_id,run_id,state,engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id,receipt,finished_at,created_at,definition_ref)
   SELECT tenant_id,workspace_id,'a-new',state,engine_id,pool_id,subject_id,spec,spec_digest,request_id,trace_id,receipt,clock_timestamp()-interval '1 second',clock_timestamp()-interval '1 second',definition_ref
   FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND run_id='a'`,[A,WS]);
  assert.equal((await w.call('GET','/v1/search?types=table&sort=popularity&limit=1&cursor='+encodeURIComponent(cursor))).statusCode,400,'changed ranking: previous cursor expires');
  assert.deepEqual((await w.call('GET','/v1/search?sort=popularity',undefined,'bob')).json().items,[]);
 }finally{await w.close();}
});
