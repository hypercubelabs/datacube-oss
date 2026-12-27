// Data Classification Composition (DAT-104): Connects the catalog engine to the owners it cannot import
// (execution of queries, run history, execution identity). Nothing here decides access: Each read goes
// by the same way as the table sample (see save + run of the duckdb engine, with policy, filter and mask of the actor).
import { createHash } from 'node:crypto';
import { Denied, classificationComputePool } from '@datacube/catalog';
import type { CatalogService, DataClassificationOptions, ReadersPort, SampleReader, SampleResult } from '@datacube/catalog';
import { createQueriesService } from '@datacube/queries';
import { createRunsService, executionIdentity } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import type { DecideOptions } from '@datacube/policy';

const MiB = 1024 ** 2;
const budget = { cpuMillis: 30_000, memoryBytes: 256 * MiB, timeoutSeconds: 60, inputBytes: MiB, outputBytes: MiB, egressHosts: [], maxCalls: 0 };
const sha = (...parts: string[]): string => createHash('sha256').update(parts.join('\n')).digest('hex');
const terminal = new Set(['failed', 'canceled', 'expired']);
const pendingStates = new Set(['accepted', 'queued', 'preparing', 'running', 'committing', 'cancel_requested']);

/** Refusal of execution in terms of scanning: only 403 and 404 speak of access; 429 and 503 are lack of vacancy and pass alone. */
export const refusedSample = (refusal: { status: number; code: string }): SampleResult =>
  refusal.status === 403 || refusal.status === 404 ? { status: 'denied' } : refusal.status === 429 || refusal.status === 503 ? { status: 'busy' } : { status: 'failed', message: refusal.code };

/** Sample up to 200 lines along the query path, in two phases between ticks: submit the run and then reap the result. */
export function createRunSampler(options: { catalog: CatalogService; runs?: RunsService; policy: DecideOptions }): SampleReader {
  const runs = options.runs ?? createRunsService({ policy: options.policy });
  const queries = createQueriesService({ runs, catalog: options.catalog, policy: options.policy });
  // A new sample attempt whose policy changed between admission and reading (the scan itself applies ABAC masks
  // changing tags) or whose lease has won; the new attempt is not repeated again.
  const retries = new Set<string>();
  const sampler: SampleReader = async (s, actor, req, ctx) => {
    if (req.ref) {
      const found = await runs.getRun(s, actor, req.ref, ctx);
      if (!found.ok) return { status: 'failed', message: 'the read is unavailable' };
      const state = found.value.state, code = found.value.failure?.code;
      if (terminal.has(state) && !retries.has(req.ref) && (code === 'policy_revoked' || state === 'expired')) {
        const again = await sampler(s, actor, { ...req, ref: null, retryOf: req.ref }, ctx);
        if (again.status === 'pending' && again.ref) retries.add(again.ref);
        return again;
      }
      if (terminal.has(state)) return { status: 'failed', message: code === 'policy_revoked' ? 'access changed during the read' : 'the read failed' };
      if (pendingStates.has(state)) return { status: 'pending', ref: req.ref };
      const page = await options.catalog.readResult(s, actor, req.ref, { limit: 200 }, ctx);
      if (page instanceof Denied) return { status: 'denied' };
      const rows: Record<string, Array<string | null>> = {};
      page.schema.columns.forEach((column, index) => {
        rows[column.name] = page.rows.map(row => { const cell = row[index]; return !cell || cell.type === 'null' ? null : String(cell.value); });
      });
      const access = await options.catalog.datasetAccess(s, actor, req.datasetId, ctx);
      const masked = access instanceof Denied ? [] : [...(access.governance?.maskedColumns ?? [])];
      return { status: 'ready', rows, masked };
    }
    const access = await options.catalog.datasetAccess(s, actor, req.datasetId, ctx);
    if (access instanceof Denied) return { status: 'denied' };
    const names = req.columns.map(c => c.name);
    // `sample-` prefix from internal queries (only the server saves, outside Workspace and search); `sample-dc-` separates those from the ranking.
    const queryId = `sample-dc-${sha(access.snapshot.resource.workspaceId, req.datasetId, actor.principal.subjectId, names.join(',')).slice(0, 32)}-r1`;
    const existing = await queries.get(s, actor, queryId, null, ctx);
    if (existing instanceof Denied) {
      const saved = await queries.save(s, actor, {
        queryId, sql: `SELECT ${names.map(n => `"${n.replace(/"/g, '""')}"`).join(', ')} FROM "${req.datasetId}" LIMIT 200`, dialect: 'duckdb', parameters: null,
        datasets: [{ ...access.snapshot.resource, version: 'current' }],
      }, `sample-save:${queryId}`, { ...ctx, internal: true });
      if (saved instanceof Denied) return { status: 'denied' };
    }
    const key = `sample-dc:${sha(access.snapshot.snapshotId, actor.principal.subjectId, queryId, String(Math.floor(Date.now() / 60_000)), req.retryOf ?? '')}`;
    const started = await queries.run(s, actor, {
      query: { tenantId: s.tenantId, workspaceId: actor.principal.workspaceId, kind: 'query', id: queryId, version: '1' }, parameters: {}, inputs: [access.snapshot], budget,
    }, key, { ...ctx, ...await (async () => { const pool = await classificationComputePool(s, actor.principal.workspaceId); return pool ? { computePoolId: pool } : {}; })() });
    if (started instanceof Denied || !('ok' in started)) return { status: 'denied' };
    if (!started.ok) return refusedSample(started.refusal);
    return { status: 'pending', ref: started.value.run.ref.id };
  };
  return sampler;
}

/** Who read the dataset in recent days: executions (consultations, notebooks, panels) that have it as input, minus samples of the classification itself. */
export const runReaders: ReadersPort = async (s, workspaceId, datasetId, since) => {
  const { rows } = await s.query<{ subject_id: string; kind: 'human' | 'service'; reads: number; last: Date }>(`
    SELECT r.subject_id, coalesce((SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id=r.tenant_id AND m.workspace_id=r.workspace_id AND m.subject_id=r.subject_id LIMIT 1),'human') AS kind,
      count(*)::int AS reads, max(r.created_at) AS last
    FROM fundacao.runs r WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.created_at>=$3 AND r.spec->'inputs' @> $4::jsonb AND position('sample-dc-' IN r.spec::text)=0
    GROUP BY r.subject_id, r.tenant_id, r.workspace_id ORDER BY r.subject_id LIMIT 1000`, [s.tenantId, workspaceId, since, JSON.stringify([{ resource: { id: datasetId } }])]);
  return rows.map(r => ({ subjectId: r.subject_id, subjectKind: r.kind, lastReadAt: r.last, reads: r.reads }));
};

export function dataClassificationOptions(options: { catalog: CatalogService; policy: DecideOptions; runs?: RunsService; ai?: DataClassificationOptions['ai'] }): DataClassificationOptions {
  return {
    policy: options.policy,
    actor: (s, principal) => executionIdentity(s, principal, { refreshPrincipal: true }),
    sample: createRunSampler(options),
    readers: runReaders,
    ...(options.ai ? { ai: options.ai } : {}),
  };
}
