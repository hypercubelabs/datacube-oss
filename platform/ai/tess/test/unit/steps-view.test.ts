// DAT-203: what step reading shows when some font is no longer readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TessMessageStep } from '@datacube/contracts-ts';
import { visibleSteps, hiddenDetail } from '../../src/steps-view.ts';

const step = (id: string, sources: string[], extra: Partial<TessMessageStep> = {}): TessMessageStep => ({ id, kind: 'tool', title: `Passo ${id}`, state: 'done', toolName: 'run_sql', input: 'SELECT 1', output: '1 row', startedAt: '2026-11-01T12:00:00.000Z', durationMs: 5, sources, found: ['main.sales.pedidos'], table: { columns: ['n'], rows: [['1']], total: 1, truncated: false, runId: 'r1' }, ...extra });

test('legible steps pass whole and the cursor advances', () => {
  const page = visibleSteps([step('a', ['c1']), step('b', [])], new Set(['c1']), 0);
  assert.equal(page.items.length, 2);
  assert.deepEqual(page.items[0], step('a', ['c1']));
  assert.equal(page.nextAfter, 2);
});
test('after returns only the following; cursor beyond the end returns empty', () => {
  const all = [step('a', []), step('b', []), step('c', [])];
  assert.deepEqual(visibleSteps(all, new Set(), 1).items.map(i => i.id), ['b', 'c']);
  assert.deepEqual(visibleSteps(all, new Set(), 9), { items: [], nextAfter: 3 });
});
test('unreadable source: step loses query, result, tables and unreadable sources, but keeps title and state', () => {
  const [hidden, kept] = visibleSteps([step('a', ['c1', 'c2']), step('b', ['c2'])], new Set(['c2']), 0).items;
  assert.equal(hidden!.title, 'Passo a');
  assert.equal(hidden!.state, 'done');
  assert.equal(hidden!.input, hiddenDetail);
  assert.equal(hidden!.output, hiddenDetail);
  assert.deepEqual(hidden!.sources, ['c2']);
  assert.ok(!('found' in hidden!) && !('table' in hidden!));
  assert.equal(kept!.input, 'SELECT 1');
});
