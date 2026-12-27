// Orchestration of the CLI (datacube.sh) against a double Docker: order of calls, secrets in the first time and only in it,
// according to `up` no effect, `down` that preserves data, refusals and `purge`. The real Docker is proved in the IC runner.
import test from 'node:test';
import { setupFixture, dexFixture, f2SecretNames } from './lib/setup.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { hasShell, runSh, tempDir, writeFacts } from './lib/cli.mjs';
import { repository } from './lib/load.mjs';
import { fileURLToPath } from 'node:url';

const skip = !hasShell && 'sem sh/bash';

function sandbox(factOverrides = {}) {
  const dir = tempDir();
  const log = `${dir}/docker.log`;
  const environment = {
    DATACUBE_HOME: `${dir}/home`,
    DATACUBE_DOCTOR_FACTS: writeFacts(dir, factOverrides),
    FAKE_DOCKER_LOG: log,
    DATACUBE_VERSION: '0.0.0-teste',
    DATACUBE_TELA_SCRIPT: fileURLToPath(new URL('./fixtures/tela-falsa.mjs', import.meta.url)), // dev mode does not build the actual screen (without npm ci)
  };
  setupFixture(environment.DATACUBE_HOME);
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return { dir, home: `${dir}/home`, environment, calls };
}

const digestOf = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const databaseSecrets = ['app_database_url', 'app_password', 'admin_database_url', 'pg_superuser_password'];
const keyFiles = ['cursor_key', 'policy_key'];
const storageSecrets = ['polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json'];
const secretFiles = [...databaseSecrets, ...keyFiles, ...storageSecrets, ...f2SecretNames];

test('first startup runs preflight, initializes storage and identity and waits for the API without leaking secrets', { skip }, () => {
  const box = sandbox();
  const result = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Datacube pronto: http:\/\/127\.0\.0\.1:8470/);

  const calls = box.calls();
  const index = pattern => calls.findIndex(call => pattern.test(call));
  const build = index(/ build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer$/);
  const postgres = index(/ up -d --wait --wait-timeout 300 postgres$/);
  const bootstrap = index(/ run --rm -T bootstrap$/);
  const realm = index(/ run --rm -T polaris-bootstrap$/);
  const up = index(/ up -d --wait --wait-timeout 300$/);
  const init = index(/ run --rm -T storage-init$/);
  const ready = index(/ exec -T api node -e /);
  // Polaris only goes up after the database (bootstrap) and realm: order is part of the CLI contract.
  assert.ok(build >= 0 && postgres > build && bootstrap > postgres && realm > bootstrap && up > realm && init > up && ready > init, `ordem das chamadas:\n${calls.join('\n')}`);
  assert.ok(calls.every(call => !call.includes(' down')), 'up doesn\'t drop anything');
  assert.ok(calls.some(call => call.includes('--project-name datacube')), 'default project');

  const secrets = `${box.home}/secrets`;
  assert.deepEqual(readdirSync(secrets).sort(), [...secretFiles].sort());
  const values = Object.fromEntries(secretFiles.map(name => [name, readFileSync(`${secrets}/${name}`, 'utf8')]));
  assert.match(values.pg_superuser_password, /^[0-9a-f]{64}$/);
  assert.match(values.app_password, /^[0-9a-f]{64}$/);
  assert.notEqual(values.pg_superuser_password, values.app_password);
  assert.equal(values.app_database_url, `postgres://datacube_app:${values.app_password}@postgres:5432/datacube`);
  assert.equal(values.admin_database_url, `postgres://postgres:${values.pg_superuser_password}@postgres:5432/datacube`);
  // HMAC keys of identity (DAT-30): base64 of at least 32 bytes, two different to each other and the other secrets.
  for (const name of keyFiles) assert.ok(Buffer.from(values[name], 'base64').length >= 32, `${name} needs 32 bytes or more`);
  assert.notEqual(values.cursor_key, values.policy_key);
  assert.equal(new Set(Object.values(values)).size, secretFiles.length, 'All secrets are distinct.');
  if (process.platform !== 'win32') {
    assert.equal(statSync(secrets).mode & 0o777, 0o700, 'only keeper\'s secret folder');
    for (const name of secretFiles) assert.equal(statSync(`${secrets}/${name}`).mode & 0o777, 0o444, name);
  }

  // Storage (DAT-33): distinct hexadecimal secrets, STS signature key on base64 and SeaweedFS IAM configuration mounted with them.
  for (const name of ['polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key']) assert.match(values[name], /^[0-9a-f]{64}$/, name);
  assert.ok(Buffer.from(values.sts_signing_key, 'base64').length >= 32);
  const iam = JSON.parse(values['s3_iam.json']);
  assert.deepEqual(iam.identities.map(identity => identity.name), ['datacube-polaris', 'datacube-gateway']);
  assert.equal(iam.identities[0].credentials[0].accessKey, values.s3_polaris_access_key);
  assert.equal(iam.identities[0].credentials[0].secretKey, values.s3_polaris_secret_key);
  assert.equal(iam.identities[1].credentials[0].accessKey, values.s3_gateway_access_key);
  assert.equal(iam.identities[1].credentials[0].secretKey, values.s3_gateway_secret_key);
  assert.ok(iam.identities.every(identity => !identity.actions.includes('Admin')), 'no identity is administrator');
  assert.deepEqual(iam.sts, { tokenDuration: '15m', maxSessionLength: '1h', issuer: 'datacube-sts', signingKey: values.sts_signing_key });
  assert.deepEqual(iam.roles.map(role => role.roleName), ['DatacubeWarehouse', 'DatacubeReader']);
  assert.equal(iam.roles[0].trustPolicy.Statement[0].Principal.AWS, 'arn:aws:iam::000000000000:user/datacube-polaris');
  assert.equal(iam.roles[1].trustPolicy.Statement[0].Principal.AWS, 'arn:aws:iam::000000000000:user/datacube-gateway');
  const readOnly = iam.policies.find(policy => policy.name === 'DatacubeReadOnly').document.Statement[0];
  assert.deepEqual(readOnly.Action, ['s3:GetObject']);

  // Secret never on the way out of CLI or in the arguments passed to Docker.
  const everything = result.stdout + result.stderr + calls.join('\n');
  // Only platform_env can be empty: no platform option there is nothing to save.
  for (const [name, secret] of Object.entries(values).filter(([name]) => name !== 'f2_initialized')) assert.ok(name === 'platform_env' && secret === '' || !everything.includes(secret), `${name} showed up on the exit`);

  const info = JSON.parse(readFileSync(`${box.home}/installation.json`, 'utf8'));
  assert.match(info.installationId, /^inst-[0-9a-f]{16}$/);
  assert.match(info.installedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.deepEqual({ version: info.version, profile: info.profile }, { version: '0.0.0-teste', profile: 'compact' });
});

test('startup preserves Dex configuration for the server address', { skip }, () => {
  const box = sandbox(), origin = 'http://datacube.teste:8470';
  writeFileSync(`${box.home}/endereco.env`, `DATACUBE_PUBLIC_URL=${origin}\n`);
  const path = `${box.home}/secrets/dex_config`;
  const config = JSON.stringify({
    issuer: `${origin}/auth/identity`,
    staticClients: [{id: 'datacube-web', redirectURIs: [`${origin}/auth/callback`]}],
  });
  rmSync(path);
  writeFileSync(path, config, {mode: 0o444});
  const inode = statSync(path).ino;
  const result = runSh(['up'], {env: box.environment, fakeDocker: true});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(path, 'utf8'), config);
  assert.equal(statSync(path).ino, inode, 'preserves the file mounted on identity service');
});

test('upgrades release the old gateway port before egress and abort safely on failure', { skip }, () => {
  const box = sandbox();
  assert.equal(runSh(['up'], { env: box.environment, fakeDocker: true }).status, 0);
  const infoBefore = JSON.parse(readFileSync(`${box.home}/installation.json`, 'utf8'));
  const hashes = () => Object.fromEntries(secretFiles.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]));
  const before = hashes();
  writeFileSync(`${box.home}/user-data.keep`, 'preserve');
  const offset = box.calls().length;
  const legacy = { ...box.environment, FAKE_PS_RUNNING: 'gateway', FAKE_GATEWAY_LEGACY_PORT: '1', FAKE_VOLUME_NAMES: 'datacube_pgdata datacube_polaris_state', DATACUBE_VERSION: '0.0.1-teste' };
  const updated = runSh(['up'], { env: legacy, fakeDocker: true });
  assert.equal(updated.status, 0, updated.stdout + updated.stderr);
  const calls = box.calls().slice(offset);
  const gateway = calls.findIndex(call => / up -d --no-deps gateway$/.test(call));
  const all = calls.findIndex(call => / up -d --wait --wait-timeout 300$/.test(call));
  assert.ok(gateway >= 0 && all > gateway, calls.join('\n'));
  assert.ok(!calls.some(call => / down|volume rm/.test(call)));
  assert.deepEqual(hashes(), before);
  assert.deepEqual(JSON.parse(readFileSync(`${box.home}/installation.json`, 'utf8')), { ...infoBefore, version: '0.0.1-teste' });
  assert.equal(readFileSync(`${box.home}/user-data.keep`, 'utf8'), 'preserve');
  const failedOffset = box.calls().length;
  const failed = runSh(['up'], { env: { ...legacy, FAKE_COMPOSE_FAIL: 'up -d --no-deps gateway$' }, fakeDocker: true });
  assert.notEqual(failed.status, 0);
  assert.ok(!box.calls().slice(failedOffset).some(call => / up -d --wait --wait-timeout 300$/.test(call)), 'does not start egress after gateway failure');
});

test('repeated startup preserves secrets, installation ID and creation date', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const before = Object.fromEntries([...secretFiles.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]), ['info', digestOf(`${box.home}/installation.json`)]]);
  const second = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.ok(!second.stdout.includes('Gerando os segredos'), 'Secrets regenerated in the second up');
  const after = Object.fromEntries([...secretFiles.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]), ['info', digestOf(`${box.home}/installation.json`)]]);
  assert.deepEqual(after, before);
  assert.match(second.stdout, /Datacube pronto/);
});

test('upgrades add both missing identity keys without changing database secrets', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const before = Object.fromEntries(databaseSecrets.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]));
  for (const name of keyFiles) rmSync(`${box.home}/secrets/${name}`);
  const again = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  for (const name of keyFiles) assert.ok(Buffer.from(readFileSync(`${box.home}/secrets/${name}`, 'utf8'), 'base64').length >= 32, name);
  assert.deepEqual(Object.fromEntries(databaseSecrets.map(name => [name, digestOf(`${box.home}/secrets/${name}`)])), before);
});

test('upgrades restore missing storage credentials and reproduce s3_iam.json without changing other secrets', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const kept = [...databaseSecrets, ...keyFiles];
  const before = Object.fromEntries(kept.map(name => [name, digestOf(`${box.home}/secrets/${name}`)]));
  const iam = readFileSync(`${box.home}/secrets/s3_iam.json`, 'utf8');
  rmSync(`${box.home}/secrets/s3_iam.json`);
  const rebuilt = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(rebuilt.status, 0, rebuilt.stdout + rebuilt.stderr);
  assert.equal(readFileSync(`${box.home}/secrets/s3_iam.json`, 'utf8'), iam, 'the IAM configuration is redone equal from the parts');
  for (const name of storageSecrets) rmSync(`${box.home}/secrets/${name}`);
  const again = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  for (const name of storageSecrets) assert.ok(existsSync(`${box.home}/secrets/${name}`), name);
  assert.deepEqual(Object.fromEntries(kept.map(name => [name, digestOf(`${box.home}/secrets/${name}`)])), before);
  assert.notEqual(readFileSync(`${box.home}/secrets/s3_iam.json`, 'utf8'), iam, 'new keys, new configuration');
});

test('temporary credential lifetimes are validated when generating s3_iam.json', { skip }, () => {
  const box = sandbox();
  const short = runSh(['up'], { env: { ...box.environment, DATACUBE_STS_TOKEN_DURATION: '60s', DATACUBE_STS_MAX_SESSION: '60s' }, fakeDocker: true });
  assert.equal(short.status, 0, short.stdout + short.stderr);
  const iam = JSON.parse(readFileSync(`${box.home}/secrets/s3_iam.json`, 'utf8'));
  assert.deepEqual([iam.sts.tokenDuration, iam.sts.maxSessionLength], ['60s', '60s']);
  const invalid = sandbox();
  const refused = runSh(['up'], { env: { ...invalid.environment, DATACUBE_STS_TOKEN_DURATION: 'logo' }, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /DATACUBE_STS_TOKEN_DURATION inválida/);
});

test('startup rejects an initialized Polaris realm without its root secret', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  rmSync(`${box.home}/secrets/polaris_root_secret`);
  const refused = runSh(['up'], { env: { ...box.environment, FAKE_VOLUME_NAMES: 'datacube_polaris_state' }, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /existe o volume datacube_polaris_state .* falta .*polaris_root_secret/);
  assert.ok(!existsSync(`${box.home}/secrets/polaris_root_secret`), 'can\'t have generated another');
});

test('down preserves data volumes and secrets for the next startup', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const before = digestOf(`${box.home}/secrets/app_database_url`);
  const down = runSh(['down'], { env: box.environment, fakeDocker: true });
  assert.equal(down.status, 0, down.stdout + down.stderr);
  const downCalls = box.calls().filter(call => / down/.test(call));
  assert.equal(downCalls.length, 1);
  assert.ok(downCalls[0].endsWith('down --remove-orphans'), downCalls[0]);
  assert.ok(!downCalls[0].includes('--volumes') && !downCalls[0].includes(' -v'));
  assert.match(down.stdout, /dados foram preservados/);
  assert.equal(digestOf(`${box.home}/secrets/app_database_url`), before);
  const again = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(again.status, 0);
  assert.ok(!again.stdout.includes('Gerando os segredos'));
});

test('startup refuses to replace missing secrets for an existing data volume', { skip }, () => {
  const box = sandbox();
  const result = runSh(['up'], { env: { ...box.environment, FAKE_VOLUME_EXISTS: '1' }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /existe o volume de dados datacube_pgdata, mas faltam os segredos/);
  assert.deepEqual(readdirSync(`${box.home}/secrets`), ['dex_config']);
  assert.ok(!box.calls().some(call => / up /.test(call)));
});

test('failed preflight blocks startup and --force bypasses only resource checks', { skip }, () => {
  const lowRam = sandbox({ host_available_mib: '600' });
  const refused = runSh(['up'], { env: lowRam.environment, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /RAM disponível: 0,6 GiB/);
  assert.ok(!existsSync(`${lowRam.home}/installation.json`));
  assert.ok(!lowRam.calls().some(call => /compose/.test(call) && / up /.test(call)));

  const forced = runSh(['up', '--force'], { env: lowRam.environment, fakeDocker: true });
  assert.equal(forced.status, 0, forced.stdout + forced.stderr);
  assert.match(forced.stdout, /Seguindo com --force/);

  const busy = sandbox({ host_available_mib: '600', port_busy: 'yes' });
  const stillRefused = runSh(['up', '--force'], { env: busy.environment, fakeDocker: true });
  assert.equal(stillRefused.status, 1);
  assert.match(stillRefused.stdout, /em uso por outro programa/);
  assert.ok(!existsSync(`${busy.home}/installation.json`));

  const unknown = runSh(['up', '--nada'], { env: busy.environment, fakeDocker: true });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /opção desconhecida/);
});

test('startup reports API readiness failures with logs', { skip }, () => {
  const box = sandbox();
  const result = runSh(['up'], { env: { ...box.environment, FAKE_EXEC_EXIT: '1', DATACUBE_READY_TIMEOUT: '2' }, fakeDocker: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a API não ficou pronta em 2 segundos/);
  assert.ok(box.calls().some(call => / logs --tail 40 api$/.test(call)));
});

test('status exits with code 1 until the API is ready', { skip }, () => {
  const box = sandbox();
  const ready = runSh(['status'], { env: box.environment, fakeDocker: true });
  assert.equal(ready.status, 0, ready.stdout + ready.stderr);
  assert.match(ready.stdout, /API pronta/);
  const notReady = runSh(['status'], { env: { ...box.environment, FAKE_EXEC_EXIT: '1' }, fakeDocker: true });
  assert.equal(notReady.status, 1);
  assert.match(notReady.stdout, /API não está pronta/);
});

test('purge requires --yes before removing containers, volumes and secrets', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const calls = box.calls().length;
  const refused = runSh(['purge'], { env: box.environment, fakeDocker: true });
  assert.equal(refused.status, 2);
  assert.match(refused.stdout, /Rode "purge --yes"/);
  assert.equal(box.calls().length, calls, 'without --yes the Docker is not even called');
  assert.ok(existsSync(`${box.home}/secrets`));

  const purged = runSh(['purge', '--yes'], { env: box.environment, fakeDocker: true });
  assert.equal(purged.status, 0, purged.stdout + purged.stderr);
  assert.ok(box.calls().some(call => call.endsWith('down --volumes --remove-orphans')));
  assert.ok(!existsSync(`${box.home}/secrets`));
  assert.ok(!existsSync(`${box.home}/installation.json`));
  rmSync(box.dir, { recursive: true, force: true });
});

test('purge preserves secrets and files when shutdown fails', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  const failed = runSh(['purge', '--yes'], { env: { ...box.environment, FAKE_DOWN_EXIT: '1' }, fakeDocker: true });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /docker compose down falhou; nada foi apagado/);
  assert.ok(!failed.stdout.includes('Instalação removida'));
  for (const name of secretFiles) assert.ok(existsSync(`${box.home}/secrets/${name}`), name);
  assert.ok(existsSync(`${box.home}/installation.json`));
});

test('purge removes only known files and preserves user content', { skip }, () => {
  const box = sandbox();
  runSh(['up'], { env: box.environment, fakeDocker: true });
  writeFileSync(`${box.home}/secrets/outro-arquivo-do-usuario.txt`, 'meu');
  const purged = runSh(['purge', '--yes'], { env: box.environment, fakeDocker: true });
  assert.equal(purged.status, 0, purged.stdout + purged.stderr);
  assert.match(purged.stdout, /restaram arquivos que não são do Datacube/);
  assert.equal(readFileSync(`${box.home}/secrets/outro-arquivo-do-usuario.txt`, 'utf8'), 'meu');
  for (const name of secretFiles) assert.ok(!existsSync(`${box.home}/secrets/${name}`), name);
  assert.ok(!existsSync(`${box.home}/installation.json`));
});

test('purge rejects unmarked directories before calling Docker', { skip }, () => {
  const box = sandbox();
  mkdirSync(box.home, { recursive: true });
  writeFileSync(`${box.home}/documentos.txt`, 'importante');
  const refused = runSh(['purge', '--yes'], { env: box.environment, fakeDocker: true });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /nenhum marcador do Datacube/);
  assert.equal(readFileSync(`${box.home}/documentos.txt`, 'utf8'), 'importante');
  assert.ok(!box.calls().some(call => / down/.test(call)));
  // No folder at all (e.g. lost secrets and only the volume left) the purge follows: it is the up recovery path.
  const empty = sandbox();
  rmSync(empty.home, { recursive: true });
  const ok = runSh(['purge', '--yes'], { env: empty.environment, fakeDocker: true });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(empty.calls().some(call => call.endsWith('down --volumes --remove-orphans')));
});

const hasGit = spawnSync('git', ['--version']).status === 0;

test('Git ignores the .datacube secrets directory', { skip: !hasGit && 'sem git' }, () => {
  const result = spawnSync('git', ['check-ignore', '-q', '.datacube/secrets/app_password'], { cwd: repository });
  assert.equal(result.status, 0, 'ignored by Git');
});

test('dev mode applies dev.yaml and rebuilds images only as needed', { skip }, () => {
  const box = sandbox();
  let result = runSh(['dev', 'on'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(`${box.home}/modo-dev`));

  result = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  let calls = box.calls();
  const composeCalls = calls.filter(call => call.startsWith('compose ') && !call.startsWith('compose version'));
  assert.ok(composeCalls.length > 0);
  for (const call of composeCalls) assert.match(call, /-f \S+\/compose\/dev\.yaml /, `without override of dev mode: ${call}`);
  assert.ok(calls.some(call => / build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer$/.test(call)), 'new dependencies: build API and dispatcher');

  rmSync(`${box.dir}/docker.log`, { force: true });
  result = runSh(['up'], { env: { ...box.environment, FAKE_IMAGE_LABEL: 'match' }, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  calls = box.calls();
  assert.ok(calls.some(call => / build --quiet gateway idp egress egress-notifications egress-git dashboard-renderer$/.test(call)), calls.join('\n'));
  assert.ok(!calls.some(call => / build --quiet api /.test(call)), 'Same dependencies: does not rebuild API');
  assert.match(result.stdout, /Modo dev \(/);
  assert.match(result.stdout, /Datacube pronto/);

  result = runSh(['dev', 'off'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  rmSync(`${box.dir}/docker.log`, { force: true });
  result = runSh(['up'], { env: box.environment, fakeDocker: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!box.calls().some(call => /dev\.yaml/.test(call)), 'dev mode off does not use the override');
});

test('startup waits for the dispatcher to leave Created before reporting readiness', { skip }, () => {
  const box = sandbox();
  const result = runSh(['up'], { env: { ...box.environment, FAKE_PS_CREATED: 'id-dispatcher', DATACUBE_PROXY_TIMEOUT: '0' }, fakeDocker: true });
  assert.notEqual(result.status, 0, result.stdout);
  assert.doesNotMatch(result.stdout, /Datacube pronto/);
  assert.match(result.stderr, /não ficaram saudáveis/);
});
