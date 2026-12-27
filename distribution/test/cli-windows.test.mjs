// datacube.cmd / datacube.ps1 (Windows input) against a double Docker (docker.ps1): call order, secrets only the
// first time, 2nd up no effect, down preserves, purges secure. Only runs on Windows; on Linux the equivalent is cli.test.mjs.
import test from 'node:test';
import { setupFixture, dexFixture, f2SecretNames } from './lib/setup.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fakePs7Modules, hasPowerShell, psScript, runCmd, runPs, tempDir, writeFacts } from './lib/cli.mjs';

const skip = !hasPowerShell && 'só no Windows com PowerShell';
const databaseSecrets = ['app_database_url', 'app_password', 'admin_database_url', 'pg_superuser_password'];
const keyFiles = ['cursor_key', 'policy_key'];
const storageSecrets = ['polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json'];
const secretFiles = [...databaseSecrets, ...keyFiles, ...storageSecrets, ...f2SecretNames];
const digestOf = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function sandbox(factOverrides = {}) {
  const dir = tempDir('datacube-win-');
  const log = `${dir}\\docker.log`;
  const environment = {
    DATACUBE_HOME: `${dir}\\home`,
    DATACUBE_DOCTOR_FACTS: writeFacts(dir, { os_kind: 'windows', ...factOverrides }),
    FAKE_DOCKER_LOG: log,
    DATACUBE_TELA_SCRIPT: fileURLToPath(new URL('./fixtures/tela-falsa.mjs', import.meta.url)), // dev mode does not build the actual screen (without npm ci)
    DATACUBE_VERSION: '0.0.0-teste',
  };
  setupFixture(environment.DATACUBE_HOME);
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').map(line => line.trim()).filter(Boolean) : []);
  return { dir, home: `${dir}\\home`, environment, calls };
}

const up = (box, extra = {}, args = ['up']) => runCmd(args, { env: { ...box.environment, ...extra }, fakeDocker: true });

test('datacube.cmd reports configuration save failures and preserves the previous identity', { skip }, () => {
  const box=sandbox(),file=`${box.home}/secrets/dex_config`,before=readFileSync(file);
  const result=up(box);
  assert.equal(result.status,1,result.stdout+result.stderr);
  assert.match(result.stderr,/arquivo de configura/);
  assert.deepEqual(readFileSync(file),before);
  assert.ok(!existsSync(`${box.home}/installation.json`));
  assert.ok(!box.calls().some(call=>/ up -d/.test(call)));
  assert.ok(!result.stdout.includes('Datacube pronto:'));
});

test('Write-InstallationInfo preserves ISO strings across cultures in PowerShell 5.1 and 7', { skip }, async t => {
  for (const shell of ['powershell.exe', 'pwsh.exe']) await t.test(shell, inner => {
    const dir = tempDir('datacube-timestamp-');
    const values = ['2026-10-22T15:48:02Z', '2026-10-22T12:48:02.1234567-03:00'];
    try {
      for (const [index, installedAt] of values.entries()) {
        const home = `${dir}/${index}`;
        mkdirSync(home);
        writeFileSync(`${home}/installation.json`, JSON.stringify({ installationId: 'inst-preservada', installedAt }));
      }
      // Only loads the target function by AST; does not perform CLI, Docker or bootstrap.
      const script = `
        $ErrorActionPreference = 'Stop'
        $tokens = $null; $errors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($env:TIMESTAMP_SCRIPT, [ref]$tokens, [ref]$errors)
        $fn = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Write-InstallationInfo' }, $true)
        Invoke-Expression $fn.Extent.Text
        function Write-TextFile([string]$Path, [string]$Text) { [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false))) }
        function New-RandomHex { throw 'não pode gerar outra identidade' }
        foreach ($folder in Get-ChildItem -LiteralPath $env:TIMESTAMP_HOME -Directory) {
          $DatacubeHome = $folder.FullName
          foreach ($culture in @('pt-BR', 'en-US')) {
            [System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::GetCultureInfo($culture)
            Write-InstallationInfo
          }
        }
      `;
      const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, TIMESTAMP_SCRIPT: psScript, TIMESTAMP_HOME: dir, DATACUBE_VERSION: 'teste' } });
      if (result.error?.code === 'ENOENT') { inner.skip(`${shell} not installed`); return; }
      assert.equal(result.status, 0, result.stdout + result.stderr);
      for (const [index, installedAt] of values.entries()) {
        const raw = readFileSync(`${dir}/${index}/installation.json`, 'utf8');
        assert.ok(raw.includes(`"installedAt":${JSON.stringify(installedAt)}`));
        assert.equal(JSON.parse(raw).installationId, 'inst-preservada');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

test('datacube.cmd up runs preflight, builds, bootstraps and waits for the API without leaking secrets', { skip }, () => {
  const box = sandbox();
  const result = up(box);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Datacube pronto: http:\/\/127\.0\.0\.1:8470/);

  const calls = box.calls();
  const index = pattern => calls.findIndex(call => pattern.test(call));
  const build = index(/ build --quiet api dispatcher gateway idp egress egress-notifications egress-git$/);
  const postgres = index(/ up -d --wait --wait-timeout 300 postgres$/);
  const bootstrap = index(/ run --rm -T bootstrap$/);
  const realm = index(/ run --rm -T polaris-bootstrap$/);
  const upCall = index(/ up -d --wait --wait-timeout 300$/);
  const init = index(/ run --rm -T storage-init$/);
  const ready = index(/ exec -T api node -e /);
  assert.ok(build >= 0 && postgres > build && bootstrap > postgres && realm > bootstrap && upCall > realm && init > upCall && ready > init, `ordem das chamadas:\n${calls.join('\n')}`);
  assert.ok(calls.every(call => !/ down( |$)/.test(call)), 'up doesn\'t drop anything');

  const secrets = `${box.home}\\secrets`;
  assert.deepEqual(readdirSync(secrets).sort(), [...secretFiles].sort());
  const values = Object.fromEntries(secretFiles.map(name => [name, readFileSync(`${secrets}\\${name}`, 'utf8')]));
  assert.match(values.pg_superuser_password, /^[0-9a-f]{64}$/);
  assert.match(values.app_password, /^[0-9a-f]{64}$/);
  assert.notEqual(values.pg_superuser_password, values.app_password);
  assert.equal(values.app_database_url, `postgres://datacube_app:${values.app_password}@postgres:5432/datacube`);
  assert.equal(values.admin_database_url, `postgres://postgres:${values.pg_superuser_password}@postgres:5432/datacube`);
  for (const name of keyFiles) assert.ok(Buffer.from(values[name], 'base64').length >= 32, `${name} needs 32 bytes or more`);
  assert.notEqual(values.cursor_key, values.policy_key);
  assert.equal(new Set(Object.values(values)).size, secretFiles.length, 'All secrets are distinct.');
  for (const name of ['polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key']) assert.match(values[name], /^[0-9a-f]{64}$/, name);
  const iam = JSON.parse(values['s3_iam.json']);
  assert.deepEqual(iam.identities.map(identity => identity.name), ['datacube-polaris', 'datacube-gateway']);
  assert.equal(iam.identities[1].credentials[0].secretKey, values.s3_gateway_secret_key);
  assert.deepEqual(iam.sts, { tokenDuration: '15m', maxSessionLength: '1h', issuer: 'datacube-sts', signingKey: values.sts_signing_key });
  assert.deepEqual(iam.roles.map(role => role.roleName), ['DatacubeWarehouse', 'DatacubeReader']);
  assert.deepEqual(iam.policies.find(policy => policy.name === 'DatacubeReadOnly').document.Statement[0].Action, ['s3:GetObject']);
  assert.ok(!values.app_password.includes('\n') && !readFileSync(`${secrets}\\app_password`).includes(0xef), 'no end-line break or BOM');

  const everything = result.stdout + result.stderr + calls.join('\n');
  for (const [name, secret] of Object.entries(values).filter(([name]) => name !== 'f2_initialized')) assert.ok(!everything.includes(secret));

  const info = JSON.parse(readFileSync(`${box.home}\\installation.json`, 'utf8'));
  assert.match(info.installationId, /^inst-[0-9a-f]{16}$/);
  assert.deepEqual({ version: info.version, profile: info.profile }, { version: '0.0.0-teste', profile: 'compact' });
});

test('Windows upgrades release the old gateway port before egress and abort safely on failure', { skip }, () => {
  const box = sandbox();
  assert.equal(up(box).status, 0);
  const infoBefore = JSON.parse(readFileSync(`${box.home}/installation.json`, 'utf8'));
  const hashes = () => Object.fromEntries(secretFiles.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]));
  const before = hashes();
  writeFileSync(`${box.home}/user-data.keep`, 'preserve');
  const offset = box.calls().length;
  const legacy = { FAKE_PS_RUNNING: 'gateway', FAKE_GATEWAY_LEGACY_PORT: '1', FAKE_VOLUME_NAMES: 'datacube_pgdata datacube_polaris_state', DATACUBE_VERSION: '0.0.1-teste' };
  const updated = up(box, legacy);
  assert.equal(updated.status, 0, updated.stdout + updated.stderr);
  const calls = box.calls().slice(offset);
  const gateway = calls.findIndex(call => / up -d --no-deps gateway$/.test(call));
  const all = calls.findIndex(call => / up -d --wait --wait-timeout 300$/.test(call));
  assert.ok(gateway >= 0 && all > gateway, calls.join('\n'));
  assert.ok(!calls.some(call => / down|volume rm/.test(call)));
  assert.deepEqual(hashes(), before);
  const infoAfter = JSON.parse(readFileSync(`${box.home}/installation.json`, 'utf8'));
  assert.deepEqual(infoAfter, { ...infoBefore, version: '0.0.1-teste' });
  assert.equal(readFileSync(`${box.home}/user-data.keep`, 'utf8'), 'preserve');
  const failedOffset = box.calls().length;
  const failed = up(box, { ...legacy, FAKE_COMPOSE_FAIL: 'up -d --no-deps gateway$' });
  assert.notEqual(failed.status, 0);
  assert.ok(!box.calls().slice(failedOffset).some(call => / up -d --wait --wait-timeout 300$/.test(call)), 'does not start egress after gateway failure');
});

test('Windows startup preserves identity and secrets across repeated up and down commands', { skip }, () => {
  const box = sandbox();
  up(box);
  const files = () => Object.fromEntries([...secretFiles.map(name => [name, digestOf(`${box.home}\\secrets\\${name}`)]), ['info', digestOf(`${box.home}\\installation.json`)]]);
  const before = files();
  const second = up(box);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.ok(!second.stdout.includes('Gerando os segredos'));
  assert.deepEqual(files(), before);

  const down = runCmd(['down'], { env: box.environment, fakeDocker: true });
  assert.equal(down.status, 0, down.stdout + down.stderr);
  const downCalls = box.calls().filter(call => / down( |$)/.test(call));
  assert.equal(downCalls.length, 1);
  assert.ok(downCalls[0].endsWith('down --remove-orphans') && !downCalls[0].includes('--volumes'), downCalls[0]);
  assert.match(down.stdout, /dados foram preservados/);
  const again = up(box);
  assert.equal(again.status, 0);
  assert.deepEqual(files(), before);
});

test('Windows upgrades add both missing identity keys without changing database secrets', { skip }, () => {
  const box = sandbox();
  up(box);
  const before = Object.fromEntries(databaseSecrets.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]));
  for (const name of keyFiles) rmSync(`${box.home}/secrets/${name}`);
  const again = up(box);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  for (const name of keyFiles) assert.ok(Buffer.from(readFileSync(`${box.home}/secrets/${name}`, 'utf8'), 'base64').length >= 32, name);
  assert.deepEqual(Object.fromEntries(databaseSecrets.map(name => [name, digestOf(`${box.home}/secrets/${name}`)])), before);
});

test('Windows rejects data volumes without secrets and propagates doctor exit code 1', { skip }, () => {
  const box = sandbox();
  const refused = up(box, { FAKE_VOLUME_EXISTS: '1' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /existe o volume de dados datacube_pgdata, mas faltam os segredos/);
  assert.deepEqual(readdirSync(`${box.home}/secrets`), ['dex_config']);

  const low = sandbox({ host_available_mib: '300' });
  const doctor = runCmd(['doctor'], { env: low.environment, fakeDocker: true });
  assert.equal(doctor.status, 1);
  assert.match(doctor.stdout, /RAM disponível: 0,3 GiB/);
  const blocked = up(low);
  assert.equal(blocked.status, 1);
  assert.ok(!low.calls().some(call => / up /.test(call)));
  assert.ok(!existsSync(`${low.home}/installation.json`));
});

test('Windows purge requires confirmation, a marker and successful shutdown before deleting known files', { skip }, () => {
  const box = sandbox();
  up(box);

  const noYes = runPs(['purge'], { env: box.environment, fakeDocker: true });
  assert.equal(noYes.status, 2);
  assert.match(noYes.stdout, /Rode "purge --yes"/);
  assert.ok(existsSync(`${box.home}\\secrets`));

  const failed = runPs(['purge', '--yes'], { env: { ...box.environment, FAKE_DOWN_EXIT: '1' }, fakeDocker: true });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /docker compose down falhou; nada foi apagado/);
  assert.ok(!failed.stdout.includes('Instalação removida'));
  for (const name of secretFiles) assert.ok(existsSync(`${box.home}\\secrets\\${name}`), name);
  assert.ok(existsSync(`${box.home}\\installation.json`));

  writeFileSync(`${box.home}\\secrets\\outro-arquivo-do-usuario.txt`, 'meu');
  const purged = runPs(['purge', '--yes'], { env: box.environment, fakeDocker: true });
  assert.equal(purged.status, 0, purged.stdout + purged.stderr);
  assert.match(purged.stdout, /restaram arquivos que não são do Datacube/);
  assert.equal(readFileSync(`${box.home}\\secrets\\outro-arquivo-do-usuario.txt`, 'utf8'), 'meu');
  for (const name of secretFiles) assert.ok(!existsSync(`${box.home}\\secrets\\${name}`), name);
  assert.ok(!existsSync(`${box.home}\\installation.json`));
  assert.ok(box.calls().some(call => call.endsWith('down --volumes --remove-orphans')));

  const foreign = sandbox();
  mkdirSync(foreign.home, { recursive: true });
  writeFileSync(`${foreign.home}\\documentos.txt`, 'importante');
  const refused = runPs(['purge', '--yes'], { env: foreign.environment, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nenhum marcador do Datacube/);
  assert.equal(readFileSync(`${foreign.home}\\documentos.txt`, 'utf8'), 'importante');
  assert.ok(!foreign.calls().some(call => / down/.test(call)));
});

test('Windows status exits with code 1 when the API is unavailable', { skip }, () => {
  const box = sandbox();
  assert.equal(runPs(['status'], { env: box.environment, fakeDocker: true }).status, 0);
  const notReady = runPs(['status'], { env: { ...box.environment, FAKE_EXEC_EXIT: '1' }, fakeDocker: true });
  assert.equal(notReady.status, 1);
  assert.match(notReady.stdout, /API não está pronta/);
});

// ACE of a path read by icacls.exe (without PowerShell module): "account:(flags)" lines, equal in any language.
function aclEntries(path) {
  const result = spawnSync('icacls.exe', [path], { encoding: 'latin1' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout.split(/\r?\n/).filter(line => /:\((?:[A-Z]+\))+/.test(line));
}

function assertOnlyCurrentUser(secrets) {
  const me = userInfo().username.toLowerCase();
  const dir = aclEntries(secrets);
  assert.equal(dir.length, 1, `só uma ACE na pasta:\n${dir.join('\n')}`);
  assert.ok(dir[0].toLowerCase().includes(me), `the ACE folder is currently used (${me}): ${dir[0]}`);
  assert.match(dir[0], /\(OI\)\(CI\)\(F\)/, 'total control, inherited by files and subfolders');
  assert.doesNotMatch(dir[0], /\(I\)/, 'folder does not inherit anything from repository');
  for (const name of readdirSync(secrets)) {
    const file = aclEntries(`${secrets}\\${name}`);
    assert.equal(file.length, 1, `${name}: só uma ACE\n${file.join('\n')}`);
    assert.ok(file[0].toLowerCase().includes(me) && /\(I\)\(F\)/.test(file[0]), `${name}: inherits ACE restricted from folder: ${file[0]}`);
  }
}

test('Windows restricts the secrets directory to the current user without inherited permissions', { skip }, () => {
  const box = sandbox();
  const first = up(box);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  // With one ACE in the folder, PowerShell delivers the loose string; `.Count` in the strict mode made error (printed, and the rest of the check was skipped).
  assert.doesNotMatch(first.stderr, /PropertyNotFound|não foi encontrada neste objeto|cannot be found on this object/);
  assert.ok(existsSync(`${box.home}\\installation.json`), 'the up went all the way');
  assertOnlyCurrentUser(`${box.home}\\secrets`);
});

test('Windows startup tightens permissions on an existing secrets directory', { skip }, () => {
  const box = sandbox();
  up(box);
  const secrets = `${box.home}\\secrets`;
  // Reopen the folder as it was before correction: inheritance on and read to "All" (S-1-1-0), explicit ACE.
  const loosen = spawnSync('icacls.exe', [secrets, '/inheritance:e', '/grant', '*S-1-1-0:(OI)(CI)R'], { encoding: 'latin1' });
  assert.equal(loosen.status, 0, loosen.stdout + loosen.stderr);
  assert.ok(aclEntries(secrets).length > 1, 'the preparation of the test did not open the folder.');
  const again = up(box);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assertOnlyCurrentUser(secrets);
});

// Return from IC: the runner uses pwsh 7 as standard shell and powershell.exe 5.1 inherits PSModulePath from it; the
// Microsoft.PowerShell.Security module of 7 (core edition) comes first and does not load on 5.1, so Get-Acl/Set-Acl fails. The
// fixture reproduces this with a module of the same name and larger version, only for PowerShell Core.
const withPowerShell7Modules = { PSModulePath: `${fakePs7Modules};${process.env.PSModulePath ?? ''}` };

test('PowerShell 7 module paths break Get-Acl in Windows PowerShell', { skip }, () => {
  const probe = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', 'Get-Acl -LiteralPath $env:TEMP | Out-Null'], { encoding: 'utf8', env: { ...process.env, ...withPowerShell7Modules } });
  assert.notEqual(probe.status, 0, 'fixture should prevent the security module from loading');
  const clean = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', 'Get-Acl -LiteralPath $env:TEMP | Out-Null'], { encoding: 'utf8', env: { ...process.env, PSModulePath: '' } });
  assert.equal(clean.status, 0, clean.stderr);
});

test('Windows startup handles PowerShell 7 module paths through both cmd and PowerShell', { skip }, () => {
  const viaCmd = sandbox();
  const first = up(viaCmd, withPowerShell7Modules);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assertOnlyCurrentUser(`${viaCmd.home}\\secrets`);

  const direct = sandbox();
  const second = runPs(['up'], { env: { ...direct.environment, ...withPowerShell7Modules }, fakeDocker: true });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assertOnlyCurrentUser(`${direct.home}\\secrets`);
  const again = runPs(['up'], { env: { ...direct.environment, ...withPowerShell7Modules }, fakeDocker: true });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.ok(!again.stdout.includes('Gerando os segredos'));
});

test('Windows F2 explains missing setup and never regenerates lost vault keys', { skip }, () => {
  const fresh = sandbox();
  rmSync(`${fresh.home}/secrets/dex_config`);
  const noSetup = up(fresh);
  assert.equal(noSetup.status, 1);
  assert.match(noSetup.stderr, /datacube setup/);
  assert.ok(!existsSync(`${fresh.home}/secrets/app_password`));

  const installed = sandbox();
  assert.equal(up(installed).status, 0);
  const runtimeKey = digestOf(`${installed.home}/secrets/runtime_signing_key`);
  rmSync(`${installed.home}/secrets/secret_key`);
  const missing = up(installed);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /restaure secret_key/);
  assert.ok(!existsSync(`${installed.home}/secrets/secret_key`));
  assert.equal(digestOf(`${installed.home}/secrets/runtime_signing_key`), runtimeKey);
});

test('Windows F2 rejects long project names before truncating worker identity', { skip }, () => {
  const box = sandbox();
  const result = runCmd(['up'], { env: { ...box.environment, DATACUBE_PROJECT: 'a'.repeat(56) }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /55 caracteres/);
  assert.equal(box.calls().length, 0);
});

test('Windows dev mode enables dev.yaml, reuses current images and restores normal builds when disabled', { skip }, () => {
  const box = sandbox();
  let result = up(box, {}, ['dev', 'on']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(`${box.home}\\modo-dev`));

  result = up(box);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  let calls = box.calls();
  assert.ok(calls.some(call => /dev\.yaml/.test(call)), 'without override of dev mode');
  assert.ok(calls.some(call => / build --quiet api dispatcher gateway idp egress egress-notifications egress-git$/.test(call)), 'new dependencies: build API and dispatcher');

  rmSync(`${box.dir}\\docker.log`, { force: true });
  result = up(box, { FAKE_IMAGE_LABEL: 'match' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  calls = box.calls();
  assert.ok(calls.some(call => / build --quiet gateway idp egress egress-notifications egress-git$/.test(call)), calls.join('\n'));
  assert.ok(!calls.some(call => / build --quiet api /.test(call)), 'Same dependencies: does not rebuild API');
  assert.match(result.stdout, /Datacube pronto/);

  result = up(box, {}, ['dev', 'off']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  rmSync(`${box.dir}\\docker.log`, { force: true });
  result = up(box);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!box.calls().some(call => /dev\.yaml/.test(call)), 'dev mode off does not use the override');
});

test('Windows startup waits for the dispatcher to leave Created before reporting readiness', { skip }, () => {
  const box = sandbox();
  const result = up(box, { FAKE_PS_CREATED: 'id-dispatcher', DATACUBE_PROXY_TIMEOUT: '0' });
  assert.notEqual(result.status, 0, result.stdout);
  assert.doesNotMatch(result.stdout, /Datacube pronto/);
});
