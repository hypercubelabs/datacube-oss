// Mount the Datacube installation package (F4, DAT-189 Installer): only what is needed to install and operate with ready images
// without source code. Docker does not need. Usage:
//
//   node distribution/release/bundle.mjs --release release.json --out PASTA [--archive]
//
// release.json comes from publish.mjs (version, Datacube images and third-party pinned by digest, sizes). The output folder
// receives datacube-<version>/ (same repository organization: distribution/ and connectors/, for relative Compose and CLI paths
// continue to apply) and, with --archive, datacube-<version>.tar.gz and its sha256.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '..', '..');

// Which enters the package, relative to the repository root. Entire folders, minus what EXCLUDE refuses.
export const INCLUDE = [
  'LICENSE',
  'NOTICE',
  'distribution/README.md',
  'distribution/cli',
  'distribution/compose',
  'distribution/lock',
  'distribution/profiles',
  'connectors/database/compose.yaml',
];
// Dev mode (code connected to containers) and the screen built on the computer do not exist in the package.
const EXCLUDE = [/^distribution\/compose\/(?:lakebase-)?dev\.yaml$/, /^distribution\/cli\/tela\.mjs$/, /(^|\/)node_modules(\/|$)/, /(^|\/)\.DS_Store$/];

const DIGEST_REF = /^[a-z0-9][a-z0-9_./:-]*@sha256:[0-9a-f]{64}$/;
const NAME = /^[a-z0-9][a-z0-9_.-]*$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;

export function validateRelease(release) {
  if (!release || typeof release !== 'object') throw new Error('Invalid release.json');
  if (!VERSION.test(String(release.version))) throw new Error(`invalid version: ${release.version}`);
  for (const block of ['images', 'pull']) {
    const entries = Object.entries(release[block] ?? {});
    if (block === 'images' && entries.length === 0) throw new Error('release.json without Datacube images');
    for (const [name, ref] of entries) {
      if (!NAME.test(name)) throw new Error(`Invalid image name: ${name}`);
      if (!DIGEST_REF.test(ref)) throw new Error(`${name}: the image needs to be fixed by digest (${ref})`);
      if (block === 'images' && !name.startsWith('datacube-')) throw new Error(`${name}: Datacube image needs to start with datacube-`);
    }
  }
  for (const [name, bytes] of Object.entries(release.bytes ?? {})) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`Invalid size for ${name}`);
  }
  return release;
}

// One key per line: datacube.sh reads the file with sed (no Node on user computer).
export function serializeRelease(release) {
  const block = (name, obj, quote = true) => {
    const lines = Object.entries(obj ?? {}).map(([k, v]) => `    ${JSON.stringify(k)}: ${quote ? JSON.stringify(v) : v}`);
    return `  ${JSON.stringify(name)}: {\n${lines.join(',\n')}${lines.length ? '\n' : ''}  }`;
  };
  return `{\n  "version": ${JSON.stringify(release.version)},\n  "published": ${JSON.stringify(release.published ?? '')},\n${block('images', release.images)},\n${block('pull', release.pull)},\n${block('bytes', release.bytes, false)}\n}\n`;
}

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

export function buildBundle({ release, out, archive = false, root = repoRoot }) {
  validateRelease(release);
  const name = `datacube-${release.version}`;
  const target = join(out, name);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const item of INCLUDE) {
    const from = join(root, item);
    if (!existsSync(from)) throw new Error(`repository missing: ${item}`);
    cpSync(from, join(target, item), {
      recursive: true,
      filter: source => {
        const rel = relative(root, source).split(sep).join('/');
        return !EXCLUDE.some(pattern => pattern.test(rel));
      },
    });
  }
  writeFileSync(join(target, 'distribution', 'release.json'), serializeRelease(release));
  const result = { name, dir: target };
  if (archive) {
    const file = join(out, `${name}.tar.gz`);
    // Relative name of purpose: Git tar for Windows does not understand "C:\..." in -f.
    const tar = spawnSync('tar', ['-czf', `${name}.tar.gz`, name], { cwd: out, stdio: 'inherit' });
    if (tar.status !== 0) throw new Error('tar falhou');
    result.archive = { file, sha256: sha256(file), bytes: statSync(file).size };
    writeFileSync(`${file}.sha256`, `${result.archive.sha256}  ${name}.tar.gz\n`);
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const releaseFile = value('--release');
  const out = value('--out');
  if (!releaseFile || !out) {
    console.error('uso: node distribution/release/bundle.mjs --release release.json --out PASTA [--archive]');
    process.exit(64);
  }
  const release = JSON.parse(readFileSync(releaseFile, 'utf8'));
  const result = buildBundle({ release, out: resolve(out), archive: args.includes('--archive') });
  console.log(`Pacote: ${result.dir}`);
  if (result.archive) console.log(`File: ${result.archive.file} (${result.archive.bytes} bytes, sha256 ${result.archive.sha256})`);
}
