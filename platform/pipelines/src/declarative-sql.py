"""Fixed code published as Python function; only runs on the existing sandbox.

SQLite is a SELECT appraiser in memory. Data enters by iter_dataset (one line at a time) and exits the direct cursor to the file: the table never sees Python list, and the only allowed
output is write_parquet. SQL never sees interpolated Python code. Error of user

(invalid SQL, type that does not check, time out) does not raise exception: returns as {'error': reason}
and nothing is saved. The reason is in English (screen is in English) and only quotes SQL, table and column
names and limits, never line value. The pipeline coordinator shows this reason on the screen. Decimal passes

through SQLite as real: it only enters with up to 15 significant digits (actually exact) and is dealt
with with with 15 significant digits, fitting in the declared scale (ROUND(expr, escala) solves the rest).
"""
import datetime
import decimal
import json
import sqlite3
import time

FUNCTIONS = ('abs', 'avg', 'coalesce', 'count', 'iif', 'ifnull', 'length', 'lower', 'ltrim', 'max', 'min', 'nullif', 'replace', 'round', 'rtrim', 'substr', 'substring', 'sum', 'total', 'trim', 'typeof', 'upper')
TYPES = {'integer': 'INTEGER', 'boolean': 'INTEGER', 'string': 'TEXT', 'date': 'TEXT', 'timestamp': 'TEXT', 'binary': 'BLOB', 'decimal': 'REAL'}
MAX_ROWS = 500000
SIGNIFICANT = 15


class Refused(Exception):
    """Reason for screen, in English, no line value."""


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def sql_type(value):
    return {int: 'an INTEGER', float: 'a REAL', str: 'TEXT', bytes: 'a BLOB'}.get(type(value), 'another type')


def load(conn, item):
    columns = item['schema']['columns']
    alias = item['alias']
    unsupported = [c['name'] for c in columns if c['type'] not in TYPES]
    if unsupported:
        raise Refused('Input table %s has columns of a type ETL pipeline SQL cannot read: %s.' % (alias, ', '.join(unsupported)))
    conn.execute('CREATE TABLE ' + quote(alias) + ' (' + ','.join(quote(c['name']) + ' ' + TYPES[c['type']] for c in columns) + ') STRICT')
    insert = 'INSERT INTO ' + quote(alias) + ' VALUES (' + ','.join('?' for _ in columns) + ')'
    for row in iter_dataset(item['dataset']):
        values = []
        for c in columns:
            v = row[c['name']]
            if isinstance(v, decimal.Decimal):
                if not v.is_finite() or len(v.normalize().as_tuple().digits) > SIGNIFICANT:
                    raise Refused('Column %s of input table %s has a decimal value with more than %d significant digits, which SQLite cannot hold exactly.' % (c['name'], alias, SIGNIFICANT))
                v = float(v)
            elif isinstance(v, (datetime.date, datetime.datetime)):
                v = v.isoformat()
            values.append(v)
        conn.execute(insert, values)


def to_decimal(value, column, table):
    precision, scale = column['precision'], column['scale']
    declared = 'Column %s of table %s is declared decimal(%d,%d), but the query returns' % (column['name'], table, precision, scale)
    if type(value) is int:
        number = decimal.Decimal(value)
    elif type(value) is float:
        # real guard ~15 exact digits; binary noise (0.1 + 0.2) is beyond them.
        number = decimal.Decimal('%.*g' % (SIGNIFICANT, value))
    else:
        raise Refused('%s %s.' % (declared, sql_type(value)))
    if not number.is_finite():
        raise Refused('%s an infinite value.' % declared)
    if abs(number) >= decimal.Decimal(10) ** (precision - scale):
        raise Refused('%s a value with more than %d digits before the decimal point.' % (declared, precision - scale))
    step = decimal.Decimal(1).scaleb(-scale)
    if number != number.quantize(step):
        raise Refused('%s more than %d decimal places. Use ROUND(..., %d).' % (declared, scale, scale))
    return number.quantize(step)


def convert(value, column, table):
    """SQLite value -> Python value of the declared type, or refuses with column name."""
    kind, name = column['type'], column['name']
    if value is None:
        if not column['nullable']:
            raise Refused('Column %s of table %s is declared NOT NULL, but the query returns NULL in it.' % (name, table))
        return None
    if kind == 'decimal':
        return to_decimal(value, column, table)
    if kind == 'integer':
        if type(value) is not int:
            raise Refused('Column %s of table %s is declared integer, but the query returns %s. Use CAST(... AS INTEGER).' % (name, table, sql_type(value)))
        return value
    if kind == 'boolean':
        if type(value) is not int or value not in (0, 1):
            raise Refused('Column %s of table %s is declared boolean, but the query returns something other than 0, 1 or NULL.' % (name, table))
        return bool(value)
    if kind == 'string':
        if not isinstance(value, str):
            raise Refused('Column %s of table %s is declared string, but the query returns %s. Use CAST(... AS TEXT).' % (name, table, sql_type(value)))
        return value
    if kind == 'binary':
        if not isinstance(value, bytes):
            raise Refused('Column %s of table %s is declared binary, but the query returns %s.' % (name, table, sql_type(value)))
        return value
    if kind == 'date':
        try:
            return datetime.date.fromisoformat(value)
        except (TypeError, ValueError):
            raise Refused('Column %s of table %s is declared date, but the query returns a value that is not YYYY-MM-DD text.' % (name, table)) from None
    if kind == 'timestamp':
        try:
            parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
        except (AttributeError, TypeError, ValueError):
            raise Refused('Column %s of table %s is declared timestamp, but the query returns a value that is not ISO 8601 text.' % (name, table)) from None
        if parsed.utcoffset() != datetime.timedelta(0):
            raise Refused('Column %s of table %s is declared timestamp (UTC), but the query returns a time without the UTC offset.' % (name, table))
        return parsed
    raise Refused('Column %s of table %s has a type ETL pipeline SQL cannot write: %s.' % (name, table, kind))


def execute(config):
    """Loads entries, queryes and saves the output line by line. Returns how many lines you have saved."""
    table = config['table']
    written = 0
    conn = sqlite3.connect(':memory:')
    try:
        conn.enable_load_extension(False)
        # Large sorting and grouping use run memory: the container /tmp has 16 MiB.
        conn.execute('PRAGMA temp_store = MEMORY')
        conn.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 1048576)
        conn.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, 100000)
        conn.setlimit(sqlite3.SQLITE_LIMIT_COLUMN, 256)
        for item in config['inputs']:
            try:
                load(conn, item)
            except sqlite3.Error as error:
                raise Refused('Input table %s could not be loaded into SQLite: %s.' % (item['alias'], error)) from None
        conn.commit()
        # Only reading of declared tables and explicitly approved pure functions.
        tables = {i['alias'] for i in config['inputs']}
        denied = []
        def authorize(action, a, b, database, trigger):
            if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_RECURSIVE):
                return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_READ and (a in tables or a == ''):
                return sqlite3.SQLITE_OK
            if action == sqlite3.SQLITE_FUNCTION and (b or '').lower() in FUNCTIONS:
                return sqlite3.SQLITE_OK
            denied.append(action)
            return sqlite3.SQLITE_DENY
        conn.set_authorizer(authorize)
        # The budget's time limit breaks down the entire attempt; consultation for before, with reason.
        seconds = max(1, config['timeoutSeconds'] * 3 // 4)
        deadline = time.monotonic() + seconds
        conn.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
        def explain(error):
            """SQLite error in query -> reason for screen. You can come when preparing or reading lines."""
            if isinstance(error, sqlite3.ProgrammingError):
                return Refused('The query for table %s must be a single SELECT statement.' % table)
            # "not authorized" comes as DatabaseError (SQLITE_AUTH) or OperationalError, as the action denied.
            text = str(error)
            if text == 'interrupted':
                return Refused('The query for table %s ran longer than %d seconds and was stopped. Filter the input or simplify the query.' % (table, seconds))
            if text.startswith('not authorized to use function:'):
                used = text.split(':', 1)[1].strip()
                return Refused('The query for table %s uses function %s, which ETL pipeline SQL does not allow. Allowed functions: %s.' % (table, used, ', '.join(FUNCTIONS)))
            if denied:
                return Refused('The query for table %s may only read its input tables with SELECT.' % table)
            return Refused('The query for table %s failed: %s.' % (table, text))
        try:
            cursor = conn.execute(config['sql'])
        except sqlite3.Error as error:
            raise explain(error) from None
        columns = config['schema']['columns']
        names = [d[0] for d in cursor.description or []]
        declared = [c['name'] for c in columns]
        if names != declared:
            raise Refused('The query for table %s returns columns (%s), but the declared columns are (%s). Use the same names in the same order (AS renames a column).' % (table, ', '.join(names), ', '.join(declared)))

        def output():
            nonlocal written
            while True:
                try:
                    rows = cursor.fetchmany(1000)
                except sqlite3.Error as error:
                    raise explain(error) from None
                if not rows:
                    return
                written += len(rows)
                if written > MAX_ROWS:
                    raise Refused('The query for table %s returns more than %d rows.' % (table, MAX_ROWS))
                for row in rows:
                    yield [convert(value, column, table) for value, column in zip(row, columns)]
        try:
            write_parquet(config['dataset'], columns, output())
        except ValueError:
            # The file is mounted in memory before going to disk: refusal leaves no partial output.
            raise Refused('The result of table %s could not be written in the declared column types.' % table) from None
        return written
    finally:
        conn.close()


def main(parameters, secrets):
    try:
        return {'rowsWritten': execute(json.loads(CONFIG))}
    except Refused as error:
        return {'error': str(error)[:480]}
