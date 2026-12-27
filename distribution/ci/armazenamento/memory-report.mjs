// Job armazenamento.yml memory report: the PICO of each container of the installation (docker stats samples), with emphasis on Polaris
// and SeaweedFS, against the limit (mem_limit) and the budget of distribution/profiles/compact.json. Write Markdown in Job Summary
// ($GITHUB_STEP_SUMMARY) and JSON in <output>/memoria.json (artefact). Failed only if some container was killed by memory loss.
// Use: node memory-report.mjs <amostras.csv> <saida-dir> <project>
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const [samplesFile, outDir, project = 'datacube'] = process.argv.slice(2);
if (!samplesFile || !outDir) {
  console.error('uso: node memory-report.mjs <amostras.csv> <saida-dir> <projeto>');
  process.exit(64);
}

const units = { B: 1, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3 };
const toBytes = text => {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(text.trim());
  if (!match) return null;
  const factor = units[match[2].toUpperCase()];
  return factor ? Number(match[1]) * factor : null;
};
const mib = bytes => Math.round(bytes / 1024 / 1024);

const peaks = new Map();
let samples = 0;
for (const line of readFileSync(samplesFile, 'utf8').split('\n')) {
  const [name, usage] = line.split(';');
  if (!name || !usage) continue;
  const [used, limit] = usage.split('/');
  const usedBytes = toBytes(used ?? '');
  const limitBytes = toBytes(limit ?? '');
  if (usedBytes === null || limitBytes === null) continue;
  samples += 1;
  const peak = peaks.get(name) ?? { peak: 0, limit: limitBytes, samples: 0 };
  peak.peak = Math.max(peak.peak, usedBytes);
  peak.limit = limitBytes;
  peak.samples += 1;
  peaks.set(name, peak);
}

const service = name => name.replace(new RegExp(`^${project}-`), '').replace(/-\d+$/, '');
const budget = JSON.parse(readFileSync(new URL('../../profiles/compact.json', import.meta.url), 'utf8')).services;
const rows = [...peaks.entries()]
  .map(([name, value]) => ({ container: name, service: service(name), peakMiB: mib(value.peak), limitMiB: mib(value.limit), percent: Math.round((value.peak / value.limit) * 100), budgetMiB: budget[service(name)]?.memoryMiB ?? null, samples: value.samples }))
  .sort((a, b) => b.peakMiB - a.peakMiB);

// OOMKilled observed by Docker (the container limit was blown).
const killed = [];
for (const row of rows) {
  const inspect = spawnSync('docker', ['inspect', '-f', '{{.State.OOMKilled}}', row.container], { encoding: 'utf8' });
  if (inspect.status === 0 && inspect.stdout.trim() === 'true') killed.push(row.container);
}

const focus = rows.filter(row => ['polaris', 'seaweedfs'].includes(row.service));
const lines = [
  '## Memória medida (docker stats, pico por contêiner)',
  '',
  `${samples} amostras, uma por segundo, da subida a frio até o fim da prova. O pico inclui o cache de arquivos que o Docker conta no contêiner.`,
  '',
  '| Contêiner | Pico (MiB) | Teto (MiB) | % do teto | Orçamento do perfil (MiB) |',
  '|---|---:|---:|---:|---:|',
  ...rows.map(row => `| ${row.container} | ${row.peakMiB} | ${row.limitMiB} | ${row.percent}% | ${row.budgetMiB ?? '-'} |`),
  '',
  focus.length === 2 ? `**Polaris: pico ${focus.find(row => row.service === 'polaris').peakMiB} MiB. SeaweedFS: pico ${focus.find(row => row.service === 'seaweedfs').peakMiB} MiB.** Soma: ${focus.reduce((total, row) => total + row.peakMiB, 0)} MiB (o perfil usa 397 MiB para os dois em \`measured.peakSumMiB\`: 269 + 128, execução 39751199772; conferir se mudou).` : '**Atenção: não houve amostra de Polaris e SeaweedFS.**',
  killed.length ? `\n**Contêineres mortos por falta de memória: ${killed.join(', ')}.**` : '',
  '',
];
for (const row of rows) if (row.percent >= 90) console.log(`::warning::${row.container} reached ${row.percent}% of the ceiling (${row.peakMiB} of ${row.limitMiB} MiB)`);
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/memoria.json`, `${JSON.stringify({ samples, rows, oomKilled: killed }, null, 2)}\n`);
writeFileSync(`${outDir}/memoria.md`, lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
process.exit(killed.length || focus.length !== 2 ? 1 : 0);
