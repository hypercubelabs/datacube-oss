// Tess Auto routing on terminal (ADR-27): /model, /effort and the line "Answered by" under response.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { render } from 'ink-testing-library';
import { run, registry } from '../src/main.ts';
import { App } from '../src/interactive/app.ts';
import { Session } from '../src/interactive/session.ts';
import { modelLabel, parseEffort, routingLines, routingChoice, modelReport, pickModel } from '../src/interactive/routing.ts';
import { startFakeServer, json, problem, TOKEN } from '../../sdk/test/fake-server.ts';

const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
const cref = (id: string, kind = 'conversation') => ({ tenantId: 't1', workspaceId: 'ws1', kind, id, version: '1' });
const session = { principal: { tenantId: 't1', workspaceId: 'ws1', subjectId: 'ana', subjectKind: 'human', groups: ['g'], purpose: 'p', sessionExpiresAt: '2030-01-01T00:00:00.000Z' }, policyVersion: 'v1', authentication: 'api-token', issuer: 'https://x' };
const step = (index: number, stage: string, providerModel: string, taskType = 'sql_simple') => ({ index, stage, model: 'm', providerModel, invocation: 'i', trace: { routing: 'auto', taskType, tier: 'fast', costTier: 'balanced', fallbackFrom: '', escalated: false }, costUsd: '0.02' });
const routing = {
  steps: [step(1, 'question', 'claude-sonnet-4-5'), step(2, 'sql', 'claude-haiku-4-5'), step(3, 'final', 'claude-haiku-4-5', 'explain')],
  summary: { steps: 3, costUsd: '0.06', models: [{ model: 'a', providerModel: 'claude-sonnet-4-5', steps: 1, costUsd: '0.02' }, { model: 'b', providerModel: 'claude-haiku-4-5', steps: 2, costUsd: '0.04' }] },
};
const policy = (allow: boolean) => ({ ref: cref('default', 'routing-policy'), mode: 'automatic', allowedModels: [cref('haiku', 'model'), cref('sonnet', 'model')], rules: { pinnedByMode: { ask: 'sonnet' }, allowPersonModelChoice: allow } });
const registryBody = { models: [{ ref: cref('haiku', 'model'), providerModelId: 'claude-haiku-4-5', price: { inputPerMillion: '1', outputPerMillion: '5' } }, { ref: cref('sonnet', 'model'), providerModelId: 'claude-sonnet-4-5', price: { inputPerMillion: '3', outputPerMillion: '15' } }] };

async function fake(allow: boolean) {
  return startFakeServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/session') return json(res, 200, session);
    if (url.pathname === '/v1/principals') return json(res, 200, { items: [{ kind: 'human', id: 'ana', displayName: 'ana@empresa.com' }] });
    if (url.pathname === '/v1/routing-policies/default') return json(res, 200, policy(allow));
    if (url.pathname === '/v1/ai-gateway/registry') return json(res, 200, registryBody);
    if (url.pathname === '/v1/tess/agent') return json(res, 200, { agent: cref('tess', 'agent'), effort: ['auto', 'low', 'high'], approvalMode: 'ask' });
    const conv = { ref: cref('cf1'), agent: cref('tess', 'agent'), subjectId: 'ana', messages: [], state: 'active', revision: 1 };
    if (url.pathname === '/v1/conversations' && req.method === 'POST') return json(res, 201, conv, { etag: '"1"' });
    if (url.pathname === '/v1/conversations/cf1') return json(res, 200, conv, { etag: '"1"' });
    if (url.pathname === '/v1/agents/tess/invocations' && req.method === 'POST') return json(res, 202, { ref: cref('inv1', 'agent_invocation'), agent: cref('tess', 'agent'), conversation: cref('cf1'), mode: 'ask', state: 'queued', attempt: 1, version: 1, currentStep: 0, queuedAt: '2030-01-01T00:00:00Z', startedAt: null, finishedAt: null, error: null });
    if (url.pathname === '/v1/agent-invocations/inv1') return json(res, 200, { ref: cref('inv1', 'agent_invocation'), state: 'succeeded', version: 3, result: { answer: 'Resposta pronta.', sources: [], steps: [], proposal: null, citations: [], routing } });
    if (url.pathname === '/v1/agent-invocations/inv1/steps') return json(res, 200, { invocation: cref('inv1', 'agent_invocation'), state: 'succeeded', items: [], nextAfter: 0 });
    return json(res, 404, problem(404, 'not_found'));
  });
}
const tmp = () => mkdtempSync(join(tmpdir(), 'dc-route-'));
let current: (() => string) | undefined;
async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error(`esperei demais por: ${what}\n${current?.() ?? ''}`); await new Promise(r => setTimeout(r, 15)); }
}
function mount(env: Record<string, string>) {
  const s = new Session(env, run);
  const view = render(h(App, { session: s, registry, reduceMotion: true }));
  const frame = () => strip(view.lastFrame());
  current = frame;
  const all = () => strip(view.frames.join('\n'));
  const type = async (text: string) => { for (const ch of text) { view.stdin.write(ch); await new Promise(r => setTimeout(r, 2)); } };
  const enter = async () => { view.stdin.write('\r'); await new Promise(r => setTimeout(r, 15)); };
  return { s, view, frame, all, type, enter };
}
const envOf = (url: string) => { const dir = tmp(); return { DATACUBE_HOST: url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') }; };

test('template names, cost range and the line Answered by with the step summary', () => {
  assert.equal(modelLabel('claude-haiku-4-5'), 'Claude Haiku 4.5');
  assert.equal(parseEffort('Balanced'), 'auto');
  assert.equal(parseEffort('high'), 'high');
  assert.equal(parseEffort('max'), null);
  assert.deepEqual(routingLines(routing as never), ['Answered by Claude Haiku 4.5 · Auto · explain', '3 steps · 1 on Sonnet, 2 on Haiku · US$ 0.06']);
  assert.deepEqual(routingLines(undefined), []);
  const fixed = { steps: [{ ...step(1, 'final', 'claude-sonnet-4-5'), trace: { routing: 'fixed', taskType: null } }], summary: { steps: 1, costUsd: '0', models: [] } };
  assert.deepEqual(routingLines(fixed as never), ['Answered by Claude Sonnet 4.5 · Fixed']);
});

test('/model: Auto list and templates with the level; choose is valid if the policy leaves', () => {
  const choice = routingChoice(policy(true) as never, registryBody as never);
  assert.equal(choice.auto, true);
  assert.deepEqual(choice.models.map(m => `${m.name}:${m.tier}`), ['Claude Haiku 4.5:fast', 'Claude Sonnet 4.5:strong']);
  const text = modelReport(choice, 'haiku').join('\n');
  assert.match(text, /Tess routing: Auto/);
  assert.match(text, /❯ Claude Haiku 4.5 {2}fast/);
  assert.match(text, /Use \/model <name>/);
  assert.match(modelReport(routingChoice(policy(false) as never, registryBody as never), undefined).join('\n'), /workspace admin set the Tess routing/);
  assert.equal(pickModel(choice, 'sonnet').model?.id, 'sonnet');
  assert.match(pickModel(choice, 'claude').error ?? '', /More than one/);
  assert.match(pickModel(choice, 'zzz').error ?? '', /No allowed model/);
});

test('/effort changes the session track, appears in the footer and goes in the invocation along with the chosen model; the answer brings Answered by', async () => {
  const srv = await fake(true);
  const m = mount(envOf(srv.url));
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    assert.match(m.frame(), /balanced · \/effort/);
    await m.type('/effort high'); await m.enter();
    await until(() => m.frame().includes('Cost tier for this session: high.'), 'faixa nova');
    assert.match(m.frame(), /high · \/effort/);
    await m.type('/effort max'); await m.enter();
    await until(() => m.frame().includes('Use /effort low'), 'faixa inválida');
    await m.type('/model'); await m.enter();
    await until(() => m.frame().includes('Allowed models:'), '/model lista');
    await m.type('/model sonnet'); await m.enter();
    await until(() => m.frame().includes('Model for this session: Claude Sonnet 4.5.'), 'modelo da sessão');
    await m.type('qual o atraso?'); await m.enter();
    await until(() => m.frame().includes('Answered by Claude Haiku 4.5 · Auto · explain'), 'linha Answered by');
    assert.match(m.frame(), /3 steps · 1 on Sonnet, 2 on Haiku · US\$ 0\.06/);
    const body = JSON.parse(srv.seen.find(r => r.url === '/v1/agents/tess/invocations')!.body);
    assert.equal(body.effort, 'high');
    assert.equal(body.model, 'sonnet');
  } finally { m.view.unmount(); await srv.close(); }
});

test('/model without policy permission only informs that the administrator has set the routing and does not send model', async () => {
  const srv = await fake(false);
  const m = mount(envOf(srv.url));
  try {
    await until(() => m.frame().includes('Ask Tess'), 'tela inicial');
    await m.type('/model sonnet'); await m.enter();
    await until(() => m.frame().includes('workspace admin set the Tess routing'), 'aviso');
    assert.equal(m.s.model, undefined);
    await m.type('oi'); await m.enter();
    await until(() => m.frame().includes('Answered by'), 'resposta');
    assert.ok(!('model' in JSON.parse(srv.seen.find(r => r.url === '/v1/agents/tess/invocations')!.body)));
  } finally { m.view.unmount(); await srv.close(); }
});
