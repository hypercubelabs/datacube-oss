// Runs List: with name filter, Run as or type, the source of physical executions (no name or type) is not read, because none
// of these executions would pass the filter and only empty the page (the Jobs & Pipelines Runs tab showed 1 run per page).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RunListingSource } from '@datacube/runs';
import { listRunActivities } from '../../src/run-listing.ts';
import type { RunFilters } from '../../src/run-listing.ts';

const session = { tenantId: 'tenant-a' } as never;
const identity = { principal: { subjectId: 'ana', subjectKind: 'human', workspaceId: 'ws', groups: [], purpose: 'interactive' }, delegate: null } as never;
function source(kind: string, calls: string[]): RunListingSource {
  return { kind, async scan() { calls.push(kind); return []; }, async get() { return null; } };
}
const list = async (filters: RunFilters) => {
  const calls: string[] = [];
  const page = await listRunActivities(session, identity, [source('run', calls), source('job-run', calls), source('pipeline-execution', calls)], filters, 'key', new Date('2026-11-02T12:00:00Z'), 'test');
  return { page, calls };
};

test('Job and pipeline filter does not read physical executions', async () => {
  for (const filters of [{ type: 'all' }, { type: 'job' }, { name: 'Pedidos' }, { runAs: 'ana' }, { pipelineType: 'declarative' }] as RunFilters[]) {
    const { page, calls } = await list(filters);
    assert.deepEqual(calls, ['job-run', 'pipeline-execution'], JSON.stringify(filters));
    assert.deepEqual(page, { items: [], nextCursor: null });
  }
});

test('no job filter, the general list keeps reading all fonts', async () => {
  for (const filters of [{}, { status: 'failed' }, { errorCode: 'TIMEOUT' }] as RunFilters[]) {
    const { calls } = await list(filters);
    assert.deepEqual(calls, ['run', 'job-run', 'pipeline-execution'], JSON.stringify(filters));
  }
});
