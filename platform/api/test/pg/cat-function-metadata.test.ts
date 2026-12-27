// DAT-248 (CAT-05, CAT-06, CAT-27): Catalog function as common metadata object — tags, request destinations for access, certification
// and favorite, each by the existing route with kind=function; those who do not read the function receive 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '@datacube/contracts-ts';
import { publishPolicy } from '@datacube/policy';
import { adminContext } from '@datacube/runs/testing';
import { dat100World, A, WS } from './dat100-world.ts';

test('function: tags, destinations, certification and favorite with kind=function and denied permission', async () => {
  const previous = process.env.DATACUBE_DEFAULT_WORKSPACE;
  process.env.DATACUBE_DEFAULT_WORKSPACE = WS;
  const w = await dat100World();
  const headers = (etag: string | string[] | undefined, key: string) => ({ 'if-match': String(etag), 'idempotency-key': key });
  try {
    assert.equal((await w.call('POST', '/v1/catalogs', { name: 'catfn' })).statusCode, 201);
    assert.equal((await w.call('POST', '/v1/catalogs/catfn/schemas', { name: 's' })).statusCode, 201);
    const fn = await w.call('PUT', '/v1/functions/catfn/s/mask', { parameters: [{ name: 'v', type: 'string' }], returnType: 'string', language: 'sql', body: "concat('x',v)" }, 'admin');
    assert.equal(fn.statusCode, 201, fn.body);
    const id = 'catfn.s.mask';

    // Tags: the owner reads and records; those who do not read the function see nothing.
    const tags = await w.call('GET', `/v1/tags/function/${id}`, undefined, 'admin');
    assert.equal(tags.statusCode, 200, tags.body);
    const tagged = await w.call('PUT', `/v1/tags/function/${id}`, { tags: [{ key: 'domain', value: 'finance' }] }, 'admin', headers(tags.headers.etag, 'fn-tags'));
    assert.equal(tagged.statusCode, 200, tagged.body);
    assert.equal((await w.call('GET', `/v1/tags/function/${id}`, undefined, 'bob')).statusCode, 404);

    // Destinations for access request (CAT-05).
    const dest = `/v1/access-request-destinations/function/${id}`;
    const empty = await w.call('GET', dest, undefined, 'admin');
    assert.equal(empty.statusCode, 200, empty.body); assert.equal(empty.headers.etag, '"1"');
    const mail = { destinations: [{ type: 'email', value: 'fn@example.invalid' }] };
    const saved = await w.call('PUT', dest, mail, 'admin', headers('"1"', 'fn-dest'));
    assert.equal(saved.statusCode, 200, saved.body); assert.equal(saved.json().source, 'explicit'); assert.deepEqual(saved.json().effective, mail.destinations);
    assert.equal((await w.call('GET', dest, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', dest, { destinations: [] }, 'bob', headers('"2"', 'fn-dest-bob'))).statusCode, 404);
    // The fate of schema (recorded by the schema owner) inherits to the function when it does not have its own.
    assert.equal((await w.call('PUT', dest, { destinations: [] }, 'admin', headers('"2"', 'fn-dest-clear'))).statusCode, 200);
    const schemaDest = await w.call('PUT', '/v1/access-request-destinations/schema/catfn.s', { destinations: [{ type: 'email', value: 'schema@example.invalid' }] }, 'ana', headers('"1"', 'schema-dest'));
    assert.equal(schemaDest.statusCode, 200, schemaDest.body);
    const inherited = (await w.call('GET', dest, undefined, 'admin')).json();
    assert.equal(inherited.source, 'inherited'); assert.deepEqual(inherited.inheritedFrom, { kind: 'schema', id: 'catfn.s' });

    // Certification (CAT-06): function system tag with If-Match and ASSIGN in the certification tag.
    const certPath = `/v1/certification/function/${id}`;
    const before = await w.call('GET', certPath, undefined, 'admin');
    assert.equal(before.statusCode, 200, before.body); assert.equal(before.json().certification, null);
    assert.equal((await w.call('GET', certPath, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('PUT', certPath, { certification: 'certified' }, 'bob', headers(before.headers.etag, 'fn-cert-bob'))).statusCode, 404);
    await w.app.withTenant(A, s => publishPolicy(s, adminContext(A, WS), { policyId: 'cert-assign-admin', workspaceId: WS, subject: { kind: 'human', id: 'admin' }, resource: { kind: 'governed_tag', id: digest('system.certification_status').slice(7) }, operations: ['assign'] }));
    const certified = await w.call('PUT', certPath, { certification: 'certified' }, 'admin', headers(before.headers.etag, 'fn-cert'));
    assert.equal(certified.statusCode, 200, certified.body); assert.equal(certified.json().certification, 'certified'); assert.equal(certified.json().revision, before.json().revision + 1);
    assert.equal((await w.call('PUT', certPath, { certification: 'deprecated' }, 'admin', headers(before.headers.etag, 'fn-cert-stale'))).statusCode, 409);
    assert.equal((await w.call('GET', certPath, undefined, 'admin')).json().certification, 'certified');
    // Free tags continue; the system tag does not appear as editable and survives a tag editing.
    const afterTags = await w.call('GET', `/v1/tags/function/${id}`, undefined, 'admin');
    assert.deepEqual(afterTags.json().tags.map((t: { key: string }) => t.key).sort(), ['domain', 'system.certification_status']);
    assert.equal((await w.call('PUT', `/v1/tags/function/${id}`, { tags: [] }, 'admin', headers(afterTags.headers.etag, 'fn-tags-clear'))).statusCode, 200);
    assert.equal((await w.call('GET', certPath, undefined, 'admin')).json().certification, 'certified');

    // Bookmark (CAT-27): appears in the list of the person with kind function; who does not read the non-favorite function.
    const fav = await w.call('PUT', `/v1/favorites/function/${id}`, undefined, 'admin');
    assert.equal(fav.statusCode, 200, fav.body); assert.equal(fav.json().kind, 'function'); assert.equal(fav.json().name, 'mask'); assert.equal(fav.json().path, 'catfn.s');
    const favorites = (await w.call('GET', '/v1/favorites', undefined, 'admin')).json();
    assert.ok(favorites.items.some((item: { kind: string; resource: { id: string } }) => item.kind === 'function' && item.resource.id === id));
    assert.equal((await w.call('PUT', `/v1/favorites/function/${id}`, undefined, 'bob')).statusCode, 404);
    assert.equal((await w.call('DELETE', `/v1/favorites/function/${id}`, undefined, 'admin')).statusCode, 204);
  } finally {
    await w.close();
    if (previous === undefined) delete process.env.DATACUBE_DEFAULT_WORKSPACE; else process.env.DATACUBE_DEFAULT_WORKSPACE = previous;
  }
});
