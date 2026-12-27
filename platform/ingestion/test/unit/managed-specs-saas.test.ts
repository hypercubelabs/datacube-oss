// Connector drawing 8 (DAT-248): a spec per CON-09, CON-10, CON-11 and CON-15 card. Each spec or spin on the rest/oauth-rest runtime, or is unavailable
// with motive. Nothing here calls the network: just the spec, the egress and the connection base.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedConnectorSpec } from '@datacube/contracts-ts';
import { hostListed } from '../../../ai/router/src/egress.ts';
import { managedBase } from '../../src/managed-rest.ts';
import { managedRegistry, managedSpecFileName, managedSpecProblems, managedSpecs } from '../../src/managed-specs.ts';

const d = (...names: string[]) => names.map(n => 'databricks-' + n);
const c = (...names: string[]) => names.map(n => 'community-' + n);
const CON09 = d('salesforce', 'zendesk-support', 'hubspot', 'jira', 'confluence', 'servicenow', 'smartsheet', 'aha', 'celigo', 'pendo', 'sendgrid', 'shopify', 'square', 'google-workspace',
  'dynamics-365', 'netsuite', 'sap-business-data-cloud', 'workday-hcm', 'workday-reports', 'veeva-vault', 'anaplan', 'monday-com', 'notion', 'workiva', 'zip', 'zoho-books', 'anysphere-organization');
const CON10 = d('google-ads', 'meta-ads', 'tiktok-ads', 'linkedin-ads', 'reddit-ads', 'marketo', 'salesforce-marketing-cloud', 'amplitude', 'google-analytics-raw-data');
const CON11 = d('netskope-logs', 'wiz-audit-logs', 'anysphere-audit-logs', 'atlassian-audit-logs', 'strac', 'verkada', 'pagerduty');
const CON15 = c('actitime', 'azure-data-manager-for-energy-adme-osdu', 'amplitude', 'appsflyer', 'azure-devops', 'collibra', 'github', 'gmail', 'google-analytics-aggregated-data', 'google-sheets-and-docs',
  'mailchimp', 'microsoft-purview', 'microsoft-teams', 'mixpanel', 'osi-pi', 'palantir-foundry', 'qualtrics', 'remberg', 'sap-successfactors', 'shopify', 'surveymonkey', 'youtube', 'zoho-crm');
const byId = new Map(managedSpecs().map(s => [s.id, s]));
const spec = (id: string): ManagedConnectorSpec => byId.get(id)!;
const unavailable = (s: ManagedConnectorSpec) => (s.unavailable ?? null) !== null;

test('every card of CON-09, CON-10, CON-11 and CON-15 has a spec that passes the framework validation', () => {
  assert.equal(CON10.length, 9);
  assert.equal(CON11.length, 7);
  assert.equal(CON15.length, 23);
  for (const id of [...CON09, ...CON10, ...CON11, ...CON15]) {
    const s = byId.get(id);
    assert.ok(s, id + ' has no spec');
    assert.deepEqual(managedSpecProblems(s, managedSpecFileName(id)), [], id);
    assert.equal(s.mode, 'ingestion');
  }
});

test('a connector the REST runtime cannot run says why, has no objects, and the registry shows it disabled with the reason', () => {
  const off = managedSpecs().filter(unavailable);
  assert.ok(off.length > 0);
  for (const s of off) {
    assert.equal(s.runtime, 'custom', s.id);
    assert.equal(s.preset, null, s.id);
    assert.deepEqual(s.objects, [], s.id);
    assert.ok(s.unavailable!.length >= 20 && s.unavailable!.length <= 240 && /[.]$/.test(s.unavailable!), s.id + ': reason');
  }
  for (const enabled of [true, false]) for (const item of managedRegistry(enabled).items.filter(i => unavailable(i.spec))) assert.deepEqual([item.enabled, item.reason], [false, 'runtime_unavailable'], item.spec.id);
  // Executable Spec does not carry motive, and runtime only accepts rest or oauth-rest with objects.
  for (const s of managedSpecs().filter(x => !unavailable(x) && (x.runtime === 'rest' || x.runtime === 'oauth-rest'))) assert.ok(s.objects.length >= 1 && s.objects.length <= 5, s.id);
  assert.equal(managedSpecProblems({ ...spec('databricks-notion'), runtime: 'rest' }).some(p => /unavailable needs runtime custom/.test(p)), true);
  assert.equal(managedSpecProblems({ ...spec('databricks-notion'), unavailable: '  ' }).some(p => /unavailable needs/.test(p)), true);
});

test('the egress domains of each new spec match its base URL and its OAuth hosts', () => {
  for (const id of [...CON09, ...CON10, ...CON11, ...CON15]) {
    const s = spec(id);
    if (unavailable(s)) continue;
    assert.equal(s.egress.kind, 'domains', id);
    const fixed = s.baseUrl ?? null;
    if (fixed !== null) {
      assert.ok(fixed.startsWith('https://') && hostListed(s.egress.domains, new URL(fixed).hostname), id + ': baseUrl host is not in the egress domains');
      assert.equal(managedBase(s, {}).host, new URL(fixed).hostname, id);
    } else {
      // The connection brings base_url: the field label gives the example address, and it has to fall into the domains (<field> turns "acme").
      const field = s.auth.fields.find(f => f.name === 'base_url')!;
      const example = /https:\/\/[^,)]+/.exec(field.label)![0].replace(/<[^>]+>/g, 'acme');
      const base = managedBase(s, { base_url: example });
      assert.ok(hostListed(s.egress.domains, base.host), id + ': example host is not in the egress domains');
    }
    const oauth = s.auth.oauth ?? null;
    if (oauth !== null) for (const url of [oauth.authorizeUrl, oauth.tokenUrl, oauth.revokeUrl ?? null]) if (url !== null) assert.ok(hostListed(s.egress.domains, new URL(url).hostname), id + ': OAuth host is not in the egress domains');
    for (const o of s.objects) assert.ok(o.path?.startsWith('/'), id + '/' + o.name);
  }
  // Those who are unavailable also declare only public domains of the provider (validated by the framework); only two do not have fixed domain.
  const noDomain = managedSpecs().filter(s => unavailable(s) && s.egress.kind !== 'domains').map(s => s.id);
  assert.deepEqual(noDomain, ['community-osi-pi', 'databricks-sap-business-data-cloud']);
});

test('secret fields are marked in every new spec and never carry a default value', () => {
  for (const id of [...CON09, ...CON10, ...CON11, ...CON15]) {
    const s = spec(id), secret = (name: string) => s.auth.fields.find(f => f.name === name)?.secret;
    const kind = s.auth.kind;
    if (kind === 'basic') assert.equal(secret('password'), true, id);
    if (kind === 'bearer' || kind === 'oauth_u2m') assert.equal(secret('token'), true, id);
    if (kind === 'api_key') assert.equal(secret('api_key'), true, id);
    if (kind === 'client_credentials') assert.equal(secret('client_secret'), true, id);
    if (kind === 'service_account_json') assert.equal(secret('service_account_json'), true, id);
    if (kind === 'key_pair') assert.deepEqual(s.auth.fields.filter(f => f.secret).map(f => f.name), ['consumer_secret', 'token_id', 'token_secret'], id);
    for (const f of s.auth.fields) {
      assert.deepEqual(Object.keys(f).sort(), ['label', 'name', 'pattern', 'required', 'secret'], id);
      if (/password|token|secret|api_key|credential|private_key/i.test(f.name)) assert.equal(f.secret, true, id + ': ' + f.name);
    }
    if (kind !== 'none') assert.ok(s.auth.fields.some(f => f.secret), id + ': no secret field');
  }
  // No OAuth connector declares client id or secret between connection fields.
  for (const s of managedSpecs().filter(x => x.auth.kind === 'oauth_u2m')) assert.deepEqual(s.auth.fields.filter(f => /client|refresh/.test(f.name)), [], s.id);
});

test('incremental objects have a cursor column the runtime can compare, and the keys are columns', () => {
  for (const id of [...CON09, ...CON10, ...CON11, ...CON15]) for (const o of spec(id).objects) {
    const names = (o.columns ?? []).map(x => x.name);
    assert.ok(o.primaryKeys.every(k => names.includes(k)), id + '/' + o.name + ': keys');
    if (o.ingestionType === 'append') {
      const column = o.columns!.find(x => x.name === o.cursorField)!;
      assert.equal(column.type === 'timestamp' || column.type === 'integer' || column.type === 'string', true, id + '/' + o.name);
    }
  }
});
