// datacube.cmd calls powershell.exe 5.1, which does NOT escape double quotes within an argument by calling a native program
// (docker): a `sh -c` script or a `--format` model with quotes arrives broken ("Syntax error: end of file unexpected").
// Windows tests use a stunt docker, which does not reproduce this defect; this static check closes the gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli/', import.meta.url));
const scripts = readdirSync(cli).filter(name => name.endsWith('.ps1'));

test('literal PowerShell here-strings passed to Docker avoid double quotes', () => {
  assert.ok(scripts.length > 0);
  for (const name of scripts) {
    const lines = readFileSync(join(cli, name), 'utf8').split(/\r?\n/);
    let start = -1;
    lines.forEach((line, index) => {
      if (start < 0 && /@'\s*$/.test(line)) start = index;
      else if (start >= 0 && /^'@/.test(line)) start = -1;
      else if (start >= 0) assert.ok(!line.includes('"'), `${name}:${index + 1} has double quotes within a here-string:${line.trim()}`);
    });
  }
});

test('single-quoted Docker arguments avoid embedded double quotes', () => {
  for (const name of scripts) {
    readFileSync(join(cli, name), 'utf8').split(/\r?\n/).forEach((line, index) => {
      if (!/(&\s*docker\b|Invoke-Docker\b)/.test(line)) return;
      for (const literal of line.match(/'[^']*'/g) ?? []) {
        assert.ok(!literal.includes('"'), `${name}:${index + 1} passes to the docker an argument with double quotes: ${literal}`);
      }
    });
  }
});

test('PowerShell functions keep Docker output separate from return values', () => {
  // In PowerShell every uncaptured output of a function becomes part of what it returns: a `return $null` after a
  // `Invoke-Compose` that prints text returns the text, and whoever calls it treats success as a problem.
  for (const name of scripts) {
    let fn = null; let returns = false; const calls = [];
    const flush = () => { if (fn && returns) for (const [line, text] of calls) assert.fail(`${name}:${line} (${fn}) chama o docker sem capturar a saída: ${text.trim()}`); };
    readFileSync(join(cli, name), 'utf8').split(/\r?\n/).forEach((line, index) => {
      const head = /^function\s+([A-Za-z-]+)/.exec(line);
      if (head) { flush(); fn = head[1]; returns = false; calls.length = 0; return; }
      if (/^\s+return\s+\S/.test(line)) returns = true;
      if (/^\s+(Invoke-Compose|Invoke-Docker|&\s*docker)\b/.test(line) && !/\|\s*Out-(Host|Null)|^\s*\$[\w:]+\s*=/.test(line)) calls.push([index + 1, line]);
    });
    flush();
  }
});
