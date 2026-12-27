import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { verifyDexState } from '../../src/dex-state.ts';

test('restor Dex accepts SQLite integrity linked to backup; refusal absence, exchange, void and corruption', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dat53-dex-'));
  const path = join(dir, 'dex.db'), digest = join(dir, 'digest');
  const hash = () => writeFileSync(digest, createHash('sha256').update(readFileSync(path)).digest('hex'));
  try {
    assert.throws(() => verifyDexState(path, digest));
    const db = new DatabaseSync(path); db.exec('CREATE TABLE keys (id TEXT PRIMARY KEY)'); db.close();
    hash(); assert.doesNotThrow(() => verifyDexState(path, digest));
    writeFileSync(digest, '0'.repeat(64)); assert.throws(() => verifyDexState(path, digest), /trocado/);
    writeFileSync(path, ''); hash(); assert.throws(() => verifyDexState(path, digest));
    writeFileSync(path, 'não é SQLite'); hash(); assert.throws(() => verifyDexState(path, digest));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('restare Dex refuses symlink before reading SQLite', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dat53-dex-link-'));
  try {
    const path = join(dir, 'dex.db'), target = join(dir, 'target'), digest = join(dir, 'digest');
    writeFileSync(target, 'fixture'); writeFileSync(digest, createHash('sha256').update('fixture').digest('hex'));
    try { symlinkSync(target, path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('Windows without symlink permission'); return; } throw error; }
    assert.throws(() => verifyDexState(path, digest), /inválido/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
