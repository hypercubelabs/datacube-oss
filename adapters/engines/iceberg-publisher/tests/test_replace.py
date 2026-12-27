"""Real manifests/Parquet Iceberg focal proof on temporary disk, no server or SQLalchemy. The

captura/aplica memory catalog only the real PyIceberg requirements and updates.
It does not certify S3/Polaris or PostgreSQL recovery protocol.
"""
import copy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))

from pyiceberg.exceptions import CommitFailedException, NoSuchTableError
from pyiceberg.io.pyarrow import PyArrowFileIO
from pyiceberg.partitioning import UNPARTITIONED_PARTITION_SPEC
from pyiceberg.table import Table
from pyiceberg.table.metadata import new_table_metadata
from pyiceberg.table.sorting import UNSORTED_SORT_ORDER
from pyiceberg.table.update import update_table_metadata

from datacube_iceberg.catalogs import CaptureCommits
from datacube_iceberg.naming import table_identifier
from datacube_iceberg.scan import scan
from datacube_iceberg.stage import BaseMismatch, stage

DATASET = {'tenantId': 'tenant-a', 'workspaceId': 'ws', 'kind': 'dataset', 'id': 'pedidos', 'version': 'current'}
SCHEMA = {'schemaVersion': '1.0', 'columns': [
    {'name': 'id', 'type': 'string', 'nullable': False},
    {'name': 'valor', 'type': 'integer', 'nullable': False},
]}


class MemoryCatalog(CaptureCommits):
    def __init__(self, location):
        self.location = location
        self.metadata = None
        self.io = PyArrowFileIO()

    def create_namespace(self, namespace):
        pass

    def _delete_old_metadata(self, *metadata):
        pass

    def create_table(self, identifier, schema, properties):
        self.metadata = new_table_metadata(schema, UNPARTITIONED_PARTITION_SPEC, UNSORTED_SORT_ORDER, self.location, properties)
        return self.load_table(identifier)

    def load_table(self, identifier):
        if self.metadata is None:
            raise NoSuchTableError('ausente')
        return Table(tuple(identifier), copy.deepcopy(self.metadata), self.location + '/metadata/base.json', self.io, self)

    def publish(self, captured=None):
        requirements, updates = captured or self.captured
        for requirement in requirements:
            requirement.validate(self.metadata)
        self.metadata = update_table_metadata(self.metadata, tuple(updates), enforce_validation=True)


class ReplaceTest(unittest.TestCase):
    def test_replace_exato_historico_preparo_invisivel_e_cas(self):
        with tempfile.TemporaryDirectory() as directory:
            catalog = MemoryCatalog('file://' + directory)

            def request(run, snapshot, expected, pairs, operation='append'):
                return {'dataset': DATASET, 'schema': SCHEMA, 'runId': run, 'attemptId': 'a1',
                        'snapshotId': snapshot, 'expectedSnapshotId': expected, 'operation': operation,
                        'rows': [[{'type': 'string', 'value': key}, {'type': 'integer', 'value': str(value)}] for key, value in pairs]}

            def read(snapshot=None):
                result = scan(catalog, {'dataset': DATASET, 'schema': SCHEMA, **({'snapshotId': snapshot} if snapshot else {})})
                return sorted((cells[0]['value'], cells[1]['value']) for cells in result)

            stage(catalog, request('r1', 's1', None, [('P-1', 1), ('P-2', 2), ('P-3', 3)]))
            catalog.publish()
            old = [('P-1', '1'), ('P-2', '2'), ('P-3', '3')]
            self.assertEqual(read(), old)
            replacement = [('P-1', 1), ('P-2', 22), ('P-4', 4)]
            stage(catalog, request('r2', 's2', 's1', replacement, 'replace_snapshot'))
            accepted = catalog.captured
            self.assertEqual(read(), old, 'prepare does not publish or remove files from base')
            stage(catalog, request('r3', 's3', 's1', [('P-5', 5)], 'replace_snapshot'))
            competing = catalog.captured
            catalog.publish(accepted)
            self.assertEqual(read(), [('P-1', '1'), ('P-2', '22'), ('P-4', '4')])
            self.assertEqual(read('s1'), old, 'Previous snapshot follows readable')
            with self.assertRaises(CommitFailedException):
                catalog.publish(competing)
            with self.assertRaises(BaseMismatch):
                stage(catalog, request('r4', 's4', 's1', replacement, 'replace_snapshot'))
            ident = table_identifier(DATASET)
            table = catalog.load_table((ident['namespace'][0], ident['name']))
            self.assertEqual(len(table.metadata.snapshots), 2)
            self.assertEqual(table.current_snapshot().summary.operation.value, 'overwrite')
            # Legacy Append remains append after a replacement.
            stage(catalog, request('r5', 's5', 's2', [('P-6', 6)]))
            catalog.publish()
            self.assertEqual(read(), [('P-1', '1'), ('P-2', '22'), ('P-4', '4'), ('P-6', '6')])


if __name__ == '__main__':
    unittest.main()
