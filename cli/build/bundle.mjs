// CLI single file (F4, DAT-192 installer): All code (CLI, SDK, Ink, React) in one datacube.mjs, running on a Node 24 fixed
// and downloaded together (see distribution/release/cli-package.mjs). Who installs does not need Node or npm.
//
//   cli/build/bundle.mjs [--out PASTA] [--version X.Y.Z] → PASTA/datacube.mjs (cli/dist-single standard)
// The version shown by CLI (--version, home screen, user-agent, MCP) is injected here; without --version is worth that of cli/package.json.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, '..');
const args = process.argv.slice(2);
const out = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(cli, 'dist-single'));

const version = args.includes('--version') ? args[args.indexOf('--version') + 1] : JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).version;
if (!/^[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z.-]+)?$/.test(String(version))) throw new Error(`invalid version: ${version}`);

await build({
  entryPoints: [join(cli, 'src/bin.ts')],
  outfile: join(out, 'datacube.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'external',
  alias: { '@datacube/sdk': join(cli, '../sdk/src/index.ts'), 'react-devtools-core': join(here, 'devtools-stub.mjs') },
  define: { 'process.env.NODE_ENV': '"production"', __DATACUBE_VERSION__: JSON.stringify(version) },
  // CommonJS packages inside ESM request `require`.
  banner: { js: "import { createRequire as __datacubeRequire } from 'node:module'; const require = __datacubeRequire(import.meta.url);" },
  logLevel: 'warning',
});
console.log(join(out, 'datacube.mjs'));
