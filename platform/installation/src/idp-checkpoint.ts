// Called only with IdP stopped, volumes of readonly origin and private destination of the installer.
import { readdirSync, lstatSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
try {
  if (existsSync('/checkpoint/complete.json')) process.exit(0);
  const db = new DatabaseSync('/state/dex.db', { readOnly: true });
  try { if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error(); } finally { db.close(); }
  const hashes: Record<string, string> = {};
  for (const name of readdirSync('/state')) {
    if (!/^dex\.db(?:-wal|-shm)?$/.test(name)) continue;
    if (!lstatSync(`/state/${name}`).isFile()) throw new Error();
    copyFileSync(`/state/${name}`, `/checkpoint/${name}`);
    hashes[name] = createHash('sha256').update(readFileSync(`/checkpoint/${name}`)).digest('hex');
  }
  copyFileSync('/run/secrets/dex_config', '/checkpoint/dex_config');
  hashes.dex_config = createHash('sha256').update(readFileSync('/checkpoint/dex_config')).digest('hex');
  writeFileSync('/checkpoint/complete.json', JSON.stringify({ hashes, capturedAt: new Date().toISOString() }), { mode: 0o600 });
} catch { console.error('identity checkpoint failed; migration not applied'); process.exitCode = 1; }
