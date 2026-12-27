// What Datacube in the browser knows about new versions and about the current update (Settings › Advanced › Datacube).
// The API does not reach this computer: it reads only the file that CLI records here in home/updates/status.json.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from './layout.ts';

export type RunStep = 'backup' | 'download' | 'restart' | 'rollback';
export interface UpdateRunStatus { from: string; to: string; state: 'running' | 'done' | 'failed'; step: RunStep; rolledBack: boolean; updatedAt: string }
export interface UpdateStatusFile { latest?: string; checkedAt?: string; notesUrl?: string; run?: UpdateRunStatus }

export function readStatus(layout: Layout): UpdateStatusFile {
  try { const s = JSON.parse(readFileSync(layout.updateStatusFile, 'utf8')) as UpdateStatusFile; return s && typeof s === 'object' ? s : {}; } catch { return {}; }
}

/** Only with the Datacube installed (or the home folder would be born before installation). It is a warning to the screen: never fail here for the update. */
export function writeStatus(layout: Layout, patch: Partial<UpdateStatusFile>): void {
  if (!existsSync(join(layout.home, 'installation.json'))) return;
  try {
    mkdirSync(join(layout.home, 'updates'), { recursive: true });
    const part = `${layout.updateStatusFile}.${process.pid}.part`;
    writeFileSync(part, JSON.stringify({ ...readStatus(layout), ...patch }) + '\n', { mode: 0o644 });
    renameSync(part, layout.updateStatusFile);
  } catch { /* the screen shows what was before */ }
}

/** Published version seen now (or in the saved query, with her time). */
export function noteLatest(layout: Layout, manifest: { latest: string; notesUrl?: string }, at = new Date().toISOString()): void {
  const notes = typeof manifest.notesUrl === 'string' && /^https:\/\/[^\s"<>]+$/.test(manifest.notesUrl) ? manifest.notesUrl : undefined;
  writeStatus(layout, { latest: manifest.latest, checkedAt: at, notesUrl: notes });
}

/** One update at a time on this computer, come from the button or terminal. Returns the function that releases the lock, or null if there is already a running one. */
export function lockUpdate(layout: Layout): (() => void) | null {
  const file = join(layout.root, 'update.lock');
  mkdirSync(layout.root, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8')); } catch { /* Let go right now */ }
      if (pid > 0 && alive(pid)) return null;
      rmSync(file, { force: true });
    }
  }
  return null;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
