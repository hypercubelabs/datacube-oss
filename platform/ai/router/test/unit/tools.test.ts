// DAT-176 T4: native calling tool on router. Canaries mimic the completions (nuvem/OpenAI) and Messages API (Anthropic) chat format;
// there is no real call to any provider. Copper: declared capabilities, entire calls, partial stream arguments, key only in the
// right header, local adapter without tools and native choice x JSON by engine attempt.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { chatBody, createCloudTransport, createEngine, createLlamaTransport, parseChat, parseMessages, TransportError } from '../../src/index.ts';
import type { ChatCall, ToolDefinition } from '../../src/index.ts';
import { canary, labEgress, memorySource, PROMPT, reply, request, stateFor } from '../../src/testing.ts';

const tools: ToolDefinition[] = [{ name: 'run_sql', description: 'Executa SQL de leitura', parameters: { type: 'object', additionalProperties: false, required: ['sql'], properties: { sql: { type: 'string' } } } }];
const callTo = (endpoint: string, extra: Partial<ChatCall> = {}): ChatCall => ({ endpoint, model: 'm-1', messages: [{ role: 'system', content: 'Sistema' }, { role: 'user', content: 'Quantos?' }], maxOutputTokens: 64, credential: 'chave-sintetica', tools, ...extra });
const hooks = (onDelta?: (text: string) => void) => ({ signal: new AbortController().signal, beforeSend: async () => {}, ...(onDelta ? { onDelta } : {}) });
const sse = (res: ServerResponse) => res.writeHead(200, { 'content-type': 'text/event-stream' });
const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const evt = (type: string, value: Record<string, unknown>) => `event: ${type}\n${data({ type, ...value })}`;

test('capabilities declared by the transport code: cloud and Anthropic with tools, llama-local without', () => {
  const cloud = createCloudTransport({ egress: labEgress([1]) });
  assert.deepEqual(cloud.supports('https://api.openai.com/v1'), { tools: true, streaming: true, structuredOutput: true });
  assert.deepEqual(cloud.supports('https://api.anthropic.com/v1'), { tools: true, streaming: true, structuredOutput: false });
  assert.equal(cloud.adapterFor('https://api.anthropic.com/v1'), 'anthropic');
  assert.equal(cloud.adapterFor('https://api.openai.com/v1'), 'cloud');
  assert.deepEqual(createLlamaTransport({ egress: labEgress([1]) }).supports('http://x/v1'), { tools: false, streaming: true, structuredOutput: false });
});

test('chat completions: tools in the body, native call whole in response, empty text accepted', async () => {
  const server = await canary((_p, res) => reply(res, { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'run_sql', arguments: '{"sql":"SELECT 1"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 9, completion_tokens: 4 } }));
  try {
    const transport = createCloudTransport({ egress: labEgress([server.port]) });
    const result = await transport.send(callTo(server.endpoint), hooks());
    assert.deepEqual(result.toolCalls, [{ id: 'call_1', name: 'run_sql', arguments: { sql: 'SELECT 1' } }]);
    assert.equal(result.text, '');
    const body = JSON.parse(server.observed.lastBody);
    assert.equal(body.tools[0].function.name, 'run_sql');
    assert.deepEqual(body.tools[0].function.parameters, tools[0]!.parameters);
    assert.equal(body.tool_choice, 'auto');
    assert.equal(server.observed.lastHeaders.authorization, 'Bearer chave-sintetica');
  } finally { await server.close(); }
});

test('chat completions: invalid arguments (JSON cut, list, text) are invalid response; name out of default as well', () => {
  const body = (args: unknown, name = 'run_sql') => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] });
  for (const bad of ['{"sql":"SEL', '[1]', 'texto', 7]) assert.throws(() => parseChat(body(bad)), TransportError);
  assert.throws(() => parseChat(body('{}', 'nome com espaço')), TransportError);
  assert.equal(parseChat(body('')).toolCalls?.[0]?.arguments instanceof Object, true);
});

test('chat completions in stream: arguments accumulate by index and only see call at the end; onDelta only gets text', async () => {
  const server = await canary((_p, res) => {
    sse(res);
    res.write(data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'run_sql', arguments: '{"sql":"SEL' } }] }, finish_reason: null }] }));
    res.write(data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'ECT 2"}' } }] }, finish_reason: null }] }));
    res.write(data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
    res.write(data({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }));
    res.end('data: [DONE]\n\n');
  });
  try {
    const seen: string[] = [];
    const result = await createCloudTransport({ egress: labEgress([server.port]) }).send(callTo(server.endpoint), hooks(text => seen.push(text)));
    assert.deepEqual(result.toolCalls, [{ id: 'call_a', name: 'run_sql', arguments: { sql: 'SELECT 2' } }]);
    assert.deepEqual(seen, []);
    assert.equal(JSON.parse(server.observed.lastBody).stream, true);
  } finally { await server.close(); }
});

test('chat completions in stream cut in the middle of arguments: failure, no partial call', async () => {
  const server = await canary((_p, res) => {
    sse(res);
    res.write(data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'run_sql', arguments: '{"sql":"SELECT' } }] }, finish_reason: null }] }));
    res.end(data({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }) + 'data: [DONE]\n\n');
  });
  try {
    await assert.rejects(createCloudTransport({ egress: labEgress([server.port]) }).send(callTo(server.endpoint), hooks(() => {})), { kind: 'response' });
  } finally { await server.close(); }
});

test('llama-local never receives native tools (second barrier in transport)', async () => {
  const server = await canary((_p, res) => reply(res, {}));
  try {
    await assert.rejects(createLlamaTransport({ egress: labEgress([server.port]) }).send(callTo(server.endpoint), hooks()), { kind: 'response' });
    assert.equal(server.observed.calls, 0);
  } finally { await server.close(); }
});

const anthropicTransport = (port: number) => createCloudTransport({ egress: labEgress([port]), anthropicHosts: ['127.0.0.1'] });

test('Anthropic: separate system, input_schema tools, x-api-key key only, tool_use turns call in whole', async () => {
  const server = await canary((_p, res) => reply(res, { id: 'msg', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Vou consultar.' }, { type: 'tool_use', id: 'toolu_1', name: 'run_sql', input: { sql: 'SELECT 3' } }], stop_reason: 'tool_use', usage: { input_tokens: 11, output_tokens: 6 } }));
  try {
    const result = await anthropicTransport(server.port).send(callTo(server.endpoint, { toolChoice: 'required' }), hooks());
    assert.deepEqual(result.toolCalls, [{ id: 'toolu_1', name: 'run_sql', arguments: { sql: 'SELECT 3' } }]);
    assert.equal(result.text, 'Vou consultar.');
    assert.deepEqual([result.inputTokens, result.outputTokens, result.finishReason], [11, 6, 'tool_use']);
    const body = JSON.parse(server.observed.lastBody);
    assert.equal(body.system, 'Sistema');
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Quantos?' }]);
    assert.deepEqual(body.tools[0], { name: 'run_sql', description: 'Executa SQL de leitura', input_schema: tools[0]!.parameters });
    assert.deepEqual(body.tool_choice, { type: 'any', disable_parallel_tool_use: true });
    assert.equal(body.max_tokens, 64);
    assert.equal(server.observed.lastHeaders['x-api-key'], 'chave-sintetica');
    assert.equal(server.observed.lastHeaders.authorization, undefined);
    assert.equal(server.observed.lastHeaders['anthropic-version'], '2023-06-01');
    assert.ok(!server.observed.lastBody.includes('chave-sintetica'));
  } finally { await server.close(); }
});

test('Anthropic in stream: text goes to onDelta, input_json_delta accumulates and only in message_stop turns call', async () => {
  const server = await canary((_p, res) => {
    sse(res);
    res.write(evt('message_start', { message: { usage: { input_tokens: 14, output_tokens: 1 } } }));
    res.write(evt('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
    res.write(evt('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Ok ' } }));
    res.write(evt('content_block_stop', { index: 0 }));
    res.write(evt('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_9', name: 'run_sql', input: {} } }));
    res.write(evt('ping', {}));
    res.write(evt('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"sql":"SEL' } }));
    res.write(evt('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: 'ECT 4"}' } }));
    res.write(evt('content_block_stop', { index: 1 }));
    res.write(evt('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } }));
    res.end(evt('message_stop', {}));
  });
  try {
    const seen: string[] = [];
    const result = await anthropicTransport(server.port).send(callTo(server.endpoint), hooks(text => seen.push(text)));
    assert.deepEqual(seen, ['Ok ']);
    assert.deepEqual(result.toolCalls, [{ id: 'toolu_9', name: 'run_sql', arguments: { sql: 'SELECT 4' } }]);
    assert.deepEqual([result.inputTokens, result.outputTokens, result.finishReason], [14, 12, 'tool_use']);
    assert.equal(JSON.parse(server.observed.lastBody).stream, true);
  } finally { await server.close(); }
});

test('Anthropic stream: cut before message_stop, JSON of incomplete arguments and error event fail without partial call', async () => {
  const cases: Array<[string, (res: ServerResponse) => void]> = [
    ['cortado', res => { res.write(evt('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't', name: 'run_sql', input: {} } })); res.end(evt('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"sql":"x"}' } })); }],
    ['json incompleto', res => { res.write(evt('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't', name: 'run_sql', input: {} } })); res.write(evt('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"sql":"x' } })); res.end(evt('message_stop', {})); }],
    ['erro', res => { res.end(evt('error', { error: { type: 'overloaded_error' } })); }],
  ];
  for (const [name, write] of cases) {
    const server = await canary((_p, res) => { sse(res); write(res); });
    try { await assert.rejects(anthropicTransport(server.port).send(callTo(server.endpoint), hooks(() => {})), { kind: 'response' }, name); } finally { await server.close(); }
  }
});

test('Anthropic: tool_use with input that is not an invalid answer', () => {
  assert.throws(() => parseMessages({ content: [{ type: 'tool_use', id: 't', name: 'run_sql', input: [1] }] }), TransportError);
  assert.throws(() => parseMessages({ content: [] }), TransportError);
});

test('engine: tool model receives native prompt and tools; no tools (local) follows the JSON of the prompt; native call text is that of the JSON protocol', async () => {
  const hosted = await canary((_p, res) => reply(res, { choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_sql', arguments: '{"sql":"SELECT 5"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
  const local = await canary((_p, res) => reply(res, { choices: [{ index: 0, message: { role: 'assistant', content: '{"toolCalls":[{"name":"run_sql","arguments":{"sql":"SELECT 6"}}]}' }, finish_reason: 'stop' }] }));
  try {
    const egress = labEgress([hosted.port, local.port]);
    const engine = createEngine({ transports: { hosted: createCloudTransport({ egress }), local: createLlamaTransport({ egress }) }, attemptTimeoutMs: 3000 });
    const state = stateFor({ allowed: hosted.endpoint, forbidden: hosted.endpoint, decider: hosted.endpoint });
    // Local provider (local id) points to the local canary; 'I' is hosted and points to the hosted canary.
    state.providers.find(p => p.ref.id === 'local')!.endpoint = local.endpoint;
    const native = { tools, system: 'Sistema nativo' };
    const messages = [{ role: 'system' as const, content: 'Sistema com protocolo JSON' }, { role: 'user' as const, content: PROMPT }];
    const base = { route: request({ outputTokens: 20 }), messages, maxOutputTokens: 20, native };
    // Set the model hosted: native.
    state.policy.rules = { pinnedByMode: { ask: 'remote-eu', explain: 'large', act: 'large' } };
    const viaNative = await engine.invoke(memorySource(() => state), base);
    assert.equal(viaNative.native, true);
    assert.deepEqual(viaNative.toolCalls, [{ id: 'c1', name: 'run_sql', arguments: { sql: 'SELECT 5' } }]);
    assert.deepEqual(JSON.parse(viaNative.text), { toolCalls: [{ name: 'run_sql', arguments: { sql: 'SELECT 5' } }] });
    const sent = JSON.parse(hosted.observed.lastBody);
    assert.equal(sent.messages[0].content, 'Sistema nativo');
    assert.equal(sent.tools.length, 1);
    // Set the local model: JSON on prompt, no tools.
    state.policy.rules = { pinnedByMode: { ask: 'small', explain: 'large', act: 'large' } };
    const viaJson = await engine.invoke(memorySource(() => state), base);
    assert.equal(viaJson.native, false);
    assert.equal(viaJson.toolCalls, undefined);
    const sentLocal = JSON.parse(local.observed.lastBody);
    assert.equal(sentLocal.messages[0].content, 'Sistema com protocolo JSON');
    assert.equal(sentLocal.tools, undefined);
    assert.equal(JSON.parse(viaJson.text).toolCalls[0].arguments.sql, 'SELECT 6');
  } finally { await hosted.close(); await local.close(); }
});

test('OpenAI with tools sends reasoning_effort none ( API refuses function with reasoning); other providers and requests without tools do not', () => {
  const call = (endpoint: string, withTools: boolean) => JSON.parse(chatBody({ endpoint, model: 'm', messages: [], maxOutputTokens: 1, credential: null, ...(withTools ? { tools } : {}) }));
  assert.equal(call('https://api.openai.com/v1', true).reasoning_effort, 'none');
  assert.equal(call('https://api.openai.com/v1', true).parallel_tool_calls, false);
  assert.equal(call('https://api.openai.com/v1', false).reasoning_effort, undefined);
  assert.equal(call('https://outro.example/v1', true).reasoning_effort, undefined);
});
