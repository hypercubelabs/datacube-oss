// The "closed" surfaces of the suite are routes from the actual v1 contract (the list does not rot) and none of them is route that the API implements today.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertListedInContract, contractPaths, surfaces } from '../support/closed.ts';

test('all closed surfaces route is in the v1 contract, with the right method', () => {
  for (const routes of Object.values(surfaces)) assertListedInContract(routes);
});

test('no closed route is registered in API modules (if any is implemented, the list has to leave here)', () => {
  const modulesDir = fileURLToPath(new URL('../../../platform/api/src/modules/', import.meta.url));
  const source = readdirSync(modulesDir).filter(name => name.endsWith('.ts')).map(name => readFileSync(`${modulesDir}${name}`, 'utf8')).join('\n');
  for (const routes of Object.values(surfaces)) {
    for (const [, path] of routes) {
      const template = path.replace(/\/f1-fechado(?=\/|$)/g, '/:id');
      assert.ok(!source.includes(`'${template}'`), `${path}: API already records this route; it is no longer "closed"`);
    }
  }
});

test('the contract v1 declares the routes of the Shares Groups, Tess, SDK and importer that F1 keeps closed', () => {
  const declared = [...contractPaths().keys()];
  for (const prefix of ['/v1/action-proposals', '/v1/action-invocations', '/v1/agents/{id}/invocations', '/v1/memories', '/v1/webhooks/{id}', '/v1/import-plans']) {
    assert.ok(declared.some(path => path.startsWith(prefix)), `contract without ${prefix}`);
  }
});
