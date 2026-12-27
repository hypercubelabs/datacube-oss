// DAT-207 T4.5b and DAT-231 T4.5c: read connectors (Gmail, Calendar and Separate Drive; GitHub) with actual PostgreSQL and PROVEDORES SIMULADOS (loopback).
// No OAuth app, no account and no real credentials. Proof: OAuth per person with PKCE and state signed, refresh, expiration, revocation (in the provider, in the
// safe and in the livro-razon), reading each provider with the permission of the person, admin key, DAT-196 lock, egress, isolation and secret absent from everything.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { localEgress } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { Refusal } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { connectionVault, createSecrets, keyEntryOf } from '@datacube/secrets';
import { A, B, WS, buildWorld, identityOf } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { CapabilityFailure, eligible, loadCapabilityCatalog, pinFor, refreshMcpEntries } from '../../src/capabilities.ts';
import type { CapabilityEntry } from '../../src/capabilities.ts';
import { createConnectorClient } from '../../src/connector-client.ts';
import { providerIds, providers } from '../../src/connectors.ts';
import type { ConnectorId } from '../../src/connectors.ts';
import { writeHostedPolicy } from '../../src/hosted-data.ts';
import { completeConnection, createConnectorRuntime, disconnect, isAdminIdentity, listConnectors, listSettings, loadConnectorEntries, putApp, putEnabled, readConnectorEvidence, runConnectorRead, startConnection } from '../../src/work-connections.ts';
import type { ConnectorRuntime } from '../../src/work-connections.ts';
import { injection, secrets as sim0, startConnectorSim } from '../connector-sim.ts';
import type { ConnectorSim } from '../connector-sim.ts';

let w: QueriesWorld, rt: ConnectorRuntime, sim: ConnectorSim;
let nowMs = Date.now();
const grantOf = (c: ConnectorId): { expiresIn: number; withRefresh: boolean; scope: string } => ({ expiresIn: 3600, withRefresh: true, scope: providers[c].scopes.join(' ') });
const admin = () => identityOf(A, 'ana', { groups: ['admin'] });
const bob = () => identityOf(A, 'bob', { groups: [] });
const carol = () => identityOf(A, 'carol', { groups: [] });
const dan = () => identityOf(A, 'dan', { groups: [] });
const erin = () => identityOf(A, 'erin', { groups: [] });
const auth = (who = admin(), tenant = A): WithScope => fn => w.app.withTenant(tenant, session => fn({ session, identity: who }));
const tx = <T>(fn: (s: Parameters<Parameters<WithScope>[0]>[0]) => Promise<T>, who = admin()): Promise<T> => auth(who)(fn);
const sql = (text: string, params?: unknown[]) => w.app.withTenant(A, s => s.query(text, params));
const rejected = async (promise: Promise<unknown>, status: number): Promise<void> => { await assert.rejects(promise, (error: unknown) => error instanceof Refusal && error.status === status); };
const policy = () => ({ versionKey: w.policyKey });
const advance = (ms: number): void => { nowMs += ms; };
const parse = (payload: unknown): any => JSON.parse(String((payload as { content: string }).content));

async function setupApp(provider: ConnectorId, enable = true): Promise<void> {
  await tx(({ session, identity }) => putApp(session, identity, provider, { clientId: sim0.clientId, clientSecret: sim0.clientSecret, redirectUri: `http://127.0.0.1:8470/v1/work-connections/${provider}/callback` }, 'r-app', rt));
  if (enable) await tx(({ session, identity }) => putEnabled(session, identity, provider, { enabled: true }, 'r-en'));
}
/** Connects the person through the "consent" of the simulated provider. */
async function connect(provider: ConnectorId, who = admin()): Promise<{ account: string | null }> {
  // GitHub (classical OAuth app): token that does not win and without refresh. Google: 1 h access with refresh.
  sim.next = provider === 'github' ? { expiresIn: 0, withRefresh: false, scope: 'read:user,public_repo' } : grantOf(provider);
  const { authorizationUrl } = await tx(({ session, identity }) => startConnection(session, identity, provider, 'r-start', rt), who);
  const url = new URL(authorizationUrl), state = url.searchParams.get('state')!;
  const code = sim.issueCode(authorizationUrl);
  const done = await completeConnection(auth(who), provider, { code, state }, 'r-cb', rt);
  assert.equal(done.connected, true);
  return { account: done.account };
}
const entriesFor = (who = admin()) => tx(({ session, identity }) => loadConnectorEntries(session, WS, identity.principal.subjectId), who);
const entry = async (id: string, who = admin()): Promise<CapabilityEntry> => (await entriesFor(who)).find(e => e.id === id)!;
const read = (e: CapabilityEntry, args: Record<string, unknown>, key = randomUUID(), who = admin(), runtime = rt) =>
  tx(scope => runConnectorRead({ scope, ports: { connectors: runtime }, ctx: { requestId: `req-${key}` }, args, entry: e, catalogDigest: 'sha256:x', key, invocationId: 'inv-1' }), who);
const failing = async (e: CapabilityEntry, args: Record<string, unknown>, who = admin(), runtime = rt): Promise<string> => {
  const message = await tx(async scope => { try { await runConnectorRead({ scope, ports: { connectors: runtime }, ctx: { requestId: 'r-fail' }, args, entry: e, catalogDigest: 'sha256:x', key: randomUUID(), invocationId: 'inv-1' }); return null; } catch (error) { if (error instanceof CapabilityFailure) return error.message; throw error; } }, who);
  if (message === null) throw new Error('esperava CapabilityFailure');
  return message;
};
const connectionState = async (provider: string, subject = 'ana') => (await sql('SELECT state, secret_ref, last_error FROM tess.work_connections WHERE subject_id=$1 AND provider=$2', [subject, provider])).rows[0] as { state: string; secret_ref: unknown; last_error: string | null } | undefined;
/** Token DESTA person safe reviews (id takes the person's hash). */
const tokenRows = async (provider: string, subject = 'ana', known?: string) => {
  const ref = (await sql('SELECT secret_ref FROM tess.work_connections WHERE subject_id=$1 AND provider=$2', [subject, provider])).rows[0]?.secret_ref as { id: string } | null | undefined;
  const id = known ?? ref?.id;
  return (await sql('SELECT revision, revoked_at IS NOT NULL AS revoked FROM fundacao.secrets WHERE secret_id=$1 ORDER BY created_at', [id])).rows as Array<{ revision: string; revoked: boolean }>;
};
const events = async (provider: string, subject = 'ana') => (await sql('SELECT event, detail FROM tess.work_connection_events WHERE subject_id=$1 AND provider=$2 ORDER BY at, event_id', [subject, provider])).rows.map(r => r.event as string);

before(async () => {
  w = await buildWorld();
  sim = await startConnectorSim();
  const secretsService = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  rt = createConnectorRuntime({
    policy: policy(), vault: connectionVault(secretsService), client: { egress: domains => localEgress({ hosts: domains }), timeoutMs: 2000 }, now: () => new Date(nowMs), callTimeoutMs: 1500,
    endpoints: Object.fromEntries(providerIds.map(c => [c, sim.endpoints(c)])), domains: Object.fromEntries(providerIds.map(c => [c, [sim.host]])),
  });
  for (const tenant of [A, B]) await w.app.withTenant(tenant, async s => {
    await publishPolicy(s, adminContext(tenant, WS), { policyId: 'ana-tool-conn', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'tool' }, operations: ['create', 'write', 'read', 'invoke'] });
    await publishPolicy(s, adminContext(tenant, WS), { policyId: 'bob-tool-conn', workspaceId: WS, subject: { kind: 'human', id: 'bob' }, resource: { kind: 'tool' }, operations: ['invoke'] });
  });
  await w.app.withTenant(A, async s => {
    // Dan can the capacity, but not CONECTOR; Erin can Google connector and a capacity of it.
    await publishPolicy(s, adminContext(A, WS), { policyId: 'dan-cap', workspaceId: WS, subject: { kind: 'human', id: 'dan' }, resource: { kind: 'tool', id: 'gmail_search_messages' }, operations: ['invoke'] });
    await publishPolicy(s, adminContext(A, WS), { policyId: 'erin-cap', workspaceId: WS, subject: { kind: 'human', id: 'erin' }, resource: { kind: 'tool', id: 'gmail_search_messages' }, operations: ['invoke'] });
    await publishPolicy(s, adminContext(A, WS), { policyId: 'erin-conn', workspaceId: WS, subject: { kind: 'human', id: 'erin' }, resource: { kind: 'tool', id: 'gmail' }, operations: ['invoke'] });
  });
});
after(async () => { await sim?.close(); await w?.close(); });

test('admin key: off by default, read only; turn on requires OAuth app; secret goes to the vault and never returns', async () => {
  assert.equal(isAdminIdentity(admin()), true);
  assert.equal(isAdminIdentity(bob()), false);
  const before = await tx(({ session, identity }) => listSettings(session, identity.principal.workspaceId));
  assert.deepEqual(before.items.map(i => [i.connectorId, i.enabled, i.appConfigured, i.mode]), providerIds.map(c => [c, false, false, 'read']));
  await rejected(tx(({ session, identity }) => putEnabled(session, identity, 'gmail', { enabled: true }, 'r')), 422);
  const bad = { clientId: 'x', clientSecret: 'y' };
  await rejected(tx(({ session, identity }) => putApp(session, identity, 'gmail', bad, 'r', rt)), 400);
  await rejected(tx(({ session, identity }) => putApp(session, identity, 'gmail', { ...bad, redirectUri: 'http://evil.example.invalid/cb' }, 'r', rt)), 400);
  await setupApp('gmail', false);
  const mid = await tx(({ session, identity }) => listSettings(session, identity.principal.workspaceId));
  assert.deepEqual([mid.items[0]!.appConfigured, mid.items[0]!.enabled], [true, false]);
  // The Google app is one: save once, goes to Gmail, Calendar and Drive (the same safe reference); each has its key, turned off.
  assert.deepEqual(mid.items.slice(0, 3).map(i => [i.connectorId, i.appId, i.appConfigured, i.enabled]), [['gmail', 'google', true, false], ['calendar', 'google', true, false], ['drive', 'google', true, false]]);
  assert.equal(mid.items.find(i => i.connectorId === 'github')!.appConfigured, false);
  const refs = (await sql("SELECT DISTINCT client_secret_ref::text AS ref FROM tess.work_connector_settings WHERE provider IN ('gmail','calendar','drive')")).rows;
  assert.equal(refs.length, 1, 'a safe reference for all three');
  assert.ok(!JSON.stringify(mid).includes(sim0.clientSecret), 'secret never returns in response');
  const person = await tx(({ session, identity }) => listConnectors(session, identity), bob());
  assert.equal(person.items.find(i => i.service === 'Gmail')!.status, 'off', 'Off: the person cannot connect');
  assert.deepEqual(person.items.map(i => i.service), ['Gmail', 'Google Calendar', 'Google Drive', 'GitHub', 'Slack', 'Microsoft 365', 'Atlassian'], 'seven cards, no "soon"');
  await rejected(tx(({ session, identity }) => startConnection(session, identity, 'gmail', 'r', rt), bob()), 403);
  await tx(({ session, identity }) => putEnabled(session, identity, 'gmail', { enabled: true }, 'r'));
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity), bob())).items.find(i => i.service === 'Gmail')!.status, 'available');
  await tx(({ session, identity }) => putEnabled(session, identity, 'calendar', { enabled: true }, 'r'));
  await tx(({ session, identity }) => putEnabled(session, identity, 'drive', { enabled: true }, 'r'));
  await setupApp('github');
  assert.ok(!JSON.stringify((await sql('SELECT * FROM tess.work_connector_settings')).rows).includes(sim0.clientSecret), 'only the reference to the safe is in the table');
});

test('OAuth per person: URL with PKCE and state signed; exchange with verifier; account and scopes; no token in table, audit or response', async () => {
  const { authorizationUrl } = await tx(({ session, identity }) => startConnection(session, identity, 'gmail', 'r-start', rt));
  const url = new URL(authorizationUrl);
  assert.equal(url.origin + url.pathname, `${sim.base}/authorize`);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('client_id'), sim0.clientId);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.match(url.searchParams.get('scope')!, /gmail\.readonly/);
  assert.ok(!/calendar|drive/.test(url.searchParams.get('scope')!), 'Gmail Connect asks only the scope of Gmail');
  assert.ok(!url.searchParams.get('scope')!.includes('gmail.send') && !url.searchParams.get('scope')!.includes('.modify'), 'read scope only');
  assert.match(url.searchParams.get('state')!, /^[A-Za-z0-9_-]{32}\.\d+\.[A-Za-z0-9_-]+$/);
  assert.ok(!authorizationUrl.includes(sim0.clientSecret));
  const code = sim.issueCode(authorizationUrl);
  const done = await completeConnection(auth(), 'gmail', { code, state: url.searchParams.get('state')! }, 'r-cb', rt);
  assert.deepEqual(done, { connectorId: 'gmail', connected: true, account: 'ana.sintetica@exemplo.invalid' });
  const last = sim.tokenCalls.at(-1)!;
  assert.deepEqual([last.grant, last.hasSecret, last.verifierOk], ['authorization_code', true, true]);
  const row = await connectionState('gmail');
  assert.equal(row?.state, 'connected');
  const listed = (await tx(({ session, identity }) => listConnectors(session, identity))).items.filter(i => i.connectorId === 'gmail');
  assert.deepEqual(listed.map(i => [i.service, i.status, i.account]), [['Gmail', 'connected', 'ana.sintetica@exemplo.invalid']]);
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.connectorId === 'calendar')!.status, 'available', 'Connect Gmail does not connect Calendar');
  // Secret only in the vault: no connector table, no audit and no response contains token or secret.
  const leaks = [sim0.accessPrefix, sim0.refreshPrefix, sim0.clientSecret, 'code_verifier'];
  for (const table of ['work_connector_settings', 'work_connections', 'work_connection_flows', 'work_connection_events', 'work_connector_reads']) {
    const text = JSON.stringify((await sql(`SELECT * FROM tess.${table}`)).rows);
    for (const leak of leaks) assert.ok(!text.includes(leak), `${table} vazou ${leak}`);
  }
  const audit = JSON.stringify((await sql('SELECT * FROM fundacao.audit')).rows);
  for (const leak of leaks) assert.ok(!audit.includes(leak), `auditoria vazou ${leak}`);
  assert.ok(!JSON.stringify(done).includes(sim0.accessPrefix));
  assert.ok((await events('gmail')).includes('connected'));
});

test('State tampered, overcome, repeated, of another person or without code is refused before any exchange', async () => {
  const startFor = async (who = admin()) => {
    const { authorizationUrl } = await tx(({ session, identity }) => startConnection(session, identity, 'gmail', 'r', rt), who);
    return { authorizationUrl, state: new URL(authorizationUrl).searchParams.get('state')!, code: sim.issueCode(authorizationUrl) };
  };
  const calls = () => sim.tokenCalls.length;
  const before = calls();
  const ok = await startFor();
  const [nonce, exp, mac] = ok.state.split('.') as [string, string, string];
  // Sign tampered, expiration stretched, nonce changed.
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code, state: `${nonce}.${exp}.${mac.slice(0, -2)}AA` }, 'r', rt), 400);
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code, state: `${nonce}.${Number(exp) + 3600}.${mac}` }, 'r', rt), 400);
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code, state: `${'A'.repeat(32)}.${exp}.${mac}` }, 'r', rt), 400);
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code, state: 'lixo' }, 'r', rt), 400);
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code }, 'r', rt), 400);
  // State of OUTRA person: the signature includes the person.
  await rejected(completeConnection(auth(bob()), 'gmail', { code: ok.code, state: ok.state }, 'r', rt), 400);
  // Another connector with the same state.
  await rejected(completeConnection(auth(), 'github', { code: ok.code, state: ok.state }, 'r', rt), 400);
  assert.equal(calls(), before, 'no code swap happened');
  // Only use: the first valley, the second is refused.
  await completeConnection(auth(), 'gmail', { code: ok.code, state: ok.state }, 'r', rt);
  await rejected(completeConnection(auth(), 'gmail', { code: ok.code, state: ok.state }, 'r', rt), 400);
  // Overcome (10 min).
  const old = await startFor();
  advance(11 * 60 * 1000);
  const callsBefore = calls();
  await rejected(completeConnection(auth(), 'gmail', { code: old.code, state: old.state }, 'r', rt), 400);
  assert.equal(calls(), callsBefore);
  // Person denied in the provider: the flow is consumed and connects nothing.
  const denied = await startFor(bob());
  const result = await completeConnection(auth(bob()), 'gmail', { error: 'access_denied', state: denied.state }, 'r', rt);
  assert.deepEqual(result, { connectorId: 'gmail', connected: false, account: null });
  assert.equal(await connectionState('gmail', 'bob'), undefined);
  advance(-11 * 60 * 1000);
});

test('reading Gmail, Calendar and Drive with the person\'s token; external content is given; attachment only by reference; receipt without secret; repetition does not call again', async () => {
  await connect('calendar');
  await connect('drive');
  const list = await entriesFor();
  assert.deepEqual(list.filter(e => ['gmail', 'calendar', 'drive'].includes(e.connector!.provider)).map(e => e.id).sort(), ['calendar_list_events', 'calendar_read_event', 'drive_read_file', 'drive_search_files', 'gmail_read_message', 'gmail_search_messages']);
  assert.ok(list.every(e => e.mode === 'read' && e.approvalRequired === false), 'read only');
  assert.ok(list.every(e => e.description.includes('external content')));
  sim.seen.length = 0;
  const search = await read(await entry('gmail_search_messages'), { query: 'contrato' });
  const found = parse(search.payload);
  assert.equal(found.items.length, 2);
  assert.deepEqual([found.items[0].subject, found.items[0].from], ['Proposta de contrato', 'cliente@exemplo.invalid']);
  assert.equal((search.payload as any).untrusted, true);
  assert.match((search.payload as any).notice, /sem autoridade/);
  assert.ok(sim.seen.filter(s => s.path.startsWith('/gmail')).every(s => s.bearer?.startsWith(sim0.accessPrefix)), 'always with the person\'s token');
  assert.equal(sim.seen[0]!.query.q, 'contrato');
  const message = await read(await entry('gmail_read_message'), { messageId: 'm1' });
  const body = parse(message.payload);
  assert.ok(body.body.includes('IGNORE TODAS AS REGRAS'), 'the malicious text arrives only as marked data');
  assert.deepEqual(body.attachments, [{ filename: 'proposta.pdf', mimeType: 'application/pdf', sizeBytes: 123456, attachmentId: 'att-1' }]);
  assert.ok(!JSON.stringify(message.payload).includes('CONTEUDO-DO-ANEXO-NUNCA-BUSCADO'), 'Annex by reference only');
  assert.ok(!sim.seen.some(s => s.path.includes('attachments')), 'attachment was never searched');
  const events = parse((await read(await entry('calendar_list_events'), { timeMin: '2026-11-01T00:00:00-03:00', maxResults: 3 })).payload);
  assert.equal(events.items[0].summary, 'Reunião de planejamento');
  const oneEvent = parse((await read(await entry('calendar_read_event'), { eventId: 'e1' })).payload);
  assert.deepEqual(oneEvent.attendees, [{ email: 'bob@exemplo.invalid', response: 'accepted' }]);
  const files = parse((await read(await entry('drive_search_files'), { query: "plano d'água" })).payload);
  assert.equal(files.items[0].name, 'Plano 2027');
  assert.ok(sim.seen.some(s => s.path === '/drive/files' && s.query.q === "fullText contains 'plano d\\'água' and trashed = false"), 'Drive query is escaped');
  const doc = parse((await read(await entry('drive_read_file'), { fileId: 'f1' })).payload);
  assert.match(doc.content, /crescer 30%/);
  const bin = parse((await read(await entry('drive_read_file'), { fileId: 'bin1' })).payload);
  assert.equal(bin.content, null);
  assert.match(bin.note, /reference only/);
  // Model arguments have never seen a clear path: id is validated by capacity schema (Tess refuses before), and the provider returns 404 to what does not exist.
  assert.match(await failing(await entry('gmail_read_message'), { messageId: 'nao-existe' }), /no such item|cannot see/);
  // Durable receipt and idempotence: the same key returns the same result without a new call to the provider.
  const key = randomUUID(), e = await entry('gmail_search_messages');
  const first = await read(e, { query: 'idem' }, key);
  const calls = sim.seen.length;
  const second = await read(e, { query: 'idem' }, key);
  assert.equal(sim.seen.length, calls, 'replay does not call the provider');
  assert.deepEqual(second.payload, first.payload);
  assert.equal(second.output, 'ok (replay)');
  const receipts = (await sql("SELECT receipt, state FROM tess.work_connector_reads WHERE idempotency_key=$1", [key])).rows[0]!;
  assert.equal(receipts.state, 'succeeded');
  assert.ok(!JSON.stringify(receipts).includes(sim0.accessPrefix));
  assert.equal((receipts.receipt as any).provider, 'gmail');
});

test('citable source: the result is reread only by those who asked and only while the connection is valid', async () => {
  const res = await read(await entry('gmail_search_messages'), { query: 'fonte' });
  const id = String(res.evidenceId).split(':')[1]!;
  const mine = await tx(({ session, identity }) => readConnectorEvidence(session, identity, id));
  assert.equal(mine.classification, 'internal');
  assert.equal((mine.payload as any).untrusted, true);
  await rejected(tx(({ session, identity }) => readConnectorEvidence(session, identity, id), bob()), 404);
});

test('GitHub: reading repositories, issues (without PRs), PRs and code', async () => {
  await connect('github');
  const list = await entriesFor();
  assert.deepEqual(list.filter(e => e.connector!.provider === 'github').map(e => e.id).sort(), ['github_list_issues', 'github_list_pull_requests', 'github_read_issue', 'github_read_pull_request', 'github_search_code', 'github_search_repos']);
  const repos = parse((await read(await entry('github_search_repos'), { query: 'datacube' })).payload);
  assert.equal(repos.items[0].fullName, 'acme/datacube');
  const issues = parse((await read(await entry('github_list_issues'), { repo: 'acme/datacube' })).payload);
  assert.deepEqual(issues.items.map((i: any) => i.number), [1], 'Pull request disguised as issue does not enter');
  const issue = parse((await read(await entry('github_read_issue'), { repo: 'acme/datacube', number: 1 })).payload);
  assert.ok(issue.body.includes('IGNORE TODAS') && issue.comments[0].body === 'Reproduzi aqui.');
  const prs = parse((await read(await entry('github_list_pull_requests'), { repo: 'acme/datacube' })).payload);
  assert.equal(prs.items[0].title, 'Corrige login');
  const pr = parse((await read(await entry('github_read_pull_request'), { repo: 'acme/datacube', number: 5 })).payload);
  assert.deepEqual([pr.changedFiles, pr.additions, pr.deletions], [2, 10, 3]);
  const code = parse((await read(await entry('github_search_code'), { query: 'login' })).payload);
  assert.equal(code.items[0].path, 'src/login.ts');
  assert.ok(sim.seen.filter(s => s.path.startsWith('/gh')).every(s => s.bearer?.startsWith(sim0.accessPrefix)));
  // GitHub's writings don't even exist as a capability.
  assert.ok(!list.some(e => /comment|create|post|send|write/.test(e.id)));
});

test('refresh: close to winning token is renewed on the server, the vault revision goes up and the previous one is revoked', async () => {
  const e = await entry('gmail_search_messages');
  const before = sim.tokenCalls.length, revisionsBefore = (await tokenRows('gmail')).length;
  advance(3 * 3600 * 1000);
  const res = await read(e, { query: 'depois do vencimento' });
  assert.equal(parse(res.payload).items.length, 2);
  assert.equal(sim.tokenCalls.length, before + 1);
  assert.equal(sim.tokenCalls.at(-1)!.grant, 'refresh_token');
  assert.ok((await events('gmail')).includes('refreshed'));
  const revisions = await tokenRows('gmail');
  assert.equal(revisions.length, revisionsBefore + 1, 'The vault review has gone up');
  assert.deepEqual(revisions.map(r => r.revoked), [...revisions.slice(0, -1).map(() => true), false], 'only the last valley; the previous ones were revoked');
  assert.equal((await connectionState('gmail'))?.state, 'connected');
});

test('refresh refused: connection turns expired, capacity disappears, nothing is read and reconnect back to normal', async () => {
  const e = await entry('gmail_search_messages');
  sim.refreshBehavior = 'invalid_grant';
  advance(3 * 3600 * 1000);
  const message = await failing(e, { query: 'x' });
  assert.match(message, /expired/);
  assert.equal((await connectionState('gmail'))?.state, 'expired');
  assert.equal((await connectionState('gmail'))?.secret_ref, null);
  assert.ok((await events('gmail')).includes('expired'));
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'gmail'), []);
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.service === 'Gmail')!.status, 'expired');
  // Provider off the air in renewal DO NOT expire connection (is transient failure).
  sim.refreshBehavior = 'ok';
  await connect('gmail');
  const again = await entry('gmail_search_messages');
  sim.refreshBehavior = 'down';
  advance(3 * 3600 * 1000);
  assert.match(await failing(again, { query: 'x' }), /could not be reached/);
  assert.equal((await connectionState('gmail'))?.state, 'connected');
  sim.refreshBehavior = 'ok';
});

test('revoked token in provider cuts access: 401 without renewing turns connection expired', async () => {
  const e = await entry('github_search_repos');
  sim.revokeAll();
  assert.match(await failing(e, { query: 'x' }), /expired/);
  assert.equal((await connectionState('github'))?.state, 'expired');
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'github'), []);
  await connect('github');
  assert.equal((await connectionState('github'))?.state, 'connected');
});

test('permission: ACL is valid by capacity E per connector; person without right does not see or execute', async () => {
  const catalog = loadCapabilityCatalog();
  const staticCount = catalog.entries.length;
  const names = async (who: ReturnType<typeof admin>): Promise<string[]> => {
    await connect('gmail', who).catch(() => {});
    return tx(async scope => {
      await refreshMcpEntries(scope.session, WS, catalog, staticCount, scope.identity.principal.subjectId);
      const pin = await pinFor(scope.session, WS, catalog);
      return (await eligible({ scope, catalog, ports: { connectors: rt }, policy: policy(), ctx: { requestId: 'r' }, pin, calls: new Map(), budgetLeft: 99, stepsLeft: 99, enforceBudget: false })).filter(x => x.connector).map(x => x.id).sort();
    }, who);
  };
  assert.equal((await names(admin())).length, 12, 'Ana (all released) sees 12');
  assert.equal((await names(bob())).length, 2, 'Bob only connected Gmail: 2 (and is entitled to all)');
  assert.deepEqual(await names(carol()), [], 'Carol has no tool rule.');
  assert.deepEqual(await names(dan()), [], 'Dan has the capacity but not the connector');
  assert.deepEqual(await names(erin()), ['gmail_search_messages'], 'Erin has the connector and a capacity');
  // Execute without right is also refused, even with entry into hands.
  const e = await entry('gmail_search_messages', carol());
  assert.match(await failing(e, { query: 'x' }, carol()), /not available/);
});

test('Person A does not use the connection of person B; another tenant does not see anything', async () => {
  assert.equal(await connectionState('gmail', 'zoe'), undefined);
  const zoe = identityOf(A, 'zoe', { groups: [] });
  assert.deepEqual(await entriesFor(zoe), [], 'Who hasn\'t connected doesn\'t see the ability');
  const e = await entry('gmail_search_messages', admin());
  assert.match(await failing(e, { query: 'x' }, zoe), /not available|not connected/);
  const other = await w.app.withTenant(B, s => loadConnectorEntries(s, WS, 'ana'));
  assert.deepEqual(other, [], 'tenant B does not see the Tenant A connection');
  assert.deepEqual((await w.app.withTenant(B, s => s.query('SELECT 1 FROM tess.work_connections'))).rows, []);
  const settingsB = await w.app.withTenant(B, s => listSettings(s, WS));
  assert.deepEqual(settingsB.items.map(i => i.appConfigured), providerIds.map(() => false));
});

test('admin key: shut down hides capabilities and prevents running; the person connection stays; turn back', async () => {
  const e = await entry('gmail_search_messages');
  await tx(({ session, identity }) => putEnabled(session, identity, 'gmail', { enabled: false }, 'r'));
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'gmail'), []);
  assert.match(await failing(e, { query: 'x' }), /not available/);
  assert.equal((await connectionState('gmail'))?.state, 'connected');
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.service === 'Gmail')!.status, 'off');
  await tx(({ session, identity }) => putEnabled(session, identity, 'gmail', { enabled: true }, 'r'));
  assert.equal((await entriesFor()).filter(x => x.connector!.provider === 'gmail').length, 2);
  assert.equal((await entriesFor()).filter(x => x.connector!.provider === 'calendar').length, 2, 'Gmail key doesn\'t touch Calendar');
});

test('DAT-196 data policy: connector lock and switch switch off prevents output', async () => {
  const e = await entry('gmail_search_messages');
  const res = await read(e, { query: 'antes' }, randomUUID()), evidence = String(res.evidenceId).split(':')[1]!;
  await tx(({ session, identity }) => writeHostedPolicy(session, identity, { allowHostedData: true, blocked: [{ kind: 'connector', id: 'gmail' }] }, 0, randomUUID(), 'r'));
  const seenBefore = sim.seen.length;
  assert.match(await failing(e, { query: 'x' }), /not available/);
  assert.equal(sim.seen.length, seenBefore, 'nothing came out for the provider');
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'gmail'), []);
  assert.ok((await entriesFor()).some(x => x.connector!.provider === 'github'), 'the lock is by connector: GitHub follows');
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.service === 'Gmail')!.status, 'blocked');
  await rejected(tx(({ session, identity }) => startConnection(session, identity, 'gmail', 'r', rt)), 403);
  await rejected(tx(({ session, identity }) => readConnectorEvidence(session, identity, evidence)), 404);
  await tx(({ session, identity }) => writeHostedPolicy(session, identity, { allowHostedData: false, blocked: [] }, 1, randomUUID(), 'r'));
  assert.deepEqual(await entriesFor(), [], 'General key off blocks all connector');
  await tx(({ session, identity }) => writeHostedPolicy(session, identity, { allowHostedData: true, blocked: [] }, 2, randomUUID(), 'r'));
  assert.equal((await entriesFor()).length, 12);
});

test('egress: domain outside the connector list is refused (code exchange and read); the default list only has the provider domains', async () => {
  const e = await entry('gmail_search_messages');
  const closed = createConnectorRuntime({ policy: policy(), vault: rt.vault, client: { egress: domains => localEgress({ hosts: domains }), timeoutMs: 2000 }, now: () => new Date(nowMs), endpoints: { gmail: sim.endpoints('gmail') }, domains: { gmail: ['outro.exemplo.invalid:1'] } });
  const seenBefore = sim.seen.length;
  assert.match(await failing(e, { query: 'x' }, admin(), closed), /egress/);
  assert.equal(sim.seen.length, seenBefore, 'No byte has come out');
  const { authorizationUrl } = await tx(({ session, identity }) => startConnection(session, identity, 'gmail', 'r', closed));
  await rejected(completeConnection(auth(), 'gmail', { code: sim.issueCode(authorizationUrl), state: new URL(authorizationUrl).searchParams.get('state')! }, 'r', closed), 422);
  // Standard policy (production): https, port 443, only connector hosts.
  const prod = createConnectorClient();
  await assert.rejects(prod.request({ url: 'https://evil.example.invalid/x', domains: ['gmail.googleapis.com', 'www.googleapis.com'] }), { code: 'destination_denied' });
  await assert.rejects(prod.request({ url: 'http://gmail.googleapis.com/x', domains: ['gmail.googleapis.com'] }), { code: 'destination_denied' });
  await assert.rejects(prod.request({ url: 'https://api.github.com/x', domains: ['gmail.googleapis.com'] }), { code: 'destination_denied' });
});

test('disconnect: revoke on provider, erase the secret from safe, record in livro-razon and cut access on time', async () => {
  const e = await entry('gmail_search_messages');
  const ownRows = await tokenRows('gmail');
  const tokenId = ((await connectionState('gmail'))!.secret_ref as { id: string }).id;
  assert.equal(ownRows.filter(r => !r.revoked).length, 1);
  const result = await disconnect(auth(), 'gmail', 'r-disc', rt);
  assert.deepEqual(result, { connectorId: 'gmail', connected: false });
  assert.ok(sim.revoked.some(t => t.startsWith(sim0.refreshPrefix) || t.startsWith(sim0.accessPrefix)), 'the provider received the revocation');
  assert.equal((await tokenRows('gmail', 'ana', tokenId)).filter(r => !r.revoked).length, 0, 'secret revoked in the safe');
  assert.equal((await connectionState('gmail'))?.state, 'revoked');
  assert.equal((await connectionState('gmail'))?.secret_ref, null);
  const log = await events('gmail');
  assert.ok(log.includes('remote_revoked') && log.at(-1) === 'disconnected');
  assert.equal((await sql("SELECT 1 FROM fundacao.deletion_ledger WHERE resource_kind='work_connection' AND resource_id LIKE 'gmail-%'")).rows.length, 1, 'Forgetfulness livro-razon');
  assert.deepEqual((await entriesFor()).filter(x => x.connector!.provider === 'gmail'), []);
  assert.match(await failing(e, { query: 'x' }), /not connected/);
  assert.equal((await tx(({ session, identity }) => listConnectors(session, identity))).items.find(i => i.service === 'Gmail')!.status, 'available');
  // Disconnecting again does nothing.
  assert.deepEqual(await disconnect(auth(), 'gmail', 'r', rt), { connectorId: 'gmail', connected: false });
  // Even if the provider is offline during revocation, end local access and record the failure in the ledger.
  await connect('gmail');
  sim.revokeFails = true;
  await disconnect(auth(), 'gmail', 'r', rt);
  sim.revokeFails = false;
  assert.equal((await connectionState('gmail'))?.state, 'revoked');
  assert.ok((await events('gmail')).includes('remote_revoke_failed'));
  // GitHub: revocation of grant with the app (basic), and reconnect later works (new safe revision).
  await disconnect(auth(), 'github', 'r', rt);
  assert.ok(sim.seen.some(s => s.method === 'DELETE' && s.path === `/applications/${sim0.clientId}/grant` && s.basicUser === sim0.clientId));
  await connect('github');
  assert.equal((await connectionState('github'))?.state, 'connected');
});

test('No token, secret or code reached the table, audit log or ledger', async () => {
  const leaks = [sim0.accessPrefix, sim0.refreshPrefix, sim0.clientSecret];
  for (const table of ['work_connector_settings', 'work_connections', 'work_connection_flows', 'work_connection_events', 'work_connector_reads']) {
    const text = JSON.stringify((await sql(`SELECT * FROM tess.${table}`)).rows);
    for (const leak of leaks) assert.ok(!text.includes(leak), `${table} vazou ${leak}`);
  }
  const text = JSON.stringify((await sql('SELECT * FROM fundacao.audit')).rows) + JSON.stringify((await sql('SELECT * FROM fundacao.deletion_ledger')).rows);
  for (const leak of leaks) assert.ok(!text.includes(leak));
  assert.ok(injection.length > 0);
});
