// This module exports metadata only. It provides no execution port, dispatcher or Tess integration.
import { readFileSync } from 'node:fs';
export { assertCompatible } from './catalog.mjs';
export function readCatalog() {
  return JSON.parse(readFileSync(new URL('../generated/catalog.json', import.meta.url), 'utf8'));
}
