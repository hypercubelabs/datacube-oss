// Suite round with the front loader by genie-one-engine.test.mjs.
// DAT-203: Tess engine over the real Tess (client): create conversation, send, receive events and steps, reopen old conversation with Thought process.
// The API is exchanged for a combined server in the test; the engine, timeline and screen drawing are the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';

import {installDom} from './loader/dom-stub.mjs';
installDom({hash: '#/tess'});
const base = new URL('../src/', import.meta.url).href;
const {tessChatApi} = await import(base + 'services/tess-chat-api.js');
const {oneEngine, phraseOf} = await import(base + 'services/genie-one-engine.js');
const {timelineHtml} = await import(base + 'components/tess-timeline.js');
const {oneTimelineHelpers, needsDecision} = await import(base + 'components/genie-one-timeline.js');
const {timelineHeader} = await import(base + 'services/tess-steps.js');

const ref = (kind, id, version = 'r1') => ({tenantId: 't', workspaceId: 'w', kind, id, version});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sqlStep = {id: 'i1.1', kind: 'tool', title: 'Run SQL', state: 'done', toolName: 'run_sql', input: 'SELECT COUNT(*) AS n FROM main.sales.pedidos', output: '1 row', startedAt: '2026-11-01T10:00:00Z', durationMs: 900, sources: [], table: {columns: ['n'], rows: [['3']], total: 1, truncated: false, runId: 'r1'}};
const findStep = {id: 'i1.0', kind: 'search', title: 'Found assets', state: 'done', toolName: 'find_tables', input: '{"query":"pedidos"}', output: 'x', sources: [], found: ['main.sales.pedidos']};

function fakeServer() {
  const server = {conversations: new Map(), calls: [], patches: [], cancelled: []};
  const stored = (id, extra = {}) => server.conversations.get(id) || null;
  Object.assign(tessChatApi, {
    agent: async () => ({agent: ref('agent', 'tess'), effort: ['auto'], approvalMode: 'ask'}),
    listConversations: async () => ({items: [...server.conversations.values()].map(c => ({ref: c.ref, title: c.title, pinned: Boolean(c.pinned), running: false, createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-01T10:00:00Z'})), nextCursor: null}),
    createConversation: async () => { const c = {ref: ref('conversation', 'c' + (server.conversations.size + 1)), title: '2026-11-01 10_00_00', messages: [], etag: '"1"'}; server.conversations.set(c.ref.id, c); return {...c}; },
    patchConversation: async (conversation, changes) => { server.patches.push(changes); const c = server.conversations.get(conversation.ref.id); Object.assign(c, changes.title ? {title: changes.title} : {}, changes.pinned !== undefined ? {pinned: changes.pinned} : {}); return {...c}; },
    getConversation: async id => { const c = stored(id); if (!c) throw Object.assign(new Error('not found'), {status: 404}); return structuredClone(c); },
    steps: async () => ({invocation: ref('agent-invocation', 'i1'), state: 'running', items: server.steps || [], nextAfter: (server.steps || []).length}),
    cancelInvocation: async id => { server.cancelled.push(id); },
    feedback: async (conversation, messageId, rating) => { const c = server.conversations.get(conversation.ref.id); c.messages.find(m => m.id === messageId).feedback = rating; return structuredClone(c); },
    forgetConversation: async conversation => { server.conversations.delete(conversation.ref.id); return {}; },
    invoke: async (agentRef, conversation, input, signal, handlers) => {
      server.calls.push({conversation: conversation.ref.id, prompt: input.prompt, mode: input.mode});
      const c = server.conversations.get(conversation.ref.id);
      handlers.onAccepted({ref: ref('agent-invocation', 'i1')});
      handlers.onEvent({seq: 1, kind: 'queued', payload: {mode: 'ask'}});
      handlers.onEvent({seq: 2, kind: 'step_started', payload: {step: 0, tool: 'find_tables'}});
      server.steps = [{...findStep, state: 'running'}];
      handlers.onDelta({attempt: 1, text: '**3 pedidos'});
      await sleep(5);
      server.steps = [findStep, sqlStep];
      handlers.onEvent({seq: 3, kind: 'step_completed', payload: {step: 0, tool: 'find_tables'}});
      handlers.onDelta({attempt: 1, text: '** no total'});
      if (server.hold) await server.hold;
      c.messages.push({id: 'm-u' + c.messages.length, role: 'user', content: input.prompt, sources: []}, {id: 'm-a' + c.messages.length, role: 'assistant', content: 'Existem **3** pedidos.', invocation: ref('agent-invocation', 'i1'), sources: [], feedback: null, steps: [findStep, sqlStep]});
      server.steps = null;
    },
  });
  return server;
}

test('the phrase as the person wrote turns the title (without Title Case), cut only by the limit of', () => {
  assert.equal(phraseOf('  Eu quero que você   me diga tudo\nque estamos trabalhando  '), 'Eu quero que você me diga tudo que estamos trabalhando');
  assert.equal(phraseOf('').length > 0, true);
  assert.equal(phraseOf('x'.repeat(500)).length, 120);
});

test('create conversation, send and receive events: live time line, live text and final response with Thought process', async () => {
  oneEngine._reset();
  const server = fakeServer();
  let release; server.hold = new Promise(resolve => { release = resolve; });
  const id = await oneEngine.start('Eu quero que você me diga tudo que estamos trabalhando aqui');
  assert.equal(id, 'c1');
  assert.equal(server.patches[0].title, 'Eu quero que você me diga tudo que estamos trabalhando aqui');
  await sleep(40);
  // During execution: question appears, steps come from the server (find_tables and SQL still provisional/read), live text enters.
  let chat = oneEngine.chat(id);
  assert.equal(chat.status, 'thinking');
  assert.equal(chat.messages[0].role, 'user'); assert.equal(chat.messages[0].text, 'Eu quero que você me diga tudo que estamos trabalhando aqui');
  const live = chat.messages.at(-1);
  assert.ok(live.live); assert.equal(live.text, '**3 pedidos** no total');
  assert.deepEqual(live.steps.map(step => step.toolName), ['find_tables', 'run_sql']);
  const html = timelineHtml({id: live.id, steps: live.steps, running: true, open: true, header: timelineHeader({running: true, count: live.steps.length}), openTools: new Set(), expandAll: true, toggleAction: 'oneSteps', tc: null, decide: needsDecision}, oneTimelineHelpers);
  assert.match(html, />Thinking</); assert.match(html, /Found 1 result for/); assert.match(html, /data-a="oneSteps"/);
  assert.match(html, /Executed SQL query/); assert.match(html, /SELECT COUNT\(\*\) AS n FROM main\.sales\.pedidos/); assert.match(html, /<td>3<\/td>/);
  release();
  for (let i = 0; i < 100 && oneEngine.chat(id).status === 'thinking'; i++) await sleep(10);
  chat = oneEngine.chat(id);
  assert.equal(chat.status, 'idle'); assert.equal(server.calls.length, 1); assert.equal(server.calls[0].mode, 'ask');
  const answer = chat.messages.at(-1);
  assert.equal(answer.text, 'Existem **3** pedidos.'); assert.equal(answer.steps.length, 2); assert.ok(!answer.live);
  // Finished, the timeline is collected in "Thought process".
  const done = timelineHtml({id: answer.id, steps: answer.steps, running: false, open: false, header: timelineHeader({running: false, count: answer.steps.length}), openTools: new Set(), expandAll: true, toggleAction: 'oneSteps', tc: null, decide: needsDecision}, oneTimelineHelpers);
  assert.match(done, /Thought process/); assert.match(done, /aria-expanded="false"/); assert.ok(!/Executed SQL query/.test(done));
});

test('reopen an old conversation: steps recorded in Thought process collected; the list comes from real conversations', async () => {
  oneEngine._reset();
  const server = fakeServer();
  server.conversations.set('old1', {ref: ref('conversation', 'old1'), title: 'Eu quero que você me diga tudo que estamos trab', pinned: false, etag: '"4"', messages: [
    {id: 'u1', role: 'user', content: 'Quantos pedidos?', sources: []},
    {id: 'a1', role: 'assistant', content: '## Resumo\n\nTem **3** pedidos.', invocation: ref('agent-invocation', 'i0'), sources: [{resource: ref('dataset', 'd1'), kind: 'dataset', citationId: 'c1'}], feedback: 'good', steps: [findStep, sqlStep]}]});
  await oneEngine.loadList();
  assert.deepEqual(oneEngine.chats().map(chat => chat.title), ['Eu quero que você me diga tudo que estamos trab']);
  assert.equal(oneEngine.chat('old1'), null, 'ainda carregando');
  await oneEngine.open('old1');
  const chat = oneEngine.chat('old1'), answer = chat.messages[1];
  assert.equal(chat.status, 'idle'); assert.equal(answer.feedback, 'up'); assert.equal(answer.sources.length, 1);
  const html = timelineHtml({id: answer.id, steps: answer.steps, running: false, open: false, header: timelineHeader({running: false, count: answer.steps.length}), openTools: new Set(), expandAll: true, toggleAction: 'oneSteps', tc: null, decide: needsDecision}, oneTimelineHelpers);
  assert.match(html, /Thought process/); assert.ok(!/Query queued/.test(html));
  await oneEngine.open('nao-existe');
  assert.deepEqual(oneEngine.chat('nao-existe'), {missing: true});
});

test('stop cancels by call path; rename, fix, evaluate and delete use the Chat API', async () => {
  oneEngine._reset();
  const server = fakeServer();
  let release; server.hold = new Promise(resolve => { release = resolve; });
  const id = await oneEngine.start('Pergunta longa');
  await sleep(30);
  await oneEngine.stop(id);
  assert.deepEqual(server.cancelled, ['i1']);
  release(); for (let i = 0; i < 100 && oneEngine.chat(id).status === 'thinking'; i++) await sleep(10);
  await oneEngine.rename(id, '  Novo   nome  '); assert.equal(oneEngine.chats()[0].title, 'Novo nome');
  await oneEngine.pin(id, true); assert.equal(oneEngine.chats()[0].pinned, true);
  const answer = oneEngine.chat(id).messages.at(-1);
  await oneEngine.rate(id, answer.id, 'up'); assert.equal(oneEngine.chat(id).messages.at(-1).feedback, 'up');
  await oneEngine.rate(id, answer.id, 'up'); assert.equal(oneEngine.chat(id).messages.at(-1).feedback, null);
  await oneEngine.remove(id); assert.ok(!oneEngine.chats().some(chat => chat.id === id));
});

test('second question in the same conversation uses normal invocation; send during the answer is refused', async () => {
  oneEngine._reset();
  const server = fakeServer();
  let release; server.hold = new Promise(resolve => { release = resolve; });
  const id = await oneEngine.start('Primeira');
  await sleep(20);
  assert.throws(() => oneEngine.send(id, 'Segunda'), /Wait for the current answer/);
  release(); for (let i = 0; i < 100 && oneEngine.chat(id).status === 'thinking'; i++) await sleep(10);
  server.hold = null;
  oneEngine.send(id, 'Segunda');
  for (let i = 0; i < 100 && oneEngine.chat(id).status === 'thinking'; i++) await sleep(10);
  assert.deepEqual(server.calls.map(call => call.prompt), ['Primeira', 'Segunda']);
  assert.equal(oneEngine.chat(id).messages.filter(m => m.role === 'user').length, 2);
});

test('Tess page draws the actual conversation: side list, title, Markdown, Thought process and compact fonts', async () => {
  oneEngine._reset();
  const server = fakeServer();
  server.conversations.set('old2', {ref: ref('conversation', 'old2'), title: 'Eu quero que você me diga tudo que estamos trabalhando', pinned: false, etag: '"2"', messages: [
    {id: 'u1', role: 'user', content: 'Eu quero que você me diga tudo', sources: []},
    {id: 'a1', role: 'assistant', content: '**3. Sistema** e `clientes`<script>x</script>', invocation: ref('agent-invocation', 'i0'), sources: [{resource: ref('dataset', 'd1'), kind: 'dataset', citationId: 'c1'}], feedback: null, steps: [findStep, sqlStep]}]});
  await oneEngine.loadList(); await oneEngine.open('old2');
  const {S} = await import(base + 'core/store.js');
  const {pageOne, oneState} = await import(base + 'pages/genie-one.js');
  S.ui.route = 'tess'; Object.assign(oneState(), {sub: 'chat', chatId: 'old2', status: 'ready'});
  const html = pageOne();
  assert.match(html, /<div class="one-nav-heading">Today<\/div>|<div class="one-nav-heading">Chats<\/div>/);
  assert.match(html, /one-chat-title">Eu quero que você me diga tudo que estamos trabalhando</);
  assert.match(html, /<strong>3\. Sistema<\/strong> e <code>clientes<\/code>/);
  assert.ok(!/<script>x/.test(html)); assert.match(html, /&lt;script&gt;/);
  assert.match(html, />Thought process</); assert.match(html, /aria-expanded="false"/);
  assert.match(html, /class="one-sources"/); assert.match(html, /1 source</);
  assert.ok(!/Skip to a faster answer/.test(html));
});


test('DAT-338: question that fails or is stopped still on screen and "Try again" sends the same question, never the previous one', async () => {
  oneEngine._reset();
  const server = fakeServer(), answer = tessChatApi.invoke;
  const idle = async id => { for (let i = 0; i < 100 && oneEngine.chat(id)?.status !== 'idle'; i++) await sleep(10); return oneEngine.chat(id); };
  const {threadItems} = await import(base + 'pages/genie-one.js');
  tessChatApi.invoke = async () => { throw Object.assign(new Error('The provider failed.'), {status: 503}); };
  const id = await oneEngine.start('Primeira pergunta');
  let chat = await idle(id);
  assert.equal(chat.error, 'The provider failed.');
  assert.deepEqual(chat.messages.map(m => [m.role, m.text]), [['user', 'Primeira pergunta']]);
  tessChatApi.invoke = answer; server.hold = null;
  oneEngine.clearError(id); oneEngine.retry(id); chat = await idle(id);
  assert.deepEqual(server.calls.map(c => c.prompt), ['Primeira pergunta']);
  assert.deepEqual(chat.messages.map(m => m.role), ['user', 'assistant'], 'the question does not duplicate'); assert.equal(chat.error, null);
  // Stopped in the middle of the second: the question stays, with neutral warning, and repeat sends the second.
  tessChatApi.invoke = (a, c, i, signal, handlers) => { handlers.onAccepted({ref: ref('agent-invocation', 'i2')}); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), {name: 'AbortError'})))); };
  oneEngine.send(id, 'Segunda pergunta'); await sleep(20); await oneEngine.stop(id); chat = await idle(id);
  assert.equal(chat.stopped, true); assert.equal(chat.error, null); assert.equal(chat.messages.at(-1).text, 'Segunda pergunta');
  const html = threadItems({openTools: new Set(), openSteps: new Set()}, chat);
  assert.match(html, /You stopped this answer/); assert.match(html, /data-a="oneRetry"/); assert.ok(!/role="alert"/.test(html));
  tessChatApi.invoke = answer; oneEngine.retry(id); chat = await idle(id);
  assert.deepEqual(server.calls.map(c => c.prompt), ['Primeira pergunta', 'Segunda pergunta']); assert.equal(chat.stopped, false); assert.equal(chat.messages.length, 4);
});
