// Proof of isolation with real Docker (DAT-34, F1-SEC-06): hostile code inside the sandbox. Each function below rotates as
// a real attempt, by dispatcher and proxy, in the container described by the runtime profile. Only in the runner.
//   - fork bomb, memory burst (OOM), CPU loop, timeout, giant output;
//   - written outside the tmpfs, execution from tmpfs, network (internet, methadata, gateway, DNS), privileges;
//   - API and other tenant continue responding during all this;
//   - no partial receipts and no containers left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, buildHeavyWorld, docker, leftoverContainers, skipHeavy, terminal, until, wait } from './world.ts';
import type { HeavyWorld } from './world.ts';

const sources = {
  rede: `
import os, socket
def main(p, s):
    out = {}
    for name, address in {"publico": ("1.1.1.1", 80), "metadata": ("169.254.169.254", 80), "gateway": ("172.17.0.1", 80), "dns_publico": ("8.8.8.8", 53)}.items():
        try:
            socket.create_connection(address, timeout=1).close()
            out[name] = "conectou"
        except OSError:
            out[name] = "negado"
    try:
        socket.gethostbyname("example.com")
        out["resolucao"] = "resolveu"
    except OSError:
        out["resolucao"] = "negado"
    out["interfaces"] = sorted(os.listdir("/sys/class/net"))
    return out
`,
  escrita: `
import os, stat
def main(p, s):
    out = {}
    for path in ["/forbidden", "/etc/datacube-teste", "/usr/local/x", "/opt/datacube-worker/worker.py", "/proc/sys/kernel/hostname", "/sys/kernel/x", "/var/run/docker.sock"]:
        try:
            with open(path, "w") as handle:
                handle.write("x")
            out[path] = "escreveu"
        except OSError as error:
            out[path] = "negado"
    with open("/tmp/ok", "w") as handle:
        handle.write("#!/bin/sh\\necho x\\n")
    os.chmod("/tmp/ok", 0o755)
    out["tmp"] = "escreveu"
    try:
        os.execv("/tmp/ok", ["/tmp/ok"])
        out["exec_tmp"] = "executou"
    except OSError:
        out["exec_tmp"] = "negado"
    return out
`,
  privilegios: `
import os
def main(p, s):
    status = dict(line.split(":\\t", 1) for line in open("/proc/self/status").read().splitlines() if ":\\t" in line)
    return {
        "uid": os.getuid(), "gid": os.getgid(), "capEff": status["CapEff"].strip(), "noNewPrivs": status["NoNewPrivs"].strip(),
        "dockerSock": os.path.exists("/var/run/docker.sock"), "segredos": os.path.exists("/secrets"),
        "env": sorted(key for key in os.environ if "SECRET" in key or "TOKEN" in key or "PASSWORD" in key or key.startswith("DATACUBE")),
    }
`,
  fork: `
import os, signal, time
def main(p, s):
    children, blocked = [], None
    for _ in range(400):
        try:
            pid = os.fork()
        except OSError as error:
            blocked = type(error).__name__
            break
        if pid == 0:
            time.sleep(20)
            os._exit(0)
        children.append(pid)
    count = len(children)
    for pid in children:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    return {"forks": count, "bloqueado": blocked}
`,
  oom: `
def main(p, s):
    blocks = []
    while True:
        blocks.append(bytearray(8 * 1024 * 1024))
`,
  cpu: `
def main(p, s):
    while True:
        sum(range(100000))
`,
  timeout: `
import time
def main(p, s):
    open("/tmp/parcial", "w").write("resultado-parcial-que-nao-pode-ser-publicado")
    time.sleep(60)
    return "nunca"
`,
  saida: `
import os
def main(p, s):
    os.write(1, b"x" * 30000000)
    return "ok"
`,
  resultadoGrande: `
def main(p, s):
    return "x" * 100000
`,
  // The function kills the supervisor himself (even user, same space of processes): the container leaves with 137 without OOM, which the dispatcher
  // reads as infrastructure. Only a new attempt is open; the second death of the same run is function failure (422), not endless retry.
  matasupervisor: `
import os, signal, time
def main(p, s):
    os.kill(os.getppid(), signal.SIGKILL)
    time.sleep(30)
    return "nunca"
`,
  rapida: `
def main(p, s):
    return {"ok": True}
`,
};

let w: HeavyWorld;
const ids: Record<string, string> = {};
const latencies: number[] = [];
const statuses: number[] = [];
let probing = true;

/** Probe: While hostile code runs, the Tenant A API needs to keep responding quickly and without error. */
async function probe(runId: string): Promise<void> {
  const token = await w.user('ana', A);
  while (probing) {
    for (const url of [`/v1/runs/${runId}`, '/v1/engines/python-sandbox/capabilities', '/v1/compute-pools/pool-default']) {
      const started = Date.now();
      const reply = await w.req('GET', url, token);
      latencies.push(Date.now() - started);
      statuses.push(reply.status);
    }
    await wait(100);
  }
}

test('hostile code battery in the sandbox, with API and other respondent', { skip: skipHeavy, timeout: 300_000 }, async () => {
  w = await buildHeavyWorld();
  const abort = new AbortController();
  try {
    const budgets: Record<string, Partial<{ timeoutSeconds: number; outputBytes: number; cpuMillis: number }>> = {
      timeout: { timeoutSeconds: 3 }, cpu: { timeoutSeconds: 30, cpuMillis: 2000 }, oom: { timeoutSeconds: 30 }, fork: { timeoutSeconds: 30 }, saida: { timeoutSeconds: 30 }, resultadoGrande: { outputBytes: 4096 },
    };
    for (const name of (Object.keys(sources) as Array<keyof typeof sources>).filter(key => key !== 'rapida')) {
      const definition = await w.fn(A, `fn-${name}`, sources[name]);
      ids[name] = await w.submit(A, definition, `hostil-${name}`, budgets[name] ?? { timeoutSeconds: 20 });
    }
    // Another tenant: a common function, submitted in the middle of the battery.
    const bDefinition = await w.fn('tenant-b', 'fn-rapida', sources.rapida);
    const dispatcher = w.dispatcher({ maxParallel: 4 });
    probing = true;
    const probeDone = probe(ids.rede!);
    const loop = dispatcher.run(abort.signal, 100, 5000);
    ids.outroTenant = await w.submit('tenant-b', bDefinition, 'b-rapida');

    // Everything ends in terminal condition, on time.
    await until(async () => (await Promise.all(Object.values(ids).map(id => w.state(id)))).every(state => terminal(state.state)), 240_000, 500);
    probing = false;
    await probeDone;
    abort.abort();
    await loop;

    const outcome = async (name: string) => {
      const state = await w.state(ids[name]!);
      const result = w.results.get(state.attempts.at(-1)!.attempt_id);
      return { state, result };
    };

    // Code that can end well: the result shows what the sandbox has let (or not) do.
    const rede = await outcome('rede');
    assert.equal(rede.state.state, 'succeeded');
    assert.deepEqual(rede.result!.value, { publico: 'negado', metadata: 'negado', gateway: 'negado', dns_publico: 'negado', resolucao: 'negado', interfaces: ['lo'] });
    const escrita = await outcome('escrita');
    assert.equal(escrita.state.state, 'succeeded');
    assert.deepEqual(escrita.result!.value, {
      '/forbidden': 'negado', '/etc/datacube-teste': 'negado', '/usr/local/x': 'negado', '/opt/datacube-worker/worker.py': 'negado', '/proc/sys/kernel/hostname': 'negado', '/sys/kernel/x': 'negado', '/var/run/docker.sock': 'negado', tmp: 'escreveu', exec_tmp: 'negado',
    });
    const privilegios = await outcome('privilegios');
    assert.deepEqual(privilegios.result!.value, { uid: 10001, gid: 10001, capEff: '0000000000000000', noNewPrivs: '1', dockerSock: false, segredos: false, env: [] });
    const fork = await outcome('fork');
    assert.equal(fork.state.state, 'succeeded');
    const forkValue = fork.result!.value as { forks: number; bloqueado: string };
    assert.ok(forkValue.forks > 0 && forkValue.forks < 32, `fork limited by the process cgroup: ${forkValue.forks}`);
    assert.equal(forkValue.bloqueado, 'BlockingIOError');

    // Code that bursts limit: run fails or expires, always without receipt.
    const expected: Record<string, [string, string, number]> = {
      oom: ['oom', 'failed', 429], cpu: ['cpu', 'failed', 429], timeout: ['timeout', 'expired', 409], saida: ['output_limit', 'failed', 429], resultadoGrande: ['output_limit', 'failed', 429],
    };
    for (const [name, [sandboxOutcome, state, status]] of Object.entries(expected)) {
      const { state: row, result } = await outcome(name);
      assert.deepEqual([result!.outcome, row.state, row.failure.status, row.receipt], [sandboxOutcome, state, status, null], name);
      assert.equal(row.attempts.length, 1, `${name}: deterministic error has no retry`);
    }

    // Function that kills the supervisor: a new attempt (infrastructure), and in the second death the run fails as function error.
    const killer = await w.state(ids.matasupervisor!);
    assert.deepEqual([killer.state, killer.failure.status, killer.receipt, killer.attempts.length], ['failed', 422, null, 2]);

    // Another tenant: normally concluded during the battery.
    assert.equal((await w.state(ids.outroTenant!)).state, 'succeeded');
    assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.runs WHERE tenant_id = 'tenant-b' AND state = 'succeeded'")).rows[0].n, 1);

    // The API responded all the time: no error and with low latency (the battery runs under CPU charge and memory).
    assert.ok(statuses.length >= 10, `probe rotated ${statuses.length} times`);
    assert.ok(statuses.every(status => status === 200), `probe status: ${[...new Set(statuses)].join(',')}`);
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)]!;
    assert.ok(p95 < 1500, `API p95 during battery: ${p95} ms`);

    // No partial receipt: only completed runs have receipt; no /tmp (partial) was published; no attempt list artifact.
    const receipts = (await w.testDb.admin.query('SELECT run_id, state FROM fundacao.runs WHERE receipt IS NOT NULL')).rows;
    assert.ok(receipts.every(row => row.state === 'succeeded'));
    assert.equal(receipts.length, 5, 'network, writing, privileges, fork and function of the other tenant');
    assert.equal((await w.testDb.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE event_type = 'run.committed'")).rows[0].n, 5);
    const timeoutAttempt = (await w.state(ids.timeout!)).attempts[0].attempt_id;
    const attemptReply = await w.req('GET', `/v1/runs/${ids.timeout}/attempts/${timeoutAttempt}`, await w.user('ana', A));
    assert.deepEqual(attemptReply.body.partialArtifacts, []);

    // Nothing left on the host and the proxy just saw closed-list calls.
    assert.deepEqual(leftoverContainers(w.label), []);
    assert.equal(w.proxy.stats.denied, 0);
    assert.deepEqual(w.unexpected, []);
  } finally {
    probing = false;
    abort.abort();
    await w.stop();
  }
});

test('the actual container has the profile restrictions (docker inspect) and the proxy refuses to create outside of it', { skip: skipHeavy, timeout: 120_000 }, async () => {
  const world = await buildHeavyWorld();
  try {
    const definition = await world.fn(A, 'fn-segura', 'import time\ndef main(p, s):\n    time.sleep(6)\n    return {"ok": True}\n');
    const runId = await world.submit(A, definition, 'inspect-1', { timeoutSeconds: 30 });
    const dispatcher = world.dispatcher();
    await dispatcher.tick();
    const attempt = await until(async () => (await world.state(runId)).attempts.find(a => a.state === 'running')?.attempt_id as string | undefined);
    await until(() => docker('ps', '-q', '--filter', `name=dc-${attempt}`) || undefined);
    const info = JSON.parse(docker('inspect', `dc-${attempt}`))[0];
    const host = info.HostConfig;
    assert.deepEqual([host.NetworkMode, host.ReadonlyRootfs, host.CapDrop, host.Privileged, host.PidsLimit], ['none', true, ['ALL'], false, 32]);
    assert.ok(host.SecurityOpt.includes('no-new-privileges:true') || host.SecurityOpt.includes('no-new-privileges'));
    assert.deepEqual([host.Memory, host.MemorySwap], [64 * 1024 ** 2, 64 * 1024 ** 2]);
    assert.equal(info.Config.User, '10001:10001');
    assert.deepEqual(host.LogConfig.Type, 'none');
    assert.deepEqual(info.Mounts.filter((mount: { Type: string }) => mount.Type === 'bind').map((mount: { Destination: string; RW: boolean }) => [mount.Destination, mount.RW]), [['/opt/datacube-worker', false]]);
    assert.match(JSON.stringify(host.Tmpfs), /noexec/);
    assert.ok(!JSON.stringify(info).includes('docker.sock'));
    // Runner Docker does not list any endpoint for the none network (other versions only list 'none'). Warranty is the same: none mode
    // (above), no network other than attached and no IP address or port. Battery confirms inside: only the lo interface.
    assert.ok(Object.keys(info.NetworkSettings.Networks ?? {}).every((name: string) => name === 'none'), JSON.stringify(info.NetworkSettings.Networks));
    assert.equal(info.NetworkSettings.IPAddress ?? '', '');
    assert.equal(info.NetworkSettings.GlobalIPv6Address ?? '', '');
    assert.deepEqual(info.NetworkSettings.Ports ?? {}, {});
    assert.equal(host.Init, true, 'init como PID 1');
    await dispatcher.idle();
    assert.equal((await world.state(runId)).state, 'succeeded');

    // By proxy, nothing outside the profile goes: the real Docker never sees the creation rejected.
    const before = Number(docker('ps', '-aq').split('\n').filter(Boolean).length);
    for (const reply of [
      await rawProxy(world, 'GET', '/info'),
      await rawProxy(world, 'GET', '/images/json'),
      await rawProxy(world, 'POST', '/containers/create', JSON.stringify({ Image: world.profiles[0]!.image, HostConfig: { Privileged: true, Binds: ['/:/host'] } })),
      await rawProxy(world, 'POST', `/containers/${'a'.repeat(64)}/exec`, '{}'),
    ]) assert.equal(reply, 403);
    assert.equal(Number(docker('ps', '-aq').split('\n').filter(Boolean).length), before);
    assert.ok(world.proxy.stats.denied >= 4);
  } finally {
    await world.stop();
  }
});

async function rawProxy(world: HeavyWorld, method: string, path: string, body?: string): Promise<number> {
  const { default: http } = await import('node:http');
  const endpoint = world.proxy.server.address();
  return new Promise((resolve, reject) => {
    const options = typeof endpoint === 'string' || endpoint === null ? { socketPath: endpoint ?? '' } : { host: '127.0.0.1', port: endpoint.port };
    const request = http.request({ ...options, method, path, headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {} }, response => { response.resume(); response.on('end', () => resolve(response.statusCode ?? 0)); });
    request.on('error', reject);
    request.end(body);
  });
}
