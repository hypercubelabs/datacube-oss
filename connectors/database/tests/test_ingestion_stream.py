"""Large table intake (DAT-361): lines pass in batches to the file, the watermark is the largest read and pass from the fault limit.

    python -I -B connectors/database/tests/test_ingestion_stream.py
"""
import json
import pathlib
import runpy
import unittest

SOURCE = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'ingest.py'))
G = SOURCE['main'].__globals__
COLUMNS = [{'name': 'id', 'type': 'integer', 'nullable': False}]


class Cursor:
    def __init__(self, rows):
        self.rows, self.sql = rows, []

    def execute(self, sql, args=()):
        self.sql.append(sql)

    def fetchmany(self, size):
        batch, self.rows = self.rows[:size], self.rows[size:]
        return batch

    def fetchall(self):
        raise AssertionError('the entire table in memory')


class StreamTests(unittest.TestCase):
    def ingest(self, count, **limits):
        cursor, written = Cursor([(n,) for n in range(count, 0, -1)]), []
        conn = type('Conn', (), {'cursor': lambda self: cursor, 'close': lambda self: None})()
        G.update({'connect': lambda *_: conn, 'source_columns': lambda *_: COLUMNS, 'write_parquet': lambda name, columns, rows: written.extend(rows), 'FETCH_ROWS': 2, 'MAX_INGESTED_ROWS': 4})
        config = {'operation': 'ingestion', 'driver': 'sqlserver', 'sourceSchema': 'dbo', 'sourceTable': 't', 'dataset': 'o', 'columns': COLUMNS, 'mode': 'incremental', 'watermarkColumn': 'id', 'watermark': {'type': 'integer', 'value': '0'}}
        return G['main']({'config': json.dumps(config)}, {}), written, cursor

    def test_rows_in_batches_with_the_highest_watermark(self):
        report, written, cursor = self.ingest(4)
        self.assertEqual(report, {'rows': 4, 'watermark': {'type': 'integer', 'value': '4'}})
        self.assertEqual(written, [[4], [3], [2], [1]])
        self.assertIn('SELECT TOP (5) ', cursor.sql[-1])

    def test_no_new_rows_keeps_the_watermark(self):
        self.assertEqual(self.ingest(0)[0], {'rows': 0, 'watermark': {'type': 'integer', 'value': '0'}})

    def test_over_the_limit_fails(self):
        with self.assertRaises(G['RowsLimit']):
            self.ingest(5)


if __name__ == '__main__':
    unittest.main()
