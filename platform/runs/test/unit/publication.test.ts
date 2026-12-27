// Pure parts of publication (DAT-36): the declaration of outputs in the body of the definition and the commit manifest of the staging.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManifest, outputsDigest, parseManifest, parsePythonFunction, schemaDigest } from '../../src/index.ts';

const schema = { schemaVersion: 'v1', columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'total', type: 'integer', nullable: false }] };
const body = (extra: Record<string, unknown>): string => JSON.stringify({ language: 'python', entrypoint: 'main', source: 'def main(p, s):\n    return 1\n', ...extra });
const D = (c: string) => `sha256:${c.repeat(64)}`;

test('definition: optional outputs, at most one, with dataset in file pattern and only certified types', () => {
  assert.deepEqual(parsePythonFunction(body({}))!.outputs, []);
  assert.deepEqual(parsePythonFunction(body({ outputs: [{ dataset: 'vendas-totais', schema }] }))!.outputs, [{ dataset: 'vendas-totais', schema }]);
  const invalid: unknown[] = [
    [{ dataset: 'a', schema }, { dataset: 'b', schema }], // more than one on F1
    [{ dataset: 'a:b', schema }], [{ dataset: 'a/b', schema }], [{ dataset: '', schema }], [{ dataset: 'x'.repeat(65), schema }], // invalid file name
    [{ dataset: 'a' }], [{ schema }], [{ dataset: 'a', schema, extra: 1 }], 'a', {},
    [{ dataset: 'a', schema: { ...schema, columns: [{ name: 'g', type: 'geometry', nullable: false, crs: 'EPSG:4326' }] } }],
    [{ dataset: 'a', schema: { ...schema, columns: [{ name: 't', type: 'timestamp', nullable: false, timezone: 'America/Sao_Paulo' }] } }],
    [{ dataset: 'a', schema: { ...schema, columns: [{ name: 'd', type: 'decimal', nullable: false, precision: 19, scale: 2 }] } }],
    [{ dataset: 'a', schema: { ...schema, columns: [{ name: 'x', type: 'integer', nullable: false }, { name: 'x', type: 'string', nullable: false }] } }],
    [{ dataset: 'a', schema: { schemaVersion: 'v1', columns: [] } }],
  ];
  for (const outputs of invalid) assert.equal(parsePythonFunction(body({ outputs })), null, JSON.stringify(outputs).slice(0, 80));
  assert.equal(parsePythonFunction(body({ saidas: [] })), null, 'Unknown key remains refused');
});

test('commit manifest: the digest of files is deterministic and parseManifest only accepts the exact form', () => {
  const outputs = [{ name: 'vendas-totais.parquet', size: 226, sha256: 'a'.repeat(64) }];
  const manifest = buildManifest({ runId: 'r', attemptId: 'a', dataset: 'vendas-totais', snapshotId: 'snapshot-a', expectedSnapshotId: null, metadataDigest: D('b'), schemaDigest: schemaDigest(schema as never), outputs });
  assert.equal(manifest.outputDigest, outputsDigest(outputs));
  assert.notEqual(outputsDigest(outputs), outputsDigest([{ ...outputs[0]!, size: 227 }]));
  const bytes = Buffer.from(JSON.stringify(manifest));
  assert.deepEqual(parseManifest(bytes), manifest);
  const bad = (patch: Record<string, unknown>) => parseManifest(Buffer.from(JSON.stringify({ ...manifest, ...patch })));
  for (const patch of [{ version: 2 }, { extra: 1 }, { outputs: [] }, { outputs: [{ ...outputs[0], name: 'x.txt' }] }, { outputs: [{ ...outputs[0], size: -1 }] }, { outputs: [{ ...outputs[0], sha256: 'zz' }] },
    { metadataDigest: 'sha256:curto' }, { expectedSnapshotId: 7 }, { runId: '' }]) assert.equal(bad(patch), null, JSON.stringify(patch).slice(0, 60));
  assert.equal(parseManifest(Buffer.from('{ torto')), null);
  assert.equal(parseManifest(Buffer.from([0xff, 0xfe])), null);
  const { outputDigest: _removed, ...incomplete } = manifest;
  assert.equal(parseManifest(Buffer.from(JSON.stringify(incomplete))), null);
});
