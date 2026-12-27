// Front R3G (release port): The notebook Schedule is a server job, Share and comments only exist on the server and no one is fixed
// in the code. Screen proof (notebook-collab-probe.mjs) checks the controls and returns the body that this suite validates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const valid = (name, body) => { const fn = ajv.getSchema('datacube#/$defs/' + name); assert.ok(fn(body), name + ': ' + JSON.stringify(fn.errors)); };
const probe = file => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL(file, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 90000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
};

test('screen: notebook schedule creates job with notebook task; Share and comments without copy in browser', () => {
  const {scheduleCreate} = probe('./notebook-collab-probe.mjs');
  valid('JobCreateRequest', scheduleCreate);
  assert.deepEqual(scheduleCreate.tasks.map(task => task.kind), ['notebook']);
  assert.equal(scheduleCreate.tasks[0].notebook.source, undefined, 'the notebook comes from workspace, not Git.');
  assert.deepEqual(scheduleCreate.emailNotifications, {onFailure: ['ana@example.com']});
  assert.deepEqual(scheduleCreate.notifications, {onSuccess: ['d1']});
});

// No public provider e-mail (real person) is in the product code. The list below is that of files waiting for step 6
// (Models, Apps, Datacube Database) or Tess (Tess), which this front cannot touch: it only decreases.
const WAITING = new Set(['pages/apps.js', 'services/lakebase.js', 'services/genie-one.js']);
test('no person fixes the product code outside the files waiting for step 6 or Tess', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url)), found = [];
  const walk = dir => { for (const entry of readdirSync(dir, {withFileTypes: true})) { const file = join(dir, entry.name); if (entry.isDirectory()) walk(file); else if (/\.(js|json)$/.test(file)) { const rel = relative(src, file).split('\\').join('/'); if (/@(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|proton|uol|bol|terra)\.(com|me)(\.br)?\b/i.test(readFileSync(file, 'utf8')) && !WAITING.has(rel)) found.push(rel); } } };
  walk(src);
  assert.deepEqual(found, []);
});
