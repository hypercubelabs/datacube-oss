// Transient tool: stdin in lines (email, password, port), stdout only setting up with bcrypt. Password will not go to argv, file or log.
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';

try {
  let raw = '';
  for await (const chunk of process.stdin) { raw += chunk; if (Buffer.byteLength(raw) > 8192) throw new Error(); }
  if (process.argv[2] === 'relocate') {
    const config = JSON.parse(raw), port = Number(process.argv[3]);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error();
    config.issuer = `http://127.0.0.1:${port}/auth/identity`;
    config.staticClients.find((client: { id: string }) => client.id === 'datacube-web').redirectURIs = [`http://127.0.0.1:${port}/auth/callback`];
    config.staticClients.find((client: { id: string }) => client.id === 'datacube-bootstrap').redirectURIs = [`http://127.0.0.1:${port}/auth/bootstrap/callback`];
    process.stdout.write(JSON.stringify(config));
    process.exit(0);
  }
  const [email, password, portText] = raw.replace(/\r/g, '').split('\n');
  const port = Number(portText);
  if (typeof email !== 'string' || !/^[^\s@]{1,100}@[^\s@]{1,150}$/.test(email) || typeof password !== 'string' || password.length < 14 || Buffer.byteLength(password) > 72 || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error();
  const origin = `http://127.0.0.1:${port}`;
  const config = {
    issuer: `${origin}/dex`, storage: { type: 'sqlite3', config: { file: '/var/dex/dex.db' } },
    web: { http: '0.0.0.0:5556' }, logger: { level: 'error', format: 'json' },
    oauth2: { grantTypes: ['authorization_code'], responseTypes: ['code'], pkce: { enforce: true, codeChallengeMethods: ['S256'] } },
    expiry: { idTokens: '10m', signingKeys: '6h' }, enablePasswordDB: true,
    staticClients: [
      { id: 'datacube-web', name: 'Datacube', public: true, redirectURIs: [`${origin}/auth/callback`] },
      { id: 'datacube-api', name: 'Datacube API', public: true, trustedPeers: ['datacube-web', 'datacube-bootstrap', 'datacube-cli'], redirectURIs: [] },
      { id: 'datacube-bootstrap', name: 'Administrador inicial do Datacube', public: true, redirectURIs: [`${origin}/auth/bootstrap/callback`] },
      { id: 'datacube-cli', name: 'Datacube CLI', public: true, redirectURIs: [] },
    ],
    staticPasswords: [{ email, username: email, userID: randomUUID(), hash: await bcrypt.hash(password, 12) }],
  };
  process.stdout.write(JSON.stringify(config));
} catch { console.error('setup refused: inform real email, 14 character password to 72 bytes and valid port; no secret was printed'); process.exitCode = 1; }
