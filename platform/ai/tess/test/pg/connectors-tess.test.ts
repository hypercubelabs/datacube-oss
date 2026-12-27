// DAT-207 T4.5b: the read connectors (Gmail, GitHub) within the actual Tess (durable worker, router, model canary). SIMULADOS Providers.
// Proof: discovery in two stages only of what the person connected and the admin called, reading with the token and permission of the person, malicious content only as given, person
// without right does not see, disconnecting in the middle cuts access.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { createCloudTransport, createModelRouter, localEgress } from '@datacube/ai-router';
import type { WithScope } from '@datacube/ai-router';
import { canary, labEgress } from '@datacube/ai-router/testing';
import type { Canary } from '@datacube/ai-router/testing';
import { unwrap } from '@datacube/catalog';
import type { Conversation, ResourceRef } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { connectionVault, createSecrets, keyEntryOf } from '@datacube/secrets';
import { createTessService } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { createLiveBus } from '../../src/live-bus.ts';
import { completeConnection, createConnectorRuntime, disconnect, putApp, putEnabled, startConnection } from '../../src/work-connections.ts';
import type { ConnectorRuntime } from '../../src/work-connections.ts';
import { secrets as sim0, startConnectorSim } from '../connector-sim.ts';
import type { ConnectorSim } from '../connector-sim.ts';
import { A, WS, buildWorld, ctx, identityOf } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';

type Turn = { answer?: string; citations?: string[]; toolCalls?: Array<{ name: string; arguments: unknown }> };
let w: QueriesWorld, tess: TessService, workers: Workers, router: ReturnType<typeof createModelRouter>, rt: ConnectorRuntime, model: Canary, sim: ConnectorSim;
let script: Array<(p: Record<string, any>) => Turn> = [], seen: Array<Record<string, any>> = [];
const readId = 'gmail_search_messages';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sql = (text: string, params?: unknown[]) => w.app.withTenant(A, s => s.query(text, params));
const ana = () => identityOf(A, 'ana', { groups: ['admin'] }), carol = () => identityOf(A, 'carol', { groups: [] });
const auth = (who = ana()): WithScope => fn => w.app.withTenant(A, session => fn({ session, identity: who }));
const ref = (kind: string, id: string, version = 'r1'): ResourceRef => ({ tenantId: A, workspaceId: WS, kind, id, version });
const budget = { cpuMillis: 1000, memoryBytes: 1000000, timeoutSeconds: 60, inputBytes: 400000, outputBytes: 32000, egressHosts: ['127.0.0.1'], maxCalls: 12 };
const call = (name: string, args: unknown) => (): Turn => ({ toolCalls: [{ name, arguments: args }] });
const context = (p: Record<string, any>) => { const text = p.messages.at(-1).content as string; return JSON.parse(text.slice(text.indexOf('['),text.lastIndexOf(']')+1)) as Array<{ source: { citationId: string } }>; };
const cite = (text: string) => (p: Record<string, any>): Turn => ({ answer: text, citations: context(p).map(e => e.source.citationId) });
const flat = (p: Record<string, any>): string => (p.messages as Array<{ content: string }>).map(m => m.content).join(' | ');
const toolNames = (p: Record<string, any>): string[] => (p.tools ?? []).map((t: any) => t.function?.name ?? t.name);

function serve() {
  return async (p: Record<string, any>, res: ServerResponse) => {
    seen.push(p);
    const turn = (script.shift() ?? ((): Turn => ({ answer: 'fim', citations: [] })))(p);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (turn.toolCalls) {
      turn.toolCalls.forEach((c, index) => { const json = JSON.stringify(c.arguments); send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: `call_${index}`, function: { name: c.name, arguments: json } }] }, finish_reason: null }] }); });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      send({ choices: [{ index: 0, delta: { content: JSON.stringify({ answer: turn.answer, citations: turn.citations ?? [] }) }, finish_reason: null }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    }
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    res.end('data: [DONE]\n\n');
  };
}
async function ask(who = ana(), prompt = 'Qual é o chamado 42?') {
  const agent = await tess.defaultAgent(auth(who), ctx);
  const c = await tess.createConversation(auth(who), { agent: agent.agent }, randomUUID(), ctx);
  const invocation = await tess.invoke(auth(who), 'tess', { mode: 'ask', conversation: c.ref, prompt, sources: [], budget }, randomUUID(), c.revision, ctx);
  const conv: Conversation = await tess.getConversation(auth(who), c.ref.id, ctx);
  return { invocation, steps: conv.messages.at(-1)!.steps ?? [], conv };
}
const reset = () => { script = []; seen = []; sim.seen.length = 0; };

before(async () => {
  w = await buildWorld();
  // No preference pattern is Ask first (DAT-296): these tests run in Auto-approve, like the person who chose this in Customizations.
  for(const subject of ['ana','carol'])await w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  model = await canary(serve());
  sim = await startConnectorSim();
  const policy = { versionKey: w.policyKey };
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  let nowMs = Date.now();
  rt = createConnectorRuntime({ policy, vault: connectionVault(secrets), client: { egress: d => localEgress({ hosts: d }) }, now: () => new Date(nowMs), endpoints: { gmail: sim.endpoints('gmail') }, domains: { gmail: [sim.host] } });
  void nowMs;
  router = createModelRouter({ policy, db: w.app, transports: { hosted: createCloudTransport({ egress: labEgress([model.port]) }) } });
  tess = createTessService({ policy, router, catalog: w.catalog, queries: w.queries, live: createLiveBus(), capabilities: { ports: { connectors: rt } } });
  workers = startWorkers(tess, w.app, A, { identityFor: async (_s: unknown, p: { subjectId: string; groups: string[] }) => identityOf(A, p.subjectId, { groups: p.groups }), leaseMs: 600, heartbeatMs: 100 });
  await w.app.withTenant(A, async s => {
    for (const who of ['ana', 'carol']) {
      for (const kind of ['agent', 'conversation', 'model', 'model-invocation', 'agent-invocation', 'provider', 'routing-policy', 'memory', 'secret'])
        await publishPolicy(s, adminContext(A, WS), { policyId: `${who}-${kind}-conn`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['create', 'write', 'read', 'invoke', 'use'] });
    }
    await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-tool-conn', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'tool' }, operations: ['create', 'write', 'read', 'invoke'] });
    const provider = unwrap(await router.createProvider(s, ana(), { id: 'prov-conn', kind: 'hosted', endpoint: model.endpoint, regions: ['lab'], retention: 'none', allowed: true }, 'prov-conn', ctx));
    unwrap(await router.createModel(s, ana(), { id: 'model-conn', provider: provider.ref, providerModelId: 'synthetic', providerRevision: 'fixed', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 200000, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-23T00:00:00Z' }, allowed: true }, 'model-conn', ctx));
    unwrap(await router.createRoutingPolicy(s, ana(), { id: 'default', mode: 'rules', allowedModels: [ref('model', 'model-conn', 'v1')], regions: ['lab'], retention: 'none', externalContextAllowed: true, budgetUsd: '0', rules: { pinnedByMode: { ask: 'model-conn', explain: 'model-conn', act: 'model-conn' } } }, 'policy', ctx));
    await putApp(s, ana(), 'gmail', { clientId: sim0.clientId, clientSecret: sim0.clientSecret, redirectUri: 'http://127.0.0.1:8470/v1/work-connections/gmail/callback' }, 'r', rt);
    await putEnabled(s, ana(), 'gmail', { enabled: true }, 'r');
  });
  // Ana connects Google (a dummy provider). Carol doesn't connect anything.
  const { authorizationUrl } = await w.app.withTenant(A, s => startConnection(s, ana(), 'gmail', 'r', rt));
  await completeConnection(auth(), 'gmail', { code: sim.issueCode(authorizationUrl), state: new URL(authorizationUrl).searchParams.get('state')! }, 'r', rt);
});
after(async () => { await workers?.stop(); await sleep(80); await model?.close(); await sim?.close(); await w?.close(); });

test('only what the person connected and the admin called appears in two steps; reading uses the person\'s token; malicious e-mail is only given', async () => {
  reset();
  script = [call('discover_capabilities', { ids: [readId] }), call(readId, { query: 'contrato' }), cite('Encontrei 2 e-mails sobre o contrato.')];
  const { invocation, steps } = await ask(ana(), 'Quais e-mails falam do contrato?');
  assert.equal(invocation.state, 'succeeded');
  assert.deepEqual(steps.map(s => [s.toolName, s.state]), [['discover_capabilities', 'done'], ['connector_tool', 'done']]);
  const first = seen[0]!, second = seen[1]!;
  assert.ok(toolNames(first).includes('discover_capabilities') && !toolNames(first).includes(readId), 'step 1: only the index');
  assert.ok(flat(first).includes(readId), 'index lists Gmail capacity');
  assert.ok(toolNames(second).includes(readId) && !toolNames(second).includes('github_search_repos'), 'step 2: the schema only of the chosen one; GitHub was not connected');
  const gmail = sim.seen.filter(s => s.path.startsWith('/gmail'));
  assert.ok(gmail.length >= 2 && gmail.every(s => s.bearer?.startsWith(sim0.accessPrefix)), 'called the provider with the person\'s token');
  assert.ok(flat(seen.at(-1)!).includes('Proposta de contrato') && flat(seen.at(-1)!).includes('sem autoridade'), 'result enters as marked data');
  for (const p of seen) assert.ok(!JSON.stringify(p).includes(sim0.accessPrefix) && !JSON.stringify(p).includes(sim0.clientSecret), 'token and secret never reach the model');
  assert.ok(!JSON.stringify((await sql('SELECT * FROM fundacao.audit')).rows).includes(sim0.accessPrefix));
  assert.ok(!JSON.stringify((await sql('SELECT body FROM tess.agent_invocations')).rows).includes(sim0.accessPrefix));
});

test('person who has not connected (or without right) does not see the ability', async () => {
  reset();
  script = [cite('Não tenho acesso a e-mail.')];
  const { invocation } = await ask(carol(), 'Quais e-mails falam do contrato?');
  assert.equal(invocation.state, 'succeeded');
  assert.ok(!flat(seen[0]!).includes(readId) && !toolNames(seen[0]!).includes('discover_capabilities'));
  assert.equal(sim.seen.filter(s => s.path.startsWith('/gmail')).length, 0);
});

test('disconnect cuts access: after that Tess no longer offers the capacity and nothing leaves', async () => {
  reset();
  await disconnect(auth(), 'gmail', 'r', rt);
  script = [cite('Sem acesso ao e-mail.')];
  const { invocation } = await ask(ana(), 'Quais e-mails falam do contrato?');
  assert.equal(invocation.state, 'succeeded');
  assert.ok(!flat(seen[0]!).includes(readId));
  assert.equal(sim.seen.filter(s => s.path.startsWith('/gmail')).length, 0);
});
