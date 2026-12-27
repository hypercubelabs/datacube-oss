"""Closed compiler on the server; this program runs on the python-data of the dispatcher."""
import base64
import itertools
import json
import decimal
import duckdb

# The same limit of MAX_OUTPUT_ROWS (declarative-coordinator.ts), which gives the count returned.
MAX_ROWS = 500000

def text(value):
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, bytes):
        return base64.b64encode(value).decode('ascii')
    return value.isoformat() if hasattr(value, 'isoformat') else str(value)

def main(parameters, secrets):
    config = json.loads(CONFIG)
    conn = duckdb.connect(':memory:', config={'enable_external_access': False, 'threads': 1, 'memory_limit': '128MB'})
    quote = lambda s: '"' + s.replace('"', '""') + '"'
    types = {'string':'VARCHAR','integer':'BIGINT','double':'DOUBLE','boolean':'BOOLEAN','date':'DATE','timestamp':'TIMESTAMPTZ','binary':'BLOB'}
    try:
        for source in config['sources']:
            cols = source['schema']['columns']
            def kind(c):
                if c['type'] == 'decimal':
                    return 'DECIMAL(%d,%d)' % (c['precision'], c['scale'])
                return types[c['type']]
            conn.execute('CREATE TABLE '+quote(source['id'])+' ('+','.join(quote(c['name'])+' '+kind(c) for c in cols)+')')
            # DuckDB itself separates and converts the lines into JSON text lots: linking each value as parameter costs ~0.5 ms per value.
            values = ', '.join(('from_base64(cells[%d])' if c['type'] == 'binary' else 'CAST(cells[%d] AS ' + kind(c) + ')') % (i + 1) for i, c in enumerate(cols))
            insert = 'INSERT INTO ' + quote(source['id']) + ' SELECT ' + values + " FROM (SELECT from_json(unnest(string_split(CAST($1 AS VARCHAR), chr(10))), '[\"VARCHAR\"]') AS cells)"
            rows = iter(iter_dataset(source['id']))
            while batch := [json.dumps([text(row[c['name']]) for c in cols]) for row in itertools.islice(rows, 5000)]:
                conn.execute(insert, ['\n'.join(batch)])
        # The Code operator brings SQL of the person: after loading the entries, no local file and the configuration gets locked.
        conn.execute("SET disabled_filesystems = 'LocalFileSystem'")
        conn.execute('SET lock_configuration = true')
        cur = conn.execute(config['sql'])
        columns = config['schema']['columns']
        if [d[0] for d in cur.description] != [c['name'] for c in columns]:
            raise ValueError('Output schema changed')
        written = 0

        def output():
            nonlocal written
            while rows := cur.fetchmany(5000):
                written += len(rows)
                if written > MAX_ROWS:
                    raise ValueError('Output exceeds the row limit')
                # The production codec requires decimal INT64; validate precision/scale without rounding.
                with decimal.localcontext() as context:
                    context.prec = 100
                    for row in rows:
                        for value, column in zip(row, columns):
                            if value is not None and column['type'] == 'decimal':
                                if not isinstance(value, decimal.Decimal) or not value.is_finite():
                                    raise ValueError('Invalid decimal output')
                                scaled = value * (decimal.Decimal(10) ** column['scale'])
                                if scaled != scaled.to_integral_value() or abs(scaled) >= decimal.Decimal(10) ** column['precision']:
                                    raise ValueError('Decimal output exceeds precision or scale')
                yield from rows

        # The file is mounted in memory before going to disk: a refusal in the middle leaves no partial output.
        write_parquet(config['dataset'], columns, output())
        return {'rowsWritten': written}
    finally:
        conn.close()
