// Errors found in test installation test (DAT-244 and DAT-252): error phrases that the person reads.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ||= {dispatchEvent() {}};
globalThis.localStorage ||= {getItem: () => null, setItem() {}, removeItem() {}};
const {ApiError} = await import('../src/real/api.js');
const {saveFailureText} = await import('../src/real/run-errors.js');

test('e-mail destination not, the screen tells you why the server sent', () => {
  const message = 'No email (SMTP) notification destination is set up or shared with you, so people cannot be notified by email.';
  for (const field of ['notification.users', 'emailNotifications', 'subscribers'])
    assert.equal(new ApiError(422, {code: 'capability_unsupported', message, details: [{field, reason: 'unsupported'}]}).message, message);
  // The other 422 refusals continue with the general phrase: the server message can be internal.
  assert.match(new ApiError(422, {code: 'capability_unsupported', message: 'x', details: [{field: 'format', reason: 'unsupported'}]}).message, /given format or settings/);
});

test('save query with missing table does not show status or code', () => {
  const error = new ApiError(404, {code: 'not_found'});
  assert.equal(saveFailureText(error, 'Query'), 'A table or query used here was not found or is not available to you.');
  for (const type of ['Query', 'Notebook']) assert.doesNotMatch(saveFailureText(error, type), /404|not_found|·/);
  assert.doesNotMatch(saveFailureText(new ApiError(503, {code: 'dependency_unavailable'}), 'Query'), /503|dependency/);
});
