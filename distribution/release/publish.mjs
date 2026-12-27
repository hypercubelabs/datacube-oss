// Post a version of Datacube for the installer (installer F4, DAT-189). Runs on a computer with Docker and checkout of the
// repository (now the development PC; then the CI), with login to the registry made before (docker login ghcr.io).
//
//   node distribution/release/publish.mjs --version 0.2.0 [--registry ghcr.io/hypercubelabs] [--out dist-release] [--notes-url https://…] [--dry-run]
//
// 1. Builds Datacube images from this checkout (the same as `datacube up`).
// 2. Mark and send each as <record>/datacub-<service>:<version> and guard the digest returned by the record.
// 3. Add the images of third parties already pinned by digest (Compose and CLI) and sizes, to the progress bar.
// 4. Genera release.json, the datacube-<version>.tar.gz (bundle.mjs) and manifest.json package (what CLI consults to know about the new version).
// --dry-run does 1 and 3 and shows what he would send, without sending anything.
import { copyFileSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, repoRoot, validateRelease } from './bundle.mjs';
import { buildSetup, nodeVersion } from '../setup/build.mjs';
import { buildMac } from '../setup/macos/build.mjs';

// Images of Datacube: local name (what Compose uses, without ":local") and how to build.
export const DATACUBE_IMAGES = ['datacube-api', 'datacube-dispatcher', 'datacube-gateway', 'datacube-idp', 'datacube-egress', 'datacube-egress-notifications', 'datacube-egress-git', 'datacube-dashboard-renderer', 'datacube-dispatcher-database'];
const COMPOSE_SERVICES = ['api', 'dispatcher', 'gateway', 'idp', 'egress', 'egress-notifications', 'egress-git', 'dashboard-renderer'];

const REF = /([a-z0-9][a-z0-9_./-]*(?::[0-9]+)?\/?[a-z0-9_./-]*@sha256:[0-9a-f]{64})/g;

function run(cmd, args, { capture = false, cwd = repoRoot, env } = {}) {
  // In Windows, npm is npm.cmd, which only opens by shell (without it spawnSync returns null status).
  const shell = process.platform === 'win32' && cmd === 'npm';
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${result.status})`);
  return capture ? result.stdout.trim() : '';
}

// Third party images pinned by digest in Compose and CLI. Name = last piece of repository (no collision).
export function thirdPartyRefs(root = repoRoot) {
  const texts = [];
  const services = join(root, 'distribution/compose/services');
  for (const file of readdirSync(services)) if (file.endsWith('.yaml')) texts.push(readFileSync(join(services, file), 'utf8'));
  texts.push(readFileSync(join(root, 'distribution/cli/datacube.sh'), 'utf8'));
  const refs = new Set();
  for (const text of texts) for (const line of text.split('\n')) {
    if (/^\s*#/.test(line)) continue;
    for (const match of line.matchAll(REF)) if (!match[1].includes('datacube-')) refs.add(match[1]);
  }
  const named = {};
  for (const ref of [...refs].sort()) {
    const repo = ref.split('@')[0];
    let name = repo.split('/').pop().replace(/[^a-z0-9_.-]/g, '-');
    if (named[name]) name = `${name}-${ref.split(':').pop().slice(0, 8)}`;
    named[name] = ref;
  }
  return named;
}

function imageBytes(ref) {
  try { return Number(run('docker', ['image', 'inspect', ref, '--format', '{{.Size}}'], { capture: true })) || 0; } catch { return 0; }
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : fallback; };
  const version = value('--version');
  const registry = value('--registry', 'ghcr.io/hypercubelabs');
  const out = resolve(value('--out', join(repoRoot, 'dist-release')));
  const dry = args.includes('--dry-run');
  if (!version) { console.error('uso: node distribution/release/publish.mjs --version X.Y.Z [--registry R] [--out PASTA] [--notes-url https://...] [--dry-run]'); process.exit(64); }
  const notesUrl = value('--notes-url');
  if (notesUrl !== undefined && !/^https:\/\/[^\s"<>]+$/.test(notesUrl)) { console.error('--notes-url needs to be an https address'); process.exit(64); }
  mkdirSync(out, { recursive: true });

  const compose = ['compose', '--project-name', 'datacube-release', '-f', 'distribution/compose/compact.yaml'];
  const buildEnv = { BUILDX_NO_DEFAULT_ATTESTATIONS: '1', DATACUBE_HOME: join(out, 'build-home'), DATACUBE_PORT: '8470', DATACUBE_PROJECT: 'datacube-release', DATACUBE_LEDGER_VOLUME: 'datacube-release_ledger' };
  console.log('Building Datacube images...');
  run('docker', [...compose, 'build', ...COMPOSE_SERVICES], { env: buildEnv });
  run('docker', ['build', '-t', 'datacube-dispatcher-database:local', '-f', 'connectors/database/Dockerfile', '--build-arg', 'DATABASE_BASE_IMAGE=datacube-dispatcher:local', '.'], { env: buildEnv });

  const pull = thirdPartyRefs();
  console.log('Downloading third-party images to measure size...');
  for (const ref of Object.values(pull)) run('docker', ['pull', '--quiet', ref]);

  const images = {};
  const bytes = {};
  for (const name of DATACUBE_IMAGES) {
    const target = `${registry}/${name}:${version}`;
    bytes[name] = imageBytes(`${name}:local`);
    if (dry) { images[name] = `${registry}/${name}@sha256:${'0'.repeat(64)}`; console.log(`(dry-run) enviaria ${target}`); continue; }
    run('docker', ['tag', `${name}:local`, target]);
    run('docker', ['push', '--quiet', target]);
    const digests = JSON.parse(run('docker', ['image', 'inspect', target, '--format', '{{json .RepoDigests}}'], { capture: true }));
    const digest = digests.find(d => d.startsWith(`${registry}/${name}@`));
    if (!digest) throw new Error(`log did not return ${target} digest`);
    images[name] = digest;
  }
  for (const [name, ref] of Object.entries(pull)) bytes[name] = imageBytes(ref);

  // CLI in single file (cli/build/bundle.mjs), with the version of package.json from CLI. SDK enters by source code (bundle
  // aliases), without npm ci own: sdk/ has no package-lock.
  console.log('Mounting CLI in single file...');
  run('npm', ['ci', '--silent'], { cwd: join(repoRoot, 'cli') });
  run(process.execPath, [join(repoRoot, 'cli/build/bundle.mjs'), '--out', join(out, 'cli'), '--version', version]);
  const cliVersion = JSON.parse(readFileSync(join(repoRoot, 'cli/package.json'), 'utf8')).version;
  if (cliVersion !== version) { console.error('A versão da CLI (' + cliVersion + ', em cli/package.json, cli/src/version.ts e cli/src/mcp.ts) precisa ser igual à do pacote (' + version + '). Ajuste a CLI e publique de novo.'); process.exit(65); }
  const cliFile = `datacube-cli-${cliVersion}.mjs`;
  copyFileSync(join(out, 'cli', 'datacube.mjs'), join(out, cliFile));
  const cliSha = createHash('sha256').update(readFileSync(join(out, cliFile))).digest('hex');

  const release = validateRelease({ version, published: new Date().toISOString(), images, pull, bytes });
  writeFileSync(join(out, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  const bundle = buildBundle({ release, out, archive: true });
  const manifest = {
    schema: 1,
    latest: version,
    published: release.published,
    bundle: { file: `datacube-${version}.tar.gz`, sha256: bundle.archive.sha256, bytes: bundle.archive.bytes },
    downloadBytes: Object.values(bytes).reduce((a, b) => a + b, 0),
    cli: { version: cliVersion, file: cliFile, sha256: cliSha },
    // The update takes this Node to whom it has already installed CLI (the same of install.sh / install.ps1).
    node: { version: nodeVersion() },
    // News Page (--notes-url https://…): Datacube shows "What's new" in Settings › Advanced only when it exists.
    ...(notesUrl ? { notesUrl } : {}),
  };
  // Datacube Setup for Windows (distribution/setup/), with the same CLI. Without makensis, go ahead without it and warn.
  let setup = null;
  try {
    setup = await buildSetup({ version, cli: join(out, cliFile), out });
    manifest.setup = { file: `DatacubeSetup-${version}.exe`, sha256: setup.sha256, bytes: setup.bytes };
  } catch (e) { console.warn(`Datacube Setup not mounted: ${e.message}`); }
  // Datacube for Mac (distribution/setup/macos/), Apple chip, with the same CLI: .zip always and .dmg when running on a Mac.
  let mac = [];
  try {
    mac = await buildMac({ version, arch: 'arm64', cli: join(out, cliFile), out });
    const main = mac.find(f => f.file.endsWith('.dmg')) ?? mac[0];
    manifest.mac = { file: main.file.split(/[\\/]/).pop(), sha256: main.sha256, bytes: main.bytes };
  } catch (e) { console.warn(`Datacube for Mac not mounted: ${e.message}`); }
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`\nPronto${dry ? ' (dry-run: nada foi enviado)' : ''}: ${out}`);
  console.log(`  pacote   ${bundle.archive.file}`);
  console.log(`  cli      ${join(out, cliFile)}`);
  console.log(`  manifest ${join(out, 'manifest.json')}`);
  if (setup) console.log(`  setup    ${setup.file}`);
  for (const f of mac) console.log(`  mac      ${f.file}`);
  if (!dry) console.log('\nHospede pacote, CLI e instaladores no servidor de versões configurado. Publique manifest.json por último.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
