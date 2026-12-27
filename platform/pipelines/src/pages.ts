import { createHmac } from 'node:crypto';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { PipelinePage, PipelineRunPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import { accept } from '@datacube/runs';
import { signCursor, verifyCursor } from '@datacube/search';
import type { Context, Runtime } from './runtime.ts';
import { pipelineAccess } from './runtime.ts';
import { executionColumns, executionView, loadVersion, versionColumns, versionView } from './store.ts';
import type { ExecutionRow, VersionRow } from './store.ts';

export interface PageRequest { limit?: number; cursor?: string }
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

async function pageContext(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, path: string, request: PageRequest) {
  const limit = request.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw invalid('limit');
  if (request.cursor !== undefined && (typeof request.cursor !== 'string' || !request.cursor)) throw invalid('cursor');
  const p = identity.principal;
  const policy = await currentPolicyVersion(session, p.workspaceId, rt.policy.versionKey);
  // Own subkey: no results cursor, search or other list can be reused here.
  const key = createHmac('sha256', rt.policy.versionKey).update('datacube/pipelines/cursor/v1').digest();
  const binding = { t: session.tenantId, w: p.workspaceId, s: p.subjectId, p: policy, f: digest({ path, limit, subjectKind: p.subjectKind, groups: [...p.groups].sort(), purpose: p.purpose }) };
  const now = rt.now().getTime();
  const offset = request.cursor === undefined ? 0 : verifyCursor(key, 'result-cursor', request.cursor, binding, now, { staleKeys: ['p'] });
  return { limit, offset, cursor: (next: number) => signCursor(key, 'result-cursor', binding, next, now + 600_000) };
}

/** A (most recent) version by pipeline. Authorize before filling in the page and deciding nextCursor. */
export async function listPipelines(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: PageRequest, ctx: Context) {
  const page = await pageContext(rt, session, identity, '/v1/pipelines', request);
  const items: PipelinePage['items'] = [];
  let offset = page.offset;
  let scanned = 0;
  while (true) {
    const { rows } = await session.query<VersionRow>(`SELECT ${versionColumns} FROM (
      SELECT DISTINCT ON (pipeline_id) ${versionColumns} FROM transformacao.pipelines
      WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY pipeline_id, version_no DESC
    ) p ORDER BY pipeline_id COLLATE "C" LIMIT 100 OFFSET $3`, [session.tenantId, identity.principal.workspaceId, offset]);
    for (const row of rows) {
      if (++scanned > 10_000) throw new Refusal(429, 'quota_exceeded');
      const permitted = await pipelineAccess(rt, session, identity, row.pipeline_id, 'read', ctx);
      if (permitted.ok) {
        if (items.length === page.limit) return accept(assertValid<PipelinePage>('PipelinePage', { items, nextCursor: page.cursor(offset) }));
        items.push(versionView(session, identity.principal.workspaceId, row));
      }
      offset++;
    }
    if (rows.length < 100) return accept(assertValid<PipelinePage>('PipelinePage', { items, nextCursor: null }));
  }
}

/** CAN VIEW on the pipeline reads the history; data and physical results keep their own guards. */
export async function listPipelineRuns(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, id: string, request: PageRequest, ctx: Context) {
  const decision = await pipelineAccess(rt, session, identity, id, 'read', ctx);
  if (!decision.ok) return decision;
  const page = await pageContext(rt, session, identity, `/v1/pipelines/${id}/runs`, request);
  const { rows } = await session.query<ExecutionRow>(`SELECT ${executionColumns} FROM transformacao.pipeline_executions e
    WHERE tenant_id = $1 AND workspace_id = $2 AND pipeline_id = $3
      AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = e.tenant_id AND l.workspace_id = e.workspace_id
        AND ((l.resource_kind = 'pipeline' AND l.resource_id = e.pipeline_id) OR (l.resource_kind = 'pipeline-execution' AND l.resource_id = e.execution_id)))
    ORDER BY created_at DESC, execution_id COLLATE "C" DESC LIMIT $4 OFFSET $5`,
  [session.tenantId, identity.principal.workspaceId, id, page.limit + 1, page.offset]);
  const items: PipelineRunPage['items'] = [];
  for (const row of rows.slice(0, page.limit)) {
    const version = await loadVersion(session, identity.principal.workspaceId, id, row.version_no);
    if (!version) throw new Refusal(409, 'invalid_transition');
    items.push(executionView(session, identity.principal.workspaceId, row, version));
  }
  return accept(assertValid<PipelineRunPage>('PipelineRunPage', { items, nextCursor: rows.length > page.limit ? page.cursor(page.offset + page.limit) : null }));
}
