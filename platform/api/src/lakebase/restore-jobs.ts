// Datacube Database point-in-time recovery (PITR, DAT-248, CMP-05). The API cannot access Docker or the WAL
// volume, and the WAL archive sidecar has no network. They exchange jobs only through lakebase_pitr_jobs.
//   - The API writes <jobId>.json atomically via a temporary file and rename. The job ID is the branch ID.
//   - Only the engine writes <jobId>.result.json with { jobId, state: 'ok' | 'failed', message, finishedAt }.
//   - Every minute the sidecar writes window.json with { updatedAt, retentionDays, restorableFrom, restorableTo }.
// The engine revalidates job names. The API reads only expected names and formats.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BRANCH_DB, PHYSICAL } from './host.ts';

export interface RestoreJob { jobId: string; source: string; target: string; owner: string; at: string }
export interface RestoreResult { state: 'ok' | 'failed'; message: string }
export interface RestoreWindow { restorableFrom: string | null; restorableTo: string | null; retentionDays: number }
export interface LakebaseRestoreJobs {
  /** null: the sidecar has not yet published the window (or stopped more than 3 hours ago). */
  window(): Promise<RestoreWindow | null>;
  submit(job: RestoreJob): Promise<void>;
  /** null: the engine has not finished the job. */
  result(jobId: string): Promise<RestoreResult | null>;
  remove(jobId: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
/** The sidecar rewrites the window every minute; without updating for 3 hours it is not running. */
const WINDOW_MAX_AGE_MS = 3 * 3600_000;

async function readJson(path: string): Promise<unknown | null> {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code: string }).code === 'ENOENT') return null;
    if (error instanceof SyntaxError) return null; // Write file: next read takes
    throw error;
  }
}

export function lakebaseRestoreJobs(dir: string, now: () => Date = () => new Date()): LakebaseRestoreJobs {
  const file = (jobId: string, suffix: string) => { if (!UUID.test(jobId)) throw new RangeError('Invalid jobId'); return join(dir, `${jobId}${suffix}`); };
  return {
    async window() {
      const raw = await readJson(join(dir, 'window.json'));
      if (!raw || typeof raw !== 'object') return null;
      const w = raw as Record<string, unknown>;
      const updated = typeof w.updatedAt === 'string' && INSTANT.test(w.updatedAt) ? Date.parse(w.updatedAt) : NaN;
      if (!Number.isFinite(updated) || now().getTime() - updated > WINDOW_MAX_AGE_MS) return null;
      const instant = (v: unknown) => typeof v === 'string' && INSTANT.test(v) ? v : null;
      const days = typeof w.retentionDays === 'number' && Number.isInteger(w.retentionDays) && w.retentionDays > 0 ? w.retentionDays : 7;
      return { restorableFrom: instant(w.restorableFrom), restorableTo: instant(w.restorableTo), retentionDays: days };
    },
    async submit(job) {
      if (!PHYSICAL.test(job.source.replace(/_b_[0-9a-f]{12}$/, '')) || !BRANCH_DB.test(job.target) || !INSTANT.test(job.at)) throw new RangeError('invalid job');
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.job.${randomBytes(6).toString('hex')}.tmp`);
      await writeFile(tmp, `${JSON.stringify({ jobId: job.jobId, source: job.source, target: job.target, owner: job.owner, at: job.at })}\n`, { mode: 0o640 });
      await rename(tmp, file(job.jobId, '.json'));
    },
    async result(jobId) {
      const raw = await readJson(file(jobId, '.result.json'));
      if (!raw || typeof raw !== 'object') return null;
      const r = raw as Record<string, unknown>;
      if (r.jobId !== jobId || (r.state !== 'ok' && r.state !== 'failed')) return null;
      return { state: r.state, message: typeof r.message === 'string' ? r.message.slice(0, 1000) : '' };
    },
    async remove(jobId) {
      await rm(file(jobId, '.json'), { force: true });
      await rm(file(jobId, '.result.json'), { force: true });
    },
  };
}

export function lakebaseRestoreJobsFromEnv(env: NodeJS.ProcessEnv): LakebaseRestoreJobs | null {
  const dir = env.DATACUBE_LAKEBASE_PITR_JOBS_DIR?.trim();
  if (!dir) return null;
  if (!dir.startsWith('/')) throw new Error('DATACUBE_LAKEBASE_PITR_JOBS_DIR needs to be an absolute path');
  return lakebaseRestoreJobs(dir);
}
