import { Refusal, assertValid } from '@datacube/contracts-ts';
import type { DeclarativePipeline, DeclarativePipelineRequest, DeclarativeUpdate, DeclarativeUpdateNode, DeclarativeEvent, Principal, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
export interface Checkpoint { fingerprint: string; snapshot: SnapshotRef }
export interface PipelineRow { pipeline_id: string; definition: DeclarativePipelineRequest; revision: number; created_by: string; created_at: Date; updated_at: Date; deleted: boolean; datasets: Record<string, string>; checkpoints: Record<string, Checkpoint> }
export interface Node extends DeclarativeUpdateNode { fingerprint?: string; observed?: { attemptId: string; rowsWritten?: number; error?: string } }
export interface UpdateRow { input_snapshots?: Record<string, SnapshotRef>; validate_only?: boolean; refresh_selection?: string[] | null; launch_trigger?: 'manual' | 'api' | null; initiator: Principal | null; compute_pool_id: string | null; update_id: string; pipeline_id: string; state: DeclarativeUpdate['state']; revision: number; definition: DeclarativePipelineRequest; principal: Principal; full_refresh: boolean; nodes: Node[]; events: DeclarativeEvent[]; created_at: Date; finished_at: Date | null; failure_code: string | null; failure_message?: string | null }
export const pipelineColumns = 'pipeline_id, definition, revision, created_by, created_at, updated_at, deleted, datasets, checkpoints';
export const updateColumns = 'input_snapshots, initiator, compute_pool_id, update_id, pipeline_id, state, revision, definition, principal, full_refresh, nodes, events, created_at, finished_at, failure_code, failure_message, launch_trigger, validate_only, refresh_selection';
export async function loadPipeline(s: TenantSession, ws: string, id: string, lock = false): Promise<PipelineRow | null> {
  return (await s.query<PipelineRow>(`SELECT ${pipelineColumns} FROM transformacao.declarative_pipelines WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0] ?? null;
}
export async function loadUpdate(s: TenantSession, ws: string, id: string, lock = false): Promise<UpdateRow | null> {
  return (await s.query<UpdateRow>(`SELECT ${updateColumns} FROM transformacao.declarative_updates WHERE tenant_id=$1 AND workspace_id=$2 AND update_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id])).rows[0] ?? null;
}
export const pipelineView = (r: PipelineRow): DeclarativePipeline => assertValid('DeclarativePipeline', { id: r.pipeline_id, definition: r.definition, revision: r.revision, createdBy: r.created_by, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() });
export const updateView = (r: UpdateRow): DeclarativeUpdate => assertValid('DeclarativeUpdate', { id: r.update_id, pipelineId: r.pipeline_id, revision: r.revision, fullRefresh: r.full_refresh, state: r.state, nodes: r.nodes.map(({ fingerprint: _f, observed: _o, ...n }) => n), createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null, failureCode: r.failure_code, ...(r.failure_message ? { failureMessage: r.failure_message } : {}), ...(r.validate_only ? { validateOnly: true } : {}), ...(r.refresh_selection ? { refreshSelection: r.refresh_selection } : {}), ...(r.definition.mode === 'continuous' && !r.validate_only ? { continuous: true } : {}) });
export function event(r: UpdateRow, now: Date, state: string, node: string | null = null, strategy: DeclarativeEvent['strategy'] = 'lifecycle'): void {
  // Continuous update (JOB-22) does not end: guard the 500 latest events without repeating the sequence; the triggered follows with the limit.
  if (r.events.length >= 500 && !(r.definition.mode === 'continuous' && !r.validate_only)) throw new Refusal(429, 'quota_exceeded');
  if (r.events.length >= 500) r.events.splice(0, r.events.length - 499);
  r.events.push({ sequence: (r.events.at(-1)?.sequence ?? 0) + 1, updateId: r.update_id, node, state, strategy, timestamp: now.toISOString() });
}
export async function saveUpdate(s: TenantSession, ws: string, r: UpdateRow): Promise<void> {
  r.revision++;
  await s.query('UPDATE transformacao.declarative_updates SET state=$4, revision=$5, nodes=$6, events=$7, finished_at=$8, failure_code=$9, failure_message=$10 WHERE tenant_id=$1 AND workspace_id=$2 AND update_id=$3', [s.tenantId, ws, r.update_id, r.state, r.revision, JSON.stringify(r.nodes), JSON.stringify(r.events), r.finished_at, r.failure_code, r.failure_message ?? null]);
}
/** Version that the update reads from `alias` entry of the `source` file: the newest view by continuous mode, or the frozen one in the definition. */
export const inputSnapshot = (r: Pick<UpdateRow, 'input_snapshots'>, source: string, input: { alias: string; snapshot: SnapshotRef }): SnapshotRef => r.input_snapshots?.[`${source}/${input.alias}`] ?? input.snapshot;
