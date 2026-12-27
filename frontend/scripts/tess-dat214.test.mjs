// DAT-214: server error never saw "interrupted"; the message in progress never leaves running state before the end of the invocation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chatError, failedStatus, DENIED_STEP} from '../src/services/tess-chat-api.js';

test('forbidden of an invocation fails with the actual motive, never "interrupted"', () => {
  const error = Object.assign(new Error('x'), {status: failedStatus('forbidden'), code: 'forbidden'});
  const mapped = chatError(error, {invocation: true});
  assert.equal(mapped.message, DENIED_STEP);
  assert.ok(!/interrupted/i.test(mapped.message));
});
test('server codes have become true status; only real conflict is 409', () => {
  assert.equal(failedStatus('quota_exceeded'), 429);
  assert.equal(failedStatus('dependency_unavailable'), 503);
  assert.equal(failedStatus('capability_unsupported'), 422);
  assert.equal(failedStatus('algo_novo'), 500);
  assert.equal(failedStatus('invalid_transition'), 409);
  for (const code of ['quota_exceeded', 'dependency_unavailable', 'capability_unsupported', 'algo_novo', 'forbidden', 'policy_revoked']) {
    const mapped = chatError(Object.assign(new Error('x'), {status: failedStatus(code), code}), {invocation: true});
    assert.ok(!/interrupted/i.test(mapped.message), code);
  }
});
test('the invocation message in progress is running even with all the recorded steps completed', async () => {
  const {ownsRun} = await import('../src/components/tess-timeline.js');
  const message = {role: 'assistant', invocation: {id: 'inv1'}, steps: [{id: 'a', state: 'done'}]};
  assert.equal(ownsRun(message, {busy: true, invocationId: 'inv1'}), true);
  assert.equal(ownsRun(message, {busy: false, invocationId: 'inv1'}), false, 'no fim vira Thought process');
  assert.equal(ownsRun(message, {busy: true, invocationId: 'outra'}), false, 'old answer does not blink');
});

test('DAT-291: Talk that there is no longer talk of the conversation, never IA model, and does not turn off Tess', async () => {
  const {CHAT_GONE, CHAT_CLOSED, chatClosed, tessChatApi} = await import('../src/services/tess-chat-api.js');
  const {tessStatus} = await import('../src/services/tess-status.js');
  tessStatus.set('on');
  assert.equal(chatError(Object.assign(new Error('x'), {status: 404, code: 'not_found'}), {chat: true}).message, CHAT_GONE);
  assert.equal(tessStatus.get(), 'on');
  const closed = {ref: {id: 'c1', kind: 'conversation'}, messages: [{id: 'm1', role: 'assistant', unavailable: true}]};
  assert.equal(chatClosed(closed), true);
  await assert.rejects(tessChatApi.invoke({id: 'tess'}, closed, {prompt: 'oi'}), {message: CHAT_CLOSED});
});

test('DAT-338: question too big for the model does not talk about access or shut down Tess', async () => {
  const {CONTEXT_TOO_LARGE, tessError} = await import('../src/services/tess-api.js');
  const {tessStatus} = await import('../src/services/tess-status.js');
  tessStatus.set('on');
  assert.equal(chatError(Object.assign(new Error('x'), {status: failedStatus('context_too_large'), code: 'context_too_large'}), {invocation: true}).message, CONTEXT_TOO_LARGE);
  assert.equal(tessError(Object.assign(new Error('x'), {status: 422, code: 'capability_unsupported', details: [{field: 'routing.context', reason: 'unsupported'}]})).message, CONTEXT_TOO_LARGE);
  assert.equal(tessStatus.get(), 'on');
});

test('DAT-341: Out of the air, barred or poorly configured model does not become lack of access or lack of model', async () => {
  const {MODEL_UNAVAILABLE, MISCONFIGURED, PROVIDER_FAILED} = await import('../src/services/tess-api.js');
  const {tessStatus} = await import('../src/services/tess-status.js');
  tessStatus.set('on');
  for (const [code, message] of [['model_unavailable', MODEL_UNAVAILABLE], ['model_misconfigured', MISCONFIGURED], ['model_failed', PROVIDER_FAILED]])
    assert.equal(chatError(Object.assign(new Error('x'), {status: failedStatus(code), code}), {invocation: true}).message, message);
  assert.equal(tessStatus.get(), 'on');
});
