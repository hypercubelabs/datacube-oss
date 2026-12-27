import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defaultMigrationsDir, migrate } from '../../src/index.ts';
import { createTestDb, removeMigrationsFrom } from './helpers.ts';

test('DAT-321: Upgrade preserves Run legacy without assigning authorization to the last editor', async () => {
  const db = await createTestDb({ migrate: false });
  const dir = mkdtempSync(join(tmpdir(), 'dc-dat321-upgrade-'));
  try {
    cpSync(defaultMigrationsDir, dir, { recursive: true });
    const pending = removeMigrationsFrom(dir, ['alerts/0011_alerta_run_as_autor.sql']);
    await migrate(db.adminUrl, { dir });
    await db.admin.query(`
      INSERT INTO acoes.automations (tenant_id, workspace_id, automation_id, kind, owner_subject_id, owner_kind, owner_purpose, spec, state, next_at, created_at, updated_at, run_as_subject_id, run_as_kind)
      VALUES ('tenant-a','ws','alert-a','alert','owner-a','human','alerts','{}','enabled',now(),now(),now(),'runner-a','human'),
             ('tenant-a','ws','alert-b','alert','owner-a','human','alerts','{}','enabled',now(),now(),now(),NULL,NULL)
    `);
    await db.admin.query(`
      INSERT INTO acoes.alert_versions (tenant_id, workspace_id, automation_id, version_no, spec, run_as_subject_id, saved_by, saved_at)
      VALUES ('tenant-a','ws','alert-a',1,'{}','runner-a','editor-a',now())
    `);

    assert.deepEqual((await migrate(db.adminUrl)).applied, pending);
    const { rows } = await db.admin.query('SELECT automation_id, run_as_subject_id, run_as_author FROM acoes.automations ORDER BY automation_id');
    assert.deepEqual(rows, [
      { automation_id: 'alert-a', run_as_subject_id: 'runner-a', run_as_author: null },
      { automation_id: 'alert-b', run_as_subject_id: null, run_as_author: null },
    ]);
  } finally {
    await db.drop();
    rmSync(dir, { recursive: true, force: true });
  }
});
