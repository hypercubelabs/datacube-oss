// Prepares the actual customers of the HS2 (DAT-279, CMP-02/CMP-03): `node prepare.mjs <pasta>`.
// Download once, with network, only open software with locked versions:
//   - python/impyla: impyla and dependencies (python-impyla.txt), the Python client of the screen;
//   - python/dbt: dbt-core and dbt-hive (python-dbt.txt), the screen dbt client;
//   - go/mod: the cache of gohive modules (go/go.mod and go/go.sum), the Go client of the screen;
//   - java: Apache Hive JDBC 4.0.1 standalone (SHA-256 checked), Java driver and Tableau driver (Other Databases (JDBC));
//   - the image of JRE (eclipse-temurin, per digest) running Java.
// Then the `test/pg/sql-gateway-clients.test.ts` test runs each client in a networkless container
// (`--network none`), with DATACUBE_TEST_HS2_CLIENTS=<paste>. Proxy output and proxy certificate, if any, come
// from the environment (HTTPS_PROXY/HTTP_PROXY and PIP_CERT); No secret is recorded.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PYTHON_IMAGE = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';
export const JAVA_IMAGE = 'eclipse-temurin@sha256:0eda5830ed7b669abc246a8dc520ea8a23cab06f9a8d4b6964109e2f2394e46f';
export const HIVE_JDBC = { name: 'hive-jdbc-4.0.1-standalone.jar', url: 'https://repo1.maven.org/maven2/org/apache/hive/hive-jdbc/4.0.1/hive-jdbc-4.0.1-standalone.jar', sha256: '5d74bb0130aae6a8a2fad9cf5ffa1608974a55f1013464334490f7e06311959e' };

const here = dirname(fileURLToPath(import.meta.url));
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} finished with ${result.status ?? result.signal}`);
};

async function main() {
  const target = process.argv[2] ? resolve(process.argv[2]) : '';
  if (!target) throw new Error('uso: node prepare.mjs <pasta>');
  for (const dir of ['python', 'go/mod', 'java']) mkdirSync(join(target, dir), { recursive: true });
  const proxy = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'].flatMap(name => process.env[name] ? ['-e', `${name}=${process.env[name]}`] : []);
  const cert = process.env.PIP_CERT && existsSync(process.env.PIP_CERT) ? ['-e', 'PIP_CERT=/proxy-ca.crt', '-v', `${resolve(process.env.PIP_CERT)}:/proxy-ca.crt:ro`] : [];
  // --no-deps with the locked list: the same tree with each preparation (dbt-hive kerbs stay out: only serves Kerberos authentication).
  for (const [name, list, layout] of [['impyla', 'python-impyla.txt', '--target'], ['dbt', 'python-dbt.txt', '--prefix']]) {
    if (existsSync(join(target, 'python', name))) continue;
    run('docker', ['run', '--rm', '--network', 'host', ...proxy, ...cert, '-v', `${join(here, list)}:/req.txt:ro`, '-v', `${join(target, 'python')}:/out`, PYTHON_IMAGE,
      'pip', 'install', '--root-user-action=ignore', '--disable-pip-version-check', '--no-compile', '--no-deps', layout, `/out/${name}`, '-r', '/req.txt']);
  }
  const env = { ...process.env, GOMODCACHE: join(target, 'go', 'mod'), GOFLAGS: '-modcacherw' };
  run('go', ['mod', 'download', 'all'], { cwd: join(here, 'go'), env });
  const jar = join(target, 'java', HIVE_JDBC.name);
  if (!existsSync(jar)) {
    const response = await fetch(HIVE_JDBC.url);
    if (!response.ok) throw new Error(`Hive JDBC: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== HIVE_JDBC.sha256) throw new Error(`Hive JDBC: SHA-256 ${digest} does not check`);
    writeFileSync(jar, bytes);
  } else if (createHash('sha256').update(readFileSync(jar)).digest('hex') !== HIVE_JDBC.sha256) throw new Error('Hive JDBC: folder file does not check');
  if (spawnSync('docker', ['image', 'inspect', JAVA_IMAGE], { stdio: 'ignore' }).status !== 0) run('docker', ['pull', JAVA_IMAGE]);
  console.log(`Customers ready on ${target}. Run the test with DATACUBE_TEST_HS2_CLIENTS=${target}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
