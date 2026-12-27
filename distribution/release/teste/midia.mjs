// Version of TESTE, part 2 of 2: on the computer you will test, loads the images of imagens.sh and mounts two local versions, which is installed
// and which the "Update" button is found. Nothing is published: a local and temporary record only gives the images the digest that the package requires.
//
//   distribution/release/teste/midia.mjs --imagens datacube-teste-0.5.90-imagens.tar.gz --out PASTA [--version 0.5.90] [--next 0.5.91]
//
// PASTA/instalar Datacube for Mac with package in
// PASTA/nova manifesto and package of the following version: DATACUBE_RELEASES_URL=PASTA/nova
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildBundle, repoRoot, validateRelease } from '../bundle.mjs';
import { DATACUBE_IMAGES, thirdPartyRefs } from '../publish.mjs';
import { nodeVersion } from '../../setup/build.mjs';
import { buildMac } from '../../setup/macos/build.mjs';

const { values } = parseArgs({ options: { imagens: { type: 'string' }, out: { type: 'string' }, version: { type: 'string', default: '0.5.90' }, next: { type: 'string', default: '0.5.91' } } });
if (!values.imagens || !values.out) { console.error('uso: midia.mjs --imagens ARQUIVO.tar.gz --out PASTA [--version x.y.z] [--next x.y.z]'); process.exit(64); }
const PREFIX = 'localhost:5055/datacube-teste', CONTAINER = 'datacube-teste-registro';
const run = (cmd, args, capture = false) => {
  const r = spawnSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} falhou`);
  return capture ? r.stdout.trim() : '';
};
const out = resolve(values.out), install = join(out, 'instalar'), next = join(out, 'nova');
for (const dir of [install, next]) mkdirSync(dir, { recursive: true });

run('docker', ['load', '--input', resolve(values.imagens)]);
run('docker', ['run', '--detach', '--rm', '--name', CONTAINER, '--publish', '127.0.0.1:5055:5000', 'registry:2']);
const images = {}, bytes = {};
try {
  for (const name of DATACUBE_IMAGES) {
    const tag = `${PREFIX}/${name}:${values.version}`;
    // The record just went up: the first attempts may fail.
    for (let attempt = 1; ; attempt++) { try { run('docker', ['push', '--quiet', tag]); break; } catch (e) { if (attempt === 5) throw e; await new Promise(r => setTimeout(r, 1000)); } }
    const digests = JSON.parse(run('docker', ['image', 'inspect', tag, '--format', '{{json .RepoDigests}}'], true));
    const ref = digests.find(d => d.startsWith(`${PREFIX}/${name}@`));
    if (!ref) throw new Error(`${name}: no digest`);
    run('docker', ['image', 'inspect', ref, '--format', 'ok'], true);
    images[name] = ref;
    bytes[name] = Number(run('docker', ['image', 'inspect', tag, '--format', '{{.Size}}'], true));
  }
} finally { spawnSync('docker', ['stop', CONTAINER], { stdio: 'ignore' }); }

run('npm', ['ci', '--silent', '--prefix', 'cli']);
function media(version, dir) {
  run(process.execPath, [join(repoRoot, 'cli/build/bundle.mjs'), '--out', join(dir, 'cli'), '--version', version]);
  const cliFile = `datacube-cli-${version}.mjs`;
  copyFileSync(join(dir, 'cli', 'datacube.mjs'), join(dir, cliFile));
  const release = validateRelease({ version, published: new Date().toISOString(), images, pull: thirdPartyRefs(), bytes });
  const { archive } = buildBundle({ release, out: dir, archive: true });
  const manifest = { schema: 1, latest: version, published: release.published, bundle: { file: `datacube-${version}.tar.gz`, sha256: archive.sha256, bytes: archive.bytes },
    cli: { version, file: cliFile, sha256: createHash('sha256').update(readFileSync(join(dir, cliFile))).digest('hex') }, node: { version: nodeVersion() } };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return join(dir, cliFile);
}
const cli = media(values.version, install);
media(values.next, next);
for (const file of await buildMac({ version: values.version, cli, out: install, media: install })) console.log(`Pronto: ${file.file}`);
console.log(`Test update: ${next}`);
