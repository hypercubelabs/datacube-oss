// Settings › Advanced › Datacube (DAT-331): each phase of the version line, confirmation and what is only worth on the computer itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {updatePhase, onThisComputer, checkUpdate, OPEN_WAIT_MS} from '../src/services/installation-update-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv = require('ajv/dist/2020.js'), addFormats = require('ajv-formats');
const ajv = new Ajv({strict: false}); addFormats(ajv);
ajv.addSchema(JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8')), 'datacube');

const at = '2026-12-24T12:00:00.000Z', later = '2026-12-24T12:05:00.000Z';
const base = {version: '0.5.6', managed: true, latest: null, available: false, checkedAt: null, notesUrl: null, request: null, run: null};
const newer = {...base, latest: '0.6.0', available: true, checkedAt: at};
const run = (state, extra = {}) => ({from: '0.5.6', to: '0.6.0', state, step: 'backup', rolledBack: false, updatedAt: at, ...extra});
const phase = (value, options) => { const ok = ajv.getSchema('datacube#/$defs/InstallationUpdate'); assert.ok(ok(value), JSON.stringify(ok.errors)); return updatePhase(checkUpdate(value), {now: 1000, ...options}); };

test('steps without request: never checked, in day, new version, source code, other computer', () => {
  assert.equal(phase(base), 'unknown');
  assert.equal(phase({...base, latest: '0.5.6', checkedAt: at}), 'current');
  assert.equal(phase(newer), 'available');
  assert.equal(phase({...base, version: '0.0.0-abc1234', managed: false}), 'source');
  assert.equal(phase(newer, {local: false}), 'elsewhere');
  assert.equal(phase(base, {local: false}), 'elsewhere');
  assert.equal(phase({...base, latest: '0.5.6', checkedAt: at}, {local: false}), 'current');
  assert.ok(onThisComputer('127.0.0.1') && onThisComputer('localhost') && !onThisComputer('datacube.example.com'));
});

test('request phases: wait the app, warn if it did not open, follow and finish', () => {
  const asked = {action: 'update', id: 'u', at: 1000, checkedAt: at, runAt: null}, request = state => ({id: 'u', action: 'update', state, createdAt: at});
  assert.equal(phase({...newer, request: request('pending')}, {asked}), 'opening');
  assert.equal(phase({...newer, request: request('pending')}, {asked, now: 1001 + OPEN_WAIT_MS}), 'not-opened');
  assert.equal(phase({...newer, request: request('claimed')}, {asked, now: 1001 + OPEN_WAIT_MS}), 'opening');
  assert.equal(phase({...newer, request: request('claimed')}, {asked, now: 1001 + 4 * OPEN_WAIT_MS}), 'no-answer');
  assert.equal(phase({...newer, run: run('running')}, {asked}), 'running');
  assert.equal(phase(newer, {asked, offline: true}), 'running', 'the Datacube stopped in the middle of the request is the restart');
  assert.equal(phase({...newer, run: run('failed')}, {asked}), 'failed');
  assert.equal(phase({...newer, run: run('failed')}, {asked: {...asked, runAt: at}}), 'opening', 'previous failure does not respond to new request');
  assert.equal(phase({...newer, run: run('interrupted')}), 'interrupted');
  assert.equal(phase({...newer, latest: '0.7.0', run: run('failed')}), 'available', 'failure of an old version does not hold the new');
  const check = {action: 'check', id: 'u', at: 1000, checkedAt: at, runAt: null};
  assert.equal(phase(newer, {asked: check}), 'checking');
  assert.equal(phase({...newer, checkedAt: later}, {asked: check}), 'available');
});

test('screen: each phase shows only buttons that work; who is not installation administrator does not see the section', async () => {
  const {updateRow, updateDialog} = await import('../src/components/settings-update.js');
  // The actions import the entire app (window): here it is enough that each one exists in the file that records them.
  const actions = readFileSync(new URL('../src/actions/settings-real.js', import.meta.url), 'utf8');
  const html = (value, extra = {}, options = {local: true}) => { const r = updateRow({value, asked: null, error: null, busy: false, ...extra}, options); return `${r.label}|${r.help}|${r.control}`; };
  assert.equal(updateRow(null), null);
  const all = [html(base), html(newer), html({...newer, notesUrl: 'https://datacube.example.invalid/news'}), html({...base, latest: '0.5.6', checkedAt: at}), html(newer, {}, {local: false}),
    html({...newer, run: run('running', {step: 'restart'})}), html({...newer, run: run('running', {step: 'rollback'})}), html({...newer, run: run('failed', {step: 'rollback', rolledBack: true})}), html({...newer, run: run('failed')}), html({...newer, run: run('interrupted')}),
    html(newer, {asked: {action: 'update', id: 'u', at: 0}}, {local: true, now: 10 * OPEN_WAIT_MS}), html({...base, version: '0.0.0-abc', managed: false})];
  for (const [, name] of all.join('').matchAll(/data-a="(\w+)"/g)) assert.match(actions, new RegExp(`^  (async )?${name}\\(`, 'm'), name);
  assert.match(all[1], /Version 0\.5\.6.*0\.6\.0 available.*Update/s); assert.doesNotMatch(all[1], /What’s new/);
  assert.match(all[2], /href="https:\/\/datacube\.example\.invalid\/news" target="_blank" rel="noopener noreferrer"/);
  assert.match(all[3], /Up to date.*Check for updates/s);
  assert.match(all[4], /datacube update.*Copy/s); assert.doesNotMatch(all[4], /srUpdateAsk/);
  assert.match(all[5], /Restarting Datacube… step 3 of 3/);
  assert.match(all[6], /Going back to version 0\.5\.6/);
  assert.match(all[7], /went back to 0\.5\.6.*Try again/s);
  assert.match(all[8], /stopped before changing anything/);
  assert.match(all[10], /did not open on this computer/);
  assert.doesNotMatch(all[11], /<button/);
  assert.match(updateDialog({from: '0.5.6', to: '0.6.0'}).title, /Update to Datacube 0\.6\.0\?/);
  assert.match(html({...newer, latest: '0.6.0'}, {error: '<img src=x>'}), /&lt;img/);
});
