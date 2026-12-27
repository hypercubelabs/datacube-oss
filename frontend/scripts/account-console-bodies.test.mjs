// Account console (R5D): what the screen sends to the server. Bodies validated by the contract and end-to-end proof
// (account-console-probe.mjs) with fake server: home address, Token report, Revoke, Account admin and Send feedback.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';

const schema = JSON.parse(await readFile(new URL('../../contracts/v1/openapi.json', import.meta.url), 'utf8'));
const op = (path, method) => schema.paths[path]?.[method];

test('the contract has the routes that the console uses, with Idempotency-Key in the changes', () => {
  for (const [path, method] of [['/v1/account', 'get'], ['/v1/account/roles', 'get'], ['/v1/account/roles/{role}/members/{subjectId}', 'put'], ['/v1/account/roles/{role}/members/{subjectId}', 'delete'], ['/v1/workspace-tokens', 'get'], ['/v1/workspace-tokens/{id}', 'delete'], ['/v1/feedback', 'post']]) assert.ok(op(path, method), `${method} ${path}`);
  for (const method of ['put', 'delete']) assert.ok(op('/v1/account/roles/{role}/members/{subjectId}', method).parameters.some(p => p.$ref === '#/components/parameters/IdempotencyKey'));
  const defs = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8')).$defs;
  assert.ok(defs.AccessTokenMetadata.properties.lastUsedAt, 'Token report gets last use');
});

test('on screen: home address, Token report with Revoke, Account admin, server refusal and Send feedback', () => {
  const run = spawnSync(process.execPath, ['--import', new URL('./loader/register.mjs', import.meta.url).href, new URL('./account-console-probe.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
