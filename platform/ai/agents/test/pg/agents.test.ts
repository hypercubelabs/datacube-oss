import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '@datacube/db/pg-helpers';

test('migration creates private canonical storage and RLS force', async () => {
  const db=await createTestDb();
  try {
    const tables=await db.admin.query<{relname:string;relforcerowsecurity:boolean}>('SELECT relname,relforcerowsecurity FROM pg_class WHERE relname IN (\'genie_agents\',\'genie_conversations\') ORDER BY relname');
    assert.deepEqual(tables.rows,[{relname:'genie_agents',relforcerowsecurity:true},{relname:'genie_conversations',relforcerowsecurity:true}]);
  } finally { await db.drop(); }
});
