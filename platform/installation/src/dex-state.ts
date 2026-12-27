// Restore: Validate cold database before Dex can open or create any state.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export function verifyDexState(path: string, digestPath: string): void {
  const stat = lstatSync(path);
  const expected = readFileSync(digestPath, 'utf8').trim();
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('invalid Dex status');
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== expected) throw new Error('estado Dex trocado');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    const tables = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table'").get();
    if (integrity.length !== 1 || Object.values(integrity[0]!)[0] !== 'ok' || Number(tables?.n) === 0) throw new Error('invalid Dex bank');
  } finally { db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { verifyDexState('/var/dex/dex.db', '/var/lib/datacube/restore/idp-state.sha256'); }
  catch { console.error('restare refused: persisted state of missing, changed or invalid Dex; traffic continues closed'); process.exitCode = 1; }
}
