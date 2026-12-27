// CLI POSIX offline writer: no secret in stdout/argv; already private host folder (0700).
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { browserIdpConfiguration, generateIdentityTls } from './idp-configuration.ts';
import {gatewayOriginConfiguration} from './apps-origin.ts';
try {
  // DATACUBE_PUBLIC_URL (optional, via docker run -e): address by which the browser opens Datacube. Empty = http://127.0.0.1:<porta>.
  const port = Number(process.argv[2]), root = '/installation', secrets = `${root}/secrets`, publicUrl = process.env.DATACUBE_PUBLIC_URL || undefined;
  const write = (name: string, data: string) => {
    if (existsSync(`${secrets}/${name}`)) chmodSync(`${secrets}/${name}`, 0o600);
    writeFileSync(`${secrets}/${name}`, data, { mode: 0o444 }); chmodSync(`${secrets}/${name}`, 0o444);
  };
  if (process.argv[3] === 'ticket') {
    write('browser_setup_ticket', JSON.stringify({ token: randomBytes(32).toString('base64url'), expiresAt: new Date(Date.now() + 600_000).toISOString() }));
    process.exit(0);
  }
  const previous = existsSync(`${secrets}/dex_config`) ? JSON.parse(readFileSync(`${secrets}/dex_config`, 'utf8')) : undefined;
  const tlsNames = ['idp_ca', 'idp_server_key', 'idp_server_cert', 'idp_client_key', 'idp_client_cert'];
  const count = tlsNames.filter(name => existsSync(`${secrets}/${name}`)).length;
  if (existsSync(`${secrets}/browser_identity_initialized`) || previous?.issuer?.endsWith('/auth/identity')) {
    for (const name of [...tlsNames, 'idp_legacy_users', 'browser_setup_ticket', 'browser_identity_initialized']) if (!existsSync(`${secrets}/${name}`)) throw new Error();
  }
  if ((count && count !== tlsNames.length) || (existsSync(`${secrets}/browser_identity_initialized`) && count !== tlsNames.length)) throw new Error();
  if (!count) for (const [name, value] of Object.entries(await generateIdentityTls())) write(name, value);
  if (!existsSync(`${secrets}/idp_legacy_users`)) write('idp_legacy_users', JSON.stringify(previous?.staticPasswords ?? []));
  if (!existsSync(`${secrets}/browser_setup_ticket`)) write('browser_setup_ticket', JSON.stringify({ token: randomBytes(32).toString('base64url'), expiresAt: new Date(0).toISOString() }));
  write('dex_config', JSON.stringify(browserIdpConfiguration(port, previous, publicUrl)));
  write('browser_identity_initialized', '1');
  writeFileSync(`${root}/gateway-origin.conf`, gatewayOriginConfiguration(port, publicUrl), { mode: 0o644 });
} catch { console.error('identity preparation failed; restore original keys if incomplete'); process.exitCode = 1; }
