// The ObjectWrite and RevisionWrite protocol vectors (contracts/fixtures/protocols.json) against implementation: the same input needs to
// give the same verdict and the same oracle code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { objectWrite, revisionWrite } from '../../src/index.ts';

interface Vector {
  protocol: string;
  name: string;
  input: Record<string, unknown>;
  accepted: boolean;
  code: string;
}
const vectors = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/protocols.json', import.meta.url), 'utf8')) as Vector[];
const of = (protocol: string) => vectors.filter(vector => vector.protocol === protocol);

test('vectors exist: accepted and refused for each protocol of ontology.', () => {
  for (const protocol of ['ObjectWrite', 'RevisionWrite']) {
    assert.ok(of(protocol).some(vector => vector.accepted), `${protocol}: Miss accepted`);
    assert.ok(of(protocol).some(vector => !vector.accepted), `${protocol}: missing refusal`);
  }
});

for (const vector of of('ObjectWrite')) {
  test(`ObjectWrite: ${vector.name}`, () => {
    assert.deepEqual(objectWrite(vector.input as Parameters<typeof objectWrite>[0]), { accepted: vector.accepted, code: vector.code });
  });
}

for (const vector of of('RevisionWrite')) {
  test(`RevisionWrite: ${vector.name}`, () => {
    assert.deepEqual(revisionWrite(vector.input as Parameters<typeof revisionWrite>[0]), { accepted: vector.accepted, code: vector.code });
  });
}

test('ObjectWrite: only operational by local writing and only source by writeback; derivative never, and no other combination', () => {
  const accepted: Array<[string, string]> = [['operational', 'local'], ['source', 'writeback']];
  for (const owner of ['source', 'operational', 'derived'] as const) {
    for (const mode of ['local', 'writeback'] as const) {
      assert.equal(objectWrite({ owner, mode }).accepted, accepted.some(([o, m]) => o === owner && m === mode), `${owner}/${mode}`);
    }
  }
  assert.equal(objectWrite({ owner: 'derived', mode: 'local' }).code, 'field_ownership');
});

test('RevisionWrite: the revision needs to be exactly the read (never "newer" or "older")', () => {
  assert.equal(revisionWrite({ ifMatch: 'r3', currentRevision: 'r3' }).accepted, true);
  for (const ifMatch of ['r2', 'r4', 'R3', 'r03', '']) assert.deepEqual(revisionWrite({ ifMatch, currentRevision: 'r3' }), { accepted: false, code: 'revision_conflict' }, ifMatch);
});
