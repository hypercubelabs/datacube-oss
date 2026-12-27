import test from 'node:test';
import assert from 'node:assert/strict';
import type { JobCreateRequest, JobTrigger } from '@datacube/contracts-ts';
import { scheduleAfterUpdate } from '../../src/triggers.ts';

const now = new Date('2026-11-06T01:00:00Z');
const next = new Date('2026-11-06T01:02:00Z');
const watermark = new Date('2026-11-05T20:00:00Z');
const definition = (trigger?: JobTrigger): JobCreateRequest => ({ name: 'validation', tasks: [], schedule: null, ...(trigger ? { trigger } : {}) });

test('Git or trigger editing does not resume a paused job', () => {
  const before = definition({ kind: 'continuous' });
  const previous = { definition: before, schedule_state: 'paused' as const, next_run_at: null, trigger_watermark: watermark };
  const gitSource = { provider: 'gitHub' as const, url: 'https://github.com/example/repo.git', reference: { kind: 'branch' as const, value: 'main' } };
  for (const body of [{ ...before, gitSource }, definition({ kind: 'periodic', unit: 'weeks', interval: 2 })]) {
    assert.deepEqual(scheduleAfterUpdate(previous, body, now), { state: 'paused', next: null, watermark, resetBackoff: false });
  }
});

test('Edit metadata preserves clock, watermark and trigger backoff active', () => {
  const before = definition({ kind: 'file_arrival', url: '/Volumes/catalog/schema/volume/folder', waitAfterLastChangeSeconds: 60, minTimeBetweenTriggersSeconds: 60 });
  const previous = { definition: before, schedule_state: 'active' as const, next_run_at: next, trigger_watermark: watermark };
  const reordered = { ...before, name: 'renamed', trigger: { minTimeBetweenTriggersSeconds: 60, waitAfterLastChangeSeconds: 60, url: '/Volumes/catalog/schema/volume/folder', kind: 'file_arrival' as const } };
  assert.deepEqual(scheduleAfterUpdate(previous, reordered, now), { state: 'active', next, watermark, resetBackoff: false });
});

test('new plan weapon your watch; remove plan goes back to manual mode', () => {
  const before = definition({ kind: 'periodic', interval: 30, unit: 'seconds' });
  const previous = { definition: before, schedule_state: 'active' as const, next_run_at: next, trigger_watermark: watermark };
  const weeks = definition({ kind: 'periodic', interval: 2, unit: 'weeks' });
  assert.deepEqual(scheduleAfterUpdate(previous, weeks, now), { state: 'active', next: new Date('2026-11-20T01:00:00Z'), watermark: null, resetBackoff: true });
  assert.deepEqual(scheduleAfterUpdate({ ...previous, definition: definition(), schedule_state: 'none' }, weeks, now), { state: 'active', next: new Date('2026-11-20T01:00:00Z'), watermark: null, resetBackoff: true });
  assert.deepEqual(scheduleAfterUpdate({ ...previous, schedule_state: 'paused' }, definition(), now), { state: 'none', next: null, watermark: null, resetBackoff: true });
});
