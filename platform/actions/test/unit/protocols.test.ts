// The ActionSubmission protocol vectors (contracts/fixtures/protocols.json) against implementation: the same input needs to give the same verdict and the same oracle
// code. Plus the table of who can approve (only person, in own session, and outside the author when the definition requires four eyes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { actionSubmission, approver } from '../../src/index.ts';
import type { ActionSubmissionInput } from '../../src/index.ts';

interface Vector {
  protocol: string;
  name: string;
  input: unknown;
  accepted: boolean;
  code: string;
}
const vectors = JSON.parse(readFileSync(new URL('../../../../contracts/fixtures/protocols.json', import.meta.url), 'utf8')) as Vector[];
const submissions = vectors.filter(vector => vector.protocol === 'ActionSubmission');
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

test('vectors exist: accepted and refusals of each reason of the submission protocol', () => {
  assert.ok(submissions.some(vector => vector.accepted));
  for (const code of ['proposal_not_submittable', 'approval_required', 'approval_binding', 'revision_conflict', 'policy_revoked']) assert.ok(submissions.some(vector => vector.code === code), code);
});

for (const vector of submissions) {
  test(`ActionSubmission: ${vector.name}`, () => {
    assert.deepEqual(actionSubmission(clone(vector.input) as ActionSubmissionInput), { accepted: vector.accepted, code: vector.code });
  });
}

const accepted = (): ActionSubmissionInput => clone(submissions.find(vector => vector.accepted)!.input) as ActionSubmissionInput;

test('readSet is compared by object REVIEW: the source snapshot (opaque for those who do not read the dataset) does not enter the account', () => {
  const input = accepted() as ActionSubmissionInput & { currentReadSet: Array<{ revision: number; sourceSnapshot: { snapshotId: string; digest: string } }> };
  assert.equal(actionSubmission(input).accepted, true);
  input.currentReadSet[0]!.sourceSnapshot = { snapshotId: 'outro-snapshot', digest: `sha256:${'9'.repeat(64)}` };
  assert.deepEqual(actionSubmission(input), { accepted: true, code: 'accepted' });
  input.currentReadSet[0]!.revision += 1;
  assert.deepEqual(actionSubmission(input), { accepted: false, code: 'revision_conflict' });
});

test('the order of verification follows the oracle: scope, state, human approval, subject and term, politics, bonds and only then the review of the', () => {
  const mutate = (change: (input: ActionSubmissionInput) => void): string => { const input = accepted(); change(input); return actionSubmission(input).code; };
  assert.equal(mutate(input => { input.principal.tenantId = 'outro-tenant'; }), 'forbidden');
  assert.equal(mutate(input => { input.proposal.state = 'preview'; }), 'proposal_not_submittable');
  assert.equal(mutate(input => { input.approval!.subjectKind = 'service'; }), 'approval_required');
  assert.equal(mutate(input => { input.approval!.state = 'rejected'; }), 'approval_required');
  assert.equal(mutate(input => { input.approval!.subjectId = 'outra-pessoa'; }), 'approval_expired_or_subject');
  assert.equal(mutate(input => { input.now = '2099-01-01T00:00:00Z'; }), 'approval_expired_or_subject');
  assert.equal(mutate(input => { input.policyVersion = 'policy-v2'; }), 'policy_revoked');
  assert.equal(mutate(input => { input.invocation.expectedPreviewDigest = `sha256:${'8'.repeat(64)}`; }), 'approval_binding');
  assert.equal(mutate(input => { input.approval!.inputDigest = `sha256:${'8'.repeat(64)}`; }), 'approval_binding');
  assert.equal(mutate(input => { input.approval!.definitionVersion = 'v9'; }), 'approval_binding');
  assert.equal(mutate(input => { input.approval!.readSetDigest = `sha256:${'8'.repeat(64)}`; }), 'approval_binding');
  assert.equal(mutate(input => { input.currentReadSet = []; }), 'revision_conflict');
  // Two defects together: worth the check earlier.
  assert.equal(mutate(input => { input.policyVersion = 'policy-v2'; input.currentReadSet = []; }), 'policy_revoked');
});

test('who can approve: only person, in their own session; with four eyes, never who originated the proposal; service and Tess never', () => {
  const base = { subjectKind: 'human', delegated: false, subjectId: 'ana', originSubjectId: 'ana', separationOfDuties: false };
  assert.deepEqual(approver(base), { accepted: true, code: 'accepted' });
  assert.deepEqual(approver({ ...base, subjectKind: 'service' }), { accepted: false, code: 'not_human' });
  assert.deepEqual(approver({ ...base, delegated: true }), { accepted: false, code: 'delegated' });
  assert.deepEqual(approver({ ...base, subjectKind: 'service', delegated: true }), { accepted: false, code: 'not_human' });
  assert.deepEqual(approver({ ...base, separationOfDuties: true }), { accepted: false, code: 'separation_of_duties' });
  assert.deepEqual(approver({ ...base, separationOfDuties: true, subjectId: 'bia' }), { accepted: true, code: 'accepted' });
  // Without four eyes, the author approves (the Approv click of the product).
  assert.equal(approver({ ...base, subjectId: 'ana', originSubjectId: 'ana' }).accepted, true);
});
