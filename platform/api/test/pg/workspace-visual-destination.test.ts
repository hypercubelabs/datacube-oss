// Destination and permission are public contract/integrity; it does not test rendering details.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createVisualPrepService} from '@datacube/pipelines';
import {createRunsService} from '@datacube/runs';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {isValid} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {dat100World,A,B,WS} from './dat100-world.ts';
import type {Dat100World} from './dat100-world.ts';

const empty={nodes:[],edges:[]};
async function setup(w:Dat100World){
 await w.app.withTenant(A,async s=>{for(const who of ['ana','bob'])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-create-'+who,subject:{kind:'human',id:who},resource:{kind:'pipeline',id:WS},operations:['create']});});
}
async function folder(w:Dat100World,name:string){
 const r=await w.call('POST','/v1/folders',{name,parent:{tenantId:A,workspaceId:WS,kind:'folder',id:w.home,version:'current'}});
 assert.equal(r.statusCode,201,r.body);return r.json();
}

test('VDP: selected folder, Home by default, canonical type and replay without duplicate',async()=>{
 const w=await dat100World();try{
  await setup(w);const selected=await folder(w,'Destination proof'),other=await folder(w,'Other destination');
  const body={name:'Selected preparation',document:empty,parentId:selected.ref.id},key={'idempotency-key':'selected-preparation'};
  const made=await w.call('POST','/v1/visual-preparations',body,'ana',key);assert.equal(made.statusCode,201,made.body);
  const recipe=made.json(),id=recipe.id;assert.ok(isValid('VisualPrepRecipe',recipe));assert.equal(recipe.folder.id,selected.ref.id);assert.match(recipe.location,/\/Destination proof$/);
  const replay=await w.call('POST','/v1/visual-preparations',body,'ana',key);assert.equal(replay.statusCode,201,replay.body);assert.equal(replay.json().id,id);
  assert.equal((await w.call('POST','/v1/visual-preparations',{...body,parentId:other.ref.id},'ana',key)).statusCode,409);
  const page=await w.call('GET',`/v1/folders/${selected.ref.id}/items`);assert.equal(page.statusCode,200,page.body);assert.ok(isValid('FolderPage',page.json()));
  assert.equal(page.json().items.filter((v:{ref:{id:string}})=>v.ref.id===id).length,1);assert.equal(page.json().items[0].pipelineKind,'visual_preparation');
  const asset=await w.call('GET',`/v1/assets/${id}`);assert.equal(asset.json().pipelineKind,'visual_preparation');assert.equal(asset.json().parent.id,selected.ref.id);
  assert.ok(!(await w.call('GET',`/v1/folders/${w.home}/items`)).json().items.some((v:{ref:{id:string}})=>v.ref.id===id));
  const implicit=await w.call('POST','/v1/visual-preparations',{name:'Home preparation',document:empty});assert.equal(implicit.statusCode,201,implicit.body);assert.equal(implicit.json().folder.id,w.home);
  const invalidMove=await w.call('PUT',`/v1/visual-preparations/${id}`,{...body,parentId:other.ref.id},'ana',{'if-match':`"${recipe.revision}"`});assert.equal(invalidMove.statusCode,400);
  assert.equal((await w.call('GET',`/v1/visual-preparations/${id}`)).json().folder.id,selected.ref.id);
  // The idempotent response rereads current metadata, without ancient path after an authorized rename.
  assert.equal((await w.call('PATCH',`/v1/assets/${selected.ref.id}`,{name:'Renamed destination'},'ana',{'if-match':`"${selected.revision}"`})).statusCode,200);
  const current=await w.call('POST','/v1/visual-preparations',body,'ana',key);assert.equal(current.statusCode,201,current.body);assert.match(current.json().location,/\/Renamed destination$/);
  assert.equal((await w.call('POST','/v1/files',{name:'Blocked name',parentId:selected.ref.id,content:'Keep this file'})).statusCode,201);
  const collision=await w.call('PUT',`/v1/visual-preparations/${id}`,{name:'Blocked name',document:empty},'ana',{'if-match':`"${recipe.revision}"`});assert.equal(collision.statusCode,409,collision.body);
  const unchanged=await w.call('GET',`/v1/visual-preparations/${id}`);assert.equal(unchanged.json().name,body.name);assert.equal(unchanged.json().revision,recipe.revision);
  const renamed=await w.call('PUT',`/v1/visual-preparations/${id}`,{name:'Renamed preparation',document:empty},'ana',{'if-match':`"${recipe.revision}"`});assert.equal(renamed.statusCode,200,renamed.body);assert.equal(renamed.json().folder.id,selected.ref.id);
  // Reading the recipe does not reveal the path of a folder that one cannot read.
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-recipe-reader',subject:{kind:'human',id:'bob'},resource:{kind:'pipeline',id},operations:['read']}));
  const reader=await w.call('GET',`/v1/visual-preparations/${id}`,undefined,'bob');assert.equal(reader.statusCode,200,reader.body);
  assert.equal(reader.json().folder,null);assert.equal(reader.json().location,null);assert.ok(!reader.body.includes('Renamed destination'));
  // Revoking the writing of the folder does not invalidate the receipt: replay requires only the current reading of the recipe.
  await w.app.withTenant(A,async s=>{const ancestors=(await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role IN ('root','users')",[A,WS])).rows.map(r=>r.asset_id);for(const folderId of [...ancestors,w.home,selected.ref.id])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-bob-'+folderId,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:folderId},operations:folderId===selected.ref.id?['read','write']:['read']});});
  const bobBody={name:'Bob preparation',document:empty,parentId:selected.ref.id},bobKey={'idempotency-key':'bob-destination'};
  const bobMade=await w.call('POST','/v1/visual-preparations',bobBody,'bob',bobKey);assert.equal(bobMade.statusCode,201,bobMade.body);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-bob-'+selected.ref.id,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:selected.ref.id},operations:['read','write'],expiresAt:new Date(0)}));
  const bobReplay=await w.call('POST','/v1/visual-preparations',bobBody,'bob',bobKey);assert.equal(bobReplay.statusCode,201,bobReplay.body);assert.equal(bobReplay.json().id,bobMade.json().id);assert.equal(bobReplay.json().folder.id,selected.ref.id);assert.match(bobReplay.json().location,/\/Renamed destination$/);
  assert.equal((await w.call('POST','/v1/visual-preparations',{...bobBody,name:'Refused new preparation'},'bob')).statusCode,404);

 }finally{await w.close();}
});

test('VDP: unwritten, deleted, wrong type and nonexistent scopes rejected without orphans',async()=>{
 const w=await dat100World();try{
  await setup(w);const readOnly=await folder(w,'Read only destination'),removed=await folder(w,'Removed destination');
  const beforeVersions=(await w.db.admin.query('SELECT count(*)::int AS count FROM fundacao.versions WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0].count;
  await w.app.withTenant(A,async s=>{for(const id of [w.home,readOnly.ref.id])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-read-'+id,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id},operations:['read']});});
  assert.equal((await w.call('GET',`/v1/assets/${readOnly.ref.id}`,undefined,'bob')).statusCode,200);
  assert.equal((await w.call('DELETE',`/v1/folders/${removed.ref.id}`,undefined,'ana',{'if-match':`"${removed.revision}"`})).statusCode,204);
  const foreignWorkspace=(await w.call('GET','/v1/workspace',undefined,'ana',{},A,'ws-2')).json().home.ref.id;
  const foreignTenant=(await w.call('GET','/v1/workspace',undefined,'ana',{},B,WS)).json().home.ref.id;
  const file=await w.call('POST','/v1/files',{name:'Not a folder',parentId:w.home,content:'test'});assert.equal(file.statusCode,201,file.body);
  for(const [parentId,who] of [[readOnly.ref.id,'bob'],[removed.ref.id,'ana'],[file.json().ref.id,'ana'],[foreignWorkspace,'ana'],[foreignTenant,'ana'],['missing-destination','ana']]){
   const r=await w.call('POST','/v1/visual-preparations',{name:'Must not exist',document:empty,parentId},who);assert.equal(r.statusCode,404,r.body);
  }
  // Collision discovered in the move, after creating ativo/politic: the transaction needs to undo everything.
  assert.equal((await w.call('POST','/v1/files',{name:'Must not exist',parentId:readOnly.ref.id,content:'Keep this file'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/visual-preparations',{name:'Must not exist',document:empty,parentId:readOnly.ref.id})).statusCode,409);
  const rows=await w.db.admin.query('SELECT count(*)::int AS count FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3',[A,WS,'pipeline']);assert.equal(rows.rows[0].count,0);
  assert.equal((await w.db.admin.query('SELECT count(*)::int AS count FROM transformacao.visual_preparations WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0].count,0);
  assert.equal((await w.db.admin.query("SELECT count(*)::int AS count FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id LIKE 'vp-owner-%'",[A,WS])).rows[0].count,0);
  assert.equal((await w.db.admin.query('SELECT count(*)::int AS count FROM fundacao.versions WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0].count,beforeVersions);
 }finally{await w.close();}
});

// Service has no human Home: creation and import require explicit and authorized destination.
test('VDP: service uses explicit folder without creating Home or human politics',async()=>{
 const w=await dat100World();try{
  const selected=await folder(w,'Service destination'),subjectId='svc-vdp';
  const identity=identityOf(A,subjectId,{workspaceId:WS,kind:'service',groups:[]}),ctx={requestId:'service-destination'};
  const service=createVisualPrepService({catalog:w.catalog,policy:w.policy,runs:createRunsService({policy:w.policy})});
  await w.app.withTenant(A,async s=>{
   await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-service-create',subject:{kind:'service',id:subjectId},resource:{kind:'pipeline',id:WS},operations:['create']});
   const ancestors=(await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role IN ('root','users')",[A,WS])).rows.map(r=>r.asset_id);
   for(const folderId of [...ancestors,w.home,selected.ref.id])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'destination-service-'+folderId,subject:{kind:'service',id:subjectId},resource:{kind:'folder',id:folderId},operations:folderId===selected.ref.id?['read','write']:['read']});
  });
  const body={name:'Service preparation',document:empty},importBody={fileName:'Service.designer.ipynb',content:JSON.stringify({nbformat:4,nbformat_minor:0,metadata:{datacube:{format:'datacube.visual-data-prep',version:1,...body}},cells:[]})};
  for(const command of [()=>w.app.withTenant(A,s=>service.put(s,identity,null,body,null,'service-no-parent',ctx)),()=>w.app.withTenant(A,s=>service.importFile(s,identity,importBody,'service-import-no-parent',ctx))])await assert.rejects(command,{status:400,code:'invalid_schema'});
  const made=await w.app.withTenant(A,s=>service.put(s,identity,null,{...body,parentId:selected.ref.id},null,'service-parent',ctx));assert.equal(made.folder?.id,selected.ref.id);
  const imported=await w.app.withTenant(A,s=>service.importFile(s,identity,{...importBody,parentId:selected.ref.id},'service-import-parent',ctx));assert.equal(imported.folder?.id,selected.ref.id);assert.equal(imported.name,'Service preparation (1)');
  assert.equal((await w.db.admin.query("SELECT count(*)::int AS count FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role='home' AND home_subject_id=$3",[A,WS,subjectId])).rows[0].count,0);
  assert.equal((await w.db.admin.query("SELECT count(*)::int AS count FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='human' AND subject_id=$3",[A,WS,subjectId])).rows[0].count,0);
 }finally{await w.close();}
});

test('VDP: New receipts distinguish create and import; legacy receipt relays without duplicate',async()=>{
 const w=await dat100World();try{
  await setup(w);
  const request={name:'Receipt preparation',document:empty},file={fileName:'Receipt.designer.ipynb',content:JSON.stringify({nbformat:4,metadata:{datacube:{format:'datacube.visual-data-prep',version:1,...request}},cells:[]})};
  const key={'idempotency-key':'receipt-create-first'};
  const direct=await w.call('POST','/v1/visual-preparations',request,'ana',key);assert.equal(direct.statusCode,201,direct.body);
  assert.equal((await w.call('POST','/v1/visual-preparations:import',file,'ana',key)).statusCode,409);
  const importKey={'idempotency-key':'receipt-import-first'},imported=await w.call('POST','/v1/visual-preparations:import',file,'ana',importKey);assert.equal(imported.statusCode,201,imported.body);assert.equal(imported.json().name,'Receipt preparation (1)');
  assert.equal((await w.call('POST','/v1/visual-preparations',request,'ana',importKey)).statusCode,409);
  // Previous persistent format: no mode/parentId, with full DTO on receipt.
  await w.db.admin.query("UPDATE fundacao.idempotency SET receipt=$1 WHERE tenant_id=$2 AND subject_id='ana' AND operation='visual-prep.save' AND key=$3",[JSON.stringify({result:direct.json()}),A,key['idempotency-key']]);
  const legacy=await w.call('POST','/v1/visual-preparations',request,'ana',key);assert.equal(legacy.statusCode,201,legacy.body);assert.equal(legacy.json().id,direct.json().id);
  const legacyImport=await w.call('POST','/v1/visual-preparations:import',file,'ana',key);assert.equal(legacyImport.statusCode,201,legacyImport.body);assert.equal(legacyImport.json().id,direct.json().id);
  const page=await w.call('GET',`/v1/folders/${w.home}/items`);assert.equal(page.json().items.filter((v:{ref:{kind:string}})=>v.ref.kind==='pipeline').length,2);
 }finally{await w.close();}
});
