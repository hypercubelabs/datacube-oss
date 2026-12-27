"""Fixed code published as Python function; only runs on the existing sandbox (the same as the notebook and SQL of the

pipeline). Runs a Python file from the ETL pipeline, as in Data Flows Declarative Pipelines: the file defines the table
with @dp.table (or @dlt.table, @dp.materialized_view) in a function without arguments that returns the
lines, and dp.read("name") reads a declared entry (catalogue table or other pipeline file). There is no Spark here:
the function returns a list of dicts (or tuples in the order of the declared columns), a Panda DataFrame or a
pyarrow table (when runtime has them), and each value has to fit into the declared type of the column. Data

only enters by iter_dataset (the entries the run has declared) and the only output is write_parquet; the network,
disk and limits are those of the sandbox.

User error does not raise exception: it returns as {'error': motive} and nothing is saved. The reason is in English (the
screen is in English) and cites file, table, column, exception type and line, never line value or exception message (which
may contain data from the tables read). The pipeline coordinator shows this reason on the screen.
"""
import datetime
import decimal
import json
import sys
import types

MAX_ROWS = 500000
SIGNIFICANT = 15
# schema: the columns declared (as in reference); the one recording is the schema output of the file, and the text is only as documentation.
OPTIONS = ('name', 'comment', 'schema')


class Refused(Exception):
    """Reason for screen, in English, no line value."""


def failure(file, error):
    """Type of exception and last line of user file it passed; never message."""
    line = None
    trace = error.__traceback__
    while trace is not None:
        if trace.tb_frame.f_code.co_filename == file:
            line = trace.tb_lineno
        trace = trace.tb_next
    where = ' at line %d' % line if line else ''
    return '%s failed%s with %s.' % (file, where, type(error).__name__)


def pipelines_module(config, file, registry):
    inputs = {item['alias'].lower(): item for item in config['inputs']}

    def table(function=None, **options):
        unknown = sorted(set(options) - set(OPTIONS))
        if unknown:
            raise Refused('%s uses option %s of @dp.table, which ETL pipelines here do not support. Use only name, comment and schema.' % (file, unknown[0]))
        if 'schema' in options and not isinstance(options['schema'], str):
            raise Refused('%s: the schema of @dp.table must be text ("name TYPE, ...").' % file)
        name = options.get('name')
        if name is not None and not isinstance(name, str):
            raise Refused('%s: the name of @dp.table must be text.' % file)

        def register(fn):
            if not callable(fn):
                raise Refused('%s: @dp.table must decorate a function.' % file)
            registry.append((name if name is not None else fn.__name__, fn))
            return fn
        return register(function) if function is not None else register

    def read(name):
        # As in the SQL of the pipeline, the name of two or three parts is worth by alias (the last part); the conference when saving ensures that it is the same table.
        alias = str(name).split('.')[-1].lower()
        item = inputs.get(alias)
        if item is None:
            raise Refused('%s reads table %s, which is not one of its inputs. Use the full name of a table you can read (catalog.schema.table) or the name of another file in this pipeline.' % (file, str(name)[:200]))
        columns = [c['name'] for c in item['schema']['columns']]
        return [{c: row[c] for c in columns} for row in iter_dataset(item['dataset'])]

    module = types.ModuleType('pyspark.pipelines')
    module.table = table
    module.materialized_view = table
    module.read = read
    return module


def plain(value):
    """pandas/numpy value -> Python value; missing (NaN, NaT, na) -> None."""
    kind = type(value)
    module = kind.__module__ or ''
    if kind.__name__ in ('NaTType', 'NAType'):
        return None
    if module.startswith('pandas') and kind.__name__ == 'Timestamp':
        return value.to_pydatetime()
    if module.startswith('numpy') and hasattr(value, 'item'):
        value = value.item()
    if type(value) is float and value != value:
        return None
    return value


def to_decimal(value, column, table):
    precision, scale = column['precision'], column['scale']
    declared = 'Column %s of table %s is declared decimal(%d,%d), but the function returns' % (column['name'], table, precision, scale)
    if type(value) is int:
        number = decimal.Decimal(value)
    elif type(value) is float:
        number = decimal.Decimal('%.*g' % (SIGNIFICANT, value))
    elif isinstance(value, decimal.Decimal):
        number = value
    else:
        raise Refused('%s %s.' % (declared, type(value).__name__))
    if not number.is_finite():
        raise Refused('%s an infinite value.' % declared)
    if abs(number) >= decimal.Decimal(10) ** (precision - scale):
        raise Refused('%s a value with more than %d digits before the decimal point.' % (declared, precision - scale))
    step = decimal.Decimal(1).scaleb(-scale)
    if number != number.quantize(step):
        raise Refused('%s more than %d decimal places. Use round(value, %d).' % (declared, scale, scale))
    return number.quantize(step)


def convert(value, column, table):
    """Value the function returned -> value of the declared type, or refusal with column name."""
    kind, name = column['type'], column['name']
    value = plain(value)
    if value is None:
        if not column['nullable']:
            raise Refused('Column %s of table %s is declared NOT NULL, but the function returns None in it.' % (name, table))
        return None
    returned = type(value).__name__
    if kind == 'decimal':
        return to_decimal(value, column, table)
    if kind == 'integer':
        if type(value) is float and value.is_integer() and abs(value) <= 2 ** 53:
            return int(value)
        if type(value) is not int:
            raise Refused('Column %s of table %s is declared integer, but the function returns %s.' % (name, table, returned))
        return value
    if kind == 'boolean':
        if type(value) is not bool:
            raise Refused('Column %s of table %s is declared boolean, but the function returns %s.' % (name, table, returned))
        return value
    if kind == 'string':
        if not isinstance(value, str):
            raise Refused('Column %s of table %s is declared string, but the function returns %s. Use str(value).' % (name, table, returned))
        return value
    if kind == 'binary':
        if not isinstance(value, (bytes, bytearray)):
            raise Refused('Column %s of table %s is declared binary, but the function returns %s.' % (name, table, returned))
        return bytes(value)
    if kind == 'date':
        if isinstance(value, datetime.datetime):
            if value.time() != datetime.time(0) or value.utcoffset() not in (None, datetime.timedelta(0)):
                raise Refused('Column %s of table %s is declared date, but the function returns a date with a time of day.' % (name, table))
            return value.date()
        if isinstance(value, datetime.date):
            return value
        try:
            return datetime.date.fromisoformat(value)
        except (TypeError, ValueError):
            raise Refused('Column %s of table %s is declared date, but the function returns a value that is not a date or YYYY-MM-DD text.' % (name, table)) from None
    if kind == 'timestamp':
        if isinstance(value, str):
            try:
                value = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
            except ValueError:
                raise Refused('Column %s of table %s is declared timestamp, but the function returns text that is not ISO 8601.' % (name, table)) from None
        if not isinstance(value, datetime.datetime):
            raise Refused('Column %s of table %s is declared timestamp, but the function returns %s.' % (name, table, returned))
        if value.utcoffset() != datetime.timedelta(0):
            raise Refused('Column %s of table %s is declared timestamp (UTC), but the function returns a time without the UTC offset. Use tzinfo=datetime.timezone.utc.' % (name, table))
        return value
    raise Refused('Column %s of table %s has a type ETL pipelines cannot write: %s.' % (name, table, kind))


def records(result, names, file):
    """Lines returned once at a time in the order of the reported columns."""
    declared = ', '.join(names)
    if hasattr(result, 'to_dict') and hasattr(result, 'columns'):
        found = [str(c) for c in result.columns]
        if sorted(found) != sorted(names):
            raise Refused('%s returns columns (%s), but the declared columns are (%s).' % (file, ', '.join(found), declared))
        result = result.to_dict(orient='records')
    elif hasattr(result, 'to_pylist') and hasattr(result, 'column_names'):
        found = [str(c) for c in result.column_names]
        if sorted(found) != sorted(names):
            raise Refused('%s returns columns (%s), but the declared columns are (%s).' % (file, ', '.join(found), declared))
        result = result.to_pylist()
    if result is None or isinstance(result, (str, bytes, dict)):
        raise Refused('%s must return the rows of its table: a list of dicts, a list of tuples, or a pandas DataFrame.' % file)
    try:
        iterator = iter(result)
    except TypeError:
        raise Refused('%s must return the rows of its table: a list of dicts, a list of tuples, or a pandas DataFrame.' % file) from None
    for count, row in enumerate(iterator):
        if count >= MAX_ROWS:
            raise Refused('%s returns more than %d rows.' % (file, MAX_ROWS))
        if isinstance(row, dict):
            found = [str(k) for k in row]
            if sorted(found) != sorted(names):
                raise Refused('%s returns rows with columns (%s), but the declared columns are (%s).' % (file, ', '.join(found), declared))
            yield [row[n] for n in names]
        elif isinstance(row, (list, tuple)):
            if len(row) != len(names):
                raise Refused('%s returns rows with %d values, but the declared columns are (%s).' % (file, len(row), declared))
            yield row
        else:
            raise Refused('%s returns rows of type %s. Return dicts (column -> value) or tuples in the order of the declared columns.' % (file, type(row).__name__))


def execute(config):
    """Runs the file and saves the table it defines. Returns how many lines you have saved."""
    table = config['table']
    file = table + '.py'
    registry = []
    module = pipelines_module(config, file, registry)
    # import dlt / from pyspark import pipelines dp work as in reference; dp and dlt also come in scope.
    package = types.ModuleType('pyspark')
    package.pipelines = module
    sys.modules.update({'dlt': module, 'pyspark': package, 'pyspark.pipelines': module})
    scope = {'__name__': '__pipeline__', '__file__': file, 'dp': module, 'dlt': module}
    try:
        code = compile(config['code'], file, 'exec')
    except SyntaxError as error:
        raise Refused('%s has a syntax error at line %s: %s.' % (file, error.lineno or '?', error.msg)) from None
    try:
        exec(code, scope)
    except Refused:
        raise
    except Exception as error:
        raise Refused(failure(file, error)) from None
    names = [name for name, _ in registry]
    if len(registry) != 1 or names[0].lower() != table.lower():
        defined = ', '.join(names) if names else 'none'
        raise Refused('%s must define exactly one table, %s, with @dp.table on a function named %s (the file name is the table name). Tables defined: %s.' % (file, table, table, defined))
    columns = config['schema']['columns']
    written = 0

    def output():
        nonlocal written
        try:
            for row in records(registry[0][1](), [c['name'] for c in columns], file):
                yield [convert(value, column, table) for value, column in zip(row, columns)]
                written += 1
        except Refused:
            raise
        except Exception as error:
            raise Refused(failure(file, error)) from None
    try:
        write_parquet(config['dataset'], columns, output())
    except ValueError:
        # The file is mounted in memory before going to disk: refusal leaves no partial output.
        raise Refused('The result of table %s could not be written in the declared column types.' % table) from None
    return written


def main(parameters, secrets):
    try:
        return {'rowsWritten': execute(json.loads(CONFIG))}
    except Refused as error:
        return {'error': str(error)[:480]}
