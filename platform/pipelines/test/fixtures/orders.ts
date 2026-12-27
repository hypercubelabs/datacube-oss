// Contract Fixture; does not load assets in user installation.
import type { PipelineDraftRequest, ResourceRef, LogicalSchema } from '@datacube/contracts-ts';
const ref = (kind: string, id: string): ResourceRef => ({ tenantId: 'fixture-tenant', workspaceId: 'fixture-workspace', kind, id, version: 'v1' });
const schema: LogicalSchema = { schemaVersion: 'v1', columns: [{ name: 'id', type: 'string', nullable: false }, { name: 'promised', type: 'date', nullable: false }] };
const materialization = () => ({ operation: 'replace_snapshot' as const, keyColumns: ['id'], digestVersion: 'typed-rows-v1' as const });
export const orders: PipelineDraftRequest = {
  pipelineId: 'late-orders', runtime: ref('runtime', 'python'), steps: [
    { id: 'normalize-ids-dates', kind: 'notebook', definition: ref('notebook', 'normalize-pt-br'), dependsOn: [], inputs: [{ resource: ref('dataset', 'raw-orders'), snapshotId: 'raw-snapshot', digest: `sha256:${'1'.repeat(64)}` }], outputSchema: schema, materialization: materialization(), quality: [{ id: 'orders-present', check: 'min_rows', threshold: 1, mode: 'block' }] },
    { id: 'tables', kind: 'sql', definition: ref('query', 'orders-table'), runtime: ref('runtime', 'duckdb'), dependsOn: ['normalize-ids-dates'], inputs: [], bindings: [{ fromStep: 'normalize-ids-dates', dataset: 'normalized-orders' }], outputSchema: schema, materialization: materialization() },
    { id: 'orders-at-risk', kind: 'sql', definition: ref('query', 'orders-at-risk'), runtime: ref('runtime', 'duckdb'), dependsOn: ['tables'], inputs: [], bindings: [{ fromStep: 'tables', dataset: 'orders-table' }], outputSchema: schema, materialization: materialization() },
  ],
};
