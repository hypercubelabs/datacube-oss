import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createElement as h } from 'react';
import { render } from 'ink-testing-library';
import { run, registry } from '../src/main.ts';
import { App } from '../src/interactive/app.ts';
import { Session } from '../src/interactive/session.ts';
import { proposalRefs, proposalUrl } from '../src/proposals.ts';
import { startFakeServer, json, problem, TOKEN } from '../../sdk/test/fake-server.ts';

const principal = { principal: { tenantId: 't1', workspaceId: 'ws1', subjectId: 'ana', subjectKind: 'human', groups: ['g'], purpose: 'p', sessionExpiresAt: '2030-01-01T00:00:00.000Z' }, policyVersion: 'v1', authentication: 'api-token', issuer: 'https://x' };
const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
const tmp = () => mkdtempSync(join(tmpdir(), 'dc-prop-'));
const target = { resource: { tenantId: 't1', workspaceId: 'ws1', kind: 'object', id: 'o1', version: '1' }, typeId: 'Pedido', objectId: 'P-123', revision: 4, sourceSnapshot: { id: 's' } };
const proposal = (id: string, digest: string, state = 'preview') => ({
  ref: { tenantId: 't1', workspaceId: 'ws1', kind: 'action_proposal', id, version: '1' },
  definition: { tenantId: 't1', workspaceId: 'ws1', kind: 'action_definition', id: 'marcar-atraso', version: '2' },
  input: {}, inputDigest: 'i', readSet: [], proposedBy: 'tess', state, policyVersion: 'v1', expiresAt: '2030-01-02T00:00:00Z', previewDigest: digest,
  effects: [{ target, property: 'status', owner: 'operational', mode: 'local', proposedValue: { type: 'string', value: 'atrasado' } }],
});
const answer = (extra: Record<string, unknown> = {}) => ({ id: 'm1', prompt: 'p', answer: 'Preparei a ação.', sql: null, queryId: null, run: null, result: null, feedback: null, createdAt: '2030-01-01T00:00:00Z', ...extra });

async function fake(message: Record<string, unknown>, proposals: Record<string, unknown>) {
  return startFakeServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, problem(401, 'unauthenticated'));
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/session') return json(res, 200, principal);
    if (url.pathname === '/v1/principals') return json(res, 200, { items: [] });
    if (url.pathname === '/v1/tess-agents' && req.method === 'GET') return json(res, 200, { items: [{ ref: { tenantId: 't1', workspaceId: 'ws1', kind: 'tess_agent', id: 'ag1' }, revision: 3, definition: { name: 'Operações' } }], nextCursor: null });
    if (url.pathname === '/v1/tess-agents/ag1') return json(res, 200, { ref: { tenantId: 't1', workspaceId: 'ws1', kind: 'tess_agent', id: 'ag1' }, revision: 3, definition: { name: 'Operações' } }, { etag: '"3"' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations' && req.method === 'POST') return json(res, 201, { id: 'c1', revision: 1 });
    if (url.pathname === '/v1/tess-agents/ag1/conversations/c1' && req.method === 'GET') return json(res, 200, { id: 'c1', revision: 1 }, { etag: '"1"' });
    if (url.pathname === '/v1/tess-agents/ag1/conversations/c1/messages') return json(res, 200, message);
    const m = /^\/v1\/action-proposals\/([^/]+)$/.exec(url.pathname);
    if (m && req.method === 'GET') { const p = proposals[decodeURIComponent(m[1]!)]; return p ? json(res, 200, p) : json(res, 404, problem(404, 'not_found')); }
    return json(res, 404, problem(404, 'not_found'));
  });
}

async function until(check: () => boolean, what: string, frame: () => string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`esperei demais por: ${what}\n--- tela ---\n${frame()}`);
    await new Promise(r => setTimeout(r, 15));
  }
}

test('proposalRefs: only the combined format; no field there is no card; unsafe and repeated IDs stay out', () => {
  assert.deepEqual(proposalRefs(answer()), []);
  assert.deepEqual(proposalRefs({ proposals: 'x' }), []);
  const refs = proposalRefs({ proposals: [
    { proposalId: 'p1', actionTypeId: 'marcar-atraso', digest: 'd1', summary: 'Marcar\x1b[31m P-123\nagora', status: 'preview' },
    { proposalId: 'p1', digest: 'd1' }, { proposalId: '../x', digest: 'd' }, { proposalId: 'p2' }, null, 7,
  ] });
  assert.deepEqual(refs, [{ proposalId: 'p1', actionTypeId: 'marcar-atraso', digest: 'd1', summary: 'Marcar P-123 agora', status: 'preview' }]);
  assert.equal(proposalUrl('http://127.0.0.1:8470/', 'p 1'), 'http://127.0.0.1:8470/#/actions?p=p%201');
});

test('Session rereads the proposal: equal, changed and unaccessed digest; nothing is approved', async () => {
  const message = answer({ proposals: [
    { proposalId: 'p1', actionTypeId: 'x', digest: 'd1', summary: 'Marcar P-123 como atrasado', status: 'approved' },
    { proposalId: 'p2', actionTypeId: 'x', digest: 'old', summary: 'Outra', status: 'preview' },
    { proposalId: 'p3', actionTypeId: 'x', digest: 'd3', summary: 'Sem acesso', status: 'preview' },
  ] });
  const srv = await fake(message, { p1: proposal('p1', 'd1'), p2: proposal('p2', 'new') });
  try {
    const s = new Session({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(tmp(), 'cfg') }, run);
    await s.connect();
    await s.chooseAgent('ag1');
    const out = await s.askTess('marque o pedido');
    assert.deepEqual(out.proposals.map(v => [v.ref.proposalId, v.check, v.state ?? null]), [['p1', 'current', 'preview'], ['p2', 'changed', 'preview'], ['p3', 'unavailable', null]]);
    // State comes from the current reading, not from what the message said.
    assert.equal(out.proposals[0]!.actionTypeId, 'marcar-atraso');
    assert.deepEqual(out.proposals[0]!.effects, [{ target: 'Pedido P-123', property: 'status', value: 'atrasado', mode: 'local' }]);
    assert.equal(out.proposals[2]!.effects.length, 0);
    assert.ok(srv.seen.every(x => !x.url.includes('/approval') && !x.url.startsWith('/v1/action-invocations')));
    assert.equal(s.conversationId, 'c1');
  } finally { await srv.close(); }
});

test('terminal: card appears with the answer, d shows changes, Enter opens the approval screen without approving', async () => {
  const message = answer({ proposals: [{ proposalId: 'p1', actionTypeId: 'marcar-atraso', digest: 'd1', summary: 'Marcar P-123 como atrasado', status: 'preview' }] });
  const srv = await fake(message, { p1: proposal('p1', 'd1') });
  const dir = tmp(), opened: string[] = [];
  const s = new Session({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') }, run);
  s.open = url => { opened.push(url); };
  const view = render(h(App, { session: s, registry, reduceMotion: true }));
  const frame = () => strip(view.lastFrame());
  try {
    await until(() => frame().includes('Ask Tess'), 'pronta', frame);
    await s.chooseAgent('ag1');
    for (const ch of 'marque o pedido') { view.stdin.write(ch); await new Promise(r => setTimeout(r, 2)); }
    view.stdin.write('\r');
    await until(() => frame().includes('Tess wants to run an action'), 'cartão', frame);
    assert.match(frame(), /Marcar P-123 como atrasado/);
    assert.match(frame(), /Waiting for approval/);
    assert.match(frame(), /› 1\. Open the approval screen \(enter\)/);
    assert.match(frame(), /2\. Decide later \(esc\)/);
    assert.match(frame(), /Pedido P-123 · status → atrasado/, 'the first changes appear without asking');
    view.stdin.write('\x1b[B');
    await until(() => frame().includes('› 2. Decide later'), 'seta escolhe', frame);
    view.stdin.write('\x1b[A');
    await until(() => frame().includes('› 1. Open'), 'volta', frame);
    view.stdin.write('\r');
    await until(() => opened.length === 1, 'navegador', frame);
    assert.equal(opened[0], `${srv.url}/#/actions?p=p1`);
    await until(() => frame().includes('Opened the approval screen'), 'aviso', frame);
    assert.ok(srv.seen.every(x => x.method === 'GET' || !x.url.includes('action')));
  } finally { view.unmount(); await srv.close(); }
});

test('terminal: proposal unavailable does not open browser; Esc returns to prompt', async () => {
  const message = answer({ proposals: [{ proposalId: 'gone', actionTypeId: 'x', digest: 'd', summary: 'Removida', status: 'preview' }] });
  const srv = await fake(message, {});
  const dir = tmp(), opened: string[] = [];
  const s = new Session({ DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist') }, run);
  s.open = url => { opened.push(url); };
  const view = render(h(App, { session: s, registry, reduceMotion: true }));
  const frame = () => strip(view.lastFrame());
  try {
    await until(() => frame().includes('Ask Tess'), 'pronta', frame);
    await s.chooseAgent('ag1');
    for (const ch of 'faça') { view.stdin.write(ch); await new Promise(r => setTimeout(r, 2)); }
    view.stdin.write('\r');
    await until(() => frame().includes('not available to you'), 'indisponível', frame);
    assert.match(frame(), /› 1\. Close \(esc\)/);
    view.stdin.write('\r');
    await until(() => !frame().includes('1. Close'), 'fechou', frame);
    assert.equal(opened.length, 0);
  } finally { view.unmount(); await srv.close(); }
});

test('test exec: text brings link of approval screen; JSON brings current reading; no field, output equal', async () => {
  const message = answer({ proposals: [{ proposalId: 'p1', actionTypeId: 'marcar-atraso', digest: 'd1', summary: 'Marcar P-123 como atrasado', status: 'preview' }] });
  const srv = await fake(message, { p1: proposal('p1', 'd1') });
  const invoke = async (args: string[]) => { let stdout = '', stderr = ''; const code = await run(args, { stdout: t => { stdout += t; }, stderr: t => { stderr += t; }, env: { DATACUBE_HOST: srv.url, DATACUBE_TOKEN: TOKEN, DATACUBE_CONFIG_FILE: 'missing' }, stdin: Readable.from([]) }); return { stdout, stderr, code }; };
  try {
    const text = await invoke(['tess', 'exec', 'marque', '--agent', 'ag1']);
    assert.equal(text.code, 0, text.stderr);
    assert.match(text.stdout, /^Preparei a ação\.\n\nProposal p1 \(marcar-atraso, Waiting for approval\): Marcar P-123 como atrasado\nReview and approve on screen: http:\/\/127\.0\.0\.1:\d+\/#\/actions\?p=p1\n$/);
    const out = await invoke(['tess', 'exec', 'marque', '--agent', 'ag1', '-o', 'json']);
    const parsed = JSON.parse(out.stdout);
    assert.equal(parsed.proposals[0].check, 'current');
    assert.equal(parsed.proposals[0].state, 'preview');
    assert.ok(srv.seen.every(x => !x.url.includes('/approval')));
  } finally { await srv.close(); }
});
