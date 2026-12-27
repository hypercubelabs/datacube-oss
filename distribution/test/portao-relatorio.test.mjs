// The F1 (distribution/ci/portao/relatorio-lib.mjs) gate report only greens one criterion with all the tests: test that fails, test skips, test without test and step of
// the absent, skipped or failed script can NOT come out green. Memory is the peak per container and the peak of the total.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCriteria, buildReport, criteria, groupOf, memoryOf, toMarkdown } from '../ci/portao/relatorio-lib.mjs';
import { distribution, repository } from './lib/load.mjs';

const passed = (criterion, count = 1) => Array.from({ length: count }, (_, index) => ({ name: `${criterion} teste ${index}`, file: 'x.test.ts', criterion, status: 'passed', durationMs: 1 }));
const allSuite = () => ({ schema: 1, tests: criteria.flatMap(criterion => passed(criterion.id, criterion.minTests)) });
const step = (name, status = 'passed', extra = {}) => ({ step: name, title: name, criteria: [], status, checks: [{ name: 'uma conferência', ok: status !== 'failed' }], seconds: 3, ...extra });
const allLite = () => ({ a: step('a'), b: step('b'), c: step('c') });

test('all twelve criteria, the suite and three script steps pass', () => {
  const report = buildReport({ sha: 'abc', runId: '1', runAttempt: '1', suite: allSuite(), lite: allLite(), memory: null });
  assert.equal(report.result, 'passou');
  assert.deepEqual(report.totals, { criteria: 12, green: 12, failed: 0, other: 0 });
  assert.equal(criteria.length, 12);
  assert.ok(report.criteria.every(row => row.proofs.every(proof => proof.status === 'verde')));
});

test('failed, skipped and missing tests affect only their own criteria', () => {
  const suite = allSuite();
  suite.tests.find(item => item.criterion === 'F1-SEC-03').status = 'failed';
  suite.tests.find(item => item.criterion === 'F1-SEC-03').detail = 'cursor devolveu linhas';
  suite.tests.find(item => item.criterion === 'F1-SEC-05').status = 'skipped';
  suite.tests.find(item => item.criterion === 'F1-SEC-05').detail = 'prova com Docker';
  suite.tests = suite.tests.filter(item => item.criterion !== 'F1-SEC-11');
  const rows = Object.fromEntries(buildCriteria(suite, allLite()).map(row => [row.id, row]));
  assert.equal(rows['F1-SEC-03'].status, 'falhou');
  assert.match(rows['F1-SEC-03'].proofs[0].detail, /cursor devolveu linhas/);
  assert.equal(rows['F1-SEC-05'].status, 'parcial');
  assert.equal(rows['F1-SEC-11'].status, 'ausente');
  assert.equal(rows['F1-SEC-01'].status, 'verde');
  const report = buildReport({ suite, lite: allLite() });
  assert.equal(report.result, 'reprovou');
  assert.deepEqual([report.totals.green, report.totals.failed, report.totals.other], [9, 1, 2]);
});

test('file-level results and skipped tests cannot establish coverage', () => {
  // node:test reports a file without any test as a test that passed, with the filename and without the criterion id (the rapporteur marks explicit: false).
  const empty = allSuite();
  empty.tests = empty.tests.filter(item => item.criterion !== 'F1-SEC-04');
  empty.tests.push({ name: 'tests/f1/sec-04.test.ts', file: 'sec-04.test.ts', criterion: 'F1-SEC-04', explicit: false, status: 'passed', durationMs: 1 });
  const rows = Object.fromEntries(buildCriteria(empty, allLite()).map(row => [row.id, row]));
  assert.equal(rows['F1-SEC-04'].status, 'ausente');
  assert.match(rows['F1-SEC-04'].proofs[0].detail, /nenhum teste deste critério rodou/);
  assert.equal(rows['F1-SEC-04'].tests.total, 0);
  // A file that did not even load (failure without id in name) continues to fail the criterion.
  const broken = allSuite();
  broken.tests = broken.tests.filter(item => item.criterion !== 'F1-SEC-04');
  broken.tests.push({ name: 'tests/f1/sec-04.test.ts', file: 'sec-04.test.ts', criterion: 'F1-SEC-04', explicit: false, status: 'failed', detail: 'import falhou', durationMs: 1 });
  assert.equal(buildCriteria(broken, allLite()).find(row => row.id === 'F1-SEC-04').status, 'falhou');
  // All jumped: partial, never green.
  const skipped = allSuite();
  for (const item of skipped.tests.filter(entry => entry.criterion === 'F1-SEC-05')) item.status = 'skipped';
  assert.equal(buildCriteria(skipped, allLite()).find(row => row.id === 'F1-SEC-05').status, 'parcial');
});

test('the node:test reporter recognizes explicit criterion IDs in test names', async () => {
  const reporter = (await import(new URL('../../tests/f1/reporter.mjs', import.meta.url).href)).default;
  const events = [
    { type: 'test:pass', data: { nesting: 0, name: 'F1-SEC-04 um teste de verdade', file: '/code/tests/f1/sec-04.test.ts', details: { duration_ms: 3 } } },
    { type: 'test:pass', data: { nesting: 0, name: '/code/tests/f1/sec-05.test.ts', file: '/code/tests/f1/sec-05.test.ts', details: { duration_ms: 1 } } },
    { type: 'test:fail', data: { nesting: 0, name: '/code/tests/f1/sec-06.test.ts', file: '/code/tests/f1/sec-06.test.ts', details: { duration_ms: 1, error: { message: 'import falhou' } } } },
  ];
  async function* source() { yield* events; }
  let out = '';
  for await (const chunk of reporter(source())) out += chunk;
  const tests = JSON.parse(out).tests;
  assert.deepEqual(tests.map(item => [item.criterion, item.explicit, item.status]), [['F1-SEC-04', true, 'passed'], ['F1-SEC-05', false, 'passed'], ['F1-SEC-06', false, 'failed']]);
});

test('a criterion remains partial below its minimum count even when all executed tests pass', () => {
  const suite = allSuite();
  const sec06 = suite.tests.filter(item => item.criterion === 'F1-SEC-06');
  suite.tests = suite.tests.filter(item => item.criterion !== 'F1-SEC-06').concat(sec06.slice(0, 3));
  const rows = Object.fromEntries(buildCriteria(suite, allLite()).map(row => [row.id, row]));
  assert.equal(rows['F1-SEC-06'].status, 'parcial');
  assert.match(rows['F1-SEC-06'].proofs[0].detail, /só 3 de 5 teste\(s\) esperados foram executados/);
  assert.equal(rows['F1-SEC-01'].status, 'verde');
  const report = buildReport({ suite, lite: allLite() });
  assert.equal(report.result, 'incompleto');
  assert.match(toMarkdown(report), /só 3 de 5 teste/);
  // Test that has been jumped does not count as executed either.
  const skipped = allSuite();
  skipped.tests.find(item => item.criterion === 'F1-SEC-02').status = 'skipped';
  assert.equal(buildCriteria(skipped, allLite()).find(row => row.id === 'F1-SEC-02').status, 'parcial');
});

test('F1 minimum counts match the security test files', () => {
  const dir = join(repository, 'tests', 'f1');
  const files = readdirSync(dir).filter(name => /^sec-\d{2}.*\.test\.ts$/.test(name));
  for (const criterion of criteria) {
    const number = criterion.id.slice(-2);
    const count = files.filter(name => name.startsWith(`sec-${number}`))
      .reduce((total, name) => total + (readFileSync(join(dir, name), 'utf8').match(new RegExp(`^test\\('${criterion.id} `, 'gm')) ?? []).length, 0);
    assert.ok(criterion.minTests >= 1, criterion.id);
    assert.equal(count, criterion.minTests, `${criterion.id}: ${count} teste(s) in the files, minTests ${criterion.minTests}`);
  }
});

test('script failures affect dependent criteria and missing backup evidence leaves SEC-09 partial', () => {
  const lite = allLite();
  lite.b = step('b', 'failed', { checks: [{ name: 'a 2ª tentativa nasceu com fencing maior', ok: false, detail: 'fencing igual' }] });
  lite.c = step('c', 'skipped', { checks: [], reason: 'pulado: backup ainda não instalado' });
  const rows = Object.fromEntries(buildCriteria(allSuite(), lite).map(row => [row.id, row]));
  assert.equal(rows['F1-SEC-06'].status, 'falhou');
  assert.match(rows['F1-SEC-06'].proofs.find(proof => proof.kind === 'lite').detail, /fencing igual/);
  assert.equal(rows['F1-SEC-09'].status, 'parcial');
  assert.match(rows['F1-SEC-09'].proofs.find(proof => proof.kind === 'lite').detail, /backup ainda não instalado/);
  const missing = Object.fromEntries(buildCriteria(allSuite(), { a: step('a') }).map(row => [row.id, row]));
  assert.equal(missing['F1-SEC-06'].status, 'ausente');
  assert.equal(missing['F1-SEC-09'].status, 'ausente');
  assert.equal(missing['F1-SEC-01'].status, 'verde');
  // Without the suite, nothing turns green.
  assert.ok(buildCriteria(null, allLite()).every(row => row.status === 'ausente'));
});

test('memory peaks use per-container and group samples with synchronized totals', () => {
  const csv = [
    // Round 1
    'datacube-api-1;100MiB / 384MiB', 'datacube-postgres-1;300MiB / 768MiB',
    // round 2: API goes up, sandbox appears
    'datacube-api-1;150.5MiB / 384MiB', 'datacube-postgres-1;250MiB / 768MiB', 'dc-att-1;40MiB / 128MiB', 'datacube-gate-123-1;200MiB / 1.465GiB',
    // round 3: the restored
    'datacube-api-1;120MiB / 384MiB', 'datacube-gate-api-1;90MiB / 384MiB', 'datacube-idp-teste-1;30MiB / 64MiB',
    'lixo sem formato',
  ].join('\n');
  const memory = memoryOf(csv, 'datacube', { api: 384, postgres: 768 });
  const by = Object.fromEntries(memory.rows.map(row => [row.container, row]));
  assert.equal(by['datacube-api-1'].peakMiB, 151);
  assert.equal(by['datacube-api-1'].budgetMiB, 384);
  assert.equal(by['datacube-api-1'].group, 'instalacao');
  assert.equal(by['datacube-gate-api-1'].group, 'restaurada');
  assert.equal(by['datacube-idp-teste-1'].group, 'idp-teste');
  assert.equal(by['datacube-gate-123-1'].group, 'teste');
  assert.equal(by['dc-att-1'].group, 'sandbox');
  assert.equal(memory.installationPeakSumMiB, 151 + 300);
  assert.equal(memory.totalPeakMiB, Math.round(150.5 + 250 + 40 + 200));
  assert.equal(memory.samples, 9);
  assert.equal(groupOf('outro', 'datacube'), 'outro');
});

test('Markdown includes the SHA, criteria, failure reasons, memory usage and limits', () => {
  const lite = allLite();
  lite.c = step('c', 'skipped', { checks: [], reason: 'pulado: backup ainda não instalado' });
  const memory = memoryOf('datacube-api-1;100MiB / 384MiB\n', 'datacube', { api: 384 });
  const markdown = toMarkdown(buildReport({ sha: '0123456789abcdef', headSha: 'fedcba9876543210', runId: '77', runAttempt: '1', repository: 'hypercubelabs/datacube-oss', suite: allSuite(), lite, memory, profileLimitMiB: 5248 }));
  assert.match(markdown, /## Portão F1: INCOMPLETO/);
  assert.match(markdown, /SHA `0123456789abcdef` \(cabeça da PR `fedcba9876543210`\)/);
  assert.match(markdown, /\[execução 77\]\(https:\/\/github\.com\/hypercubelabs\/datacube-oss\/actions\/runs\/77\)/);
  for (const criterion of criteria) assert.ok(markdown.includes(`**${criterion.id}**`));
  assert.match(markdown, /PARCIAL \(pulado: backup ainda não instalado\)/);
  assert.match(markdown, /Pico da instalação .*100 MiB.*tetos do perfil: 5248 MiB/);
  assert.match(markdown, /### Limites/);
  assert.match(markdown, /não é resistência a invasor/);
});

test('relatorio.mjs writes JSON and Markdown and exits successfully only when every check passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portao-relatorio-'));
  writeFileSync(join(dir, 'suite.json'), JSON.stringify(allSuite()));
  const liteDir = join(dir, 'lite');
  const lite = allLite();
  spawnSync('node', ['-e', `require('fs').mkdirSync(${JSON.stringify(liteDir)}, { recursive: true })`]);
  for (const [name, value] of Object.entries(lite)) writeFileSync(join(liteDir, `${name}.json`), JSON.stringify(value));
  writeFileSync(join(dir, 'amostras.csv'), 'datacube-api-1;100MiB / 384MiB\ndatacube-polaris-1;250MiB / 768MiB\n');
  const run = extra => spawnSync('node', [`${distribution}ci/portao/relatorio.mjs`, '--out', join(dir, 'saida'), '--suite', join(dir, 'suite.json'), '--lite', liteDir, '--memory', join(dir, 'amostras.csv'), '--sha', 'abc123', '--run-id', '9', '--run-attempt', '2', ...extra], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  const ok = run([]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const json = JSON.parse(readFileSync(join(dir, 'saida', 'portao-f1.json'), 'utf8'));
  assert.deepEqual([json.result, json.sha, json.run.runId, json.run.runAttempt], ['passou', 'abc123', '9', '2']);
  assert.equal(json.memory.rows.length, 2);
  assert.match(readFileSync(join(dir, 'saida', 'portao-f1.md'), 'utf8'), /## Portão F1: PASSOU/);
  // With one step to fail, the report exists and the exit is 1.
  writeFileSync(join(liteDir, 'a.json'), JSON.stringify(step('a', 'failed')));
  const bad = run([]);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, 'saida', 'portao-f1.json'), 'utf8')).result, 'reprovou');
  assert.equal(spawnSync('node', [`${distribution}ci/portao/relatorio.mjs`], { encoding: 'utf8' }).status, 64);
});
