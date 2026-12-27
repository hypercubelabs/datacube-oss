import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';
import { loadMigrations } from '@datacube/db';
test('computer migration recovers authorship only of audit and preserves desconhecido/RLS', async (t) => {
    const db = await createTestDb({ migrate: false });
    t.after(() => db.drop());
    const migrations = loadMigrations(), upgrade = migrations.find(m => m.name === 'fundacao/0015_compute_management.sql')!;
    const client = await db.admin.connect();
    try {
        // Only migrations prior to upgrade: the later ones (e.g.: deleted_at, compute on demand) depend on the columns it creates.
        const index = migrations.indexOf(upgrade);
        for (const m of migrations.slice(0, index)) {
            await client.query('BEGIN');
            await client.query(m.sql);
            await client.query('COMMIT');
        }
        for (const tenant of ['old-a', 'old-b']) {
            await client.query("INSERT INTO fundacao.engines(tenant_id,workspace_id,engine_id,capabilities) VALUES($1,'ws','engine','{}')", [tenant]);
            await client.query("INSERT INTO fundacao.compute_pools(tenant_id,workspace_id,pool_id,engine_id,state,max_concurrent_runs,max_queued_runs,budget) VALUES($1,'ws','old','engine','ready',1,1,'{}')", [tenant]);
        }
        await client.query("INSERT INTO fundacao.memberships(tenant_id,workspace_id,subject_id,subject_kind) VALUES('old-a','ws','creator','human')");
        await client.query("INSERT INTO fundacao.audit(tenant_id,workspace_id,subject_id,operation,resource_kind,resource_id,decision,policy_version,request_id,payload_digest) VALUES('old-a','ws','creator','compute_pool.register','compute_pool','old','allowed','none','old-create',$1)", ['sha256:' + 'a'.repeat(64)]);
        await client.query('BEGIN');
        await client.query(upgrade.sql);
        await client.query('COMMIT');
        const rows = (await client.query('SELECT tenant_id,created_by,created_by_kind FROM fundacao.compute_pools ORDER BY tenant_id')).rows;
        assert.deepEqual(rows, [{ tenant_id: 'old-a', created_by: 'creator', created_by_kind: 'human' }, { tenant_id: 'old-b', created_by: null, created_by_kind: null }]);
        const policies = (await client.query("SELECT tenant_id,operations FROM fundacao.policies WHERE resource_kind='compute_pool'")).rows;
        assert.deepEqual(policies, [{ tenant_id: 'old-a', operations: ['read'] }]);
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE datacube_app');
        await client.query("SELECT set_config('app.tenant_id','old-a',true)");
        assert.equal((await client.query('SELECT * FROM fundacao.compute_pools')).rows.length, 1);
        assert.equal((await client.query("SELECT * FROM fundacao.compute_pools WHERE tenant_id='old-b'")).rows.length, 0);
        await client.query('ROLLBACK');
        const rls = (await client.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='fundacao.compute_pools'::regclass")).rows[0];
        assert.deepEqual(rls, { relrowsecurity: true, relforcerowsecurity: true });
        // The rest of the chain applies over the old pools, like a real upgrade.
        for (const m of migrations.slice(index + 1)) {
            await client.query('BEGIN');
            await client.query(m.sql);
            await client.query('COMMIT');
        }
        assert.deepEqual((await client.query('SELECT tenant_id,created_by,created_by_kind FROM fundacao.compute_pools ORDER BY tenant_id')).rows, rows);
    }
    finally {
        client.release();
    }
});
