import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MigrationLayoutError, checksum, loadMigrations } from '../../src/index.ts';

function layout(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'dc-layout-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

test('migrations of the repository follow the <group>/NNNN_nome.sql pattern and have stable SHA-256', () => {
  const migrations = loadMigrations();
  assert.ok(migrations.length >= 1);
  assert.equal(migrations[0]!.name, 'fundacao/0001_fundacao.sql');
  assert.ok(migrations.some(m => m.name === 'alerts/0001_alerts.sql'));
  for (const m of migrations) {
    assert.match(m.name, /^(fundacao|dados|transformacao|ontologia|acoes|aplicacoes|aplicacoes_dashboards|jobs|alerts|tess|operacao)\/\d{4}[a-z]?_[a-z0-9_]+\.sql$/);
    assert.match(m.checksum, /^[a-f0-9]{64}$/);
  }
});

test('checksum ignores CRLF but detects any other change', () => {
  assert.equal(checksum('a\r\nb\r\n'), checksum('a\nb\n'));
  assert.notEqual(checksum('a\nb\n'), checksum('a\nb \n'));
  assert.equal(checksum(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('orders by group (foundation before data) and by number', () => {
  const dir = layout({ 'dados/0001_a.sql': 'SELECT 1;', 'fundacao/0002_b.sql': 'SELECT 1;', 'fundacao/0001_a.sql': 'SELECT 1;' });
  try {
    assert.deepEqual(loadMigrations(dir).map(m => m.name), ['fundacao/0001_a.sql', 'fundacao/0002_b.sql', 'dados/0001_a.sql']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown group refusal, out-of-default name and repeated number', () => {
  const cases: Array<[Record<string, string>, RegExp]> = [
    [{ 'financeiro/0001_a.sql': 'SELECT 1;' }, /unknown migration group/],
    [{ 'fundacao/1_a.sql': 'SELECT 1;' }, /invalid migration filename/],
    [{ 'fundacao/0001_Maiuscula.sql': 'SELECT 1;' }, /invalid migration filename/],
    [{ 'fundacao/0001_a.sql': 'SELECT 1;', 'fundacao/0001_b.sql': 'SELECT 1;' }, /duplicate migration number/],
  ];
  for (const [files, message] of cases) {
    const dir = layout(files);
    try {
      assert.throws(() => loadMigrations(dir), (error: unknown) => error instanceof MigrationLayoutError && message.test(error.message));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('translated SQL accepts only the exact original and translated checksums for the same file', async () => {
  const { matchesTranslatedMigration } = await import('../../src/migration-translation.ts');
  const name = 'fundacao/0001_fundacao.sql';
  const previous = '05068d3474bf9cd057bf306ab0eb3a49f7ed5d64704e21c5d44746f3f152b5e7';
  const current = loadMigrations().find(m => m.name === name)!;
  assert.ok(matchesTranslatedMigration(name, previous, current.checksum));
  assert.ok(!matchesTranslatedMigration(name, previous, checksum(current.sql + '\n-- edit')));
  assert.ok(!matchesTranslatedMigration(name, current.checksum, previous));
  assert.ok(!matchesTranslatedMigration(name, checksum('other'), current.checksum));
  assert.ok(!matchesTranslatedMigration('other.sql', previous, current.checksum));
});
