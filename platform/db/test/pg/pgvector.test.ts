import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate } from '../../src/index.ts';
import { createTestDb } from './helpers.ts';

test('0044 creates vector and HNSW, repeats without effect and isolates the proof until the owner', async () => {
  const db = await createTestDb();
  try {
    assert.deepEqual((await migrate(db.adminUrl)).applied, []);
    assert.equal((await db.admin.query("SELECT extversion FROM pg_extension WHERE extname='vector'")).rowCount, 1);
    const table = (await db.admin.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid='tess.vector_probes'::regclass")).rows[0];
    assert.deepEqual(table, { relrowsecurity: true, relforcerowsecurity: true });
    await db.admin.query(`INSERT INTO tess.vector_probes VALUES
      ('tenant-a','ws','near','perto','[1,0,0]'),
      ('tenant-a','ws','far','longe','[9,0,0]'),
      ('tenant-b','ws','foreign','outro tenant','[0,0,0]')`);
    // With three lines the planner prefers scanning; this query proves the path HNSW.
    await db.admin.query('SET enable_seqscan=off');
    const plan = JSON.stringify((await db.admin.query("EXPLAIN (FORMAT JSON) SELECT probe_id FROM tess.vector_probes ORDER BY embedding OPERATOR(public.<->) '[0,0,0]'::public.vector LIMIT 2")).rows);
    assert.match(plan, /vector_probes_embedding_hnsw/);
    await db.admin.query('RESET enable_seqscan');
    await db.admin.query('BEGIN');
    try {
      await db.admin.query('SET LOCAL ROLE tess_owner');
      assert.equal((await db.admin.query('SELECT * FROM tess.vector_probes')).rowCount, 0);
      await db.admin.query("SELECT set_config('app.tenant_id','tenant-a',true)");
      await db.admin.query('SET LOCAL enable_seqscan=off');
      const query = "SELECT probe_id FROM tess.vector_probes ORDER BY embedding OPERATOR(public.<->) '[0,0,0]'::public.vector LIMIT 2";
      assert.deepEqual((await db.admin.query(query)).rows, [{ probe_id: 'near' }, { probe_id: 'far' }]);
      await assert.rejects(db.admin.query("INSERT INTO tess.vector_probes VALUES ('tenant-b','ws','forbidden','recusado','[0,0,0]')"), { code: '42501' });
    } finally { await db.admin.query('ROLLBACK'); }
    assert.equal((await db.admin.query("SELECT has_table_privilege('datacube_app','tess.vector_probes','SELECT') AS allowed")).rows[0].allowed, false);
  } finally { await db.drop(); }
});
