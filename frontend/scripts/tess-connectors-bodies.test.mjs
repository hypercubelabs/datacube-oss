// Focal check: Connectors screen (DAT-207) builds the OAuth app body, maps services to ONE Google login, and speaks plainly.
import test from 'node:test';
import assert from 'node:assert/strict';
import {appBody, connectorError, returnMessage, PROVIDER_OF, STATUS_LABEL} from '../src/services/tess-connectors-api.js';

test('OAuth app body: client id, secret and redirect URL are required; values are trimmed', () => {
  assert.deepEqual(appBody({clientId: ' abc ', clientSecret: ' s3cret ', redirectUri: ' http://127.0.0.1:8470/v1/work-connections/google/callback '}), {clientId: 'abc', clientSecret: 's3cret', redirectUri: 'http://127.0.0.1:8470/v1/work-connections/google/callback'});
  assert.throws(() => appBody({clientId: '', clientSecret: 'x', redirectUri: 'https://a.b/c'}));
  assert.throws(() => appBody({clientId: 'x', clientSecret: ' ', redirectUri: 'https://a.b/c'}));
  assert.throws(() => appBody({clientId: 'x', clientSecret: 'y', redirectUri: 'ftp://a.b'}));
});

test('every connector has its own card id: Gmail, Calendar and Drive are separate; Slack, Microsoft 365 and Atlassian are connectable', () => {
  assert.deepEqual([PROVIDER_OF.Gmail, PROVIDER_OF['Google Calendar'], PROVIDER_OF['Google Drive'], PROVIDER_OF.GitHub], ['gmail', 'calendar', 'drive', 'github']);
  assert.deepEqual([PROVIDER_OF.Slack, PROVIDER_OF['Microsoft 365'], PROVIDER_OF.Atlassian], ['slack', 'microsoft', 'atlassian']);
});

test('messages speak plainly and never echo a code or token', () => {
  assert.match(connectorError({status: 403}), /not turned on|blocked/);
  assert.match(connectorError({status: 422}), /OAuth app/);
  assert.equal(returnMessage('github', 'connected'), 'GitHub connected.');
  assert.match(returnMessage('gmail', 'denied'), /cancelled/);
  assert.equal(returnMessage('gmail', 'weird'), '');
});
