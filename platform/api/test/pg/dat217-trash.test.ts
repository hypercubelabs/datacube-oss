import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {unwrap,lockWorkspace} from '@datacube/catalog';
import {publishPolicy} from '@datacube/policy';
import {createVisualPrepService} from '@datacube/pipelines';
import {createRunsService} from '@datacube/runs';
import {adminContext,seedCatalogEngine} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {dat100World,A,WS} from './dat100-world.ts';

test('Trash is registered at startup, active runs prevent partial deletion and restore preserves the recipe and output',async()=>{
 const spec=JSON.parse(readFileSync(new URL('../../../../contracts/v1/openapi.json',import.meta.url),'utf8'));
 for(const path of ['/v1/apps/{id}','/v1/visual-preparations/{id}'])assert.ok(spec.paths[path].delete.parameters.some((p:{$ref?:string})=>p.$ref==='#/components/parameters/IdempotencyKey'));
 const w=await dat100World(),policy={versionKey:randomBytes(32)},runs=createRunsService({policy,outputs:{head:(s,ws,id)=>w.catalog.datasetHead(s,ws,id)}}),service=createVisualPrepService({catalog:w.catalog,runs,policy});
 const ana=identityOf(A,'ana',{workspaceId:WS}),c={requestId:'dat217-trash'},admin=adminContext(A,WS);
 try{
  await w.app.withTenant(A,async s=>{
   for(const kind of ['pipeline','runtime','engine','compute_pool','run','dataset','schema','catalog','folder'])await publishPolicy(s,admin,{workspaceId:WS,policyId:'trash-'+kind,subject:{kind:'human',id:'ana'},resource:{kind},operations:['create','read','write','execute','replace_snapshot'],allowedColumns:['id','region','category','amount','active']});
   await publishPolicy(s,admin,{workspaceId:WS,policyId:'trash-writer',subject:{kind:'human',id:'bob'},resource:{kind:'pipeline'},operations:['read','write']});
   await w.catalog.ensureDefaultNamespaces(s,WS,{principal:ana.principal,requestId:c.requestId});await seedCatalogEngine(s,admin,WS,'python-data');
  });
  const folder=unwrap(await w.app.withTenant(A,s=>w.catalog.createFolder(s,ana,{parent:{tenantId:A,workspaceId:WS,kind:'folder',id:w.home,version:'r1'},name:'Archive proof'},'trash-folder',c)));
  const doc={name:'Preparation proof',document:{nodes:[{id:'s',type:'source',name:'Source',config:{sample:'local-sample'},position:{x:0,y:0}},{id:'o',type:'output',name:'Output',config:{destination:'workspace.default.trash_output'},position:{x:260,y:0}}],edges:[{id:'e',source:'s',target:'o'}]}};
  let recipe=await w.app.withTenant(A,s=>service.put(s,ana,null,doc,null,'trash-create',c));
  await w.app.withTenant(A,s=>w.catalog.changeWorkspaceEntry(s,ana,recipe.id,{parent:folder.ref},recipe.revision,c));recipe=await w.app.withTenant(A,s=>service.get(s,ana,recipe.id,c));
  const sibling=unwrap(await w.app.withTenant(A,s=>w.catalog.createAsset(s,ana,{parent:folder.ref,kind:'file',name:'sibling.txt',classification:'internal'},'sibling',c)));
  const run=await w.app.withTenant(A,s=>service.run(s,ana,recipe.id,recipe.revision,'trash-run',c));
  // First HTTP request of this app does not visit VisualPrep before generic Trash.
  const blocked=await w.call('POST',`/v1/assets/${recipe.id}/trash`,undefined,'ana');assert.equal(blocked.statusCode,409,blocked.body);
  assert.equal((await w.call('DELETE',`/v1/visual-preparations/${recipe.id}`,undefined,'ana',{'if-match':`"${recipe.revision}"`,'idempotency-key':''})).statusCode,400);
  const folderNow=unwrap(await w.app.withTenant(A,s=>w.catalog.getWorkspaceEntry(s,ana,folder.ref.id,c)));
  await assert.rejects(w.app.withTenant(A,s=>w.catalog.deleteFolder(s,ana,folder.ref.id,folderNow.revision,c)),(e:unknown)=>!!e&&typeof e==='object'&&'status'in e&&e.status===409);
  assert.ok(unwrap(await w.app.withTenant(A,s=>w.catalog.getAsset(s,ana,sibling.ref.id,c))));
  assert.equal((await w.call('POST',`/v1/assets/${recipe.id}/trash`,undefined,'bob')).statusCode,403);
  const historyUrl=`/v1/visual-preparations/${recipe.id}/runs/${run.ref.id}/lifecycle`;
  assert.equal((await w.call('POST',historyUrl,{archived:true},'ana',{'if-match':'"1"','idempotency-key':''})).statusCode,400);
  assert.equal((await w.call('POST',historyUrl,{archived:true},'bob',{'if-match':'"1"'})).statusCode,403);
  assert.equal((await w.call('POST',historyUrl,{archived:true},'ana',{'if-match':'"1"'})).statusCode,409);
  unwrap(await w.app.withTenant(A,s=>runs.cancel(s,ana,run.ref.id,{expectedRevision:run.revision,reason:'user'},{...c,key:'cancel-for-trash',ifMatch:run.revision})));
  const historyGone=await w.call('POST',historyUrl,{archived:true},'ana',{'if-match':'"1"'});assert.equal(historyGone.statusCode,201,historyGone.body);assert.equal(historyGone.headers.etag,'"2"');
  assert.equal((await w.call('GET',`/v1/visual-preparations/${recipe.id}/runs`)).json().items.length,0);
  assert.equal((await w.call('GET',`/v1/visual-preparations/${recipe.id}/runs?archived=true`)).json().items[0].run.ref.id,run.ref.id);
  const historyBack=await w.call('POST',historyUrl,{archived:false},'ana',{'if-match':'"2"'});assert.equal(historyBack.statusCode,201,historyBack.body);assert.equal(historyBack.json().historyRevision,3);
  const removed=await w.call('DELETE',`/v1/visual-preparations/${recipe.id}`,undefined,'ana',{'if-match':`"${recipe.revision}"`});assert.equal(removed.statusCode,204,removed.body);assert.equal(removed.body,'');
  assert.equal((await w.call('GET',`/v1/visual-preparations/${recipe.id}`)).statusCode,404);
  const restored=await w.call('POST',`/v1/trash/${recipe.id}/restore`,undefined,'ana');assert.equal(restored.statusCode,200,restored.body);
  const after=await w.call('GET',`/v1/visual-preparations/${recipe.id}`);assert.deepEqual(after.json().document,doc.document);
  assert.equal((await w.app.withTenant(A,s=>w.catalog.tableExists(s,WS,{catalog:'workspace',schema:'default',table:'trash_output'}))),true);
  // Trash wins the lock: Run all waits and then revalidates the recipe without admitting execution.
  const race=await w.app.withTenant(A,s=>service.put(s,ana,null,{...doc,name:'Concurrent deletion'},null,'race-create',c));
  assert.equal((await w.call('POST',`/v1/visual-preparations/${race.id}/runs/${run.ref.id}/lifecycle`,{archived:true},'ana',{'if-match':'"3"'})).statusCode,404);
  let release!:()=>void,locked!:()=>void,started!:()=>void;
  const hold=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>locked=r),attempted=new Promise<void>(r=>started=r);
  const deleting=w.app.withTenant(A,async s=>{await lockWorkspace(s,WS);locked();await hold;return unwrap(await w.catalog.trashEntry(s,ana,race.id,race.revision,c));});
  await ready;
  const submitting=w.app.withTenant(A,s=>service.run({...s,query:(text,values)=>{if(text.includes('pg_advisory_xact_lock'))started();return s.query(text,values);}},ana,race.id,race.revision,'race-run',c));
  const refused=assert.rejects(submitting,(e:unknown)=>!!e&&typeof e==='object'&&'status'in e&&e.status===404);await attempted;release();await deleting;await refused;
 }finally{await w.close();}
});

test('Workshop: non-owner writer refused by both ports; CAS, Trash and Restore preserve document',async()=>{
 const w=await dat100World();try{
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'writer-app',subject:{kind:'human',id:'bob'},resource:{kind:'app'},operations:['read','write']}));
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'publisher-app',subject:{kind:'human',id:'ana'},resource:{kind:'app'},operations:['publish']}));
  const type={tenantId:A,workspaceId:WS,kind:'object-type',id:'example-type',version:'current'};
  const body={kind:'operational',title:'Disposable module',widgets:[{id:'table',title:'Objects',kind:'object_table',query:{type,filters:[],select:['id'],orderBy:[{property:'id',direction:'asc'}],cursor:null,limit:20},selectionVariable:'selected'}],variables:[{name:'selected',kind:'selection',objectType:type}],pages:[{id:'main',title:'Main',sections:[{id:'section',title:'Section',widgets:['table']}]}]};
  const made=await w.call('POST','/v1/apps',body);assert.equal(made.statusCode,201,made.body);const doc=made.json(),id=doc.application.ref.id,url=`/v1/apps/${id}`;
  const published=await w.call('POST',url+'/publish',undefined,'ana',{'if-match':'"1"'});assert.equal(published.statusCode,201,published.body);
  const edited=await w.call('POST',url+'/draft',{...body,title:'Newer draft'},'ana',{'if-match':'"2"'});assert.equal(edited.statusCode,201,edited.body);
  const visible=await w.call('GET',url+'/published');assert.equal(visible.json().application.revision,2);
  const metadata=await w.call('GET',url+'/draft');assert.equal(metadata.json().application.revision,3);
  assert.equal((await w.call('DELETE',url,undefined,'bob',{'if-match':'"3"'})).statusCode,403);
  assert.equal((await w.call('POST',`/v1/assets/${id}/trash`,undefined,'bob')).statusCode,403);
  assert.equal((await w.call('DELETE',url,undefined,'ana',{'if-match':'"2"'})).statusCode,409);
  const removed=await w.call('DELETE',url,undefined,'ana',{'if-match':'"3"'});assert.equal(removed.statusCode,204,removed.body);
  assert.equal((await w.call('GET',url+'/draft')).statusCode,404);
  assert.equal((await w.call('POST',`/v1/trash/${id}/restore`,undefined,'ana')).statusCode,200);
  const restored=await w.call('GET',url+'/draft');assert.equal(restored.statusCode,200,restored.body);assert.deepEqual(restored.json().pages,doc.pages);assert.equal(restored.json().application.title,'Newer draft');
  assert.equal((await w.call('GET',url+'/published')).json().application.title,body.title);
 }finally{await w.close();}
});
