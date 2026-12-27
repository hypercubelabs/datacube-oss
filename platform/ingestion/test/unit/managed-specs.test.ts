import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValid } from '@datacube/contracts-ts';
import type { ManagedConnectorSpec } from '@datacube/contracts-ts';
import { managedRegistry, managedSpecFileName, managedSpecProblems, managedSpecs, parseManagedSpecs } from '../../src/managed-specs.ts';

const base = (): ManagedConnectorSpec => structuredClone(managedSpecs().find(s => s.id === 'community-fhir-r4')!);
// Spec rest minimum valid: auth bearer with field `token`, base_url on connection (joker domain), an object with columns and cursor.
const rest = (): ManagedConnectorSpec => ({
  ...base(), id: 'acme-orders', connector: 'managed:acme-orders', runtime: 'rest', preset: null, egress: { kind: 'domains', domains: ['api.acme.com', '*.acme.com'] },
  auth: { kind: 'bearer', fields: [{ name: 'base_url', label: 'Base URL', secret: false, required: true, pattern: null }, { name: 'token', label: 'Token', secret: true, required: true, pattern: null }] },
  objects: [{ name: 'orders', path: '/v1/orders', method: 'GET', pagination: { kind: 'cursor', param: 'cursor', limitParam: 'limit', nextPath: 'meta.next', pageSize: 100 }, cursorField: 'updated_at', ingestionType: 'append', primaryKeys: ['id'],
    columns: [{ name: 'id', type: 'integer', nullable: false, path: null }, { name: 'updated_at', type: 'timestamp', nullable: false, path: null }] }],
});

test('every spec in the repository is valid, named by its file and covers the connectors that already have a backend', () => {
  const ids = managedSpecs().map(s => s.id);
  // The specs prior to the 8th slice remain present; the full list per card is in managed-specs-saas.test.ts.
  const first = ['community-custom-connector', 'community-dicomweb-vna-pacs', 'community-fhir-r4', 'community-hl7-v2', 'databricks-anthropic', 'databricks-apache-kafka', 'databricks-confluence', 'databricks-github', 'databricks-gmail', 'databricks-google-drive', 'databricks-hubspot', 'databricks-jira', 'databricks-openai', 'databricks-outlook', 'databricks-pagerduty', 'databricks-salesforce', 'databricks-sharepoint', 'databricks-zendesk-support'];
  assert.deepEqual(first.filter(id => !ids.includes(id)), []);
  assert.deepEqual(ids, [...ids].sort());
  for (const s of managedSpecs()) { assert.ok(isValid('ManagedConnectorSpec', s)); assert.deepEqual(managedSpecProblems(s, managedSpecFileName(s.id)), []); assert.equal(s.connector, 'managed:' + s.id); }
  assert.deepEqual(managedSpecs().find(s => s.id === 'community-fhir-r4')!.auth.fields.filter(f => f.secret).map(f => f.name), ['bearer_token']);
  assert.deepEqual(managedSpecs().filter(s => s.runtime === 'rest' && s.group === 'databricks' && first.includes(s.id)).map(s => s.auth.kind), ['api_key', 'bearer', 'bearer', 'bearer', 'api_key', 'basic']);
  assert.deepEqual(managedSpecs().find(s => s.id === 'community-dicomweb-vna-pacs')!.auth.fields.filter(f => f.secret).map(f => f.name), ['password', 'token']);
});

test('a rest spec with domains, pagination and cursor is accepted', () => {
  assert.deepEqual(managedSpecProblems(rest()), []);
  assert.equal(parseManagedSpecs([{ value: rest() }]).length, 1);
});

test('invalid specs are refused with the id and the reason, never the content', () => {
  const bad = (patch: (s: ManagedConnectorSpec) => void, reason: RegExp) => { const s = rest(); patch(s); assert.match(managedSpecProblems(s).join(';'), reason); };
  bad(s => { s.connector = 'managed:other'; }, /managed:<id>/);
  bad(s => { s.auth.kind = 'none'; }, /auth none cannot declare secret/);
  bad(s => { s.auth.fields = s.auth.fields.map(f => ({ ...f, secret: false })); }, /needs a secret field/);
  bad(s => { s.auth.fields.push({ ...s.auth.fields[1]! }); }, /duplicate field names/);
  bad(s => { s.egress.domains = []; }, /egress domains/);
  bad(s => { s.egress = { kind: 'domains', domains: ['*'] }; }, /named host/);
  bad(s => { s.egress = { kind: 'domains', domains: ['10.0.0.1'] }; }, /named host/);
  bad(s => { s.egress = { kind: 'destination', domains: ['api.acme.com'] }; }, /egress domains/);
  bad(s => { s.preset = 'fhir-r4'; }, /preset requires runtime custom/);
  bad(s => { s.objects[0]!.pagination.param = null; }, /pagination param/);
  { const s = rest(); s.objects[0]!.pagination = { kind: 'link', param: null, limitParam: null, nextPath: null, pageSize: null }; assert.deepEqual(managedSpecProblems(s), [], 'link pagination has no param'); }
  bad(s => { s.objects[0]!.cursorField = null; }, /append needs cursorField/);
  bad(s => { s.objects[0]!.ingestionType = 'cdc'; s.objects[0]!.primaryKeys = []; }, /cdc needs primaryKeys/);
  bad(s => { s.mode = 'federation'; }, /federation requires/);
  assert.throws(() => parseManagedSpecs([{ file: 'x', value: { ...rest(), mode: 'streaming' } }]), /spec x does not match the contract/);
  assert.throws(() => parseManagedSpecs([{ file: 'other', value: rest() }]), /spec other: id differs/);
  assert.throws(() => parseManagedSpecs([{ value: rest() }, { value: rest() }]), /duplicate id/);
  assert.throws(() => parseManagedSpecs([{ value: { ...rest(), auth: { ...rest().auth, fields: [{ ...rest().auth.fields[1]!, name: 'token-sentinel-value', extra: 'credential-synthetic' }] } } }]), (e: Error) => !e.message.includes('credential-synthetic'));
});

test('the registry lists every spec, enabled only with the module on, and carries no secret value', () => {
  const on = managedRegistry(true), off = managedRegistry(false);
  assert.ok(isValid('ManagedConnectorRegistry', on) && isValid('ManagedConnectorRegistry', off));
  assert.equal(on.items.length, managedSpecs().length);
  // Spec unavailable (slice 8) is disabled with runtime motive, whether the module is turned on or not.
  const live = (i: { spec: ManagedConnectorSpec }) => (i.spec.unavailable ?? null) === null;
  assert.ok(on.items.filter(live).every(i => i.enabled && i.reason === null));
  assert.ok(!off.enabled && off.items.filter(live).every(i => !i.enabled && i.reason === 'module_disabled'));
  for (const r of [on, off]) assert.ok(r.items.filter(i => !live(i)).every(i => !i.enabled && i.reason === 'runtime_unavailable'));
  const files = managedSpecs().map(s => readFileSync(new URL('../../src/managed-specs/' + managedSpecFileName(s.id) + '.json', import.meta.url), 'utf8')).join('');
  // sk-...: provider key; id datacube-zendesk-support contains "sk-" within a word and does not count.
  assert.ok(!/credential|(^|[^a-z])sk-[a-z0-9_-]{8,}|token":\s*"/i.test(files.replace(/"name": "token"/g, '').replace(/client_credentials/g, '')));
});

test('egress domains refuse every IP form, local names, special suffixes and wildcard DNS services', () => {
  const refused = ['127.0.0.1', '0x7f.1', '0x7f.0.0.1', '0177.0.0.1', '2130706433', '127.1', '10.0.0.1', '[::1]', '::1', '2001:db8::1', 'localhost', 'foo.localhost', '*.localhost',
    'printer.local', 'svc.internal', 'router.lan', 'x.home.arpa', '1.0.0.127.in-addr.arpa', 'api.test', '169.254.169.254.nip.io', '10.0.0.1.sslip.io', 'a.xip.io', 'x.localtest.me', 'x.lvh.me',
    'foo_bar.example.com', 'a..example.com', 'example.com.', '.example.com', 'api.example.123', 'api.0x10', '-a.example.com', 'API.example.com', 'com', '*.com'];
  for (const d of refused) { const s = rest(); s.egress = { kind: 'domains', domains: [d] }; assert.notDeepEqual(managedSpecProblems(s), [], d + ' was accepted'); }
  for (const d of ['api.acme.com', '*.acme.com', 'login.microsoftonline.com', 'a-b.c9.example.co.uk']) { const s = rest(); s.egress = { kind: 'domains', domains: [d] }; assert.deepEqual(managedSpecProblems(s), [], d + ' was refused'); }
});

test('a field that looks like a secret must be secret, with any auth kind; a field cannot carry a default value', () => {
  const basic = rest(); basic.auth = { kind: 'basic', fields: [{ name: 'password', label: 'Password', secret: false, required: true, pattern: null }] };
  assert.match(managedSpecProblems(basic).join(';'), /password looks like a secret/);
  const bearer = rest(); bearer.auth.fields = [{ name: 'api_key', label: 'Key', secret: true, required: true, pattern: null }, { name: 'refresh_token', label: 'Refresh', secret: false, required: false, pattern: null }];
  assert.match(managedSpecProblems(bearer).join(';'), /refresh_token looks like a secret/);
  for (const name of ['client_secret', 'private_key', 'bearer', 'token', 'secret']) { const s = rest(); s.auth.fields = [{ name, label: name, secret: false, required: true, pattern: null }, { name: 'other_key', label: 'x', secret: true, required: false, pattern: null }]; assert.match(managedSpecProblems(s).join(';'), /looks like a secret/, name); }
  const none = rest(); none.auth = { kind: 'none', fields: [{ name: 'token', label: 'Token', secret: false, required: false, pattern: null }] };
  assert.match(managedSpecProblems(none).join(';'), /looks like a secret/);
  const onlyPublic = rest(); onlyPublic.auth = { kind: 'basic', fields: [{ name: 'username', label: 'User', secret: false, required: true, pattern: null }] };
  assert.match(managedSpecProblems(onlyPublic).join(';'), /needs a secret field/);
  for (const key of ['default', 'defaultValue', 'value']) {
    const s = rest(); s.auth.fields = s.auth.fields.map(f => ({ ...f, [key]: 'credential-synthetic' }));
    assert.equal(isValid('ManagedConnectorSpec', s), false, key + ' accepted in a field');
    assert.throws(() => parseManagedSpecs([{ value: s }]), (e: Error) => /does not match the contract/.test(e.message) && !e.message.includes('credential-synthetic'));
  }
});
