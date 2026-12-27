import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { buildInventory, buildCatalog, serialize, digest } from '../src/catalog.mjs';

export const packageRoot = fileURLToPath(new URL('../', import.meta.url));
export const root = resolve(packageRoot, '../../..');
const read = path => JSON.parse(readFileSync(resolve(packageRoot, path), 'utf8'));
export function artifacts() {
  const documents = {};
  for (const name of readdirSync(resolve(root, 'contracts/v1')).filter(name => name.endsWith('.json')).sort()) {
    documents[name] = JSON.parse(readFileSync(resolve(root, 'contracts/v1', name), 'utf8'));
  }
  const inventory = buildInventory(documents);
  const overlay = read('overlay.json'), pilot = read('pilot.json');
  // Hash only the pilot module sources so that changes to unrelated routes leave the catalog valid.
  const apiSources = Object.fromEntries(pilot.handlerSources.slice().sort().map(path => [path, readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n')]));
  const generator = Object.fromEntries(['src/catalog.mjs', 'src/index.mjs', 'scripts/generate.mjs', 'package.json'].map(path => [path, readFileSync(resolve(packageRoot, path), 'utf8').replaceAll('\r\n', '\n')]));
  const contractDigest = digest(documents), handlersDigest = digest(apiSources);
  // Use content digests so a squash merge preserves the validity of generated artifacts.
  const source = { sourceDigest: digest({ contractDigest, handlersDigest }), contractDigest, handlersDigest, generatorDigest: digest(generator),
    overlayDigest: digest(overlay), pilotDigest: digest(pilot) };
  const catalog = buildCatalog(inventory, overlay, pilot, source);
  const lines = [
    '# Capability catalog coverage · DAT-197', '',
    `HTTP contract digest \`${source.sourceDigest}\`. Version \`${catalog.version.digest}\`.`, '',
    `The reviewed list in pilot.json (${pilot.id}) contains **${pilot.denominator} eligible operations**.`,
    `The manifest covers **${catalog.capabilities.length}/${pilot.denominator}**. The Fastify test checks that the handlers exist. This report makes no claims about authorization, execution or model quality.`, '',
    '## Pilot', '', '| Operation | Reviewed mode | Owner |', '|---|---|---|',
    ...catalog.capabilities.map(item => `| ${item.method} ${item.path} | ${item.policy.mode} | ${item.policy.owner} |`), '',
    '## Scope and exclusions', '',
    ...pilot.limitations.map(item => `- **${item.name}** — ${item.reason} Owner: ${item.owner}.`), '',
    '## Reviewed HTTP endpoints outside the pilot', '',
    'Every route in runs, pipelines, ingestion and dashboards must appear in the pilot or in this list. The test fails for an unclassified route.', '',
    '| Excluded operation | Reason | Owner |', '|---|---|---|',
    ...pilot.exclusions.map(item => `| ${item.method} ${item.path} | ${item.reason} | ${item.owner} |`), '',
    '## Separate inventory', '',
    `The file operations.json lists **${inventory.operations.length} OpenAPI operations**. They do not count toward either side of the coverage ratio. A route alone does not make an operation a tool.`,
    'Other modules have not been reviewed for this pilot. Tess and the respective domain owners will review them separately.', '',
    'All capabilities have executionEnabled=false. Write operations only propose changes. Future approvals and adapters must pin the underlying content and digest and recheck current authority and digests.', '',
  ];
  return { 'operations.json': serialize({ ...inventory, source: { sourceDigest: source.sourceDigest, contractDigest: source.contractDigest } }),
    'catalog.json': serialize(catalog), 'coverage.md': lines.join('\n') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check')) throw new Error('Usage: node scripts/generate.mjs [--check]');
  const check = args.includes('--check');
  mkdirSync(resolve(packageRoot, 'generated'), { recursive: true });
  for (const [name, bytes] of Object.entries(artifacts())) {
    const path = resolve(packageRoot, 'generated', name);
    if (check) {
      if (readFileSync(path, 'utf8') !== bytes) throw new Error(`Outdated artifact: ${relative(root, path)}`);
    } else writeFileSync(path, bytes);
  }
  console.log(check ? 'Catalog and inventory are up to date.' : 'Generated catalog, inventory and coverage.');
}
