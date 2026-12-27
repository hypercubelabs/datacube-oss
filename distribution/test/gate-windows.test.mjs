// `datacube gate f1` (DAT-37), version PowerShell (datacube.ps1 and datacube.cmd), against a `docker.ps1` stunt: the same rules and texts of sh (gate.test.mjs).
// Only runs on Windows (PowerShell 5.1 is Windows). Signal interruption (Ctrl+C in the middle) is proved only in the sh version, where the stuntman can send the signal; here the
// cleaning runs on a try/finally, proved by the error paths (the API that does not go up, the step that fails).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertInOrder, gateSandbox, hasPowerShell, indexOfLine, runGatePs } from './lib/gate.mjs';
import { fakePs7Modules } from './lib/cli.mjs';
import { distribution } from './lib/load.mjs';

const skip = hasPowerShell ? false : 'precisa do Windows PowerShell';
const lite = name => new RegExp(`^create .* datacube-portao-teste node tests/f1/lite/index\\.ts ${name}( |$)`);
const compose = pattern => new RegExp(`^compose --project-name datacube -f \\S*compact\\.yaml ${pattern}`);
const detach = [/rm -sf idp-teste/, compose('up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$'), compose('up -d --wait --wait-timeout 180 api$')];
const gateDir = sandbox => join(sandbox.home, 'gate-f1');

/** A PowerShell process that holds an open file without sharing (such as CLI locks) until stopped. */
const holdFile = path => new Promise(resolve => {
  const script = `$f = New-Object System.IO.FileStream('${path}', [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); Write-Output "pid=$PID"; Start-Sleep -Seconds 120`;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.on('data', chunk => {
    const found = /pid=(\d+)/.exec(String(chunk));
    if (found) resolve({ pid: Number(found[1]), stop: () => child.kill() });
  });
});

test('PowerShell F1 lite restores the API before cleanup and returns partial status', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], sandbox);
  const lines = sandbox.lines();
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: PARCIAL \(backup não testado: o passo \(c\) pulado: backup ainda não instalado\)/);
  assert.doesNotMatch(result.stdout, /PASSOU/);
  assertInOrder(assert, lines, [
    /^info( |$)/, /^image inspect datacube-portao-teste/, /^build -q --label datacube\.gate-key=/,
    /^image inspect python@sha256:[a-f0-9]{64}$/, /^pull --platform linux\/amd64 python@sha256:[a-f0-9]{64}$/,
    /^volume create datacube-gate-code/, /^volume create datacube-gate-state/, /^volume create datacube-gate-shared/, /^volume create datacube-gate-vault/, /^volume create datacube-gate-worker/,
    /^run --rm --user 0 -v \S+:\/src:ro -v datacube-gate-code:\/code datacube-portao-teste sh -c/,
    /^run --rm --user 0 -v datacube-gate-code:\/code -w \/code\/platform node@sha256:[a-f0-9]{64} sh -c/,
    lite('prepare'),
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml up -d --wait --wait-timeout 180 idp-teste api/,
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$/,
    lite('seed'), lite('a'), lite('b'), lite('c-pular'),
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml rm -sf idp-teste/,
    compose('up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$'), compose('up -d --wait --wait-timeout 180 api$'),
    lite('cleanup'),
    /^volume rm -f datacube-gate-state/, /^volume rm -f datacube-gate-shared/, /^volume rm -f datacube-gate-vault/, /^volume rm -f datacube-gate-worker/, /^volume rm -f datacube-gate-ledger/,
  ]);
  assert.ok(!lines.some(line => /^volume rm .*datacube-gate-code/.test(line)));
  const lastUp = lines.filter(line => /^compose .* up -d .* api$/.test(line)).at(-1);
  assert.ok(lastUp && !/gate[\\/]f1\.yaml/.test(lastUp), lastUp);
  const creates = lines.filter(line => /^create /.test(line));
  assert.equal(creates.length, 6, 'prepare, seed, a, b, c-pular e cleanup');
  for (const line of creates) {
    assert.match(line, /--network datacube_internal /);
    assert.match(line, /-v \S*secrets:\/secrets:ro/);
    assert.match(line, /-v \/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
    assert.match(line, /-v datacube-gate-shared:\/shared -v datacube-gate-vault:\/vault /);
    assert.match(line, /-e F1_VAULT=\/vault/);
    assert.ok(!/:\/src/.test(line) && !/--privileged|--publish/.test(line));
  }
  const everything = readFileSync(sandbox.log, 'utf8');
  assert.match(everything, /chmod -R a\+rwX \/out\/lite/);
  assert.match(everything, /chmod a\+rw \/out\/suite\.json/);
  assert.doesNotMatch(everything, /chmod -R a\+rwX \/out( |\r?$)/m, 'never open whole folder');
  assert.ok(existsSync(join(sandbox.home, 'gate-f1', 'relatorio')));
  assert.match(result.stdout, /\(commit ([0-9a-f]{12}|desconhecido), (árvore limpa|ÁRVORE COM ALTERAÇÕES NÃO COMMITADAS: o resultado não vale para o commit|sem git[^)]*)\)/);
  assert.ok(!existsSync(join(sandbox.home, '.gate.lock')), 'the gate lock is not left');
});

test('PowerShell F1 lite restores the API and exits with code 1 when step A fails', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], sandbox, { viaCmd: true, env: { FAKE_GATE_FAIL: 'lite/index\\.ts a$' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: NÃO PASSOU/);
  assertInOrder(assert, lines, [lite('a'), lite('b'), lite('c-pular'), ...detach, lite('cleanup')]);
});

test('PowerShell F1 restores the API and removes test volumes on error', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], sandbox, { env: { FAKE_COMPOSE_FAIL: 'gate[\\\\/]f1\\.yaml up' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /a API não subiu com o emissor de teste/);
  assert.ok(indexOfLine(lines, lite('seed')) === -1);
  assertInOrder(assert, lines, [...detach, /^volume rm -f datacube-gate-state/]);
  assert.ok(!existsSync(join(sandbox.home, '.gate.lock')), 'The gate lock has been released');
});

test('PowerShell F1 reuses cached runtime images and aborts before changing the API if a pull fails', { skip }, () => {
  const present = gateSandbox();
  const done = runGatePs(['gate', 'f1', '--suite'], present, { env: { FAKE_GATE_RUNTIME_PRESENT: '1' } });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /Imagem do runtime Python do sandbox já presente/);
  assert.ok(!present.lines().some(line => /^pull /.test(line)));

  const broken = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], broken, { stub: true, env: { FAKE_PULL_FAIL: '1' } });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /não consegui baixar a imagem do runtime Python \(python@sha256:[a-f0-9]{64}\)/);
  assert.ok(!broken.lines().some(line => /up -d .*idp-teste|index\.ts (seed|prepare)/.test(line)), 'API was not recreated and nothing was sown');
});

test('PowerShell F1 supports --suite, --skip-c, --keep and --clean', { skip }, () => {
  const suite = gateSandbox();
  const ran = runGatePs(['gate', 'f1', '--suite', '--report-dir', join(suite.dir, 'rel')], suite);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /Resultado do portão F1: PASSOU \(dublê de backup e restore em uso: NÃO vale como evidência\)/);
  // With datacube.ps1 itself (without double) the summary is clean.
  const real = gateSandbox();
  const done = runGatePs(['gate', 'f1', '--suite'], real, { cli: 'real' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /Resultado do portão F1: PASSOU\. \(commit /);
  assert.doesNotMatch(done.stdout, /dublê/);
  const command = suite.lines().find(line => /^create .* sh -c node --test /.test(line));
  assert.ok(command && /--test-reporter=\.\/tests\/f1\/reporter\.mjs --test-reporter-destination=\/state\/suite\.json tests\/f1\/sec-\*\.test\.ts/.test(command));
  assert.ok(indexOfLine(suite.lines(), lite('a')) === -1);

  const kept = gateSandbox();
  const skipped = runGatePs(['gate', 'f1', '--lite', '--skip-c', '--keep'], kept);
  assert.equal(skipped.status, 3, skipped.stdout + skipped.stderr);
  assert.match(skipped.stdout, /PARCIAL \(backup não testado: o passo \(c\) pulado a pedido \(--skip-c\)\)/);
  assert.ok(kept.lines().some(line => /index\.ts c-pular pulado a pedido \(--skip-c\)$/.test(line)));
  assert.ok(indexOfLine(kept.lines(), lite('cleanup')) === -1);
  assert.ok(!kept.lines().some(line => /^volume rm /.test(line)));

  const clean = gateSandbox();
  const cleaned = runGatePs(['gate', 'f1', '--clean'], clean, { env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.equal(cleaned.status, 0, cleaned.stdout + cleaned.stderr);
  // The API returns to normal and only then the data comes out.
  assertInOrder(assert, clean.lines(), [...detach, lite('cleanup')]);
  assert.ok(indexOfLine(clean.lines(), lite('seed')) === -1);
});

test('PowerShell F1 cleanup removes artifacts left by an interrupted step C', { skip }, () => {
  const sandbox = gateSandbox();
  for (const name of ['backups/bk-1', 'chaves', 'restore/secrets', 'guardado', 'log', 'relatorio']) mkdirSync(join(gateDir(sandbox), name), { recursive: true });
  writeFileSync(join(gateDir(sandbox), 'chaves', 'bk-1.keys.tar'), 'segredo');
  // The marker is what the gate leaves when starting the step (c): it authorizes erasing the project <project>-gate by label.
  writeFileSync(join(gateDir(sandbox), 'restaurada.marcador'), 'abc123');
  const result = runGatePs(['gate', 'f1', '--clean'], sandbox, { env: { FAKE_GATE_RESTORED_LEFT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const name of ['backups', 'chaves', 'restore', 'guardado', 'log']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} foi apagado`);
  assert.ok(existsSync(join(gateDir(sandbox), 'relatorio')), 'report is not deleted');
  assert.ok(!existsSync(join(gateDir(sandbox), 'restaurada.marcador')), 'the marker exits along with the project');
  assertInOrder(assert, lines, [lite('cleanup'), /^rm -f id-restaurada$/, /^network rm id-rede-restaurada$/, /^volume rm -f datacube-gate_pgdata$/, /^volume rm -f datacube-gate_ledger$/]);
  assert.ok(!lines.some(line => /^volume rm .*datacube_ledger/.test(line)), 'installation ledger is never deleted');
});

test('PowerShell F1 cleanup preserves projects without a gate marker', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--clean'], sandbox, { env: { FAKE_GATE_RESTORED_LEFT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /existe o projeto datacube-gate, mas o portão não o criou \(sem o marcador .*restaurada\.marcador\): não toquei nele/);
  assert.ok(!lines.some(line => /^(rm -f id-restaurada|network rm|volume rm -f datacube-gate_pgdata)/.test(line)), 'none of the project has been deleted');
  assert.ok(lines.some(line => /^volume rm -f datacube-gate-state/.test(line)), 'the rest of the cleaning follows');
});

test('PowerShell warns about abandoned test issuers except during gate-managed backups', { skip }, () => {
  const sandbox = gateSandbox();
  const environment = { FAKE_GATE_SERVICES_UP: '1', FAKE_GATE_IDP_LEFT: '1' };
  const backup = runGatePs(['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')], sandbox, { cli: 'real', env: environment });
  const exported = runGatePs(['ledger-export'], sandbox, { cli: 'real', env: environment });
  const restore = runGatePs(['restore', join(sandbox.dir, 'nao-existe')], sandbox, { cli: 'real', env: environment });
  for (const [name, result] of [['backup', backup], ['ledger-export', exported], ['restore', restore]]) {
    assert.match(result.stderr, /AVISO: sobrou o emissor de teste \(idp-teste\)/, `${name}: ${result.stderr}`);
    assert.match(result.stderr, /datacube gate f1 --clean/, name);
  }
  const child = runGatePs(['ledger-export'], sandbox, { cli: 'real', env: { ...environment, DATACUBE_LOCK_HOLDER: String(process.pid) } });
  assert.doesNotMatch(child.stderr, /AVISO: sobrou/);
});

test('PowerShell F1 validates the installation and options before changing anything', { skip }, () => {
  const none = gateSandbox();
  const bare = runGatePs(['gate', 'f1', '--lite'], { ...none, home: join(none.dir, 'vazio') });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /não há instalação em .*vazio \(rode "up" antes\)/);
  assert.ok(!none.lines().some(line => /^(create|volume|build)/.test(line)));
  const sandbox = gateSandbox();
  assert.equal(runGatePs(['gate', 'f1'], sandbox).status, 64);
  assert.equal(runGatePs(['gate'], sandbox).status, 64);
  const unknown = runGatePs(['gate', 'f1', '--lite', '--tudo'], sandbox);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /opção desconhecida para gate f1: --tudo/);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build)/.test(line)));
});

test('PowerShell F1 resolves relative report directories before calling Docker', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--suite', '--report-dir', 'saida-relativa'], sandbox, { cwd: sandbox.dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const copy = sandbox.lines().find(line => /^run --rm --user 0 -v datacube-gate-state:\/state:ro -v \S+:\/out /.test(line));
  const mount = /-v (\S+):\/out /.exec(copy)[1];
  assert.match(mount, /^[A-Za-z]:[\\/]/, `montagem absoluta: ${mount}`);
  assert.match(mount, /[\\/]saida-relativa$/);
  assert.ok(existsSync(join(sandbox.dir, 'saida-relativa')));
});

test('PowerShell F1 lite verifies an isolated restore and removes the restored installation', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], sandbox, { stub: true });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: PASSOU \(dublê de backup e restore em uso: NÃO vale como evidência\)/);
  assertInOrder(assert, lines, [
    lite('a'), lite('b'), lite('c-semear'),
    /^STUB backup --dir \S+ --keys-dir \S+ \| EXTRA=\S*gate[\\/]f1\.yaml \|/,
    /index\.ts c-fato o backup terminou .* ok$/, lite('c-depois'),
    /^STUB ledger-export --out \S*guardado[\\/]ledger\.ndjson \|/,
    /index\.ts c-fato o ledger de exclusão foi guardado em arquivo, .* ok$/,
    /^STUB restore \S+bk-20261022T120000Z-abcd --keys \S+bk-20261022T120000Z-abcd\.keys\.tar --project datacube-gate --port 8471 --home \S+ \| EXTRA=vazio \|/,
    /index\.ts c-fato o restore terminou com o tráfego aberto .* ok$/,
    /index\.ts c-fato o restore exportou sozinho o ledger da instalação de origem antes de tudo .* ok$/,
    /index\.ts c-fato o tráfego nasceu fechado .* só abriu no fim, .* ok$/,
    /^create .* --network datacube-gate_internal .* -v \S*restore[\\/]secrets:\/secrets:ro -v datacube-gate_storage_client:\/storage-client:ro .* node tests\/f1\/lite\/index\.ts c-verificar$/,
    /^STUB purge --yes \| EXTRA=\S* \| PROJECT=datacube-gate \| HOME=\S*restore/,
    /^volume rm -f datacube-gate_ledger/, lite('c-fechar'), ...detach, lite('cleanup'),
  ]);
  for (const name of ['backups', 'chaves', 'restore', 'guardado', 'log']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} cannot be left`);
});

test('PowerShell F1 lite uses a dedicated ledger for backup, export and restore', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { DATACUBE_LEDGER_VOLUME: 'meu_ledger_de_verdade' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const stubs = lines.filter(line => /^STUB /.test(line));
  assert.deepEqual(stubs.map(line => /^STUB (\S+)/.exec(line)[1]), ['backup', 'ledger-export', 'restore', 'purge']);
  for (const line of stubs.filter(item => /^STUB (backup|ledger-export|restore) /.test(item))) assert.match(line, /\| LEDGER=datacube-gate-ledger \|/, line);
  assert.match(stubs.at(-1), /\| LEDGER=datacube-gate_ledger \|/);
  for (const line of stubs) {
    assert.doesNotMatch(line, /LEDGER=(datacube_ledger|meu_ledger_de_verdade) /, `the installation volume cannot reach the backup/restore gate: ${line}`);
    assert.match(line, /HOLDER=\d+$/, 'The son knows who the gate is that holds the lock');
  }
  assertInOrder(assert, lines, [/^volume rm -f datacube-gate-ledger$/, /^STUB backup /, /^STUB ledger-export /, /^STUB restore /, /^volume rm -f datacube-gate-ledger$/]);
  assert.ok(!lines.some(line => /^volume rm .*(datacube_ledger|meu_ledger_de_verdade)/.test(line)), 'installation ledger is never deleted');
});

test('PowerShell F1 lite fails step C on backup errors or incomplete restores', { skip }, () => {
  const failed = gateSandbox();
  const noBackup = runGatePs(['gate', 'f1', '--lite'], failed, { stub: true, env: { STUB_BACKUP_EXIT: '1' } });
  assert.equal(noBackup.status, 1, noBackup.stdout + noBackup.stderr);
  assert.ok(!failed.lines().some(line => /^STUB restore/.test(line)));
  assertInOrder(assert, failed.lines(), [/index\.ts c-fato o backup terminou falhou veja /, lite('c-fechar'), ...detach, lite('cleanup')]);
  assert.ok(existsSync(join(gateDir(failed), 'log', 'backup.txt')), 'The record of the failed remains');
  for (const name of ['backups', 'chaves', 'restore', 'guardado']) assert.ok(!existsSync(join(gateDir(failed), name)), `${name} cannot be left`);

  const incomplete = gateSandbox();
  const noRestore = runGatePs(['gate', 'f1', '--lite'], incomplete, { stub: true, env: { STUB_RESTORE_EXIT: '1' } });
  assert.equal(noRestore.status, 1, noRestore.stdout + noRestore.stderr);
  assert.ok(indexOfLine(incomplete.lines(), /index\.ts c-verificar$/) === -1);
  assertInOrder(assert, incomplete.lines(), [/index\.ts c-fato o restore terminou com o tráfego aberto falhou veja /, /^STUB purge --yes/, lite('c-fechar')]);
});

test('PowerShell F1 lite forwards --force only to restore', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGatePs(['gate', 'f1', '--lite', '--force'], sandbox, { stub: true });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(/^STUB restore .* --force \|/.test(lines.find(line => /^STUB restore/.test(line))));
  assert.ok(!/--force/.test(lines.find(line => /^STUB backup/.test(line))));
});

// --- PSModulePath of a pwsh 7 ------------------------------------------------------------------------------------------------------------------------

const withPowerShell7Modules = { PSModulePath: `${fakePs7Modules};${process.env.PSModulePath ?? ''}` };

test('PowerShell 7 module paths hide Get-FileHash and Select-String in Windows PowerShell 5.1', { skip }, () => {
  const probe = (environment) => spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', 'Get-FileHash -Algorithm SHA256 -LiteralPath $env:ComSpec | Out-Null'], { encoding: 'utf8', env: { ...process.env, ...environment } });
  assert.notEqual(probe(withPowerShell7Modules).status, 0, 'fixture should prevent loading of the Utility module');
  assert.equal(probe({ PSModulePath: '' }).status, 0);
});

test('PowerShell F1 handles inherited PowerShell 7 module paths through both entry points', { skip }, () => {
  const direct = gateSandbox();
  const first = runGatePs(['gate', 'f1', '--lite'], direct, { stub: true, env: withPowerShell7Modules });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.doesNotMatch(first.stdout + first.stderr, /Get-FileHash|Select-String|foi encontrado no m/);
  const viaCmd = gateSandbox();
  const second = runGatePs(['gate', 'f1', '--lite'], viaCmd, { stub: true, viaCmd: true, env: withPowerShell7Modules });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  // The gate.ps1 itself does not mention the two commands (only .NET).
  const source = readFileSync(`${distribution}cli/gate.ps1`, 'utf8').replace(/^\s*#.*$/gm, '').replace(/#.*$/gm, '');
  assert.doesNotMatch(source, /Get-FileHash|Select-String/);
  assert.match(source, /System\.Security\.Cryptography\.SHA256/);
});

// --- lock --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('PowerShell F1 rejects concurrent gates in the same directory', { skip }, async () => {
  const sandbox = gateSandbox();
  const other = await holdFile(join(sandbox.home, '.gate.lock'));
  let result;
  try {
    result = runGatePs(['gate', 'f1', '--lite'], sandbox);
  } finally {
    other.stop();
  }
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /já há um portão da F1 em andamento nesta pasta/);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build|compose|pull)/.test(line)), 'Nothing was touched, nothing was cleaned');
});

test('PowerShell F1 respects startup and backup locks', { skip }, async () => {
  const sandbox = gateSandbox();
  const other = await holdFile(join(sandbox.home, '.operacao.lock'));
  let result;
  try {
    result = runGatePs(['gate', 'f1', '--lite'], sandbox);
  } finally {
    other.stop();
  }
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /há outra operação do Datacube em andamento nesta pasta/);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build|compose|pull)/.test(line)));
});

test('PowerShell startup and backup respect gate locks except for the child backup', { skip }, async () => {
  const sandbox = gateSandbox();
  const holder = await holdFile(join(sandbox.home, '.gate.lock'));
  let up, backup, child, ledger;
  try {
    up = runGatePs(['up'], sandbox, { cli: 'real' });
    const backupArgs = ['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')];
    backup = runGatePs(backupArgs, sandbox, { cli: 'real', env: { FAKE_GATE_SERVICES_UP: '1' } });
    child = runGatePs(backupArgs, sandbox, { cli: 'real', env: { FAKE_GATE_SERVICES_UP: '1', DATACUBE_LOCK_HOLDER: String(holder.pid) } });
    ledger = runGatePs(['status'], sandbox, { cli: 'real' });
  } finally {
    holder.stop();
  }
  assert.equal(up.status, 1, up.stdout + up.stderr);
  assert.match(up.stderr, /há um portão da F1 em andamento nesta pasta/);
  assert.equal(backup.status, 1, backup.stdout + backup.stderr);
  assert.match(backup.stderr, /há um portão da F1 em andamento/);
  assert.doesNotMatch(child.stderr, /há um portão da F1 em andamento/);
  assert.doesNotMatch(ledger.stderr, /há um portão da F1 em andamento/, 'status is not barred');
});

test('PowerShell startup and status explain how to remove an abandoned test issuer', { skip }, () => {
  const status = runGatePs(['status'], gateSandbox(), { cli: 'real', env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.match(status.stderr, /AVISO: sobrou o emissor de teste \(idp-teste\) de um portão da F1 que não terminou/);
  assert.match(status.stderr, /datacube gate f1 --clean/);
  assert.doesNotMatch(runGatePs(['status'], gateSandbox(), { cli: 'real' }).stderr, /sobrou o emissor de teste/);
});

// --- closed list of variables changing what the CLI runs --------------------------------------------------------------------------------

test('PowerShell warns for allowed gate overrides and rejects unknown values', { skip }, () => {
  const sandbox = gateSandbox();
  const outsider = join(sandbox.dir, 'outro.yaml');
  writeFileSync(outsider, 'services: {}\n');
  const extra = runGatePs(['help'], sandbox, { cli: 'real', env: { DATACUBE_COMPOSE_EXTRA: outsider } });
  assert.equal(extra.status, 1, extra.stdout + extra.stderr);
  assert.match(extra.stderr, /DATACUBE_COMPOSE_EXTRA só aceita o complemento do portão/);
  const exact = runGatePs(['help'], sandbox, { cli: 'real', env: { DATACUBE_COMPOSE_EXTRA: join(distribution, 'compose', 'gate', '..', 'gate', 'f1.yaml') } });
  assert.equal(exact.status, 0, exact.stdout + exact.stderr);
  assert.match(exact.stderr, /AVISO: DATACUBE_COMPOSE_EXTRA ativa/);

  const program = join(sandbox.dir, 'meu-cli.ps1');
  writeFileSync(program, 'exit 0\n');
  const cli = runGatePs(['help'], sandbox, { cli: 'real', env: { DATACUBE_GATE_CLI: program } });
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /DATACUBE_GATE_CLI só aceita este datacube\.ps1/);
  const stub = runGatePs(['help'], sandbox, { stub: true });
  assert.equal(stub.status, 0, stub.stdout + stub.stderr);
  assert.match(stub.stderr, /AVISO: DATACUBE_GATE_CLI aponta para um dublê de teste/);
  const own = runGatePs(['help'], sandbox, { cli: 'real', env: { DATACUBE_GATE_CLI: join(distribution, 'cli', 'datacube.ps1') } });
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.doesNotMatch(own.stderr, /dublê/);
});
