"""Adapter tests without Polaris or SeaweedFS: PyIceberg SQL catalog in memory and warehouse on local disk. The

catalog captures the commit (as in production); to prove that what was captured is publicable, the tests of the actual APLICAM by
the SQL catalog method, which imposes the same requirements of Iceberg (assert-ref-snapshot-id). The actual Polaris runs the
same scenarios in the storage test (disposable machine).
"""
import base64
import datetime
import decimal
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
# Sandbox worker's Parquet writer (standard library only): he is the one who produces the output that the stage reads.
sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'workers' / 'python'))

from pyiceberg.catalog.sql import SqlCatalog  # noqa: E402
from pyiceberg.exceptions import CommitFailedException  # noqa: E402

from datacube_iceberg import naming  # noqa: E402
from datacube_iceberg.catalogs import CaptureCommits  # noqa: E402
from datacube_iceberg.scan import iter_scan, scan  # noqa: E402
from datacube_iceberg.schema import OutputTooLarge  # noqa: E402
from datacube_iceberg.schema import SchemaMismatch, arrow_to_typed_rows, typed_rows_to_arrow  # noqa: E402
import dcparquet  # noqa: E402
from datacube_iceberg.stage import AttemptAlreadyStaged, BaseMismatch, stage  # noqa: E402

VECTORS = json.loads((Path(__file__).parent / 'vectors' / 'naming.json').read_text(encoding='utf-8'))
DATASET = {'tenantId': 'tenant-a', 'workspaceId': 'ws', 'kind': 'dataset', 'id': 'sales', 'version': 'v1'}
SCHEMA = {
    'schemaVersion': 'v1',
    'columns': [
        {'name': 'id', 'type': 'integer', 'nullable': False},
        {'name': 'amount', 'type': 'decimal', 'nullable': False, 'precision': 18, 'scale': 4},
        {'name': 'at', 'type': 'timestamp', 'nullable': False, 'timezone': 'UTC'},
        {'name': 'note', 'type': 'string', 'nullable': True},
    ],
}


class CapturingSql(CaptureCommits, SqlCatalog):
    pass


def row(identifier, note=None):
    return [
        {'type': 'integer', 'value': str(identifier)},
        {'type': 'decimal', 'value': '123456789.1234'},
        {'type': 'timestamp', 'value': '2026-10-21T12:34:56.123456Z', 'timezone': 'UTC'},
        {'type': 'null', 'value': None} if note is None else {'type': 'string', 'value': note},
    ]


def request(run, snapshot, expected, rows, schema=SCHEMA):
    return {'dataset': DATASET, 'runId': run, 'attemptId': 'a1', 'snapshotId': snapshot, 'expectedSnapshotId': expected, 'schema': schema, 'rows': rows}


class StageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.catalog = CapturingSql('teste', uri='sqlite:///:memory:', warehouse='file://' + self.tmp.name)

    def publish(self, staged):
        """It actually applies the captured commit, with the requirements that TypeScript publisher also sends."""
        requirements, updates = self.catalog.captured
        table = self.catalog.load_table(self.table_id())
        SqlCatalog.commit_table(self.catalog, table, requirements, updates)

    def table_id(self):
        ident = naming.table_identifier(DATASET)
        return (ident['namespace'][0], ident['name'])

    def ids(self, schema=SCHEMA):
        return sorted(cells[0]['value'] for cells in scan(self.catalog, {'dataset': DATASET, 'schema': schema}))

    def test_vetores_compartilhados_com_o_typescript(self):
        for case in VECTORS['safe']:
            self.assertEqual(naming.safe(case['input']), case['expected'])
        for case in VECTORS['tableIdentifier']:
            self.assertEqual(naming.table_identifier(case['input']), case['expected'])
        for case in VECTORS['icebergSnapshotId']:
            self.assertEqual(naming.iceberg_snapshot_id(case['input']), case['expected'])
        for case in VECTORS['attemptPaths']:
            self.assertEqual(naming.attempt_paths(case['input']['tableKey'], case['input']['runId'], case['input']['attemptId']), case['expected'])
        for case in VECTORS['digest']:
            self.assertEqual(naming.digest(case['input']), case['expected'])

    def test_criar_anexar_e_ler_com_ids_digest_e_arquivos_do_attempt(self):
        first = stage(self.catalog, request('run-1', 'snap-primeiro', None, [row(1), row(2, 'oi'), row(3)]))
        self.assertEqual(first['icebergSnapshotId'], naming.iceberg_snapshot_id('snap-primeiro'))
        descriptor = json.loads(Path(first['descriptor'].removeprefix('file://')).read_text(encoding='utf-8'))
        content = descriptor['content']
        self.assertEqual(descriptor['digest'], first['metadataDigest'])
        self.assertEqual(naming.digest(content), descriptor['digest'])
        self.assertNotIn(naming.METADATA_DIGEST_KEY, content['snapshot']['summary'])
        self.assertEqual(content['snapshot']['summary'][naming.SNAPSHOT_ID_KEY], 'snap-primeiro')
        self.assertIsNone(content['snapshot']['parentId'])
        area = naming.attempt_paths(content['table']['location'].removeprefix('file://').lstrip('/'), 'run-1', 'a1')
        for item in content['files']:
            self.assertTrue(item['path'].removeprefix('file:///').startswith(area['data']) or item['path'].removeprefix('file:///').startswith(area['metadata']), item['path'])
        self.assertIn(content['snapshot']['manifestList'], [item['path'] for item in content['files']])
        # Nothing has been published: the table has not yet snapshotd.
        self.assertIsNone(self.catalog.load_table(self.table_id()).current_snapshot())
        self.publish(first)
        self.assertEqual(self.ids(), ['1', '2', '3'])
        typed = scan(self.catalog, {'dataset': DATASET, 'schema': SCHEMA, 'snapshotId': 'snap-primeiro'})
        self.assertIn({'type': 'decimal', 'value': '123456789.1234'}, typed[0])
        self.assertIn({'type': 'timestamp', 'value': '2026-10-21T12:34:56.123456Z', 'timezone': 'UTC'}, typed[0])

    def test_linhas_aos_poucos_viram_um_snapshot_e_pela_metade_nao_viram_nada(self):
        def lines(count, end):
            text = ''.join(json.dumps(row(item)) + '\n' for item in range(count)) + end
            return io.BytesIO(text.encode('utf-8'))
        base = {key: value for key, value in request('run-1', 's1', None, []).items() if key != 'rows'}
        with mock.patch.multiple('datacube_iceberg.schema', LINES_BATCH=2, LINES_FILE_ROWS=4):
            for broken in ('', '{"rows": 8}\n', '{"rows": 9}\n{"rows": 9}\n'):
                with self.assertRaises(ValueError):
                    stage(self.catalog, base, lines(9, broken))
            staged = stage(self.catalog, base, lines(9, '{"rows": 9}\n'))
        self.assertEqual(staged['rows'], 9)
        content = json.loads(Path(staged['descriptor'].removeprefix('file://')).read_text(encoding='utf-8'))['content']
        self.assertEqual(len([item for item in content['files'] if item['path'].endswith('.parquet')]), 3)
        self.publish(staged)
        self.assertEqual(len(set(self.ids())), 9)
        empty = stage(self.catalog, {**base, 'operation': 'replace_snapshot', 'runId': 'run-2', 'snapshotId': 's2', 'expectedSnapshotId': 's1'}, lines(0, '{"rows": 0}\n'))
        self.publish(empty)
        self.assertEqual(self.ids(), [])

    def test_dois_appends_da_mesma_base_um_vence_o_outro_refaz_sem_perda_nem_duplicacao(self):
        base = stage(self.catalog, request('run-0', 's1', None, [row(1)]))
        self.publish(base)
        a = stage(self.catalog, request('run-a', 's2a', 's1', [row(10)]))
        a_commit = self.catalog.captured
        b = stage(self.catalog, request('run-b', 's2b', 's1', [row(11)]))
        b_commit = self.catalog.captured
        self.catalog.captured = a_commit
        self.publish(a)
        # B was prepared on the same basis: Iceberg's assert-ref-snapshot-id requirement refuses.
        self.catalog.captured = b_commit
        with self.assertRaises(CommitFailedException):
            self.publish(b)
        self.assertEqual(self.ids(), ['1', '10'])
        # Whoever lost is preparing again about the new snapshot and publishing.
        with self.assertRaises(BaseMismatch) as mismatch:
            stage(self.catalog, request('run-b', 's3b', 's1', [row(11)]))
        self.assertEqual(mismatch.exception.current, 's2a')
        again = stage(self.catalog, request('run-b2', 's3b', 's2a', [row(11)]))
        self.publish(again)
        self.assertEqual(self.ids(), ['1', '10', '11'])

    def test_attempt_ja_preparado_e_recusado(self):
        stage(self.catalog, request('run-1', 's1', None, [row(1)]))
        with self.assertRaises(AttemptAlreadyStaged):
            stage(self.catalog, request('run-1', 's1', None, [row(1)]))

    def test_evolucao_de_schema_no_mesmo_commit(self):
        self.publish(stage(self.catalog, request('run-1', 's1', None, [row(1)])))
        evolved = {**SCHEMA, 'schemaVersion': 'v2', 'columns': SCHEMA['columns'] + [{'name': 'extra', 'type': 'string', 'nullable': True}]}
        cells = row(2) + [{'type': 'string', 'value': 'novo'}]
        staged = stage(self.catalog, request('run-2', 's2', 's1', [cells], evolved))
        descriptor = json.loads(Path(staged['descriptor'].removeprefix('file://')).read_text(encoding='utf-8'))
        self.assertIsNotNone(descriptor['content']['schemaUpdate'])
        self.publish(staged)
        typed = {cells[0]['value']: cells[4] for cells in scan(self.catalog, {'dataset': DATASET, 'schema': evolved})}
        self.assertEqual(typed['1'], {'type': 'null', 'value': None})
        self.assertEqual(typed['2'], {'type': 'string', 'value': 'novo'})

    def test_tipos_nao_certificados_e_valores_fora_do_schema_sao_recusados(self):
        with self.assertRaises(ValueError):
            typed_rows_to_arrow(SCHEMA, [[{'type': 'null', 'value': None}] + row(1)[1:]])
        with self.assertRaises(ValueError):
            typed_rows_to_arrow(SCHEMA, [[{'type': 'string', 'value': 'x'}] + row(1)[1:]])
        geometry = {'schemaVersion': 'v1', 'columns': [{'name': 'g', 'type': 'geometry', 'nullable': True, 'crs': 'EPSG4326'}]}
        with self.assertRaises(ValueError):
            typed_rows_to_arrow(geometry, [])
        roundtrip = arrow_to_typed_rows(SCHEMA, typed_rows_to_arrow(SCHEMA, [row(7, 'ok')]))
        self.assertEqual(roundtrip, [row(7, 'ok')])

    def parquet_request(self, run, snapshot, expected, rows, columns=None):
        """Request of `stage` with the Parquet file that the sandbox worker would deliver (worker writer, without PyArrow)."""
        data = dcparquet.build(columns or SCHEMA['columns'], rows)
        return {'dataset': DATASET, 'runId': run, 'attemptId': 'a1', 'snapshotId': snapshot, 'expectedSnapshotId': expected, 'schema': SCHEMA, 'parquet': base64.b64encode(data).decode('ascii')}

    def test_saida_parquet_do_sandbox_vira_snapshot_com_as_mesmas_linhas_tipadas(self):
        data = [(1, decimal.Decimal('123456789.1234'), datetime.datetime(2026, 10, 21, 12, 34, 56, 123456, tzinfo=datetime.timezone.utc), None),
                (2, decimal.Decimal('0.0001'), datetime.datetime(2026, 10, 22, tzinfo=datetime.timezone.utc), 'oi')]
        staged = stage(self.catalog, self.parquet_request('run-p', 'snap-p', None, data))
        self.assertEqual(staged['rows'], 2)
        self.assertRegex(staged['metadataDigest'], r'^sha256:[a-f0-9]{64}$')
        self.publish(staged)
        self.assertEqual(self.ids(), ['1', '2'])
        typed = scan(self.catalog, {'dataset': DATASET, 'schema': SCHEMA, 'snapshotId': 'snap-p'})
        self.assertEqual(typed, [row(1), row(2, 'oi')[:1] + [{'type': 'decimal', 'value': '0.0001'}, {'type': 'timestamp', 'value': '2026-10-22T00:00:00.000000Z', 'timezone': 'UTC'}, {'type': 'string', 'value': 'oi'}]])

    def test_double_do_banco_vira_snapshot_iceberg_double_e_volta_tipado(self):
        cols = [{'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'preco', 'type': 'double', 'nullable': True}]
        schema = {'schemaVersion': 'v1', 'columns': cols}
        data = dcparquet.build(cols, [(1, 0.1), (2, float('nan')), (3, float('-inf')), (4, None)])
        request = {'dataset': DATASET, 'runId': 'run-d', 'attemptId': 'a1', 'snapshotId': 'snap-d', 'expectedSnapshotId': None, 'schema': schema, 'parquet': base64.b64encode(data).decode('ascii')}
        staged = stage(self.catalog, request)
        self.assertEqual(staged['rows'], 4)
        self.publish(staged)
        table = self.catalog.load_table(self.table_id())
        self.assertEqual(str(table.schema().find_field('preco').field_type), 'double')
        typed = scan(self.catalog, {'dataset': DATASET, 'schema': schema, 'snapshotId': 'snap-d'})
        self.assertEqual([cells[1] for cells in typed], [{'type': 'double', 'value': '0.1'}, {'type': 'null', 'value': None}, {'type': 'null', 'value': None}, {'type': 'null', 'value': None}])

    def test_parquet_que_nao_confere_com_o_schema_declarado_nao_prepara_nada(self):
        errada = [{'name': 'id', 'type': 'string', 'nullable': False}] + SCHEMA['columns'][1:]
        with self.assertRaises(SchemaMismatch):
            stage(self.catalog, self.parquet_request('run-e', 'snap-e', None, [('1', decimal.Decimal('1'), datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc), None)], errada))
        # Nothing was created or recorded: the table does not exist and the same attempt can still be prepared with the right output.
        self.assertFalse(self.table_exists())
        ok = stage(self.catalog, self.parquet_request('run-e', 'snap-e', None, [(1, decimal.Decimal('1'), datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc), None)]))
        self.assertEqual(ok['rows'], 1)

    def test_pedido_com_linhas_e_parquet_juntos_ou_sem_nenhum_e_invalido(self):
        com_os_dois = {**self.parquet_request('run-x', 'snap-x', None, []), 'rows': []}
        with self.assertRaises(ValueError):
            stage(self.catalog, com_os_dois)
        sem_nenhum = {key: value for key, value in self.parquet_request('run-y', 'snap-y', None, []).items() if key != 'parquet'}
        with self.assertRaises(ValueError):
            stage(self.catalog, sem_nenhum)

    def table_exists(self):
        try:
            self.catalog.load_table(self.table_id())
            return True
        except Exception:  # noqa: BLE001
            return False



    def test_scan_le_em_lotes_e_para_nos_tetos_do_pedido(self):
        staged = stage(self.catalog, request('run-g', 'snap-g', None, [row(index) for index in range(1, 51)]))
        self.publish(staged)
        base = {'dataset': DATASET, 'schema': SCHEMA, 'snapshotId': 'snap-g'}
        self.assertEqual(len(scan(self.catalog, base)), 50, 'homeless on request, reads everything (internal use)')
        self.assertEqual(len(scan(self.catalog, {**base, 'maxRows': 50, 'maxBytes': 1 << 20})), 50)
        typed, compact = ([json.loads(line) for line in iter_scan(self.catalog, {**base, **extra})] for extra in ({}, {'compact': True}))
        self.assertEqual(compact, [[cell['value'] for cell in cells] for cells in typed], 'compact: same lines, only with values')
        with self.assertRaises(OutputTooLarge):
            scan(self.catalog, {**base, 'maxRows': 49})
        with self.assertRaises(OutputTooLarge):
            scan(self.catalog, {**base, 'maxBytes': 500})
        # The generator delivers line by line and only bursts when it passes the limit: the previous lines have already gone out.
        seen = []
        with self.assertRaises(OutputTooLarge):
            for line in iter_scan(self.catalog, {**base, 'maxRows': 10}):
                seen.append(line)
        self.assertEqual(len(seen), 10)
        self.assertTrue(all(line.endswith(b'\n') for line in seen))

    def test_writeback_rows_overwrite_json_e_snapshot_vazio_preservam_bytes_e_historico(self):
        schema = {'schemaVersion': 'v1', 'columns': [
            {'name': 'object_id', 'type': 'string', 'nullable': False},
            {'name': 'object_revision', 'type': 'integer', 'nullable': False},
            {'name': 'properties_json', 'type': 'string', 'nullable': False},
        ]}
        overlay = {'amount': {'type': 'decimal', 'value': '12345678901234567890.1234567'},
                   'status': {'type': 'null', 'value': None},
                   'tags': {'type': 'array', 'value': [{'type': 'string', 'value': 'example'}]}}
        payload = json.dumps(overlay, sort_keys=True, separators=(',', ':'))
        rows = [[{'type': 'string', 'value': 'item:EX-1'},
                 {'type': 'integer', 'value': '9007199254740993'},
                 {'type': 'string', 'value': payload}]]
        staged = stage(self.catalog, {**request('wb-run', 'wb-s1', None, rows, schema), 'operation': 'replace_snapshot'})
        descriptor = json.loads(Path(staged['descriptor'].removeprefix('file://')).read_text(encoding='utf-8'))
        data_paths = [Path(item['path'].removeprefix('file://')) for item in descriptor['content']['files'] if item['path'].endswith('.parquet')]
        self.assertTrue(data_paths)
        self.assertTrue(all(path.read_bytes().startswith(b'PAR1') for path in data_paths))
        self.assertIsNone(self.catalog.load_table(self.table_id()).current_snapshot())
        self.publish(staged)
        result = scan(self.catalog, {'dataset': DATASET, 'schema': schema, 'snapshotId': 'wb-s1'})
        self.assertEqual(result, rows)
        self.assertEqual(json.loads(result[0][2]['value']), overlay)
        empty = stage(self.catalog, {**request('wb-empty', 'wb-s2', 'wb-s1', [], schema), 'operation': 'replace_snapshot'})
        self.publish(empty)
        self.assertEqual(scan(self.catalog, {'dataset': DATASET, 'schema': schema, 'snapshotId': 'wb-s2'}), [])
        self.assertTrue(all(path.exists() for path in data_paths), 'overwrite saves the files from history snapshot')
        self.assertEqual(scan(self.catalog, {'dataset': DATASET, 'schema': schema, 'snapshotId': 'wb-s1'}), rows)
        with self.assertRaises(BaseMismatch):
            stage(self.catalog, {**request('wb-stale', 'wb-s3', 'wb-s1', rows, schema), 'operation': 'replace_snapshot'})

    def test_produtores_com_fences_distintos_nao_alteram_descritor_e_bytes_do_vencedor(self):
        # The worker persists a new physical attempt per producer until his decryptor is fixed.
        # Even snapshot/base/payload does not allow the old producer to overwrite the chosen prefix.
        base = {**request('wb-run', 'wb-s1', None, [row(1)]), 'operation': 'replace_snapshot'}
        first = stage(self.catalog, {**base, 'attemptId': 'logical-attempt-f1'})
        second = stage(self.catalog, {**base, 'attemptId': 'logical-attempt-f2'})
        first_path = Path(first['descriptor'].removeprefix('file://'))
        second_path = Path(second['descriptor'].removeprefix('file://'))
        winning_bytes = second_path.read_bytes()
        winning = json.loads(winning_bytes)
        abandoned = json.loads(first_path.read_bytes())
        self.assertNotEqual(first_path, second_path)
        self.assertNotEqual(first['metadataDigest'], second['metadataDigest'])
        self.assertTrue(set(f['path'] for f in winning['content']['files']).isdisjoint(
            f['path'] for f in abandoned['content']['files']))
        self.publish(second)
        # Late completion of the old producer only reaches its own decryptor.
        first_path.write_bytes(json.dumps(abandoned, indent=2).encode('utf-8'))
        self.assertEqual(second_path.read_bytes(), winning_bytes)
        self.assertEqual(winning['digest'], naming.digest(winning['content']))
        self.assertEqual(scan(self.catalog, {'dataset': DATASET, 'schema': SCHEMA, 'snapshotId': 'wb-s1'}), [row(1)])


if __name__ == '__main__':
    unittest.main()
