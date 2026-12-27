// Defects found in test installation test (DAT-217): the delete dialogs.
import test from 'node:test';
import assert from 'node:assert/strict';

const nativeInterval = globalThis.setInterval;
globalThis.setInterval = (...args) => nativeInterval(...args).unref();
await import('./loader/register.mjs');
(await import('./loader/dom-stub.mjs')).installDom({hash: '#/models?id=m1'});
const {renderModelsLive} = await import('../src/components/models-live.js');

test('delete template: button tells what it does without "Save"', () => {
  const state = {id: 'm1', status: 'error', error: 'x', dialog: {kind: 'trash'}};
  const foot = html => html.match(/<button[^>]*data-models-a="submit"[^>]*>([^<]*)</)?.[1];
  assert.equal(foot(renderModelsLive(state)), 'Move to Trash');
  assert.equal(foot(renderModelsLive({...state, dialog: {kind: 'rename', name: 'm'}})), 'Save');
});
