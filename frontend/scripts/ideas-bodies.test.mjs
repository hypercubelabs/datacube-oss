// Ideas Portal (DAT-248 E6-20, SET-19): The screen bodies match the v1 contract, the filters have seen the query that the server
// accepts and page #/ideas draws list, vote, status, form and the portal warning turned off.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {ideaBody, stateBody, ideasQuery, IDEA_STATES} from '../src/services/ideas-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => assert.ok(ajv.getSchema('datacube#/$defs/' + name)(body), JSON.stringify(ajv.getSchema('datacube#/$defs/' + name).errors));

test('Add idea: trim title, optional description; outside the contract does not leave the screen', () => {
  ok('IdeaRequest', ideaBody({title: '  Exportar o mapa em PDF ', description: ''}));
  assert.deepEqual(ideaBody({title: 'Exportar o mapa em PDF', description: '  Hoje só dá para tirar print. '}), {title: 'Exportar o mapa em PDF', description: 'Hoje só dá para tirar print.'});
  ok('IdeaRequest', ideaBody({title: 'Exportar o mapa em PDF', description: 'x'.repeat(10000)}));
  assert.throws(() => ideaBody({title: ' ab '}), /ideas\.titleInvalid/);
  assert.throws(() => ideaBody({title: 'x'.repeat(201)}), /ideas\.titleInvalid/);
  assert.throws(() => ideaBody({title: 'Válida', description: 'x'.repeat(10001)}), /ideas\.descriptionInvalid/);
});
test('change of status: only the six states of the contract', () => {
  for (const state of IDEA_STATES) ok('IdeaUpdate', stateBody(state));
  assert.throws(() => stateBody('done'), /ideas\.stateInvalid/);
  ok('IdeaVoteCommand', {});
});
test('filters have seen the GET /v1/ideas query; value outside the list will not', () => {
  assert.equal(ideasQuery(), '/v1/ideas?limit=50&sort=trending');
  const url = new URL(ideasQuery({sort: 'popular', state: 'planned', mine: 'votes', q: '  mapa  ', cursor: 'abc'}), 'http://x');
  assert.deepEqual(Object.fromEntries(url.searchParams), {limit: '50', sort: 'popular', state: 'planned', mine: 'votes', q: 'mapa', cursor: 'abc'});
  assert.equal(ideasQuery({sort: 'top', state: 'done', mine: 'all', q: ' '}), '/v1/ideas?limit=50&sort=trending');
  assert.equal(new URL(ideasQuery({q: 'x'.repeat(300)}), 'http://x').searchParams.get('q').length, 200);
});

const probe = code => spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, '--input-type=module', '-e', code], {encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')});
test('page #/ideas draws ideas, votes, admin status, form and the portal turned off', () => {
  const run = probe(`
    import assert from 'node:assert/strict';
    import {installDom} from './scripts/loader/dom-stub.mjs';
    installDom({hash: '#/ideas'});
    const {pageIdeas} = await import('./src/pages/ideas.js');
    const filters = {sort: 'trending', state: '', mine: '', q: ''};
    const base = {id: 'idea-1', title: 'Exportar o mapa em PDF', description: 'Hoje só dá para tirar print.', state: 'needs_review', votes: 3, voted: true, createdBy: 'u-1', createdByName: 'pessoa@exemplo.test',
      createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', stateChangedAt: null, revision: 1, canChangeState: false};
    const shipped = {...base, id: 'idea-2', title: 'Tema escuro', description: '', state: 'shipped', votes: 1, voted: false, canChangeState: true};
    const ready = pageIdeas({status: 'ready', items: [base, shipped], nextCursor: 'c1', filters, pending: {}});
    assert.match(ready, /<h1>Ideas portal<\\/h1>/);
    assert.match(ready, /data-a="ideasFormOpen"/);
    assert.match(ready, /aria-pressed="true" aria-label="Remove your vote for Exportar o mapa em PDF" data-a="ideasVote" data-id="idea-1">/);
    assert.match(ready, /<strong>3<\\/strong><span>votes<\\/span>/); assert.match(ready, /<strong>1<\\/strong><span>vote<\\/span>/);
    // Estado encerrado: voto parado com o motivo; o administrador vê o seletor de estado.
    assert.match(ready, /data-id="idea-2" disabled title="Voting is closed for this idea.">/);
    assert.match(ready, /aria-label="Status of Tema escuro" data-in="ideasStatus" data-id="idea-2">/);
    assert.match(ready, /<option value="shipped" selected>Shipped<\\/option>/);
    assert.match(ready, /<span class="ideas-state" data-state="needs_review">Needs review<\\/span>/);
    assert.match(ready, /pessoa@exemplo.test · /);
    assert.match(ready, /data-a="ideasMore"/);
    for (const field of ['sort', 'state', 'mine']) assert.match(ready, new RegExp('data-in="ideasFilter" data-field="' + field + '"'));
    const form = pageIdeas({status: 'ready', items: [], nextCursor: null, filters, draft: {title: 'Ab', description: '', saving: false, error: 'Enter an idea between 3 and 200 characters.'}, pending: {}});
    assert.match(form, /data-submit="ideasSubmit"/); assert.match(form, /role="alert">Enter an idea between 3 and 200 characters.</); assert.match(form, /No ideas yet/);
    assert.match(pageIdeas({status: 'ready', items: [], nextCursor: null, filters: {...filters, state: 'planned'}, pending: {}}), /No ideas match these filters/);
    const off = pageIdeas({status: 'disabled', items: [], filters});
    assert.match(off, /The Ideas portal is turned off for this workspace/); assert.doesNotMatch(off, /data-a="ideasFormOpen"/);
    assert.match(pageIdeas({status: 'error', items: [], filters, error: 'Could not load the ideas.'}), /data-a="ideasRetry"/);
  `);
  assert.equal(run.status, 0, run.stderr + run.stdout);
});
