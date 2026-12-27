import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {rebuildSearchWorkspace} from '../../src/search-rebuild.ts';
import {dat100World,A,B,WS} from './dat100-world.ts';

test('Migration Project: real folder, private sources, persistent analysis, competition and restoration',async()=>{
 const w=await dat100World();
 try{
  const root='/v1/migration-projects';
  const workspace=await w.call('GET','/v1/workspace');
  assert.equal(workspace.statusCode,200,workspace.body);
  const parentId=workspace.json().home.ref.id;
  const config={parentId,name:'Reescrever pedidos',sourceDialect:'T-SQL',targetFramework:'Notebooks'};
  assert.equal((await w.call('GET',root+'?parentId='+parentId,undefined,null)).statusCode,401);
  assert.equal((await w.call('POST',root,{...config,parentId:'missing-folder'})).statusCode,404);
  const made=await w.call('POST',root,config);
  assert.equal(made.statusCode,201,made.body);assert.ok(isValid('SqlMigrationProject',made.json()));
  const id=made.json().id;
  const path=root+'/'+id;
  const kind='migration-project';
  const resource={tenantId:A,workspaceId:WS,kind,id,version:'current'};
  const search=async(q:string,who='ana')=>{
   const response=await w.call('GET','/v1/search?types='+kind+'&q='+encodeURIComponent(q),undefined,who);
   assert.equal(response.statusCode,200,response.body);
   return response.json().items;
  };
  assert.deepEqual((await search('Reescrever')).map((item:{resource:{id:string}})=>item.resource.id),[id]);
  assert.deepEqual(await search('Reescrever','bob'),[]);
  const viewed=await w.call('POST','/v1/recents',{resource});
  assert.equal(viewed.statusCode,201,viewed.body);
  assert.equal(viewed.json().kind,kind);
  assert.equal((await w.call('POST','/v1/recents',{resource},'bob')).statusCode,404);
  const recents=async()=>(await w.call('GET','/v1/recents?kind='+kind)).json().items;
  assert.equal((await recents())[0].name,config.name);
  const headers={'if-match':'"1"'};
  const sql='SELECT TOP 5 id FROM dbo.orders';
  const source=await w.call('POST',path+'/sources',{name:'orders.sql',sql},'ana',headers);
  assert.equal(source.statusCode,201,source.body);assert.ok(isValid('SqlMigrationSource',source.json()));
  const sourceId=source.json().id;
  assert.equal((await w.call('POST',path+'/sources',{name:'duplicate.sql',sql},'ana',{'if-match':'"2"'})).statusCode,409);
  assert.equal((await w.call('POST',path+'/sources',{name:'outside.py',sql},'ana',headers)).statusCode,400);
  const submitted=await w.call('POST',path+'/analyses',{sourceId,convert:true},'ana',headers);
  assert.equal(submitted.statusCode,202,submitted.body);assert.ok(isValid('SqlMigrationReport',submitted.json()));
  const reportPath=path+'/analyses/'+submitted.json().id;
  assert.equal(submitted.headers.location,reportPath);
  const report=await w.call('GET',reportPath);
  assert.equal(report.statusCode,200,report.body);assert.ok(isValid('SqlMigrationReport',report.json()));
  assert.equal(report.json().state,'queued');assert.equal(report.json().result,null);
  const detail=await w.call('GET',path);
  assert.equal(detail.statusCode,200,detail.body);assert.ok(isValid('SqlMigrationProjectDetail',detail.json()));assert.ok(!detail.body.includes(sql));
  for(const [user,tenant,ws] of [['bob',A,WS],['ana',B,WS],['ana',A,'ws-2']] as const){
   for(const url of [path,reportPath])assert.equal((await w.call('GET',url,undefined,user,{},tenant,ws)).statusCode,404);
  }
  const changed=await w.call('PUT',path,{...config,name:'Pedidos'},'ana',headers);
  assert.equal(changed.statusCode,200,changed.body);assert.equal(changed.headers.etag,'"2"');
  assert.equal((await w.call('PUT',path,config,'ana',headers)).statusCode,409);
  assert.deepEqual(await search('Reescrever'),[]);
  assert.equal((await recents())[0].name,'Pedidos');
  const trash=await w.call('POST',path+'/trash',{},'ana',{'if-match':'"2"'});
  assert.equal(trash.statusCode,200,trash.body);
  assert.deepEqual(await search('Pedidos'),[]);
  assert.deepEqual(await recents(),[]);
  assert.equal((await w.call('GET',reportPath)).statusCode,404);
  assert.equal((await w.call('GET',path+'?trash=true')).statusCode,200);
  const restored=await w.call('POST',path+'/restore',{},'ana',{'if-match':'"3"'});
  assert.equal(restored.statusCode,200,restored.body);assert.equal(restored.json().deletedAt,null);
  await w.app.withTenant(A,async s=>{
   await s.query("DELETE FROM fundacao.search_index WHERE tenant_id=$1 AND resource_kind=$2",[A,kind]);
   assert.equal((await rebuildSearchWorkspace(s,WS,w.catalog)).migrationProjects,1);
  });
  assert.equal((await search('Pedidos'))[0].resource.id,id);
  assert.equal((await recents())[0].resource.id,id);
 }finally{await w.close();}
});
