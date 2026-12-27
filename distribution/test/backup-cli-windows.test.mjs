// DAT-35 uses a Docker test double to check shutdown order, service restarts, key separation,
// restore isolation and a closed gate when the ledger or keys are missing.
// The backup.yml workflow runs the integration test with Docker.
import test from 'node:test';
import { setupFixture, dexFixture, dexDatabaseFixture, f2SecretNames } from './lib/setup.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { relative } from 'node:path';
import { hasPowerShell, runCmd, runPs, tempDir, writeFacts } from './lib/cli.mjs';

const skip = !hasPowerShell && 'só no Windows com PowerShell';
const running = 'postgres api polaris seaweedfs gateway otel-collector';
const secretFiles = ['pg_superuser_password', 'app_password', 'app_database_url', 'admin_database_url', 'cursor_key', 'policy_key', 'polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json', ...f2SecretNames];
const backupId = 'bk-20261022T120000Z-ab12';

function sandbox() {
  const dir = tempDir('datacube-win-');
  const log = `${dir}\\docker.log`;
  const environment = {
    DATACUBE_HOME: `${dir}\\home`,
    DATACUBE_DOCTOR_FACTS: writeFacts(dir, { os_kind: 'windows' }),
    FAKE_DOCKER_LOG: log,
    DATACUBE_VERSION: '0.0.0-teste',
    FAKE_PS_RUNNING: running,
  };
  setupFixture(environment.DATACUBE_HOME);
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').map(line => line.trim()).filter(Boolean) : []);
  return { dir, home: `${dir}\\home`, environment, calls };
}

function installed() {
  const box = sandbox();
  assert.equal(runCmd(['up'], { env: box.environment, fakeDocker: true }).status, 0);
  return box;
}

function tar(cwd, output, members) {
  const result = spawnSync('tar', ['-cf', relative(cwd, output).replace(/\\/g, '/'), ...members], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

// The installation id in use (which "generated" the lie backup unless the test says another).
function sourceId(dir) {
  try {
    return JSON.parse(readFileSync(`${dir}\\home\\installation.json`, 'utf8')).installationId;
  } catch {
    return '';
  }
}

function fakeBackup(dir, options = {}) {
  const pack = `${dir}\\backups\\${backupId}`;
  const keys = `${dir}\\chaves\\${backupId}.keys.tar`;
  mkdirSync(pack, { recursive: true });
  mkdirSync(`${dir}\\chaves`, { recursive: true });
  const installationId = options.installationId ?? sourceId(dir);
  writeFileSync(`${pack}\\manifest.json`, JSON.stringify(installationId ? { installation: { id: installationId } } : {}));
  writeFileSync(`${pack}\\SHA256SUMS`, '');
  mkdirSync(`${dir}\\stage-config`, { recursive: true });
  writeFileSync(`${dir}\\stage-config\\installation.json`, JSON.stringify({ installationId: 'inst-0123456789abcdef', installedAt: '2026-10-22T10:00:00Z', version: '0.0.0-teste', profile: 'compact' }));
  tar(`${dir}\\stage-config`, `${pack}\\config.tar`, ['installation.json']);
  const stage = `${dir}\\stage-keys`;
  mkdirSync(`${stage}\\secrets`, { recursive: true });
  mkdirSync(`${stage}\\storage-client`, { recursive: true });
  for (const name of secretFiles) writeFileSync(`${stage}\\secrets\\${name}`, name === 'dex_config' ? JSON.stringify(dexFixture()) : `valor-secreto-${name}`);
  writeFileSync(`${stage}\\storage-client\\publisher.json`, '{"clientId":"p","clientSecret":"segredo-do-publicador"}');
  writeFileSync(`${stage}\\BACKUP.json`, JSON.stringify({ backupId, manifestDigest: `sha256:${'a'.repeat(64)}` }));
  const members = ['BACKUP.json', 'secrets', 'storage-client'];
  if (!options.withoutDex) { dexDatabaseFixture(stage + '/idp-data'); members.push('idp-data'); }
  if (options.extra) {
    mkdirSync(`${stage}\\sub`, { recursive: true });
    writeFileSync(`${stage}\\sub\\extra`, 'x');
    members.push('sub/extra');
  }
  if (options.withKeys !== false) tar(stage, keys, members);
  return { pack, keys };
}

// ACE of a path read by icacls.exe (without PowerShell module): "account:(flags)" lines, equal in any language.
function aclEntries(path) {
  const result = spawnSync('icacls.exe', [path], { encoding: 'latin1' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout.split(/\r?\n/).filter(line => /:\((?:[A-Z]+\))+/.test(line));
}

function assertOnlyCurrentUser(dir) {
  const me = userInfo().username.toLowerCase();
  const entries = aclEntries(dir);
  assert.equal(entries.length, 1, `só uma ACE na pasta ${dir}:\n${entries.join('\n')}`);
  assert.ok(entries[0].toLowerCase().includes(me), `ACE is current user (${me}): ${entries[0]}`);
  assert.match(entries[0], /\(OI\)\(CI\)\(F\)/);
  assert.doesNotMatch(entries[0], /\(I\)/, 'folder does not inherit anything from repository');
}

const ledgerLines = box => (existsSync(`${box.dir}\\docker.log.ledger`) ? readFileSync(`${box.dir}\\docker.log.ledger`, 'utf8').split('\n').map(line => line.trim()).filter(Boolean) : []);

const restoreArgs = (box, extra = []) => ['restore', `${box.dir}\\backups\\${backupId}`, '--keys', `${box.dir}\\chaves\\${backupId}.keys.tar`, ...extra];
const find = (calls, pattern) => calls.findIndex(call => pattern.test(call));

test('Windows F2 restore rejects a missing Dex database before starting or generating an identity', { skip }, () => {
  const box = sandbox();
  fakeBackup(box.dir, { withoutDex: true });
  const result = runPs(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Dex|dex\.db/);
  assert.ok(!box.calls().some(call => / up | run /.test(call)));
  assert.ok(!existsSync(`${box.home}/restores/datacube-restore/secrets`));
});

test('Windows backup stops the API and storage for a cold copy, separates keys and always restarts services', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const result = runCmd(['backup'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const calls = box.calls().slice(before);
  const stopApi = find(calls, / stop -t 60 api$/);
  const stopPolaris = find(calls, / stop -t 60 polaris$/);
  const stopSeaweed = find(calls, / stop -t 60 seaweedfs$/);
  const tool = find(calls, / run --rm -T --no-deps backup backup$/);
  const restart = find(calls, / up -d --wait --wait-timeout 300$/);
  assert.ok(stopApi >= 0 && stopPolaris > stopApi && stopSeaweed > stopPolaris && tool > stopSeaweed && restart > tool, `ordem:\n${calls.join('\n')}`);
  assert.match(result.stdout, /Backup bk-\d{8}T\d{6}Z-[0-9a-f]{4} concluído\./);
  assert.match(result.stdout, /arquivo de chaves: .*backup-keys\\bk-.*\.keys\.tar/);
  assert.match(result.stdout, /Guarde o arquivo de chaves FORA desta máquina/);
  assert.ok(existsSync(`${box.home}\\backups`) && existsSync(`${box.home}\\backup-keys`));
  // The new key folder is left with the current and unattended user (the equivalent of the 0700 of sh).
  assertOnlyCurrentUser(`${box.home}\\backup-keys`);
  assert.match(result.stdout, /datacube ledger-export --out <arquivo>/);
  assert.ok(box.calls().some(call => /^volume create datacube_ledger$/.test(call)));
  const secret = readFileSync(`${box.home}\\secrets\\pg_superuser_password`, 'utf8');
  assert.ok(!(result.stdout + result.stderr + box.calls().join('\n')).includes(secret));
});

test('Windows backup rejects a forced stop, running worker or nested keys and restarts services after tool failure', { skip }, () => {
  const box = installed();
  let before = box.calls().length;
  const killed = runPs(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: 'id-api=137' }, fakeDocker: true });
  assert.equal(killed.status, 1, killed.stdout + killed.stderr);
  assert.match(killed.stderr, /o serviço api não terminou limpo \(código 137\)/);
  let calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /run --rm -T --no-deps backup/.test(call)));
  assert.ok(calls.some(call => / up -d --wait --wait-timeout 300$/.test(call)));

  before = box.calls().length;
  const failed = runPs(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'run --rm -T --no-deps backup backup' }, fakeDocker: true });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /o backup falhou \(código 1\); nada foi mantido e os serviços foram reiniciados/);
  calls = box.calls().slice(before);
  assert.ok(find(calls, / up -d --wait --wait-timeout 300$/) > find(calls, /run --rm -T --no-deps backup backup$/));

  before = box.calls().length;
  const worker = runPs(['backup'], { env: { ...box.environment, FAKE_PS_RUNNING: `${running} worker`, FAKE_STOP_NO_EFFECT: 'worker' }, fakeDocker: true });
  assert.equal(worker.status, 1);
  assert.match(worker.stderr, /o serviço worker continua no ar depois do stop/);
  assert.ok(!box.calls().slice(before).some(call => /run --rm -T --no-deps backup/.test(call)));

  const inside = runPs(['backup', '--dir', `${box.dir}\\dados`, '--keys-dir', `${box.dir}\\dados\\chaves`], { env: box.environment, fakeDocker: true });
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /as chaves nunca entram no pacote de dados|não pode ficar dentro/);
  const empty = sandbox();
  const missing = runPs(['backup'], { env: empty.environment, fakeDocker: true });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /não há instalação em .* \(rode "up" antes\)/);
});

test('Windows exports the live ledger and warns that purge preserves its external volume', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const exported = runPs(['ledger-export'], { env: box.environment, fakeDocker: true });
  assert.equal(exported.status, 0, exported.stdout + exported.stderr);
  const calls = box.calls().slice(before);
  assert.ok(calls.some(call => / run --rm -T --no-deps backup ledger-export$/.test(call)));
  assert.ok(!calls.some(call => / stop /.test(call)));
  const purged = runPs(['purge', '--yes'], { env: { ...box.environment, FAKE_VOLUME_NAMES: 'datacube_ledger' }, fakeDocker: true });
  assert.equal(purged.status, 0, purged.stdout + purged.stderr);
  assert.match(purged.stdout, /O volume do ledger de exclusão \(datacube_ledger\) foi MANTIDO de propósito/);
  assert.ok(!box.calls().some(call => /volume rm/.test(call)));
  assert.ok(box.calls().some(call => / --profile tools down --volumes --remove-orphans$/.test(call)));
});

test('Windows ledger-export validates options and names before copying the ledger outside Docker', { skip }, () => {
  const box = installed();
  const plain = runPs(['ledger-export'], { env: box.environment, fakeDocker: true });
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(ledgerLines(box).at(-1), /^ledger-export\|[^|]*\/home\/ledger-export\|\|\|$/);
  const out = runCmd(['ledger-export', '--out', `${box.dir}\\guardar\\ledger-datacube.ndjson`], { env: box.environment, fakeDocker: true });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(ledgerLines(box).at(-1), /^ledger-export\|[^|]*\/guardar\|ledger-datacube\.ndjson\|\|$/);
  assert.ok(existsSync(`${box.dir}\\guardar`));
  assert.equal(runPs(['ledger-export', '--nada'], { env: box.environment, fakeDocker: true }).status, 1);
  const odd = runPs(['ledger-export', '--out', `${box.dir}\\guardar\\estranho nome.ndjson`], { env: box.environment, fakeDocker: true });
  assert.equal(odd.status, 1);
  assert.match(odd.stderr, /nome de arquivo de ledger inválido/);
});

test('Windows backup rejects incomplete stops and storage exit code 137', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  const failed = runPs(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'stop -t 60 api$' }, fakeDocker: true });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /não consegui parar o serviço api \(o docker compose stop falhou\)/);
  const noEffect = runPs(['backup'], { env: { ...box.environment, FAKE_STOP_NO_EFFECT: 'api' }, fakeDocker: true });
  assert.equal(noEffect.status, 1);
  assert.match(noEffect.stderr, /o serviço api continua no ar depois do stop/);
  const killed = runPs(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: 'id-polaris=137' }, fakeDocker: true });
  assert.equal(killed.status, 1);
  assert.match(killed.stderr, /o serviço polaris foi morto à força \(código 137\)/);
  assert.ok(!box.calls().slice(before).some(call => /run --rm -T --no-deps backup backup$/.test(call)), 'the tool did not rotate in any of these refusals.');
  const graceful = runPs(['backup'], { env: { ...box.environment, FAKE_INSPECT_CODES: 'id-polaris=143 id-seaweedfs=143' }, fakeDocker: true });
  assert.equal(graceful.status, 0, graceful.stdout + graceful.stderr);

  const noUp = runPs(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'up -d --wait --wait-timeout 300$', DATACUBE_PROXY_TIMEOUT: '0' }, fakeDocker: true });
  assert.equal(noUp.status, 3, 'DAT-154: backup done, reconnect failed');
  assert.match(noUp.stderr, /ATENÇÃO: os serviços NÃO subiram de novo/);
  assert.match(noUp.stderr, /foi gerado, mas a religação dos serviços demorou\/falhou.*código de saída 3/);
  const noUpBadTool = runPs(['backup'], { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'up -d --wait --wait-timeout 300$|backup backup$', DATACUBE_PROXY_TIMEOUT: '0' }, fakeDocker: true });
  assert.equal(noUpBadTool.status, 1);
  assert.match(noUpBadTool.stderr, /o backup falhou \(código 1\), nada foi mantido e os serviços NÃO voltaram sozinhos/);
  assert.ok(!existsSync(`${box.home}\\.operacao.lock`), 'The lock was released even in the faults');
});

test('Windows serializes backup and startup and releases the operation lock on completion', { skip }, () => {
  const box = installed();
  const lock = `${box.home}\\.operacao.lock`;
  assert.ok(!existsSync(lock), 'the up release the lock on completion');
  // A secure part process the lock as backup would hold: file open without sharing, deleted on closing.
  const holder = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', `$s = New-Object System.IO.FileStream('${lock}', 'OpenOrCreate', 'ReadWrite', 'None', 4096, 'DeleteOnClose'); Start-Sleep -Seconds 60`], { stdio: 'ignore' });
  try {
    const started = Date.now();
    while (!existsSync(lock) && Date.now() - started < 20_000) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    assert.ok(existsSync(lock), 'the support process took the lock');
    const before = box.calls().length;
    const backup = runPs(['backup'], { env: box.environment, fakeDocker: true });
    assert.equal(backup.status, 1);
    assert.match(backup.stderr, /há outra operação do Datacube em andamento nesta pasta/);
    const up = runPs(['up'], { env: box.environment, fakeDocker: true });
    assert.equal(up.status, 1);
    assert.match(up.stderr, /há outra operação do Datacube em andamento nesta pasta/);
    assert.ok(!box.calls().slice(before).some(call => / stop /.test(call) || / up -d /.test(call)), 'no service has been touched');
  } finally {
    holder.kill();
  }
  // Release the lock (the support process is dead): the backup wheel and the lock disappears.
  const started = Date.now();
  let again = runPs(['backup'], { env: box.environment, fakeDocker: true });
  while (again.status !== 0 && Date.now() - started < 20_000) again = runPs(['backup'], { env: box.environment, fakeDocker: true });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.ok(!existsSync(lock));
});

test('Windows backup preserves ACLs on unrelated files and accepts empty or key-only directories', { skip }, () => {
  const box = installed();
  mkdirSync(`${box.dir}\\documentos`, { recursive: true });
  writeFileSync(`${box.dir}\\documentos\\contrato.pdf`, 'x');
  const aclBefore = aclEntries(`${box.dir}\\documentos`).join('\n');
  const refused = runPs(['backup', '--keys-dir', `${box.dir}\\documentos`], { env: box.environment, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /já existe e tem arquivos que não são chaves de backup \(por exemplo: contrato\.pdf\)/);
  assert.equal(aclEntries(`${box.dir}\\documentos`).join('\n'), aclBefore, 'the ACL folder did not change');
  assert.ok(!box.calls().some(call => / stop -t 60 /.test(call)), 'refused before stopping anything');
  mkdirSync(`${box.dir}\\so-chaves`, { recursive: true });
  writeFileSync(`${box.dir}\\so-chaves\\bk-20260101T000000Z-aaaa.keys.tar`, 'x');
  assert.equal(runPs(['backup', '--keys-dir', `${box.dir}\\so-chaves`], { env: box.environment, fakeDocker: true }).status, 0);
  // Folder only with backup keys is ours: it is only the current user, like the new one.
  assertOnlyCurrentUser(`${box.dir}\\so-chaves`);
  mkdirSync(`${box.dir}\\vazia`, { recursive: true });
  assert.equal(runPs(['backup', '--keys-dir', `${box.dir}\\vazia`], { env: box.environment, fakeDocker: true }).status, 0);
  assertOnlyCurrentUser(`${box.dir}\\vazia`);
});

test('Windows restore isolates the project and opens the gate only after completion', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  const before = box.calls().length;
  const result = runCmd(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Restauração CONCLUÍDA: tráfego ABERTO em http:\/\/127\.0\.0\.1:8471 \(projeto datacube-restore\)/);
  const calls = box.calls().slice(before);
  const compose = calls.filter(call => call.startsWith('compose '));
  assert.ok(compose.length > 10);
  // Only the export of the ORIGEM installation ledger (before everything) is from the `datacube` project; everything else is from the destination project.
  const ofSource = compose.filter(call => !call.includes('--project-name datacube-restore '));
  assert.deepEqual(ofSource.map(call => call.replace(/ -f \S+/, '')), ['compose --project-name datacube ps -q postgres', 'compose --project-name datacube run --rm -T --no-deps backup ledger-export']);
  assert.ok(calls.indexOf(ofSource[1]) < calls.findIndex(call => call.includes('--project-name datacube-restore ')), 'the origin ledger is exported before anything of destination');
  assert.match(result.stdout, /exportando o ledger de exclusão da instalação de origem \(datacube\)/);
  assert.ok(calls.some(call => /restore-finish finish .* --ledger-mode fresh$/.test(call)), 'the exported ledger is now certified as in day');  assert.ok(!calls.some(call => / down/.test(call) || /volume rm/.test(call)));
  const order = [
    / build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer$/, / run --rm -T --no-deps restore-finish gate-init --keys ok --plan rp-/, / up -d --wait --wait-timeout 300 postgres$/,
    / run --rm -T --no-deps restore restore-db$/, / run --rm -T --no-deps restore-finish gate-resolve database$/, / run --rm -T bootstrap$/,
    / run --rm -T --no-deps restore restore-volumes$/, / run --rm -T --no-deps idp-verify$/, / run --rm -T --no-deps restore-finish gate-resolve storage$/, / run --rm -T polaris-bootstrap$/,
    / up -d --wait --wait-timeout 300$/, / run --rm -T storage-init$/, / run --rm -T --no-deps restore-finish finish --manifest \/var\/lib\/datacube\/restore\/manifest.json --ledger-dir \/ledger-source --report-dir \/var\/lib\/datacube\/restore --plan rp-/,
    / run --rm -T --no-deps restore report-export$/, / run --rm -T --no-deps restore ledger-copy$/, / exec -T api node -e /,
  ];
  let last = -1;
  for (const pattern of order) {
    const position = find(calls, pattern);
    assert.ok(position > last, `passo ausente ou fora de ordem: ${pattern}\n${calls.join('\n')}`);
    last = position;
  }
  const home = `${box.home}\\restores\\datacube-restore`;
  assert.deepEqual(readdirSync(`${home}\\secrets`).sort(), [...secretFiles].sort());
  assert.equal(readFileSync(`${home}\\secrets\\app_password`, 'utf8'), 'valor-secreto-app_password');
  assert.equal(JSON.parse(readFileSync(`${home}\\installation.json`, 'utf8')).installationId, 'inst-0123456789abcdef');
  assert.ok(!existsSync(`${home}\\storage-client`) && !existsSync(`${home}\\BACKUP.json`));
  assert.ok(existsSync(`${box.home}\\secrets\\app_password`));
});

test('Windows restore fails closed without keys or a ledger and protects the active installation', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  let before = box.calls().length;
  const closed = runPs(restoreArgs(box, ['--ledger-volume', 'datacube_ledger_vazio']), { env: { ...box.environment, FAKE_COMPOSE_FAIL: 'restore-finish finish' }, fakeDocker: true });
  assert.equal(closed.status, 1, closed.stdout + closed.stderr);
  assert.match(closed.stdout, /Restauração INCOMPLETA: o tráfego continua FECHADO em http:\/\/127\.0\.0\.1:8471/);
  let calls = box.calls().slice(before);
  assert.ok(calls.some(call => /^volume create datacube_ledger_vazio$/.test(call)));
  assert.ok(calls.some(call => / run --rm -T --no-deps restore-finish gate-show$/.test(call)));
  assert.ok(!calls.some(call => /restore ledger-copy/.test(call)));
  // Volume chosen by the operator: does not export the origin again and the ledger goes as old.
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)));
  assert.ok(calls.some(call => /restore-finish finish .* --ledger-mode stale$/.test(call)));

  const noKeys = installed();
  fakeBackup(noKeys.dir, { withKeys: false });
  before = noKeys.calls().length;
  const missing = runPs(restoreArgs(noKeys), { env: noKeys.environment, fakeDocker: true });
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stderr, /SEM o arquivo de chaves/);
  calls = noKeys.calls().slice(before);
  assert.ok(!calls.some(call => / run | up /.test(call)));
  for (const forbidden of [/restore restore-db/, /restore restore-volumes/, /restore-finish finish/, /ledger-copy/]) assert.ok(!calls.some(call => forbidden.test(call)), `${forbidden}`);
  assert.ok(!existsSync(`${noKeys.home}/restores/datacube-restore`));

  const refuse = installed();
  fakeBackup(refuse.dir);
  const refused = (extra, env, pattern) => {
    const result = runPs(restoreArgs(refuse, extra), { env: { ...refuse.environment, ...env }, fakeDocker: true });
    assert.equal(result.status, 1, `${extra.join(' ')}\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  };
  refused(['--project', 'datacube'], {}, /o restore nunca roda sobre a instalação em uso/);
  refused(['--port', '8470'], {}, /é a da instalação em uso/);
  refused([], { FAKE_VOLUME_NAMES: 'datacube-restore_pgdata' }, /o volume datacube-restore_pgdata já existe/);
  refused([], { FAKE_CONTAINERS: 'abc123' }, /já há contêineres do projeto datacube-restore/);
  assert.ok(!refuse.calls().some(call => / run /.test(call) && /datacube-restore/.test(call)));

  const extra = installed();
  fakeBackup(extra.dir, { extra: true });
  const bad = runPs(restoreArgs(extra), { env: extra.environment, fakeDocker: true });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /entradas fora do esperado/);
  assert.ok(!existsSync(`${extra.home}\\restores`));
});

const finishCall = calls => calls.find(call => / restore-finish finish /.test(call));

test('Windows restore requires confirmation before using a stale ledger when export fails', { skip }, () => {
  const box = installed();
  fakeBackup(box.dir);
  const before = box.calls().length;
  const env = { ...box.environment, FAKE_COMPOSE_FAIL: 'backup ledger-export$' };
  const closed = runPs(restoreArgs(box), { env, fakeDocker: true });
  assert.equal(closed.status, 0, closed.stdout + closed.stderr);
  assert.match(closed.stdout, /Aviso: não consegui exportar o ledger da instalação de origem.*--accept-ledger-from <data>/);
  const first = finishCall(box.calls().slice(before));
  assert.match(first, / --ledger-mode stale$/);
  assert.ok(!/--accept-ledger-from/.test(first));
  const accepted = runPs(restoreArgs(box, ['--project', 'datacube-restore2', '--port', '8472', '--accept-ledger-from', '2026-10-20T08:00:00Z']), { env, fakeDocker: true });
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(finishCall(box.calls().slice(before).filter(call => call.includes('datacube-restore2'))), / --ledger-mode stale --accept-ledger-from 2026-10-20T08:00:00Z$/);

  // --ledger ARQUIVO: no export source; the file enters the restore volume before PostgreSQL and ledger-copy does not run.
  mkdirSync(`${box.dir}\\guardado`, { recursive: true });
  writeFileSync(`${box.dir}\\guardado\\ledger-datacube.ndjson`, '{}\n');
  const fileBefore = box.calls().length;
  const fromFile = runPs(restoreArgs(box, ['--project', 'datacube-restore3', '--port', '8473', '--ledger', `${box.dir}\\guardado\\ledger-datacube.ndjson`, '--accept-ledger-from', 'desconhecida']), { env: box.environment, fakeDocker: true });
  assert.equal(fromFile.status, 0, fromFile.stdout + fromFile.stderr);
  const calls = box.calls().slice(fileBefore);
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)));
  const load = find(calls, / run --rm -T --no-deps restore ledger-load$/);
  assert.ok(load > find(calls, /restore-finish gate-init/) && load < find(calls, / up -d --wait --wait-timeout 300 postgres$/));
  assert.ok(!calls.some(call => /restore ledger-copy/.test(call)));
  assert.match(finishCall(calls), /--ledger-dir \/ledger-source .* --ledger-mode stale --accept-ledger-from desconhecida$/);
  assert.match(ledgerLines(box).at(-1), /^ledger-load\|.*\|\|[^|]*\/guardado\|ledger-datacube\.ndjson$/);
  assert.ok(calls.some(call => /^volume create datacube-restore3_ledger$/.test(call)));

  const refusing = (extra, pattern) => {
    const result = runPs(restoreArgs(box, ['--project', 'recusa', ...extra]), { env: box.environment, fakeDocker: true });
    assert.equal(result.status, 1, `${extra.join(' ')}\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  };
  refusing(['--ledger', `${box.dir}\\nao-existe.ndjson`], /o arquivo de ledger .* não existe/);
  refusing(['--ledger', `${box.dir}\\guardado\\ledger-datacube.ndjson`, '--ledger-volume', 'x'], /use --ledger \(arquivo\) ou --ledger-volume, não os dois/);
});

test('Windows restore checks the source installation before trusting a fresh ledger', { skip }, () => {
  const box = installed();
  const before = box.calls().length;
  fakeBackup(box.dir, { installationId: 'inst-de-outra-maquina' });
  const other = runPs(restoreArgs(box), { env: box.environment, fakeDocker: true });
  assert.equal(other.status, 0, other.stdout + other.stderr);
  assert.match(other.stdout, /a instalação em uso \(datacube, id inst-[0-9a-f]+\) não é a que gerou este backup \(id inst-de-outra-maquina\)/);
  assert.match(other.stdout, /nada foi exportado.*--accept-ledger-from <data>/);
  const calls = box.calls().slice(before);
  assert.ok(!calls.some(call => /backup ledger-export/.test(call)), 'no export of wrong installation');
  assert.match(finishCall(calls), / --ledger-mode stale$/);

  const none = installed();
  fakeBackup(none.dir, { installationId: '' });
  const missingId = runPs(restoreArgs(none), { env: none.environment, fakeDocker: true });
  assert.equal(missingId.status, 0, missingId.stdout + missingId.stderr);
  assert.match(missingId.stdout, /id ausente no manifesto/);
  assert.match(finishCall(none.calls()), / --ledger-mode stale$/);
  assert.ok(!none.calls().some(call => /backup ledger-export/.test(call)));

  const same = installed();
  fakeBackup(same.dir);
  assert.equal(runPs(restoreArgs(same), { env: same.environment, fakeDocker: true }).status, 0);
  assert.ok(same.calls().some(call => /backup ledger-export/.test(call)));
  assert.match(finishCall(same.calls()), / --ledger-mode fresh$/);
});

test('Windows purge removes restore artifacts idempotently and protects user files', { skip }, () => {
  const box = sandbox();
  const home = `${box.dir}\\restaurada`;
  const env = { ...box.environment, DATACUBE_HOME: home };
  mkdirSync(`${home}\\report`, { recursive: true });
  mkdirSync(`${home}\\ledger-export`, { recursive: true });
  mkdirSync(`${home}\\secrets`, { recursive: true });
  writeFileSync(`${home}\\report\\reconciliation-report.json`, '{}');
  writeFileSync(`${home}\\installation.json`, '{"installationId":"inst-1"}');
  const first = runPs(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.ok(!existsSync(home), 'restored installation folder goes whole');
  assert.equal(runPs(['purge', '--yes'], { env, fakeDocker: true }).status, 0);
  mkdirSync(`${home}\\report`, { recursive: true });
  mkdirSync(`${home}\\ledger-export`, { recursive: true });
  const leftovers = runPs(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(leftovers.status, 0, leftovers.stdout + leftovers.stderr);
  assert.ok(!existsSync(home));
  mkdirSync(`${home}\\report`, { recursive: true });
  writeFileSync(`${home}\\meus-documentos.txt`, 'meu');
  const refused = runPs(['purge', '--yes'], { env, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /tem arquivos, mas nenhum marcador do Datacube/);
  assert.ok(existsSync(`${home}\\meus-documentos.txt`) && existsSync(`${home}\\report`));
});
