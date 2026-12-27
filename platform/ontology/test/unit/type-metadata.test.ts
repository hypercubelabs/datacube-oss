import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import { fixtureTypes } from '../../src/fixture.ts';
import { matchesType, metadataOf, typeFilters } from '../../src/type-metadata.ts';

const legacy = fixtureTypes({ tenantId: 't', workspaceId: 'w' }).customer;
test('contract keeps previous entry and limits new metadata', () => {
  assert.ok(isValid('ObjectTypeRequest', legacy));
  const meta = { displayName: 'Cliente', pluralName: 'Clientes', description: 'x'.repeat(2000), icon: 'cube', color: '#ab12CD', groups: ['g1'] };
  assert.ok(isValid('ObjectTypeRequest', { ...legacy, ...meta }));
  for (const invalid of [{ description: 'x'.repeat(2001) }, { icon: '<svg>' }, { color: 'url(example)' }, { groups: ['g1', 'g1'] }, { groups: [1] }, { displayName: '' }]) {
    assert.equal(isValid('ObjectTypeRequest', { ...legacy, ...meta, ...invalid }), false);
  }
  assert.deepEqual(metadataOf(legacy), { displayName: 'customer', pluralName: 'customer', description: '', icon: 'cube', color: '#6366F1', groups: [], aliases: [] });
});

test('literal search without box distinction and combined filters; excessive inputs are refused', () => {
  const definition = { ...legacy, displayName: 'Pessoa', pluralName: 'Clientes', description: 'Faturamento', groups: ['finance'] };
  for (const q of [' PESSOA ', 'LIENTES', 'FATURAMENTO', 'customer', '']) assert.ok(matchesType(definition, typeFilters({ q, group: 'finance' })));
  assert.equal(matchesType(definition, typeFilters({ q: '%_' })), false);
  assert.equal(matchesType(definition, typeFilters({ q: 'pessoa', group: 'other' })), false);
  for (const options of [{ q: 'x'.repeat(257) }, { group: '' }, { group: '*' }]) assert.throws(() => typeFilters(options));
});

// DAT-248 (ONT-07, ONT-09, ONT-12 to ONT-15): keys per property and Capabilities that runtime respects.
test('Users can edit through actions disabled blocks the writing by Action and refusal tells you where to reconnect', async () => {
  const { actionWritable, editOff, requiredMissing } = await import('../../src/user-edits.ts');
  const type = { displayName: 'Posto', identifierProperty: 'code', properties: [
    { column: { name: 'code' }, owner: 'source' as const },
    { column: { name: 'note' }, owner: 'operational' as const, editable: false, displayName: 'Nota' },
    { column: { name: 'status' }, owner: 'operational' as const, required: true },
  ] };
  assert.equal(actionWritable(type, 'note'), false);
  assert.equal(actionWritable(type, 'status'), true);
  const refusal = editOff(type, 'note');
  assert.equal(refusal?.status, 422);
  assert.match(String(refusal?.extras?.message ?? ''), /Users cannot edit Nota of Posto through actions/);
  assert.equal(editOff(type, 'status'), null);
  assert.equal(requiredMissing(type, { status: { type: 'string' } }), null);
  assert.equal(requiredMissing(type, { status: { type: 'null' } })?.status, 422);
  // Edition that does not play the mandatory is not refused by it.
  assert.equal(requiredMissing(type, {}, ['note']), null);
});
test('Capabilities keys: absent is turned on; disconnected refusal with type name; manual synchronization only when chosen', async () => {
  const { searchAllowed, objectViewsAllowed, timeSeriesAllowed, geoAllowed, manualSync, switchOff, metadataOf } = await import('../../src/type-metadata.ts');
  assert.deepEqual([searchAllowed({}), objectViewsAllowed({}), timeSeriesAllowed({}), geoAllowed({}), manualSync({})], [true, true, true, true, false]);
  assert.deepEqual([searchAllowed({ searchEnabled: false }), geoAllowed({ geoEnabled: false }), manualSync({ sourceSync: 'manual' })], [false, false, true]);
  assert.match(String(switchOff('Posto', 'series').extras?.message ?? ''), /Time series is turned off for Posto/);
  const kept = metadataOf({ searchEnabled: false, geoProperties: { latitude: 'lat', longitude: 'lon' }, sourceSync: 'manual' } as never);
  assert.deepEqual([kept.searchEnabled, kept.geoProperties, kept.sourceSync, 'geoEnabled' in kept], [false, { latitude: 'lat', longitude: 'lon' }, 'manual', false]);
});
