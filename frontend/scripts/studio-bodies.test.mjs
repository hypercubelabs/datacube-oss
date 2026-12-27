// DAT-133: the Agent Studio editor sends bodies that match the v1 contract; the selection text becomes variable values.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {definitionBody, draftError, toolBody, idsOf} from '../src/services/studio-bodies.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict: false, allErrors: true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const accepts = (name, value) => { const v = ajv.getSchema('datacube#/$defs/' + name); assert.ok(v(value), JSON.stringify(v.errors)); };
const draft = () => ({name: ' Research assistant ', description: '', instructions: 'Find items.', modelPolicy: '', variables: [{name: 'selection', description: ''}, {name: '', description: 'ignored'}],
  tools: [toolBody('objects', {id: 'example-collection-item', label: 'Items'}), toolBody('semantic', {id: 'idx-1', label: 'Archive'}), toolBody('function', {id: 'ofn-creditOf', label: 'Credit', version: '1.0.0'}), toolBody('action', {id: 'example-grant-image-release', label: 'Release'})]});

test('the agent body matches the contract for every kind of tool', () => {
  const body = definitionBody(draft());
  accepts('StudioAgentDefinition', body);
  assert.equal(body.name, 'Research assistant'); assert.equal(body.modelPolicy, 'default'); assert.equal(body.variables.length, 1); assert.equal(body.variables[0].description, 'selection');
});
test('the editor refuses what the server would refuse', () => {
  assert.match(draftError({...draft(), name: ' '}), /name/);
  assert.match(draftError({...draft(), instructions: ''}), /instructions/);
  assert.match(draftError({...draft(), variables: [{name: '1x', description: ''}]}), /letters/);
  assert.match(draftError({...draft(), variables: [{name: 'a', description: ''}, {name: 'a', description: ''}]}), /different/);
  assert.equal(draftError(draft()), '');
});
test('the selection typed in the test box becomes unique ids, at most 32', () => {
  assert.deepEqual(idsOf(' a, b ,a\nc'), ['a', 'b', 'c']);
  assert.equal(idsOf(Array.from({length: 50}, (_, n) => 'o' + n).join(',')).length, 32);
  accepts('StudioSessionRequest', {title: 'T', variables: [{name: 'selection', values: idsOf('a,b')}]});
});
