// Use (within API image, by the `bootstrap` Compose service): node src/cli.ts bootstrap Credentials
// by secret: DATACUBE_DATABASE_ADMIN_URL(_FILE) and DATACUBE_APP_PASSWORD(_FILE); optional DATACUBE_POLARIS_DB_PASSWORD(_FILE)
// (Polaris database and role on the same server, DAT-33).
import { bootstrap } from './bootstrap.ts';
import { readSecret, requireSecret } from './secrets.ts';

const [command] = process.argv.slice(2);
if (command !== 'bootstrap') {
  console.error('uso: node src/cli.ts bootstrap');
  process.exit(64);
}
const secrets: string[] = [];
try {
  const adminUrl = requireSecret(process.env, 'DATACUBE_DATABASE_ADMIN_URL');
  const appPassword = requireSecret(process.env, 'DATACUBE_APP_PASSWORD');
  secrets.push(adminUrl, appPassword);
  const polarisPassword = readSecret(process.env, 'DATACUBE_POLARIS_DB_PASSWORD');
  if (polarisPassword) secrets.push(polarisPassword);
  const systemPassword = readSecret(process.env, 'DATACUBE_SYSTEM_PASSWORD');
  if (systemPassword) secrets.push(systemPassword);
  const { applied, skipped, polarisDatabaseCreated, adminPoliciesUpdated, installationAdmin, ownerReadsGranted, tablesNamed, workspace, legacyAlerts } = await bootstrap(adminUrl, appPassword, { ...(polarisPassword ? { polarisPassword } : {}), ...(systemPassword ? { systemPassword } : {}) });
  console.log(`applied migrations: ${applied.length ? applied.join(', ') : 'nenhuma'}; already applied: ${skipped.length}; enabled application login`);
  if (installationAdmin === 'granted') console.log('installation administrator: awarded to the first track-proven administrator (bootstrap origin)');
  if (installationAdmin === 'no_proof') console.log("installation administrator: NONE granted. The trail (identity.membership.grant operation, installation-first-admin request) does not prove a single active human. To resolve: An installation administrator grants the role by setting up the platform, or the concession is recorded (grant origin) in the fundacao.installation_admins table.");
  if (adminPoliciesUpdated.length) console.log(`admin grants updated: ${adminPoliciesUpdated.join(', ')}`);
  if (tablesNamed.length) console.log(`${tablesNamed.length} tabela(s) existente(s) named in workspace.default`);
  if (workspace.homesCreated.length || workspace.queryFilesCreated.length) console.log(`Workspace: ${workspace.homesCreated.length} Home(s), ${workspace.queryFilesCreated.length} arquivo(s) created`);
  if (legacyAlerts.migrated.length) console.log(`${legacyAlerts.migrated.length} alerta(s) legado(s) convertido(s) on alert with own SQL`);
  if (legacyAlerts.kept.length) console.log(`${legacyAlerts.kept.length} alerta(s) legado(s) without the fixed query version: follow as legacy (${legacyAlerts.kept.join(', ')})`);
  if (ownerReadsGranted.length) console.log(`read the owner granted to ${ownerReadsGranted.length} dataset(s) created by ingestion`);
  if (polarisDatabaseCreated !== null) console.log(`Polaris: ${polarisDatabaseCreated ? 'criado' : 'já existia'} database; synchronized paper`);
} catch (error) {
  // The driver message does not quote the password, but for guarantee both secrets are removed from the text before printing.
  let message = error instanceof Error ? `${error.name}: ${error.message}` : 'erro desconhecido';
  for (const secret of secrets) message = message.split(secret).join('[REDACTED]');
  console.error(`bootstrap falhou: ${message}`);
  process.exit(1);
}
