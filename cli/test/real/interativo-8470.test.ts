// Real interactive mode test against an installation in the air (standard http://127.0.0.1:8470). Outside the normal suite:
//   DATACUBE_TOKEN=<token personal>node --import ./bin/register-dev.mjs --test test/real/interativo-8470.test.ts
// Use the actual screen (App + Ink) with the real server; nothing is recorded in ~/.datacubecfg (temporary file).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { render } from 'ink-testing-library';
import { run, registry } from '../../src/main.ts';
import { App } from '../../src/interactive/app.ts';
import { Session } from '../../src/interactive/session.ts';

const HOST = process.env.DATACUBE_HOST ?? 'http://127.0.0.1:8470';
const TOKEN = process.env.DATACUBE_TOKEN;
const strip = (s: string | undefined) => (s ?? '').replace(/\x1b\[[0-9;]*m/g, '');

test('interactive mode against real installation', { skip: !TOKEN && 'defina DATACUBE_TOKEN', timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-real-'));
  const env = { DATACUBE_CONFIG_FILE: join(dir, 'cfg'), DATACUBE_HISTORY_FILE: join(dir, 'hist'), HOME: dir };
  const view = render(h(App, { session: new Session(env, run), registry, reduceMotion: true }));
  const frame = () => strip(view.lastFrame());
  const until = async (ok: () => boolean, what: string, ms = 60_000) => {
    const end = Date.now() + ms;
    while (!ok()) { if (Date.now() > end) throw new Error(`não apareceu: ${what}\n${frame()}`); await new Promise(r => setTimeout(r, 50)); }
  };
  const type = async (text: string) => { for (const ch of text) { view.stdin.write(ch); await new Promise(r => setTimeout(r, 3)); } };
  const enter = async () => { view.stdin.write('\r'); await new Promise(r => setTimeout(r, 20)); };
  const step = (name: string) => console.log(`\n### ${name}\n${frame()}`);
  try {
    // 1. No profile: login with address and token, validated on the server.
    await until(() => frame().includes('How would you like to sign in?'), 'escolha do login');
    assert.ok(frame().includes('1. In the browser') && frame().includes('2. Paste a token'));
    view.stdin.write('2');
    await until(() => frame().includes('Installation address'), 'endereço após escolher token');
    step('login: endereço');
    for (let i = 0; i < 40; i++) view.stdin.write('\x7f');
    await type(HOST); await enter();
    await until(() => frame().includes('Personal token'), 'pergunta do token');
    await type(TOKEN!); await enter();
    await until(() => frame().includes('Signed in as'), 'login aceito');
    assert.ok(!view.frames.join('').includes(TOKEN!), 'token does not appear on screen');
    step('login aceito');
    // 2. Palette and a command of the record.
    await type('/current'); await until(() => frame().includes('❯ /current-user me'), 'paleta');
    step('paleta /current'); await enter();
    await until(() => /subjectId|SUBJECTID|tenantId/i.test(frame()), 'current-user me');
    await type('/catalogs list'); await enter();
    await until(() => frame().includes('/catalogs list') && !frame().includes('Running datacube'), 'catalogs list');
    step('catalogs list');
    // 3. SQL.
    await type('SELECT 1 AS um, \'datacube\' AS nome'); await enter();
    await until(() => /row|Error:/.test(frame().split('SELECT 1 AS um').pop() ?? ''), 'resultado do SQL', 120_000);
    step('sql');
    assert.match(frame(), /\d+ rows? · /);
    // 4. Tess (with agent: response; without agent: the message you explain).
    await type('quantos catálogos existem?'); await enter();
    await until(() => /Tess · |No Tess agent|Error:/.test(frame().split('quantos catálogos existem?').pop() ?? ''), 'resposta da Tess', 120_000);
    step('tess');
  } finally { view.unmount(); }
});
