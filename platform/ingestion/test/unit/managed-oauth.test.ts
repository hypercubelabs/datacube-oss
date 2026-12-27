// OAuth U2M of managed connectors (DAT-248, slice 4): spec rules, fixed installation redirect, signed state, PKCE and URL authorization.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedConnectorSpec } from '@datacube/contracts-ts';
import { parseCustomConnectorSpec } from '../../../api/src/ingestion/custom-spec.ts';
import { authorizationUrl, challengeOf, isWorkspaceAdmin, mac, parseState, redirectUriOf, stateBinding, stateMatches, verifierOf } from '../../src/managed-oauth.ts';
import { managedCredentialMissing, managedRestPreset, managedRuntimeConfig } from '../../src/managed-rest.ts';
import { managedSpecFileName, managedSpecProblems, managedSpecs } from '../../src/managed-specs.ts';

const spec = (id: string): ManagedConnectorSpec => structuredClone(managedSpecs().find(s => s.id === id)!);
const bad = (patch: (s: ManagedConnectorSpec) => void, expected: RegExp, base = 'databricks-google-drive') => { const s = spec(base); patch(s); assert.match(managedSpecProblems(s).join(';'), expected); };

test('every OAuth spec in the repository: runtime oauth-rest, one secret field (token), endpoints on declared egress domains', () => {
  for (const s of managedSpecs().filter(x => x.auth.kind === 'oauth_u2m')) {
    assert.equal(s.runtime, 'oauth-rest', s.id);
    assert.deepEqual(managedSpecProblems(s, managedSpecFileName(s.id)), [], s.id);
    assert.deepEqual(s.auth.fields.filter(f => f.secret).map(f => f.name), ['token'], s.id);
    assert.ok(s.auth.oauth!.scopes.length >= 1, s.id);
    for (const url of [s.auth.oauth!.authorizeUrl, s.auth.oauth!.tokenUrl, s.auth.oauth!.revokeUrl ?? s.auth.oauth!.tokenUrl]) assert.ok(url.startsWith('https://'), s.id);
  }
});

test('spec rules: oauth host outside the egress list, revoke mismatch, protocol params and connection-level app fields are refused', () => {
  bad(s => { s.auth.oauth!.tokenUrl = 'https://evil.example.invalid/token'; }, /tokenUrl must be https on a declared egress domain/);
  bad(s => { s.auth.oauth!.authorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth?x=1'; }, /authorizeUrl must be https/);
  bad(s => { s.auth.oauth!.revoke = 'none'; }, /revokeUrl must match revoke kind/);
  bad(s => { s.auth.oauth!.revoke = 'basic_delete'; }, /needs \{client_id\}/);
  bad(s => { s.auth.oauth!.authorizeParams.push({ name: 'redirect_uri', value: 'https://evil.example.invalid' }); }, /clash with the protocol parameters/);
  bad(s => { s.auth.fields.push({ name: 'client_secret', label: 'x', secret: true, required: true, pattern: null }); }, /client_secret is not allowed/);
  bad(s => { s.auth.fields = [{ name: 'access_token', label: 'x', secret: true, required: true, pattern: null }]; }, /needs field token/);
  bad(s => { s.runtime = 'rest'; }, /oauth-rest and auth oauth_u2m go together/);
  bad(s => { s.auth.oauth = null; }, /needs oauth settings/);
  bad(s => { s.auth = { ...s.auth, kind: 'bearer' }; }, /oauth settings only with auth oauth_u2m/);
});

test('the connection only knows the token field (never required in the definition); the runtime sees a plain bearer; missing token parks the connection', () => {
  const drive = spec('databricks-google-drive'), salesforce = spec('databricks-salesforce');
  assert.deepEqual(parseCustomConnectorSpec(managedRestPreset(drive).connectionSpec).parameters.map(p => [p.name, p.secret, p.required]), [['token', true, false]]);
  assert.deepEqual(parseCustomConnectorSpec(managedRestPreset(salesforce).connectionSpec).parameters.map(p => [p.name, p.secret, p.required]), [['base_url', false, true], ['token', true, false]]);
  assert.equal(managedRuntimeConfig(drive, {}).auth.kind, 'bearer');
  assert.equal(managedRuntimeConfig(salesforce, { base_url: 'https://acme.my.salesforce.com' }).host, 'acme.my.salesforce.com');
  assert.equal(managedCredentialMissing(drive, []), true);
  assert.equal(managedCredentialMissing(drive, ['token']), false);
});

test('redirect_uri is fixed by the installation origin: https, or http only on loopback; never with path, query or credentials', () => {
  assert.equal(redirectUriOf('https://datacube.example.invalid'), 'https://datacube.example.invalid/v1/managed-connectors/oauth/callback');
  assert.equal(redirectUriOf('http://127.0.0.1:8470'), 'http://127.0.0.1:8470/v1/managed-connectors/oauth/callback');
  for (const origin of [null, '', 'http://datacube.example.invalid', 'https://datacube.example.invalid/app', 'https://datacube.example.invalid/?x=1', 'https://u:p@datacube.example.invalid', 'ftp://x', 'lixo']) assert.equal(redirectUriOf(origin), null, String(origin));
});

test('state: nonce.exp.mac bound to tenant, workspace, connection and person; tampering any part breaks the MAC; PKCE S256 derives from the vault key', () => {
  const key = 'chave-sintetica', binding = { tenantId: 't', workspaceId: 'w', connectionId: 'c', subjectId: 'ana', nonce: 'n'.repeat(32), exp: 1_900_000_000 };
  const given = mac(key, stateBinding(binding));
  assert.ok(stateMatches(key, stateBinding(binding), given));
  for (const patch of [{ subjectId: 'bob' }, { connectionId: 'other' }, { workspaceId: 'w2' }, { tenantId: 't2' }, { exp: binding.exp + 1 }] as const) assert.ok(!stateMatches(key, stateBinding({ ...binding, ...patch }), given), JSON.stringify(patch));
  assert.ok(!stateMatches('outra-chave', stateBinding(binding), given));
  const parsed = parseState(`${binding.nonce}.${binding.exp}.${given}`);
  assert.deepEqual(parsed, { nonce: binding.nonce, exp: binding.exp, given });
  for (const value of [undefined, '', 'a.b', `${binding.nonce}.${binding.exp}`, `short.${binding.exp}.${given}`, `${binding.nonce}.x.${given}`, `${binding.nonce}.${binding.exp}.${given}.extra`]) assert.equal(parseState(value), null, String(value));
  const verifier = verifierOf(key, binding.nonce);
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.match(challengeOf(verifier), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(verifierOf(key, 'm'.repeat(32)), verifier);
});

test('authorization URL: provider endpoint from the spec, scopes joined by the spec separator, fixed params, never a secret', () => {
  const drive = spec('databricks-google-drive');
  const url = new URL(authorizationUrl(drive, { authorize: drive.auth.oauth!.authorizeUrl, token: drive.auth.oauth!.tokenUrl, revoke: null }, { clientId: 'cid', redirectUri: 'https://x.example.invalid/v1/managed-connectors/oauth/callback', state: 'st', challenge: 'ch' }));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual([...url.searchParams.entries()].sort(), [['access_type', 'offline'], ['client_id', 'cid'], ['code_challenge', 'ch'], ['code_challenge_method', 'S256'], ['prompt', 'consent'], ['redirect_uri', 'https://x.example.invalid/v1/managed-connectors/oauth/callback'], ['response_type', 'code'], ['scope', 'https://www.googleapis.com/auth/drive.readonly'], ['state', 'st']]);
  const jira = spec('databricks-jira');
  assert.equal(new URL(authorizationUrl(jira, { authorize: jira.auth.oauth!.authorizeUrl, token: jira.auth.oauth!.tokenUrl, revoke: null }, { clientId: 'cid', redirectUri: 'https://x.example.invalid/cb', state: 'st', challenge: 'ch' })).searchParams.get('scope'), 'offline_access read:jira-work read:jira-user');
});

test('only a workspace admin (not a delegate) connects', () => {
  const principal = { tenantId: 't', workspaceId: 'w', subjectId: 'ana', subjectKind: 'human', groups: ['admin'], purpose: 'x', sessionExpiresAt: new Date().toISOString() } as const;
  assert.equal(isWorkspaceAdmin({ principal } as never), true);
  assert.equal(isWorkspaceAdmin({ principal: { ...principal, groups: [] } } as never), false);
  assert.equal(isWorkspaceAdmin({ principal, delegate: { kind: 'service' } } as never), false);
});
