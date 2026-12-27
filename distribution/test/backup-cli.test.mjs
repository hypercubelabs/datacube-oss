// DAT-35 uses a Docker test double to check shutdown order, service restarts, key separation,
// restore isolation and a closed gate when the ledger or keys are missing.
// The backup.yml workflow runs the integration test with Docker.
import test from 'node:test';
import { setupFixture, dexFixture, dexDatabaseFixture, f2SecretNames } from './lib/setup.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { hasShell, runSh, tempDir, writeFacts } from './lib/cli.mjs';

const skip = !hasShell && 'sem sh/bash';
const shellName = process.platform === 'win32' ? 'bash' : 'sh';
const running = 'postgres api polaris seaweedfs gateway otel-collector';
const secretFiles = ['pg_superuser_password', 'app_password', 'app_database_url', 'admin_database_url', 'cursor_key', 'policy_key', 'polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json', ...f2SecretNames];
const backupId = 'bk-20261022T120000Z-ab12';

function sandbox(factOverrides = {}) {
  const dir = tempDir();
  const log = `${dir}/docker.log`;
  const environment = {
    DATACUBE_HOME: `${dir}/home`,
    DATACUBE_DOCTOR_FACTS: writeFacts(dir, factOverrides),
    FAKE_DOCKER_LOG: log,
    DATACUBE_VERSION: '0.0.0-teste',
    FAKE_PS_RUNNING: running,
  };
  setupFixture(environment.DATACUBE_HOME);
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return { dir, home: `${dir}/home`, environment, calls };
}

/** Installation already created (up with Docker stunt), for backup to find secrets and installation.json. */
function installed(factOverrides = {}) {
  const box = sandbox(factOverrides);
  assert.equal(runSh(['up'], { env: box.environment, fakeDocker: true }).status, 0);
  return box;
}

function tar(cwd, output, members) {
  const result = spawnSync('tar', ['-cf', relative(cwd, output).replace(/\\/g, '/'), ...members], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

/** The installation id in use (which "generated" the lie backup unless the test says another). */
function sourceId(dir) {
  try {
    return JSON.parse(readFileSync(`${dir}/home/installation.json`, 'utf8')).installationId;
  } catch {
    return '';
  }
}

/** A lie backup, with what the restare CLI reads from the disk: manifesto (only installation id), SHA256SUMS, config.tar and key file (in part). */
function fakeBackup(dir, options = {}) {
  const pack = `${dir}/backups/${backupId}`;
  const keys = `${dir}/chaves/${backupId}.keys.tar`;
  mkdirSync(pack, { recursive: true });
  mkdirSync(`${dir}/chaves`, { recursive: true });
  const installationId = options.installationId ?? sourceId(dir);
  writeFileSync(`${pack}/manifest.json`, JSON.stringify(installationId ? { installation: { id: installationId } } : {}));
  writeFileSync(`${pack}/SHA256SUMS`, '');
  mkdirSync(`${dir}/stage-config`, { recursive: true });
  if (options.installationLink) symlinkSync(options.installationLink, `${dir}/stage-config/installation.json`);
  else writeFileSync(`${dir}/stage-config/installation.json`, JSON.stringify({ installationId: 'inst-0123456789abcdef', installedAt: '2026-10-22T10:00:00Z', version: '0.0.0-teste', profile: 'compact' }));
  tar(`${dir}/stage-config`, `${pack}/config.tar`, ['installation.json']);
  const stage = `${dir}/stage-keys`;
  mkdirSync(`${stage}/secrets`, { recursive: true });
  mkdirSync(`${stage}/storage-client`, { recursive: true });
  for (const name of secretFiles) writeFileSync(`${stage}/secrets/${name}`, name === 'dex_config' ? JSON.stringify(dexFixture()) : `valor-secreto-${name}`);
  writeFileSync(`${stage}/storage-client/publisher.json`, '{"clientId":"p","clientSecret":"segredo-do-publicador"}');
  writeFileSync(`${stage}/BACKUP.json`, JSON.stringify({ backupId, manifestDigest: `sha256:${'a'.repeat(64)}` }));
  const members = ['BACKUP.json', 'secrets', 'storage-client'];
  if (!options.withoutDex) { dexDatabaseFixture(stage + '/idp-data'); members.push('idp-data'); }
  if (options.extraMember) {
    options.extraMember(stage);
    members.push(...(options.extraMembers ?? []));
  }
  if (options.withKeys !== false) tar(stage, keys, members);
  return { pack, keys };
}

test('backup stops the API and storage for a cold copy, separates keys and always restarts services', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const result = runSh(['backup'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = box.calls().slice(before);
  const index = pattern => calls.findIndex(call => pattern.test(call));
  const stopApi = index(/ stop -t 60 api$/);
  const stopPolaris = index(/ stop -t 60 polaris$/);
  const stopSeaweed = index(/ stop -t 60 seaweedfs$/);
  const tool = index(/ run --rm -T --no-deps backup backup$/);
  const restart = index(/ up -d --wait --wait-timeout 300$/);
  assert.ok(stopApi >= 0 && stopPolaris > stopApi && stopSeaweed > stopPolaris && tool > stopSeaweed && restart > tool, `ordem:\n${calls.join('\n')}`);
  // Without working in the air there is nothing to stop, and PostgreSQL and gateway continue: only those who write or have file open to.
  assert.ok(!calls.some(call => / stop /.test(call) && /(postgres|gateway|worker)$/.test(call)));
  assert.match(result.stdout, /Backup bk-\d{8}T\d{6}Z-[0-9a-f]{4} concluído\./);
  assert.match(result.stdout, /pacote de dados:\s+.*\/backups\/bk-/);
  assert.match(result.stdout, /arquivo de chaves: .*\/backup-keys\/bk-.*\.keys\.tar/);
  assert.match(result.stdout, /Guarde o arquivo de chaves FORA desta máquina/);
  // The data package and the keys in sister folders, never one inside the other; the ledger in an external volume created by the CLI.
  assert.ok(existsSync(`${box.home}/backups`) && existsSync(`${box.home}/backup-keys`));
  if (process.platform !== 'win32') assert.equal(statSync(`${box.home}/backup-keys`).mode & 0o777, 0o700);
  assert.ok(box.calls().some(call => /^volume create datacube_ledger$/.test(call)));
  // No secret goes to Docker's arguments or the exit.
  const secret = readFileSync(`${box.home}/secrets/pg_superuser_password`, 'utf8');
  assert.ok(!(result.stdout + result.stderr + box.calls().join('\n')).includes(secret));
});

test('a forced API shutdown prevents copying and triggers a restart', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const result = runSh(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: 'id-api=137' }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /o serviço api não terminou limpo \(código 137\).*commit de snapshot/);
  const calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /run --rm -T --no-deps backup/.test(call)), 'the tool cannot have rotated');
  assert.ok(!calls.some(call => / stop -t 60 (polaris|seaweedfs)$/.test(call)), 'did not stop storage');
  assert.ok(calls.some(call => / up -d --wait --wait-timeout 300$/.test(call)), 'services were restarted');
});

test('backup aborts and restarts services if the worker remains active', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  // The stop "works" (out with 0) but the container does not stop: CLI checks with `ps` after and refuses.
  const result = runSh(['backup'], { env: { ...box.environment, FAKE_PS_RUNNING: `${running} worker`, FAKE_STOP_NO_EFFECT: 'worker' }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /o serviço worker continua no ar depois do stop/);
  const calls = box.calls().slice(before);
  assert.ok(calls.some(call => / stop -t 60 worker$/.test(call)), 'tried to stop the worker before');
  assert.ok(!calls.some(call => /run --rm -T --no-deps backup/.test(call)));
  assert.ok(calls.some(call => / up -d --wait --wait-timeout 300$/.test(call)));
  // With the worker and dispatcher in the air and stopping right, the order is dispatcher, worker, API.
  const afterFirst = box.calls().length;
  const ok = runSh(['backup'], { env: { ...box.environment, FAKE_PS_RUNNING: `${running} worker dispatcher` }, fakeDocker: true });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const second = box.calls().slice(afterFirst);
  const at = pattern => second.findIndex(call => pattern.test(call));
  assert.ok(at(/ stop -t 60 dispatcher$/) >= 0 && at(/ stop -t 60 dispatcher$/) < at(/ stop -t 60 worker$/) && at(/ stop -t 60 worker$/) < at(/ stop -t 60 api$/), second.join(' | '));
});

test('backup skips copying and restarts services when compose stop fails or leaves the API running', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const failed = runSh(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'stop -t 60 api$' }, fakeDocker: true });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /não consegui parar o serviço api \(o docker compose stop falhou\)/);
  const noEffect = runSh(['backup'], { env: { ...box.environment, FAKE_STOP_NO_EFFECT: 'api' }, fakeDocker: true });
  assert.equal(noEffect.status, 1);
  assert.match(noEffect.stderr, /o serviço api continua no ar depois do stop/);
  const calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /run --rm -T --no-deps backup backup$/.test(call)), 'the tool cannot have rotated');
  assert.ok(!calls.some(call => / stop -t 60 (polaris|seaweedfs)$/.test(call)), 'did not stop storage');
  assert.equal(calls.filter(call => / up -d --wait --wait-timeout 300$/.test(call)).length, 2, 'the two attempts restarted the services of the');
  assert.ok(!existsSync(`${box.home}/.operacao.lock`), 'The lock has been released');
});

test('cold backup rejects forced storage shutdowns (137) and accepts SIGTERM (143)', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  for (const svc of ['polaris', 'seaweedfs']) {
    const killed = runSh(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: `id-${svc}=137` }, fakeDocker: true });
    assert.equal(killed.status, 1, `${svc}\n${killed.stdout}${killed.stderr}`);
    assert.match(killed.stderr, new RegExp(`o serviço ${svc} foi morto à força \\(código 137\\)`));
  }
  assert.ok(!box.calls().slice(before).some(call => /run --rm -T --no-deps backup backup$/.test(call)), 'the tool did not rotate with the storage killed by force');
  const graceful = runSh(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: 'id-polaris=143 id-seaweedfs=143' }, fakeDocker: true });
  assert.equal(graceful.status, 0, graceful.stdout + graceful.stderr);
});

test('backup reports restart failures regardless of the backup tool result', { skip }, () => {
  const box = installed();
  const goodTool = runSh(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'up -d --wait --wait-timeout 300$', DATACUBE_PROXY_TIMEOUT: '0' }, fakeDocker: true });
  assert.equal(goodTool.status, 3, 'DAT-154: backup done, reconnect failed');
  assert.match(goodTool.stdout, /Backup bk-.* FEITO e válido/);
  assert.match(goodTool.stderr, /ATENÇÃO: os serviços NÃO subiram de novo/);
  assert.match(goodTool.stderr, /foi gerado, mas a religação dos serviços demorou\/falhou.*código de saída 3/);
  assert.ok(!/foram reiniciados/.test(goodTool.stderr));
  const badTool = runSh(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'up -d --wait --wait-timeout 300$|backup backup$', DATACUBE_PROXY_TIMEOUT: '0' }, fakeDocker: true });
  assert.equal(badTool.status, 1);
  assert.match(badTool.stderr, /o backup falhou \(código 1\), nada foi mantido e os serviços NÃO voltaram sozinhos/);
  assert.ok(!/foram reiniciados/.test(badTool.stderr));
});

test('backup preserves the tool exit code and restarts services on failure', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const result = runSh(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'run --rm -T --no-deps backup backup' }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /o backup falhou \(código 1\); nada foi mantido e os serviços foram reiniciados/);
  const calls = box.calls().slice(before);
  assert.ok(calls.findIndex(call => / up -d --wait --wait-timeout 300$/.test(call)) > calls.findIndex(call => /run --rm -T --no-deps backup backup$/.test(call)));
});

test('backup requires separate key and data directories, an installation and a running PostgreSQL server', { skip }, () => {
  const box = installed();
  const inside = runSh(['backup', '--dir', `${box.dir}/dados`, '--keys-dir', `${box.dir}/dados/chaves`], { env: box.environment, fakeDocker: true });
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /as chaves nunca entram no pacote de dados|não pode ficar dentro/);
  const reverse = runSh(['backup', '--dir', `${box.dir}/chaves/dados`, '--keys-dir', `${box.dir}/chaves`], { env: box.environment, fakeDocker: true });
  assert.equal(reverse.status, 1);
  assert.match(reverse.stderr, /não pode ficar dentro/);
  const same = runSh(['backup', '--dir', `${box.dir}/mesma`, '--keys-dir', `${box.dir}/mesma`], { env: box.environment, fakeDocker: true });
  assert.equal(same.status, 1);

  const empty = sandbox();
  const missing = runSh(['backup'], { env: empty.environment, fakeDocker: true });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /não há instalação em .* \(rode "up" antes\)/);
  assert.ok(!empty.calls().some(call => /stop/.test(call)));

  const down = runSh(['backup'], { env: { ...box.environment, FAKE_PS_RUNNING: '' }, fakeDocker: true });
  assert.equal(down.status, 1);
  assert.match(down.stderr, /o PostgreSQL não está no ar/);
  assert.equal(runSh(['backup', '--nada'], { env: box.environment, fakeDocker: true }).status, 1);
});

test('ledger-export reads the external volume without stopping services', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const result = runSh(['ledger-export'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = box.calls().slice(before);
  assert.ok(calls.some(call => / run --rm -T --no-deps backup ledger-export$/.test(call)));
  assert.ok(!calls.some(call => / stop /.test(call)));
  assert.ok(calls.some(call => /^volume create datacube_ledger$/.test(call)));
});

test('ledger-export --out writes a copy outside Docker', { skip }, () => {
  const box = installed();
  const ledgerLines = () => (existsSync(`${box.dir}/docker.log.ledger`) ? readFileSync(`${box.dir}/docker.log.ledger`, 'utf8').split('\n').filter(Boolean) : []);
  const plain = runSh(['ledger-export'], { env: box.environment, fakeDocker: true });
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(ledgerLines().at(-1), /^ledger-export\|.*\/home\/ledger-export\|\|\|$/);
  const out = runSh(['ledger-export', '--out', `${box.dir}/guardar/ledger-datacube.ndjson`], { env: box.environment, fakeDocker: true });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(ledgerLines().at(-1), /^ledger-export\|.*\/guardar\|ledger-datacube\.ndjson\|\|$/);
  assert.ok(existsSync(`${box.dir}/guardar`), 'destination folder is created');
  assert.equal(runSh(['ledger-export', '--out'], { env: box.environment, fakeDocker: true }).status, 1);
  assert.equal(runSh(['ledger-export', '--nada'], { env: box.environment, fakeDocker: true }).status, 1);
  // The backup remembers the file: the final report has a copy of the ledger stored next to the keys.
  const backup = runSh(['backup'], { env: box.environment, fakeDocker: true });
  assert.match(backup.stdout, /datacube ledger-export --out <arquivo>/);
});

/** A live process (from the point of view of the `kill -0` of sh): returns the pid that the sh itself sees. */
function liveProcess(dir) {
  const pidFile = `${dir}/vivo.pid`;
  const child = spawn(shellName, ['-c', `echo $$ > "${pidFile}"; sleep 60`], { stdio: 'ignore' });
  const started = Date.now();
  while (!existsSync(pidFile) && Date.now() - started < 10_000) spawnSync(shellName, ['-c', 'sleep 0.2']);
  return { pid: readFileSync(pidFile, 'utf8').trim(), stop: () => child.kill() };
}

test('operation locks serialize backup and startup, recover stale locks and release on completion', { skip }, () => {
  const box = installed();
  assert.ok(!existsSync(`${box.home}/.operacao.lock`), 'the up release the lock on completion');
  const alive = liveProcess(box.dir);
  try {
    mkdirSync(`${box.home}/.operacao.lock`, { recursive: true });
    writeFileSync(`${box.home}/.operacao.lock/pid`, alive.pid);
    writeFileSync(`${box.home}/.operacao.lock/nome`, 'backup');
    const before = box.calls().length;
    const backup = runSh(['backup'], { env: box.environment, fakeDocker: true });
    assert.equal(backup.status, 1);
    assert.match(backup.stderr, new RegExp(`há outra operação do Datacube em andamento nesta pasta \\(backup, processo ${alive.pid}\\)`));
    const up = runSh(['up'], { env: box.environment, fakeDocker: true });
    assert.equal(up.status, 1);
    assert.match(up.stderr, /há outra operação do Datacube em andamento/);
    assert.ok(!box.calls().slice(before).some(call => / stop /.test(call) || / up -d /.test(call)), 'no service has been touched');
    assert.ok(existsSync(`${box.home}/.operacao.lock`), 'The lock of the one who was running is still there');
  } finally {
    alive.stop();
  }
  // Dead process: the lock is resumed, the backup runs and the lock disappears.
  writeFileSync(`${box.home}/.operacao.lock/pid`, '2999999');
  const retaken = runSh(['backup'], { env: box.environment, fakeDocker: true });
  assert.equal(retaken.status, 0, retaken.stdout + retaken.stderr);
  assert.ok(!existsSync(`${box.home}/.operacao.lock`));
  // Missing also release the lock.
  const failed = runSh(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'backup backup$' }, fakeDocker: true });
  assert.equal(failed.status, 1);
  assert.ok(!existsSync(`${box.home}/.operacao.lock`));
});

test('backup preserves unrelated file permissions in existing key directories', { skip }, () => {
  const box = installed();
  mkdirSync(`${box.dir}/documentos`, { recursive: true });
  writeFileSync(`${box.dir}/documentos/contrato.pdf`, 'x');
  const before = process.platform === 'win32' ? null : statSync(`${box.dir}/documentos`).mode & 0o777;
  const refused = runSh(['backup', '--keys-dir', `${box.dir}/documentos`], { env: box.environment, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /a pasta das chaves .*documentos\) já existe e tem arquivos que não são chaves de backup \(por exemplo: contrato\.pdf\)/);
  if (before !== null) assert.equal(statSync(`${box.dir}/documentos`).mode & 0o777, before, 'folder permission did not change');
  assert.ok(!box.calls().some(call => / stop -t 60 /.test(call)), 'refused before stopping anything');
  mkdirSync(`${box.dir}/so-chaves`, { recursive: true });
  writeFileSync(`${box.dir}/so-chaves/bk-20260101T000000Z-aaaa.keys.tar`, 'x');
  if (process.platform !== 'win32') chmodSync(`${box.dir}/so-chaves`, 0o755);
  assert.equal(runSh(['backup', '--keys-dir', `${box.dir}/so-chaves`], { env: box.environment, fakeDocker: true }).status, 0);
  // Paste only with backup keys is ours: it's just from the owner.
  if (process.platform !== 'win32') assert.equal(statSync(`${box.dir}/so-chaves`).mode & 0o777, 0o700);
  mkdirSync(`${box.dir}/vazia`, { recursive: true });
  assert.equal(runSh(['backup', '--keys-dir', `${box.dir}/vazia`], { env: box.environment, fakeDocker: true }).status, 0);
});

test('purge warns and retains the deletion ledger to prevent restoring deleted records', { skip }, () => {
  const box = installed();
  const kept = runSh(['purge', '--yes'], { env: { ...box.environment, FAKE_VOLUME_NAMES: 'datacube_ledger' }, fakeDocker: true });
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /O volume do ledger de exclusão \(datacube_ledger\) foi MANTIDO de propósito/);
  assert.ok(!box.calls().some(call => /volume rm/.test(call)), 'o CLI nunca apaga o ledger');
  // The tool profile enters the down model: volumes that only tools use (polaris_state, restore_gate) cannot be left over after the purge.
  assert.ok(box.calls().some(call => / --profile tools down --volumes --remove-orphans$/.test(call)));
});

// ---------------------------------------------------------------------------------------------------------------------------------------------

function restoreArgs(box, extra = []) {
  return ['restore', `${box.dir}/backups/${backupId}`, '--keys', `${box.dir}/chaves/${backupId}.keys.tar`, ...extra];
}
const asIndex = (calls, pattern) => calls.findIndex(call => pattern.test(call));

test('restore isolates the project, volumes, directory, port and secrets until verification succeeds', { skip }, () => {
  const box = installed();
  const { keys } = fakeBackup(box.dir);
  const before = box.calls().length;
  const result = runSh(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Restauração CONCLUÍDA: tráfego ABERTO em http:\/\/127\.0\.0\.1:8471 \(projeto datacube-restore\)/);
  const calls = box.calls().slice(before);
  const composeCalls = calls.filter(call => call.startsWith('compose '));
  // Only the export of the ORIGEM installation ledger (before everything) is from the `datacube` project; everything else is from the destination project.
  const ofSource = composeCalls.filter(call => !call.includes('--project-name datacube-restore '));
  assert.ok(composeCalls.length > 10);
  assert.deepEqual(ofSource.map(call => call.replace(/ -f \S+/, '')), ['compose --project-name datacube ps -q postgres', 'compose --project-name datacube run --rm -T --no-deps backup ledger-export']);
  assert.ok(calls.indexOf(ofSource[1]) < calls.findIndex(call => call.includes('--project-name datacube-restore ')), 'the origin ledger is exported before anything of destination');
  assert.match(result.stdout, /exportando o ledger de exclusão da instalação de origem \(datacube\)/);
  assert.ok(calls.some(call => /restore-finish finish .* --ledger-mode fresh$/.test(call)), 'the exported ledger is now certified as in day');
  assert.ok(!calls.some(call => / down/.test(call) || /volume rm/.test(call)), 'Nothing is knocked down or erased');
  const order = [
    / build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer$/, / run --rm -T --no-deps restore-finish gate-init --keys ok --plan rp-/, / up -d --wait --wait-timeout 300 postgres$/,
    / run --rm -T --no-deps restore restore-db$/, / run --rm -T --no-deps restore-finish gate-resolve database$/, / run --rm -T bootstrap$/,
    / run --rm -T --no-deps restore restore-volumes$/, / run --rm -T --no-deps idp-verify$/, / run --rm -T --no-deps restore-finish gate-resolve storage$/, / run --rm -T polaris-bootstrap$/,
    / up -d --wait --wait-timeout 300$/, / run --rm -T storage-init$/, / run --rm -T --no-deps restore-finish finish --manifest \/var\/lib\/datacube\/restore\/manifest.json --ledger-dir \/ledger-source --report-dir \/var\/lib\/datacube\/restore --plan rp-/,
    / run --rm -T --no-deps restore report-export$/, / run --rm -T --no-deps restore ledger-copy$/, / exec -T api node -e /,
  ];
  let last = -1;
  for (const pattern of order) {
    const position = asIndex(calls, pattern);
    assert.ok(position > last, `passo ausente ou fora de ordem: ${pattern}\n${calls.join('\n')}`);
    last = position;
  }
  // Secrets and installation.json backup, in the own folder of the restor, with the same protection from up.
  const home = `${box.home}/restores/datacube-restore`;
  assert.deepEqual(readdirSync(`${home}/secrets`).sort(), [...secretFiles].sort());
  assert.equal(readFileSync(`${home}/secrets/app_password`, 'utf8'), 'valor-secreto-app_password');
  assert.equal(JSON.parse(readFileSync(`${home}/installation.json`, 'utf8')).installationId, 'inst-0123456789abcdef');
  assert.ok(!existsSync(`${home}/storage-client`) && !existsSync(`${home}/BACKUP.json`), 'only secret/ exit from the key file to the disk; Polaris credentials goes straight to the volume');
  if (process.platform !== 'win32') {
    assert.equal(statSync(`${home}/secrets`).mode & 0o777, 0o700);
    assert.equal(statSync(`${home}/secrets/app_password`).mode & 0o777, 0o444);
  }
  // The installation in use continues with her secrets (restore has backup in another folder).
  assert.notEqual(`${home}/secrets`, `${box.home}/secrets`);
  assert.ok(existsSync(`${box.home}/secrets/app_password`));
  void keys;
});

test('restore keeps the gate closed for a missing or unrelated ledger', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  const before = box.calls().length;
  const result = runSh(restoreArgs(box, ['--ledger-volume', 'datacube_ledger_vazio']), { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'restore-finish finish' }, fakeDocker: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Restauração INCOMPLETA: o tráfego continua FECHADO em http:\/\/127\.0\.0\.1:8471 \(a API responde 503 e diz por quê\)/);
  assert.match(result.stdout, /Projeto datacube-restore mantido para diagnóstico/);
  const calls = box.calls().slice(before);
  assert.ok(calls.some(call => /^volume create datacube_ledger_vazio$/.test(call)), 'the volume of informed ledger is guaranteed (empty if not existing)');
  assert.ok(calls.some(call => / run --rm -T --no-deps restore-finish gate-show$/.test(call)));
  assert.ok(!calls.some(call => /restore ledger-copy/.test(call)), 'ledger is not copied when the gate did not open');
  assert.ok(!calls.some(call => / exec -T api node -e /.test(call)), 'does not wait for the API to be ready: it is closed on purpose');
  // A volume chosen by the operator is never "in due course": there was no export now.
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)), 'volume reported: does not export the original installation again');
  assert.ok(calls.some(call => /restore-finish finish .* --ledger-mode stale$/.test(call)));
});

const finishCall = calls => calls.find(call => / restore-finish finish /.test(call));

test('restore requires confirmation of the last export when the source is unavailable', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  const before = box.calls().length;
  const env = { ...box.environment, FAKE_COMPOSE_FAIL: 'backup ledger-export$' };
  const closed = runSh(restoreArgs(box), { env, fakeDocker: true });
  assert.equal(closed.status, 0, closed.stdout + closed.stderr);
  assert.match(closed.stdout, /Aviso: não consegui exportar o ledger da instalação de origem.*--accept-ledger-from <data>/);
  const first = finishCall(box.calls().slice(before));
  assert.match(first, / --ledger-mode stale$/, 'No export now the ledger is old');
  assert.ok(!/--accept-ledger-from/.test(first), 'without acceptance of the operator the date is not invented');
  // The operator accepts the date that the restorate showed: it goes to the finish, which matches the date of the ledger.
  const second = runSh(restoreArgs(box, ['--project', 'datacube-restore2', '--port', '8472', '--accept-ledger-from', '2026-10-20T08:00:00Z']), { env, fakeDocker: true });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.match(finishCall(box.calls().slice(before).filter(call => call.includes('datacube-restore2'))), / --ledger-mode stale --accept-ledger-from 2026-10-20T08:00:00Z$/);
});

test('restore --ledger imports a saved ledger into the restored installation', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  mkdirSync(`${box.dir}/guardado`, { recursive: true });
  writeFileSync(`${box.dir}/guardado/ledger-datacube.ndjson`, '{}\n');
  const before = box.calls().length;
  const result = runSh(restoreArgs(box, ['--ledger', `${box.dir}/guardado/ledger-datacube.ndjson`, '--accept-ledger-from', 'desconhecida']), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)), 'with file does not export source');
  const load = calls.findIndex(call => / run --rm -T --no-deps restore ledger-load$/.test(call));
  assert.ok(load > calls.findIndex(call => /restore-finish gate-init/.test(call)) && load < calls.findIndex(call => / up -d --wait --wait-timeout 300 postgres$/.test(call)), 'loads the file right after closing the gate and before PostgreSQL');
  assert.ok(!calls.some(call => /restore ledger-copy/.test(call)), 'ledger is already in the restored installation volume');
  assert.match(finishCall(calls), /--ledger-dir \/ledger-source .* --ledger-mode stale --accept-ledger-from desconhecida$/);
  const loaded = readFileSync(`${box.dir}/docker.log.ledger`, 'utf8').split('\n').filter(Boolean).at(-1);
  assert.match(loaded, /^ledger-load\|.*\|\|.*\/guardado\|ledger-datacube\.ndjson$/);
  assert.ok(calls.some(call => /^volume create datacube-restore_ledger$/.test(call)), 'the volume of ledger of the restoration was created');
  // Refusal: file that does not exist, foreign name and --ledger next to --ledger-volume.
  const missing = runSh(restoreArgs(box, ['--project', 'recusa', '--ledger', `${box.dir}/nao-existe.ndjson`]), { env: box.environment, fakeDocker: true });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /o arquivo de ledger .* não existe/);
  const both = runSh(restoreArgs(box, ['--project', 'recusa', '--ledger', `${box.dir}/guardado/ledger-datacube.ndjson`, '--ledger-volume', 'x']), { env: box.environment, fakeDocker: true });
  assert.equal(both.status, 1);
  assert.match(both.stderr, /use --ledger \(arquivo\) ou --ledger-volume, não os dois/);
  writeFileSync(`${box.dir}/guardado/estranho nome.ndjson`, '{}\n');
  const odd = runSh(restoreArgs(box, ['--project', 'recusa', '--ledger', `${box.dir}/guardado/estranho nome.ndjson`]), { env: box.environment, fakeDocker: true });
  assert.equal(odd.status, 1);
  assert.match(odd.stderr, /nome de arquivo de ledger inválido/);
});

test('restore verifies the source installation before trusting a fresh ledger', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  // Backup of OUTRA installation (the ledger prefix would not stop the exchange if the backup did not have exclusions).
  fakeBackup(box.dir, { installationId: 'inst-de-outra-maquina' });
  const other = runSh(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(other.status, 0, other.stdout + other.stderr);
  assert.match(other.stdout, /a instalação em uso \(datacube, id inst-[0-9a-f]+\) não é a que gerou este backup \(id inst-de-outra-maquina\)/);
  assert.match(other.stdout, /nada foi exportado.*--accept-ledger-from <data>/);
  let calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)), 'no export of wrong installation');
  assert.ok(!calls.some(call => / ps -q postgres$/.test(call) && !call.includes('datacube-restore ')), 'You didn\'t even look at her PostgreSQL.');
  assert.match(finishCall(calls), / --ledger-mode stale$/);

  // Manifesto without installation id: also can not be confirmed.
  const none = installed();
  fakeBackup(none.dir, { installationId: '' });
  const missingId = runSh(restoreArgs(none), { env: none.environment, fakeDocker: true });
  assert.equal(missingId.status, 0, missingId.stdout + missingId.stderr);
  assert.match(missingId.stdout, /id ausente no manifesto/);
  assert.match(finishCall(none.calls()), / --ledger-mode stale$/);
  assert.ok(!none.calls().some(call => /backup ledger-export/.test(call)));

  // The installation id in use is backup: exports and attests.
  const same = installed();
  fakeBackup(same.dir);
  assert.equal(runSh(restoreArgs(same), { env: same.environment, fakeDocker: true }).status, 0);
  calls = same.calls();
  assert.ok(calls.some(call => /backup ledger-export/.test(call)));
  assert.match(finishCall(calls), / --ledger-mode fresh$/);
});

test('repeated purge removes restore artifacts and protects user files', { skip }, () => {
  const box = sandbox();
  const home = `${box.dir}/restaurada`;
  const env = { ...box.environment, DATACUBE_HOME: home };
  mkdirSync(`${home}/report`, { recursive: true });
  mkdirSync(`${home}/ledger-export`, { recursive: true });
  mkdirSync(`${home}/secrets`, { recursive: true });
  writeFileSync(`${home}/report/reconciliation-report.json`, '{}');
  writeFileSync(`${home}/installation.json`, '{"installationId":"inst-1"}');
  const first = runSh(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.ok(!existsSync(home), 'restored installation folder goes whole');
  // A repeated purge (restore that stopped early, idempotent cleaning) on nonexistent folder, or only with the restore folders, also passes.
  assert.equal(runSh(['purge', '--yes'], { env, fakeDocker: true }).status, 0);
  mkdirSync(`${home}/report`, { recursive: true });
  mkdirSync(`${home}/ledger-export`, { recursive: true });
  const leftovers = runSh(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(leftovers.status, 0, leftovers.stdout + leftovers.stderr);
  assert.ok(!existsSync(home));
  // User file, no Datacube bookmark: nothing is deleted.
  mkdirSync(`${home}/report`, { recursive: true });
  writeFileSync(`${home}/meus-documentos.txt`, 'meu');
  const refused = runSh(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /tem arquivos, mas nenhum marcador do Datacube/);
  assert.ok(existsSync(`${home}/meus-documentos.txt`) && existsSync(`${home}/report`));
});

test('restore rejects missing keys before startup or identity generation', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir, { withKeys: false });
  const before = box.calls().length;
  const result = runSh(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /SEM o arquivo de chaves/);
  const calls = box.calls().slice(before);
  assert.ok(!calls.some(call => / run | up /.test(call)));
  for (const forbidden of [/restore restore-db/, /restore restore-volumes/, /restore-finish finish/, /gate-resolve/, /ledger-copy/]) assert.ok(!calls.some(call => forbidden.test(call)), `can't restore anything without keys: ${forbidden}`);
  assert.ok(!existsSync(`${box.home}/restores/datacube-restore`));
});

test('restore protects the active project, occupied ports, existing resources and nonempty directories', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  const refused = (extra, env, pattern) => {
    const result = runSh(restoreArgs(box, extra), { env: { ...box.environment, ...env }, fakeDocker: true });
    assert.equal(result.status, 1, `${extra.join(' ')}\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  };
  refused(['--project', 'datacube'], {}, /o restore nunca roda sobre a instalação em uso/);
  refused(['--port', '8470'], {}, /é a da instalação em uso/);
  refused(['--port', '80'], {}, /porta inválida/);
  refused(['--project', 'Restaurada'], {}, /nome de projeto inválido/);
  refused([], { FAKE_VOLUME_NAMES: 'datacube-restore_pgdata' }, /o volume datacube-restore_pgdata já existe/);
  refused([], { FAKE_CONTAINERS: 'abc123' }, /já há contêineres do projeto datacube-restore/);
  mkdirSync(`${box.home}/restores/datacube-restore`, { recursive: true });
  writeFileSync(`${box.home}/restores/datacube-restore/arquivo`, 'x');
  refused([], {}, /já tem arquivos/);
  const none = runSh(['restore'], { env: box.environment, fakeDocker: true });
  assert.equal(none.status, 64);
  const notBackup = runSh(['restore', box.dir, '--home', `${box.dir}/outra`], { env: box.environment, fakeDocker: true });
  assert.equal(notBackup.status, 1);
  assert.match(notBackup.stderr, /não é uma pasta de backup do Datacube/);
  // Nothing was called into Compose for any of these refusals.
  assert.ok(!box.calls().some(call => / run /.test(call) && /datacube-restore/.test(call)));
});

test('restore rejects a linked installation.json without modifying its target', { skip: skip || (process.platform === 'win32' && 'link simbólico: validar no Linux') }, () => {
  const box = installed();
  const target = `${box.dir}/arquivo-da-pessoa`;
  writeFileSync(target, 'conteudo');
  const mode = statSync(target).mode;
  fakeBackup(box.dir, { installationLink: target });
  const result = runSh(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /installation\.json do backup/);
  assert.equal(readFileSync(target, 'utf8'), 'conteudo');
  assert.equal(statSync(target).mode, mode, 'permission of the pointed file does not change');
});

test('restore rejects links and unsafe key archive paths before writing files', { skip: !hasShell && 'sem sh/bash' }, () => {
  const box = installed();
  fakeBackup(box.dir, {
    extraMember: stage => {
      mkdirSync(`${stage}/sub`, { recursive: true });
      writeFileSync(`${stage}/sub/extra`, 'x');
    },
    extraMembers: ['sub/extra'],
  });
  const result = runSh(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /entradas fora do esperado/);
  assert.ok(!existsSync(`${box.home}/restores`), 'nada foi criado');

  if (process.platform !== 'win32') {
    const link = installed();
    fakeBackup(link.dir, {
      extraMember: stage => symlinkSync('/etc/passwd', `${stage}/secrets/atalho`),
    });
    const refusedLink = runSh(restoreArgs(link), { env: link.environment, fakeDocker: true });
    assert.equal(refusedLink.status, 1);
    assert.match(refusedLink.stderr, /entradas que não são arquivos comuns|entradas fora do esperado/);
  }
  void dirname;
});
