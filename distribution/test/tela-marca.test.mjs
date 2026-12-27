import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// DAT-210: Dev mode only remade the screen when the frontend tree changed, and the quick update only called
// Initialize-DevTela with a change in frontend/. Change only in tela.mjs (published folders) was no effect.
const atualizar = readFileSync(fileURLToPath(new URL('../cli/atualizar.ps1', import.meta.url)), 'utf8');

test('the development frontend fingerprint covers frontend sources and tela.mjs', () => {
  const marca = atualizar.slice(atualizar.indexOf('function Get-DevTelaMarca'), atualizar.indexOf('function Test-DevTelaPendente'));
  assert.match(marca, /rev-parse 'HEAD:frontend'/);
  assert.match(marca, /rev-parse 'HEAD:distribution\/cli\/tela\.mjs'/);
  assert.match(atualizar.slice(atualizar.indexOf('function Save-DevApplied')), /\$tree = Get-DevTelaMarca/);
});

test('quick updates refresh the frontend fingerprint even without frontend changes', () => {
  const corpo = atualizar.slice(atualizar.indexOf('function Invoke-DevAtualizar'));
  assert.match(corpo, /if \(\$plan\.Front -or \(Test-DevTelaPendente\)\) \{\s*Invoke-Etapa 'tela/);
});
