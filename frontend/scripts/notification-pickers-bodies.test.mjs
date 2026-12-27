// Front R3G (release port): outside Settings › Notifications, each destination selector uses the list of destinations that the person can use
// (GET /v1/notification-destinations?usable=true, #429), as in reference; the complete list is only from the administrator's screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const probe = file => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL(file, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 90000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
};

test('Screen: Send now and Create schema read usable destinations', () => {
  assert.deepEqual(probe('./notification-pickers-probe.mjs'), {ok: true});
});

test('Settings only › Notifications reads the administrator list; automate, date quality, action rules and access requests use the usables list', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url)), admin = [], usable = [];
  const walk = dir => { for (const entry of readdirSync(dir, {withFileTypes: true})) { const file = join(dir, entry.name); if (entry.isDirectory()) walk(file); else if (file.endsWith('.js')) { const code = readFileSync(file, 'utf8'), rel = relative(src, file).split('\\').join('/'); if (/notificationsApi\.list\(/.test(code)) admin.push(rel); if (/notificationsApi\.usable\(/.test(code)) usable.push(rel); } } };
  walk(src);
  assert.deepEqual(admin, ['actions/settings-real.js']);
  for (const file of ['actions/notify.js', 'actions/automate.js', 'actions/data-quality.js', 'actions/action-rules-author.js', 'actions/catalog-parity.js', 'actions/catalog-menus.js', 'actions/alerts.js', 'actions/job-config.js', 'actions/dashboards.js', 'actions/editor.js']) assert.ok(usable.includes(file), file);
});
