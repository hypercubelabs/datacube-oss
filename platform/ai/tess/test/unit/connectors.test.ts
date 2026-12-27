// DAT-207 T4.5b: the design of the adapters is read only, with domains and scopes closed (no seat).
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidSchema } from '@datacube/contracts-ts';
import { adapterDigest, familyOf, providers, readSpecs } from '../../src/connectors.ts';

const samples: Record<string, Record<string, unknown>> = {
  gmail_search_messages: { query: 'x' }, gmail_read_message: { messageId: 'm1' }, calendar_list_events: {}, calendar_read_event: { eventId: 'e1' }, drive_search_files: { query: 'x' }, drive_read_file: { fileId: 'f1' },
  slack_search_messages: { query: 'x' }, slack_list_channels: {}, slack_read_channel: { channelId: 'C0123456789' }, slack_read_thread: { channelId: 'C0123456789', threadTs: '1730000000.000100' },
  slack_list_direct_conversations: {}, slack_read_direct_messages: { channelId: 'D0123456789' }, slack_search_direct_messages: { query: 'x' }, m365_read_file: { fileId: 'DRV1' },
  m365_search_mail: { query: 'x' }, m365_read_mail: { messageId: 'AAMk1' }, m365_list_events: { timeMin: '2026-11-01T00:00:00Z', timeMax: '2026-11-02T00:00:00Z' }, m365_search_files: { query: 'x' },
  jira_search_issues: { jql: 'project = ACME' }, jira_read_issue: { issueKey: 'ACME-1' }, confluence_search: { query: 'x' }, confluence_read_page: { pageId: '123' },
  github_search_repos: { query: 'x' }, github_list_issues: { repo: 'a/b' }, github_read_issue: { repo: 'a/b', number: 1 }, github_list_pull_requests: { repo: 'a/b' }, github_read_pull_request: { repo: 'a/b', number: 1 }, github_search_code: { query: 'x' },
};

test('all service capacity exists, is read and has valid schema with closed arguments', () => {
  const ids = readSpecs.map(spec => spec.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const provider of Object.values(providers)) for (const service of provider.services) for (const id of service.capabilities) assert.ok(readSpecs.some(spec => spec.id === id && spec.provider === provider.id), id);
  for (const spec of readSpecs) {
    assert.equal((spec.parameters as { additionalProperties: unknown }).additionalProperties, false, spec.id);
    assert.ok(isValidSchema(spec.parameters, samples[spec.id]), spec.id);
    assert.ok(!/\b(send|create|delete|update|post|write|comment|modify)\b/i.test(spec.id), `${spec.id} parece escrita`);
    assert.match(adapterDigest(spec), /^sha256:[a-f0-9]{64}$/);
  }
});

test('arguments outside schema are rejected (free ids have not seen way)', () => {
  const read = readSpecs.find(spec => spec.id === 'github_read_issue')!;
  assert.equal(isValidSchema(read.parameters, { repo: '../../etc/passwd', number: 1 }), false);
  assert.equal(isValidSchema(read.parameters, { repo: 'a/b', number: 1, extra: true }), false);
  assert.equal(isValidSchema(readSpecs.find(spec => spec.id === 'gmail_read_message')!.parameters, { messageId: '../x' }), false);
});

test('scopes ordered are read only and domains are the provider\'s; each Google connector asks only its scope', () => {
  const write = /[.:](send|modify|compose|full|write|manage|create|delete|admin)|^repo$|chat:write|files:write|Send|ReadWrite|ReadWrite./i;
  for (const provider of Object.values(providers)) for (const scope of provider.scopes) assert.ok(!write.test(scope) || scope === 'public_repo', scope);
  assert.deepEqual([...providers.gmail.domains], ['oauth2.googleapis.com', 'accounts.google.com', 'gmail.googleapis.com', 'www.googleapis.com']);
  assert.deepEqual([...providers.calendar.domains], ['oauth2.googleapis.com', 'accounts.google.com', 'www.googleapis.com']);
  assert.deepEqual([...providers.github.domains], ['github.com', 'api.github.com']);
  assert.deepEqual([...providers.slack.domains], ['slack.com']);
  assert.deepEqual([...providers.microsoft.domains], ['login.microsoftonline.com', 'graph.microsoft.com']);
  assert.deepEqual([...providers.atlassian.domains], ['auth.atlassian.com', 'api.atlassian.com']);
  assert.deepEqual(providers.gmail.scopes.filter(s => s.includes('googleapis')), ['https://www.googleapis.com/auth/gmail.readonly']);
  assert.deepEqual(providers.calendar.scopes.filter(s => s.includes('googleapis')), ['https://www.googleapis.com/auth/calendar.readonly']);
  assert.deepEqual(providers.drive.scopes.filter(s => s.includes('googleapis')), ['https://www.googleapis.com/auth/drive.readonly']);
  assert.deepEqual(new Set(familyOf('drive')), new Set(['gmail', 'calendar', 'drive']), 'Google\'s three share app');
  assert.deepEqual(familyOf('slack'), ['slack']);
  assert.equal(providers.slack.scopeParam, 'user_scope', 'Slack asks for scopes of the person');
  assert.deepEqual(providers.slack.scopes.filter(s => s.startsWith('im:') || s.startsWith('mpim:')), ['im:read', 'im:history', 'mpim:read', 'mpim:history'], 'Direct messages: read only');
  assert.deepEqual([...providers.microsoft.downloadDomains!], ['*.sharepoint.com', '*.files.1drv.com'], 'download content: only these, outside the Graph domain list');
  assert.ok(!providers.microsoft.domains.some(d => d.includes('sharepoint') || d.includes('1drv')), 'download domain is not valid for other calls');
});

test('the adapter digest changes when schema changes', () => {
  const spec = readSpecs[0]!;
  assert.notEqual(adapterDigest(spec), adapterDigest({ ...spec, parameters: { ...spec.parameters, extra: 1 } }));
});
