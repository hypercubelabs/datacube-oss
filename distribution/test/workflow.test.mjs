// Installation proof parts (DAT-31) that are in the repository: login helper, test image and backup scripts.
// GitHub Actions worksflows came out on 22/11/2026 (Hypercube no longer uses Actions); the races run by `datacube gate`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { read, repository } from './lib/load.mjs';

test('the harness passes a random password through stdin without embedding an identity', () => {
  const helper = read('ci/setup-login.sh');
  assert.match(helper, /\[ "\$\{CI:-\}" = true \]/);
  assert.match(helper, /password=\$\(openssl rand -hex 32\)/);
  assert.match(helper, /printf[^\n]*"\$password"[^\n]*\|\n\s+docker run[^\n]*setup\.ts > "\$temporary"/);
});

test('the CI image uses pinned Python and Node versions and verified wheels', () => {
  const dockerfile = read('distribution/ci/armazenamento/Dockerfile', repository);
  const node = JSON.parse(read('distribution/lock/images.lock.json', repository)).images.find(image => image.name === 'node');
  assert.ok(dockerfile.includes(node.ref), 'Lock Node');
  assert.ok(dockerfile.includes('python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49'), 'Python 3.12.11 of matrix F0');
  assert.match(dockerfile, /--require-hashes --only-binary=:all: --no-deps/);
  // Windows checkout CRLF cannot break the comparison (the .gitattributes also fixes LF in both files).
  const lines = text => text.split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  const lock = lines(read('adapters/engines/iceberg-publisher/requirements.lock', repository));
  const f0 = lines(read('spikes/data/requirements.lock', repository));
  assert.ok(lock.every(line => /^[A-Za-z0-9_.-]+==\S+ --hash=sha256:[0-9a-f]{64}$/.test(line)), 'Every line has version and hash');
  assert.ok(lock.every(line => f0.includes(line)), 'each line of the adapter lock is a lock line of F0, without change');
});

test('both gate scripts provide the DuckDB build context and library tree', () => {
  const dockerfile = read('distribution/ci/armazenamento/Dockerfile', repository);
  assert.match(dockerfile, /COPY --from=duckdb /, 'Dockerfile searches for the lock and installer of DuckDB in the named context');
  assert.match(dockerfile, /--expect "\$\{DUCKDB_TREE\}"/, 'and check the installed tree');
  const builders = [];
  for (const file of ['distribution/cli/gate.sh', 'distribution/cli/gate.ps1']) {
    read(file, repository).split(/\r?\n/).forEach((line, index) => {
      if (/docker build/.test(line) && /ci[\\/]armazenamento[\\/]Dockerfile/.test(line)) builders.push({ file, line: index + 1, text: line });
    });
  }
  // The two CLIs build the image: if someone changes the way they build, the test warns instead of letting the gate break down on its own.
  assert.ok(builders.length >= 2, `expected 2 test image builders, found ${builders.length}`);
  for (const { file, line, text } of builders) {
    // In PowerShell the value comes from variable mounted without double quotation marks ($duckdbContext, $duckdbTree); in others, the literal text.
    assert.match(text, /--build-context ("?duckdb=|\$duckdbContext\b)/, `${file}:${line} builds the image without --build-context duckdb=...`);
    assert.match(text, /--build-arg ("?DUCKDB_TREE=|\$duckdbTree\b)/, `${file}:${line} builds the image without --build-arg DUCKDB_TREE`);
  }
});

test('backup CI scripts parse successfully and the memory report reads the profile limit', () => {
  for (const script of ['prova.sh', 'varrer-segredos.sh']) {
    const check = spawnSync('sh', ['-n', `${repository}distribution/ci/backup/${script}`], { encoding: 'utf8' });
    assert.equal(check.status, 0, `${script}: ${check.stderr}`);
  }
  assert.match(read('distribution/ci/backup/relatorio-memoria.mjs', repository), /profile\.services\.backup\.memoryMiB/);
  const prova = read('distribution/ci/backup/prova.sh', repository);
  assert.match(prova, /--network "\$\{projeto\}_storage"/);
  assert.match(prova, /docker network connect "\$\{projeto\}_internal"/);
});
