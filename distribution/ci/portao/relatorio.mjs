// Mount the F1 or F2 gate report (--phase f2; --world f2-world.json brings the measurement of Tess) (JSON and Markdown) from what the gate left: the JSON of the suite (rapporteur by criterion), the steps of the lite script and the samples
// memory of docker stats. Markdown goes also to job summary ($GITHUB_STEP_SUMMARY). Leaves with 0 only if all criteria are green.
// Uso: node relatorio.mjs --out PASTA [--suite suite.json] [--lite PASTA-DOS-PASSOS] [--memory amostras.csv] [--project datacube]
//        [--sha SHA] [--head-sha SHA] [--run-id ID] [--run-attempt N] [--repository dono/repo]
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReport, memoryOf, toMarkdown } from './relatorio-lib.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const out = args.get('--out');
if (!out) {
  console.error('uso: node relatorio.mjs --out PASTA [--suite suite.json] [--lite PASTA] [--memory amostras.csv] [--project datacube] [--sha SHA] [--head-sha SHA] [--run-id ID] [--run-attempt N] [--repository dono/repo]');
  process.exit(64);
}
const read = file => (file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const phase = args.get('--phase') === 'f2' ? 'f2' : 'f1';
const suite = read(args.get('--suite'));
const world = phase === 'f2' ? read(args.get('--world')) : null;
const lite = {};
for (const step of ['a', 'b', 'c']) {
  const result = read(args.get('--lite') ? join(args.get('--lite'), `${step}.json`) : null);
  if (result) lite[step] = result;
}
const profile = JSON.parse(readFileSync(new URL('../../profiles/compact.json', import.meta.url), 'utf8'));
const budget = Object.fromEntries(Object.entries(profile.services).map(([name, service]) => [name, service.memoryMiB]));
const project = args.get('--project') ?? 'datacube';
const csv = args.get('--memory') && existsSync(args.get('--memory')) ? readFileSync(args.get('--memory'), 'utf8') : '';
const memory = csv ? memoryOf(csv, project, budget) : null;
const report = buildReport({
  sha: args.get('--sha') ?? process.env.GITHUB_SHA, headSha: args.get('--head-sha'), runId: args.get('--run-id') ?? process.env.GITHUB_RUN_ID,
  runAttempt: args.get('--run-attempt') ?? process.env.GITHUB_RUN_ATTEMPT, repository: args.get('--repository') ?? process.env.GITHUB_REPOSITORY,
  suite, lite, memory, profileLimitMiB: profile.limitMiB, phase, world,
});
const markdown = toMarkdown(report);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, `portao-${phase}.json`), `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(join(out, `portao-${phase}.md`), markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
console.log(markdown);
process.exit(report.result === 'passou' ? 0 : 1);
