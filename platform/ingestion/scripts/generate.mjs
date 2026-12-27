// Generates src/generated/function-source.ts from connectors/file/ingest.py (the unique source of the file connector function).
// The API runs from an image that only has platform/, so it cannot read the repository .py: the code will be embedded, with the digest.
// Usage: node scripts/generate.mjs writes the generated file
//      scripts/generate.mjs --check fails if it is out of date (do not write)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = new URL('../../../connectors/file/ingest.py', import.meta.url);
const target = new URL('../src/generated/function-source.ts', import.meta.url);
// The source is saved with LF, whatever the end of the checkout line: the published artifact digest cannot depend on the system.
const text = readFileSync(source, 'utf8').replace(/\r\n/g, '\n');
const digest = createHash('sha256').update(text, 'utf8').digest('hex');
const output = `// GERADO por scripts/generate.mjs a partir de connectors/file/ingest.py. Não editar à mão (npm run generate).
export const fileFunctionSource = ${JSON.stringify(text)};
export const fileFunctionDigest = 'sha256:${digest}';
`;
if (process.argv.includes('--check')) {
  let current = '';
  try { current = readFileSync(target, 'utf8'); } catch { /* absent: out of date */ }
  if (current !== output) {
    console.error('function-source.ts out of date for connectors/file/ingest.py: turn npm run generate --workspace @datacube/ingestion');
    process.exit(1);
  }
  console.log(`updated connector function (sha256:${digest.slice(0, 12)})`);
} else {
  writeFileSync(fileURLToPath(target), output);
  console.log(`connector function generated (sha256:${digest.slice(0, 12)})`);
}
