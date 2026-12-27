// Backup memory (DAT-35): The tool container peak during `datacube backup` by two methods against the profile limit of 512 MiB.
//   1. docker stats per second (sample-memory.sh, same job armazenamento.yml sampler), only from the `backup` service lines;
//   2. the peak of the container's own cgroup (memory.peak), which the tool records in backup-report.json and which includes tar file cache.
// Write Markdown in the job summary ($GITHUB_STEP_SUMMARY) and JSON in <output>/memoria.json (artefact). Failed if any peaks pass from the limit.
// Use: node relatorio-memoria.mjs <amostras.csv> <backup-report.json> <saida-dir> <project>
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const [samplesFile, reportFile, outDir, project = 'datacube'] = process.argv.slice(2);
if (!samplesFile || !reportFile || !outDir) {
  console.error('uso: node relatorio-memoria.mjs <amostras.csv> <backup-report.json> <saida-dir> <projeto>');
  process.exit(64);
}

const profile = JSON.parse(readFileSync(new URL('../../profiles/compact.json', import.meta.url), 'utf8'));
const limitMiB = profile.services.backup.memoryMiB;
const units = { B: 1, KB: 1000, MB: 1000 ** 2, GB: 1000 ** 3, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3 };
const toBytes = text => {
  const match = /^([\d.]+)\s*([A-Za-z]+)$/.exec(text.trim());
  const factor = match ? units[match[2].toUpperCase()] : undefined;
  return factor ? Number(match[1]) * factor : null;
};

let peakBytes = 0;
let samples = 0;
const prefix = new RegExp(`^${project}-backup-run-`);
for (const line of readFileSync(samplesFile, 'utf8').split('\n')) {
  const [name, usage] = line.split(';');
  if (!name || !usage || !prefix.test(name)) continue;
  const used = toBytes(usage.split('/')[0] ?? '');
  if (used === null) continue;
  samples += 1;
  peakBytes = Math.max(peakBytes, used);
}
const report = JSON.parse(readFileSync(reportFile, 'utf8'));
const cgroup = Number(report.cgroupPeakMiB);
const stats = Math.round(peakBytes / 1024 / 1024);

const lines = [
  '## Memória do backup (pico do contêiner da ferramenta)',
  '',
  `Teto do perfil: **${limitMiB} MiB** (o espaço do worker; o backup nunca roda junto dele). Backup ${report.backupId}: ${report.seconds} s, ${report.datasets} dataset(s), ledger até o checkpoint ${report.ledgerCheckpoint}.`,
  '',
  '| Método | Pico (MiB) | % do teto |',
  '|---|---:|---:|',
  `| docker stats, a cada segundo (${samples} amostras) | ${samples ? stats : 'sem amostra'} | ${samples ? Math.round((stats / limitMiB) * 100) : '-'}% |`,
  `| cgroup do contêiner (memory.peak, inclui o cache de arquivos) | ${Number.isFinite(cgroup) ? cgroup : 'indisponível'} | ${Number.isFinite(cgroup) ? Math.round((cgroup / limitMiB) * 100) : '-'}% |`,
  '',
];
mkdirSync(outDir, { recursive: true });
writeFileSync(`${outDir}/memoria.json`, `${JSON.stringify({ limitMiB, backupId: report.backupId, seconds: report.seconds, dockerStats: { samples, peakMiB: stats }, cgroupPeakMiB: Number.isFinite(cgroup) ? cgroup : null }, null, 2)}\n`);
writeFileSync(`${outDir}/memoria.md`, lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
const worst = Math.max(Number.isFinite(cgroup) ? cgroup : 0, samples ? stats : 0);
if (worst >= limitMiB * 0.9) console.log(`::warning::the backup has reached ${worst} MiB of ${limitMiB} MiB`);
process.exit(worst > limitMiB || (!samples && !Number.isFinite(cgroup)) ? 1 : 0);
