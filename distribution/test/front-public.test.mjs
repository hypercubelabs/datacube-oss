import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Every frontend/public folder reaches the posted screen: Gateway Dockerfile image and dev mode build (tela.mjs).
// Without this, /assets/agents/*.svg (logos of connectors) gave 404 in the installation, even working on vite dev.
const root = fileURLToPath(new URL('../../', import.meta.url));
const dirs = readdirSync(root + 'frontend/public', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
// auth-assets and fonts enter file the file (closed list), not the whole folder.
const byFile = new Set(['auth-assets', 'fonts']);

test('the gateway Dockerfile copies all public assets', () => {
  const docker = readFileSync(root + 'distribution/gateway.Dockerfile', 'utf8');
  for (const d of dirs) assert.ok(docker.includes(`frontend/public/${d}/`), `gateway.Dockerfile does not copy public/${d}`);
});

test('the development build copies all public assets', () => {
  const tela = readFileSync(root + 'distribution/cli/tela.mjs', 'utf8');
  for (const d of dirs.filter(d => !byFile.has(d))) assert.ok(tela.includes(`'public/${d}'`), `tela.mjs does not copy public/${d}`);
  for (const d of byFile) assert.ok(tela.includes(`public/${d}/`), `tela.mjs does not copy files from public/${d}`);
});
