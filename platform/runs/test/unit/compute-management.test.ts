import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLimits } from '../../src/compute-limits.ts';
import { operationsFor, levelFor } from '@datacube/policy';
test('capacity requires reserved budget and slots equal to dispatcher; Can use and Can manage do not confuse', () => {
    assert.throws(() => computeLimits({}));
    assert.throws(() => computeLimits({ DATACUBE_COMPUTE_MEMORY_BYTES: '512', DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS: '2', DATACUBE_MAX_PARALLEL: '1' }));
    assert.deepEqual(computeLimits({ DATACUBE_COMPUTE_MEMORY_BYTES: '512', DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS: '2', DATACUBE_MAX_PARALLEL: '2' }), { memoryBytes: 512, maxConcurrentRuns: 2 });
    assert.deepEqual(operationsFor('compute_pool', 'run'), ['read', 'execute']);
    assert.equal(levelFor('compute_pool', ['read', 'execute']), 'run');
    assert.equal(levelFor('compute_pool', ['write']), null);
    assert.throws(() => operationsFor('compute_pool', 'edit'));
});
