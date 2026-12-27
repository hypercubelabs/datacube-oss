import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dat100World, A, WS } from './dat100-world.ts';
import type { Dat100World } from './dat100-world.ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
let w: Dat100World;
before(async () => { w = await dat100World(); });
after(async () => w?.close());
test('volume, pipeline and file: Recents/favoritos and refusal without reading', async () => {
  const file = await w.call('POST','/v1/files',{name:'Atividade.md',parentId:w.home,content:'# Texto'});
  assert.equal(file.statusCode,201,file.body);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'ana-pipelines',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'pipeline'},operations:['read','write','create']}));
  const pipeline = await w.call('POST','/v1/assets',{name:'Pipeline recente',kind:'pipeline',parent:{tenantId:A,workspaceId:WS,kind:'folder',id:w.home,version:'current'},classification:'internal'});
  assert.equal(pipeline.statusCode,201,pipeline.body);
  // Owners' content fixes; activity calls and authorization are real.
  await w.db.admin.query(`INSERT INTO transformacao.pipelines(tenant_id,workspace_id,pipeline_id,version_no,revision,state,definition,definition_digest,created_by) VALUES($1,$2,$3,1,1,'draft','{}',$4,'ana')`,[A,WS,pipeline.json().ref.id,'sha256:'+'a'.repeat(64)]);
  assert.equal((await w.call('POST','/v1/catalogs',{name:'workspace'})).statusCode,201);
  assert.equal((await w.call('POST','/v1/catalogs/workspace/schemas',{name:'default'})).statusCode,201);
  await w.db.admin.query(`INSERT INTO dados.volumes(tenant_id,workspace_id,volume_id,catalog_name,schema_name,name,owner_subject_id,owner_kind) VALUES($1,$2,'v-dat100','workspace','default','volume_recente','ana','human')`,[A,WS]);
  await w.app.withTenant(A,s=>publishPolicy(s,adminContext(A,WS),{policyId:'ana-volume',workspaceId:WS,subject:{kind:'human',id:'ana'},resource:{kind:'volume',id:'v-dat100'},operations:['read']}));
  for (const [kind,id] of [['file',file.json().ref.id],['pipeline',pipeline.json().ref.id],['volume','v-dat100']]) {
    const resource={tenantId:A,workspaceId:WS,kind,id,version:'current'};
    const opened=await w.call('POST','/v1/recents',{resource}); assert.equal(opened.statusCode,201,opened.body);
    assert.equal((await w.call('PUT',`/v1/favorites/${kind}/${id}`)).statusCode,200);
    assert.equal((await w.call('GET',`/v1/recents?kind=${kind}`)).json().items[0].resource.id,id);
    assert.equal((await w.call('GET',`/v1/favorites?kind=${kind}`)).json().items[0].resource.id,id);
    assert.equal((await w.call('POST','/v1/recents',{resource},'bob')).statusCode,404);
  }
});
