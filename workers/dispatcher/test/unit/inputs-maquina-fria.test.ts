import test from 'node:test';
import assert from 'node:assert/strict';
import type { Database, TenantSession } from '../../../../platform/db/src/index.ts';
import { createPageInputReader } from '../../src/inputs.ts';

// D3 (DAT-184). A cold Iceberg scan can exceed 30 seconds. Keep the tenant transaction out of the idle state
// during that time to avoid the server timeout. Slow work has to run after the transaction closes.
test('the slow materialisation of a wheeled entry outside the tenant transaction', async () => {
  let open = 0, slowRanWithOpenTransaction: boolean | null = null;
  const principal = { tenantId: 't', workspaceId: 'w', subjectId: 'u', subjectKind: 'human', groups: [], purpose: 'p', sessionExpiresAt: '2099-01-01T00:00:00Z' };
  const session = { tenantId: 't', subject: 's', async query() { return { rows: [{ tenant_id: 't', workspace_id: 'w', subject_id: 'u', subject_kind: 'human', groups: [], state: 'active', revision: 1 }], rowCount: 1 }; } } as unknown as TenantSession;
  const db = { async withTenant(_t: string, fn: (s: TenantSession) => Promise<unknown>) { open++; try { return await fn(session); } finally { open--; } } } as unknown as Database;
  const reader = { async readPage() { return { schema: { schemaVersion: 'v1', columns: [] }, rows: [], page: { nextCursor: null } }; } };
  const inputs = createPageInputReader({
    db, reader: reader as never, subject: 's',
    materialize: async () => async () => { slowRanWithOpenTransaction = open > 0; return { resultId: 'r1' }; },
  });
  const spec = { principal, inputs: [{ resource: { tenantId: 't', workspaceId: 'w', kind: 'dataset', id: 'd1', version: '1' }, snapshotId: 's', digest: 'x' }] };
  await inputs.read({ tenantId: 't', workspaceId: 'w', runId: 'r', attemptId: 'a' }, spec as never);
  assert.equal(slowRanWithOpenTransaction, false);
});
