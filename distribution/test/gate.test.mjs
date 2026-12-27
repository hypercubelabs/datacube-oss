// `datacube gate f1` (DAT-37), sh version, against a double `docker`: the ORDEM of what the gate does in the installation, what it undoes at the end (even when it fails or is
// interrupted) and the step (c), which calls datacube backup and restorare (DAT-35) and, while the backup is not installed, it is PULADO (and the result turns PARCIAL, never PASSOU).
// The tests/f1 code does not run here: it runs in the test container (portao-f1.yml); this file proves the shell that connects it to the installation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { assertInOrder, gateSandbox, hasShell, indexOfLine, runGateSh } from './lib/gate.mjs';

const skip = hasShell ? false : 'sem sh';
// Signal sent by the stuntman to the gate process (kill -s in his PID): only where the sh is real.
const skipSignals = skip || (process.platform === 'win32' && 'sinais entre processos do Git Bash não são confiáveis');
const lite = name => new RegExp(`^create .* datacube-portao-teste node tests/f1/lite/index\\.ts ${name}( |$)`);
const compose = (pattern) => new RegExp(`^compose --project-name datacube -f \\S*compact\\.yaml ${pattern}`);
const detach = [/rm -sf idp-teste/, compose('up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$'), compose('up -d --wait --wait-timeout 180 api$')];
const runtimeImage = /^image inspect python@sha256:[a-f0-9]{64}$/;
const gateDir = sandbox => join(sandbox.home, 'gate-f1');
const shellName = process.platform === 'win32' ? 'bash' : 'sh';
/** PID, from the point of view of the sh, of a process that has already ended (old lock). */
const deadPid = () => Number(spawnSync(shellName, ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim());
/** A live process whose PID the `kill -0` of sh sees (in Git Bash the Windows PID of process.pid is not worth to it). */
const livePid = () => new Promise(resolve => {
  const child = spawn(shellName, ['-c', 'echo $$; exec sleep 120'], { stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.once('data', chunk => resolve({ pid: Number(String(chunk).trim()), stop: () => child.kill() }));
});

test('F1 lite restores the API before cleanup and reports partial completion', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox);
  const lines = sandbox.lines();
  // Step (c) jumped is never "PASSOU": backup has not been tested.
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: PARCIAL \(backup não testado: o passo \(c\) pulado: backup ainda não instalado\)/);
  assert.doesNotMatch(result.stdout, /PASSOU/);
  assertInOrder(assert, lines, [
    /^info( |$)/, /^image inspect datacube-portao-teste/, /^build -q --label datacube\.gate-key=/,
    // The sandbox runtime image (pinned by digest on adapter.json) is downloaded before any test: without it all run ends at 503.
    runtimeImage, /^pull --platform linux\/amd64 python@sha256:[a-f0-9]{64}$/,
    /^volume create datacube-gate-code/, /^volume create datacube-gate-state/, /^volume create datacube-gate-shared/, /^volume create datacube-gate-vault/, /^volume create datacube-gate-worker/,
    /^run --rm --user 0 -v \S+:\/src:ro -v datacube-gate-code:\/code datacube-portao-teste sh -c/,
    /^run --rm --user 0 -v datacube-gate-code:\/code -w \/code\/platform node@sha256:[a-f0-9]{64} sh -c/,
    lite('prepare'),
    // The API is recreated with the complement of the gate (-f .../gate/f1.yaml), along with idp-teste.
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml up -d --wait --wait-timeout 180 idp-teste api/,
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$/,
    lite('seed'), lite('a'), lite('b'), lite('c-pular'),
    // The API returns to normal before the test data is deleted: the window in which it accepts the test emitter closes first.
    /^compose --project-name datacube -f \S*compact\.yaml -f \S*gate[\\/]f1\.yaml rm -sf idp-teste/,
    compose('up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway$'), compose('up -d --wait --wait-timeout 180 api$'),
    lite('cleanup'),
    /^volume rm -f datacube-gate-state/, /^volume rm -f datacube-gate-shared/, /^volume rm -f datacube-gate-vault/, /^volume rm -f datacube-gate-worker/, /^volume rm -f datacube-gate-ledger/,
  ]);
  // The volume of the code stays (it is the cache of node_modules); the state, keys and ledger of the gate exits.
  assert.ok(!lines.some(line => /^volume rm .*datacube-gate-code/.test(line)));
  // The last rise of the API does NOT take the complement of the gate.
  const lastUp = lines.filter(line => /^compose .* up -d .* api$/.test(line)).at(-1);
  assert.ok(lastUp && !/gate[\\/]f1\.yaml/.test(lastUp), lastUp);
  // Each test container: root user (Docker socket), own volumes, read-only secrets, no repository mount and installation network.
  const creates = lines.filter(line => /^create /.test(line));
  assert.equal(creates.length, 6, 'prepare, seed, a, b, c-pular e cleanup');
  for (const line of creates) {
    assert.match(line, /--network datacube_internal /);
    assert.match(line, /-v \S*secrets:\/secrets:ro/);
    assert.match(line, /-v \/var\/run\/docker\.sock:\/var\/run\/docker\.sock/);
    assert.match(line, /-v datacube-gate-code:\/code /);
    // The vault key is in a separate volume (/vault); the public JWKS in /shared.
    assert.match(line, /-v datacube-gate-shared:\/shared -v datacube-gate-vault:\/vault /);
    assert.match(line, /-e F1_VAULT=\/vault/);
    assert.ok(!/:\/src/.test(line), 'test container does not mount repository');
    assert.ok(!/--privileged|-p |--publish/.test(line), 'nothing privileged or published door');
  }
  assert.ok(lines.some(line => /^network connect datacube_storage /.test(line)));
  // Reports exit from the status volume to the requested folder, and only what was copied gets open permission (not the entire folder).
  assert.ok(lines.some(line => /^run --rm --user 0 -v datacube-gate-state:\/state:ro -v \S+:\/out datacube-portao-teste sh -c/.test(line)), 'copys reports');
  const everything = readFileSync(sandbox.log, 'utf8');
  assert.match(everything, /chmod -R a\+rwX \/out\/lite/);
  assert.match(everything, /chmod a\+rw \/out\/suite\.json/);
  assert.doesNotMatch(everything, /chmod -R a\+rwX \/out( |$)/m, 'never open whole folder');
  assert.ok(existsSync(join(sandbox.home, 'gate-f1', 'relatorio')));
  // The commit and the state of the tree go in the summary; the gate lock does not remain.
  assert.match(result.stdout, /\(commit ([0-9a-f]{12}|desconhecido), (árvore limpa|ÁRVORE COM ALTERAÇÕES NÃO COMMITADAS: o resultado não vale para o commit|sem git[^)]*)\)/);
  assert.ok(!existsSync(join(sandbox.home, '.gate.lock')));
});

test('F1 reuses cached runtime images and aborts before changing the API if a pull fails', { skip }, () => {
  const present = gateSandbox();
  const done = runGateSh(['gate', 'f1', '--suite'], present, { env: { FAKE_GATE_RUNTIME_PRESENT: '1' } });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /Imagem do runtime Python do sandbox já presente/);
  assert.ok(!present.lines().some(line => /^pull /.test(line)), 'no pull when image exists');

  const broken = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], broken, { stub: true, env: { FAKE_PULL_FAIL: '1' } });
  const lines = broken.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /não consegui baixar a imagem do runtime Python \(python@sha256:[a-f0-9]{64}\)/);
  assert.ok(!lines.some(line => /up -d .*idp-teste|index\.ts (seed|prepare)/.test(line)), 'API was not recreated and nothing was sown');
});

test('F1 suite can pass without step C and flags simulated CLI results as inadmissible evidence', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--suite', '--report-dir', join(sandbox.dir, 'rel')], sandbox);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: PASSOU \(dublê de backup e restore em uso: NÃO vale como evidência\)/);
  // With datacube.sh itself (without double) the summary is clean.
  const real = gateSandbox();
  const done = runGateSh(['gate', 'f1', '--suite'], real, { cli: 'real' });
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /Resultado do portão F1: PASSOU\. \(commit /);
  assert.doesNotMatch(done.stdout, /dublê/);
});

test('F1 lite continues cleanup and exits with code 1 when step A fails', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { env: { FAKE_GATE_FAIL: 'lite/index\\.ts a$' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: NÃO PASSOU/);
  assertInOrder(assert, lines, [lite('a'), lite('b'), lite('c-pular'), ...detach, lite('cleanup')]);
});

test('F1 restores the API and removes test volumes if test issuer startup fails', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { env: { FAKE_COMPOSE_FAIL: 'gate[\\\\/]f1\\.yaml up' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /a API não subiu com o emissor de teste/);
  assert.ok(indexOfLine(lines, lite('seed')) === -1, 'without the API with the emitter, nothing is sown');
  assertInOrder(assert, lines, [...detach, /^volume rm -f datacube-gate-state/]);
});

test('F1 lite reports partial completion for --skip-c and retains data with --keep', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite', '--skip-c', '--keep'], sandbox);
  const lines = sandbox.lines();
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /PARCIAL \(backup não testado: o passo \(c\) pulado a pedido \(--skip-c\)\)/);
  assert.ok(lines.some(line => /index\.ts c-pular pulado a pedido \(--skip-c\)$/.test(line)));
  assert.ok(indexOfLine(lines, lite('cleanup')) === -1, '--keep does not delete test data');
  assert.ok(!lines.some(line => /^volume rm /.test(line)), '--keep does not delete status volumes');
  // The API is back to normal anyway.
  assertInOrder(assert, lines, detach);
});

test('F1 cleanup restores the API before deleting data and avoids unnecessary recreation', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--clean'], sandbox);
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Pronto: nada de teste ficou na instalação/);
  assert.ok(indexOfLine(lines, lite('cleanup')) >= 0);
  for (const step of ['seed', 'a', 'b']) assert.ok(indexOfLine(lines, lite(step)) === -1);
  assert.ok(!lines.some(line => /rm -sf idp-teste|up -d .* api$/.test(line)), 'API not recreated');
  assert.ok(!lines.some(line => /index\.ts (c-|cleanup).*pulado/.test(line)));
  // With a idp-teste left over (port that died in the middle), the API returns to normal and only then the data comes out.
  const left = gateSandbox();
  const cleaned = runGateSh(['gate', 'f1', '--clean'], left, { env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.equal(cleaned.status, 0, cleaned.stdout + cleaned.stderr);
  assertInOrder(assert, left.lines(), [...detach, lite('cleanup')]);
});

test('F1 cleanup removes artifacts left by an interrupted step C', { skip }, () => {
  const sandbox = gateSandbox();
  for (const name of ['backups/bk-1', 'chaves', 'restore/secrets', 'guardado', 'log', 'relatorio']) mkdirSync(join(gateDir(sandbox), name), { recursive: true });
  writeFileSync(join(gateDir(sandbox), 'chaves', 'bk-1.keys.tar'), 'segredo');
  // The marker is what the gate leaves when starting the step (c): it authorizes erasing the project <project>-gate by label.
  writeFileSync(join(gateDir(sandbox), 'restaurada.marcador'), 'abc123');
  const result = runGateSh(['gate', 'f1', '--clean'], sandbox, { env: { FAKE_GATE_RESTORED_LEFT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const name of ['backups', 'chaves', 'restore', 'guardado', 'log']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} foi apagado`);
  assert.ok(existsSync(join(gateDir(sandbox), 'relatorio')), 'report is not deleted');
  assert.ok(!existsSync(join(gateDir(sandbox), 'restaurada.marcador')), 'the marker exits along with the project');
  assertInOrder(assert, lines, [lite('cleanup'), /^rm -f id-restaurada$/, /^network rm id-rede-restaurada$/, /^volume rm -f datacube-gate_pgdata$/, /^volume rm -f datacube-gate_ledger$/]);
  // Never touches the installation design or the volume of her ledger.
  assert.ok(!lines.some(line => /^volume rm .*datacube_ledger/.test(line)), 'installation ledger is never deleted');
  assert.ok(lines.filter(line => /label=com\.docker\.compose\.project=/.test(line) && /^(ps|network ls|volume ls) /.test(line)).every(line => /project=datacube(-gate)?( |$)/.test(line)));
});

test('F1 cleanup preserves projects without a gate marker', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--clean'], sandbox, { env: { FAKE_GATE_RESTORED_LEFT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /existe o projeto datacube-gate, mas o portão não o criou \(sem o marcador .*restaurada\.marcador\): não toquei nele/);
  assert.ok(!lines.some(line => /^(rm -f id-restaurada|network rm|volume rm -f datacube-gate_pgdata)/.test(line)), 'none of the project has been deleted');
  assert.ok(lines.some(line => /^volume rm -f datacube-gate-state/.test(line)), 'the rest of the cleaning follows');
});

test('F1 validates the installation and options before making changes', { skip }, () => {
  const none = gateSandbox();
  const bare = runGateSh(['gate', 'f1', '--lite'], { ...none, home: join(none.dir, 'vazio') });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /não há instalação em .*vazio \(rode "up" antes\)/);
  assert.ok(!none.lines().some(line => /^(create|volume|build|compose)/.test(line)));

  const sandbox = gateSandbox();
  const usage = runGateSh(['gate', 'f1'], sandbox);
  assert.equal(usage.status, 64);
  assert.match(usage.stderr, /uso: datacube gate f1 --lite \| --suite/);
  assert.equal(runGateSh(['gate'], sandbox).status, 64);
  const unknown = runGateSh(['gate', 'f1', '--lite', '--tudo'], sandbox);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /opção desconhecida para gate f1: --tudo/);
  assert.equal(runGateSh(['gate', 'f1', '--lite', '--report-dir'], sandbox).status, 1);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build)/.test(line)));
});

test('F1 warns about low available RAM without blocking', { skip }, () => {
  const sandbox = gateSandbox({ facts: { host_available_mib: '1500' } });
  const result = runGateSh(['gate', 'f1', '--lite', '--skip-c'], sandbox);
  assert.equal(result.status, 3, result.stdout + result.stderr);
  assert.match(result.stdout, /Aviso: RAM disponível 1,5 GiB\. O portão usa até 1,5 GiB a mais/);
  assert.match(result.stdout, /use --skip-c/);
});

test('F1 resolves relative report directories before calling Docker', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--suite', '--report-dir', 'saida-relativa'], sandbox, { cwd: sandbox.dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const copy = sandbox.lines().find(line => /^run --rm --user 0 -v datacube-gate-state:\/state:ro -v \S+:\/out /.test(line));
  const mount = /-v (\S+):\/out /.exec(copy)[1];
  assert.match(mount, /^(\/|[A-Za-z]:)/, `montagem absoluta: ${mount}`);
  assert.match(mount, /[\\/]saida-relativa$/);
  assert.ok(existsSync(join(sandbox.dir, 'saida-relativa')));
});

test('F1 lite verifies a backup in an isolated installation and cleans up', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: PASSOU \(dublê de backup e restore em uso: NÃO vale como evidência\)/);
  assertInOrder(assert, lines, [
    lite('a'), lite('b'), lite('c-semear'),
    /^STUB backup --dir \S+ --keys-dir \S+ \| EXTRA=\S*gate[\\/]f1\.yaml \|/,
    /index\.ts c-fato o backup terminou .* ok$/,
    lite('c-depois'),
    /^STUB ledger-export --out \S*guardado[\\/]ledger\.ndjson \|/,
    /index\.ts c-fato o ledger de exclusão foi guardado em arquivo, .* ok$/,
    // The restor goes without the complement of the gate, to another project, door and folder.
    /^STUB restore \S+bk-20261022T120000Z-abcd --keys \S+bk-20261022T120000Z-abcd\.keys\.tar --project datacube-gate --port 8471 --home \S+ \| EXTRA=vazio \|/,
    /index\.ts c-fato o restore terminou com o tráfego aberto .* ok$/,
    // From the exit of the restor: the origin ledger was exported first of all and the traffic was born closed and only opened at the end.
    /index\.ts c-fato o restore exportou sozinho o ledger da instalação de origem antes de tudo .* ok$/,
    /index\.ts c-fato o tráfego nasceu fechado .* só abriu no fim, .* ok$/,
    // The DENTRO conference wheel of the restored installation: the network, the secrets and the storage are hers.
    /^create .* --network datacube-gate_internal .* -v \S*restore[\\/]secrets:\/secrets:ro -v datacube-gate_storage_client:\/storage-client:ro .* node tests\/f1\/lite\/index\.ts c-verificar$/,
    /^STUB purge --yes \| EXTRA=\S* \| PROJECT=datacube-gate \| HOME=\S*restore/,
    /^volume rm -f datacube-gate_ledger/,
    lite('c-fechar'), ...detach, lite('cleanup'),
  ]);
  const restore = lines.find(line => /^STUB restore/.test(line));
  assert.ok(!restore.includes(`--project datacube `) && !restore.includes('--port 8470'), 'never on the installation in use');
  // Nothing of the step (c) left on the disk: copy of the data and secrets, ledger exported and records (the round passed clean).
  for (const name of ['backups', 'chaves', 'restore', 'guardado', 'log']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} cannot be left`);
});

test('F1 lite uses a dedicated ledger for backup, export and restore', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { DATACUBE_LEDGER_VOLUME: 'meu_ledger_de_verdade' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const stubs = lines.filter(line => /^STUB /.test(line));
  assert.deepEqual(stubs.map(line => /^STUB (\S+)/.exec(line)[1]), ['backup', 'ledger-export', 'restore', 'purge']);
  for (const line of stubs.filter(item => /^STUB (backup|ledger-export|restore) /.test(item))) assert.match(line, /\| LEDGER=datacube-gate-ledger \|/, line);
  // The purge of the restored sees the ledger DELA (which it maintains), never the installation.
  assert.match(stubs.at(-1), /\| LEDGER=datacube-gate_ledger \|/);
  for (const line of stubs) {
    assert.doesNotMatch(line, /LEDGER=(datacube_ledger|meu_ledger_de_verdade) /, `the installation volume cannot reach the backup/restore gate: ${line}`);
    assert.match(line, /HOLDER=\d+$/, 'The son knows who the gate is that holds the lock');
  }
  // The gate ledger is born zeroed and leaves at the end; the installation is never erased.
  assertInOrder(assert, lines, [/^volume rm -f datacube-gate-ledger$/, /^STUB backup /, /^STUB ledger-export /, /^STUB restore /, /^volume rm -f datacube-gate-ledger$/]);
  assert.ok(!lines.some(line => /^volume rm .*(datacube_ledger|meu_ledger_de_verdade)/.test(line)), 'installation ledger is never deleted');
  assert.ok(!lines.some(line => /^(run|create) .*(datacube_ledger|meu_ledger_de_verdade)/.test(line)), 'no gate container mounts the installation ledger');
});

test('F1 lite skips restore and cleans up when backup fails', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { STUB_BACKUP_EXIT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Resultado do portão F1: NÃO PASSOU/);
  assert.ok(!lines.some(line => /^STUB restore/.test(line)), 'no backup there is no restare');
  assertInOrder(assert, lines, [/index\.ts c-fato o backup terminou falhou veja /, lite('c-fechar'), ...detach, lite('cleanup')]);
  assert.ok(existsSync(join(gateDir(sandbox), 'log', 'backup.txt')), 'The record of the failed remains');
  for (const name of ['backups', 'chaves', 'restore', 'guardado']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} cannot be left`);
});

test('F1 lite fails step C and removes incomplete restores', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { STUB_RESTORE_EXIT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(indexOfLine(lines, /index\.ts c-verificar$/) === -1, 'incomplete restare: nothing to check inside');
  assertInOrder(assert, lines, [/index\.ts c-fato o restore terminou com o tráfego aberto falhou veja /, /^STUB purge --yes/, lite('c-fechar')]);
});

test('F1 lite calls the repository CLI for the step C backup', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { cli: 'real' });
  const lines = sandbox.lines();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /pulado: backup ainda não instalado/);
  assert.match(result.stdout + result.stderr, /o PostgreSQL não está no ar/);
  assertInOrder(assert, lines, [lite('c-semear'), /index.ts c-fato o backup terminou falhou veja /, lite('c-fechar'), ...detach, lite('cleanup')]);
  assert.ok(!lines.some(line => /run --rm -T --no-deps backup backup/.test(line)), 'without PostgreSQL nothing was stopped or copied');
  // The backup of the actual CLI, the gate child, is not barred by the gate lock (the absent PostgreSQL is that the refusal).
  assert.doesNotMatch(result.stdout + result.stderr, /há um portão da F1 em andamento/);
});

test('F1 lite forwards --force only to restore', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite', '--force'], sandbox, { stub: true });
  const lines = sandbox.lines();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(/^STUB restore .* --force \|/.test(lines.find(line => /^STUB restore/.test(line))));
  assert.ok(!/--force/.test(lines.find(line => /^STUB backup/.test(line))));
});

test('F1 reports cleanup errors and still removes volumes', { skip }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { FAKE_GATE_FAIL: 'index\\.ts cleanup$' } });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /não consegui apagar todos os dados de teste\. Rode "datacube gate f1 --clean"/);
  assert.doesNotMatch(result.stderr, /not found/);
  assertInOrder(assert, sandbox.lines(), [lite('cleanup'), /^volume rm -f datacube-gate-state/]);
});

// ---interruption ------------------------------------------------------------------------------------------------------------------------------------

for (const [signal, code] of [['TERM', 143], ['INT', 130], ['HUP', 129]]) {
  test(`F1 restores the API before deleting data on ${signal}`, { skip: skipSignals }, () => {
    const sandbox = gateSandbox();
    const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { FAKE_GATE_SIGNAL: `${signal}|index\\.ts b$`, FAKE_GATE_SIGNAL2: 'TERM|index\\.ts cleanup$' } });
    const lines = sandbox.lines();
    assert.equal(result.status, code, result.stdout + result.stderr);
    assert.ok(indexOfLine(lines, lite('c-semear')) === -1 && indexOfLine(lines, lite('c-pular')) === -1, 'The script stopped where the signal came from.');
    // The window closes first (the API returns to normal); the second signal, which arrives with the cleaning of the current data, does not cut it: the volumes are still deleted.
    assertInOrder(assert, lines, [lite('b'), ...detach, lite('cleanup'), /^volume rm -f datacube-gate-state/, /^volume rm -f datacube-gate-vault/, /^volume rm -f datacube-gate-ledger/]);
    assert.ok(!existsSync(join(sandbox.home, '.gate.lock')), 'The lock has been released');
  });
}

test('F1 cleans up after interruption during step C', { skip: skipSignals }, () => {
  const sandbox = gateSandbox();
  const result = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { FAKE_GATE_SIGNAL: 'TERM|index\\.ts c-depois$', FAKE_GATE_RESTORED_LEFT: '1' } });
  const lines = sandbox.lines();
  assert.equal(result.status, 143, result.stdout + result.stderr);
  assert.ok(indexOfLine(lines, /^STUB backup /) >= 0, 'backup has run');
  for (const name of ['backups', 'chaves', 'restore', 'guardado']) assert.ok(!existsSync(join(gateDir(sandbox), name)), `${name} (data or secret copy) cannot be left`);
  assert.ok(existsSync(join(gateDir(sandbox), 'log')), 'records stay when the round is not finished clean');
  assert.ok(!existsSync(join(gateDir(sandbox), 'restaurada.marcador')), 'the marker created by the gate authorized cleaning and exited');
  assertInOrder(assert, lines, [lite('c-depois'), ...detach, lite('cleanup'), /^rm -f id-restaurada$/, /^network rm id-rede-restaurada$/, /^volume rm -f datacube-gate_pgdata$/]);
  assert.ok(!lines.some(line => /^volume rm .*datacube_ledger/.test(line)));
});

test('backup, ledger export and restore warn about artifacts left after SIGKILL', { skip: skipSignals }, () => {
  const sandbox = gateSandbox();
  // 1) The gate dies without being able to clean anything (SIGKILL in the middle of step b).
  const dead = runGateSh(['gate', 'f1', '--lite'], sandbox, { stub: true, env: { FAKE_GATE_SIGNAL: 'KILL|index\\.ts b$' } });
  assert.ok(dead.status === null || dead.status === 137, `The gate should have died by SIGKILL: ${dead.status}`);
  assert.ok(existsSync(join(sandbox.home, '.gate.lock')), 'the lock was left, of a process that no longer exists');
  assert.ok(indexOfLine(sandbox.lines(), lite('cleanup')) === -1, 'nada foi limpo');
  const mark = sandbox.lines().length;
  // 2) Backup, ledger-export and restor REAIS (the repository CLI, against Docker's stuntman) warn without refusing for it.
  const environment = { FAKE_GATE_SERVICES_UP: '1', FAKE_GATE_IDP_LEFT: '1' };
  const backup = runGateSh(['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')], sandbox, { cli: 'real', env: environment });
  const exported = runGateSh(['ledger-export'], sandbox, { cli: 'real', env: environment });
  const restore = runGateSh(['restore', join(sandbox.dir, 'nao-existe')], sandbox, { cli: 'real', env: environment });
  for (const [name, result] of [['backup', backup], ['ledger-export', exported], ['restore', restore]]) {
    assert.match(result.stderr, /AVISO: sobrou a trava de um portão da F1 que morreu no meio/, `${name}: ${result.stderr}`);
    assert.match(result.stderr, /AVISO: sobrou o emissor de teste \(idp-teste\)/, name);
    assert.match(result.stderr, /datacube gate f1 --clean/, name);
  }
  assert.doesNotMatch(backup.stderr, /há um portão da F1 em andamento/, 'The lock is from a dead gate: do not bar');
  // The backup that the gate itself calls (his son) coexists with idp-teste and does not warn.
  const child = runGateSh(['ledger-export'], sandbox, { cli: 'real', env: { ...environment, DATACUBE_LOCK_HOLDER: String(deadPid()) } });
  assert.doesNotMatch(child.stderr, /AVISO: sobrou/);
  // 3) The next gate resumes the old lock, returns the API to normal and ends clean.
  const next = runGateSh(['gate', 'f1', '--suite'], sandbox, { stub: true, env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.ok(!existsSync(join(sandbox.home, '.gate.lock')));
  // 4) At no time does a command delete the ledger volume from the installation (and the data cleaning, which runs on the test container, does not erase from the ledger: see tests/f1/unit/cleanup.test.ts).
  assert.ok(!sandbox.lines().some(line => /^volume rm .*datacube_ledger/.test(line)));
  assert.ok(sandbox.lines().length > mark);
});

// --- lock --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('F1 rejects concurrent gates without disturbing the original lock', { skip }, async () => {
  const sandbox = gateSandbox();
  const other = await livePid();
  mkdirSync(join(sandbox.home, '.gate.lock'), { recursive: true });
  writeFileSync(join(sandbox.home, '.gate.lock', 'pid'), String(other.pid));
  let result;
  try {
    result = runGateSh(['gate', 'f1', '--lite'], sandbox);
    // Same for --clean.
    assert.equal(runGateSh(['gate', 'f1', '--clean'], sandbox).status, 1);
  } finally {
    other.stop();
  }
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /já há um portão da F1 em andamento nesta pasta \(processo \d+\)/);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build|compose|pull)/.test(line)), 'Nothing was touched, nothing was cleaned');
  assert.equal(readFileSync(join(sandbox.home, '.gate.lock', 'pid'), 'utf8'), String(other.pid), 'The lock on the other gate continues');
  // A process that has already died is retaken.
  writeFileSync(join(sandbox.home, '.gate.lock', 'pid'), String(deadPid()));
  const resumed = runGateSh(['gate', 'f1', '--suite'], sandbox);
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.ok(!existsSync(join(sandbox.home, '.gate.lock')));
});

test('F1 respects startup and backup locks', { skip }, async () => {
  const sandbox = gateSandbox();
  const other = await livePid();
  mkdirSync(join(sandbox.home, '.operacao.lock'), { recursive: true });
  writeFileSync(join(sandbox.home, '.operacao.lock', 'pid'), String(other.pid));
  writeFileSync(join(sandbox.home, '.operacao.lock', 'nome'), 'backup');
  let result;
  try {
    result = runGateSh(['gate', 'f1', '--lite'], sandbox);
  } finally {
    other.stop();
  }
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /há outra operação do Datacube em andamento nesta pasta \(backup, processo \d+\)/);
  assert.ok(!sandbox.lines().some(line => /^(create|volume|build|compose|pull)/.test(line)));
  assert.ok(existsSync(join(sandbox.home, '.operacao.lock')), 'the backup lock continues');
});

test('startup and backup respect gate locks except for the child backup', { skip }, async () => {
  const sandbox = gateSandbox();
  const holder = await livePid();
  mkdirSync(join(sandbox.home, '.gate.lock'), { recursive: true });
  writeFileSync(join(sandbox.home, '.gate.lock', 'pid'), String(holder.pid));
  let up, backup, child;
  try {
    up = runGateSh(['up'], sandbox, { cli: 'real' });
    backup = runGateSh(['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')], sandbox, { cli: 'real', env: { FAKE_GATE_SERVICES_UP: '1' } });
    // Gate child: the gate lock does not bar (the backup only fails later, because there is no PostgreSQL in the air).
    child = runGateSh(['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')], sandbox, { cli: 'real', env: { FAKE_GATE_SERVICES_UP: '1', DATACUBE_LOCK_HOLDER: String(holder.pid) } });
  } finally {
    holder.stop();
  }
  assert.equal(up.status, 1, up.stdout + up.stderr);
  assert.match(up.stderr, /há um portão da F1 em andamento nesta pasta \(processo \d+\)/);
  assert.equal(backup.status, 1, backup.stdout + backup.stderr);
  assert.match(backup.stderr, /há um portão da F1 em andamento/);
  assert.doesNotMatch(child.stderr, /há um portão da F1 em andamento/);
  // Dead gate lock doesn't stop anyone.
  writeFileSync(join(sandbox.home, '.gate.lock', 'pid'), String(deadPid()));
  const stale = runGateSh(['backup', '--dir', join(sandbox.dir, 'b'), '--keys-dir', join(sandbox.dir, 'k')], sandbox, { cli: 'real', env: { FAKE_GATE_SERVICES_UP: '1' } });
  assert.doesNotMatch(stale.stderr, /há um portão da F1 em andamento/);
});

test('startup and status explain how to remove an abandoned test issuer', { skip }, () => {
  const sandbox = gateSandbox();
  const status = runGateSh(['status'], sandbox, { cli: 'real', env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.match(status.stderr, /AVISO: sobrou o emissor de teste \(idp-teste\) de um portão da F1 que não terminou/);
  assert.match(status.stderr, /datacube gate f1 --clean/);
  const clean = gateSandbox();
  assert.doesNotMatch(runGateSh(['status'], clean, { cli: 'real' }).stderr, /sobrou o emissor de teste/);
  const up = runGateSh(['up'], gateSandbox(), { cli: 'real', env: { FAKE_GATE_IDP_LEFT: '1' } });
  assert.match(up.stderr, /AVISO: sobrou o emissor de teste/);
});

// --- closed list of variables changing what the CLI runs --------------------------------------------------------------------------------

test('gate environment overrides warn for allowed values and reject unknown values', { skip }, () => {
  const sandbox = gateSandbox();
  const outsider = join(sandbox.dir, 'outro.yaml');
  writeFileSync(outsider, 'services: {}\n');
  const extra = runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_COMPOSE_EXTRA: outsider } });
  assert.equal(extra.status, 1, extra.stdout + extra.stderr);
  assert.match(extra.stderr, /DATACUBE_COMPOSE_EXTRA só aceita o complemento do portão/);
  assert.equal(runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_COMPOSE_EXTRA: join(sandbox.dir, 'nao-existe.yaml') } }).status, 1);
  // The exact path of the complement (even written in another way) passes, with warning.
  const distribution = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const exact = runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_COMPOSE_EXTRA: `${distribution}compose/gate/../gate/f1.yaml` } });
  assert.equal(exact.status, 0, exact.stdout + exact.stderr);
  assert.match(exact.stderr, /AVISO: DATACUBE_COMPOSE_EXTRA ativa/);

  const program = join(sandbox.dir, 'meu-cli.sh');
  writeFileSync(program, '#!/bin/sh\nexit 0\n');
  const cli = runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_GATE_CLI: program } });
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stderr, /DATACUBE_GATE_CLI só aceita este datacube\.sh/);
  assert.equal(runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_GATE_CLI: '/bin/sh' } }).status, 1);
  // The repository stunts pass, with warning; datacube.sh itself passes without warning.
  const stub = runGateSh(['help'], sandbox, { stub: true });
  assert.equal(stub.status, 0, stub.stdout + stub.stderr);
  assert.match(stub.stderr, /AVISO: DATACUBE_GATE_CLI aponta para um dublê de teste/);
  const own = runGateSh(['help'], sandbox, { cli: 'real', env: { DATACUBE_GATE_CLI: `${distribution}cli/datacube.sh` } });
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.doesNotMatch(own.stderr, /dublê/);
});
