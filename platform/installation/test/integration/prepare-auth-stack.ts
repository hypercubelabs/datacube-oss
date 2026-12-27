// Only private fixing of the harness; it does not create user or alter an installation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { browserIdpConfiguration, generateIdentityTls } from '../../src/idp-configuration.ts';
import {gatewayOriginConfiguration} from '../../src/apps-origin.ts';

try {
  const root = process.env.DATACUBE_AUTH_HARNESS_DIR;
  if (!root) throw Error();
  mkdirSync(`${root}/keys`);
  mkdirSync(`${root}/probe`);
  const write = (name: string, value: unknown) => writeFileSync(`${root}/${name}`, typeof value === 'string' ? value : JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  const random = () => randomBytes(32).toString('base64url');
  const superuserPassword = random(), appPassword = random(), ticket = random();
  for (const [name, value] of Object.entries(await generateIdentityTls())) write(`keys/${name}`, value);
  write('keys/dex_config', browserIdpConfiguration(18470));
  write('keys/pg_superuser_password', superuserPassword);
  write('keys/admin_database_url', `postgresql://postgres:${superuserPassword}@postgres:5432/datacube`);
  write('keys/app_password', appPassword);
  write('keys/app_database_url', `postgresql://datacube_app:${appPassword}@postgres:5432/datacube`);
  for (const name of ['cursor_key', 'policy_key', 'secret_key']) write(`keys/${name}`, randomBytes(32).toString('base64'));
  write('keys/idp_legacy_users', []);
  write('keys/browser_setup_ticket', { token: ticket, expiresAt: new Date(Date.now() + 600_000).toISOString() });
  write('gateway-origin.conf', gatewayOriginConfiguration(18470));
  write('probe/operator.json', { email: 'full-auth-harness@example.invalid', password: random(), nextPassword: random(), ticket });
  console.log('Authentication stack fixture prepared; no account created.');
} catch { console.error('Authentication stack preparation failed.'); process.exitCode = 1; }
