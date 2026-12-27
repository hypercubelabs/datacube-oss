import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultMigrationsDir, migrate } from '../../src/index.ts';
import { createTestDb } from './helpers.ts';

test('S1 upgrade: aliases and previous documents prevail over the old projection',async()=>{
  const db=await createTestDb({migrate:false}),dir=mkdtempSync(join(tmpdir(),'dc-dat101-tags-'));
  try {
    cpSync(defaultMigrationsDir,dir,{recursive:true});
    for(const name of ['fundacao/0044_tag_projections.sql','dados/0024_tag_projections.sql','jobs/0004_tag_projections.sql'])rmSync(join(dir,name));
    await migrate(db.adminUrl,{dir});
    await db.admin.query(`INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,owner_subject_id,classification,tags)
      VALUES('upgrade','ws','dashboard','app','Painel','ana','internal',ARRAY['old'])`);
    for(const [kind,id,tags] of [['dashboard','dashboard',[{key:'new',value:'kept'}]],['compute','pool',[{key:'cost',value:'42'}]]])await db.admin.query(`INSERT INTO fundacao.object_metadata(tenant_id,workspace_id,resource_kind,resource_id,section,value,revision,updated_by)
      VALUES('upgrade','ws',$1,$2,'tags',$3,2,'ana')`,[kind,id,{tags}]);
    await migrate(db.adminUrl);
    const rows=(await db.admin.query("SELECT resource_kind,resource_id,value FROM fundacao.object_metadata WHERE tenant_id='upgrade' ORDER BY resource_kind")).rows;
    assert.deepEqual(rows.map(r=>[r.resource_kind,r.resource_id,r.value.tags]),[['app','dashboard',[{key:'new',value:'kept'}]],['compute_pool','pool',[{key:'cost',value:'42'}]]]);
    assert.deepEqual((await db.admin.query("SELECT tags FROM fundacao.assets WHERE tenant_id='upgrade'")).rows[0].tags,['new']);
    assert.deepEqual((await migrate(db.adminUrl)).applied,[]);
  } finally {
    await db.drop();
    // Only the temporary folder created by this test; junctions never enter it.
    assert.ok(resolve(dir).startsWith(resolve(tmpdir())));rmSync(dir,{recursive:true,force:true});
  }
});
