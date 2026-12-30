"""Tests of the writer of Parquet (dcparquet.py), inside the image of the runtime, without

PyArrow. A minimum reader (Compact Thrift + data page v1 PLAIN) rereads what the writer recorded and gives the format structure: magic,
footer, schema, line group, scrolling and page sizes. That the file actually opens in an external reader is proved with PyArrow in
adapters/engines/iceberg-publisher/tests/test_sandbox_parquet.py (Job armazenamento.yml).
"""
import datetime
import decimal
import gzip
import os
import struct
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dcparquet  # noqa: E402

UTC = datetime.timezone.utc


def varint(buf, pos):
    shift = result = 0
    while True:
        byte = buf[pos]
        pos += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, pos
        shift += 7


def unzigzag(number):
    return (number >> 1) ^ -(number & 1)


def read_value(buf, pos, kind):
    if kind in (1, 2):
        return kind == 1, pos
    if kind in (4, 5, 6):
        raw, pos = varint(buf, pos)
        return unzigzag(raw), pos
    if kind == 8:
        size, pos = varint(buf, pos)
        return bytes(buf[pos:pos + size]), pos + size
    if kind == 9:
        head = buf[pos]
        pos += 1
        size, element = head >> 4, head & 0x0F
        if size == 15:
            size, pos = varint(buf, pos)
        items = []
        for _ in range(size):
            item, pos = read_value(buf, pos, element)
            items.append(item)
        return items, pos
    if kind == 12:
        return read_struct(buf, pos)
    raise AssertionError("tipo Thrift inesperado: %d" % kind)


def read_struct(buf, pos):
    fields, last = {}, 0
    while True:
        head = buf[pos]
        pos += 1
        if head == 0:
            return fields, pos
        kind, delta = head & 0x0F, head >> 4
        if delta == 0:
            raw, pos = varint(buf, pos)
            last = unzigzag(raw)
        else:
            last += delta
        fields[last], pos = read_value(buf, pos, kind)


def read_parquet(data):
    """(names of columns, rows) of a file written by dcparquet."""
    assert data[:4] == b"PAR1" and data[-4:] == b"PAR1"
    (size,) = struct.unpack("<I", data[-8:-4])
    meta, end = read_struct(data, len(data) - 8 - size)
    assert end == len(data) - 8, "o rodapé tem de ocupar exatamente o tamanho declarado"
    assert meta[1] == 1
    schema = meta[2]
    root, columns = schema[0], schema[1:]
    assert root[5] == len(columns)
    total = meta[3]
    out = [[] for _ in columns]
    for group in meta[4]:
        assert group[3] == total
        for index, chunk in enumerate(group[1]):
            info = chunk[3]
            element = columns[index]
            assert info[3] == [element[4]] and info[4] == 2 and info[5] == total
            page_at = info[9]
            assert chunk[2] == page_at
            at, plain = page_at, 0
            while len(out[index]) < total:
                header, body = read_struct(data, at)
                page = gzip.decompress(data[body:body + header[3]])
                assert header[1] == 0 and header[2] == len(page)
                out[index] += decode_page(element, page, header[5][1])
                plain += (body - at) + len(page)
                at = body + header[3]
            assert info[6] == plain and info[7] == at - page_at
    names = [element[4].decode() for element in columns]
    rows = [tuple(column[row] for column in out) for row in range(total)] if meta[4] else []
    return names, rows


def decode_page(element, page, count):
    physical, nullable = element[1], element[3] == 1
    defined = [True] * count
    pos = 0
    if nullable:
        (length,) = struct.unpack("<I", page[:4])
        levels, pos = page[4:4 + length], 4 + length
        defined, at = [], 0
        while len(defined) < count:
            run, at = varint(levels, at)
            assert run & 1 == 0, "só corridas RLE"
            defined += [levels[at] == 1] * (run >> 1)
            at += 1
        assert at == len(levels) and len(defined) == count
    values = []
    for flag in defined:
        if not flag:
            values.append(None)
        elif physical == 0:
            values.append(None)  # filled below
        elif physical == 1:
            (value,) = struct.unpack("<i", page[pos:pos + 4])
            pos += 4
            values.append(value)
        elif physical == 2:
            (value,) = struct.unpack("<q", page[pos:pos + 8])
            pos += 8
            values.append(value)
        elif physical == 6:
            (size,) = struct.unpack("<I", page[pos:pos + 4])
            values.append(bytes(page[pos + 4:pos + 4 + size]))
            pos += 4 + size
    if physical == 0:
        bits = page[pos:]
        flags = iter(bool(bits[i // 8] >> (i % 8) & 1) for i in range(sum(defined)))
        values = [next(flags) if flag else None for flag in defined]
        pos = len(page)
    assert pos == len(page), "a página tem de ser consumida por inteiro"
    converted = element.get(6)
    if converted == 0:
        values = [None if v is None else v.decode("utf-8") for v in values]
    elif converted == 6:
        values = [None if v is None else datetime.date(1970, 1, 1) + datetime.timedelta(days=v) for v in values]
    elif converted == 10:
        values = [None if v is None else datetime.datetime(1970, 1, 1, tzinfo=UTC) + datetime.timedelta(microseconds=v) for v in values]
    elif converted == 5:
        values = [None if v is None else decimal.Decimal(v).scaleb(-element[7]) for v in values]
    return values


COLUMNS = [
    {"name": "id", "type": "integer", "nullable": False},
    {"name": "nome", "type": "string", "nullable": True},
    {"name": "ativo", "type": "boolean", "nullable": True},
    {"name": "dia", "type": "date", "nullable": False},
    {"name": "quando", "type": "timestamp", "nullable": True, "timezone": "UTC"},
    {"name": "valor", "type": "decimal", "nullable": False, "precision": 18, "scale": 4},
    {"name": "blob", "type": "binary", "nullable": True},
]
ROWS = [
    (1, "ação", True, datetime.date(2026, 10, 22), datetime.datetime(2026, 10, 22, 12, 34, 56, 123456, tzinfo=UTC), decimal.Decimal("123456789.1234"), b"\x00\x01"),
    (-2, None, False, datetime.date(1969, 12, 31), None, decimal.Decimal("-0.0001"), None),
    (2 ** 63 - 1, "", None, datetime.date(1970, 1, 1), datetime.datetime(1970, 1, 1, tzinfo=UTC), decimal.Decimal("0.0000"), b""),
]


class Escritor(unittest.TestCase):
    def test_todos_os_tipos_voltam_iguais(self):
        names, rows = read_parquet(dcparquet.build(COLUMNS, ROWS))
        self.assertEqual(names, [column["name"] for column in COLUMNS])
        self.assertEqual(rows, ROWS)

    def test_muitas_linhas_e_corridas_de_nulos(self):
        columns = [{"name": "n", "type": "integer", "nullable": True}]
        rows = [(None if index % 7 < 3 else index,) for index in range(2 * dcparquet.PAGE_ROWS + 1)]
        # More than one page, and the lines can come from an iterator.
        self.assertEqual(read_parquet(dcparquet.build(columns, iter(rows)))[1], rows)

    def test_sem_linhas_e_um_arquivo_valido_sem_grupo(self):
        names, rows = read_parquet(dcparquet.build(COLUMNS, []))
        self.assertEqual((names, rows), ([column["name"] for column in COLUMNS], []))

    def test_coluna_obrigatoria_com_nulo_e_recusada(self):
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "a", "type": "integer", "nullable": False}], [(None,)])

    def test_tipos_errados_sao_recusados(self):
        casos = [
            ("integer", True), ("integer", 1.5), ("integer", 2 ** 63), ("string", 1), ("string", "\ud800"), ("boolean", 1),
            ("date", datetime.datetime(2026, 1, 1)), ("binary", "texto"),
        ]
        for tipo, valor in casos:
            with self.subTest(tipo=tipo, valor=repr(valor)), self.assertRaises(dcparquet.ParquetError):
                dcparquet.build([{"name": "a", "type": tipo, "nullable": False}], [(valor,)])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "t", "type": "timestamp", "nullable": False, "timezone": "UTC"}], [(datetime.datetime(2026, 1, 1),)])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "d", "type": "decimal", "nullable": False, "precision": 10, "scale": 2}], [(decimal.Decimal("1.234"),)])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "d", "type": "decimal", "nullable": False, "precision": 10, "scale": 2}], [(decimal.Decimal("NaN"),)])

    def test_decimal_precision_boundaries(self):
        columns = [{"name": "amount", "type": "decimal", "nullable": False, "precision": 5, "scale": 2}]
        rows = [(decimal.Decimal(value),) for value in ("999.99", "-999.99", "0", "1.2300")]
        self.assertEqual(read_parquet(dcparquet.build(columns, rows))[1], rows)
        for value in ("1000.00", "-1000.00"):
            with self.subTest(value=value), self.assertRaises(dcparquet.ParquetError):
                dcparquet.build(columns, [(decimal.Decimal(value),)])

    def test_decimal_encoding_is_independent_of_caller_context(self):
        columns = [{"name": "amount", "type": "decimal", "nullable": False, "precision": 5, "scale": 2}]
        rows = [(decimal.Decimal("123.45"),)]
        with decimal.localcontext() as context:
            context.prec = 3
            data = dcparquet.build(columns, rows)
            with self.assertRaises(dcparquet.ParquetError):
                dcparquet.build(columns, [(decimal.Decimal("123.451"),)])
        self.assertEqual(read_parquet(data)[1], rows)

    def test_colunas_fora_da_certificacao_sao_recusadas(self):
        invalidas = [
            {"name": "g", "type": "geometry", "nullable": False, "crs": "EPSG:4326"},
            {"name": "t", "type": "timestamp", "nullable": False, "timezone": "America/Sao_Paulo"},
            {"name": "d", "type": "decimal", "nullable": False, "precision": 19, "scale": 2},
        ]
        for coluna in invalidas:
            with self.subTest(coluna=coluna["name"]), self.assertRaises(dcparquet.ParquetError):
                dcparquet.build([coluna], [])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "a", "type": "integer", "nullable": False}, {"name": "a", "type": "integer", "nullable": False}], [])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([], [])
        with self.assertRaises(dcparquet.ParquetError):
            dcparquet.build([{"name": "a", "type": "integer", "nullable": False}], [(1, 2)])

    def test_escrita_exclusiva_nao_sobrescreve(self):
        import tempfile
        with tempfile.TemporaryDirectory() as pasta:
            caminho = os.path.join(pasta, "x.parquet")
            tamanho = dcparquet.write(caminho, COLUMNS[:1], [(1,)])
            self.assertEqual(os.path.getsize(caminho), tamanho)
            with self.assertRaises(FileExistsError):
                dcparquet.write(caminho, COLUMNS[:1], [(2,)])


if __name__ == "__main__":
    unittest.main()
