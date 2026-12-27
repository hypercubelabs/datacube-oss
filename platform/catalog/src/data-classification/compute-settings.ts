// DAT-248 (GOV-08): Compute for scans. SQL warehouse (pool of a duckdb engine) that reads the samples from the workspace scans.
// No choice (null) is worth the installation engine: any ready warehouse that the scan owner can use, as before. The changer is the
// workspace or metastore administrator; the execution continues by checking, like the scan owner, whether it can use the pool.
import { record } from '@datacube/audit';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { DataClassificationSettings, DataClassificationSettingsRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { workspaceAdminIdentity } from '@datacube/identity';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '../idempotency.ts';
import { isMetastoreAdmin } from '../governed-tags.ts';

type Ctx = { requestId: string };
interface Row { compute_pool_id: string | null; pool_name: string | null; revision: number; updated_by: string; updated_at: Date }

/** Pool chosen for workspace; null = installation engine samples. A pool deleted after choice also returns to null. */
export async function classificationComputePool(s: TenantSession, ws: string): Promise<string | null> {
  return (await s.query<{ pool_id: string }>(`SELECT p.pool_id FROM dados.data_classification_settings c JOIN fundacao.compute_pools p ON p.tenant_id=c.tenant_id AND p.workspace_id=c.workspace_id AND p.pool_id=c.compute_pool_id AND p.deleted_at IS NULL
    WHERE c.tenant_id=$1 AND c.workspace_id=$2`, [s.tenantId, ws])).rows[0]?.pool_id ?? null;
}

export function createDataClassificationSettings(policy: DecideOptions) {
  const canManage = async (s: TenantSession, i: ResolvedIdentity) => !i.delegate && (!!await workspaceAdminIdentity(s, i, i.principal.workspaceId) || await isMetastoreAdmin(s, i));
  const load = async (s: TenantSession, ws: string, lock = false) => (await s.query<Row>(`SELECT c.compute_pool_id,p.name AS pool_name,c.revision,c.updated_by,c.updated_at FROM dados.data_classification_settings c
      LEFT JOIN fundacao.compute_pools p ON p.tenant_id=c.tenant_id AND p.workspace_id=c.workspace_id AND p.pool_id=c.compute_pool_id AND p.deleted_at IS NULL
      WHERE c.tenant_id=$1 AND c.workspace_id=$2${lock ? ' FOR UPDATE OF c' : ''}`, [s.tenantId, ws])).rows[0];
  const view = (row: Row | undefined, manage: boolean): DataClassificationSettings => ({
    computePoolId: row?.compute_pool_id ?? null, computePoolName: row?.compute_pool_id ? row.pool_name ?? null : null, revision: row?.revision ?? 0, updatedBy: row?.updated_by ?? null, updatedAt: row ? new Date(row.updated_at).toISOString() : null, canManage: manage,
  });
  return {
    async get(s: TenantSession, i: ResolvedIdentity): Promise<DataClassificationSettings> {
      const ws = i.principal.workspaceId, row = await load(s, ws);
      return view(row && row.compute_pool_id && !await classificationComputePool(s, ws) ? { ...row, compute_pool_id: null } : row, await canManage(s, i));
    },
    async save(s: TenantSession, i: ResolvedIdentity, raw: unknown, expected: number, key: string, ctx: Ctx): Promise<DataClassificationSettings> {
      if (!isValid('DataClassificationSettingsRequest', raw)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
      assertIdempotencyKey(key);
      const body = raw as DataClassificationSettingsRequest, ws = i.principal.workspaceId;
      const audit = async (decision: 'allowed' | 'denied', payload: Record<string, unknown>) => record(s, { principal: i.principal, operation: 'data_classification.settings', resource: { kind: 'data_classification_settings', id: ws }, decision, policyVersion: await currentPolicyVersion(s, ws, policy.versionKey), requestId: ctx.requestId, payload });
      if (!await canManage(s, i)) { await audit('denied', {}); throw new Refusal(403, 'forbidden'); }
      const hash = digest({ ws, body, expected }), operation = 'data_classification.settings';
      const receipt = await beginIdempotent<DataClassificationSettings>(s, i.principal.subjectId, operation, key, hash);
      if (receipt.replay) return receipt.replay;
      const prior = await load(s, ws, true);
      if ((prior?.revision ?? 0) !== expected) throw new Refusal(409, 'revision_conflict');
      const pool = body.computePoolId ?? null;
      // Only a live SQL warehouse of this workspace (duckdb engine pool, the sample reading dialect).
      if (pool && !(await s.query(`SELECT 1 FROM fundacao.compute_pools p JOIN fundacao.engines e ON e.tenant_id=p.tenant_id AND e.workspace_id=p.workspace_id AND e.engine_id=p.engine_id
          WHERE p.tenant_id=$1 AND p.workspace_id=$2 AND p.pool_id=$3 AND p.deleted_at IS NULL AND e.capabilities->>'dialect'='duckdb'`, [s.tenantId, ws, pool])).rows.length) throw new Refusal(400, 'invalid_schema', [{ field: 'computePoolId', reason: 'invalid' }]);
      await s.query(`INSERT INTO dados.data_classification_settings(tenant_id,workspace_id,compute_pool_id,revision,updated_by) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET compute_pool_id=EXCLUDED.compute_pool_id,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`, [s.tenantId, ws, pool, expected + 1, i.principal.subjectId]);
      await audit('allowed', { computePoolId: pool, revision: expected + 1 });
      const result = view(await load(s, ws), true);
      await finishIdempotent(s, i.principal.subjectId, operation, key, hash, result);
      return result;
    },
  };
}
