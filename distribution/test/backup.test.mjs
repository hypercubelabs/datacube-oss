// Backup and Restore (DAT-35) checked in the text of the files: the tool's Compose, the script running inside it and the budget. The proof with actual
// Docker (PostgreSQL, Polaris and SeaweedFS real) is from the backup.yml job; Here are the guarantees that do not depend on rising anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { composeServices, profile as loadProfile, read, repository } from './lib/load.mjs';
import { checkBudget } from './lib/budget.mjs';

const script = () => read('compose/config/backup-tool.sh');
const secretNames = ['pg_superuser_password', 'app_password', 'app_database_url', 'admin_database_url', 'cursor_key', 'policy_key', 'secret_key', 'runtime_signing_key', 'system_password', 'system_database_url', 'dex_config', 'idp_ca', 'idp_server_key', 'idp_server_cert', 'idp_client_key', 'idp_client_cert', 'idp_legacy_users', 'browser_setup_ticket', 'browser_identity_initialized', 'f2_initialized', 'polaris_db_password', 'polaris_root_secret', 's3_polaris_access_key', 's3_polaris_secret_key', 's3_gateway_access_key', 's3_gateway_secret_key', 'sts_signing_key', 's3_iam.json'];

test('backup tool syntax and Compose subcommands are valid', () => {
  const check = spawnSync('bash', ['-n', `${repository}distribution/compose/config/backup-tool.sh`], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const services = composeServices();
  const cases = [...script().matchAll(/^ {2}([a-z-]+)\) /gm)].map(match => match[1]);
  for (const name of ['backup', 'restore']) for (const command of services[name].command) assert.ok(cases.includes(command), `${name}: script does not have the ${command} subcommand`);
  for (const command of ['backup', 'ledger-export', 'verify', 'restore-db', 'restore-volumes', 'ledger-load', 'ledger-copy', 'report-export']) assert.ok(cases.includes(command), command);
});

test('backup and restore use identical SQL to compare snapshots', async () => {
  const { snapshotsSql } = await import('../../platform/backup/src/snapshots-sql.ts');
  const inScript = /SNAPSHOTS_SQL=\$\(cat <<'SQL'\n([\s\S]*?)\nSQL\n\)/.exec(script())?.[1];
  assert.ok(inScript, 'SNAPSHOTS_SQL not found in script');
  const flat = text => text.replace(/\s+/g, ' ').trim();
  assert.equal(flat(inScript), flat(snapshotsSql));
});

test('backup and restore use identical SQL for access state (DAT-324)', async () => {
  const { accessSql } = await import('../../platform/backup/src/access-sql.ts');
  const inScript = /ACCESS_SQL=\$\(cat <<'SQL'\n([\s\S]*?)\nSQL\n\)/.exec(script())?.[1];
  assert.equal(inScript, accessSql);
  assert.ok(!/verifier|token_hash|bearer|password/.test(accessSql), 'no secret or token checker exits database');
  assert.match(script(), /"access":'[^\n]*\n\s+tr -d '\\n' < "\$access"/);
});

test('backup disables tracing, passes passwords through the process environment and restricts key files to their owner', () => {
  const text = script();
  assert.ok(!/set -[a-z]*x/.test(text), 'set -x would print the PostgreSQL password');
  assert.ok(!/echo .*PGPASSWORD|say .*PGPASSWORD|printf .*PGPASSWORD/.test(text));
  assert.match(text, /PGPASSWORD=\$\(cat \/run\/secrets\/pg_superuser_password\)/);
  assert.match(text, /--no-role-passwords/, 'Paper passwords do not go in the data package');
  assert.match(text, /umask 077 && tar[^\n]*\.keys\.tar|umask 077 && tar[^\n]*"\$keys"/, 'Key file is born 0600');
  // The data package (SHA256SUMS) lists only components and manifest; no secrets or key file.
  const sums = /sha256sum (postgres-globals\.sql[^>]*) > SHA256SUMS/.exec(text)?.[1] ?? '';
  assert.equal(sums.trim(), 'postgres-globals.sql postgres-datacube.dump postgres-polaris.dump seaweedfs-data.tar polaris-state.tar map-regions.tar config.tar manifest.json');
});

test('the CLI pauses writes while the independent backup tool reads data volumes and stores keys separately', () => {
  const { backup, restore } = composeServices();
  assert.equal(backup.depends_on, undefined, 'depends_on would make the compose run rise (again) the API or Polaris');
  const volumes = backup.volumes.filter(volume => typeof volume === 'string');
  for (const data of ['seaweedfs_data', 'polaris_state', 'map_regions', 'idp_data', 'storage_client']) assert.ok(volumes.includes(`${data}:/volumes/${data}:ro`), `${data} needs to be read-only in backup`);
  assert.deepEqual(backup.secrets.map(secret => (typeof secret === 'string' ? secret : secret.target)), secretNames.map(name => (name === 's3_iam.json' ? 's3_iam.json' : name)));
  const binds = backup.volumes.filter(volume => typeof volume === 'object').map(volume => volume.target).sort();
  assert.deepEqual(binds, ['/backup', '/chaves', '/ledger-out'], 'data package, keys and copy of ledger in different folders');
  assert.equal(backup.mem_limit, '512m');
  assert.deepEqual(backup.networks, ['internal']);
  // The restor only writes in the volumes of the restored installation, which are those of the Compose project; the origin of the ledger is read only.
  assert.ok(restore.volumes.includes('ledger_source:/ledger-source:ro'));
  assert.ok(restore.volumes.includes('map_regions:/volumes/map_regions'));
  assert.equal(restore.mem_limit, '256m');
});

test('the deletion ledger survives purge outside the backup package', () => {
  const { backup, restore } = composeServices();
  const document = read('compose/services/backup.yaml');
  assert.match(document, /ledger:\n\s+external: true\n\s+name: \$\{DATACUBE_LEDGER_VOLUME/);
  assert.match(document, /ledger_source:\n\s+external: true/);
  assert.ok(backup.volumes.includes('ledger:/ledger'));
  assert.ok(restore.volumes.includes('ledger:/ledger'));
  // The package is recorded in /backup/<id>; the ledger lives in /ledger and is never copied into it.
  assert.ok(!/cp [^\n]*\/ledger[^\n]*\$out|tar [^\n]*\/ledger/.test(script()), 'ledger does not enter the package');
});

test('restore-finish uses the API image, internal networks and minimum read credentials without bind mounts', () => {
  const finish = composeServices()['restore-finish'];
  assert.equal(finish.image, 'datacube-api:local');
  assert.ok(finish.volumes.every(volume => typeof volume === 'string'), 'no bid mount in Node');
  assert.deepEqual(finish.secrets, ['admin_database_url', 's3_gateway_access_key', 's3_gateway_secret_key']);
  assert.equal(finish.mem_limit, '192m');
  assert.ok(finish.volumes.includes('storage_client:/var/lib/datacube/storage-client:ro'));
  assert.equal(finish.environment.DATACUBE_RESTORE_GATE_FILE, '/var/lib/datacube/restore/gate.json');
});

test('only restored installations enable the read-only API gate', () => {
  const api = composeServices().api;
  assert.equal(api.environment.DATACUBE_RESTORE_GATE_FILE, '${DATACUBE_RESTORE_GATE_FILE:-}');
  assert.ok(api.volumes.includes('restore_gate:/var/lib/datacube/restore:ro'));
});

test('backup uses 512 MiB of the worker allocation while the worker is stopped', () => {
  const profile = loadProfile();
  assert.equal(profile.services.backup.exclusiveWith, 'worker');
  assert.equal(profile.services.backup.memoryMiB, profile.services.worker.memoryMiB);
  assert.deepEqual(checkBudget(profile, composeServices()), []);
  const bigger = composeServices();
  bigger.backup.mem_limit = '600m';
  bigger.backup.memswap_limit = '600m';
  profile.services.backup.memoryMiB = 600;
  assert.ok(checkBudget(profile, bigger).some(problem => /transitório backup de 600 MiB não cabe no espaço do worker \(512 MiB\)/.test(problem)));
  // Without the statement that it divides the worker's space, 512 MiB would not fit in the margin of 480 MiB.
  const undeclared = loadProfile();
  delete undeclared.services.backup.exclusiveWith;
  assert.ok(checkBudget(undeclared, composeServices()).some(problem => /não cabe na margem/.test(problem)));
});
