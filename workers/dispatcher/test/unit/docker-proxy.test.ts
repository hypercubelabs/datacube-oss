// Docker's proxy against a fake Docker: what goes by, which is refused without getting to Docker, and the full flow (create,
// attach with upgrade, start, wait, inspect, delete) by the real customer.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createDockerClient } from '../../src/docker-client.ts';
import { buildCreateBody } from '../../src/docker-policy.ts';
import { createDockerProxy } from '../../src/docker-proxy.ts';
import { frameJob } from '../../src/sandbox.ts';
import type { DockerProxy, Endpoint } from '../../src/docker-proxy.ts';
import { loadProfiles } from '../../src/profiles.ts';
import { startFakeDocker } from '../fake-docker.ts';
import type { FakeDocker } from '../fake-docker.ts';

const profile = loadProfiles(fileURLToPath(new URL('../../../../', import.meta.url)), { libs: 'trust' }).find(candidate => candidate.engineId === 'python-sandbox');
let docker: FakeDocker;
let proxy: DockerProxy;
let endpoint: Endpoint & { host: string; port: number };
const denials: string[] = [];

before(async () => {
  docker = await startFakeDocker(job => ({ stdout: `${JSON.stringify({ v: 1, ok: true, result: { eco: job?.source } })}\n`, exitCode: 0 }));
  proxy = createDockerProxy({ upstream: docker.endpoint, profiles: [profile!], onEvent: event => { if (event.type === 'denied') denials.push(event.reason); } });
  endpoint = (await proxy.listen({ host: '127.0.0.1', port: 0 })) as typeof endpoint;
});
after(async () => {
  await proxy.close();
  await docker.close();
});

const body = (attempt = 'att-1') => buildCreateBody(profile!, { memoryBytes: 128 * 1024 * 1024, worker: 'worker-1' }, attempt);
function raw(method: string, path: string, payload?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: endpoint.host, port: endpoint.port, method, path, headers: payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {} }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end(payload);
  });
}
const seenByDocker = (predicate: (r: { method: string; url: string }) => boolean) => docker.requests.filter(predicate).length;

test('full flow through proxy: create, attach, start, default input, wait, inspect and removal', async () => {
  const client = createDockerClient(endpoint);
  await client.ping();
  const containerId = await client.create(body(), 'dc-att-1');
  const stream = await client.attach(containerId);
  const out: string[] = [];
  stream.onData((kind, chunk) => { if (kind === 'stdout') out.push(chunk.toString()); });
  await client.start(containerId);
  stream.send(frameJob(JSON.stringify({ v: 1, source: 'olá' })));
  assert.equal(await client.wait(containerId), 0);
  await stream.closed;
  assert.deepEqual(JSON.parse(out.join('')), { v: 1, ok: true, result: { eco: 'olá' } });
  const state = await client.inspect(containerId);
  assert.deepEqual([state.OOMKilled, state.ExitCode, state.Running], [false, 0, false]);
  assert.deepEqual(await client.listManaged('worker-1'), [containerId]);
  await client.remove(containerId);
  assert.deepEqual(await client.listManaged('worker-1'), []);
  assert.equal(docker.containers.get(containerId)!.name, 'dc-att-1');
});

test('Create out of profile is refused with 403 and Docker never gets it', async () => {
  const before = seenByDocker(r => r.url.includes('/containers/create'));
  const bad = body('att-bad') as any;
  for (const mutate of [
    (b: any) => { b.HostConfig.Privileged = true; },
    (b: any) => { b.HostConfig.Binds.push('/var/run/docker.sock:/var/run/docker.sock'); },
    (b: any) => { b.HostConfig.NetworkMode = 'host'; },
    (b: any) => { b.Image = 'alpine'; },
    (b: any) => { b.User = 'root'; },
    (b: any) => { b.HostConfig.CapAdd = ['ALL']; },
  ]) {
    const copy = JSON.parse(JSON.stringify(bad));
    mutate(copy);
    const response = await raw('POST', '/containers/create?name=dc-att-bad', JSON.stringify(copy));
    assert.equal(response.status, 403, response.text);
    assert.match(JSON.parse(response.text).message, /^(body_differs:|image_not_allowed)/);
    assert.ok(!response.text.includes('docker.sock'), 'the refusal does not echo the content received');
  }
  assert.equal((await raw('POST', '/containers/create', '{não é json')).status, 400);
  assert.equal((await raw('POST', '/containers/create', JSON.stringify({ padding: 'x'.repeat(40_000) }))).status, 413);
  assert.equal((await raw('POST', '/containers/create?name=host', JSON.stringify(body()))).status, 403);
  assert.equal(seenByDocker(r => r.url.includes('/containers/create')), before, 'No refused creation has reached Docker');
});

test('The proxy forwards the validated and reserialized request body', async () => {
  const valid = body('att-reser');
  // Same content with spaces and line breaks in the middle: Docker receives the validated JSON canonical form.
  const spaced = JSON.stringify(valid, null, 4);
  const before = docker.rawCreateBodies.length;
  const response = await raw('POST', '/containers/create?name=dc-att-reser', spaced);
  assert.equal(response.status, 201, response.text);
  assert.equal(docker.rawCreateBodies.length, before + 1);
  assert.equal(docker.rawCreateBodies.at(-1), JSON.stringify(JSON.parse(spaced)));
  assert.notEqual(docker.rawCreateBodies.at(-1), spaced);
  // Repeated key: the last one is worth in the parser; the form forwarded has only one occurrence of each key.
  const dup = JSON.stringify(valid).replace('{', '{"Image":"python:evil",');
  const second = await raw('POST', '/containers/create?name=dc-att-dup', dup);
  assert.equal(second.status, 201, second.text);
  assert.equal((docker.rawCreateBodies.at(-1)!.match(/"Image"/g) ?? []).length, 1);
  assert.ok(!docker.rawCreateBodies.at(-1)!.includes('python:evil'));
});

test('calls off the list are 403 without playing Docker (info, images, exec, network, volumes, logs, archive, build)', async () => {
  const id = 'b'.repeat(64);
  const before = docker.requests.length;
  const calls: Array<[string, string]> = [
    ['GET', '/info'], ['GET', '/version'], ['GET', '/images/json'], ['POST', '/images/create?fromImage=alpine'], ['POST', '/build'], ['GET', '/containers/json?all=1'],
    ['POST', `/containers/${id}/exec`], ['GET', `/containers/${id}/logs?stdout=1`], ['GET', `/containers/${id}/archive?path=/`], ['POST', `/containers/${id}/stop`],
    ['POST', '/networks/create'], ['POST', '/volumes/create'], ['POST', '/exec/x/start'], ['GET', '/events'], ['GET', '/system/df'], ['GET', '/swarm'],
    ['POST', `/containers/${id}/../${id}/start`], ['POST', `/containers/%61bc/start`],
  ];
  for (const [method, path] of calls) assert.equal((await raw(method, path, method === 'POST' ? '{}' : undefined)).status, 403, `${method} ${path}`);
  assert.equal(docker.requests.length, before, 'None of this has reached Docker.');
  assert.ok(denials.includes('call_not_allowed'));
});

test('only acts in dispatcher container: what does not have the label is refused, what has is accepted after a reboot of the proxy', async () => {
  const foreignId = 'c'.repeat(64);
  docker.containers.set(foreignId, { id: foreignId, body: { Labels: { app: 'banco-de-dados' } }, name: 'postgres', stdin: Buffer.alloc(0), state: { Running: true, OOMKilled: false, ExitCode: 0, Error: '' }, removed: false });
  for (const [method, path] of [['GET', `/containers/${foreignId}/json`], ['POST', `/containers/${foreignId}/kill`], ['DELETE', `/containers/${foreignId}?force=1&v=1`], ['POST', `/containers/${foreignId}/start`], ['POST', `/containers/${foreignId}/wait`]] as const) {
    const response = await raw(method, path);
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.equal(JSON.parse(response.text).message, 'container_not_managed');
  }
  assert.equal(docker.containers.get(foreignId)!.removed, false, 'the other container remains intact');
  assert.equal(docker.containers.get(foreignId)!.state.Running, true);
  // Container created before the proxy rises, but with the label of the dispatcher: recognized by the label.
  const managedId = 'd'.repeat(64);
  docker.containers.set(managedId, { id: managedId, body: body('att-reinicio'), name: 'dc-att-reinicio', stdin: Buffer.alloc(0), state: { Running: false, OOMKilled: false, ExitCode: 0, Error: '' }, removed: false });
  assert.equal((await raw('GET', `/containers/${managedId}/json`)).status, 200);
  assert.equal((await raw('DELETE', `/containers/${managedId}?force=1&v=1`)).status, 204);
  // Not existing: also refused (proxy does not reveal if it exists).
  assert.equal((await raw('GET', `/containers/${'e'.repeat(64)}/json`)).status, 403);
});

function upgrade(path: string): Promise<{ status: number; open: boolean }> {
  return new Promise(resolve => {
    const socket = net.connect(endpoint.port, endpoint.host, () => socket.write(`POST ${path} HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n`));
    let text = '';
    socket.on('data', chunk => { text += chunk.toString('latin1'); if (text.includes('\r\n\r\n')) { socket.destroy(); resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]), open: text.startsWith('HTTP/1.1 101') }); } });
    socket.on('close', () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0), open: text.startsWith('HTTP/1.1 101') }));
    socket.on('error', () => resolve({ status: 0, open: false }));
  });
}

test('upgrade (attach) only for dispatcher container and only on the attach route', async () => {
  const foreignId = 'f'.repeat(64);
  docker.containers.set(foreignId, { id: foreignId, body: { Labels: {} }, name: 'alheio', stdin: Buffer.alloc(0), state: { Running: true, OOMKilled: false, ExitCode: 0, Error: '' }, removed: false });
  const before = docker.requests.length;
  assert.deepEqual(await upgrade(`/containers/${foreignId}/attach?stream=1&stdin=1&stdout=1&stderr=1`), { status: 403, open: false });
  assert.deepEqual(await upgrade(`/containers/${foreignId}/exec`), { status: 403, open: false });
  assert.deepEqual(await upgrade('/containers/create'), { status: 403, open: false });
  assert.deepEqual(await upgrade('/_ping'), { status: 403, open: false });
  // Request for unupgraded attach is refused: the raw flow only passes through the validated path.
  assert.equal((await raw('POST', `/containers/${'a'.repeat(64)}/attach?stream=1&stdin=1&stdout=1&stderr=1`)).status, 400);
  assert.equal(docker.requests.slice(before).filter(r => r.url.includes('attach')).length, 0);
});

test('proxy tells what allowed and denied', () => {
  assert.ok(proxy.stats.allowed > 0 && proxy.stats.denied > 10);
});

test('attach: small piece still in line does not hold who sends the run tables', async () => {
  // A Docker who accepts the attach and takes time to read: the net fills and the next piece is in the queue, below the limit where Node warns with 'drain'.
  let peer: net.Socket | undefined;
  const slow = http.createServer().on('upgrade', (_request, socket: net.Socket) => { peer = socket; socket.pause(); socket.on('error', () => {}); socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n'); });
  await new Promise<void>(resolve => { slow.listen(0, '127.0.0.1', resolve); });
  const stream = await createDockerClient({ host: '127.0.0.1', port: (slow.address() as net.AddressInfo).port }).attach('lento');
  let timer: NodeJS.Timeout | undefined;
  try {
    while (stream.backlog!() === 0) stream.send(Buffer.alloc(2_000));
    assert.ok(stream.backlog!() <= 2_000);
    const waiting = stream.drained!().then(() => 'voltou');
    peer!.resume();
    assert.equal(await Promise.race([waiting, new Promise<string>(resolve => { timer = setTimeout(() => resolve('preso'), 3_000); })]), 'voltou');
  } finally {
    clearTimeout(timer);
    stream.destroy();
    peer?.destroy();
    slow.close();
  }
});
