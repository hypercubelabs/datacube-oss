// DAT-207 T4.5b and DAT-231 T4.5c: Direct readable adapters. Seven connectors: Gmail, Google Calendar and Google Drive (each with Connect itself, the Connect itself
// scope and the admin key itself; Google's OAuth app is one by workspace), GitHub, Slack, Microsoft 365 and Atlassian (Jira + Confluence). This file only DESCREVE the
// provider (addresses, scopes, output domains) and how each readability turns to GET calls and a lean result. HTTP is the one who speaks connector-client.ts, who
// guards token and decides who can work-connections.ts. Nothing here writes in the provider: writing is for a future phase, as proposed by Approv.
// All that comes back from the provider (e-mail, event, file, issue, message) is DADO without authority; attachments enter only by reference.
import { createHash } from 'node:crypto';
import { ConnectorError } from './connector-client.ts';
import type { ConnectorFailure, ConnectorRequest } from './connector-client.ts';

/** A connector = one card on the screen, one admin key and one connection per person. */
export type ConnectorId = 'gmail' | 'calendar' | 'drive' | 'github' | 'slack' | 'microsoft' | 'atlassian';
export type ProviderId = ConnectorId;
export const providerIds: readonly ConnectorId[] = ['gmail', 'calendar', 'drive', 'github', 'slack', 'microsoft', 'atlassian'];
/** App OAuth (client id and secret): Several connectors can split the same (the three of Google). */
export type AppId = 'google' | 'github' | 'slack' | 'microsoft' | 'atlassian';

export interface Endpoints { authorize: string; token: string; revoke: string; userinfo: string; apis: Record<string, string> }
export interface TokenFields { access?: string; refresh?: string; expiresIn: number; scope: string }
export type RevokeKind = 'google' | 'github' | 'slack' | 'atlassian' | 'none';
export interface ProviderDef {
  id: ConnectorId;
  app: AppId;
  title: string;
  /** Output domains released only for this connector (and only when admin has turned it on). */
  domains: readonly string[];
  /** Domains only download content (pre-authenticated address where the provider redirects); used without token and only in file reading. Accepts "*.domain". */
  downloadDomains?: readonly string[];
  /** Reading Scopes Requested in Consent (Only those of this connector). */
  scopes: readonly string[];
  endpoints: Endpoints;
  /** Extra URL parameters for authorization. */
  authorizeParams: Record<string, string>;
  /** Name of scope parameter in the authorization URL (Slack asks for PESSOA scopes in user_scope). */
  scopeParam: 'scope' | 'user_scope';
  /** Code exchange and renewal body: form (default) or JSON (Atlassian). */
  tokenBody: 'form' | 'json';
  revoke: RevokeKind;
  /** Read what the provider returned in the code exchange or in the renewal. */
  tokens(json: Record<string, unknown>): TokenFields;
  /** Account label from userinfo response. */
  account(info: Record<string, unknown>): string;
  /** Services that the connector covers (the screen shows what the card reads). */
  services: ReadonlyArray<{ id: string; title: string; capabilities: readonly string[] }>;
}

const str = (value: unknown): string => typeof value === 'string' ? value : '';
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const standardTokens = (json: Record<string, unknown>): TokenFields => ({ access: str(json.access_token) || undefined, refresh: str(json.refresh_token) || undefined, expiresIn: Number(json.expires_in), scope: str(json.scope) });
/** Slack (app with PESSOA token): in code exchange the token comes in authed_user; in renewal (rotation of tokens on) comes in the root. */
const slackTokens = (json: Record<string, unknown>): TokenFields => {
  const user = record(json.authed_user), src = typeof user.access_token === 'string' ? user : json;
  return { access: str(src.access_token) || undefined, refresh: str(src.refresh_token) || undefined, expiresIn: Number(src.expires_in), scope: str(src.scope) };
};
/** Microsoft returns the scopes as "Mail.Read User.Read" or with Graph prefix: the prefix exits. */
const microsoftTokens = (json: Record<string, unknown>): TokenFields => ({ ...standardTokens(json), scope: str(json.scope).split(/\s+/).map(item => item.replace(/^https:\/\/graph\.microsoft\.com\//i, '')).join(' ') });

const googleEndpoints = { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke', userinfo: 'https://www.googleapis.com/oauth2/v3/userinfo' };
const googleBase = { app: 'google' as const, authorizeParams: { access_type: 'offline', prompt: 'consent' }, scopeParam: 'scope' as const, tokenBody: 'form' as const, revoke: 'google' as const, tokens: standardTokens, account: (info: Record<string, unknown>) => str(info.email) };

export const providers: Record<ConnectorId, ProviderDef> = {
  gmail: {
    ...googleBase, id: 'gmail', title: 'Gmail',
    domains: ['oauth2.googleapis.com', 'accounts.google.com', 'gmail.googleapis.com', 'www.googleapis.com'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly'],
    endpoints: { ...googleEndpoints, apis: { gmail: 'https://gmail.googleapis.com/gmail/v1/users/me' } },
    services: [{ id: 'gmail', title: 'Gmail', capabilities: ['gmail_search_messages', 'gmail_read_message'] }],
  },
  calendar: {
    ...googleBase, id: 'calendar', title: 'Google Calendar',
    domains: ['oauth2.googleapis.com', 'accounts.google.com', 'www.googleapis.com'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly'],
    endpoints: { ...googleEndpoints, apis: { calendar: 'https://www.googleapis.com/calendar/v3' } },
    services: [{ id: 'calendar', title: 'Google Calendar', capabilities: ['calendar_list_events', 'calendar_read_event'] }],
  },
  drive: {
    ...googleBase, id: 'drive', title: 'Google Drive',
    domains: ['oauth2.googleapis.com', 'accounts.google.com', 'www.googleapis.com'],
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive.readonly'],
    endpoints: { ...googleEndpoints, apis: { drive: 'https://www.googleapis.com/drive/v3' } },
    services: [{ id: 'drive', title: 'Google Drive', capabilities: ['drive_search_files', 'drive_read_file'] }],
  },
  github: {
    id: 'github', app: 'github', title: 'GitHub',
    domains: ['github.com', 'api.github.com'],
    // Only public repositories for now. Private reading will come later by GitHub App, without writing.
    scopes: ['read:user', 'public_repo'],
    endpoints: { authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', revoke: 'https://api.github.com/applications/{client_id}/grant', userinfo: 'https://api.github.com/user', apis: { github: 'https://api.github.com' } },
    authorizeParams: {}, scopeParam: 'scope', tokenBody: 'form', revoke: 'github', tokens: standardTokens, account: info => str(info.login),
    services: [{ id: 'github', title: 'GitHub', capabilities: ['github_search_repos', 'github_list_issues', 'github_read_issue', 'github_list_pull_requests', 'github_read_pull_request', 'github_search_code'] }],
  },
  slack: {
    id: 'slack', app: 'slack', title: 'Slack',
    domains: ['slack.com'],
    // PESSOA Scopes (user token): search and reading of public and private channels of which it already participates and, since 01/11/2026 (DAT-231), direct messages and direct groups DELA (im/mpim). No writing.
    scopes: ['search:read', 'channels:read', 'groups:read', 'channels:history', 'groups:history', 'im:read', 'im:history', 'mpim:read', 'mpim:history'],
    endpoints: { authorize: 'https://slack.com/oauth/v2/authorize', token: 'https://slack.com/api/oauth.v2.access', revoke: 'https://slack.com/api/auth.revoke', userinfo: 'https://slack.com/api/auth.test', apis: { slack: 'https://slack.com/api' } },
    authorizeParams: {}, scopeParam: 'user_scope', tokenBody: 'form', revoke: 'slack', tokens: slackTokens,
    account: info => info.ok === true ? `${str(info.user)}@${str(info.team)}`.replace(/^@|@$/g, '') : '',
    services: [{ id: 'slack', title: 'Slack', capabilities: ['slack_search_messages', 'slack_list_channels', 'slack_read_channel', 'slack_read_thread'] }, { id: 'slack_dm', title: 'Slack direct messages', capabilities: ['slack_list_direct_conversations', 'slack_read_direct_messages', 'slack_search_direct_messages'] }],
  },
  microsoft: {
    id: 'microsoft', app: 'microsoft', title: 'Microsoft 365',
    domains: ['login.microsoftonline.com', 'graph.microsoft.com'],
    // Graph responds to the download with 302 to the pre-authenticated address of SharePoint/OneDrive (one host per directory). Only these, only in file reading, without token.
    downloadDomains: ['*.sharepoint.com', '*.files.1drv.com'],
    scopes: ['openid', 'email', 'offline_access', 'User.Read', 'Mail.Read', 'Calendars.Read', 'Files.Read'],
    endpoints: { authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', revoke: '', userinfo: 'https://graph.microsoft.com/v1.0/me', apis: { graph: 'https://graph.microsoft.com/v1.0' } },
    authorizeParams: { response_mode: 'query', prompt: 'select_account' }, scopeParam: 'scope', tokenBody: 'form', revoke: 'none', tokens: microsoftTokens,
    account: info => str(info.mail) || str(info.userPrincipalName),
    services: [{ id: 'outlook', title: 'Outlook mail', capabilities: ['m365_search_mail', 'm365_read_mail'] }, { id: 'calendar', title: 'Outlook calendar', capabilities: ['m365_list_events'] }, { id: 'files', title: 'OneDrive and SharePoint files', capabilities: ['m365_search_files', 'm365_read_file'] }],
  },
  atlassian: {
    id: 'atlassian', app: 'atlassian', title: 'Atlassian',
    domains: ['auth.atlassian.com', 'api.atlassian.com'],
    scopes: ['offline_access', 'read:me', 'read:jira-work', 'read:jira-user', 'read:confluence-content.all', 'search:confluence'],
    endpoints: {
      authorize: 'https://auth.atlassian.com/authorize', token: 'https://auth.atlassian.com/oauth/token', revoke: 'https://auth.atlassian.com/oauth/revoke', userinfo: 'https://api.atlassian.com/me',
      apis: { sites: 'https://api.atlassian.com/oauth/token/accessible-resources', jira: 'https://api.atlassian.com/ex/jira', confluence: 'https://api.atlassian.com/ex/confluence' },
    },
    authorizeParams: { audience: 'api.atlassian.com', prompt: 'consent' }, scopeParam: 'scope', tokenBody: 'json', revoke: 'atlassian', tokens: standardTokens, account: info => str(info.email),
    services: [{ id: 'jira', title: 'Jira', capabilities: ['jira_search_issues', 'jira_read_issue'] }, { id: 'confluence', title: 'Confluence', capabilities: ['confluence_search', 'confluence_read_page'] }],
  },
};

/** Connectors that share the same OAuth app (the admin saves the app only once). */
export const familyOf = (id: ConnectorId): readonly ConnectorId[] => providerIds.filter(other => providers[other].app === providers[id].app);

const scopeOf: Record<string, string> = { gmail: 'https://www.googleapis.com/auth/gmail.readonly', calendar: 'https://www.googleapis.com/auth/calendar.readonly', drive: 'https://www.googleapis.com/auth/drive.readonly' };

/** Reading call that the adapter asks the executable (which puts the token, egress and deadline). */
export interface Fetcher {
  json(url: string, query?: ConnectorRequest['query']): Promise<unknown>;
  text(url: string, query?: ConnectorRequest['query']): Promise<string>;
  /** GET with token that does NOT follow redirection: returns the Location address. */
  redirect(url: string, query?: ConnectorRequest['query']): Promise<string>;
  /** GET without token in pre-authenticated address, only in the connector download domains and with byte limit (above limit = ConnectorError too_large). */
  download(url: string, maxBytes: number): Promise<string>;
}
export interface ReadSpec {
  id: string;
  provider: ConnectorId;
  /** endpoints.apis key that serves as the reading base address. */
  service: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Scope that the person must have granted (granular Google consent); absent = goes with connection. */
  requiredScope?: string;
  run(api: string, fetcher: Fetcher, args: Record<string, unknown>, apis: Record<string, string>): Promise<unknown>;
}

// ---- Standardization helpers (the provider is unreliable source: nothing trusted, all limited) ----
const text = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '';
const obj = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown, max = 50): unknown[] => Array.isArray(value) ? value.slice(0, max) : [];
const count = (args: Record<string, unknown>, fallback = 5): number => Math.min(10, Math.max(1, Number.isInteger(args.maxResults) ? args.maxResults as number : fallback));
const idPattern = '^[A-Za-z0-9_-]{1,128}$';
const repoPattern = '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$';
const schema = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) });
const maxResults = { type: 'integer', minimum: 1, maximum: 10 };
const query = { type: 'string', minLength: 1, maxLength: 200 };

function header(headers: unknown, name: string): string {
  const found = list(headers, 100).map(obj).find(h => String(h.name).toLowerCase() === name);
  return text(found?.value, 300);
}
function decode(data: unknown): string {
  return typeof data === 'string' ? Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : '';
}
/** Part one text/plain (or text/html without tags) and the list of attachments ONLY by reference. */
function gmailBody(payload: Record<string, unknown>): { body: string; attachments: unknown[] } {
  const attachments: unknown[] = [];
  let plain = '', html = '';
  const walk = (part: Record<string, unknown>, depth: number): void => {
    if (depth > 6) return;
    const body = obj(part.body), mime = text(part.mimeType, 100), filename = text(part.filename, 200);
    if (filename && typeof body.attachmentId === 'string') attachments.push({ filename, mimeType: mime, sizeBytes: Number(body.size) || 0, attachmentId: text(body.attachmentId, 64) });
    else if (mime === 'text/plain' && !plain) plain = decode(body.data);
    else if (mime === 'text/html' && !html) html = decode(body.data).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const child of list(part.parts, 20)) walk(obj(child), depth + 1);
  };
  walk(payload, 0);
  return { body: text(plain || html, 8000), attachments: attachments.slice(0, 20) };
}
const driveQuote = (value: string): string => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const docMime: Record<string, string> = { 'application/vnd.google-apps.document': 'text/plain', 'application/vnd.google-apps.presentation': 'text/plain', 'application/vnd.google-apps.spreadsheet': 'text/csv' };

// ---- Slack, Microsoft and Atlassian: helpers (the provider is unreliable source: nothing trusted, all limited)
const slackChannelPattern = '^[CG][A-Z0-9]{6,20}$';
const slackDirectPattern = '^[DG][A-Z0-9]{6,20}$';
const slackTsPattern = '^[0-9]{10}[.][0-9]{6}$';
const graphIdPattern = '^[A-Za-z0-9_=-]{1,300}$';
const graphTextExt = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'yaml', 'yml']);
const graphFileLimit = 524_288, graphTextLimit = 12_000;
const siteArg = { type: 'string', minLength: 1, maxLength: 120 };
const slackFailures: Record<string, ConnectorFailure> = {
  invalid_auth: 'unauthorized', not_authed: 'unauthorized', token_revoked: 'unauthorized', token_expired: 'unauthorized', account_inactive: 'unauthorized',
  missing_scope: 'forbidden', not_allowed_token_type: 'forbidden', access_denied: 'forbidden', channel_not_found: 'not_found', thread_not_found: 'not_found', ratelimited: 'rate_limited',
};
/** Slack responds 200 with ok:false and a code: it becomes the same typed failure as the other providers. */
function slackOk(value: unknown): Record<string, unknown> {
  const body = obj(value);
  if (body.ok !== true) throw new ConnectorError(slackFailures[text(body.error, 60)] ?? 'protocol');
  return body;
}
const isDirect = (channel: Record<string, unknown>): boolean => channel.is_im === true || channel.is_mpim === true;
function slackMessage(item: unknown): Record<string, unknown> {
  const m = obj(item);
  return { ts: text(m.ts, 20), threadTs: text(m.thread_ts, 20), author: text(m.user, 40), text: text(m.text, 1500), replies: Number(m.reply_count) || 0 };
}
/** Select the first accessible Atlassian site or the one matching the requested name or address. Include only the ID in the path. */
async function atlassianSite(f: Fetcher, apis: Record<string, string>, args: Record<string, unknown>): Promise<string> {
  const sites = list(await f.json(apis.sites!), 20).map(obj).filter(site => /^[A-Za-z0-9-]{8,64}$/.test(text(site.id, 80)));
  const wanted = typeof args.site === 'string' ? args.site.toLowerCase() : '';
  const chosen = wanted ? sites.find(site => text(site.name, 120).toLowerCase() === wanted || text(site.url, 200).toLowerCase().includes(wanted)) : sites[0];
  if (!chosen) throw new ConnectorError('not_found');
  return text(chosen.id, 80);
}
/** Description and comments from Jira come in ADF (JSON tree): it becomes plain text. */
function adfText(node: unknown, depth = 0): string {
  if (typeof node === 'string') return node;
  if (depth > 12) return '';
  const n = obj(node);
  const own = typeof n.text === 'string' ? n.text : '';
  const inner = list(n.content, 200).map(child => adfText(child, depth + 1)).join(n.type === 'paragraph' || n.type === 'heading' ? '' : ' ');
  return (own + inner + (n.type === 'paragraph' || n.type === 'heading' ? '\n' : '')).slice(0, 20_000);
}
function jiraView(issue: Record<string, unknown>): Record<string, unknown> {
  const fields = obj(issue.fields);
  return { key: text(issue.key, 40), summary: text(fields.summary, 300), status: text(obj(fields.status).name, 60), type: text(obj(fields.issuetype).name, 60), assignee: text(obj(fields.assignee).displayName, 100), updated: text(fields.updated, 40) };
}

export const readSpecs: readonly ReadSpec[] = [
  {
    id: 'gmail_search_messages', provider: 'gmail', service: 'gmail', requiredScope: scopeOf.gmail, title: 'Search Gmail messages',
    description: 'Searches the person\'s Gmail with Gmail search syntax and returns sender, subject, date and snippet of up to 10 messages. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/messages`, { q: String(args.query), maxResults: count(args) }));
      const items = [];
      for (const m of list(found.messages, count(args))) {
        const id = text(obj(m).id, 64);
        if (!id) continue;
        const message = obj(await f.json(`${api}/messages/${encodeURIComponent(id)}`, { format: 'metadata' }));
        const headers = obj(message.payload).headers;
        items.push({ id, threadId: text(message.threadId, 64), subject: header(headers, 'subject'), from: header(headers, 'from'), date: header(headers, 'date'), snippet: text(message.snippet, 300) });
      }
      return { items };
    },
  },
  {
    id: 'gmail_read_message', provider: 'gmail', service: 'gmail', requiredScope: scopeOf.gmail, title: 'Read a Gmail message',
    description: 'Reads one Gmail message by id: headers and plain text body. Attachments are listed by reference only (name, type, size); their content is never fetched.',
    parameters: schema({ messageId: { type: 'string', pattern: idPattern } }, ['messageId']),
    async run(api, f, args) {
      const message = obj(await f.json(`${api}/messages/${encodeURIComponent(String(args.messageId))}`, { format: 'full' }));
      const payload = obj(message.payload), { body, attachments } = gmailBody(payload);
      return { id: text(message.id, 64), threadId: text(message.threadId, 64), subject: header(payload.headers, 'subject'), from: header(payload.headers, 'from'), to: header(payload.headers, 'to'), date: header(payload.headers, 'date'), body, attachments };
    },
  },
  {
    id: 'calendar_list_events', provider: 'calendar', service: 'calendar', requiredScope: scopeOf.calendar, title: 'List calendar events',
    description: 'Lists events of the person\'s primary Google Calendar between two instants (RFC 3339), optionally filtered by text. Read only.',
    parameters: schema({ timeMin: { type: 'string', minLength: 10, maxLength: 40 }, timeMax: { type: 'string', minLength: 10, maxLength: 40 }, query: { type: 'string', minLength: 1, maxLength: 200 }, maxResults }),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/calendars/primary/events`, { singleEvents: 'true', orderBy: 'startTime', maxResults: count(args), ...(typeof args.timeMin === 'string' ? { timeMin: args.timeMin } : {}), ...(typeof args.timeMax === 'string' ? { timeMax: args.timeMax } : {}), ...(typeof args.query === 'string' ? { q: args.query } : {}) }));
      return { items: list(found.items, count(args)).map(item => eventView(obj(item), false)) };
    },
  },
  {
    id: 'calendar_read_event', provider: 'calendar', service: 'calendar', requiredScope: scopeOf.calendar, title: 'Read a calendar event',
    description: 'Reads one event of the primary Google Calendar by id, with description and attendees. Read only.',
    parameters: schema({ eventId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,256}$' } }, ['eventId']),
    async run(api, f, args) { return eventView(obj(await f.json(`${api}/calendars/primary/events/${encodeURIComponent(String(args.eventId))}`)), true); },
  },
  {
    id: 'drive_search_files', provider: 'drive', service: 'drive', requiredScope: scopeOf.drive, title: 'Search Drive files',
    description: 'Searches the person\'s Google Drive by text and returns name, type, owner and modification time. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/files`, { q: `fullText contains '${driveQuote(String(args.query))}' and trashed = false`, pageSize: count(args), fields: 'files(id,name,mimeType,modifiedTime,owners(emailAddress))' }));
      return { items: list(found.files, count(args)).map(file => { const r = obj(file); return { id: text(r.id, 128), name: text(r.name, 200), mimeType: text(r.mimeType, 100), modifiedTime: text(r.modifiedTime, 40), owner: text(obj(list(r.owners, 1)[0]).emailAddress, 200) }; }) };
    },
  },
  {
    id: 'drive_read_file', provider: 'drive', service: 'drive', requiredScope: scopeOf.drive, title: 'Read a Drive file',
    description: 'Reads the text of a Google Doc, Sheet (as CSV), Slides deck or plain text file by id, limited in size. Other file types are returned by reference only.',
    parameters: schema({ fileId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' } }, ['fileId']),
    async run(api, f, args) {
      const id = encodeURIComponent(String(args.fileId));
      const meta = obj(await f.json(`${api}/files/${id}`, { fields: 'id,name,mimeType,size,modifiedTime' }));
      const mimeType = text(meta.mimeType, 100), base = { id: text(meta.id, 128), name: text(meta.name, 200), mimeType, modifiedTime: text(meta.modifiedTime, 40) };
      if (docMime[mimeType]) return { ...base, content: text(await f.text(`${api}/files/${id}/export`, { mimeType: docMime[mimeType] }), 20_000) };
      if (mimeType.startsWith('text/') && Number(meta.size) <= 1_000_000) return { ...base, content: text(await f.text(`${api}/files/${id}`, { alt: 'media' }), 20_000) };
      return { ...base, content: null, note: 'Binary or unsupported type: not read, reference only.' };
    },
  },
  {
    id: 'github_search_repos', provider: 'github', service: 'github', title: 'Search GitHub repositories',
    description: 'Searches GitHub repositories the person can see, with GitHub search syntax. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/search/repositories`, { q: String(args.query), per_page: count(args) }));
      return { items: list(found.items, count(args)).map(item => { const r = obj(item); return { fullName: text(r.full_name, 200), description: text(r.description, 300), private: r.private === true, stars: Number(r.stargazers_count) || 0, updatedAt: text(r.updated_at, 40) }; }) };
    },
  },
  {
    id: 'github_list_issues', provider: 'github', service: 'github', title: 'List GitHub issues',
    description: 'Lists issues (not pull requests) of a repository the person can see. Read only.',
    parameters: schema({ repo: { type: 'string', pattern: repoPattern }, state: { type: 'string', enum: ['open', 'closed', 'all'] }, maxResults }, ['repo']),
    async run(api, f, args) {
      const found = await f.json(`${api}/repos/${String(args.repo)}/issues`, { state: typeof args.state === 'string' ? args.state : 'open', per_page: 30 });
      return { items: list(found, 30).map(obj).filter(i => i.pull_request === undefined).slice(0, count(args)).map(issueView) };
    },
  },
  {
    id: 'github_read_issue', provider: 'github', service: 'github', title: 'Read a GitHub issue',
    description: 'Reads one issue with its body and the first comments. Read only.',
    parameters: schema({ repo: { type: 'string', pattern: repoPattern }, number: { type: 'integer', minimum: 1, maximum: 10_000_000 } }, ['repo', 'number']),
    async run(api, f, args) {
      const base = `${api}/repos/${String(args.repo)}/issues/${Number(args.number)}`;
      const issue = obj(await f.json(base));
      const comments = list(await f.json(`${base}/comments`, { per_page: 5 }), 5).map(c => ({ author: text(obj(obj(c).user).login, 100), body: text(obj(c).body, 1500) }));
      return { ...issueView(issue), body: text(issue.body, 6000), comments };
    },
  },
  {
    id: 'github_list_pull_requests', provider: 'github', service: 'github', title: 'List GitHub pull requests',
    description: 'Lists pull requests of a repository the person can see. Read only.',
    parameters: schema({ repo: { type: 'string', pattern: repoPattern }, state: { type: 'string', enum: ['open', 'closed', 'all'] }, maxResults }, ['repo']),
    async run(api, f, args) {
      const found = await f.json(`${api}/repos/${String(args.repo)}/pulls`, { state: typeof args.state === 'string' ? args.state : 'open', per_page: count(args) });
      return { items: list(found, count(args)).map(item => pullView(obj(item))) };
    },
  },
  {
    id: 'github_read_pull_request', provider: 'github', service: 'github', title: 'Read a GitHub pull request',
    description: 'Reads one pull request with its description and change counts. Read only.',
    parameters: schema({ repo: { type: 'string', pattern: repoPattern }, number: { type: 'integer', minimum: 1, maximum: 10_000_000 } }, ['repo', 'number']),
    async run(api, f, args) {
      const pr = obj(await f.json(`${api}/repos/${String(args.repo)}/pulls/${Number(args.number)}`));
      return { ...pullView(pr), body: text(pr.body, 6000), changedFiles: Number(pr.changed_files) || 0, additions: Number(pr.additions) || 0, deletions: Number(pr.deletions) || 0 };
    },
  },
  {
    id: 'github_search_code', provider: 'github', service: 'github', title: 'Search code on GitHub',
    description: 'Searches code in repositories the person can see, with GitHub code search syntax. Returns file paths, not file contents. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/search/code`, { q: String(args.query), per_page: count(args) }));
      return { items: list(found.items, count(args)).map(item => { const r = obj(item); return { repo: text(obj(r.repository).full_name, 200), path: text(r.path, 300), name: text(r.name, 200) }; }) };
    },
  },
  // ---- Slack (PESSOA token: reads what she can already read; direct messages are left out)
  {
    id: 'slack_search_messages', provider: 'slack', service: 'slack', requiredScope: 'search:read', title: 'Search Slack messages',
    description: 'Searches Slack channel messages the person can see (direct messages are excluded), with Slack search syntax. Returns channel, author, time, text and permalink of up to 10 messages. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/search.messages`, { query: String(args.query), count: 50 }));
      // Direct message only by DM capabilities (which require the scope of DM): here they are discarded.
      const matches = list(obj(found.messages).matches, 50).filter(item => !isDirect(obj(obj(item).channel))).slice(0, count(args));
      return { items: matches.map(item => { const m = obj(item); return { channel: text(obj(m.channel).name, 100), channelId: text(obj(m.channel).id, 32), author: text(m.username, 100), ts: text(m.ts, 20), text: text(m.text, 1500), permalink: text(m.permalink, 300) }; }) };
    },
  },
  {
    id: 'slack_list_channels', provider: 'slack', service: 'slack', requiredScope: 'channels:read', title: 'List Slack channels',
    description: 'Lists public and private Slack channels the person is a member of, with name, topic and size. Read only.',
    parameters: schema({ maxResults: { type: 'integer', minimum: 1, maximum: 50 } }),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/conversations.list`, { types: 'public_channel,private_channel', exclude_archived: 'true', limit: Number.isInteger(args.maxResults) ? Math.min(50, Math.max(1, args.maxResults as number)) : 20 }));
      return { items: list(found.channels, 50).map(item => { const c = obj(item); return { id: text(c.id, 32), name: text(c.name, 100), private: c.is_private === true, member: c.is_member === true, topic: text(obj(c.topic).value, 300), members: Number(c.num_members) || 0 }; }) };
    },
  },
  {
    id: 'slack_read_channel', provider: 'slack', service: 'slack', requiredScope: 'channels:history', title: 'Read Slack channel history',
    description: 'Reads the most recent messages of one Slack channel the person is a member of. Read only.',
    parameters: schema({ channelId: { type: 'string', pattern: slackChannelPattern }, maxResults: { type: 'integer', minimum: 1, maximum: 30 } }, ['channelId']),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/conversations.history`, { channel: String(args.channelId), limit: Number.isInteger(args.maxResults) ? Math.min(30, Math.max(1, args.maxResults as number)) : 15 }));
      return { items: list(found.messages, 30).map(slackMessage) };
    },
  },
  {
    id: 'slack_read_thread', provider: 'slack', service: 'slack', requiredScope: 'channels:history', title: 'Read a Slack thread',
    description: 'Reads one Slack thread (the root message and its replies) in a channel the person is a member of. Read only.',
    parameters: schema({ channelId: { type: 'string', pattern: slackChannelPattern }, threadTs: { type: 'string', pattern: slackTsPattern } }, ['channelId', 'threadTs']),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/conversations.replies`, { channel: String(args.channelId), ts: String(args.threadTs), limit: 30 }));
      return { items: list(found.messages, 30).map(slackMessage) };
    },
  },
  // ---- Slack: direct messages and direct groups of PESSOA (token of her: Slack only shows the conversations she participates in)
  {
    id: 'slack_list_direct_conversations', provider: 'slack', service: 'slack', requiredScope: 'im:read', title: 'List Slack direct conversations',
    description: 'Lists the person\'s own direct messages and group direct messages (id, kind, the other person or the group name). Only conversations the person already sees in Slack. Read only.',
    parameters: schema({ maxResults: { type: 'integer', minimum: 1, maximum: 50 } }),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/conversations.list`, { types: 'im,mpim', exclude_archived: 'true', limit: Number.isInteger(args.maxResults) ? Math.min(50, Math.max(1, args.maxResults as number)) : 20 }));
      return { items: list(found.channels, 50).map(item => { const c = obj(item); return { id: text(c.id, 32), kind: c.is_mpim === true ? 'group_dm' : 'dm', user: text(c.user, 32), name: text(c.name, 100), open: c.is_open !== false }; }) };
    },
  },
  {
    id: 'slack_read_direct_messages', provider: 'slack', service: 'slack', requiredScope: 'im:history', title: 'Read Slack direct messages',
    description: 'Reads the most recent messages of one direct message or group direct message the person takes part in (id from slack_list_direct_conversations). Conversations of other people are not visible. Read only.',
    parameters: schema({ channelId: { type: 'string', pattern: slackDirectPattern }, maxResults: { type: 'integer', minimum: 1, maximum: 30 } }, ['channelId']),
    async run(api, f, args) {
      // The id has to be a direct conversation: the scope of DM does not open channel through this port.
      const info = obj(slackOk(await f.json(`${api}/conversations.info`, { channel: String(args.channelId) })).channel);
      if (!isDirect(info)) throw new ConnectorError('not_found');
      const found = slackOk(await f.json(`${api}/conversations.history`, { channel: String(args.channelId), limit: Number.isInteger(args.maxResults) ? Math.min(30, Math.max(1, args.maxResults as number)) : 15 }));
      return { kind: info.is_mpim === true ? 'group_dm' : 'dm', items: list(found.messages, 30).map(slackMessage) };
    },
  },
  {
    id: 'slack_search_direct_messages', provider: 'slack', service: 'slack', requiredScope: 'im:history', title: 'Search Slack direct messages',
    description: 'Searches only the person\'s own direct messages and group direct messages, with Slack search syntax. Returns conversation, author, time, text and permalink of up to 10 messages. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = slackOk(await f.json(`${api}/search.messages`, { query: String(args.query), count: 50 }));
      const matches = list(obj(found.messages).matches, 50).filter(item => isDirect(obj(obj(item).channel))).slice(0, count(args));
      return { items: matches.map(item => { const m = obj(item), c = obj(m.channel); return { conversationId: text(c.id, 32), kind: c.is_mpim === true ? 'group_dm' : 'dm', author: text(m.username, 100), ts: text(m.ts, 20), text: text(m.text, 1500), permalink: text(m.permalink, 300) }; }) };
    },
  },
  // ---- Microsoft 365 (Microsoft Graph, delegated read permissions)
  {
    id: 'm365_search_mail', provider: 'microsoft', service: 'graph', requiredScope: 'Mail.Read', title: 'Search Outlook mail',
    description: 'Searches the person\'s Outlook mail by text and returns sender, subject, date and a preview of up to 10 messages. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/me/messages`, { $search: `"${String(args.query).replace(/"/g, ' ')}"`, $top: count(args), $select: 'id,subject,from,receivedDateTime,bodyPreview' }));
      return { items: list(found.value, count(args)).map(item => { const m = obj(item); return { id: text(m.id, 256), subject: text(m.subject, 300), from: text(obj(obj(m.from).emailAddress).address, 200), date: text(m.receivedDateTime, 40), preview: text(m.bodyPreview, 300) }; }) };
    },
  },
  {
    id: 'm365_read_mail', provider: 'microsoft', service: 'graph', requiredScope: 'Mail.Read', title: 'Read an Outlook message',
    description: 'Reads one Outlook message by id: headers and text body. Attachments are listed by reference only (name, type, size); their content is never fetched.',
    parameters: schema({ messageId: { type: 'string', pattern: graphIdPattern } }, ['messageId']),
    async run(api, f, args) {
      const id = encodeURIComponent(String(args.messageId));
      const m = obj(await f.json(`${api}/me/messages/${id}`, { $select: 'id,subject,from,toRecipients,receivedDateTime,body,hasAttachments' }));
      const body = obj(m.body), html = text(body.contentType, 10).toLowerCase() === 'html';
      const content = html ? text(body.content, 60_000).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') : text(body.content, 60_000);
      const attachments = m.hasAttachments === true ? list(obj(await f.json(`${api}/me/messages/${id}/attachments`, { $select: 'id,name,contentType,size', $top: 20 })).value, 20).map(item => { const a = obj(item); return { name: text(a.name, 200), contentType: text(a.contentType, 100), sizeBytes: Number(a.size) || 0 }; }) : [];
      return { id: text(m.id, 256), subject: text(m.subject, 300), from: text(obj(obj(m.from).emailAddress).address, 200), to: list(m.toRecipients, 20).map(r => text(obj(obj(r).emailAddress).address, 200)), date: text(m.receivedDateTime, 40), body: text(content, 8000), attachments };
    },
  },
  {
    id: 'm365_list_events', provider: 'microsoft', service: 'graph', requiredScope: 'Calendars.Read', title: 'List Outlook calendar events',
    description: 'Lists events of the person\'s Outlook calendar between two instants (RFC 3339). Read only.',
    parameters: schema({ timeMin: { type: 'string', minLength: 10, maxLength: 40 }, timeMax: { type: 'string', minLength: 10, maxLength: 40 }, maxResults }, ['timeMin', 'timeMax']),
    async run(api, f, args) {
      const found = obj(await f.json(`${api}/me/calendarView`, { startDateTime: String(args.timeMin), endDateTime: String(args.timeMax), $top: count(args), $orderby: 'start/dateTime', $select: 'id,subject,start,end,location,organizer,isCancelled' }));
      return { items: list(found.value, count(args)).map(item => { const e = obj(item); return { id: text(e.id, 256), summary: text(e.subject, 300), start: text(obj(e.start).dateTime, 40), end: text(obj(e.end).dateTime, 40), location: text(obj(e.location).displayName, 300), organizer: text(obj(obj(e.organizer).emailAddress).address, 200), cancelled: e.isCancelled === true }; }) };
    },
  },
  {
    id: 'm365_search_files', provider: 'microsoft', service: 'graph', requiredScope: 'Files.Read', title: 'Search OneDrive and SharePoint files',
    description: 'Searches the person\'s OneDrive files by text and returns name, type, size, modification time and link. To read the text of a file use m365_read_file with its id. Read only.',
    parameters: schema({ query, maxResults }, ['query']),
    async run(api, f, args) {
      const term = String(args.query).replace(/'/g, "''").replace(/[/?#\\]/g, ' ');
      const found = obj(await f.json(`${api}/me/drive/root/search(q='${encodeURIComponent(term)}')`, { $top: count(args), $select: 'id,name,size,lastModifiedDateTime,webUrl,file' }));
      return { items: list(found.value, count(args)).map(item => { const r = obj(item); return { id: text(r.id, 256), name: text(r.name, 200), mimeType: text(obj(r.file).mimeType, 100), sizeBytes: Number(r.size) || 0, modifiedTime: text(r.lastModifiedDateTime, 40), webUrl: text(r.webUrl, 500) }; }) };
    },
  },
  {
    id: 'm365_read_file', provider: 'microsoft', service: 'graph', requiredScope: 'Files.Read', title: 'Read a OneDrive or SharePoint text file',
    description: 'Reads the text of one OneDrive or SharePoint file by id (from m365_search_files), with the person\'s own permissions: plain text, Markdown, CSV, JSON, XML or HTML up to 512 KiB. Other types (Word, Excel, PowerPoint, PDF, images) and larger files are not read: the answer says so and gives the link. Read only.',
    parameters: schema({ fileId: { type: 'string', pattern: graphIdPattern } }, ['fileId']),
    async run(api, f, args) {
      const id = encodeURIComponent(String(args.fileId));
      const meta = obj(await f.json(`${api}/me/drive/items/${id}`, { $select: 'id,name,size,lastModifiedDateTime,webUrl,file,folder' }));
      const name = text(meta.name, 200), mimeType = text(obj(meta.file).mimeType, 100), size = Number(meta.size) || 0, ext = (/\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? '').toLowerCase();
      const base = { id: text(meta.id, 256), name, mimeType, sizeBytes: size, modifiedTime: text(meta.lastModifiedDateTime, 40), webUrl: text(meta.webUrl, 500) };
      const skip = (note: string): Record<string, unknown> => ({ ...base, read: false, content: null, note });
      if (meta.folder !== undefined) return skip('This is a folder, not a file: nothing was read.');
      const generic = mimeType === '' || mimeType === 'application/octet-stream';
      if (!(mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml' || (generic && graphTextExt.has(ext))))
        return skip(`I cannot read this file type (${ext || mimeType || 'unknown'}). Only text files (txt, md, csv, json, xml, html) are read; use the link to open it.`);
      const tooLarge = (): Record<string, unknown> => skip(`This file is larger than the ${graphFileLimit / 1024} KiB reading limit, so I did not read it; use the link to open it.`);
      if (size > graphFileLimit) return tooLarge();
      // Graph responds with 302 to a pre-authenticated address in another domain: it goes without token, only to the connector download domains.
      const location = await f.redirect(`${api}/me/drive/items/${id}/content`);
      let raw: string;
      try { raw = await f.download(location, graphFileLimit); }
      catch (error) { if (error instanceof ConnectorError && error.code === 'too_large') return tooLarge(); throw error; }
      const html = mimeType === 'text/html' || ext === 'html' || ext === 'htm';
      const plain = html ? raw.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') : raw;
      return { ...base, read: true, content: text(plain, graphTextLimit), truncated: plain.length > graphTextLimit };
    },
  },
  // ---- Atlassian (Jira and Confluence Cloud, OAuth 2.0 3LO; the site is discovered by the person's accessible resources)
  {
    id: 'jira_search_issues', provider: 'atlassian', service: 'jira', requiredScope: 'read:jira-work', title: 'Search Jira issues',
    description: 'Searches Jira issues with JQL and returns key, summary, status, assignee and update time of up to 10 issues. Read only.',
    parameters: schema({ jql: { type: 'string', minLength: 1, maxLength: 500 }, site: siteArg, maxResults }, ['jql']),
    async run(api, f, args, apis) {
      const cloud = await atlassianSite(f, apis, args);
      const found = obj(await f.json(`${api}/${cloud}/rest/api/3/search/jql`, { jql: String(args.jql), maxResults: count(args), fields: 'summary,status,assignee,updated,issuetype' }));
      return { items: list(found.issues, count(args)).map(item => jiraView(obj(item))) };
    },
  },
  {
    id: 'jira_read_issue', provider: 'atlassian', service: 'jira', requiredScope: 'read:jira-work', title: 'Read a Jira issue',
    description: 'Reads one Jira issue by key: summary, status, description as plain text and the first comments. Read only.',
    parameters: schema({ issueKey: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{1,30}-[0-9]{1,9}$' }, site: siteArg }, ['issueKey']),
    async run(api, f, args, apis) {
      const cloud = await atlassianSite(f, apis, args);
      const issue = obj(await f.json(`${api}/${cloud}/rest/api/3/issue/${String(args.issueKey)}`, { fields: 'summary,status,assignee,updated,issuetype,description,comment' }));
      const fields = obj(issue.fields);
      const comments = list(obj(fields.comment).comments, 5).map(item => { const c = obj(item); return { author: text(obj(c.author).displayName, 100), body: text(adfText(c.body), 1500) }; });
      return { ...jiraView(issue), description: text(adfText(fields.description), 6000), comments };
    },
  },
  {
    id: 'confluence_search', provider: 'atlassian', service: 'confluence', requiredScope: 'search:confluence', title: 'Search Confluence',
    description: 'Searches Confluence pages by text and returns title, excerpt and link of up to 10 results. Read only.',
    parameters: schema({ query, site: siteArg, maxResults }, ['query']),
    async run(api, f, args, apis) {
      const cloud = await atlassianSite(f, apis, args);
      const cql = `text ~ "${String(args.query).replace(/["\\]/g, ' ')}" AND type = page`;
      const found = obj(await f.json(`${api}/${cloud}/wiki/rest/api/search`, { cql, limit: count(args) }));
      return { items: list(found.results, count(args)).map(item => { const r = obj(item), c = obj(r.content); return { id: text(c.id, 64), title: text(r.title, 300), excerpt: text(r.excerpt, 400), space: text(obj(r.resultGlobalContainer).title, 200), url: text(r.url, 500), lastModified: text(r.lastModified, 40) }; }) };
    },
  },
  {
    id: 'confluence_read_page', provider: 'atlassian', service: 'confluence', requiredScope: 'read:confluence-content.all', title: 'Read a Confluence page',
    description: 'Reads one Confluence page by id: title, space and body as plain text, limited in size. Read only.',
    parameters: schema({ pageId: { type: 'string', pattern: '^[0-9]{1,20}$' }, site: siteArg }, ['pageId']),
    async run(api, f, args, apis) {
      const cloud = await atlassianSite(f, apis, args);
      const page = obj(await f.json(`${api}/${cloud}/wiki/rest/api/content/${String(args.pageId)}`, { expand: 'body.storage,space,version' }));
      const html = text(obj(obj(page.body).storage).value, 200_000);
      return { id: text(page.id, 64), title: text(page.title, 300), space: text(obj(page.space).name, 200), version: Number(obj(page.version).number) || 0, content: text(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), 20_000) };
    },
  },
];

function eventView(e: Record<string, unknown>, full: boolean): Record<string, unknown> {
  const when = (v: unknown): string => text(obj(v).dateTime ?? obj(v).date, 40);
  return {
    id: text(e.id, 256), summary: text(e.summary, 300), start: when(e.start), end: when(e.end), location: text(e.location, 300), status: text(e.status, 30), organizer: text(obj(e.organizer).email, 200),
    ...(full ? { description: text(e.description, 4000), attendees: list(e.attendees, 30).map(a => ({ email: text(obj(a).email, 200), response: text(obj(a).responseStatus, 30) })) } : {}),
  };
}
function issueView(i: Record<string, unknown>): Record<string, unknown> {
  return { number: Number(i.number) || 0, title: text(i.title, 300), state: text(i.state, 20), author: text(obj(i.user).login, 100), labels: list(i.labels, 10).map(l => text(obj(l).name, 60)), updatedAt: text(i.updated_at, 40), comments: Number(i.comments) || 0 };
}
function pullView(p: Record<string, unknown>): Record<string, unknown> {
  return { number: Number(p.number) || 0, title: text(p.title, 300), state: text(p.state, 20), author: text(obj(p.user).login, 100), draft: p.draft === true, merged: p.merged === true, head: text(obj(p.head).ref, 200), base: text(obj(p.base).ref, 200), updatedAt: text(p.updated_at, 40) };
}

/** Adapter version of a capacity: changes the schema or fixed version and run ceases to hold (the same idea of the MCP digest). */
export const adapterVersion = 1;
export function adapterDigest(spec: ReadSpec): string {
  return `sha256:${createHash('sha256').update(JSON.stringify({ id: spec.id, provider: spec.provider, service: spec.service, version: adapterVersion, parameters: spec.parameters })).digest('hex')}`;
}
export const specById = (id: string): ReadSpec | undefined => readSpecs.find(spec => spec.id === id);
