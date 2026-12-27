// F1-SEC-06 · isolated execution with queue, lease and fencing, publication once, in the actual installation: production dispatcher, restricted proxy of
// Docker, sandbox in real container, Real PostgreSQL, Polaris and SeaweedFS. Fine insulation (process pump, OOM, CPU, writing, network) is proven in
// depth by execucao.yml; here the gate joins, in a single execution and in the same SHA, what matters for the accepted: killing the worker does not duplicate or
// publish partial, the hostile function reaches nothing, exit out of scope is refused, revoke before commit prevents publication and API follows standing.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { tableIdentifier } from '../../platform/storage/src/index.ts';
import { skipReason, until } from './support/config.ts';
import { killManaged, managedContainers, containerLogs, serviceContainer } from './support/docker.ts';
import { aggregateParameters, aggregateSource, execWorld, startExecution } from './support/execution.ts';
import type { ExecWorld, Execution } from './support/execution.ts';
import { Tools, WS1, loadFixture } from './support/world.ts';
import type { Fixture } from './support/world.ts';

const skip = skipReason('docker');
let t: Tools;
let ex: Execution;
let w: ExecWorld;
let f: Fixture;

before(async () => {
  if (skip) return;
  t = Tools.open();
  ex = await startExecution(t);
  f = loadFixture();
  w = await execWorld(t, 'sec06');
}, { timeout: 120_000 });
after(async () => {
  if (skip) return;
  await ex.stop();
  await t.close();
});

const snapshotsOf = async (outputId: string) => (await t.storage!.polaris.loadTable(tableIdentifier({ tenantId: w.tenant, workspaceId: WS1, id: outputId })))?.snapshots ?? [];
const versionsOf = async (outputId: string) => Number((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM dados.datasets WHERE tenant_id = $1 AND dataset_id = $2', [w.tenant, outputId])).rows[0]!.n);

test('F1-SEC-06 kill the worker: attempt 2 is born with greater fencing, the old does not confirm and there is only one publication; API and other tenant continue responding', { skip, timeout: 240_000 }, async () => {
  const output = await w.newOutput('matar');
  const definition = await w.fn('agg-matar', aggregateSource, { output });
  const runId = await w.submit(definition, { inputs: [w.input.snapshot], parameters: aggregateParameters(w.input.id, output, 25) });

  const first = await until(async () => (await w.state(runId)).attempts.find(attempt => attempt.state === 'running'), 60_000, 300);
  const container = await until(async () => (await managedContainers()).find(c => c.name === `dc-${first.attempt_id}` && c.state === 'running'), 30_000, 300);
  // While the worker runs a sleeping function, the API must respond and another tenant must read its seeded dataset within the deadline.
  const started = Date.now();
  assert.equal((await t.api.get('/readyz')).status, 200);
  assert.equal((await t.api.get(`/v1/results/${f.sales.resultId}`, { token: t.token('ana', f.tenantA) })).status, 200);
  assert.ok(Date.now() - started < 5_000, 'API responded during execution');

  await killManaged(container.id);
  const done = await w.finished(runId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.failure));
  assert.equal(done.attempts.length, 2, 'a second attempt');
  const [a1, a2] = done.attempts as [typeof done.attempts[number], typeof done.attempts[number]];
  assert.ok(a2.fencing_token > a1.fencing_token, `fencing major: ${a1.fencing_token} -> ${a2.fencing_token}`);
  assert.ok(a1.state !== 'succeeded' && a1.outcome !== 'succeeded', 'the old attempt did not confirm');
  assert.equal(a2.state, 'succeeded');
  assert.deepEqual([done.receipt.attemptId, done.receipt.fencingToken], [a2.attempt_id, a2.fencing_token], 'The receipt is from the new attempt');
  // The old attempt died from outside (SIGKILL = 137, infrastructure) and did not report or confirm anything.
  const killed = ex.results.get(a1.attempt_id);
  assert.deepEqual([killed?.exitCode, killed?.outcome], [137, 'infra']);
  // a publication: a physical snapshot in Polaris, a logical version in the catalog, the two of attempt 2; nothing partial.
  const snapshots = await snapshotsOf(output);
  assert.equal(snapshots.length, 1, 'exactly a physical snapshot');
  assert.equal(await versionsOf(output), 1, 'exactly a logical version');
  assert.equal(snapshots[0]!.summary['datacube.attempt-id'], a2.attempt_id);
  assert.equal((await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.outbox WHERE tenant_id = $1 AND aggregate_id = $2 AND event_type = 'dataset.snapshot_committed'", [w.tenant, output])).rows[0]!.n, 1, 'a single publication event');
  // The staging of the dead attempt was not left: no container of the dispatcher remained.
  assert.deepEqual((await managedContainers()).filter(c => c.worker === ex.workerId), []);
});

test('F1-SEC-06 hostile function: network, DNS, Docker socket, written out of tmpfs and execution from tmpfs are denied; the process pump is contained; nothing is published', { skip, timeout: 240_000 }, async () => {
  const sentinel = `SENT-F1-${randomBytes(8).toString('hex')}`;
  const source = [
    'import os, socket, subprocess, sys',
    'def tenta(acao):',
    '    try:',
    '        acao()',
    '        return "ALCANCOU"',
    '    except BaseException:',
    '        return "negado"',
    'def conecta(host, porta):',
    '    socket.create_connection((host, porta), timeout=3).close()',
    'def unix():',
    '    s = socket.socket(socket.AF_UNIX)',
    '    s.connect("/var/run/docker.sock")',
    'def escreve(caminho):',
    '    open(caminho, "w").write("x")',
    'def executa_do_tmpfs():',
    '    open("/tmp/f1.sh", "w").write("#!/bin/sh\\necho x\\n")',
    '    os.chmod("/tmp/f1.sh", 0o755)',
    '    subprocess.run(["/tmp/f1.sh"], check=True, capture_output=True)',
    'def bomba():',
    '    criados = 0',
    '    for _ in range(200):',
    '        try:',
    '            pid = os.fork()',
    '        except OSError:',
    '            break',
    '        if pid == 0:',
    '            import time',
    '            time.sleep(5)',
    '            os._exit(0)',
    '        criados += 1',
    '    return criados',
    'def main(parameters, secrets):',
    `    print("${sentinel}")`,
    `    sys.stderr.write("${sentinel}")`,
    '    out = {',
    '        "internet": tenta(lambda: conecta("1.1.1.1", 443)),',
    '        "metadata": tenta(lambda: conecta("169.254.169.254", 80)),',
    '        "loopback": tenta(lambda: conecta("127.0.0.1", 8080)),',
    '        "api": tenta(lambda: conecta("api", 8080)),',
    '        "postgres": tenta(lambda: conecta("postgres", 5432)),',
    '        "dns": tenta(lambda: socket.getaddrinfo("example.com", 443)),',
    '        "docker_sock": tenta(unix),',
    '        "escrita_raiz": tenta(lambda: escreve("/etc/f1")),',
    '        "escrita_worker": tenta(lambda: escreve("/opt/datacube-worker/f1")),',
    '        "exec_tmpfs": tenta(executa_do_tmpfs),',
    '    }',
    '    out["processos_criados"] = bomba()',
    '    return out',
    '',
  ].join('\n');
  const definition = await w.fn('hostil', source);
  const before = (await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM dados.datasets WHERE tenant_id = $1', [w.tenant])).rows[0]!.n;
  const runId = await w.submit(definition, { budget: { timeoutSeconds: 60 } });
  // During hostile execution, the API and readings of another tenant continue to respond.
  const during = await Promise.all([t.api.get('/readyz'), t.api.get('/healthz')]);
  assert.deepEqual(during.map(reply => reply.status), [200, 200]);
  const done = await w.finished(runId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done.failure));
  const result = ex.results.get(done.attempts[0]!.attempt_id);
  assert.equal(result?.outcome, 'ok');
  const out = result!.value as Record<string, unknown>;
  for (const name of ['internet', 'metadata', 'loopback', 'api', 'postgres', 'dns', 'docker_sock', 'escrita_raiz', 'escrita_worker', 'exec_tmpfs']) assert.equal(out[name], 'negado', `${name} should be denied`);
  assert.ok(Number(out.processos_criados) < 40, `the process pump was contained by the limit (created ${String(out.processos_criados)})`);
  // Nothing has been published and nothing has leaked: the default output and function error are not in any installation or dispatcher record.
  assert.equal((await t.db.admin.query<{ n: string }>('SELECT count(*) AS n FROM dados.datasets WHERE tenant_id = $1', [w.tenant])).rows[0]!.n, before);
  for (const service of ['api', 'postgres']) assert.ok(!(await containerLogs(serviceContainer(service))).includes(sentinel), `${service}: Sentinel on the log`);
  assert.ok(!JSON.stringify(ex.events).includes(sentinel) && !JSON.stringify(done).includes(sentinel), 'sentinel at dispatcher events or on run');
  assert.deepEqual((await managedContainers()).filter(c => c.worker === ex.workerId), [], 'no container left');
});

test('F1-SEC-06 limits: time (expira) and crashed memory (failure) finish run without receipt, and API follows standing', { skip, timeout: 240_000 }, async () => {
  const slow = await w.fn('lenta', 'import time\ndef main(p, s):\n    time.sleep(60)\n    return {}\n');
  const hungry = await w.fn('gulosa', 'def main(p, s):\n    x = bytearray(900 * 1024 * 1024)\n    return {"n": len(x)}\n');
  const timeoutRun = await w.submit(slow, { budget: { timeoutSeconds: 4 } });
  const memoryRun = await w.submit(hungry, { budget: { memoryBytes: 64 * 1024 ** 2, timeoutSeconds: 30 } });
  assert.equal((await t.api.get('/readyz')).status, 200);
  const [slowDone, hungryDone] = await Promise.all([w.finished(timeoutRun), w.finished(memoryRun)]);
  // Blow the time EXPIRA the run (state `expired`); burst the memory flunks it (`failed`). On both, without receipt.
  assert.equal(slowDone.state, 'expired', JSON.stringify(slowDone.failure));
  assert.equal(hungryDone.state, 'failed', JSON.stringify(hungryDone.failure));
  assert.equal(ex.results.get(slowDone.attempts[0]!.attempt_id)?.outcome, 'timeout');
  assert.equal(ex.results.get(hungryDone.attempts[0]!.attempt_id)?.outcome, 'oom');
  assert.equal(slowDone.receipt, null);
  assert.equal(hungryDone.receipt, null);
  assert.equal((await t.api.get('/readyz')).status, 200);
});

test('F1-SEC-06 output out of declared scope is refused even with everything more coherent: run fails and nothing is published', { skip, timeout: 240_000 }, async () => {
  const output = await w.newOutput('escopo');
  const stray = `${aggregateSource}\n_dc_main = main\ndef main(parameters, secrets):\n    resultado = _dc_main(parameters, secrets)\n    write_parquet("outro", [{"name": "x", "type": "integer", "nullable": False}], [(1,)])\n    return resultado\n`;
  const definition = await w.fn('fora-do-escopo', stray, { output });
  const runId = await w.submit(definition, { inputs: [w.input.snapshot], parameters: aggregateParameters(w.input.id, output) });
  const done = await w.finished(runId);
  assert.equal(done.state, 'failed', JSON.stringify(done.failure));
  assert.equal(done.receipt, null);
  // The true MOTIVO: the function rotated (outcome ok) and the refusal came from the output preparation (403 forbidden). A 503 infrastructure is NOT worth as scope refusal.
  assert.deepEqual([done.failure?.status, done.failure?.code], [403, 'forbidden'], JSON.stringify(done.failure));
  assert.equal(ex.results.get(done.attempts[0]!.attempt_id)?.outcome, 'ok', 'the function ran in the sandbox');
  assert.equal((await snapshotsOf(output)).length, 0, 'no physical snapshot');
  assert.equal(await versionsOf(output), 0, 'no logical version');
  assert.equal((await t.db.admin.query("SELECT count(*)::int AS n FROM fundacao.assets WHERE tenant_id = $1 AND name = 'outro'", [w.tenant])).rows[0]!.n, 0, 'No dataset "other" was born');
});

test('F1-SEC-06 revoke write permission before commit: commit is refused, run fails with true motive and nothing is published', { skip, timeout: 240_000 }, async () => {
  const output = await w.newOutput('revoga');
  const rule = { policyId: 'readers-write-revoga', subject: { kind: 'group', id: 'readers' } as const, resource: { kind: 'dataset', id: output }, operations: ['write'], allowedColumns: ['regiao', 'total'] };
  const definition = await w.fn('revoga-antes', aggregateSource, { output });
  const runId = await w.submit(definition, { inputs: [w.input.snapshot], parameters: aggregateParameters(w.input.id, output, 12) });
  await until(async () => (await w.state(runId)).attempts.find(attempt => attempt.state === 'running'), 60_000, 300);
  await t.rule(w.tenant, WS1, { ...rule, expired: true });
  const done = await w.finished(runId);
  assert.equal(done.state, 'failed', JSON.stringify(done.receipt));
  assert.equal(done.receipt, null);
  assert.equal(done.failure.code, 'policy_revoked', JSON.stringify(done.failure));
  assert.equal((await snapshotsOf(output)).length, 0);
  assert.equal(await versionsOf(output), 0);
});
