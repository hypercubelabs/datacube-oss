import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AddressInfo, Socket } from 'node:net';
import { A, buildWorld } from '../../../../platform/runs/test/pg/world.ts';

// DAT-151: Dispatcher receives SIGTERM (the `docker compose stop` stop, used by backup) and needs to leave with 0 in a few seconds.
// Runs the real main.ts (as child process, on Linux; on Windows Node does not deliver SIGTERM and the test is jumped), against a disposable PostgreSQL and a fake
// Docker that knows the life cycle of a reserved executable (create, attack, start, inspect, remove). Requires DATACUBE_TEST_PG_ADMIN_URL, like the other pg tests.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function fakeDocker(options: { removeNeverAnswers?: boolean } = {}) {
  const seen: string[] = [];
  const containers = new Set<string>();
  let next = 0;
  const server = http.createServer((request, response) => {
    const url = request.url ?? '';
    seen.push(`${request.method} ${url.split('?')[0]}`);
    const json = (status: number, body: unknown): void => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    if (url === '/_ping') { response.end('OK'); return; }
    if (request.method === 'GET' && url.startsWith('/containers/json')) { json(200, [...containers].map(Id => ({ Id, Labels: {} }))); return; }
    if (request.method === 'POST' && url.startsWith('/containers/create')) {
      request.resume();
      const id = (++next).toString(16).padStart(64, 'b');
      containers.add(id);
      json(201, { Id: id });
      return;
    }
    const match = /^\/containers\/([a-f0-9]+)\/(start|json)/.exec(url) ?? /^\/containers\/([a-f0-9]+)(?:\?|$)/.exec(url);
    if (request.method === 'POST' && match?.[2] === 'start') { response.writeHead(204); response.end(); return; }
    if (request.method === 'GET' && match?.[2] === 'json') { json(200, { State: { Running: true, OOMKilled: false, ExitCode: 0, Error: '' } }); return; }
    if (request.method === 'DELETE') {
      if (options.removeNeverAnswers) return; // Slow Docker: removal never responds
      containers.delete(match?.[1] ?? '');
      response.writeHead(204); response.end();
      return;
    }
    json(404, { message: 'x' });
  });
  server.on('upgrade', (request, socket: Socket) => {
    seen.push(`UPGRADE ${request.url?.split('?')[0]}`);
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    socket.on('data', data => {
      // The preparation sends `<tamanho>\n{json}`: responds that the executor is ready, with what was requested.
      const text = data.toString('utf8');
      const start = text.indexOf('{');
      if (start < 0) return;
      const prepare = JSON.parse(text.slice(start)).prepare;
      const payload = Buffer.from('DATACUBE_READY ' + JSON.stringify({ v: 1, stage: 'executor_initialized', memoryBytes: prepare.memoryBytes, threads: prepare.threads }) + '\n');
      const header = Buffer.alloc(8);
      header[0] = 2;
      header.writeUInt32BE(payload.length, 4);
      socket.write(Buffer.concat([header, payload]));
    });
    socket.on('error', () => {});
  });
  return { server, seen, async listen(): Promise<number> { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); return (server.address() as AddressInfo).port; } };
}

async function scenario(options: { removeNeverAnswers?: boolean; shutdownMs?: string }) {
  const world = await buildWorld();
  const docker = fakeDocker(options.removeNeverAnswers ? { removeNeverAnswers: true } : {});
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const port = await docker.listen();
    await world.testDb.admin.query("ALTER ROLE datacube_app PASSWORD 'app'");
    // Active machine reserve: Tenant A pool asks for an executable always on.
    await world.testDb.admin.query('UPDATE fundacao.compute_pools SET min_processes=1 WHERE tenant_id=$1', [A]);
    const appUrl = new URL(world.testDb.adminUrl);
    appUrl.username = 'datacube_app';
    appUrl.password = 'app';
    const inherited = { ...process.env };
    delete inherited.NODE_TEST_CONTEXT; // If the son behaves as a runner subtest and disappear with the exit
    child = spawn(process.execPath, ['workers/dispatcher/src/main.ts'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...inherited, DATACUBE_DATABASE_URL: appUrl.toString(), DATACUBE_SYSTEM_DATABASE_URL: world.testDb.systemUrl, DATACUBE_DOCKER_PROXY: `tcp:127.0.0.1:${port}`,
        DATACUBE_POLL_MS: '200', DATACUBE_PROCESS_TICK_MS: '200', DATACUBE_COMPUTE_IDLE_SECONDS: '300', ...(options.shutdownMs ? { DATACUBE_SHUTDOWN_MS: options.shutdownMs } : {}) },
    });
    let output = '';
    child.stdout!.on('data', d => { output += d; });
    child.stderr!.on('data', d => { output += d; });
    const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => child!.on('exit', (code, signal) => resolve({ code, signal })));
    // Ready = the reserved executable has risen (create, attach and start) and remains on.
    for (let i = 0; i < 480 && !(docker.seen.some(u => u.startsWith('POST') && u.endsWith('/start')) && child.exitCode === null); i++) await wait(250);
    await wait(1500);
    assert.equal(child.exitCode, null, 'o dispatcher não subiu:\n' + output);
    assert.ok(docker.seen.some(u => u.endsWith('/start')), 'a reserva de máquina não subiu:\n' + output + docker.seen.join('\n'));
    const started = Date.now();
    child.kill('SIGTERM');
    const result = await Promise.race([exited, wait(30_000).then(() => null)]);
    return { result, took: Date.now() - started, output, seen: docker.seen };
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    docker.server.closeAllConnections();
    docker.server.close();
    await world.close();
  }
}

test('SIGTERM at rest and with active machine reserve: exits with 0 in less than 10 seconds and removes the executable', { skip: process.platform === 'win32' }, async () => {
  const { result, took, output, seen } = await scenario({});
  assert.deepEqual(result, { code: 0, signal: null }, output);
  assert.ok(took < 10_000, `levou ${took} ms\n${output}`);
  assert.ok(seen.some(u => u.startsWith('DELETE')), 'the reserved executable needs to be removed at closing');
  assert.match(output, /"type":"shutdown"/);
});

test('Docker that does not respond to removal: the inner limit closes the process (0, without doubt) before SIGKILL', { skip: process.platform === 'win32' }, async () => {
  const { result, took, output } = await scenario({ removeNeverAnswers: true, shutdownMs: '4000' });
  assert.deepEqual(result, { code: 0, signal: null }, output);
  assert.ok(took >= 3500 && took < 9000, `levou ${took} ms\n${output}`);
  assert.match(output, /prazo estourado/);
});
