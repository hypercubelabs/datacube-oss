import { assertValid } from '@datacube/contracts-ts';
import type { PipelineDraftRequest, PipelineExecution, PipelineStartRequest, PipelineVersion, Principal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';

export interface VersionRow {
  pipeline_id: string;
  version_no: number;
  revision: number;
  state: 'draft' | 'published';
  definition: PipelineDraftRequest;
  definition_digest: string;
}
export type StepLink = PipelineExecution['steps'][number];
export interface ExecutionRow {
  display_name?: string | null;
  finished_at?: Date | null;
  failure_code?: string | null;
  launch_trigger?: 'manual' | 'api' | null;
  execution_id: string;
  pipeline_id: string;
  version_no: number;
  subject_id: string;
  run_as: Principal | null;
  compute_pool_id: string | null;
  stop_requested: boolean;
  request: PipelineStartRequest;
  steps: StepLink[];
  state: PipelineExecution['state'];
  revision: number;
  created_at: Date;
}
export const versionColumns = 'pipeline_id, version_no, revision, state, definition, definition_digest';
export const executionColumns = 'execution_id, pipeline_id, version_no, subject_id, run_as, compute_pool_id, stop_requested, request, steps, state, revision, created_at, finished_at, failure_code, launch_trigger, display_name';
export const ref = (session: TenantSession, workspaceId: string, kind: string, id: string, version = 'current') => ({ tenantId: session.tenantId, workspaceId, kind, id, version });
export const versionLabel = (n: number): string => `v${n}`;
export function versionNumber(label: string): number | null {
  return /^v[1-9][0-9]{0,8}$/.test(label) ? Number(label.slice(1)) : null;
}
export async function lockPipeline(session: TenantSession, workspaceId: string, id: string): Promise<void> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pipeline\n${session.tenantId}\n${workspaceId}\n${id}`]);
}
/** Calling under lockPipeline: Editing old draft also consumes the overall revision of the asset. */
export async function nextRevision(session: TenantSession, workspaceId: string, id: string): Promise<number> {
  const { rows } = await session.query<{ revision: number }>('SELECT coalesce(max(revision), 0)::int AS revision FROM transformacao.pipelines WHERE tenant_id = $1 AND workspace_id = $2 AND pipeline_id = $3', [session.tenantId, workspaceId, id]);
  return rows[0]!.revision + 1;
}
export async function loadVersion(session: TenantSession, workspaceId: string, id: string, number?: number): Promise<VersionRow | null> {
  const { rows } = await session.query<VersionRow>(`SELECT ${versionColumns} FROM transformacao.pipelines p
    WHERE p.tenant_id = $1 AND p.workspace_id = $2 AND p.pipeline_id = $3 AND ($4::int IS NULL OR p.version_no = $4)
      AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = p.tenant_id AND l.workspace_id = p.workspace_id AND l.resource_kind = 'pipeline' AND l.resource_id = p.pipeline_id)
    ORDER BY version_no DESC LIMIT 1`, [session.tenantId, workspaceId, id, number ?? null]);
  return rows[0] ?? null;
}
export async function loadExecution(session: TenantSession, workspaceId: string, id: string, lock = false): Promise<ExecutionRow | null> {
  const { rows } = await session.query<ExecutionRow>(`SELECT ${executionColumns} FROM transformacao.pipeline_executions e
    WHERE e.tenant_id = $1 AND e.workspace_id = $2 AND e.execution_id = $3
      AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = e.tenant_id AND l.workspace_id = e.workspace_id
        AND ((l.resource_kind = 'pipeline' AND l.resource_id = e.pipeline_id) OR (l.resource_kind = 'pipeline-execution' AND l.resource_id = e.execution_id)))${lock ? ' FOR UPDATE' : ''}`, [session.tenantId, workspaceId, id]);
  return rows[0] ?? null;
}
export function versionView(session: TenantSession, workspaceId: string, row: VersionRow): PipelineVersion {
  return assertValid<PipelineVersion>('PipelineVersion', { ref: ref(session, workspaceId, 'pipeline', row.pipeline_id, versionLabel(row.version_no)), digest: row.definition_digest, steps: row.definition.steps, schedule: null, runtime: row.definition.runtime, state: row.state, revision: row.revision });
}
export function executionView(session: TenantSession, workspaceId: string, row: ExecutionRow, version: VersionRow): PipelineExecution {
  return assertValid<PipelineExecution>('PipelineExecution', { ref: ref(session, workspaceId, 'pipeline-execution', row.execution_id, '1'), pipeline: ref(session, workspaceId, 'pipeline', row.pipeline_id, versionLabel(row.version_no)), definitionDigest: version.definition_digest, state: row.state, revision: row.revision, steps: row.steps, createdAt: row.created_at.toISOString() });
}
