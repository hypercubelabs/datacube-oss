"""Focal preservation test JSON and decimal limit; double cursor, without network."""
import json
import pathlib
import runpy
source = runpy.run_path(str(pathlib.Path(__file__).parents[1] / 'ingest.py'))
column = source['column']
try:
    column('amount', 'numeric', 'NO', 19, 2)
    raise AssertionError('precision 19 should fail before reading rows')
except ValueError:
    pass
assert column('amount', 'numeric', 'NO', 18, 2)['precision'] == 18
class Cursor:
    def execute(self, sql, args=()):
        self.metadata = 'information_schema.columns' in sql
    def fetchall(self):
        return [('document', 'jsonb', 'NO', None, None)] if self.metadata else [({'a': True, 'text': 'ação'},), ([1, None],)]
class Connection:
    def cursor(self): return Cursor()
    def close(self): pass
captured = []
main = source['main']
main.__globals__['connect'] = lambda config, secrets: Connection()
main.__globals__['write_parquet'] = lambda dataset, cols, rows: captured.extend(rows)
config = dict(driver='postgresql', operation='ingest', sourceSchema='public', sourceTable='documents', columns=[column('document', 'jsonb', 'NO', None, None)], mode='full', dataset='dataset')
assert main({'config': json.dumps(config)}, {})['rows'] == 2
assert [json.loads(row[0]) for row in captured] == [{'a': True, 'text': 'ação'}, [1, None]]
print('JSON preserved; decimal >18 refused before reading (double cursor).')
