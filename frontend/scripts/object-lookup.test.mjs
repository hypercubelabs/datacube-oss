import test from 'node:test';
import assert from 'node:assert/strict';
import {findObjectRecord} from '../src/services/object-lookup.js';

const type = {ref: {id: 'item', kind: 'object-type', version: 'v2'}, identifier: 'number', properties: [{name: 'number', type: 'integer'}, {name: 'code', type: 'string'}]};
const missing = () => Object.assign(new Error('gone'), {status: 404});

test('During the primary key exchange the object opens for the new key, and an old address says it didn\'t find', async () => {
  const read = async id => { if (id !== 'item::abc') throw missing(); return {id}; };
  const asked = [];
  const query = async body => { asked.push(body.filters[0].value); return 'item::abc'; };
  // The new key id does not yet exist: the object is found by the property.
  assert.deepEqual(await findObjectRecord({type, typeId: 'item', key: '7'}, {read, query}), {id: 'item::abc'});
  assert.deepEqual(asked, [{type: 'integer', value: '7'}]);
  // The old key is text and the new one is number: it did not find, instead of "Enter a whole number.".
  for (const key of ['a:1', '']) await assert.rejects(findObjectRecord({type, typeId: 'item', key}, {read, query}), {status: 404, message: 'This object was not found.'});
  assert.equal(asked.length, 1);
  // Another flaw doesn't turn out to be "didn't."
  await assert.rejects(findObjectRecord({type, typeId: 'item', key: '7'}, {read: async () => { throw Object.assign(new Error('down'), {status: 503}); }, query}), {status: 503});
  // Deleted object: the screen says this; if the key is already from another object, open this one.
  const deleted = async id => ({id, state: id === 'item:7' ? 'tombstone' : 'live'});
  await assert.rejects(findObjectRecord({type, typeId: 'item', key: '7'}, {read: deleted, query: async () => null}), {status: 404, message: 'This object was deleted.'});
  assert.equal((await findObjectRecord({type, typeId: 'item', key: '7'}, {read: deleted, query})).id, 'item::abc');
});
