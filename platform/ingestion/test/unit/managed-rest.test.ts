// Runtime rest managed connector (DAT-248, slice 3): spec → internal definition, derived destination, runtime configuration and closed codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedConnectorSpec } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import { parseCustomConnectorSpec } from '../../../api/src/ingestion/custom-spec.ts';
import { PAUSE_AFTER_FAILURES, scheduleStateAfter } from '../../src/custom-schedules.ts';
import { managedBase, managedCredentialMissing, managedDestination, managedFailureCode, managedRestDigest, managedRestPreset, managedRuntimeConfig, managedSourceName, managedSpecOf } from '../../src/managed-rest.ts';
import { managedSpecFileName, managedSpecProblems, managedSpecs } from '../../src/managed-specs.ts';

const spec = (id: string) => managedSpecs().find(s => s.id === id)!;
const rest = () => structuredClone(spec('databricks-github'));

test('every rest spec in the repository is valid and names a short internal source', () => {
  const ids = managedSpecs().filter(s => s.runtime === 'rest').map(s => s.id);
  // Slice 8 added specs rest; the full list per card is in managed-specs-saas.test.ts.
  const before = ['databricks-anthropic', 'databricks-github', 'databricks-hubspot', 'databricks-openai', 'databricks-pagerduty', 'databricks-zendesk-support'];
  assert.deepEqual(ids.filter(id => before.includes(id)), before);
  // Slice 4: OAuth U2M run on the same generic runtime (oauth-rest).
  const oauthBefore = ['databricks-confluence', 'databricks-gmail', 'databricks-google-drive', 'databricks-jira', 'databricks-outlook', 'databricks-salesforce', 'databricks-sharepoint'];
  assert.deepEqual(managedSpecs().filter(s => s.runtime === 'oauth-rest').map(s => s.id).filter(id => oauthBefore.includes(id)), oauthBefore);
  for (const s of managedSpecs()) {
    assert.deepEqual(managedSpecProblems(s, managedSpecFileName(s.id)), [], s.id);
    if (s.runtime === 'rest') assert.match(managedSourceName(s.id), /^datacube_managed_[a-z0-9_]{1,46}$/, s.id);
  }
  assert.equal(managedSourceName('databricks-zendesk-support'), 'datacube_managed_databricks_zendesk_support');
});

test('the internal definition carries the spec fields; secrets are never required in it, and base_url only when the spec does not fix the base', () => {
  const github = managedRestPreset(spec('databricks-github'));
  assert.equal(github.sourceName, 'datacube_managed_databricks_github');
  assert.equal(github.displayName, 'GitHub');
  const parsed = parseCustomConnectorSpec(github.connectionSpec);
  assert.deepEqual(parsed.parameters.map(p => [p.name, p.secret, p.required]), [['token', true, false]]);
  const zendesk = parseCustomConnectorSpec(managedRestPreset(spec('databricks-zendesk-support')).connectionSpec);
  assert.deepEqual(zendesk.parameters.map(p => [p.name, p.secret, p.required]), [['base_url', false, true], ['username', false, true], ['password', true, false]]);
  assert.deepEqual(zendesk.externalOptions, []);
  const definition = { source_name: github.sourceName, source_digest: managedRestDigest };
  assert.equal(managedSpecOf(definition)?.id, 'databricks-github');
  assert.equal(managedSpecOf({ ...definition, source_digest: 'sha256:' + 'b'.repeat(64) }), null, 'another source is not runtime of this version');
  assert.equal(managedSpecOf({ source_name: 'orders', source_digest: managedRestDigest }), null);
  assert.equal(managedSpecOf({ source_name: 'datacube_managed_community_fhir_r4', source_digest: managedRestDigest }), null, 'preset custom is not rest');
});

test('the destination is derived from the spec: https only, declared domain only, spec port; base_url is refused outside that', () => {
  assert.deepEqual(managedDestination(spec('databricks-github'), {}), { host: 'api.github.com', port: 443, tls: true });
  assert.deepEqual(managedBase(spec('databricks-github'), { base_url: 'https://evil.test' }), { host: 'api.github.com', port: 443, basePath: '' }, 'fixed base ignores what the connection brings');
  const zendesk = spec('databricks-zendesk-support');
  assert.deepEqual(managedDestination(zendesk, { base_url: 'https://acme.zendesk.com' }), { host: 'acme.zendesk.com', port: 443, tls: true });
  assert.deepEqual(managedBase(zendesk, { base_url: 'https://Acme.zendesk.com/' }), { host: 'acme.zendesk.com', port: 443, basePath: '' });
  assert.deepEqual(managedBase(zendesk, { base_url: 'https://acme.zendesk.com:443/api' }), { host: 'acme.zendesk.com', port: 443, basePath: '/api' });
  const refused = ['http://acme.zendesk.com', 'https://zendesk.com', 'https://acme.zendesk.com.evil.test', 'https://evil.test/acme.zendesk.com', 'https://acme.zendesk.com:8443', 'https://u:p@acme.zendesk.com',
    'https://acme.zendesk.com/?x=1', 'https://acme.zendesk.com/#f', 'https://127.0.0.1', 'https://[::1]', 'https://acme.zendesk.com/a/../b', 'https://acme.zendesk.com/%2e%2e/x', 'ftp://acme.zendesk.com', 'acme.zendesk.com', ''];
  for (const base of refused) assert.throws(() => managedDestination(zendesk, { base_url: base }), (e: unknown) => e instanceof Refusal && e.status === 400 && e.details[0]?.field === 'base_url', base);
  assert.throws(() => managedDestination(zendesk, {}), (e: unknown) => e instanceof Refusal && e.details[0]?.reason === 'required');
  const custom = rest(); custom.egress = { kind: 'domains', domains: ['api.acme-custom.com'], port: 8443 }; custom.baseUrl = 'https://api.acme-custom.com:8443';
  assert.deepEqual(managedSpecProblems(custom), []);
  assert.deepEqual(managedDestination(custom, {}), { host: 'api.acme-custom.com', port: 8443, tls: true });
});

test('the runtime configuration carries the spec and the base, never a credential value', () => {
  const config = managedRuntimeConfig(spec('databricks-zendesk-support'), { base_url: 'https://acme.zendesk.com', username: 'ana@acme.test/token', password: 'credential-synthetic' });
  const text = JSON.stringify(config);
  assert.ok(!text.includes('credential-synthetic') && !text.includes('ana@acme.test'));
  assert.equal(config.host, 'acme.zendesk.com');
  assert.equal(config.auth.kind, 'basic');
  assert.equal(config.objects[0]!.pagination.nextPath, 'meta.after_cursor');
  assert.deepEqual(config.objects[0]!.columns[0], { name: 'id', type: 'integer', nullable: false, path: null });
  const anthropic = managedRuntimeConfig(spec('databricks-anthropic'), {});
  assert.deepEqual(anthropic.auth, { kind: 'api_key', apiKeyIn: 'header', apiKeyName: 'x-api-key', apiKeyPrefix: null, tokenPath: null });
  assert.deepEqual(anthropic.headers, [{ name: 'anthropic-version', value: '2023-06-01' }]);
  assert.equal(anthropic.objects[0]!.cursorStart, '2025-01-01T00:00:00Z');
  assert.deepEqual(anthropic.objects[0]!.query, [{ name: 'bucket_width', value: '1d' }]);
});

test('credential missing, closed failure codes and the pause rule', () => {
  assert.equal(managedCredentialMissing(spec('databricks-github'), []), true);
  assert.equal(managedCredentialMissing(spec('databricks-github'), ['token']), false);
  assert.equal(managedCredentialMissing(spec('databricks-zendesk-support'), ['other']), true);
  assert.equal(managedFailureCode({ message: 'The function raised CredentialRejected.' } as never), 'credential_rejected');
  assert.equal(managedFailureCode({ message: 'The function raised EgressDenied.' } as never), 'egress_denied');
  assert.equal(managedFailureCode({ message: 'The function raised ProviderUnreachable.' } as never), 'provider_unreachable');
  assert.equal(managedFailureCode({ message: 'The function raised ValueError.' } as never), null);
  assert.equal(managedFailureCode({ message: 'CredentialRejected: token=credential-synthetic' } as never), null, 'only the exact shape of the worker');
  assert.equal(managedFailureCode(null), null);
  assert.equal(PAUSE_AFTER_FAILURES, 5);
  assert.deepEqual([0, 1, 4, 5, 6].map(scheduleStateAfter), ['active', 'active', 'active', 'paused', 'paused']);
});

test('rest rules: auth fields by kind, base on a declared domain, objects with columns and pagination that the runtime can follow', () => {
  const bad = (patch: (s: ManagedConnectorSpec) => void, reason: RegExp) => { const s = rest(); patch(s); assert.match(managedSpecProblems(s).join(';'), reason); };
  bad(s => { s.egress = { kind: 'destination', domains: [] }; }, /rest requires egress domains/);
  bad(s => { s.id = 'Datacube.GitHub'; s.connector = 'managed:Databricks.GitHub'; }, /lowercase/);
  bad(s => { s.auth = { ...s.auth, kind: 'basic', fields: [{ name: 'username', label: 'u', secret: false, required: true, pattern: null }, { name: 'token', label: 't', secret: true, required: true, pattern: null }] }; }, /needs field password/);
  bad(s => { s.auth = { ...s.auth, kind: 'api_key', fields: [{ name: 'api_key', label: 'k', secret: true, required: true, pattern: null }] }; }, /needs apiKeyIn and apiKeyName/);
  bad(s => { s.auth = { ...s.auth, kind: 'client_credentials', fields: [{ name: 'client_id', label: 'i', secret: false, required: true, pattern: null }, { name: 'client_secret', label: 's', secret: true, required: true, pattern: null }] }; }, /needs tokenPath/);
  bad(s => { s.auth = { ...s.auth, apiKeyName: 'x' }; }, /only with auth api_key/);
  bad(s => { s.auth = { ...s.auth, kind: 'oauth_u2m' }; }, /oauth-rest and auth oauth_u2m go together/);
  bad(s => { s.baseUrl = 'https://evil.test'; }, /declared domain/);
  bad(s => { s.baseUrl = 'https://api.github.com:8443'; }, /declared domain and port/);
  bad(s => { s.baseUrl = 'https://api.github.com/x?y=1'; }, /baseUrl/);
  bad(s => { s.baseUrl = null; s.auth.fields.push({ name: 'base_url', label: 'b', secret: false, required: false, pattern: null }); }, /base_url must be required/);
  bad(s => { s.auth.fields.push({ name: 'base_url', label: 'b', secret: false, required: true, pattern: null }); }, /not allowed with a fixed baseUrl/);
  bad(s => { s.objects = []; }, /at least one object/);
  bad(s => { s.objects[0]!.columns = []; }, /needs columns/);
  bad(s => { s.objects[0]!.path = 'user/repos'; }, /path starting with/);
  bad(s => { s.objects[1]!.cursorField = 'nope'; }, /cursorField must be a column/);
  bad(s => { s.objects[0]!.primaryKeys = ['nope']; }, /primaryKeys must be columns/);
  bad(s => { s.objects[0]!.ingestionType = 'cdc'; }, /snapshot and append/);
  bad(s => { s.objects[0]!.pagination = { kind: 'cursor', param: 'after', limitParam: null, nextPath: null, pageSize: null }; }, /cursor needs nextPath/);
  bad(s => { s.objects[0]!.pagination = { kind: 'offset', param: 'offset', limitParam: 'limit', nextPath: null, pageSize: null }; }, /offset needs pageSize/);
  bad(s => { s.objects[0]!.pagination = { kind: 'link', param: 'x', limitParam: null, nextPath: null, pageSize: null }; }, /pagination param must match/);
  bad(s => { s.objects[0]!.pagination = { kind: 'page', param: 'p', limitParam: 'n', nextPath: 'x', pageSize: 10 }; }, /nextPath only with/);
  bad(s => { s.objects[1]!.query = [{ name: 'since', value: 'x' }]; }, /query names clash/);
  bad(s => { s.objects[0]!.cursorParam = 'since'; }, /cursorParam only with append/);
  bad(s => { s.objects[0]!.columns = [{ name: 'a b', type: 'string', nullable: true, path: null }]; }, /invalid column names/);
});
