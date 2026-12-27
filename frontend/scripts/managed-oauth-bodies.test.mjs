// Focal check (DAT-248, fatia 4): the OAuth card says what is missing in plain words, builds the app body and never echoes a code or token.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isOAuthSpec, isRestSpec, managedState, oauthAppBody, oauthMissingText, oauthReturnText, oauthRevocationText, stripOAuthParams, OAUTH_STATE_LABEL} from '../src/services/managed-connectors-api.js';

const oauthSpec = {id: 'databricks-google-drive', runtime: 'oauth-rest', auth: {kind: 'oauth_u2m'}};
const restSpec = {id: 'databricks-github', runtime: 'rest', auth: {kind: 'bearer'}};

test('managed state keeps the rest and oauth-rest specs by id; other runtimes only light the card', () => {
  const state = managedState({enabled: true, items: [{spec: oauthSpec}, {spec: restSpec}, {spec: {id: 'community-fhir-r4', runtime: 'custom', auth: {kind: 'bearer'}}}]});
  assert.deepEqual(state.ids, ['databricks-google-drive', 'databricks-github', 'community-fhir-r4']);
  assert.deepEqual(Object.keys(state.specs), ['databricks-google-drive', 'databricks-github']);
  assert.equal(isRestSpec(oauthSpec) && isOAuthSpec(oauthSpec) && !isOAuthSpec(restSpec), true);
});

test('what is missing until the credential, in plain words; every state has a label', () => {
  assert.deepEqual(oauthMissingText({missing: ['client_id', 'client_secret', 'consent']}).map(line => line.split(' ')[0]), ['Enter', 'Enter', 'Connect:']);
  assert.match(oauthMissingText({missing: ['installation_origin']})[0], /DATACUBE_BROWSER_ORIGIN/);
  assert.deepEqual(oauthMissingText({missing: []}), []);
  for (const state of ['unconfigured', 'configured', 'connected', 'expired', 'revoked']) assert.ok(OAUTH_STATE_LABEL[state], state);
});

test('app body trims and requires both values; return messages never echo a code or token', () => {
  assert.deepEqual(oauthAppBody({clientId: ' abc ', clientSecret: ' s3cret '}), {clientId: 'abc', clientSecret: 's3cret'});
  assert.throws(() => oauthAppBody({clientId: '', clientSecret: 'x'}));
  assert.throws(() => oauthAppBody({clientId: 'x', clientSecret: ' '}));
  assert.match(oauthReturnText('connected'), /Connected/);
  assert.match(oauthReturnText('denied'), /cancelled/);
  assert.match(oauthReturnText('failed', 'oauth_exchange_failed'), /refused/);
  assert.match(oauthReturnText('failed', 'invalid_schema'), /expired, was already used/);
  assert.match(oauthReturnText('failed', 'dependency_unavailable'), /could not be reached/);
  assert.match(oauthReturnText('failed', 'something-else'), /could not be completed/);
  assert.ok(!oauthReturnText('failed', 'code=abc&token=x').includes('abc'));
  assert.equal(oauthReturnText('code=abc'), '');
});

test('revocation the provider did not confirm is said in plain words; the return parameters leave the route and nothing else changes', () => {
  assert.match(oauthRevocationText({revocation: 'failed'}), /could not revoke access at the provider/);
  assert.match(oauthRevocationText({revocation: 'unsupported'}), /no revocation API/);
  assert.equal(oauthRevocationText({revocation: 'revoked'}), '');
  assert.equal(stripOAuthParams('#/data-ingestion?source=datacube-google-drive&connection=c1&oauth=connected'), '#/data-ingestion?source=datacube-google-drive&connection=c1');
  assert.equal(stripOAuthParams('#/data-ingestion?oauth=failed&reason=invalid_schema'), '#/data-ingestion');
  assert.equal(stripOAuthParams('#/data-ingestion'), '#/data-ingestion');
});

test('a spec the runtime cannot run leaves its card off with the reason from the spec; the others stay on', async () => {
  const state = managedState({enabled: true, items: [
    {spec: restSpec, enabled: true, reason: null},
    {spec: {id: 'databricks-notion', runtime: 'custom', auth: {kind: 'bearer'}, unavailable: 'Pages are read with POST bodies.'}, enabled: false, reason: 'runtime_unavailable'},
  ]});
  assert.deepEqual(state.ids, ['databricks-github']);
  assert.deepEqual(state.unavailable, {'databricks-notion': 'Not available in this installation: Pages are read with POST bodies.'});
  const {sourceMatches} = await import('../src/components/ingestion-index.js');
  const cards = sourceMatches('', {managed: state}).flatMap(group => group.items);
  const notion = cards.find(card => card.id === 'databricks-notion');
  assert.equal(notion.active, false);
  assert.equal(notion.reason, 'Not available in this installation: Pages are read with POST bodies.');
  assert.equal(cards.find(card => card.id === 'databricks-github').active, true);
});
