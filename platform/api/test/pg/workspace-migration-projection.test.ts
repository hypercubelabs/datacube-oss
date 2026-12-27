// Public procurement and isolation of private project in the list composed of three owners.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isValid} from '@datacube/contracts-ts';
import {publishPolicy} from '@datacube/policy';
import {adminContext} from '@datacube/runs/testing';
import {identityOf} from '../../../runs/test/pg/world.ts';
import {migrationFolderEntriesAfter} from '../../src/migration/projection.ts';
import {dat100World,A,WS} from './dat100-world.ts';

test('Workspace: Private Migration Projects, three sources with the same ID, cursor, move and canonical Trash',async()=>{
 const w=await dat100World();try{
  const folder=async(name:string)=>{const r=await w.call('POST','/v1/folders',{name,parent:{tenantId:A,workspaceId:WS,kind:'folder',id:w.home,version:'current'}});assert.equal(r.statusCode,201,r.body);return r.json();};
  const selected=await folder('Migration destination'),other=await folder('Moved destination');
  const file=await w.call('POST','/v1/files',{name:'Same item',parentId:selected.ref.id,content:'Keep this file'});assert.equal(file.statusCode,201,file.body);const same=file.json().ref.id;
  const exp=await w.call('POST','/v1/tracking/experiments',{name:'Same item',parentId:selected.ref.id});assert.equal(exp.statusCode,201,exp.body);
  const before=(await w.db.admin.query('SELECT count(*)::int AS count FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0].count;
  const config={name:'Same item',parentId:selected.ref.id,sourceDialect:'T-SQL',targetFramework:'SQL'};
  const made=await w.call('POST','/v1/migration-projects',config);assert.equal(made.statusCode,201,made.body);
  await w.app.withTenant(A,async s=>{
   const ancestors=(await s.query<{asset_id:string}>("SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_role IN ('root','users')",[A,WS])).rows.map(r=>r.asset_id);
   for(const folderId of [...ancestors,w.home,selected.ref.id])await publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:'migration-bob-'+folderId,subject:{kind:'human',id:'bob'},resource:{kind:'folder',id:folderId},operations:folderId===selected.ref.id?['read','write']:['read']});
  });
  const bob=await w.call('POST','/v1/migration-projects',{...config,name:'A hidden private project'},'bob');assert.equal(bob.statusCode,201,bob.body);
  assert.equal((await w.db.admin.query('SELECT count(*)::int AS count FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2',[A,WS])).rows[0].count,before);
  // PKs of different owners: deliberate collision in the own database without fontes/analises dependent.
  await w.db.admin.query('UPDATE tess.experiments SET experiment_id=$1 WHERE tenant_id=$2 AND workspace_id=$3 AND experiment_id=$4',[same,A,WS,exp.json().ref.id]);
  await w.db.admin.query('UPDATE dados.migrations SET migration_id=$1 WHERE tenant_id=$2 AND workspace_id=$3 AND migration_id=$4',[same,A,WS,made.json().id]);
  const path=`/v1/folders/${selected.ref.id}/items?limit=1`,rows:{name:string;kind:string;ref:{id:string}}[]=[];let cursor:string|null=null;
  for(let n=0;n<5;n++){const r=await w.call('GET',path+(cursor?'&cursor='+encodeURIComponent(cursor):''));assert.equal(r.statusCode,200,r.body);assert.ok(isValid('FolderPage',r.json()));rows.push(...r.json().items);cursor=r.json().nextCursor;if(!cursor)break;}
  assert.equal(cursor,null);assert.deepEqual(rows.map(r=>[r.name,r.kind,r.ref.id]),[['Same item','file',same],['Same item','ml-experiment',same],['Same item','migration-project',same]]);
  const bobPage=await w.call('GET',`/v1/folders/${selected.ref.id}/items`,undefined,'bob');assert.equal(bobPage.statusCode,200,bobPage.body);assert.deepEqual(bobPage.json().items.filter((r:{kind:string})=>r.kind==='migration-project').map((r:{ref:{id:string}})=>r.ref.id),[bob.json().id]);
  const delegated=identityOf(A,'ana',{workspaceId:WS,groups:[],delegate:'bob'});assert.deepEqual(await w.app.withTenant(A,s=>migrationFolderEntriesAfter(w.catalog,s,delegated,selected.ref.id,{limit:5},{requestId:'delegated-projection'})),[]);
  assert.equal((await w.call('GET',`/v1/migration-projects/${same}`,undefined,'bob')).statusCode,404);
  const moved=await w.call('PUT',`/v1/migration-projects/${same}`,{...config,parentId:other.ref.id},'ana',{'if-match':'"1"'});assert.equal(moved.statusCode,200,moved.body);
  assert.ok(!(await w.call('GET',`/v1/folders/${selected.ref.id}/items`)).json().items.some((r:{kind:string})=>r.kind==='migration-project'));
  const movedPage=(await w.call('GET',`/v1/folders/${other.ref.id}/items`)).json();assert.equal(movedPage.items[0].kind,'migration-project');assert.ok(movedPage.items[0].path.endsWith('/Moved destination/Same item'));
  assert.equal((await w.call('GET',`/v1/assets/${same}`)).json().parent.id,selected.ref.id);assert.equal((await w.call('GET',`/v1/tracking/experiments/${same}`)).json().home.id,selected.ref.id);
  assert.equal((await w.call('POST',`/v1/migration-projects/${same}/trash`,{},'ana',{'if-match':'"2"'})).statusCode,200);
  assert.equal((await w.call('GET',`/v1/folders/${other.ref.id}/items`)).json().items.length,0);
  assert.equal((await w.call('POST',`/v1/migration-projects/${same}/restore`,{},'ana',{'if-match':'"3"'})).statusCode,200);
  assert.equal((await w.call('GET',`/v1/folders/${other.ref.id}/items`)).json().items[0].revision,4);
  const policy=(await w.db.admin.query("SELECT policy_id FROM fundacao.effective_policies WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='folder' AND resource_id=$3 AND subject_kind='human' AND subject_id='ana'",[A,WS,w.home])).rows[0];assert.ok(policy);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{workspaceId:WS,policyId:policy.policy_id,subject:{kind:'human',id:'ana'},resource:{kind:'folder',id:w.home},operations:['read','write'],expiresAt:new Date(0)}));
  assert.equal((await w.call('GET',`/v1/folders/${other.ref.id}/items`)).statusCode,404);
 }finally{await w.close();}
});
