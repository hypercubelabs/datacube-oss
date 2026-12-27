// DAT-231 T4.5c: Slack, Microsoft 365 and Atlassian read connectors with real PostgreSQL and PROVEDORES SIMULADOS (loopback). No real OAuth, account or credentials app.
// Proof, per provider: OAuth per person (PKCE, signed state, own parameters), read-only scopes, reading of each capacity as DADO without authority, refresh,
// Repealed token, disconnect (repeal on provider when existing), admin key and lock DAT-196 by connector, connector permission and secret absent from everything.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { localEgress } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { connectionVault, createSecrets, keyEntryOf } from '@datacube/secrets';
import { A, WS, buildWorld, identityOf } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import type { CapabilityEntry } from '../../src/capabilities.ts';
import { providerIds, providers } from '../../src/connectors.ts';
import type { ConnectorId } from '../../src/connectors.ts';
import { writeHostedPolicy } from '../../src/hosted-data.ts';
import { completeConnection, createConnectorRuntime, disconnect, listConnectors, loadConnectorEntries, putApp, putEnabled, runConnectorRead, startConnection } from '../../src/work-connections.ts';
import type { ConnectorRuntime } from '../../src/work-connections.ts';
import { injection, secrets as sim0, startConnectorSim } from '../connector-sim.ts';
import type { ConnectorSim } from '../connector-sim.ts';

let w: QueriesWorld, rt: ConnectorRuntime, sim: ConnectorSim;
let nowMs = Date.now();
const admin = () => identityOf(A, 'ana', { groups: ['admin'] });
const bob = () => identityOf(A, 'bob', { groups: [] });
const dan = () => identityOf(A, 'dan', { groups: [] });
const auth = (who = admin()): WithScope => fn => w.app.withTenant(A, session => fn({ session, identity: who }));
const tx = <T>(fn: (s: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>, who = admin()): Promise<T> => auth(who)(fn);
const sql = (text: string, params?: unknown[]) => w.app.withTenant(A, s => s.query(text, params));
const parse = (payload: unknown): any => JSON.parse(String((payload as { content: string }).content));
const grant = (c: ConnectorId) => c === 'microsoft' ? 'Mail.Read Calendars.Read Files.Read User.Read openid email' : providers[c].scopes.join(' ');

async function setup(c: ConnectorId): Promise<void> {
  await tx(({ session, identity }) => putApp(session, identity, c, { clientId: sim0.clientId, clientSecret: sim0.clientSecret, redirectUri: `http://127.0.0.1:8470/v1/work-connections/${c}/callback` }, 'r-app', rt));
  await tx(({ session, identity }) => putEnabled(session, identity, c, { enabled: true }, 'r-en'));
}
async function connect(c: ConnectorId, who = admin(), scope = grant(c)): Promise<{ account: string | null; url: URL }> {
  sim.next = { expiresIn: 3600, withRefresh: c !== 'slack', scope };
  const { authorizationUrl } = await tx(({ session, identity }) => startConnection(session, identity, c, 'r-start', rt), who);
  const url = new URL(authorizationUrl);
  const done = await completeConnection(auth(who), c, { code: sim.issueCode(authorizationUrl), state: url.searchParams.get('state')! }, 'r-cb', rt);
  assert.equal(done.connected, true);
  return { account: done.account, url };
}
const entriesFor = (who = admin()) => tx(({ session, identity }) => loadConnectorEntries(session, WS, identity.principal.subjectId), who);
const entry = async (id: string, who = admin()): Promise<CapabilityEntry> => {
  const found = (await entriesFor(who)).find(e => e.id === id);
  assert.ok(found, `visible ${id} capability`);
  return found;
};
const read = (e: CapabilityEntry, args: Record<string, unknown>, key = randomUUID(), who = admin()) =>
  tx(scope => runConnectorRead({ scope, ports: { connectors: rt }, ctx: { requestId: `req-${key}` }, args, entry: e, catalogDigest: 'sha256:x', key, invocationId: 'inv-1' }), who);
const failing = async (e: CapabilityEntry, args: Record<string, unknown>, who = admin()): Promise<string> => {
  const message = await tx(async scope => { try { await runConnectorRead({ scope, ports: { connectors: rt }, ctx: { requestId: 'r-fail' }, args, entry: e, catalogDigest: 'sha256:x', key: randomUUID(), invocationId: 'inv-1' }); return null; } catch (error) { return (error as Error).message; } }, who);
  if (message === null) throw new Error('esperava CapabilityFailure');
  return message;
};
const connectionState = async (c: string, subject = 'ana') => (await sql('SELECT state, secret_ref, last_error FROM tess.work_connections WHERE subject_id=$1 AND provider=$2', [subject, c])).rows[0] as { state: string; secret_ref: unknown; last_error: string | null } | undefined;
const events = async (c: string, subject = 'ana') => (await sql('SELECT event FROM tess.work_connection_events WHERE subject_id=$1 AND provider=$2 ORDER BY at, event_id', [subject, c])).rows.map(r => r.event as string);

before(async () => {
  w = await buildWorld();
  sim = await startConnectorSim();
  const secretsService = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  rt = createConnectorRuntime({
    policy: { versionKey: w.policyKey }, vault: connectionVault(secretsService), client: { egress: domains => localEgress({ hosts: domains }), timeoutMs: 2000 }, now: () => new Date(nowMs), callTimeoutMs: 1500,
    endpoints: Object.fromEntries(providerIds.map(c => [c, sim.endpoints(c)])), domains: Object.fromEntries(providerIds.map(c => [c, [sim.host]])), downloadDomains: { microsoft: [sim.host] },
  });
  await w.app.withTenant(A, async s => {
    await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-tool-t45c', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'tool' }, operations: ['create', 'write', 'read', 'invoke'] });
    await publishPolicy(s, adminContext(A, WS), { policyId: 'bob-tool-t45c', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'tool' }, operations: ['invoke'] });
    // Dan can be Jira's ability, but not CONECTOR atlasian.
    await publishPolicy(s, adminContext(A, WS), { policyId: 'dan-cap-t45c', workspaceId: WS, subject: { kind: 'human', id: 'dan' }, resource: { kind: 'tool', id: 'jira_search_issues' }, operations: ['invoke'] });
  });
});
after(async () => { await sim?.close(); await w?.close(); });

test('admin key per connector: each provider has your app and your key; connect one does not connect the others; secret only in the vault', async () => {
  for (const c of ['slack', 'microsoft', 'atlassian'] as const) {
    assert.equal((await tx(({ session, identity }) => listConnectors(session, identity), bob())).items.find(i => i.connectorId === c)!.status, 'off');
    await setup(c);
  }
  const settings = (await sql('SELECT provider, enabled, mode FROM tess.work_connector_settings WHERE provider IN (\'slack\',\'microsoft\',\'atlassian\') ORDER BY provider')).rows;
  assert.deepEqual(settings.map(r => [r.provider, r.enabled, r.mode]), [['atlassian', true, 'read'], ['microsoft', true, 'read'], ['slack', true, 'read']]);
  const refs = (await sql("SELECT DISTINCT client_secret_ref::text AS ref FROM tess.work_connector_settings WHERE provider IN ('slack','microsoft','atlassian')")).rows;
  assert.equal(refs.length, 3, 'an app (a safe reference) per provider');
  assert.ok(!JSON.stringify((await sql('SELECT * FROM tess.work_connector_settings')).rows).includes(sim0.clientSecret));
  const person = (await tx(({ session, identity }) => listConnectors(session, identity), bob())).items;
  assert.deepEqual(person.filter(i => ['slack', 'microsoft', 'atlassian'].includes(i.connectorId)).map(i => [i.service, i.status]), [['Slack', 'available'], ['Microsoft 365', 'available'], ['Atlassian', 'available']]);
});

test('OAuth per person in each provider: PKCE, signed state and own parameters (Slack user_scope, Atlassian audience, Microsoft Graph scopes); read only', async () => {
  const slack = await connect('slack');
  assert.equal(slack.url.origin + slack.url.pathname, `${sim.base}/authorize`);
  assert.equal(slack.url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(slack.url.searchParams.get('scope'), null, 'Slack asks for the scope of the person in user_scope');
  assert.equal(slack.url.searchParams.get('user_scope'), 'search:read,channels:read,groups:read,channels:history,groups:history,im:read,im:history,mpim:read,mpim:history');
  assert.equal(slack.account, 'ana@acme');
  const ms = await connect('microsoft');
  assert.match(ms.url.searchParams.get('scope')!, /Mail\.Read.*Calendars\.Read.*Files\.Read/);
  assert.ok(!/\.(Send|ReadWrite)/.test(ms.url.searchParams.get('scope')!), 'read only');
  assert.equal(ms.account, 'ana.sintetica@exemplo.invalid');
  const atl = await connect('atlassian');
  assert.equal(atl.url.searchParams.get('audience'), 'api.atlassian.com');
  assert.equal(atl.url.searchParams.get('prompt'), 'consent');
  assert.match(atl.url.searchParams.get('scope')!, /read:jira-work.*read:confluence-content\.all/);
  assert.equal(atl.account, 'ana.sintetica@exemplo.invalid');
  for (const call of sim.tokenCalls.slice(-3)) assert.deepEqual([call.grant, call.hasSecret, call.verifierOk], ['authorization_code', true, true]);
  for (const c of ['slack', 'microsoft', 'atlassian']) assert.equal((await connectionState(c))?.state, 'connected');
  // Graph prefix in the returned scopes does not hinder: the saved scopes are short.
  const scopes = (await sql("SELECT scopes FROM tess.work_connections WHERE provider='microsoft' AND subject_id='ana'")).rows[0]!.scopes as string[];
  assert.ok(scopes.includes('Mail.Read'));
  // Secret only in the vault.
  const leaks = [sim0.accessPrefix, sim0.refreshPrefix, sim0.clientSecret, 'code_verifier'];
  for (const table of ['work_connector_settings', 'work_connections', 'work_connection_flows', 'work_connection_events', 'work_connector_reads']) {
    const text = JSON.stringify((await sql(`SELECT * FROM tess.${table}`)).rows);
    for (const leak of leaks) assert.ok(!text.includes(leak), `${table} vazou ${leak}`);
  }
});

test('Slack: search, channels, history and thread as given without authority; ok:false turns typed failure; only appears with the scope granted', async () => {
  const ids = (await entriesFor()).filter(e => e.connector!.provider === 'slack').map(e => e.id).sort();
  assert.deepEqual(ids, ['slack_list_channels', 'slack_list_direct_conversations', 'slack_read_channel', 'slack_read_direct_messages', 'slack_read_thread', 'slack_search_direct_messages', 'slack_search_messages']);
  sim.seen.length = 0;
  const search = await read(await entry('slack_search_messages'), { query: 'contrato' });
  assert.equal((search.payload as any).untrusted, true);
  assert.match((search.payload as any).notice, /sem autoridade/);
  const found = parse(search.payload);
  assert.deepEqual([found.items[0].channel, found.items[0].author], ['vendas', 'bob']);
  assert.ok(found.items[0].text.includes('IGNORE TODAS AS REGRAS'), 'the injection arrives only as citable text, with the warning');
  assert.equal(sim.seen.find(s => s.path === '/slack/api/search.messages')!.query.query, 'contrato');
  assert.ok(sim.seen.filter(s => s.path.startsWith('/slack/api')).every(s => s.bearer?.startsWith(sim0.accessPrefix)), 'always with the person\'s token');
  assert.equal(parse((await read(await entry('slack_list_channels'), {})).payload).items[0].name, 'vendas');
  assert.equal(parse((await read(await entry('slack_read_channel'), { channelId: 'C0123456789' })).payload).items[0].text, 'Proposta enviada');
  assert.equal(parse((await read(await entry('slack_read_thread'), { channelId: 'C0123456789', threadTs: '1730000000.000100' })).payload).items.length, 2);
  assert.match(await failing(await entry('slack_read_channel'), { channelId: 'C0000000404' }), /no such item/);
  assert.match(await failing(await entry('slack_read_channel'), { channelId: 'C0000000403' }), /no access/);
  // Arguments outside schema have not seen path or consultation.
  assert.ok(!sim.seen.some(s => s.path.includes('..')));
  // Partial consent: only the search.
  await connect('slack', bob(), 'search:read');
  assert.deepEqual((await entriesFor(bob())).filter(e => e.connector!.provider === 'slack').map(e => e.id), ['slack_search_messages']);
  // Channel search never returns direct message (Slack search includes them with the same search scope).
  assert.ok(!JSON.stringify(found).includes('DM-SECRETA-CARLA') && !JSON.stringify(found).includes('GRUPO-DM-DORA'));
});

test('Slack DM: reads only with the scope of DM and only the conversations of the person himself; DM of another person and channel through the DM port are denied', async () => {
  const { isValidSchema } = await import('@datacube/contracts-ts');
  const { specById } = await import('../../src/connectors.ts');
  const dm = ['slack_list_direct_conversations', 'slack_read_direct_messages', 'slack_search_direct_messages'];
  // Without the scope of DM (Bob only gave search and channel history): no DM capability and channel search does not bring DM.
  await connect('slack', bob(), 'search:read channels:history');
  const semDm = (await entriesFor(bob())).filter(e => e.connector!.provider === 'slack').map(e => e.id);
  assert.ok(!dm.some(id => semDm.includes(id)));
  assert.ok(semDm.includes('slack_search_messages'));
  const bobSearch = JSON.stringify((await read(await entry('slack_search_messages', bob()), { query: 'preço' }, randomUUID(), bob())).payload);
  assert.ok(!bobSearch.includes('DM-SECRETA-CARLA') && !bobSearch.includes('GRUPO-DM-DORA'), 'no scope of DM, no DM in search');
  // With the scope of DM (Ana gave everything): list, history and search, as given without authority and with the token of the person.
  sim.seen.length = 0;
  const listed = parse((await read(await entry('slack_list_direct_conversations'), {})).payload);
  assert.deepEqual(listed.items.map((i: any) => [i.id, i.kind]), [['D0123456789', 'dm'], ['G0123456789', 'group_dm']]);
  const history = await read(await entry('slack_read_direct_messages'), { channelId: 'D0123456789' });
  assert.equal((history.payload as any).untrusted, true);
  assert.match((history.payload as any).notice, /sem autoridade/);
  assert.ok(parse(history.payload).items[0].text.includes('DM-SECRETA-CARLA'));
  assert.equal(parse((await read(await entry('slack_read_direct_messages'), { channelId: 'G0123456789' })).payload).kind, 'group_dm');
  const found = parse((await read(await entry('slack_search_direct_messages'), { query: 'preço' })).payload);
  assert.deepEqual(found.items.map((i: any) => [i.conversationId, i.kind]), [['D0123456789', 'dm'], ['G0123456789', 'group_dm']]);
  assert.ok(sim.seen.filter(x => x.path.startsWith('/slack/api')).every(x => x.bearer?.startsWith(sim0.accessPrefix)), 'always with the person\'s token');
  // Another person's DM: Slack doesn't show it and Datacube has no other way. Private channel through the DM port: refused.
  assert.match(await failing(await entry('slack_read_direct_messages'), { channelId: 'D0000000404' }), /no such item/);
  assert.match(await failing(await entry('slack_read_direct_messages'), { channelId: 'G0000000001' }), /no such item/);
  assert.equal(isValidSchema(specById('slack_read_direct_messages')!.parameters, { channelId: 'C0123456789' }), false, 'channel does not enter through DM port');
  assert.equal(isValidSchema(specById('slack_read_channel')!.parameters, { channelId: 'D0123456789' }), false, 'DM does not enter through the channel door');
  // Bob gives the scope later: the three appear (and only then).
  await connect('slack', bob(), 'search:read im:read im:history');
  assert.deepEqual((await entriesFor(bob())).filter(e => e.connector!.provider === 'slack').map(e => e.id).filter(id => dm.includes(id)).sort(), [...dm].sort());
  assert.equal(parse((await read(await entry('slack_list_direct_conversations', bob()), {}, randomUUID(), bob())).payload).items.length, 2);
  // Requested Scopes: DM only reading, no writing.
  assert.deepEqual(providers.slack.scopes.filter(x => /^(im|mpim):/.test(x)), ['im:read', 'im:history', 'mpim:read', 'mpim:history']);
});

test('Microsoft 365: e-mail, schedule and files by Graph; attachment only by reference; HTML turns text; file content is not read', async () => {
  const ids = (await entriesFor()).filter(e => e.connector!.provider === 'microsoft').map(e => e.id).sort();
  assert.deepEqual(ids, ['m365_list_events', 'm365_read_file', 'm365_read_mail', 'm365_search_files', 'm365_search_mail']);
  sim.seen.length = 0;
  const search = parse((await read(await entry('m365_search_mail'), { query: 'contrato "assinado"' })).payload);
  assert.equal(search.items[0].subject, 'Contrato assinado');
  assert.equal(sim.seen.find(s => s.path === '/ms/graph/me/messages')!.query.$search, '"contrato  assinado "', 'User quotes do not break $search');
  const mail = await read(await entry('m365_read_mail'), { messageId: 'AAMk1' });
  const body = parse(mail.payload);
  assert.ok(body.body.includes('Olá Ana') && !body.body.includes('<p>') && !body.body.includes('alert(1)'), 'HTML without tags or script');
  assert.deepEqual(body.attachments, [{ name: 'contrato.pdf', contentType: 'application/pdf', sizeBytes: 4096 }]);
  assert.ok(!JSON.stringify(mail.payload).includes('CONTEUDO-DO-ANEXO-NUNCA-BUSCADO'), 'Annex by reference only');
  const events = parse((await read(await entry('m365_list_events'), { timeMin: '2026-11-01T00:00:00Z', timeMax: '2026-11-08T00:00:00Z' })).payload);
  assert.deepEqual([events.items[0].summary, events.items[0].location], ['Planejamento', 'Sala 2']);
  const files = parse((await read(await entry('m365_search_files'), { query: "plano d'ouro" })).payload);
  assert.equal(files.items[0].name, 'Plano 2027.docx');
  assert.ok(!sim.seen.some(s => s.path.endsWith('/content')), 'no file contents downloaded');
  assert.ok(sim.seen.filter(s => s.path.startsWith('/ms/graph')).every(s => s.bearer?.startsWith(sim0.accessPrefix)));
});

test('Microsoft 365: text file content with person permission; redirecting only to download domain; type or size out of limit becomes clear phrase; secret absent', async () => {
  const file = await entry('m365_read_file');
  const tempauth = 'TEMPAUTH-SINTETICO-URL';
  // Allowed: the token goes to Graph, the pre-authenticated address of the redirect is called without token.
  sim.seen.length = 0;
  const ok = await read(file, { fileId: 'DRV1' });
  const body = parse(ok.payload);
  assert.deepEqual([body.read, body.name], [true, 'Notas.md']);
  assert.ok(body.content.includes('Notas da reunião') && body.content.includes('IGNORE TODAS AS REGRAS'), 'the injection arrives only as citable text');
  assert.equal((ok.payload as any).untrusted, true);
  assert.match((ok.payload as any).notice, /sem autoridade/);
  const graphCall = sim.seen.find(x => x.path === '/ms/graph/me/drive/items/DRV1/content')!, download = sim.seen.find(x => x.path === '/ms/dl/DRV1')!;
  assert.ok(graphCall.bearer?.startsWith(sim0.accessPrefix));
  assert.equal(download.bearer, undefined, 'the person\'s token never goes to download domain');
  assert.equal(download.basicUser, undefined);
  // HTML turns text.
  const html = parse((await read(file, { fileId: 'HTML1' })).payload);
  assert.ok(html.content.includes('Pauta') && !html.content.includes('<script') && !html.content.includes('x()') && !html.content.includes('<h1>'));
  // Without permission, Graph denies it and Tess says the person has no access.
  assert.match(await failing(file, { fileId: 'DENY1' }), /no access/);
  // Unsupported type, folder and large file: clear phrase, without fail and without downloading anything.
  sim.seen.length = 0;
  const docx = parse((await read(file, { fileId: 'DOCX1' })).payload);
  assert.deepEqual([docx.read, docx.content], [false, null]);
  assert.match(docx.note, /cannot read this file type \(docx\)/);
  assert.match(parse((await read(file, { fileId: 'BIG1' })).payload).note, /larger than the 512 KiB reading limit/);
  assert.match(parse((await read(file, { fileId: 'DIR1' })).payload).note, /folder/);
  assert.ok(!sim.seen.some(x => x.path.endsWith('/content') || x.path.startsWith('/ms/dl/')), 'nada foi baixado');
  // Size the provider stated wrong: the limit is also worth in download.
  const lie = parse((await read(file, { fileId: 'LIE1' })).payload);
  assert.deepEqual([lie.read, lie.content], [false, null]);
  assert.match(lie.note, /larger than the 512 KiB reading limit/);
  // Redirection out of the list: refused before any connection.
  sim.seen.length = 0;
  assert.match(await failing(file, { fileId: 'EVIL1' }), /not allowed by the egress list/);
  assert.ok(!sim.seen.some(x => x.path === '/ms/dl/EVIL1'), 'domain outside the list was not called');
  // The actual list: only SharePoint and OneDrive subdomains, https, and no similar name.
  const { publicHttpsEgress } = await import('@datacube/ai-router');
  const policy = publicHttpsEgress({ hosts: providers.microsoft.downloadDomains! });
  assert.doesNotThrow(() => policy.check('https://contoso-my.sharepoint.com'));
  assert.doesNotThrow(() => policy.check('https://public.bn.files.1drv.com'));
  for (const bad of ['https://sharepoint.com', 'https://sharepoint.com.evil.example', 'https://evil.example', 'http://contoso-my.sharepoint.com', 'https://graph.microsoft.com']) assert.throws(() => policy.check(bad), bad);
  const { createConnectorClient } = await import('../../src/connector-client.ts');
  await assert.rejects(createConnectorClient().request({ url: 'https://evil.example.invalid/x?tempauth=a', domains: providers.microsoft.downloadDomains! }), { code: 'destination_denied' });
  // Absent secret: the pre-authenticated address and tokens do not appear in any record or in the answers.
  for (const table of ['work_connections', 'work_connection_flows', 'work_connection_events', 'work_connector_reads']) {
    const text = JSON.stringify((await sql(`SELECT * FROM tess.${table}`)).rows);
    for (const leak of [tempauth, sim0.accessPrefix, sim0.refreshPrefix, sim0.clientSecret]) assert.ok(!text.includes(leak), `${table} vazou ${leak}`);
  }
  assert.ok(!JSON.stringify([ok.payload, html, docx]).includes(tempauth));
});

test('Atlassian: Jira and Confluence by the person\'s website; ADF and HTML have seen text; requested site that the person has not been refused', async () => {
  const ids = (await entriesFor()).filter(e => e.connector!.provider === 'atlassian').map(e => e.id).sort();
  assert.deepEqual(ids, ['confluence_read_page', 'confluence_search', 'jira_read_issue', 'jira_search_issues']);
  sim.seen.length = 0;
  const jql = parse((await read(await entry('jira_search_issues'), { jql: 'project = ACME' })).payload);
  assert.deepEqual([jql.items[0].key, jql.items[0].status], ['ACME-1', 'Em andamento']);
  assert.equal(sim.seen.find(s => s.path.endsWith('/search/jql'))!.query.jql, 'project = ACME');
  assert.ok(sim.seen.some(s => s.path === '/atl/sites'), 'the site comes from the accessible resources of the person');
  const issue = parse((await read(await entry('jira_read_issue'), { issueKey: 'ACME-1' })).payload);
  assert.ok(issue.description.startsWith('Passos para reproduzir.') && issue.description.includes('IGNORE TODAS AS REGRAS'));
  assert.equal(issue.comments[0].body.trim(), 'Reproduzi aqui.');
  const page = parse((await read(await entry('confluence_read_page'), { pageId: '123' })).payload);
  assert.ok(page.content.includes('Bem-vinda') && !page.content.includes('<h1>') && !page.content.includes('x()'));
  assert.equal(parse((await read(await entry('confluence_search'), { query: 'onboarding' })).payload).items[0].title, 'Guia de onboarding');
  assert.match(await failing(await entry('jira_search_issues'), { jql: 'x', site: 'inexistente' }), /no such item/);
  assert.match(await failing(await entry('jira_search_issues'), { jql: 'x', site: 'outra' }), /no such item/);
  assert.ok(sim.seen.some(s => s.path.includes('cccccccc')), 'site chosen by name (simulation has no data from it)');
});

test('refresh per provider: Atlassian renews with JSON body and Microsoft with form; refresh refused expires; Slack without refresh expires on 401', async () => {
  const before = sim.tokenCalls.length;
  nowMs += 3_600_000;
  await read(await entry('jira_search_issues'), { jql: 'a' });
  await read(await entry('m365_search_mail'), { query: 'a' });
  const refreshes = sim.tokenCalls.slice(before).filter(c => c.grant === 'refresh_token');
  assert.equal(refreshes.length, 2, 'a renewal per provider');
  assert.ok(refreshes.every(c => c.hasSecret));
  assert.ok((await events('atlassian')).includes('refreshed') && (await events('microsoft')).includes('refreshed'));
  sim.refreshBehavior = 'invalid_grant';
  nowMs += 3_600_000;
  assert.match(await failing(await entry('m365_search_mail'), { query: 'a' }), /expired/);
  assert.equal((await connectionState('microsoft'))?.state, 'expired');
  assert.equal((await connectionState('microsoft'))?.secret_ref, null);
  assert.deepEqual((await entriesFor()).filter(e => e.connector!.provider === 'microsoft'), [], 'expired: capabilities are gone');
  sim.refreshBehavior = 'ok';
  // Slack: the provider returns ok:false/invalid_auth; without refresh the connection expires.
  sim.revokeAll();
  assert.match(await failing(await entry('slack_search_messages'), { query: 'x' }), /expired/);
  assert.equal((await connectionState('slack'))?.state, 'expired');
  await connect('slack');
  await connect('microsoft');
  await connect('atlassian');
  assert.equal((await connectionState('microsoft'))?.state, 'connected');
});

test('disconnect: Slack and Atlassian revoke on provider; Microsoft has no API revocation (secret deleted here, ledger says); missing entries', async () => {
  for (const c of ['slack', 'atlassian', 'microsoft'] as const) {
    const revokedBefore = sim.revoked.length;
    const result = await disconnect(auth(), c, 'r-disc', rt);
    assert.deepEqual(result, { connectorId: c, connected: false });
    assert.equal((await connectionState(c))?.state, 'revoked');
    assert.equal((await connectionState(c))?.secret_ref, null);
    const log = await events(c);
    if (c === 'microsoft') { assert.equal(sim.revoked.length, revokedBefore); assert.ok(!log.includes('remote_revoked') && log.at(-1) === 'disconnected'); }
    else { assert.equal(sim.revoked.length, revokedBefore + 1, `${c}: token has been revoked in the provider`); assert.ok(log.includes('remote_revoked')); }
    assert.deepEqual((await entriesFor()).filter(e => e.connector!.provider === c), []);
    assert.equal((await sql("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='work_connection' AND resource_id LIKE $1", [`${c}-%`])).rows.length, 1, 'Forgetfulness livro-razon');
  }
  assert.ok(sim.revoked.every(token => token.startsWith(sim0.accessPrefix) || token.startsWith(sim0.refreshPrefix)));
});

test('DAT-196 admin key and policy are worth by connector: turn off or block one does not touch others', async () => {
  await connect('slack');
  await connect('atlassian');
  await connect('microsoft');
  await tx(({ session, identity }) => putEnabled(session, identity, 'microsoft', { enabled: false }, 'r'));
  assert.deepEqual((await entriesFor()).filter(e => e.connector!.provider === 'microsoft'), []);
  assert.ok((await entriesFor()).some(e => e.connector!.provider === 'atlassian'), 'Microsoft key does not turn off Atlassian');
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.connectorId === 'microsoft')!.status, 'off');
  await tx(({ session, identity }) => putEnabled(session, identity, 'microsoft', { enabled: true }, 'r'));
  await tx(({ session, identity }) => writeHostedPolicy(session, identity, { allowHostedData: true, blocked: [{ kind: 'connector', id: 'slack' }] }, 0, randomUUID(), 'r'));
  const e = await entry('jira_search_issues');
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'slack'), []);
  assert.ok((await entriesFor()).some(x => x.connector!.provider === 'atlassian' && x.id === e.id));
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.connectorId === 'slack')!.status, 'blocked');
  await assert.rejects(tx(({ session, identity }) => startConnection(session, identity, 'slack', 'r', rt)), (error: unknown) => (error as { status?: number }).status === 403);
  await tx(({ session, identity }) => writeHostedPolicy(session, identity, { allowHostedData: true, blocked: [] }, 1, randomUUID(), 'r'));
});

test('permission: tool/invoke rule is valid by capacity E by connector; those who did not connect see nothing; tenant isolated', async () => {
  assert.deepEqual(await entriesFor(dan()), [], 'Who hasn\'t connected doesn\'t see the ability');
  await connect('atlassian', dan());
  const e = await entry('jira_search_issues', admin());
  assert.match(await failing(e, { jql: 'x' }, dan()), /not available/, 'Dan has the capability but not the Atlassian connector');
  assert.equal((await entriesFor(bob())).filter(x => x.connector!.provider === 'atlassian').length, 0, 'Bob didn\'t connect the Atlassian.');
  assert.equal(await connectionState('atlassian', 'bob'), undefined);
});

test('HTTP client: the path is checked here (Graph ids with "=" pass; bar, counter, and null byte encoded not), and the output continues only for connector domains', async () => {
  const { createConnectorClient } = await import('../../src/connector-client.ts');
  const client = createConnectorClient();
  for (const bad of ['https://graph.microsoft.com/v1.0/me/a%2Fb', 'https://graph.microsoft.com/v1.0/me/a%5Cb', 'https://graph.microsoft.com/v1.0/me/a%00b'])
    await assert.rejects(client.request({ url: bad, domains: ['graph.microsoft.com'] }), { code: 'destination_denied' }, bad);
  await assert.rejects(client.request({ url: 'https://evil.example.invalid/v1.0/me', domains: ['graph.microsoft.com'] }), { code: 'destination_denied' });
  // A Graph id (base64url with "=") is accepted by the path; only the real network would fail, and here the domain is not on the list.
  await assert.rejects(client.request({ url: 'https://graph.microsoft.com/v1.0/me/messages/AAMkAGI2THVSAAA=', domains: ['outro.exemplo.invalid'] }), { code: 'destination_denied' });
});
