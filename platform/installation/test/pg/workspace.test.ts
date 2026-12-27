import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestDb } from '@datacube/db/pg-helpers';
import { bootstrap } from '../../src/bootstrap.ts';

test('Bootstrap Workspace: Home of existing admin, preserved old queries, audit and repeat without effects', async () => {
  const db = await createTestDb({migrate:false}), password = randomBytes(18).toString('hex');
  try {
    await bootstrap(db.adminUrl,password);
    await db.admin.query("INSERT INTO fundacao.memberships (tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES ('installation','default','admin-1','human','{admin}')");
    await db.admin.query("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ('installation','admin@example.invalid','user-1','admin-1',false,false)");
    await db.admin.query(`INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by)
      VALUES ('installation','default','minha-query',1,'SELECT 1','duckdb','{}','[{}]','published',$1,'admin-1'),
             ('installation','default','sem-pasta',1,'SELECT 3','duckdb','{}','[{}]','published',$1,'admin-1'),
             ('installation','default','alheia',1,'SELECT 2','duckdb','{}','[{}]','published',$1,'outro-dono')`, [`sha256:${'a'.repeat(64)}`]);
    await db.admin.query("INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,name,owner_subject_id,classification) VALUES ('installation','default','sem-pasta','query','Nome preservado','admin-1','internal')");
    const before = (await db.admin.query('SELECT * FROM transformacao.queries ORDER BY query_id')).rows;
    const result = await bootstrap(db.adminUrl,password);
    assert.equal(result.workspace.homesCreated.length,1);
    assert.deepEqual(result.workspace.queryFilesCreated,['minha-query','sem-pasta']);
    const home = result.workspace.homesCreated[0];
    // Shared: The user group manages by default (published rule once) and the active person joins the group.
    assert.equal(result.workspace.sharedDefaultsPublished,true); assert.deepEqual(result.workspace.usersGroupAdded,['admin-1']);
    assert.deepEqual((await db.admin.query("SELECT groups FROM fundacao.memberships WHERE subject_id='admin-1'")).rows[0].groups,['admin','users']);
    assert.deepEqual((await db.admin.query("SELECT subject_kind,subject_id,resource_kind,operations FROM fundacao.effective_policies WHERE policy_id='workspace-shared-users'")).rows.map((r: any)=>[r.subject_kind,r.subject_id,r.resource_kind,[...r.operations].sort()]),[['group','users','folder',['delete','execute','grant','publish','read','write']]]);
    assert.deepEqual((await db.admin.query("SELECT parent_id,owner_subject_id FROM fundacao.assets WHERE asset_id='minha-query'")).rows,[{parent_id:home,owner_subject_id:'admin-1'}]);
    assert.deepEqual((await db.admin.query("SELECT parent_id,name FROM fundacao.assets WHERE asset_id='sem-pasta'")).rows,[{parent_id:home,name:'Nome preservado'}]);
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id='alheia'")).rows[0].n,0);
    const audits = (await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation IN ('catalog.workspace.bootstrap','catalog.query.file','policy.publish')")).rows[0].n;
    assert.deepEqual((await bootstrap(db.adminUrl,password)).workspace,{homesCreated:[],queryFilesCreated:[],sampleFilesRetired:[],dashboardFilesMoved:[],trashPurged:[],sharedDefaultsPublished:false,usersGroupAdded:[]});
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation IN ('catalog.workspace.bootstrap','catalog.query.file','policy.publish')")).rows[0].n,audits);
    assert.deepEqual((await db.admin.query('SELECT * FROM transformacao.queries ORDER BY query_id')).rows,before);
  } finally { await db.drop(); }
});

test('Bootstrap Workspace: internal sample query exits the tree (tombstone file), query and run stay, and repeat does nothing', async () => {
  const db = await createTestDb({migrate:false}), password = randomBytes(18).toString('hex');
  try {
    await bootstrap(db.adminUrl,password);
    await db.admin.query("INSERT INTO fundacao.memberships (tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES ('installation','default','admin-1','human','{admin}')");
    await db.admin.query("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ('installation','admin@example.invalid','user-1','admin-1',false,false)");
    await db.admin.query(`INSERT INTO transformacao.queries (tenant_id,workspace_id,query_id,version_no,sql_text,dialect,parameters,datasets,state,artifact_digest,created_by)
      VALUES ('installation','default','sample-ds1-abcd1234',1,'SELECT * FROM x LIMIT 100','duckdb','{}','[{}]','published',$1,'admin-1'),
             ('installation','default','minha-query',1,'SELECT 1','duckdb','{}','[{}]','published',$1,'admin-1')`, [`sha256:${'a'.repeat(64)}`]);
    // Registered as a file by the previous version (the sample became a user consultation at Home).
    await db.admin.query("INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,name,owner_subject_id,classification) VALUES ('installation','default','sample-ds1-abcd1234','query','sample-ds1-abcd1234','admin-1','internal'),('installation','default','minha-query','query','minha-query','admin-1','internal')");
    const first = await bootstrap(db.adminUrl,password);
    assert.deepEqual(first.workspace.sampleFilesRetired,['sample-ds1-abcd1234']);
    assert.equal((await db.admin.query("SELECT deleted_at IS NOT NULL AS gone FROM fundacao.assets WHERE asset_id='sample-ds1-abcd1234'")).rows[0].gone,true);
    assert.equal((await db.admin.query("SELECT deleted_at IS NULL AS live FROM fundacao.assets WHERE asset_id='minha-query'")).rows[0].live,true);
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM transformacao.queries WHERE query_id='sample-ds1-abcd1234'")).rows[0].n,1);
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.deletion_ledger WHERE resource_id='sample-ds1-abcd1234'")).rows[0].n,0);
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='catalog.query.retire'")).rows[0].n,1);
    const again = await bootstrap(db.adminUrl,password);
    assert.deepEqual(again.workspace.sampleFilesRetired,[]);
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='catalog.query.retire'")).rows[0].n,1);
    // Internal query never returns as file in backfill.
    assert.equal((await db.admin.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE asset_id='sample-ds1-abcd1234' AND deleted_at IS NULL")).rows[0].n,0);
  } finally { await db.drop(); }
});

test('Bootstrap Workspace: Existing home wins Drafts and Users wins Groups (dempowerful); Person\'s Drafts folder is adopted, name occupied by something else does not break', async () => {
  const db = await createTestDb({migrate:false}), password = randomBytes(18).toString('hex');
  const q = (sql: string, values: unknown[] = []) => db.admin.query(sql, values);
  try {
    await bootstrap(db.adminUrl,password);
    await q("INSERT INTO fundacao.memberships (tenant_id,workspace_id,subject_id,subject_kind,groups) VALUES ('installation','default','admin-1','human','{admin}')");
    await q("INSERT INTO fundacao.local_accounts (tenant_id,email,user_id,subject_id,pending_admin,provision_pending) VALUES ('installation','admin@example.invalid','user-1','admin-1',false,false)");
    const first = await bootstrap(db.adminUrl,password);
    const home = first.workspace.homesCreated[0]!;
    const roles = async () => (await q("SELECT workspace_role, name, parent_id FROM fundacao.assets WHERE workspace_role IN ('drafts','groups') ORDER BY workspace_role")).rows;
    const users = (await q("SELECT asset_id FROM fundacao.assets WHERE workspace_role='users'")).rows[0].asset_id;
    assert.deepEqual(await roles(), [{ workspace_role: 'drafts', name: 'Drafts', parent_id: home }, { workspace_role: 'groups', name: 'Groups', parent_id: users }]);
    const audits = async () => (await q("SELECT count(*)::int AS n FROM fundacao.audit WHERE operation='catalog.workspace.bootstrap'")).rows[0].n;
    const before = await audits();
    await bootstrap(db.adminUrl,password);
    assert.equal(await audits(), before);
    // Old installation: the person already had a Drafts folder (and there was no system one): it is adopted, with the same id and content.
    await q("DELETE FROM fundacao.assets WHERE workspace_role='drafts'");
    await q("INSERT INTO fundacao.assets (tenant_id,workspace_id,asset_id,kind,parent_id,name,owner_subject_id,classification) VALUES ('installation','default','meu-drafts','folder',$1,'Drafts','admin-1','internal')", [home]);
    await bootstrap(db.adminUrl,password);
    assert.deepEqual((await q("SELECT asset_id, workspace_role FROM fundacao.assets WHERE parent_id=$1 AND name='Drafts'", [home])).rows, [{ asset_id: 'meu-drafts', workspace_role: 'drafts' }]);
    // Name occupied by a query: bootstrap does not fail, does not rename and does not create Drafts.
    await q("UPDATE fundacao.assets SET workspace_role=NULL WHERE asset_id='meu-drafts'");
    await q("UPDATE fundacao.assets SET kind='query' WHERE asset_id='meu-drafts'");
    await bootstrap(db.adminUrl,password);
    assert.deepEqual((await q("SELECT asset_id, kind, workspace_role FROM fundacao.assets WHERE parent_id=$1 AND name='Drafts'", [home])).rows, [{ asset_id: 'meu-drafts', kind: 'query', workspace_role: null }]);
  } finally { await db.drop(); }
});
