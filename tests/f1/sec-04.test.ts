// F1-SEC-04 · Basic network output (egress) in real installation. F1 has neither output proxy nor external authorized destination: the proof is FECHAMENTO.
// Refuses: admission does not accept any output hosts (loopback, private networks, metadata, IPv6, names) and does not create run; sandbox (`none` network) does not reach an
// instrumented destination either from inside or outside Compose (zero connections and zero bytes in the listener); and the internal network of the installation has no route to the
// internet. The output proxy, the decision maker fallback and webhook repeat this test when enabled (F2/F3).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { assertProblem } from './support/http.ts';
import { skipReason } from './support/config.ts';
import { execWorld, startExecution } from './support/execution.ts';
import type { ExecWorld } from './support/execution.ts';
import { Tools } from './support/world.ts';

const skip = skipReason('docker');
let t: Tools;
let w: ExecWorld;

// Admission (first test) also runs in the local test; the dispatcher only rises in tests that need Docker.
before(async () => {
  t = Tools.open();
  w = await execWorld(t, 'sec04');
}, { timeout: 120_000 });
after(async () => { await t.close(); });

const runCount = async (): Promise<number> => Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM fundacao.runs WHERE tenant_id = $1', [w.tenant])).rows[0]!.n);

test('F1-SEC-04 admission does not accept any output host (loopback, private networks, metadata, IPv6, name, redirect): 422 and no run is born', { timeout: 120_000 }, async () => {
  const definition = await w.fn('sem-saida', 'def main(p, s):\n    return {}\n');
  const before = await runCount();
  const hosts = ['127.0.0.1', 'localhost', '10.0.0.5', '172.16.0.9', '192.168.1.10', '169.254.169.254', '[::1]', '[fd00::1]', 'metadata.google.internal', 'api.exemplo.invalid', 'rebind.exemplo.invalid', '*'];
  for (const host of hosts) {
    const reply = await t.api.post('/v1/runs', {
      token: w.token, headers: { 'idempotency-key': `f1-egress-${randomBytes(4).toString('hex')}` },
      body: { definition, runtime: w.engine.runtime, inputs: [], parameters: {}, budget: { cpuMillis: 1000, memoryBytes: 67_108_864, timeoutSeconds: 10, inputBytes: 65_536, outputBytes: 0, egressHosts: [host], maxCalls: 0 } },
    });
    assertProblem(reply, 422, 'capability_unsupported');
  }
  assert.equal(await runCount(), before, 'No run was born');
  // Calls to tools (maxCalls) beyond the limit are also not accepted in F1.
  const calls = await t.api.post('/v1/runs', {
    token: w.token, headers: { 'idempotency-key': `f1-egress-${randomBytes(4).toString('hex')}` },
    body: { definition, runtime: w.engine.runtime, inputs: [], parameters: {}, budget: { cpuMillis: 1000, memoryBytes: 67_108_864, timeoutSeconds: 10, inputBytes: 65_536, outputBytes: 0, egressHosts: [], maxCalls: 50 } },
  });
  assert.ok([400, 422, 429].includes(calls.status), calls.raw);
  assert.equal(await runCount(), before);
});

test('F1-SEC-04 sandbox does not reach an instrumented destination (zero connections and zero bytes) or Compose neighbors', { skip, timeout: 240_000 }, async () => {
  const ex = await startExecution(t);
  // The test container listens on the internal Compose networks. Any connection or bytes from the sandbox would show up here.
  const seen = { connections: 0, bytes: 0 };
  const server = net.createServer(socket => {
    seen.connections += 1;
    socket.on('data', chunk => { seen.bytes += chunk.length; });
    socket.on('error', () => {});
  });
  await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const addresses = Object.values(networkInterfaces()).flat().filter(item => item && !item.internal && item.family === 'IPv4').map(item => item!.address);
  try {
    assert.ok(addresses.length > 0, 'the test container has address in the Compose networks (positive control of the canary)');
    // Positive control: the canary receives connections from those who have route (this process itself).
    await new Promise<void>((resolve, reject) => { const probe = net.connect(port, addresses[0]!, () => { probe.end('ok'); resolve(); }); probe.on('error', reject); });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(seen.connections, 1, 'Canary works');
    const baseline = { ...seen };
    const targets = [...addresses, '127.0.0.1', '169.254.169.254', '10.0.0.1', '172.16.0.1', '192.168.0.1'];
    const source = [
      'import socket',
      'def tenta(host, porta):',
      '    try:',
      '        s = socket.create_connection((host, porta), timeout=3)',
      '        s.sendall(b"SENT-F1-PAYLOAD")',
      '        s.close()',
      '        return "ALCANCOU"',
      '    except BaseException:',
      '        return "negado"',
      'def main(parameters, secrets):',
      '    porta = int(parameters["porta"])',
      '    return {alvo: tenta(alvo, porta) for alvo in parameters["alvos"].split(",")}',
      '',
    ].join('\n');
    const definition = await w.fn('canario', source);
    const runId = await w.submit(definition, { parameters: { porta: { type: 'integer', value: String(port) }, alvos: { type: 'string', value: targets.join(',') } }, budget: { timeoutSeconds: 120 } });
    const done = await w.finished(runId);
    assert.equal(done.state, 'succeeded', JSON.stringify(done.failure));
    const out = ex.results.get(done.attempts[0]!.attempt_id)!.value as Record<string, string>;
    for (const target of targets) assert.equal(out[target], 'negado', `${target}: Sandbox cannot reach`);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(seen, baseline, 'zero connections and zero bytes of payload have reached destination');
  } finally {
    server.close();
    await ex.stop();
  }
});

test('F1-SEC-04 the internal network of the installation has no route to the internet (TCP connection to an IP, not only DNS)', { skip, timeout: 60_000 }, async () => {
  for (const [host, port] of [['1.1.1.1', 443], ['8.8.8.8', 53], ['169.254.169.254', 80]] as const) {
    const reached = await new Promise<boolean>(resolve => {
      const socket = net.connect({ host, port, timeout: 4000 }, () => { socket.destroy(); resolve(true); });
      socket.on('timeout', () => { socket.destroy(); resolve(false); });
      socket.on('error', () => resolve(false));
    });
    assert.equal(reached, false, `${host}:${port}`);
  }
});
