"""Datacube logic schema (LogicalSchema) <-> Iceberg and Arrow, and typed lines (TypedValue) <-> Arrow.

Only the types that F1 certifies: string, integer (64 bits), double (64 bits), decimal(p, s), boolean, date, timestamp in UTC and binary. geometry
and timestamp in another spindle are refused (uncertified capacity), never converted into silence.
"""
import base64
import io
import json
from datetime import date, datetime, timezone
from decimal import Decimal
from math import isfinite

import pyarrow as pa
import pyarrow.parquet as pq
from pyiceberg.schema import Schema
from pyiceberg.types import BinaryType, BooleanType, DateType, DecimalType, DoubleType, LongType, NestedField, StringType, TimestamptzType


class UnsupportedType(ValueError):
    """Logical type outside of what the adapter certifies."""


# Check the Parquet footer before reading any pages from sandbox output. A 1 MiB zstd file can declare GiB of uncompressed data.
MAX_ROWS = 500_000
MAX_COLUMNS = 256
MAX_ROW_GROUPS = 1024
MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
# Lines received gradually (stage-lines): how many are converted at a time and how much fits into one data file before starting another.
LINES_BATCH = 2_000
LINES_FILE_ROWS = 100_000
LINES_FILE_BYTES = 32 * 1024 * 1024


class OutputTooLarge(Exception):
    """The output (or read input) passes from the limits of rows, columns or bytes decompressed: refused before occupying the memory of the adapter."""


class SchemaMismatch(Exception):
    """The Parquet file delivered does not match with the declared logical schema (name, order, type or mandatory of columns), or is not readable."""


def _iceberg_type(column):
    kind = column['type']
    if kind == 'string':
        return StringType()
    if kind == 'integer':
        return LongType()
    if kind == 'double':
        return DoubleType()
    if kind == 'decimal':
        return DecimalType(column['precision'], column['scale'])
    if kind == 'boolean':
        return BooleanType()
    if kind == 'date':
        return DateType()
    if kind == 'timestamp':
        if column.get('timezone') != 'UTC':
            raise UnsupportedType('timestamp só em UTC: %s' % column['name'])
        return TimestamptzType()
    if kind == 'binary':
        return BinaryType()
    raise UnsupportedType('tipo não certificado: %s' % kind)


def _arrow_type(column):
    kind = column['type']
    if kind == 'string':
        return pa.string()
    if kind == 'integer':
        return pa.int64()
    if kind == 'double':
        return pa.float64()
    if kind == 'decimal':
        return pa.decimal128(column['precision'], column['scale'])
    if kind == 'boolean':
        return pa.bool_()
    if kind == 'date':
        return pa.date32()
    if kind == 'timestamp':
        return pa.timestamp('us', tz='UTC')
    if kind == 'binary':
        return pa.binary()
    raise UnsupportedType('tipo não certificado: %s' % kind)


def iceberg_schema(logical):
    """Schema Iceberg with sequential ids from 1, in the order of columns."""
    return Schema(*[NestedField(index + 1, column['name'], _iceberg_type(column), required=not column['nullable']) for index, column in enumerate(logical['columns'])])


def arrow_schema(logical):
    return pa.schema([pa.field(column['name'], _arrow_type(column), nullable=column['nullable']) for column in logical['columns']])


def _cell_to_python(column, cell):
    kind = cell['type']
    if kind == 'null':
        if not column['nullable']:
            raise ValueError('valor nulo em coluna obrigatória: %s' % column['name'])
        return None
    if kind != column['type']:
        raise ValueError('célula %s em coluna %s do tipo %s' % (kind, column['name'], column['type']))
    value = cell['value']
    if kind == 'string':
        return value
    if kind == 'integer':
        return int(value)
    if kind == 'double':
        return float(value)
    if kind == 'decimal':
        return Decimal(value)
    if kind == 'boolean':
        return bool(value)
    if kind == 'date':
        return date.fromisoformat(value)
    if kind == 'timestamp':
        return datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)
    if kind == 'binary':
        return base64.b64decode(value, validate=True)
    raise UnsupportedType('tipo não certificado: %s' % kind)


def typed_rows_to_arrow(logical, rows):
    """Typed lines (TypedValue lists in the order of columns) -> Arrow table with logical schema."""
    columns = logical['columns']
    arrays = []
    for index, column in enumerate(columns):
        values = []
        for row in rows:
            if len(row) != len(columns):
                raise ValueError('linha com %d células para %d colunas' % (len(row), len(columns)))
            values.append(_cell_to_python(column, row[index]))
        arrays.append(pa.array(values, type=_arrow_type(column)))
    return pa.Table.from_arrays(arrays, schema=arrow_schema(logical))


def typed_lines_to_arrow(logical, lines):
    """A line typed in JSON per line, ending in `{"rows": n}` -> Arrow tables of limited size, one per data file (DAT-345). The end count

    is mandatory and checked: the person who writes can stop in the middle, and half of the lines cannot turn into a snapshot.
    """
    schema = arrow_schema(logical)
    pending, batches, held, size, total = [], [], 0, 0, 0

    def convert():
        batches.extend(typed_rows_to_arrow(logical, pending).to_batches())
        pending.clear()
        return batches[-1].nbytes if batches else 0

    for line in lines:
        row = json.loads(line)
        if isinstance(row, dict):
            if row.get('rows') != total or lines.readline():
                raise ValueError('the count of the lines does not check')
            if pending:
                convert()
            if batches:
                yield pa.Table.from_batches(batches, schema=schema)
            return
        total += 1
        if total > MAX_ROWS:
            raise OutputTooLarge('linhas acima do teto')
        pending.append(row)
        held += 1
        if len(pending) == LINES_BATCH:
            size += convert()
            if held >= LINES_FILE_ROWS or size >= LINES_FILE_BYTES:
                yield pa.Table.from_batches(batches, schema=schema)
                batches.clear()
                held = size = 0
    raise ValueError('the lines ended before counting')


def _check_footer(footer):
    """Limits declared in the footer (lines, columns, groups of lines and bytes decompressed), checked without reading a page."""
    if footer.num_rows > MAX_ROWS or footer.num_columns > MAX_COLUMNS or footer.num_row_groups > MAX_ROW_GROUPS:
        raise OutputTooLarge('linhas, colunas ou grupos de linhas acima do teto')
    if sum(footer.row_group(index).total_byte_size for index in range(footer.num_row_groups)) > MAX_UNCOMPRESSED_BYTES:
        raise OutputTooLarge('bytes descomprimidos acima do teto')


def parquet_to_arrow(logical, data):
    """Bytes from a Parquet file (the output that the sandbox delivered) -> Arrow table with EXATAMENTE the declared logical

    schema. The file comes from user code: nothing in it is trusted. In order: (1) the footer is read and the limits of rows, columns, groups of lines and
    bytes decompressed are checked without reading data (above them, OutputTooLarge); (2) columns, order, types and obligation must be those of the declared
    schema, if not SchemaMismatch; (3) the data is read in batches with the count of lines and bytes accompanied, because the footer can lie (the memory limit of
    the process, in __main__, is the last barrier).
    """
    try:
        parquet = pq.ParquetFile(io.BytesIO(data))
        footer = parquet.metadata
        declared = parquet.schema_arrow
    except Exception as error:  # noqa: BLE001 - reject the schema if the file is unreadable or malformed
        raise SchemaMismatch('arquivo Parquet ilegível') from error
    _check_footer(footer)
    expected = arrow_schema(logical)
    if declared.names != expected.names:
        raise SchemaMismatch('colunas diferentes das declaradas')
    for have, want in zip(declared, expected):
        if have.type != want.type or have.nullable != want.nullable:
            raise SchemaMismatch('coluna %s diferente da declarada' % want.name)
    batches, rows, size = [], 0, 0
    try:
        for batch in parquet.iter_batches(batch_size=16_384):
            rows += batch.num_rows
            size += batch.nbytes
            if rows > MAX_ROWS or size > MAX_UNCOMPRESSED_BYTES:
                raise OutputTooLarge('o conteúdo passou dos tetos')
            batches.append(batch)
    except OutputTooLarge:
        raise
    except MemoryError:
        raise
    except Exception as error:  # noqa: BLE001 - a corrupt page makes the Parquet file unreadable
        raise SchemaMismatch('arquivo Parquet ilegível') from error
    return pa.Table.from_batches(batches, schema=declared).cast(expected)


def _python_to_cell(column, value):
    if value is None:
        return {'type': 'null', 'value': None}
    kind = column['type']
    if kind == 'string':
        return {'type': 'string', 'value': value}
    if kind == 'integer':
        return {'type': 'integer', 'value': str(value)}
    if kind == 'double':
        # The contract (TypedValue double) has neither NaN nor Infinity: they have seen null; the Parquet and Iceberg keep the value as it is.
        return {'type': 'double', 'value': repr(float(value))} if isfinite(value) else {'type': 'null', 'value': None}
    if kind == 'decimal':
        return {'type': 'decimal', 'value': format(value, 'f')}
    if kind == 'boolean':
        return {'type': 'boolean', 'value': bool(value)}
    if kind == 'date':
        return {'type': 'date', 'value': value.isoformat()}
    if kind == 'timestamp':
        return {'type': 'timestamp', 'value': value.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'), 'timezone': 'UTC'}
    if kind == 'binary':
        return {'type': 'binary', 'encoding': 'base64', 'value': base64.b64encode(value).decode('ascii')}
    raise UnsupportedType('tipo não certificado: %s' % kind)


def arrow_to_typed_rows(logical, table):
    """Arrow Table -> typed lines, only with the columns of logical schema and in its order.

    Logical schema column that the physical table has not yet come out null (allowed only if unencumbered).
    """
    columns = logical['columns']
    names = set(table.column_names)
    series = []
    for column in columns:
        if column['name'] in names:
            series.append(table.column(column['name']).to_pylist())
        elif column['nullable']:
            series.append([None] * table.num_rows)
        else:
            raise ValueError('coluna obrigatória ausente na tabela: %s' % column['name'])
    return [[_python_to_cell(column, series[index][row]) for index, column in enumerate(columns)] for row in range(table.num_rows)]
