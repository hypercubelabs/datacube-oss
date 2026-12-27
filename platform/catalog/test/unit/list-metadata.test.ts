import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { tagsFrom, validateListQuery } from '../../src/list-metadata.ts';

test('tags: public limits, Unicode, explicit cleaning and closed body', () => {
  const boundary = Array.from({ length: 20 }, (_, n) => `${n}`.padEnd(64, 'a'));
  assert.deepEqual(tagsFrom({ tags: boundary }), boundary);
  assert.deepEqual(tagsFrom({ tags: ['🧊'.repeat(64)] }), ['🧊'.repeat(64)]);
  assert.deepEqual(tagsFrom({ tags: [] }), []);
  for (const tags of [Array.from({ length: 51 }, (_, n) => `${n}`), ['a'.repeat(257)], ['a', 'a'], [''], [' a'], ['a\u0000'], ['a\n'], [null]]) {
    assert.throws(() => tagsFrom({ tags }), (e: unknown) => e instanceof Refusal && e.status === 400);
  }
  assert.throws(() => tagsFrom({ tags: [], tenantId: 'outro' }), Refusal);
});

test('filters: valid civil timestamp and closed enums', () => {
  validateListQuery({ owner: 'me', tag: 'finanças', modifiedSince: '2026-10-23T12:00:00.000Z', sort: 'relevance' });
  // Search, Status (Favorited, Shared with me) and Location from Queries list.
  validateListQuery({ q: 'Receita mensal', favorite: true, shared: false, parentId: 'folder-1' });
  validateListQuery({ q: 'á'.repeat(128) });
  for (const query of [{ owner: 'outro' }, { sort: 'sql' }, { modifiedSince: '2026-02-30T00:00:00Z' }, { modifiedSince: 'ontem' }, { tag: '' },
    { q: '' }, { q: '   ' }, { q: 'a'.repeat(129) }, { q: 'a\n' }, { favorite: 'true' }, { shared: 1 }, { parentId: '../x' }, { parentId: '' }]) {
    assert.throws(() => validateListQuery(query as never), Refusal);
  }
});
