"""Standardization of a Parquet ENVIADO by one person (`rows`, DAT-38): the file turns compact lines that the Sandbox intake function can read.

The sandbox is pure Python (without PyArrow), so the one that opens Parquet is this adapter, in the dispatcher and outside the sandbox, with the same care as
`stage`: the footer is checked (lines, columns, groups of lines and bytes decompressed) before reading a page, the reading is in lots with the count
accompanied, and the process has memory limit (RLIMIT_DATA, __main__). Output (NDJSON, one line

at a time): 1st line {"columns":
  [{"name", "type", "nullable", "precision"?, "scale"?}}} types of the Datacube logical schema too a JSON array
  per record, values in the order of columns: integer, decimal, date and instant as TEXTO (without losing accuracy), boolean as boolean, binary
            at base64, empty as null. Instant without spindle is treated as UTC. Types
outside the certificates (list, structure, floating point, time of day...) refuse the file (SchemaMismatch): nothing is converted into silence.
"""
import base64
import io
import json
from datetime import timezone

import pyarrow as pa
import pyarrow.parquet as pq

from .schema import MAX_COLUMNS, OutputTooLarge, SchemaMismatch, UnsupportedType, _check_footer

# Lines converted at a time: Python memory per batch is limited even if the Arrow batch is large.
CHUNK_ROWS = 2048


def logical_column(field):
    """Arrow field -> logical schema column, or UnsupportedType."""
    kind = field.type
    column = {'name': field.name, 'nullable': bool(field.nullable)}
    if pa.types.is_string(kind) or pa.types.is_large_string(kind):
        column['type'] = 'string'
    elif pa.types.is_integer(kind):
        column['type'] = 'integer'
    elif pa.types.is_decimal(kind):
        column.update({'type': 'decimal', 'precision': kind.precision, 'scale': kind.scale})
    elif pa.types.is_boolean(kind):
        column['type'] = 'boolean'
    elif pa.types.is_date32(kind) or pa.types.is_date64(kind):
        column['type'] = 'date'
    elif pa.types.is_timestamp(kind):
        column['type'] = 'timestamp'
    elif pa.types.is_binary(kind) or pa.types.is_large_binary(kind) or pa.types.is_fixed_size_binary(kind):
        column['type'] = 'binary'
    else:
        raise UnsupportedType('tipo não certificado: %s' % kind)
    return column


def compact(column, value):
    """Python value of a cell -> compact JSON value."""
    if value is None:
        return None
    kind = column['type']
    if kind in ('string', 'boolean'):
        return value
    if kind == 'integer':
        return str(value)
    if kind == 'decimal':
        return format(value, 'f')
    if kind == 'date':
        return value.date().isoformat() if hasattr(value, 'date') and callable(value.date) else value.isoformat()
    if kind == 'timestamp':
        aware = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
        return aware.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
    if kind == 'binary':
        return base64.b64encode(bytes(value)).decode('ascii')
    raise UnsupportedType('tipo não certificado: %s' % kind)


def iter_rows(request):
    """Parquet lines in `request['parquet']` (base64) as NDJSON (bytes, one line at a time), stopping at OutputTooLarge on `maxRows` and `maxBytes` limits."""
    max_rows = request.get('maxRows')
    max_bytes = request.get('maxBytes')
    try:
        data = base64.b64decode(request['parquet'], validate=True)
        parquet = pq.ParquetFile(io.BytesIO(data))
        footer = parquet.metadata
        schema = parquet.schema_arrow
    except Exception as error:  # noqa: BLE001 - reject unreadable or malformed files
        raise SchemaMismatch('arquivo Parquet ilegível') from error
    _check_footer(footer)
    if len(schema) > MAX_COLUMNS:
        raise OutputTooLarge('colunas acima do teto')
    try:
        columns = [logical_column(field) for field in schema]
    except UnsupportedType as error:
        raise SchemaMismatch('tipo não suportado') from error
    header = (json.dumps({'columns': columns}, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    yield header
    rows, size = 0, len(header)
    try:
        for batch in parquet.iter_batches(batch_size=CHUNK_ROWS):
            series = [batch.column(index).to_pylist() for index in range(batch.num_columns)]
            for position in range(batch.num_rows):
                line = (json.dumps([compact(column, series[index][position]) for index, column in enumerate(columns)], ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
                rows += 1
                size += len(line)
                if (max_rows is not None and rows > max_rows) or (max_bytes is not None and size > max_bytes):
                    raise OutputTooLarge('o arquivo passou dos tetos da leitura')
                yield line
    except (OutputTooLarge, MemoryError):
        raise
    except Exception as error:  # noqa: BLE001 - a corrupt page makes the Parquet file unreadable
        raise SchemaMismatch('arquivo Parquet ilegível') from error
