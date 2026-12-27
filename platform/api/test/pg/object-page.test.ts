// DAT-248 (front OBJ, object page): Object favourite, default view of type for "Restore default", "Add to list..." in Object Explorer
// lists and who deletes someone else's comment.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unwrap} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {grantMembership} from '@datacube/identity';
import type {Principal,ResourceRef} from '@datacube/contracts-ts';
import {A,B,WS1,buildWorld,digestRow,installer} from './world.ts';
const identity=(subjectId:string,subjectKind:Principal['subjectKind']='human')=>({principal:{tenantId:A,workspaceId:WS1,subjectId,subjectKind,groups:[],purpose:'interactive',sessionExpiresAt:new Date(Date.now()+3600000).toISOString()},delegate:null,token:{jti:null,sid:null,fingerprint:'f'.repeat(64),expiresAt:0}});
const ref=(kind:string,id:string,version='current'):ResourceRef=>({tenantId:A,workspaceId:WS1,kind,id,version});

test('Object page: favorite (kind object), default view of type, Add to list and comment deleted only by the author or by who manages type',async()=>{
 const w=await buildWorld();try{
  const actor=installer(A),ctx={requestId:'object-page-test'};
  await w.app.withTenant(A,async s=>{
   // dan is a workspace member without any rules about the object type.
   await grantMembership(s,{actor,requestId:ctx.requestId},{workspaceId:WS1,subjectId:'dan',subjectKind:'human'});
   for(const [id,subject,kind,ops] of [
    ['ana-type','ana','object-type',['create','read','write','delete']],['ana-data','ana','dataset',['create','read']],['worker','svc-worker','dataset',['write']],
    ['bob-type','bob','object-type',['read']],['carol-type','carol','object-type',['read','grant']],
   ] as const)await publishPolicy(s,{actor,requestId:ctx.requestId},{workspaceId:WS1,policyId:`page-${id}`,subject:{kind:subject==='svc-worker'?'service':'human',id:subject},resource:{kind},operations:[...ops],allowedColumns:['code','title']});
  });
  const data=unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,identity('ana'),{parent:null,kind:'dataset',name:'page-fixture',classification:'internal'},'page-asset',ctx)));
  const schema={schemaVersion:'v1',columns:[{name:'code',type:'string' as const,nullable:false},{name:'title',type:'string' as const,nullable:false}]};
  const snap=unwrap(await w.app.withTenant(A,s=>w.catalog.commitSnapshot(s,identity('svc-worker','service'),{commit:{dataset:data.ref,expectedSnapshotId:null,newSnapshotId:'page-s1',metadataDigest:digestRow('1'),runId:'page-run',attemptId:'page-attempt',fencingToken:1,idempotencyKey:'page-commit',validatedOutputDigest:digestRow('2')},schema,format:'iceberg',physicalBinding:ref('iceberg-binding','page-binding','v1')},ctx)));
  w.reader.seed({tenantId:A,workspaceId:WS1},data.ref.id,'page-s1',[[{type:'string',value:'one'},{type:'string',value:'Casa de máquinas'}],[{type:'string',value:'two'},{type:'string',value:'Represa'}]]);
  const definition={typeId:'pageItem',displayName:'Item do acervo',titleProperty:'title',identifierProperty:'code',properties:schema.columns.map(column=>({column,owner:'source' as const,derivation:null})),interfaces:[],relations:[],projection:{dataset:snap.outputs[0]!.resource,strategy:'materialized' as const}};
  unwrap(await w.app.withTenant(A,s=>w.ontology.createType(s,identity('ana'),definition,'page-type',ctx)));
  await w.app.withTenant(A,s=>w.ontology.projectType(s,WS1,'pageItem',ctx));
  const [ana,bob,carol,dan,zed]=await Promise.all([w.token({sub:'ana',tenant:A,workspace:WS1}),w.token({sub:'bob',tenant:A,workspace:WS1}),w.token({sub:'carol',tenant:A,workspace:WS1}),w.token({sub:'dan',tenant:A,workspace:WS1}),w.token({sub:'zed',tenant:B,workspace:WS1})]);
  const send=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,token:string,payload?:unknown,headers:Record<string,string>={})=>w.fastify.inject({method,url,headers:{authorization:`Bearer ${token}`,...(payload===undefined?{}:{'content-type':'application/json'}),...headers},...(payload===undefined?{}:{payload:JSON.stringify(payload)})});

  // OBJ-05: favorite of the object by the same /v1/favorites; title and type come from ontology, with the reading of those who ask.
  const fav='/v1/favorites/object/pageItem:one';
  const marked=await send('PUT',fav,ana);assert.equal(marked.statusCode,200,marked.body);
  assert.equal(marked.json().kind,'object');assert.equal(marked.json().title,'Casa de máquinas');assert.equal(marked.json().path,'Item do acervo');assert.equal(marked.json().favorite,true);
  assert.equal((await send('PUT',fav,ana)).statusCode,200,'rebranding is idempotent');
  const listed=await send('GET','/v1/favorites?kind=object',ana);assert.equal(listed.statusCode,200,listed.body);
  assert.deepEqual(listed.json().items.map((item:{resource:{id:string}})=>item.resource.id),['pageItem:one']);
  assert.equal((await send('GET','/v1/favorites?kind=table',ana)).json().items.length,0);
  {const denied=await send('PUT',fav,dan);assert.equal(denied.statusCode,404,'quem não lê o tipo não favorita: '+denied.body);}
  assert.equal((await send('PUT','/v1/favorites/object/pageItem:absent',ana)).statusCode,404,'nonexistent object responds equal');
  assert.equal((await send('PUT',fav,zed)).statusCode,404,'another tenant does not see the object');
  assert.equal((await send('GET','/v1/favorites?kind=object',bob)).json().items.length,0,'The favorite is just the one who scored');
  assert.equal((await send('DELETE',fav,ana)).statusCode,204);
  assert.equal((await send('GET','/v1/favorites?kind=object',ana)).json().items.length,0);
  assert.equal((await send('PUT','/v1/favorites/object/pageItem:two',ana)).statusCode,200);
  await w.testDb.admin.query("INSERT INTO fundacao.deletion_ledger(tenant_id,workspace_id,resource_kind,resource_id,reason) VALUES($1,$2,'object',$3,'administrative')",[A,WS1,'pageItem:two']);
  assert.equal((await send('GET','/v1/favorites?kind=object',ana)).json().items.length,0,'Deleted object exits the bookmark list');

  // OBJ-01: the default view comes from the server (standard) along with the layout, before and after publishing; only those who write in the type publish.
  const base='/v1/object-types/pageItem/view-layout';
  const initial=await send('GET',base,ana);assert.equal(initial.statusCode,200,initial.body);
  assert.equal(initial.json().isDefault,true);assert.deepEqual(initial.json().standard,initial.json().layout);
  assert.deepEqual(initial.json().standard.tabs.map((tab:{widgets:{kind:string}[]})=>tab.widgets.map(widget=>widget.kind)),[['properties','links','comments','source']]);
  const custom={typeVersion:initial.json().layout.typeVersion,tabs:[{id:'photos',name:'Photos',widgets:[{id:'links',kind:'links',width:12}]},{id:'overview',name:'Overview',widgets:[{id:'properties',kind:'properties',width:6}]}]};
  const published=await send('POST',base+'/versions',ana,custom,{'if-match':'"0"','idempotency-key':'page-view'});assert.equal(published.statusCode,201,published.body);
  assert.deepEqual(published.json().standard,initial.json().standard);
  const after=await send('GET',base,bob);assert.equal(after.statusCode,200,after.body);assert.equal(after.json().isDefault,false);assert.equal(after.json().canEdit,false);
  assert.deepEqual(after.json().layout.tabs.map((tab:{id:string})=>tab.id),['photos','overview']);assert.deepEqual(after.json().standard,initial.json().standard);
  assert.equal((await send('POST',base+'/versions',bob,{...custom,tabs:custom.tabs.slice(1)},{'if-match':'"1"','idempotency-key':'page-view-bob'})).statusCode,404,'Who only reads the guy doesn\'t publish the view');
  const restored=await send('POST',base+'/versions',ana,{typeVersion:custom.typeVersion,tabs:after.json().standard.tabs},{'if-match':'"1"','idempotency-key':'page-view-restore'});
  assert.equal(restored.statusCode,201,restored.body);assert.deepEqual(restored.json().layout.tabs,initial.json().standard.tabs);

  // OBJ-06: "Add to list..." uses the Object Explorer lists: new list only with the object (POST) and the object entering a list that already exists (PUT with the revision).
  const lists='/v1/object-explorations',state={q:'',mode:'explore',filters:[],charts:[],base:null},listBody=(objectIds:string[])=>({kind:'list',name:'Para restaurar',typeId:'pageItem',folderId:null,state,objectIds});
  const list=await send('POST',lists,ana,listBody(['pageItem:one']),{'idempotency-key':'page-list'});assert.equal(list.statusCode,201,list.body);
  assert.deepEqual(list.json().objectIds,['pageItem:one']);
  const other=await send('POST',lists,ana,listBody(['pageItem:two']),{'idempotency-key':'page-list-other'});assert.equal(other.statusCode,201,other.body);
  const added=await send('PUT',`${lists}/${other.json().id}`,ana,listBody(['pageItem:two','pageItem:one']),{'if-match':`"${other.json().revision}"`,'idempotency-key':'page-list-add'});assert.equal(added.statusCode,200,added.body);
  assert.deepEqual(added.json().objectIds,['pageItem:two','pageItem:one']);assert.equal(added.json().revision,other.json().revision+1);
  assert.equal((await send('PUT',`${lists}/${other.json().id}`,ana,listBody(['pageItem:one']),{'if-match':`"${other.json().revision}"`,'idempotency-key':'page-list-stale'})).statusCode,409,'old revision does not record');
  assert.equal((await send('PUT',`${lists}/${other.json().id}`,bob,listBody(['pageItem:one']),{'if-match':`"${added.json().revision}"`,'idempotency-key':'page-list-bob'})).statusCode,404,'list of someone else without sharing does not appear');
  assert.equal((await send('POST',lists,dan,listBody(['pageItem:one']),{'idempotency-key':'page-list-dan'})).statusCode,404,'Who doesn\'t read the guy doesn\'t create a list of him');

  // OBJ-07: canModerate tells whom the screen shows "Delete" in someone else's comment; the server refuses others.
  const comments='/v1/objects/pageItem:one/comment-threads';
  const created=await send('POST',comments,ana,{text:'Conferir a moldura'},{'idempotency-key':'page-comment'});assert.equal(created.statusCode,201,created.body);
  const thread=created.json(),comment=thread.comments[0].id;
  const own=await send('GET',comments,ana);assert.equal(own.statusCode,200,own.body);assert.equal(own.json().canModerate,false,'No comment from another person there\'s nothing to moderate');
  const reader=await send('GET',comments,bob);assert.equal(reader.statusCode,200,reader.body);assert.equal(reader.json().canModerate,false);
  const manager=await send('GET',comments,carol);assert.equal(manager.statusCode,200,manager.body);assert.equal(manager.json().canModerate,true);
  const replied=await send('POST',`${comments}/${thread.id}/comments`,bob,{text:'Feito'},{'idempotency-key':'page-reply'});assert.equal(replied.statusCode,201,replied.body);
  assert.deepEqual(replied.json().comments.map((c:{authorSubjectId:string})=>c.authorSubjectId),['ana','bob']);
  const resolved=await send('POST',`${comments}/${thread.id}:resolve`,bob);assert.equal(resolved.statusCode,200,resolved.body);assert.equal(resolved.json().state,'resolved');
  assert.equal((await send('GET',comments+'?state=resolved',ana)).json().items.length,1);assert.equal((await send('GET',comments+'?state=open',ana)).json().items.length,0);
  assert.equal((await send('DELETE',`${comments}/${thread.id}/comments/${comment}`,bob)).statusCode,403,'who only reads does not erase comment from someone else');
  const byManager=await send('DELETE',`${comments}/${thread.id}/comments/${comment}`,carol);assert.equal(byManager.statusCode,200,byManager.body);assert.equal(byManager.json().comments[0].text,null);
  const reply=replied.json().comments[1].id;const byAuthor=await send('DELETE',`${comments}/${thread.id}/comments/${reply}`,bob);assert.equal(byAuthor.statusCode,200,byAuthor.body);assert.equal(byAuthor.json().comments[1].text,null);
  assert.equal((await send('GET',comments,dan)).statusCode,404,'who does not read the object does not see comments');
  assert.deepEqual(w.unexpected,[]);
 }finally{await w.close();}
});
