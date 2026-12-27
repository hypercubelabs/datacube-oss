// DAT-171. Proof to skip the complete rereading of runtime libraries in the dispatcher and socket-proxy match.
//
// Why it is safe (treeDigest conference protects the sandbox, so the proof cannot be weaker than it):
//  1. Who writes: Only runtime-init writes the stamps, and only after checking the entire volume against treeDigest approved
//     (and that the fingerprint of the folder is the same before and after this conference). Dispatcher and socket-proxy assemble
//     the volume of seals and the volumes of runtimes only LEITURA (:ro); job containers receive libraries by bind :ro
//     chosen by the profile (docker-policy.ts). None of them can change libraries or stamps.
//  2. What the seal ties: the approved treeDigest And the folder fingerprint (path, type, size, mode, inode, mtime and
//     ctime in nanoseconds of each entry, including folders). ctime does not falsify per program and changes in any writing,
//     name change or metadata; changing the content without touching the fingerprint requires writing on the volume, which only
//     runtime-init (and who is already root in the host) can.
//  3. Jump only applies if the treeDigest of the seal is equal to that of the adaptiveter and the current fingerprint is equal to that of the seal.
//     Unreadable, from another digest or with different fingerprint => the full conference continues, as before, and refuses
//     the engine if the content diverges. The fingerprint reads only metadata (thousand lstat), not content GBs.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync, writeFileSync, existsSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';

/** Seal name per engine, like runtime-init records. Unknown engine always checks everything. */
export const stampNameOf = (engineId: string): string | undefined => ({ 'migration-sql': 'migration', duckdb: 'duckdb', 'duckdb-preview':'duckdb-preview', 'python-data': 'python-data', 'duckdb-data': 'python-data', 'python-data-v2': 'python-data-v2', 'python-ml': 'python-ml', 'media-extraction': 'media', 'semantic-embedding': 'semantic', 'database-python': 'database-v3', 'custom-python':'custom-python', 'apps-python': 'apps-python' } as Record<string, string>)[engineId];

/** Digital printing only of metadata from the folder; symbolic link or other type of input is error, as in treeDigest. */
export function treeFingerprintOf(directory: string): string {
  const lines: string[] = [];
  const entryLine = (relative: string, info: BigIntStats): string => `${relative}\0${info.mode}\0${info.size}\0${info.ino}\0${info.mtimeNs}\0${info.ctimeNs}\n`;
  const walk = (current: string, prefix: string): void => {
    const names = readdirSync(current).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
    for (const name of names) {
      const path = join(current, name);
      const relative = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(path, { bigint: true });
      if (info.isDirectory()) { lines.push(entryLine(`d:${relative}`, info)); walk(path, relative); }
      else if (info.isFile()) lines.push(entryLine(`f:${relative}`, info));
      else throw new Error(`input that is not common file: ${relative}`);
    }
  };
  lines.push(entryLine('d:.', lstatSync(directory, { bigint: true })));
  walk(directory, '');
  return `sha256:${createHash('sha256').update(lines.join('')).digest('hex')}`;
}

interface Stamp { treeDigest: string; fingerprint: string }

const stampPath = (stampsDir: string, name: string): string => join(stampsDir, `${name}.proof.json`);

/** The seal exists, is well formed and ties the approved treeDigest to the ATUAL fingerprint of the folder. Any doubt => false. */
export function stampProves(stampsDir: string, name: string, directory: string, approvedTreeDigest: string): boolean {
  try {
    const stamp = JSON.parse(readFileSync(stampPath(stampsDir, name), 'utf8')) as Stamp;
    if (stamp?.treeDigest !== approvedTreeDigest || typeof stamp.fingerprint !== 'string') return false;
    return stamp.fingerprint === treeFingerprintOf(directory);
  } catch { return false; }
}

/** Only runtime-init calls, with the folder already checked against `treeDigest`. `before` is the fingerprint taken before the conference. */
export function writeStamp(stampsDir: string, name: string, directory: string, treeDigest: string, before: string): void {
  if (!existsSync(stampsDir)) return;
  const after = treeFingerprintOf(directory);
  if (after !== before) return; // the folder changed during the conference: without stamp, the next match checks out again.
  writeFileSync(stampPath(stampsDir, name), JSON.stringify({ treeDigest, fingerprint: after } satisfies Stamp));
}
