import test from 'node:test';
import assert from 'node:assert/strict';
import {accountFlows} from '../../src/tess-account.ts';

test('HTTPS return links person, workspace, tenant, path, browser and deadline', () => {
  let now = Date.now();
  const flows = accountFlows(() => now);
  const owner = {tenantId:'test', workspaceId:'workspace', subjectId:'ana'};
  assert.throws(() => flows.start(owner, 'http://datacube.test:8470', 'settings'));
  const {url,browser} = flows.start(owner, 'https://datacube.test:8471', 'settings');
  const query = new URL(url).searchParams, state = query.get('state')!;
  const callback = new URL(query.get('redirect_uri')!).pathname;
  for (const key of Object.keys(owner)) {
    assert.throws(() => flows.consume({...owner,[key]:'elsewhere'}, state, browser, callback));
  }
  assert.throws(() => flows.consume(owner, state, browser, '/'));
  now += 600_001;
  assert.throws(() => flows.consume(owner, state, browser, callback));
});
