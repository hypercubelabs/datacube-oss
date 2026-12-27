// The SnapshotPublish and ResultAccess protocol vectors (contracts/fixtures/protocols.json) against the actual implementation
// of the catalogue: the same entry needs to give the same verdict and the same oracle code as the F0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resultAccess, snapshotPublish } from '../../src/index.ts';
import type { ResultAccessInput } from '../../src/index.ts';

interface Vector {
  protocol: string;
  name: string;
  input: unknown;
  accepted: boolean;
  code: string;
}
const vectors = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/protocols.json', import.meta.url), 'utf8')) as Vector[];
const of = (protocol: string) => vectors.filter(vector => vector.protocol === protocol);

test('vectors exist: accepted and refused for each catalog protocol', () => {
  for (const protocol of ['SnapshotPublish', 'ResultAccess']) {
    assert.ok(of(protocol).some(vector => vector.accepted), `${protocol}: Miss accepted`);
    assert.ok(of(protocol).some(vector => !vector.accepted), `${protocol}: missing refusal`);
  }
});

for (const vector of of('SnapshotPublish')) {
  test(`SnapshotPublish: ${vector.name}`, () => {
    assert.deepEqual(snapshotPublish(vector.input as { expectedSnapshotId: string | null; currentSnapshotId: string | null }), { accepted: vector.accepted, code: vector.code });
  });
}

for (const vector of of('ResultAccess')) {
  test(`ResultAccess: ${vector.name}`, () => {
    assert.deepEqual(resultAccess(vector.input as ResultAccessInput), { accepted: vector.accepted, code: vector.code });
  });
}

test('SnapshotPublish: dataset without snapshot (null) only accepts null expectedSnapshotId', () => {
  assert.deepEqual(snapshotPublish({ expectedSnapshotId: null, currentSnapshotId: null }), { accepted: true, code: 'accepted' });
  assert.deepEqual(snapshotPublish({ expectedSnapshotId: 's1', currentSnapshotId: null }), { accepted: false, code: 'snapshot_conflict' });
  assert.deepEqual(snapshotPublish({ expectedSnapshotId: null, currentSnapshotId: 's1' }), { accepted: false, code: 'snapshot_conflict' });
});

test('ResultAccess: other tenant or nested workspace resource is forbidden; policy, time and order have the right code', () => {
  const base: ResultAccessInput = {
    result: { run: { tenantId: 'a', workspaceId: 'w', kind: 'run', id: 'r', version: 'v1' }, policyVersion: 'p', expiresAt: '2030-01-01T00:00:00Z', page: { filterDigest: 'sha256:aa', order: 'x:asc' } },
    principal: { tenantId: 'a', workspaceId: 'w' },
    currentPolicy: 'p',
    now: '2026-01-01T00:00:00Z',
    filterDigest: 'sha256:aa',
    order: 'x:asc',
  };
  assert.deepEqual(resultAccess(base), { accepted: true, code: 'accepted' });
  assert.equal(resultAccess({ ...base, result: { ...base.result, run: { tenantId: 'b', workspaceId: 'w', kind: 'run', id: 'r', version: 'v1' } } }).code, 'forbidden');
  assert.equal(resultAccess({ ...base, result: { ...base.result, snapshot: { resource: { tenantId: 'a', workspaceId: 'outro', kind: 'dataset', id: 'd', version: 'v1' } } } }).code, 'forbidden');
  assert.equal(resultAccess({ ...base, currentPolicy: 'q' }).code, 'expired_or_revoked');
  assert.equal(resultAccess({ ...base, now: '2030-01-01T00:00:00Z' }).code, 'expired_or_revoked');
  assert.equal(resultAccess({ ...base, order: 'x:desc' }).code, 'cursor_binding');
});
