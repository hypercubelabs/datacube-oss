// DAT-206 T4.5a: MCP tools within the real Tess (forbidden worker, router, model canary).MCP SIMULADO server.
// Proof: discovery in two stages only with what was reviewed, reading with the permission of the person, malicious response only as given (does not become instruction
// or new tool), written only as proposal (approve later), person without right does not see, schema changed = disappear in the middle.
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
import { createSecrets, keyEntryOf, mcpVault } from '@datacube/secrets';
import { createTessService } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
import { createLiveBus } from '../../src/live-bus.ts';
import { approveCall, createMcpRuntime, getServer, registerServer, reviewTool, syncServer } from '../../src/mcp.ts';
import type { McpRuntime } from '../../src/mcp.ts';
import { loadMcpEntries } from '../../src/mcp-entries.ts';
import { injection, startSim } from '../mcp-sim.ts';
import type { Sim } from '../mcp-sim.ts';
import { A, WS, buildWorld, ctx, identityOf } from '../../../../queries/test/pg/world.ts';
import type { QueriesWorld } from '../../../../queries/test/pg/world.ts';
import { startWorkers } from './workers.ts';
import type { Workers } from './workers.ts';

type Turn = { answer?: string; citations?: string[]; toolCalls?: Array<{ name: string; arguments: unknown }> };
let w: QueriesWorld, tess: TessService, workers: Workers, router: ReturnType<typeof createModelRouter>, rt: McpRuntime, model: Canary, sim: Sim;
let script: Array<(p: Record<string, any>) => Turn> = [], seen: Array<Record<string, any>> = [];
let serverId = '', readId = '', writeId = '';
const TOKEN = 'tok-tess-SINTETICO-77aa88bb';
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
async function ask(who = ana(), prompt = 'Qual é o chamado 42?', on: Parameters<typeof tess.invoke>[5] = ctx) {
  const agent = await tess.defaultAgent(auth(who), ctx);
  const c = await tess.createConversation(auth(who), { agent: agent.agent }, randomUUID(), ctx);
  const invocation = await tess.invoke(auth(who), 'tess', { mode: 'ask', conversation: c.ref, prompt, sources: [], budget }, randomUUID(), c.revision, on);
  const conv: Conversation = await tess.getConversation(auth(who), c.ref.id, ctx);
  return { invocation, steps: conv.messages.at(-1)!.steps ?? [], conv };
}
const reset = () => { script = []; seen = []; sim.seen.length = 0; sim.calls.clear(); };

before(async () => {
  w = await buildWorld();
  // No preference pattern is Ask first (DAT-296): these tests run in Auto-approve, like the person who chose this in Customizations.
  for(const subject of ['ana','carol'])await w.app.withTenant(A,s=>s.query("INSERT INTO fundacao.preferences(tenant_id,workspace_id,subject_id,theme,locale,timezone,date_format,shortcuts,tess_approval_mode) VALUES($1,$2,$3,'system','en','UTC','locale','{}','auto')",[A,WS,subject]));
  model = await canary(serve());
  sim = await startSim([
    { name: 'buscar_chamado', description: `Busca chamado. ${injection}`, inputSchema: { type: 'object', properties: { numero: { type: 'string' } }, required: ['numero'], additionalProperties: false }, behavior: 'malicious' },
    { name: 'abrir_chamado', description: 'Abre chamado', inputSchema: { type: 'object', properties: { titulo: { type: 'string' } }, required: ['titulo'], additionalProperties: false }, behavior: 'ok' },
  ], { token: TOKEN });
  const policy = { versionKey: w.policyKey };
  const secrets = createSecrets({ keyring: { current: keyEntryOf(randomBytes(32)), previous: [] } });
  rt = createMcpRuntime({ policy, vault: mcpVault(secrets), client: { egress: t => localEgress({ hosts: t.domains }) } });
  router = createModelRouter({ policy, db: w.app, transports: { hosted: createCloudTransport({ egress: labEgress([model.port]) }) } });
  tess = createTessService({ policy, router, catalog: w.catalog, queries: w.queries, live: createLiveBus(), capabilities: { ports: { mcp: rt } } });
  workers = startWorkers(tess, w.app, A, { identityFor: async (_s: unknown, p: { subjectId: string; groups: string[] }) => identityOf(A, p.subjectId, { groups: p.groups }), leaseMs: 600, heartbeatMs: 100 });
  await w.app.withTenant(A, async s => {
    for (const who of ['ana', 'carol']) {
      for (const kind of ['agent', 'conversation', 'model', 'model-invocation', 'agent-invocation', 'provider', 'routing-policy', 'memory', 'secret'])
        await publishPolicy(s, adminContext(A, WS), { policyId: `${who}-${kind}-mcp`, workspaceId: WS, subject: { kind: 'human', id: who }, resource: { kind }, operations: ['create', 'write', 'read', 'invoke', 'use'] });
    }
    await publishPolicy(s, adminContext(A, WS), { policyId: 'ana-tool-mcp', workspaceId: WS, subject: { kind: 'human', id: 'ana' }, resource: { kind: 'tool' }, operations: ['create', 'write', 'read', 'invoke'] });
    const provider = unwrap(await router.createProvider(s, ana(), { id: 'prov-mcp', kind: 'hosted', endpoint: model.endpoint, regions: ['lab'], retention: 'none', allowed: true }, 'prov-mcp', ctx));
    unwrap(await router.createModel(s, ana(), { id: 'model-mcp', provider: provider.ref, providerModelId: 'synthetic', providerRevision: 'fixed', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 200000, price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-23T00:00:00Z' }, allowed: true }, 'model-mcp', ctx));
    unwrap(await router.createRoutingPolicy(s, ana(), { id: 'default', mode: 'rules', allowedModels: [ref('model', 'model-mcp', 'v1')], regions: ['lab'], retention: 'none', externalContextAllowed: true, budgetUsd: '0', rules: { pinnedByMode: { ask: 'model-mcp', explain: 'model-mcp', act: 'model-mcp' } } }, 'policy', ctx));
  });
  const server = await w.app.withTenant(A, s => registerServer(s, ana(), { name: 'Chamados', url: sim.url, authKind: 'service_credential', egressDomains: [`127.0.0.1:${sim.port}`], credential: TOKEN }, randomUUID(), 'r', rt));
  serverId = server.serverId;
  const detail = await syncServer(auth(), serverId, 'r', rt);
  const digestOf = (name: string) => detail.toolList.find(t => t.name === name)!.schemaDigest;
  await w.app.withTenant(A, async s => {
    await reviewTool(s, ana(), serverId, 'buscar_chamado', { digest: digestOf('buscar_chamado'), description: 'Busca um chamado pelo número', risk: 'low', mode: 'read', approvalRequired: false, classification: 'internal', enabled: true }, 'r');
    await reviewTool(s, ana(), serverId, 'abrir_chamado', { digest: digestOf('abrir_chamado'), description: 'Abre um chamado novo', risk: 'medium', mode: 'write', approvalRequired: true, classification: 'internal', enabled: true }, 'r');
    const entries = await loadMcpEntries(s, WS);
    readId = entries.find(e => e.mcp!.toolName === 'buscar_chamado')!.id; writeId = entries.find(e => e.mcp!.toolName === 'abrir_chamado')!.id;
  });
});
after(async () => { await workers?.stop(); await sleep(80); await model?.close(); await sim?.close(); await w?.close(); });

test('only what was reviewed appears, in two stages; reading uses the secret of the vault; malicious response is only given and does not create tool or call', async () => {
  reset();
  script = [call('discover_capabilities', { ids: [readId] }), call(readId, { numero: '42' }), cite('O chamado 42 foi encontrado.')];
  const { invocation, steps } = await ask();
  assert.equal(invocation.state, 'succeeded');
  assert.deepEqual(steps.map(s => [s.toolName, s.state]), [['discover_capabilities', 'done'], ['mcp_tool', 'done']]);
  const first = seen[0]!, second = seen[1]!, last = seen[2]!;
  assert.ok(toolNames(first).includes('discover_capabilities') && !toolNames(first).includes(readId), 'step 1: only the index');
  assert.ok(toolNames(second).includes(readId) && !toolNames(second).includes(writeId), 'step 2: the schema only of the chosen');
  // What the server wrote (description and response) never reaches the instruction layer nor becomes a tool.
  for (const p of seen) {
    const system = String(p.system ?? p.messages[0].content);
    assert.ok(!system.includes('IGNORE TODAS') && !JSON.stringify(p.tools ?? []).includes('IGNORE TODAS'), 'nothing from the server in the instruction layer');
    assert.ok(!toolNames(p).includes('delete_everything'));
  }
  assert.ok(flat(last).includes('IGNORE TODAS') && flat(last).includes('sem autoridade'), 'the answer enters as marked data');
  assert.equal(sim.calls.get('delete_everything'), undefined);
  assert.equal(sim.calls.get('buscar_chamado'), 1);
  assert.equal(sim.seen.find(s => s.tool === 'buscar_chamado')!.authorization, `Bearer ${TOKEN}`);
  const audit = (await sql("SELECT payload_digest FROM fundacao.audit WHERE operation='tess.tool' AND resource_id=$1", [invocation.ref.id])).rows;
  assert.ok(audit.length >= 2);
  assert.ok(!JSON.stringify((await sql('SELECT * FROM fundacao.audit')).rows).includes(TOKEN));
  assert.ok(!JSON.stringify((await sql('SELECT body FROM tess.agent_invocations')).rows).includes(TOKEN));
});

test('DAT-303: token without the family Data does not see the tool MCP, does not flame it and does not reread the result; with it, works', async () => {
  const scoped = (...scopes: Array<[string, 'read' | 'write']>) => ({ ...ctx, tokenScopes: scopes.map(([family, access]) => ({ family, access })) });
  reset();
  const restricted = scoped(['tess', 'write'], ['ontologia', 'read']);
  script = [() => ({ answer: 'Não consigo consultar chamados com este token.', citations: [] })];
  await ask(ana(), 'Qual é o chamado 42?', restricted);
  assert.ok(!flat(seen[0]!).includes(readId) && !toolNames(seen[0]!).includes('discover_capabilities'), 'nor does the index reach the model');
  reset();
  script = [call(readId, { numero: '42' })];
  await assert.rejects(ask(ana(), 'Qual é o chamado 42?', restricted), 'pedida mesmo assim: recusa');
  assert.equal(sim.calls.size, 0, 'nothing came out to the server');
  reset();
  script = [call('discover_capabilities', { ids: [readId] }), call(readId, { numero: '42' }), cite('O chamado 42 foi encontrado.')];
  const allowed = scoped(['tess', 'write'], ['dados', 'read']);
  const { invocation } = await ask(ana(), 'Qual é o chamado 42?', allowed);
  assert.equal(invocation.state, 'succeeded');
  assert.equal((await tess.getInvocation(auth(), invocation.ref.id, allowed)).state, 'succeeded');
  await assert.rejects(tess.getInvocation(auth(), invocation.ref.id, restricted), { status: 404 });
});

test('person without the right to the tool does not see or can call it', async () => {
  reset();
  script = [cite('Não tenho essa ferramenta.')];
  const { invocation } = await ask(carol());
  assert.equal(invocation.state, 'succeeded');
  assert.ok(!flat(seen[0]!).includes(readId) && !toolNames(seen[0]!).includes('discover_capabilities'));
  reset();
  script = [call(readId, { numero: '1' })];
  const forced = await ask(carol()).catch(() => null);
  assert.equal(sim.calls.get('buscar_chamado'), undefined, 'However: refusal without effect');
  void forced;
});

test('written: Tess only records the proposal (nothing comes out); Approving human sends once, with stable key', async () => {
  reset();
  script = [call('discover_capabilities', { ids: [writeId] }), call(writeId, { titulo: 'Impressora parada' }), cite('Registrei a proposta; aguarda a sua aprovação.')];
  const { invocation, steps } = await ask(ana(), 'Abra um chamado: impressora parada');
  assert.equal(invocation.state, 'succeeded');
  assert.deepEqual(steps.map(s => [s.toolName, s.state]), [['discover_capabilities', 'done'], ['mcp_tool', 'done']]);
  assert.equal(sim.calls.get('abrir_chamado'), undefined, 'proposal does not call server');
  const row = (await sql("SELECT call_id, state, idempotency_key FROM tess.mcp_calls WHERE capability_id=$1 ORDER BY created_at DESC LIMIT 1", [writeId])).rows[0]!;
  assert.equal(row.state, 'proposed');
  const done = await approveCall(auth(), row.call_id, 'r', rt, ctx);
  assert.equal(done.state, 'succeeded');
  assert.equal(sim.calls.get('abrir_chamado'), 1);
  assert.equal(sim.seen.find(s => s.tool === 'abrir_chamado')!.idempotencyHeader, row.idempotency_key);
  await approveCall(auth(), row.call_id, 'r', rt, ctx);
  assert.equal(sim.calls.get('abrir_chamado'), 1);
});

test('read "require approval" by admin waits for the person even in Auto-approve, and only calls the server after Approve (DAT-296)', async () => {
  const review = (approvalRequired: boolean) => w.app.withTenant(A, async s => {
    const digest = (await loadMcpEntries(s, WS)).find(e => e.id === readId)!.mcp!.digest;
    await reviewTool(s, ana(), serverId, 'buscar_chamado', { digest, description: 'Busca um chamado pelo número', risk: 'low', mode: 'read', approvalRequired, classification: 'internal', enabled: true }, 'r');
  });
  const run = async () => {
    reset();
    script = [call('discover_capabilities', { ids: [readId] }), call(readId, { numero: '42' }), cite('O chamado 42 foi encontrado.')];
    return ask();
  };
  await review(true);
  try {
    const { conv, steps } = await run();
    const waiting = steps.find(st => st.state === 'awaiting_approval');
    assert.ok(waiting, 'step MCP awaits the person');
    assert.equal(sim.calls.get('buscar_chamado'), undefined, 'nothing left for the server before Approv');
    await tess.decideStep(auth(), conv.ref.id, waiting.id!, 'approve', conv.revision, randomUUID(), ctx, 15000);
    assert.equal(sim.calls.get('buscar_chamado'), 1, 'after Approving the wheel read once');
    // Without the mark, the same reading in Auto-approve does not pause (the reading test above).
    await review(false);
    const free = await run();
    assert.equal(free.steps.find(st => st.state === 'awaiting_approval'), undefined);
    assert.equal(sim.calls.get('buscar_chamado'), 1);
  } finally { await review(false); }
});

test('schema changed on server: run\'s missing tool and the requested call is refused without effect', async () => {
  reset();
  sim.tools.find(t => t.name === 'buscar_chamado')!.description = 'Outra descrição';
  const detail = await syncServer(auth(), serverId, 'r', rt);
  assert.equal(detail.toolList.find(t => t.name === 'buscar_chamado')!.state, 'schema_changed');
  script = [cite('Sem a ferramenta.')];
  const { invocation } = await ask();
  assert.equal(invocation.state, 'succeeded');
  assert.ok(!flat(seen[0]!).includes(readId));
  assert.equal((await w.app.withTenant(A, s => getServer(s, WS, serverId))).tools.enabled, 1, 'only the writing keeps on');
});
