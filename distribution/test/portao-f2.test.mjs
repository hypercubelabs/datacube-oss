// F2 Gate (DAT-52): the report (F2 criteria, Tess "not measured"), the Compose complement of the synthetic model and the `gate f2` command in the two CLIs.
// No installation: The end-to-end suite runs by `datacube gate f2` on a disposable machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { buildReport, criteriaF2, liteStepsF2, tessOf, toMarkdown } from '../ci/portao/relatorio-lib.mjs';
import { distribution, read, repository } from './lib/load.mjs';

const passed = (criterion, count) => Array.from({ length: count }, (_, index) => ({ name: `${criterion} teste ${index}`, file: 'x.test.ts', criterion, status: 'passed', explicit: true, durationMs: 1 }));
const suite = () => ({ schema: 1, tests: criteriaF2.flatMap(criterion => passed(criterion.id, criterion.minTests)) });
const step = (name, status = 'passed') => ({ step: name, title: name, criteria: [], status, checks: [{ name: 'x', ok: status !== 'failed' }], seconds: 2 });
const lite = () => ({ a: step('a'), b: step('b'), c: step('c') });
const base = { sha: 'abc', runId: '1', runAttempt: '1', repository: 'o/r', phase: 'f2' };

test('F2 requires all eight workflow steps and eight security criteria', () => {
  assert.equal(criteriaF2.length, 16);
  const green = buildReport({ ...base, suite: suite(), lite: lite(), memory: null });
  assert.equal(green.result, 'passou');
  assert.equal(green.phase, 'F2');
  assert.deepEqual(Object.keys(green.lite), Object.keys(liteStepsF2));
  const noC = buildReport({ ...base, suite: suite(), lite: { a: step('a'), b: step('b') }, memory: null });
  assert.equal(noC.criteria.find(row => row.id === 'F2-SEC-09').status, 'ausente');
  const skipped = buildReport({ ...base, suite: suite(), lite: { ...lite(), c: step('c', 'skipped') }, memory: null });
  assert.equal(skipped.criteria.find(row => row.id === 'F2-SEC-09').status, 'parcial');
  const failing = suite();
  failing.tests[0].status = 'failed';
  assert.equal(buildReport({ ...base, suite: failing, lite: lite(), memory: null }).result, 'reprovou');
  assert.equal(buildReport({ ...base, suite: null, lite: lite(), memory: null }).result, 'incompleto');
});

test('F2 minimum counts match the workflow and security test files', () => {
  const dir = join(repository, 'tests', 'f2');
  const files = readdirSync(dir).filter(name => /^(fluxo|sec)-\d{2}.*\.test\.ts$/.test(name));
  for (const criterion of criteriaF2) {
    const [, kind, number] = /^F2-(SEC|FLUXO)-(\d{2})$/.exec(criterion.id);
    const prefix = `${kind.toLowerCase()}-${number}`;
    const count = files.filter(name => name.startsWith(prefix)).reduce((total, name) => total + (readFileSync(join(dir, name), 'utf8').match(new RegExp(`^test\\('${criterion.id} `, 'gm')) ?? []).length, 0);
    assert.equal(count, criterion.minTests, `${criterion.id}: ${count} teste(s), minTests ${criterion.minTests}`);
    assert.ok(files.some(name => name.startsWith(prefix)), `${criterion.id}: no file`);
  }
});

test('Tess reports missing cost and latency measurements explicitly', () => {
  assert.equal(tessOf(null).calls, 0);
  assert.equal(tessOf(null).costUsd, 'não medido');
  assert.equal(tessOf({ tessMetrics: [{ mode: 'ask', ms: 40, inputTokens: null, outputTokens: null, costUsd: null, costKind: null }] }).inputTokens, 'não medido');
  const measured = tessOf({ tessMetrics: [{ mode: 'ask', ms: 30, inputTokens: 10, outputTokens: 5, costUsd: '0', costKind: 'observed' }, { mode: 'act', ms: 50, inputTokens: 20, outputTokens: 7, costUsd: '0', costKind: 'observed' }] });
  assert.deepEqual([measured.inputTokens, measured.outputTokens, measured.latencyMs.max], [30, 12, 50]);
  const markdown = toMarkdown(buildReport({ ...base, suite: suite(), lite: lite(), memory: null, world: { tessMetrics: [] } }));
  assert.match(markdown, /Portão F2: PASSOU/);
  assert.match(markdown, /Tess: custo e latência/);
  assert.match(markdown, /não medido/);
});

test('F2 isolates the synthetic model and test issuer within profile limits', () => {
  const document = parse(read('compose/gate/f2.yaml'));
  const model = document.services['modelo-sintetico'];
  assert.equal(model.image, 'datacube-api:local');
  assert.ok(!('ports' in model), 'without published door');
  assert.deepEqual(model.networks, ['internal']);
  assert.equal(model.read_only, true);
  assert.deepEqual(model.cap_drop, ['ALL']);
  assert.ok(model.mem_limit && model.pids_limit);
  assert.equal(document.services.api.environment.DATACUBE_MODEL_LOCAL_HOSTS, 'modelo-sintetico:8080');
  assert.ok(!('DATACUBE_MODEL_CLOUD_HOSTS' in document.services.api.environment), 'The cloud continues to be unsuitable');
  assert.ok(document.services['idp-teste'] && document.services.api.environment.DATACUBE_OIDC_JWKS_URI);
  assert.equal(document.networks.internal.internal, true);
  assert.ok(readFileSync(join(distribution, 'compose/gate/modelo-sintetico.mjs'), 'utf8').includes('/chat/completions'));
});

test('both CLIs support F2 and allow only F1 and F2 Compose overrides', () => {
  const sh = read('cli/gate.sh');
  const ps = read('cli/gate.ps1');
  for (const text of [sh, ps]) {
    assert.match(text, /tests\/f2\/reporter\.mjs/);
    assert.match(text, /tests\/f2\/fluxo-\*\.test\.ts tests\/f2\/sec-\*\.test\.ts/);
    assert.match(text, /modelo-sintetico/);
    assert.match(text, /f2\.yaml/);
  }
  assert.match(sh, /f1\|f2\) GATE_PHASE=\$1/);
  assert.match(ps, /@\('f1', 'f2'\) -notcontains/);
  assert.match(read('cli/datacube.sh'), /gate f2 --lite/);
});
