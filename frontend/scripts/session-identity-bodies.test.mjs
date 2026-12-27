// Front R3G (release port): who acts is the person of the session and feedback goes to the server. Screen proof
// (session-identity-probe.mjs) checks the controls and returns the bodies that this suite validates against the contract.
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

test('screen: the session person acts in Ontology; profile feedback and Discover goes to the server', () => {
  const {feedback} = probe('./session-identity-probe.mjs');
  assert.equal(feedback.length, 2);
  for (const body of feedback) valid('FeedbackRequest', body);
});

// No fixed person name as author, owner or creator in src/: the code uses ME.name (session person).
// R4C: the old demo seed came out (seed(), dx-lumina, dx-seed and foundry-strings demo texts), so no
// file is left out of the scan; the pt-BR catalog only quotes the name in a decision note.
const SKIP = new Set(['core/locale-pt-BR.js']);
test('no author fixed on the screens, nor in the state and texts of the Ontology screens', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url)), found = [];
  const walk = dir => { for (const entry of readdirSync(dir, {withFileTypes: true})) { const file = join(dir, entry.name); if (entry.isDirectory()) walk(file); else if (file.endsWith('.js')) { const rel = relative(src, file).split('\\').join('/'); if (SKIP.has(rel)) continue; readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (/(who|by|owner|creator|contact)\s*[:=]\s*'Morgan'|\|\|'Morgan'|'Marina','Caio'|runAs,'Morgan'|'(Morgan|Marina|Caio)','(Oct|Sep) /.test(line) || /export const ME=\{name:/.test(line)) found.push(rel + ':' + (i + 1)); }); } } };
  walk(src);
  assert.deepEqual(found, []);
});

// R4C: the old seed (function seed() and fixed order records, customers, shares, automations and series) does not return.
test('no demo seed on Ontology screen data', async () => {
  const read = rel => readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8');
  assert.doesNotMatch(read('services/dx-data.js'), /export function seed\(|\bseedObjects\b|HISTORY_OLD|ACTION_SEED/);
  const lumina = read('data/dx-lumina.js'), seedFile = read('data/dx-seed.js');
  for (const name of ['TYPES', 'ORDERS', 'ACTION_TYPES', 'AUTOMATIONS', 'SAVED', 'LANES', 'STATUS_COUNT', 'DELAY_SERIES', 'REGIONS', 'SUPPLIER_DELAYS', 'AGENT_REPLIES', 'MAP_NODES'])
    assert.doesNotMatch(lumina, new RegExp('export const ' + name + '='), name);
  for (const name of ['seedObjects', 'SEED_LINKS', 'MAP_EXTRA', 'SEED_ACTION_FORM', 'SEED_GROUPS'])
    assert.doesNotMatch(seedFile, new RegExp('export const ' + name + '='), name);
  assert.doesNotMatch(lumina, /LUM-20\d\d-/);
});

// R4C: the "Local user" marker came out of the screens and local adapters that nothing else uses (local query
// creation, Home example items, Serverless permissions local dialog, avatar label and empty Visual date prep owner).
test('without "Local user" on screens and adapters cleaned in R4C', () => {
  const read = rel => readFileSync(new URL('../src/' + rel, import.meta.url), 'utf8');
  for (const rel of ['services/authoring.js', 'services/home.js', 'actions/compute-serverless.js', 'components/compute-serverless-overlays.js', 'shell/chrome.js', 'pages/visual-data-prep.js', 'actions/catalog.js'])
    assert.doesNotMatch(read(rel).replace(/^\/\/.*$/gm, ''), /Local user/, rel);
  assert.doesNotMatch(read('services/authoring.js'), /\bcreate\(type,folder\)|authoringCreateDestination/);
  assert.throws(() => read('services/compute-permissions.js'));
});
