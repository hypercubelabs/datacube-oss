// Limited transaction retry: only transitional conflict (40001, 40P01), maximum `attempts` times, increasing retreat, 503 retenable upon exhausting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { isTransient, maxAttempts, retryTransient } from '../../src/retry.ts';

const transient = (code = '40001'): Error => Object.assign(new Error('conflito'), { code });
const noSleep = async (): Promise<void> => {};

test('the pattern is at most 3 attempts', () => {
  assert.equal(maxAttempts, 3);
});

test('repeats only what is transient and returns the result of the first attempt that passes', async () => {
  let calls = 0;
  const value = await retryTransient(async () => { calls += 1; if (calls < 3) throw transient(calls === 1 ? '40001' : '40P01'); return 'ok'; }, { sleep: noSleep });
  assert.deepEqual([value, calls], ['ok', 3]);
});

test('Attempted: 503 `dependency_unavailable` (retenable), without trying a fourth time', async () => {
  let calls = 0;
  const slept: number[] = [];
  await assert.rejects(retryTransient(async () => { calls += 1; throw transient(); }, { sleep: async ms => { slept.push(ms); } }), (error: unknown) => error instanceof Refusal && error.status === 503 && error.code === 'dependency_unavailable');
  assert.equal(calls, 3);
  assert.equal(slept.length, 2);
  assert.ok(slept[1]! > slept[0]!, 'o recuo cresce');
  let one = 0;
  await assert.rejects(retryTransient(async () => { one += 1; throw transient(); }, { attempts: 1, sleep: noSleep }), Refusal);
  assert.equal(one, 1);
});

test('refusal of business and error of another nature never repeat', async () => {
  let calls = 0;
  await assert.rejects(retryTransient(async () => { calls += 1; throw new Refusal(409, 'revision_conflict'); }, { sleep: noSleep }), Refusal);
  await assert.rejects(retryTransient(async () => { calls += 1; throw transient('23505'); }, { sleep: noSleep }), /conflito/);
  await assert.rejects(retryTransient(async () => { calls += 1; throw 'texto'; }, { sleep: noSleep }));
  assert.equal(calls, 3);
  for (const attempts of [0, 11, 1.5]) await assert.rejects(retryTransient(async () => 1, { attempts }), RangeError);
  assert.deepEqual([isTransient(transient('40001')), isTransient(transient('40P01')), isTransient(transient('40002')), isTransient(undefined), isTransient('40001')], [true, true, false, false, false]);
});
