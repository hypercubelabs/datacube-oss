// Focal check: the body of the Object storage connection screen matches ObjectStorageConnectionRequest, refusals read as friendly sentences, and every outcome the
// isolated machine can report has a sentence (never a technical code).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {connectionBody, outcomeText, OUTCOME_TEXT, objectStorageError, FILE_TYPE, formatOfName} from '../src/services/object-storage.js';
import {FILE_FORMATS} from '../src/services/ingestion-api.js';
const require = createRequire(new URL('../../contracts/package.json', import.meta.url));
const Ajv2020 = require('ajv/dist/2020.js');
const addFormats = require('ajv-formats');
const schema = JSON.parse(readFileSync(new URL('../../contracts/v1/datacube.schema.json', import.meta.url), 'utf8'));
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema(schema, 'datacube');
const ok = (name, body) => { const check = ajv.getSchema('datacube#/$defs/' + name); assert.ok(check(body), JSON.stringify(check.errors)); };
const fields = {name:' Vendas ', endpoint:' https://s3.us-east-1.amazonaws.com ', region:'us-east-1', bucket:'dados-exemplo', accessKeyId:'AKIAEXEMPLO', secretAccessKey:'segredo-de-teste', pathStyle:true};
test('the connection body matches ObjectStorageConnectionRequest and trims what the person typed', () => {
  const body = connectionBody(fields);
  ok('ObjectStorageConnectionRequest', body);
  assert.equal(body.name, 'Vendas');
  assert.equal(body.endpoint, 'https://s3.us-east-1.amazonaws.com');
  assert.equal(body.pathStyle, true);
  assert.equal(connectionBody({...fields, pathStyle: undefined}).pathStyle, false);
});
test('invalid fields are explained before anything is sent', () => {
  for (const patch of [{name:' '}, {endpoint:'s3.amazonaws.com'}, {endpoint:'https://host/path'}, {region:''}, {bucket:'Maiusculo'}, {bucket:'a..b'}, {accessKeyId:''}, {secretAccessKey:''}])
    assert.throws(() => connectionBody({...fields, ...patch}), /Enter/);
});
test('every outcome has a friendly sentence and none shows a code or the secret', () => {
  for (const outcome of ['access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'unsupported_format']) {
    const text = outcomeText({outcome});
    assert.equal(text, OUTCOME_TEXT[outcome]);
    assert.doesNotMatch(text.replace(/\bJSON\b/g, 'Json'), /_|[A-Z]{4,}|secret-/);
  }
  assert.match(outcomeText({outcome:'qualquer'}), /Try again/);
  assert.match(objectStorageError({status:503}), /not turned on/);
  assert.match(objectStorageError({status:403}), /permission/);
});
test('the bucket offers the upload formats, with the same format the server gives each name', () => {
  // DAT-265: the same formats as the upload (TSV is CSV with tabs); Excel 97-2003 (.xls) stays out, as in the upload.
  for (const ext of Object.keys(FILE_FORMATS)) assert.ok(FILE_TYPE.test('pasta/arquivo.' + ext.toUpperCase()), ext);
  assert.ok(!FILE_TYPE.test('a.xls') && !FILE_TYPE.test('csv') && !FILE_TYPE.test('a.pdf') && !FILE_TYPE.test('a.csv.gz'));
  assert.deepEqual(['a.csv', 'a.tsv', 'a.tab', 'a.json', 'a.jsonl', 'a.ndjson', 'a.parquet', 'a.xlsx', 'a.xlsm', 'notas.txt', 'a.xml', 'a.avro', 'a.pdf'].map(formatOfName),
    ['csv', 'csv', 'csv', 'json', 'json', 'json', 'parquet', 'xlsx', 'xlsx', 'text', 'xml', 'avro', null]);
  for (const ext of Object.keys(FILE_FORMATS)) assert.equal(formatOfName('a.' + ext), FILE_FORMATS[ext], ext);
  // The operation's "fetched" accepts every format the name can give.
  const fetched = {key: 'a.avro', size: 1, sha256: 'a'.repeat(64), format: 'avro', truncated: false};
  for (const format of new Set(Object.values(FILE_FORMATS))) ok('ObjectStorageFetched', {...fetched, format});
  assert.equal(ajv.getSchema('datacube#/$defs/ObjectStorageFetched')({...fetched, format: 'pdf'}), false);
});
