"""Minimum Parquet writer for the worker (DAT-36): only standard library without PyArrow.

The runtime image is pure Python of the F0 matrix (without PyArrow), and sandbox has no network or `pip`: the user function needs a way to
write a table in Parquet in tmpfs. This file writes the subset that Datacube certifies and that any Parquet reader opens: - a file,

  at most one group of rows, a data page (v1) per column for each PAGE_ROWS lines, PLAIN encoding, with GZIP. The lines are encoded page by page:
    they can come from an iterator, and the memory is from the compressed file, not from the table (DAT-336); - flat columns
  (without nesting), mandatory or unenabled (levels of definition in RLE); - types of LogicalSchema:
  string, integer (INT64), double (DOUBLE IEEE 754 64-bit; NaN and Infinity pass as they are), decimal (INT64 with precision up
    to 18), boolean, date (INT32), timestamp in UTC (INT64, microseconds) and binary. `geometry` and timestamp in another spindle are refused, as in the Iceberg adapter.

Nothing here is reliable as data entry: what comes out of this file is rechecked by the recipient (the Iceberg adapter reads the file
with PyArrow and compares types, names and mandatory with the logical schema declared by the definition).
"""
import base64
import datetime
import decimal
import itertools
import struct
import zlib

MAGIC = b"PAR1"
MAX_COLUMNS = 256
# Lines per data page and level of zlib (1: the fastest; the gain of high levels does not pay the CPU of run).
PAGE_ROWS = 10_000
GZIP_LEVEL = 1

# Physical types, converted types and format encodings (parquet.thrift).
BOOLEAN, INT32, INT64, DOUBLE, BYTE_ARRAY = 0, 1, 2, 5, 6
CONVERTED_UTF8, CONVERTED_DECIMAL, CONVERTED_DATE, CONVERTED_TIMESTAMP_MICROS = 0, 5, 6, 10
ENC_PLAIN, ENC_RLE = 0, 3
REQUIRED, OPTIONAL = 0, 1
CODEC_GZIP = 2

# Types of the compact Thrift.
T_I32, T_I64, T_BINARY, T_LIST, T_STRUCT = 5, 6, 8, 9, 12

EPOCH = datetime.date(1970, 1, 1)
EPOCH_UTC = datetime.datetime(1970, 1, 1, tzinfo=datetime.timezone.utc)
MAX_INT64 = (1 << 63) - 1
MIN_INT64 = -(1 << 63)


class ParquetError(ValueError):
    """Value or column that the writer does not accept."""


def _varint(number):
    out = bytearray()
    while True:
        byte = number & 0x7F
        number >>= 7
        if number:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _zigzag(number):
    return _varint((number << 1) ^ (number >> 63))


class _Struct:
    """Compact Thrift structure: fields in ascending order of id, completed by a zero byte."""

    def __init__(self):
        self.buf = bytearray()
        self.last = 0

    def _header(self, field_id, kind):
        delta = field_id - self.last
        if delta <= 0:
            raise ValueError("fields out of order")
        if delta <= 15:
            self.buf.append((delta << 4) | kind)
        else:
            self.buf.append(kind)
            self.buf += _zigzag(field_id)
        self.last = field_id

    def i32(self, field_id, value):
        self._header(field_id, T_I32)
        self.buf += _zigzag(value)
        return self

    def i64(self, field_id, value):
        self._header(field_id, T_I64)
        self.buf += _zigzag(value)
        return self

    def text(self, field_id, value):
        raw = value.encode("utf-8")
        self._header(field_id, T_BINARY)
        self.buf += _varint(len(raw)) + raw
        return self

    def struct(self, field_id, inner):
        self._header(field_id, T_STRUCT)
        self.buf += inner.done()
        return self

    def _list_header(self, field_id, kind, size):
        self._header(field_id, T_LIST)
        if size < 15:
            self.buf.append((size << 4) | kind)
        else:
            self.buf.append(0xF0 | kind)
            self.buf += _varint(size)

    def list_i32(self, field_id, values):
        self._list_header(field_id, T_I32, len(values))
        for value in values:
            self.buf += _zigzag(value)
        return self

    def list_text(self, field_id, values):
        self._list_header(field_id, T_BINARY, len(values))
        for value in values:
            raw = value.encode("utf-8")
            self.buf += _varint(len(raw)) + raw
        return self

    def list_struct(self, field_id, items):
        self._list_header(field_id, T_STRUCT, len(items))
        for item in items:
            self.buf += item.done()
        return self

    def done(self):
        return bytes(self.buf) + b"\x00"


def _rle_levels(defined):
    """Levels of definition (width of 1 bit) as RLE races: `(tamanho << 1)` and the value in a byte."""
    out = bytearray()
    index = 0
    while index < len(defined):
        end = index
        while end < len(defined) and defined[end] == defined[index]:
            end += 1
        out += _varint((end - index) << 1) + bytes([1 if defined[index] else 0])
        index = end
    return bytes(out)


def _column_kind(column):
    """(physical type, converted type, precision, scale) of a logical schema column, or ParquetError."""
    kind = column["type"]
    if kind == "string":
        return BYTE_ARRAY, CONVERTED_UTF8, None, None
    if kind == "integer":
        return INT64, None, None, None
    if kind == "double":
        return DOUBLE, None, None, None
    if kind == "boolean":
        return BOOLEAN, None, None, None
    if kind == "date":
        return INT32, CONVERTED_DATE, None, None
    if kind == "binary":
        return BYTE_ARRAY, None, None, None
    if kind == "timestamp":
        if column.get("timezone") != "UTC":
            raise ParquetError("timestamp só em UTC: %s" % column["name"])
        return INT64, CONVERTED_TIMESTAMP_MICROS, None, None
    if kind == "decimal":
        precision, scale = column.get("precision"), column.get("scale")
        if not isinstance(precision, int) or not isinstance(scale, int) or not 1 <= precision <= 18 or not 0 <= scale <= precision:
            raise ParquetError("decimal com precisão de 1 a 18: %s" % column["name"])
        return INT64, CONVERTED_DECIMAL, precision, scale
    raise ParquetError("tipo não certificado: %s" % kind)


def _int64(value, name):
    if isinstance(value, bool) or not isinstance(value, int) or not MIN_INT64 <= value <= MAX_INT64:
        raise ParquetError("inteiro de 64 bits esperado na coluna %s" % name)
    return struct.pack("<q", value)


def _encode(column, physical, scale, values):
    """PLAIN values (only non-zeros, already filtered)."""
    name, kind = column["name"], column["type"]
    out = bytearray()
    if physical == BOOLEAN:
        bits = bytearray((len(values) + 7) // 8)
        for index, value in enumerate(values):
            if not isinstance(value, bool):
                raise ParquetError("booleano esperado na coluna %s" % name)
            if value:
                bits[index // 8] |= 1 << (index % 8)
        return bytes(bits)
    for value in values:
        if kind == "string":
            if not isinstance(value, str):
                raise ParquetError("texto esperado na coluna %s" % name)
            try:
                raw = value.encode("utf-8")
            except UnicodeEncodeError:
                raise ParquetError("texto fora do UTF-8 na coluna %s" % name) from None
            out += struct.pack("<I", len(raw)) + raw
        elif kind == "binary":
            if not isinstance(value, (bytes, bytearray)):
                raise ParquetError("bytes esperado na coluna %s" % name)
            out += struct.pack("<I", len(value)) + bytes(value)
        elif kind == "integer":
            out += _int64(value, name)
        elif kind == "double":
            if isinstance(value, bool) or not isinstance(value, (float, int)):
                raise ParquetError("número de ponto flutuante esperado na coluna %s" % name)
            try:
                out += struct.pack("<d", float(value))
            except OverflowError:
                raise ParquetError("número fora do alcance de 64 bits na coluna %s" % name) from None
        elif kind == "date":
            if isinstance(value, datetime.datetime) or not isinstance(value, datetime.date):
                raise ParquetError("data esperada na coluna %s" % name)
            out += struct.pack("<i", (value - EPOCH).days)
        elif kind == "timestamp":
            if not isinstance(value, datetime.datetime) or value.tzinfo is None:
                raise ParquetError("instante com fuso esperado na coluna %s" % name)
            delta = value - EPOCH_UTC
            out += _int64((delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds, name)
        elif kind == "decimal":
            if not isinstance(value, decimal.Decimal) or not value.is_finite():
                raise ParquetError("decimal esperado na coluna %s" % name)
            # Quantize with the declared precision, not the caller's decimal context.
            # A valid INT64 alone is not sufficient for a Parquet DECIMAL column.
            context = decimal.Context(prec=column["precision"], traps=[decimal.InvalidOperation])
            try:
                fixed = value.quantize(decimal.Decimal((0, (1,), -scale)), context=context)
            except decimal.InvalidOperation:
                raise ParquetError("decimal exceeds declared precision in column %s" % name) from None
            if fixed != value:
                raise ParquetError("decimal com mais casas que a escala na coluna %s" % name)
            out += _int64(int(fixed.scaleb(scale, context=context)), name)
        else:
            raise ParquetError("tipo não certificado: %s" % kind)
    return bytes(out)


def _gzip(data):
    """GZIP without date in the header: the same content always gives the same bytes."""
    packer = zlib.compressobj(GZIP_LEVEL, zlib.DEFLATED, 31)
    return packer.compress(data) + packer.flush()


def build(columns, rows):
    """Bytes of a Parquet file with `columns` (LogicalColumn list) and `rows` (itemable of lines, each a sequence of Python values)."""
    if not isinstance(columns, (list, tuple)) or not 1 <= len(columns) <= MAX_COLUMNS:
        raise ParquetError("de 1 a %d colunas" % MAX_COLUMNS)
    names = [column["name"] for column in columns]
    if len(set(names)) != len(names):
        raise ParquetError("nomes de coluna repetidos")
    kinds = [_column_kind(column) for column in columns]
    schema = [_Struct().text(4, "schema").i32(5, len(columns))]
    for column, (physical, converted, precision, scale) in zip(columns, kinds):
        element = _Struct().i32(1, physical).i32(3, OPTIONAL if column["nullable"] else REQUIRED).text(4, column["name"])
        if converted is not None:
            element.i32(6, converted)
        if precision is not None:
            element.i32(7, scale).i32(8, precision)
        schema.append(element)

    pages = [bytearray() for _ in columns]
    plain_sizes = [0] * len(columns)
    total = 0
    source = iter(rows)
    while batch := list(itertools.islice(source, PAGE_ROWS)):
        for row in batch:
            if len(row) != len(columns):
                raise ParquetError("linha com %d valores para %d colunas" % (len(row), len(columns)))
        total += len(batch)
        for index, column in enumerate(columns):
            physical, _, _, scale = kinds[index]
            cells = [row[index] for row in batch]
            defined = [cell is not None for cell in cells]
            page = b""
            if column["nullable"]:
                levels = _rle_levels(defined)
                page = struct.pack("<I", len(levels)) + levels
            elif not all(defined):
                raise ParquetError("valor nulo em coluna obrigatória: %s" % column["name"])
            page += _encode(column, physical, scale, [cell for cell in cells if cell is not None])
            packed = _gzip(page)
            header = (
                _Struct().i32(1, 0).i32(2, len(page)).i32(3, len(packed))
                .struct(5, _Struct().i32(1, len(batch)).i32(2, ENC_PLAIN).i32(3, ENC_RLE).i32(4, ENC_RLE))
                .done()
            )
            pages[index] += header + packed
            plain_sizes[index] += len(header) + len(page)

    body = bytearray(MAGIC)
    chunks = []
    if total:
        for index, column in enumerate(columns):
            offset = len(body)
            meta = (
                _Struct().i32(1, kinds[index][0]).list_i32(2, [ENC_PLAIN, ENC_RLE]).list_text(3, [column["name"]]).i32(4, CODEC_GZIP)
                .i64(5, total).i64(6, plain_sizes[index]).i64(7, len(pages[index])).i64(9, offset)
            )
            chunks.append(_Struct().i64(2, offset).struct(3, meta))
            body += pages[index]
            pages[index] = None

    row_groups = []
    if total:
        row_groups.append(_Struct().list_struct(1, chunks).i64(2, sum(plain_sizes)).i64(3, total))
    footer = _Struct().i32(1, 1).list_struct(2, schema).i64(3, total).list_struct(4, row_groups).text(6, "datacube-worker").done()
    return bytes(body) + footer + struct.pack("<I", len(footer)) + MAGIC


def write(path, columns, rows):
    """Write the file to `path` (exclusive mode: do not overwrite) and return the size."""
    data = build(columns, rows)
    with open(path, "xb") as handle:
        handle.write(data)
    return len(data)


def python_value(cell):
    """TypedValue of the contract v1 -> Python value (the same conversion from the worker)."""
    kind = cell["type"]
    if kind == "string":
        return cell["value"]
    if kind == "integer":
        return int(cell["value"])
    if kind == "decimal":
        return decimal.Decimal(cell["value"])
    if kind == "double":
        return float(cell["value"])
    if kind == "boolean":
        return bool(cell["value"])
    if kind == "timestamp":
        return datetime.datetime.fromisoformat(cell["value"])
    if kind == "date":
        return datetime.date.fromisoformat(cell["value"])
    if kind == "binary":
        return base64.b64decode(cell["value"], validate=True)
    if kind == "geometry":
        return cell["value"]
    if kind == "null":
        return None
    raise ValueError("unknown type")
