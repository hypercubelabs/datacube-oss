// LOCAL test of the F1 suite, without Docker and without installation: Disposable PostgreSQL (DATACUBE_TEST_PG_ADMIN_URL, see platform/README.md), API in
// process with IdP test and storage FALSO (memory publisher). It's good for finding a writing error in the suite before spending an execution of the runner;
// NOT the gate: the evidence with Polaris, SeaweedFS, dispatcher and Docker are out (jump alone) and the result is not worth it as evidence.
// Usage: tests/f1/local.ts node [arquivo.test.ts ...] (no arguments run all sec-*.test.ts that do not need Docker)
//      node tests/f1/local.ts --lite a (wheel the step (a) of the lite script, which also does not need Docker)
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildApp } from '../../platform/api/src/index.ts';
import { securityFromEnv } from '../../platform/api/src/security-env.ts';
import { createDatabase } from '../../platform/db/src/index.ts';
import { createTestDb } from '../../platform/db/test/pg/helpers.ts';
import { Issuer, audience, generateKey, issuerUrl } from './support/issuer.ts';
import { Tools, seed } from './support/world.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const base = mkdtempSync(join(tmpdir(), 'f1-local-'));
const secretsDir = join(base, 'secrets');
const stateDir = join(base, 'state');
const sharedDir = join(base, 'shared');
for (const dir of [secretsDir, stateDir, sharedDir]) mkdirSync(dir, { recursive: true });

const testDb = await createTestDb();
const appPassword = randomBytes(16).toString('hex');
await testDb.admin.query(`ALTER ROLE datacube_app WITH LOGIN PASSWORD '${appPassword}'`);
const appUrl = new URL(testDb.adminUrl);
appUrl.username = 'datacube_app';
appUrl.password = appPassword;
const cursorKey = randomBytes(32).toString('base64');
const policyKey = randomBytes(32).toString('base64');
writeFileSync(join(secretsDir, 'app_database_url'), appUrl.toString());
writeFileSync(join(secretsDir, 'admin_database_url'), testDb.adminUrl);
writeFileSync(join(secretsDir, 'cursor_key'), cursorKey);
writeFileSync(join(secretsDir, 'policy_key'), policyKey);

const issuer = new Issuer(generateKey('k-f1-local'));
issuer.save(stateDir, sharedDir);
const jwks = createServer((request, response) => {
  if (request.url !== '/jwks.json') { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(issuer.jwks()));
});
await new Promise<void>(resolve => jwks.listen(0, '127.0.0.1', resolve));
const jwksUri = `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/jwks.json`;

const security = securityFromEnv({
  DATACUBE_OIDC_ISSUER: issuerUrl, DATACUBE_OIDC_AUDIENCE: audience, DATACUBE_OIDC_JWKS_URI: jwksUri, DATACUBE_OIDC_ALLOW_INSECURE_HTTP: 'true',
  DATACUBE_CURSOR_KEY: cursorKey, DATACUBE_POLICY_KEY: policyKey,
});
const apiDb = createDatabase({ connectionString: appUrl.toString(), max: 8 });
const unexpected: unknown[] = [];
const app = buildApp({ context: { db: apiDb, security: security ?? undefined, readiness: [] }, onError: error => unexpected.push(error) });
await app.listen({ host: '127.0.0.1', port: 0 });
const api = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

const env = { ...process.env, F1_API: api, F1_API_INTERNAL: api, F1_SECRETS: secretsDir, F1_STATE: stateDir, F1_ROUND: randomBytes(3).toString('hex'), F1_STORAGE: 'fake', F1_DOCKER: '0' };
Object.assign(process.env, env);

let code = 1;
try {
  const tools = Tools.open();
  try {
    await seed(tools);
  } finally {
    await tools.close();
  }
  const requested = process.argv.slice(2);
  const files = requested.length > 0 ? requested : readdirSync(here).filter(name => /^sec-.*\.test\.ts$/.test(name));
  const command = requested[0] === '--lite' ? [join(here, 'lite', 'index.ts'), ...requested.slice(1)] : ['--test', '--test-concurrency=1', ...(process.env.F1_RELATORIO_SUITE ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${pathToFileURL(join(here, 'reporter.mjs')).href}`, `--test-reporter-destination=${process.env.F1_RELATORIO_SUITE}`] : []), ...files.map(file => join(here, file))];
  code = await new Promise<number>(resolve => {
    const child = spawn(process.execPath, command, { stdio: 'inherit', env });
    child.on('close', status => resolve(status ?? 1));
  });
  // The trail failure injected purposely by F1-SEC-11 (AuditFailure) is expected; any other unexpected API error fails the test.
  const surprising = unexpected.filter(error => !(error instanceof Error && error.name === 'AuditFailure'));
  if (surprising.length > 0) {
    console.error(`the API had ${surprising.length} erro(s) inesperado(s):`, surprising.slice(0, 3));
    code = code || 1;
  }
} finally {
  await app.close();
  await apiDb.close();
  await new Promise<void>(resolve => { jwks.closeAllConnections(); jwks.close(() => resolve()); });
  await testDb.drop();
  rmSync(base, { recursive: true, force: true });
}
process.exit(code);
