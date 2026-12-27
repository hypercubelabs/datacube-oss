// Cloud and llama.cpp adapters: exit policy (destination, DNS, addresses), chat completions protocol and transport
// warranties (no redirection, response limit, key only in header, no byte before last conference).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatBody, messagesBody, classify, createCloudTransport, createLlamaTransport, localEgress, maxAnswerChars, parseChat, parseEndpoint, parseListedHost, publicHttpsEgress, RouteRefusal, TransportError } from '../../src/index.ts';
import type { ChatCall } from '../../src/index.ts';
import { canary, chatReply, labEgress, reply } from '../../src/testing.ts';

const SENTINEL_KEY = 'sk-sentinela-da-chave-0123456789';
const callTo = (endpoint: string, changes: Partial<ChatCall> = {}): ChatCall => ({ endpoint, model: 'vendor/model-1', messages: [{ role: 'user', content: 'Olá' }], maxOutputTokens: 64, credential: null, ...changes });
const hooks = (changes: { beforeSend?: () => Promise<void>; signal?: AbortSignal } = {}) => ({ signal: changes.signal ?? new AbortController().signal, beforeSend: changes.beforeSend ?? (async () => {}) });

test('Address ranking: only public exits to the cloud; Cloud metadata, link-local and reserved never', () => {
  const expected: Record<string, string> = {
    '8.8.8.8': 'public', '1.1.1.1': 'public', '93.184.216.34': 'public', '2606:4700:4700::1111': 'public',
    '127.0.0.1': 'loopback', '127.8.8.8': 'loopback', '::1': 'loopback',
    '10.0.0.5': 'private', '172.16.0.1': 'private', '172.31.255.255': 'private', '192.168.1.1': 'private', '100.64.0.1': 'private', 'fd00::1': 'private',
    '169.254.169.254': 'reserved', '169.254.0.1': 'reserved', 'fe80::1': 'reserved', '0.0.0.0': 'reserved', '224.0.0.1': 'reserved', '255.255.255.255': 'reserved',
    '192.0.2.10': 'reserved', '198.18.0.1': 'reserved', '::': 'reserved', 'ff02::1': 'reserved', '64:ff9b::808:808': 'reserved', '2002:7f00:1::': 'reserved',
    '172.32.0.1': 'public', '172.15.255.255': 'public', '11.0.0.1': 'public', '100.128.0.1': 'public',
    '::ffff:127.0.0.1': 'loopback', '::ffff:10.0.0.1': 'private', '::ffff:169.254.169.254': 'reserved', '::ffff:8.8.8.8': 'public',
    '::ffff:7f00:1': 'loopback', '::ffff:a00:1': 'private', '::ffff:a9fe:a9fe': 'reserved',
    // IPv6 tracks that are not model destination: IPv4 compatible, site-local, NAT64 local, SIIT, ORCHID and documentation.
    '::2': 'reserved', '::1.2.3.4': 'reserved', 'fec0::1': 'reserved', 'feff::1': 'reserved', '64:ff9b:1::1': 'reserved', '::ffff:0:a00:1': 'reserved', '2001:10::1': 'reserved', '2001:1f::1': 'reserved',
    '3fff::1': 'reserved', '3fff:fff::1': 'reserved', '3fff:1000::1': 'public', '2606:4700::1': 'public',
    'não é ip': 'reserved', '': 'reserved', 'localhost': 'reserved',
  };
  for (const [address, kind] of Object.entries(expected)) assert.equal(classify(address), kind, address);
});

test('cloud policy: https only on 443, installation list name (not IP), no user, query, fragment or foreign path', () => {
  const egress = publicHttpsEgress({ hosts: ['api.exemplo.invalid'] });
  const ok = egress.check('https://api.exemplo.invalid/v1/');
  assert.equal(ok.hostname, 'api.exemplo.invalid');
  assert.equal(ok.port, 443);
  assert.equal(ok.basePath, '/v1');
  for (const bad of [
    'http://api.exemplo.invalid/v1', 'ftp://api.exemplo.invalid', 'https://user:senha@api.exemplo.invalid/v1', 'https://api.exemplo.invalid/v1?key=sk-segredo', 'https://api.exemplo.invalid/v1#x',
    'https://api.exemplo.invalid:8443/v1', 'https://8.8.8.8/v1', 'https://[2606:4700:4700::1111]/v1', 'https://127.0.0.1/v1', 'https://api.exemplo.invalid/v1/../admin', 'https://api.exemplo.invalid/%2e%2e/x',
    'https://api.exemplo.invalid//v1', '/v1', 'api.exemplo.invalid', '', 'https://', 'https://api.exemplo.invalid/' + 'a'.repeat(3000),
    // Host that's not on the installation list.
    'https://outro.exemplo.invalid/v1', 'https://api.exemplo.invalid.evil.invalid/v1',
  ]) assert.throws(() => egress.check(bad), (error: unknown) => error instanceof RouteRefusal && error.code === 'destination_denied', bad);
  // No list (absent or empty) no destination in the cloud is allowed: closed failure, even for a well-formed public https.
  for (const empty of [publicHttpsEgress(), publicHttpsEgress({}), publicHttpsEgress({ hosts: [] })]) {
    assert.throws(() => empty.check('https://api.exemplo.invalid/v1'), (error: unknown) => error instanceof RouteRefusal && error.code === 'destination_denied');
    assert.throws(() => empty.check('https://api.openai.com/v1'), RouteRefusal);
  }
  // Addresses: Everyone needs to be public (a name that also resolves for internal address is refused: DNS rebinding). Returns the list checked in order.
  const target = egress.check('https://api.exemplo.invalid/v1');
  assert.deepEqual(egress.admit(target, ['93.184.216.34', '2606:4700:4700::1111']), ['93.184.216.34', '2606:4700:4700::1111']);
  for (const addresses of [[], ['127.0.0.1'], ['93.184.216.34', '10.0.0.1'], ['169.254.169.254'], ['::1'], ['::ffff:10.0.0.1']]) {
    assert.throws(() => egress.admit(target, addresses), (error: unknown) => error instanceof RouteRefusal && error.code === 'destination_denied', addresses.join());
  }
});

test('Local model policy: host And installation list port (only configured port), loopback or private network; public address is refused', () => {
  const egress = localEgress({ hosts: ['127.0.0.1:8080', 'llama-local:8081', '[::1]:8082'] });
  assert.equal(egress.check('http://127.0.0.1:8080/v1').port, 8080);
  assert.equal(egress.check('http://llama-local:8081/v1').hostname, 'llama-local');
  assert.equal(egress.check('http://[::1]:8082/v1').hostname, '::1');
  for (const bad of [
    'http://127.0.0.1:9999/v1', 'http://127.0.0.1/v1', 'https://llama-local/v1', 'http://llama-local:8080/v1', 'http://outro:8081/v1', 'http://169.254.169.254:8080/latest',
    'http://localhost:8080/v1', 'http://llama-local:8081/v1?x=1', 'http://u:p@llama-local:8081/v1',
  ]) assert.throws(() => egress.check(bad), RouteRefusal, bad);
  // Unloaded list item does not turn "any port": it is ignored. Empty or missing list: no destination.
  for (const closed of [localEgress({ hosts: ['llama-local', '127.0.0.1'] }), localEgress({ hosts: [] })]) {
    assert.throws(() => closed.check('http://llama-local:8081/v1'), RouteRefusal);
    assert.throws(() => closed.check('http://127.0.0.1:8080/v1'), RouteRefusal);
  }
  const target = egress.check('http://llama-local:8081/v1');
  assert.deepEqual(egress.admit(target, ['172.18.0.5']), ['172.18.0.5']);
  assert.deepEqual(egress.admit(target, ['127.0.0.1', '172.18.0.6']), ['127.0.0.1', '172.18.0.6']);
  // The name of the local service starts to resolve out (public, metadata) never receives the prompt.
  for (const addresses of [['93.184.216.34'], ['169.254.169.254'], ['10.0.0.1', '8.8.8.8'], []]) assert.throws(() => egress.admit(target, addresses), RouteRefusal, addresses.join());
  assert.equal(parseEndpoint('http://llama-local:8081/v1', ['http:']).literal, false);
  assert.deepEqual(parseListedHost('[::1]:8082'), { host: '::1', port: 8082 });
  assert.deepEqual(parseListedHost('Llama-Local:8081'), { host: 'llama-local', port: 8081 });
  for (const bad of ['llama-local', 'llama-local:0', 'llama-local:70000', ':8080', 'a b:80', 'llama-local:80:80', '']) assert.equal(parseListedHost(bad), null, bad);
});

test('cloud: request chat completions with key only in header, response with informed use and no redirection', async () => {
  const server = await canary((payload, res) => reply(res, chatReply('Quatro.', { prompt_tokens: 21, completion_tokens: 3 })));
  try {
    const transport = createCloudTransport({ egress: labEgress([server.port]) });
    const result = await transport.send(callTo(server.endpoint, { credential: SENTINEL_KEY, temperature: 0, seed: 42 }), hooks());
    assert.deepEqual(result, { text: 'Quatro.', inputTokens: 21, outputTokens: 3, finishReason: 'stop' });
    assert.equal(server.observed.calls, 1);
    assert.equal(server.observed.lastHeaders.authorization, `Bearer ${SENTINEL_KEY}`);
    assert.equal(server.observed.lastHeaders['content-type'], 'application/json');
    assert.ok(!server.observed.lastBody.includes(SENTINEL_KEY), 'key never goes in the body (prompt)');
    assert.deepEqual(JSON.parse(server.observed.lastBody), { model: 'vendor/model-1', messages: [{ role: 'user', content: 'Olá' }], max_tokens: 64, stream: false, temperature: 0, seed: 42 });
    // No credentials, no authorization header.
    await transport.send(callTo(server.endpoint), hooks());
    assert.equal(server.observed.lastHeaders.authorization, undefined);
  } finally { await server.close(); }
});

test('use not informed by the provider is null (nothing is estimated); reply without text, empty or too large is invalid', () => {
  assert.deepEqual(parseChat(chatReply('Oi', null)), { text: 'Oi', inputTokens: null, outputTokens: null, finishReason: 'stop' });
  assert.equal(parseChat({ choices: [{ message: { content: 'Oi' } }], usage: { prompt_tokens: 5 } }).outputTokens, null);
  assert.equal(parseChat({ choices: [{ message: { content: 'Oi' } }], usage: { prompt_tokens: -5, completion_tokens: 1.5 } }).inputTokens, null);
  assert.equal(parseChat({ choices: [{ message: { content: 'Oi' } }], usage: { prompt_tokens: -5, completion_tokens: 1.5 } }).outputTokens, null);
  for (const bad of [null, [], {}, { choices: [] }, { choices: [{}] }, { choices: [{ message: {} }] }, { choices: [{ message: { content: '' } }] }, { choices: [{ message: { content: 5 } }] }, { choices: [{ message: { content: null, tool_calls: [{}] } }] }, { choices: [{ message: { content: 'a'.repeat(200_001) } }] }]) {
    assert.throws(() => parseChat(bad), (error: unknown) => error instanceof TransportError && error.kind === 'response', JSON.stringify(bad)?.slice(0, 60));
  }
});

test('provider failures: status, redirection, bad JSON, large response and refused connection saw TransportError without leaking anything', async () => {
  const behavior = { current: 'ok' as 'ok' | '503' | '401' | '302' | 'json' | 'big' | 'shape' };
  const other = await canary((_p, res) => reply(res, chatReply('NÃO DEVIA ALCANÇAR')));
  const server = await canary((_p, res) => {
    switch (behavior.current) {
      case '503': reply(res, { error: { message: `chave ${SENTINEL_KEY} inválida` } }, 503); break;
      case '401': reply(res, { error: { message: `chave ${SENTINEL_KEY} inválida` } }, 401); break;
      case '302': res.writeHead(302, { location: other.endpoint }); res.end(); break;
      case 'json': res.writeHead(200); res.end('isto não é json'); break;
      case 'big': res.writeHead(200); res.end('x'.repeat(2_000_000)); break;
      case 'shape': reply(res, { choices: [] }); break;
      default: reply(res, chatReply());
    }
  });
  try {
    const transport = createCloudTransport({ egress: labEgress([server.port, other.port]) });
    const expectFailure = async (kind: string, status: number | null = null) => {
      await assert.rejects(transport.send(callTo(server.endpoint, { credential: SENTINEL_KEY }), hooks()), (error: unknown) => {
        assert.ok(error instanceof TransportError);
        assert.equal(error.kind, kind);
        assert.equal(error.status, status);
        // Neither the message nor the stack brings the key nor the body of the provider error.
        assert.ok(!String(error.message).includes(SENTINEL_KEY) && !String(error.stack).includes(SENTINEL_KEY));
        return true;
      });
    };
    behavior.current = '503'; await expectFailure('status', 503);
    behavior.current = '401'; await expectFailure('status', 401);
    behavior.current = '302'; await expectFailure('status', 302);
    assert.equal(other.observed.connections, 0, 'redirection is never followed');
    behavior.current = 'json'; await expectFailure('response');
    behavior.current = 'big'; await expectFailure('response');
    behavior.current = 'shape'; await expectFailure('response');
    behavior.current = 'ok';
    assert.equal((await transport.send(callTo(server.endpoint), hooks())).text, 'Resposta de canário HTTP, não de modelo.');
  } finally { await server.close(); await other.close(); }
  // Closed door: network failure, no implicit repetition.
  const closed = await canary(() => {});
  const port = closed.port;
  await closed.close();
  await assert.rejects(createCloudTransport({ egress: labEgress([port]) }).send(callTo(`http://127.0.0.1:${port}/v1`), hooks()), (error: unknown) => error instanceof TransportError && error.kind === 'network');
});

test('beforeSend with open connection: if launched, no byte of the request exits; the order is connection, conference, request', async () => {
  const server = await canary((_p, res) => reply(res, chatReply()));
  try {
    const transport = createCloudTransport({ egress: labEgress([server.port]) });
    const steps: string[] = [];
    await assert.rejects(transport.send(callTo(server.endpoint, { credential: SENTINEL_KEY }), hooks({ beforeSend: async () => { steps.push('conferência'); throw new RouteRefusal('policy_changed'); } })), { code: 'policy_changed' });
    assert.deepEqual(steps, ['conferência']);
    // It gives the server time to watch the connection close: what matters is that nothing has reached it.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(server.observed.calls, 0);
    assert.equal(server.observed.bytes, 0, 'zero bytes enviados');
    assert.equal(server.observed.lastBody, '');
    // Coming through, the request comes out after the conference.
    await transport.send(callTo(server.endpoint), hooks({ beforeSend: async () => { steps.push('de novo'); } }));
    assert.deepEqual(steps, ['conferência', 'de novo']);
    assert.equal(server.observed.calls, 1);
  } finally { await server.close(); }
});

test('destination outside the policy = zero connections: endpoint, port and address are checked before opening socket', async () => {
  const server = await canary((_p, res) => reply(res, chatReply()));
  try {
    // The real cloud would require https in 443, list name and public address: the synthetic server does not pass any. Without a list, nothing passes.
    const cloud = createCloudTransport({ allow: { hosts: ['api.exemplo.invalid'] } });
    await assert.rejects(createCloudTransport().send(callTo('https://api.exemplo.invalid/v1'), hooks()), { code: 'destination_denied' });
    await assert.rejects(cloud.send(callTo(server.endpoint), hooks()), { code: 'destination_denied' });
    await assert.rejects(cloud.send(callTo(`https://127.0.0.1:${server.port}/v1`), hooks()), { code: 'destination_denied' });
    await assert.rejects(cloud.send(callTo('https://api.exemplo.invalid/v1', {}), hooks({ signal: AbortSignal.abort() })), TransportError);
    // Name that resolves to internal address (DNS rebinding): refused before connection.
    const rebinding = createCloudTransport({ allow: { hosts: ['api.exemplo.invalid'] }, lookup: async () => ['127.0.0.1'] });
    await assert.rejects(rebinding.send(callTo('https://api.exemplo.invalid/v1'), hooks()), { code: 'destination_denied' });
    const metadata = createCloudTransport({ allow: { hosts: ['api.exemplo.invalid'] }, lookup: async () => ['93.184.216.34', '169.254.169.254'] });
    await assert.rejects(metadata.send(callTo('https://api.exemplo.invalid/v1'), hooks()), { code: 'destination_denied' });
    // The location only accepts host And port from the list: 127.0.0.1 on the server port is; another host, other port and empty list is not.
    await assert.rejects(createLlamaTransport({}).send(callTo(server.endpoint), hooks()), { code: 'destination_denied' });
    const local = createLlamaTransport({ hosts: [`127.0.0.1:${server.port}`] });
    await assert.rejects(createLlamaTransport({ hosts: ['127.0.0.1:1'] }).send(callTo(server.endpoint), hooks()), { code: 'destination_denied' });
    await assert.rejects(local.send(callTo(`http://llama-outro:${server.port}/v1`), hooks()), { code: 'destination_denied' });
    await assert.rejects(local.send(callTo(`http://169.254.169.254:${server.port}/v1`), hooks()), { code: 'destination_denied' });
    assert.equal(server.observed.connections, 0);
    assert.equal(server.observed.bytes, 0);
    // With the host on the list, the local model responds to the same protocol.
    const result = await local.send(callTo(server.endpoint), hooks());
    assert.equal(result.inputTokens, 12);
    assert.equal(server.observed.calls, 1);
  } finally { await server.close(); }
});

test('https against a server that only speaks HTTP: the handshake fails and the request is never sent', async () => {
  const server = await canary((_p, res) => reply(res, chatReply()));
  try {
    const transport = createCloudTransport({ egress: { check: endpoint => ({ ...publicHttpsEgress({ hosts: ['api.exemplo.invalid'] }).check(endpoint), port: server.port }), admit: () => ['127.0.0.1'] }, lookup: async () => ['127.0.0.1'], connectTimeoutMs: 2000 });
    let sent = false;
    await assert.rejects(transport.send(callTo('https://api.exemplo.invalid/v1'), hooks({ beforeSend: async () => { sent = true; } })), TransportError);
    assert.equal(sent, false, 'The final conference didn\'t even run without a secure channel.');
    assert.equal(server.observed.calls, 0);
    assert.equal(server.observed.lastBody, '');
  } finally { await server.close(); }
});

test('cancellation and time: the signal aborts the response waiting and the connection is closed', async () => {
  const slow = await canary(() => new Promise(() => {}));
  try {
    const transport = createLlamaTransport({ egress: labEgress([slow.port]) });
    const controller = new AbortController();
    const pending = transport.send(callTo(slow.endpoint), hooks({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, (error: unknown) => error instanceof TransportError && error.kind === 'aborted');
    assert.equal(slow.observed.calls, 1);
  } finally { await slow.close(); }
});

test('OpenAI API receives max_completion_tokens; the other providers, max_tokens', () => {
  const fields = (endpoint: string) => Object.keys(JSON.parse(chatBody({ endpoint, model: 'm', messages: [], maxOutputTokens: 8, credential: null })));
  assert.ok(fields('https://api.openai.com/v1').includes('max_completion_tokens'));
  assert.ok(!fields('https://api.openai.com/v1').includes('max_tokens'));
  for (const endpoint of ['https://outro.example/v1', 'http://llama-local:8080/v1', 'https://api.openai.com.example/v1']) assert.ok(fields(endpoint).includes('max_tokens'), endpoint);
});

test('Adapter metadata in adapters/models/*/adapter.json matches the implementation', () => {
  const declared = (name: string) => JSON.parse(readFileSync(new URL(`../../../../../adapters/models/${name}/adapter.json`, import.meta.url), 'utf8'));
  const body = Object.keys(JSON.parse(chatBody({ endpoint: 'https://x.invalid/v1', model: 'm', messages: [], maxOutputTokens: 1, temperature: 0, seed: 1, credential: null }))).sort();
  for (const name of ['nuvem', 'llama-local']) {
    const json = declared(name);
    assert.deepEqual([...json.request.fields].sort(), body, name);
    assert.equal(json.limits.maxAnswerChars, maxAnswerChars, name);
    assert.equal(json.request.path, '/chat/completions', name);
    assert.equal(json.egress.redirects, false);
    assert.equal(json.egress.proxy, false);
    assert.equal(json.limits.maxAttempts, 3);
    assert.equal(json.limits.attemptTimeoutMillis, 60000);
  }
  assert.deepEqual(declared('llama-local').egress.defaultHosts, [], 'no installation list no local destination');
  assert.equal(declared('llama-local').egress.hostFormat, 'host:porta');
  assert.deepEqual(declared('nuvem').egress.defaultHosts, [], 'no installation list no destination in cloud');
  assert.deepEqual(declared('nuvem').egress.ports, [443]);
  assert.deepEqual(declared('nuvem').egress.schemes, ['https']);
  assert.equal(declared('nuvem').providerKind, undefined);
  assert.equal(declared('nuvem').adapter.providerKind, 'hosted');
  assert.equal(declared('llama-local').adapter.providerKind, 'local');
});

test('adapter.json declares the capacity (supports) that the transport code has, by adapter', () => {
  const declared = (name: string) => JSON.parse(readFileSync(new URL(`../../../../../adapters/models/${name}/adapter.json`, import.meta.url), 'utf8'));
  const egress = labEgress([1]);
  const cloud = createCloudTransport({ egress });
  const actual: Record<string, unknown> = {
    nuvem: cloud.supports('https://api.openai.com/v1'),
    anthropic: cloud.supports('https://api.anthropic.com/v1'),
    'llama-local': createLlamaTransport({ egress }).supports('http://llama-local:8080/v1'),
  };
  for (const [name, supports] of Object.entries(actual)) {
    const json = declared(name);
    assert.deepEqual(json.adapter.supports, supports, name);
    // The old fields (streaming, tools) do not contradict support.
    assert.equal(json.adapter.streaming, (supports as { streaming: boolean }).streaming, name);
    assert.equal(json.adapter.tools, (supports as { tools: boolean }).tools, name);
  }
  // Extra fields of order when there are tools.
  const withTools = Object.keys(JSON.parse(chatBody({ endpoint: 'https://x.invalid/v1', model: 'm', messages: [], maxOutputTokens: 1, credential: null, tools: [{ name: 'a', description: 'b', parameters: {} }] }))).filter(k => !declared('nuvem').request.fields.includes(k)).sort();
  assert.deepEqual(withTools, [...declared('nuvem').request.toolFields].sort());
  const anthropicBody = Object.keys(JSON.parse(messagesBody({ endpoint: 'https://x.invalid/v1', model: 'm', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], maxOutputTokens: 1, temperature: 0, credential: null }))).sort();
  assert.deepEqual([...declared('anthropic').request.fields].sort(), anthropicBody);
  assert.equal(declared('anthropic').request.path, '/messages');
});

test('the name with multiple addresses checked: try in order until one connect (all already validated); all failing is network failure', async () => {
  const server = await canary((_p, res) => reply(res, chatReply()));
  try {
    const hosts = [`llama-local:${server.port}`];
    const endpoint = `http://llama-local:${server.port}/v1`;
    // The first address (127.0.0.2) has no one listening; the second is the server. The call does not fail because of the first.
    const second = createLlamaTransport({ hosts, lookup: async () => ['127.0.0.2', '127.0.0.1'] });
    const result = await second.send(callTo(endpoint), hooks());
    assert.equal(result.text, 'Resposta de canário HTTP, não de modelo.');
    assert.equal(server.observed.calls, 1);
    // An out-of-policy address in the middle of the list refuses everyone before any connection (never "jumps" the forbidden).
    const mixed = createLlamaTransport({ hosts, lookup: async () => ['127.0.0.2', '93.184.216.34', '127.0.0.1'] });
    const before = server.observed.connections;
    await assert.rejects(mixed.send(callTo(endpoint), hooks()), { code: 'destination_denied' });
    assert.equal(server.observed.connections, before);
    // No address answers: network failure, no repetition.
    const closed = await canary(() => {});
    const dead = closed.port;
    await closed.close();
    const none = createLlamaTransport({ hosts: [`llama-local:${dead}`], lookup: async () => ['127.0.0.2', '127.0.0.1'] });
    await assert.rejects(none.send(callTo(`http://llama-local:${dead}/v1`), hooks()), (error: unknown) => error instanceof TransportError && error.kind === 'network');
  } finally { await server.close(); }
});

test('the deadline breaks during the last conference: no byte of the request leaves and the promise ends (server who does not respond)', async () => {
  const silent = await canary(() => new Promise(() => {}));
  try {
    const transport = createLlamaTransport({ hosts: [`127.0.0.1:${silent.port}`] });
    const controller = new AbortController();
    const began = Date.now();
    await assert.rejects(transport.send(callTo(silent.endpoint), hooks({
      signal: controller.signal,
      // The conference takes longer than the trial deadline: abortion arrives with open connection and before the first byte.
      beforeSend: async () => { setTimeout(() => controller.abort(), 20); await new Promise(resolve => setTimeout(resolve, 200)); },
    })), (error: unknown) => error instanceof TransportError && error.kind === 'aborted');
    assert.ok(Date.now() - began < 2000, 'It\'s over, it\'s not hanging');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(silent.observed.bytes, 0, 'zero bytes enviados');
    assert.equal(silent.observed.calls, 0);
    // And the abortion that had happened before the conference started also won't let the request go.
    const already = new AbortController();
    already.abort();
    await assert.rejects(transport.send(callTo(silent.endpoint), hooks({ signal: already.signal })), (error: unknown) => error instanceof TransportError && error.kind === 'aborted');
    assert.equal(silent.observed.bytes, 0);
  } finally { await silent.close(); }
});
