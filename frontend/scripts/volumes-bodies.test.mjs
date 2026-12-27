// Focal check: the bodies of the volume screens match the v1 schemas (VolumeRequest, DirectoryRequest, UploadRequest, UploadCompleteRequest, PermissionsRequest).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {volumeBody, externalUrl, directoryBody, uploadBody, completeBody, partRanges, sha256Hex, entryPath, formatBytes, PART_BYTES, MAX_FILE_BYTES} from '../src/services/volumes-api.js';
import {permissionsRequest, levelsFor} from '../src/services/permissions-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };

test('creating a volume sends a body that matches VolumeRequest', () => {
  ok('VolumeRequest', volumeBody({name:'teste_vol', comment:'  notes '}));
  assert.deepEqual(volumeBody({name:'a', comment:'  '}), {name:'a', comment:null});
  assert.throws(() => volumeBody({name:'Bad Name'}));
  assert.throws(() => volumeBody({name:''}));
});
test('external volume (CAT-26): the path is the external location plus the subpath, and the body matches VolumeRequest', () => {
  const location = {name: 'landing', url: 's3://landing-bucket/raw/'};
  const body = volumeBody({name: 'files', comment: '', volumeType: 'EXTERNAL', location, subpath: '/2026/files/'});
  assert.deepEqual(body, {name: 'files', comment: null, volumeType: 'EXTERNAL', storageLocation: 's3://landing-bucket/raw/2026/files'});
  ok('VolumeRequest', body);
  assert.equal(externalUrl(location, ''), 's3://landing-bucket/raw');
  for (const bad of ['a/../b', 'a b', 'a//b', './a', 'a?b']) assert.throws(() => externalUrl(location, bad), bad);
  assert.throws(() => volumeBody({name: 'files', volumeType: 'EXTERNAL', location: null}));
  // Managed volume never sends a path, whatever is left in the form.
  assert.deepEqual(volumeBody({name: 'files', volumeType: 'MANAGED', location, subpath: 'x'}), {name: 'files', comment: null});
  ok('Volume', {ref: {tenantId: 't', workspaceId: 'w', kind: 'volume', id: 'vol-1', version: '1'}, catalog: 'c', schema: 's', name: 'files', comment: null, ownerSubjectId: 'ana', revision: 1, createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', volumeType: 'EXTERNAL', storageLocation: body.storageLocation});
  ok('CatalogSchemaRequest', {name: 'raw', storageRoot: externalUrl(location, 'raw')});
});
test('directories and uploads match their schemas and refuse what the server refuses', () => {
  ok('DirectoryRequest', directoryBody(entryPath('a', 'b')));
  assert.equal(entryPath('', 'x.txt'), 'x.txt');
  assert.throws(() => entryPath('a', '../x'));
  assert.throws(() => entryPath('a', 'b/c'));
  assert.throws(() => entryPath('a', '%2e'));
  ok('UploadRequest', uploadBody({path:'a/x.txt', sizeBytes:9, contentType:'text/plain'}));
  assert.equal(uploadBody({path:'x', sizeBytes:0, contentType:''}).contentType, null);
  assert.throws(() => uploadBody({path:'x', sizeBytes:MAX_FILE_BYTES + 1}));
});
test('parts are 1 MiB except the last, an empty file is one empty part, and completion matches its schema', async () => {
  assert.deepEqual(partRanges(0), [[0, 0]]);
  assert.deepEqual(partRanges(PART_BYTES + 5), [[0, PART_BYTES], [PART_BYTES, PART_BYTES + 5]]);
  assert.equal(partRanges(MAX_FILE_BYTES).length, 16);
  const sha256 = await sha256Hex(new TextEncoder().encode('ola mundo'));
  ok('UploadCompleteRequest', completeBody([{partNumber:1, sha256}]));
  assert.equal(formatBytes(1536), '1.5 KiB');
});
test('permissions of volumes use READ VOLUME, WRITE VOLUME and CREATE VOLUME', () => {
  assert.deepEqual(levelsFor('volume'), ['READ VOLUME', 'WRITE VOLUME', 'manage', 'APPLY TAG']);
  assert.ok(levelsFor('schema').includes('CREATE VOLUME') && levelsFor('catalog').includes('CREATE VOLUME'));
  assert.ok(!levelsFor('dataset').includes('CREATE VOLUME'));
  const principal = {kind:'human', id:'sub-1'};
  ok('PermissionsRequest', permissionsRequest('volume', [{principal, level:'READ VOLUME'}, {principal:{kind:'group', id:'g'}, level:'WRITE VOLUME'}]));
  ok('PermissionsRequest', permissionsRequest('schema', [{principal, level:'CREATE VOLUME'}]));
  assert.throws(() => permissionsRequest('volume', [{principal, level:'SELECT'}]));
});
