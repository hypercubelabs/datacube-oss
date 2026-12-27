import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap,registerRowFilter} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import type {Principal,ResourceRef} from '@datacube/contracts-ts';
import {A,B,WS1,buildWorld,digestRow,installer} from './world.ts';
const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:subjectId==='ana'?['analysts']:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const ref=(kind:string,id:string,version='current'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});
test('Object View HTTP: CAS, hidden link, comments and replay without deleted text',async()=>{
 const w=await buildWorld();try{
  const actor=installer(A),ctx={requestId:'view-test'};
  await w.app.withTenant(A,async s=>{
   for(const [id,subject,kind,ops,cols] of [
    ['ana-type','ana','object-type',['create','read','write','delete'],['code','secret']],['ana-data','ana','dataset',['create','read'],['code','secret']],
    ['worker','svc-worker','dataset',['write'],['code','secret']],['bob-type','bob','object-type',['read','write'],['code']]
   ] as const)await publishPolicy(s,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:`view-${id}`,subject:{kind:subject==='svc-worker'?'service':'human',id:subject},resource:{kind},operations:[...ops],allowedColumns:[...cols]});
  });
  const data=unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,identity('ana'),{parent:null,kind:'dataset',name:'view-fixture',classification:'internal'},'view-asset',ctx)));
  const schema={schemaVersion:'v1',columns:[{name:'code',type:'string' as const,nullable:false},{name:'secret',type:'string' as const,nullable:false}]};
  const snap=unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,identity('svc-worker','service'),{commit:{dataset:data.ref,expectedSnapshotId:null,newSnapshotId:'view-s1',metadataDigest:digestRow('1'),runId:'view-run',attemptId:'view-attempt',fencingToken:1,idempotencyKey:'view-commit',validatedOutputDigest:digestRow('2')},schema,format:'iceberg',physicalBinding:ref('iceberg-binding','view-binding','v1')},ctx)));
  w.reader.seed({tenantId:A,workspaceId:WS1},data.ref.id,'view-s1',[[{type:'string',value:'one'},{type:'string',value:'private'}],[{type:'string',value:'two'},{type:'string',value:'other'}]]);
  const definition={typeId:'viewItem',identifierProperty:'code',properties:schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:snap.outputs[0]!.resource,strategy:'materialized' as const}};
  const type=unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,identity('ana'),definition,'view-type',ctx)));
  await w.app.withTenant(A,s=>w.ontology.projectType(s,WS1,'viewItem',ctx));
  const ana=await w.token({sub:'ana',tenant:A,workspace:WS1}),bob=await w.token({sub:'bob',tenant:A,workspace:WS1}),zed=await w.token({sub:'zed',tenant:B,workspace:WS1});
  const send=(method:'GET'|'POST'|'PATCH'|'DELETE',url:string,token:string,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{authorization:`Bearer ${token}`,...(payload===undefined?{}:{'content-type':'application/json'}),...headers},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});
  const base='/v1/object-types/viewItem/view-layout';const initial=await send('GET',base,ana);assert.equal(initial.statusCode,200,initial.body);assert.equal(initial.json().revision,0);
  const layout={typeVersion:type.ref,tabs:[{id:'overview',name:'Overview',widgets:[{id:'secretWidget',kind:'properties',width:12,binding:{properties:['secret']}}]}]};
  const post=(key:string,match:string,token=ana,body:unknown=layout)=>send('POST',base+'/versions',token,body,{'if-match':match,'idempotency-key':key});
  const created=await post('view-create','"0"');assert.equal(created.statusCode,201,created.body);assert.equal(created.json().revision,1);
  assert.equal((await post('view-create','"0"')).json().revision,1);assert.equal((await post('view-stale','"0"')).statusCode,409);
  const partial=await send('GET',base,bob);assert.equal(partial.statusCode,200,partial.body);assert.equal(partial.json().canEdit,false);assert.deepEqual(partial.json().layout.tabs[0].widgets,[]);
  assert.equal((await post('view-partial','"1"',bob,partial.json().layout)).statusCode,404);assert.equal((await send('GET',base,zed)).statusCode,404);
  const race=await Promise.all([post('view-race-a','"1"'),post('view-race-b','"1"')]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
  assert.equal((await w.app.withTenant(A,s=>s.query('SELECT 1 FROM aplicacoes.object_view_layouts'))).rowCount,1);
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT 1 FROM aplicacoes.object_view_layouts'))).rowCount,0);
  assert.equal((await w.app.withTenant(B,s=>s.query('SELECT 1 FROM aplicacoes.object_view_layout_versions'))).rowCount,0);
  const next=unwrap(await w.app.withTenant(A,s=>w.ontology.createTypeVersion(s,identity('ana'),'viewItem',{...definition,properties:[definition.properties[0]!] },1,'remove-property',ctx)));
  const orphan=await send('GET',base,ana);assert.equal(orphan.statusCode,200,orphan.body);assert.equal(orphan.json().canEdit,true);assert.deepEqual(orphan.json().layout.tabs[0].widgets,[]);
  const repair={...orphan.json().layout,typeVersion:next.ref};const repaired=await post('view-repair','"2"',ana,repair);assert.equal(repaired.statusCode,201,repaired.body);assert.equal(repaired.json().revision,3);

  const loanDefinition={...definition,typeId:'viewLoan',relations:[{name:'item',targetType:next.ref,cardinality:'many' as const,onDelete:'unlink' as const}]};
  unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,identity('ana'),loanDefinition,'loan-type',ctx)));
  const incoming={typeVersion:next.ref,tabs:[{id:'overview',name:'Overview',widgets:[{id:'incoming',kind:'links',width:12,binding:{sourceType:'viewLoan',relation:'item',direction:'incoming'}}]}]};
  assert.equal((await post('incoming-layout','"3"',ana,incoming)).statusCode,201);
  unwrap(await w.app.withTenant(A,s=>w.ontology.createTypeVersion(s,identity('ana'),'viewLoan',{...loanDefinition,relations:[]},1,'loan-unlink',ctx)));
  unwrap(await w.app.withTenant(A,s=>w.ontology.deleteType(s,identity('ana'),'viewLoan',2,[],ctx)));
  const orphanSource=await send('GET',base,ana);assert.equal(orphanSource.statusCode,200,orphanSource.body);assert.equal(orphanSource.json().canEdit,true);assert.deepEqual(orphanSource.json().layout.tabs[0].widgets,[]);
  assert.equal((await post('repair-deleted-source','"4"',ana,{...orphanSource.json().layout,typeVersion:next.ref})).statusCode,201);
  const comments='/v1/objects/viewItem:one/comment-threads';const createdComment=await send('POST',comments,ana,{text:'private discussion'},{'idempotency-key':'comment-create'});assert.equal(createdComment.statusCode,201,createdComment.body);
  const thread=createdComment.json(),comment=thread.comments[0].id;assert.equal((await send('PATCH',`${comments}/${thread.id}/comments/${comment}`,bob,{text:'rewrite'})).statusCode,403);
  const removed=await send('DELETE',`${comments}/${thread.id}/comments/${comment}`,ana);assert.equal(removed.statusCode,200,removed.body);assert.equal(removed.json().comments[0].text,null);
  const replay=await send('POST',comments,ana,{text:'private discussion'},{'idempotency-key':'comment-create'});assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.json().comments[0].text,null);
  assert.equal((await send('GET',comments,zed)).statusCode,404);
  assert.equal((await send('GET','/v1/objects/viewItem:absent/comment-threads',ana)).statusCode,404);
  const other=await send('GET','/v1/objects/viewItem:two/comment-threads',ana);assert.equal(other.statusCode,200,other.body);assert.deepEqual(other.json().counts,{open:0,resolved:0});
  const rowFilter=unwrap(await w.app.withTenant(A,s=>registerRowFilter(s,{actor,requestId:ctx.requestId},{column:'code',operator:'in',values:[{type:'string',value:'two'}]})));
  await w.app.withTenant(A,s=>publishPolicy(s,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:'view-bob-type',subject:{kind:'human',id:'bob'},resource:{kind:'object-type'},operations:['read','write'],allowedColumns:['code'],rowFilterDigest:rowFilter.digest}));
  assert.equal((await send('GET',comments,bob)).statusCode,404);

  await w.app.withTenant(A,s=>publishPolicy(s,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:'view-bob-type',subject:{kind:'human',id:'bob'},resource:{kind:'object-type'},operations:['write'],allowedColumns:['code']}));
  assert.equal((await send('GET',comments,bob)).statusCode,404);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'object',$3,'administrative')",[A,WS1,'viewItem:one']);
  assert.equal((await send('GET',comments,ana)).statusCode,404);
  assert.equal((await send('POST',comments,ana,{text:'private discussion'},{'idempotency-key':'comment-create'})).statusCode,404);
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
