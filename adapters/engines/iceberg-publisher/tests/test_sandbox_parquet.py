"""The Parquet that the sandbox worker writes (workers/python/dcparquet.py, only default library) opens in PyArrow and turns the logical schema right. It is

the proof of interoperability of the minimum writer of the worker: the reader here is PyArrow 21 of the lock of the F0, the same as the `stage` uses to read the
output delivered by the sandbox. The minimal reader that runs within the image of the runtime (workers/python/test_parquet.py) proves the structure; this proves
that a real reader agrees.
"""
import datetime
import decimal
import io
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'workers' / 'python'))
import dcparquet  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from datacube_iceberg import __main__ as cli  # noqa: E402
from datacube_iceberg import schema as schema_module  # noqa: E402
from datacube_iceberg.schema import OutputTooLarge, SchemaMismatch, arrow_schema, parquet_to_arrow  # noqa: E402

UTC = datetime.timezone.utc
COLUMNS = [
    {'name': 'id', 'type': 'integer', 'nullable': False},
    {'name': 'nome', 'type': 'string', 'nullable': True},
    {'name': 'ativo', 'type': 'boolean', 'nullable': True},
    {'name': 'dia', 'type': 'date', 'nullable': False},
    {'name': 'quando', 'type': 'timestamp', 'nullable': True, 'timezone': 'UTC'},
    {'name': 'valor', 'type': 'decimal', 'nullable': False, 'precision': 18, 'scale': 4},
    {'name': 'blob', 'type': 'binary', 'nullable': True},
]
ROWS = [
    (1, 'ação', True, datetime.date(2026, 10, 22), datetime.datetime(2026, 10, 22, 12, 34, 56, 123456, tzinfo=UTC), decimal.Decimal('123456789.1234'), b'\x00\x01'),
    (-2, None, False, datetime.date(1969, 12, 31), None, decimal.Decimal('-0.0001'), None),
    (2 ** 63 - 1, '', None, datetime.date(1970, 1, 1), datetime.datetime(1970, 1, 1, tzinfo=UTC), decimal.Decimal('0.0000'), b''),
]
SCHEMA = {'schemaVersion': 'v1', 'columns': COLUMNS}


class SandboxParquet(unittest.TestCase):
    def test_todos_os_tipos_abrem_no_pyarrow_com_os_tipos_do_schema_logico(self):
        data = dcparquet.build(COLUMNS, ROWS)
        table = pq.read_table(io.BytesIO(data))
        self.assertEqual(table.schema, arrow_schema(SCHEMA))
        self.assertEqual(table.num_rows, 3)
        self.assertEqual([tuple(row.values()) for row in table.to_pylist()], ROWS)

    def test_parquet_to_arrow_devolve_a_tabela_com_o_schema_declarado(self):
        table = parquet_to_arrow(SCHEMA, dcparquet.build(COLUMNS, ROWS))
        self.assertEqual(table.schema, arrow_schema(SCHEMA))
        self.assertEqual(table.num_rows, 3)

    def test_double_abre_no_pyarrow_como_float64_com_nan_infinito_e_zero_negativo(self):
        columns = [{'name': 'x', 'type': 'double', 'nullable': True}]
        values = [1.5, -0.0, float('inf'), float('-inf'), float('nan'), 5e-324, 1.7976931348623157e308, 3, None]
        data = dcparquet.build(columns, [(v,) for v in values])
        table = pq.read_table(io.BytesIO(data))
        self.assertEqual(table.schema, arrow_schema({'schemaVersion': 'v1', 'columns': columns}))
        self.assertEqual(table.schema.field('x').type, pa.float64())
        got = table.column('x').to_pylist()
        self.assertEqual(got[:4], [1.5, -0.0, float('inf'), float('-inf')])
        self.assertTrue(got[4] != got[4])
        self.assertEqual((got[5], got[6], got[7], got[8]), (5e-324, 1.7976931348623157e308, 3.0, None))
        import math
        self.assertEqual(math.copysign(1, got[1]), -1.0)
        self.assertEqual(parquet_to_arrow({'schemaVersion': 'v1', 'columns': columns}, data).num_rows, 9)

    def test_double_recusa_texto_e_booleano(self):
        columns = [{'name': 'x', 'type': 'double', 'nullable': True}]
        for bad in ('1.5', True):
            with self.subTest(bad=bad), self.assertRaises(dcparquet.ParquetError):
                dcparquet.build(columns, [(bad,)])

    def test_arquivo_sem_linhas_e_valido(self):
        table = pq.read_table(io.BytesIO(dcparquet.build(COLUMNS, [])))
        self.assertEqual((table.num_rows, table.schema), (0, arrow_schema(SCHEMA)))
        self.assertEqual(parquet_to_arrow(SCHEMA, dcparquet.build(COLUMNS, [])).num_rows, 0)

    def test_muitas_linhas_com_nulos_alternados(self):
        columns = [{'name': 'n', 'type': 'integer', 'nullable': True}, {'name': 's', 'type': 'string', 'nullable': False}]
        rows = [(None if index % 7 < 3 else index, 'x' * (index % 5)) for index in range(5000)]
        table = pq.read_table(io.BytesIO(dcparquet.build(columns, rows)))
        self.assertEqual([tuple(row.values()) for row in table.to_pylist()], rows)

    def test_schema_diferente_do_declarado_e_recusado(self):
        data = dcparquet.build(COLUMNS, ROWS)
        trocas = {
            'nome da coluna': [{**COLUMNS[0], 'name': 'outro'}] + COLUMNS[1:],
            'tipo': [{**COLUMNS[0], 'type': 'string'}] + COLUMNS[1:],
            'obrigatoriedade': [{**COLUMNS[0], 'nullable': True}] + COLUMNS[1:],
            'ordem': [COLUMNS[1], COLUMNS[0]] + COLUMNS[2:],
            'coluna a menos': COLUMNS[:-1],
            'coluna a mais': COLUMNS + [{'name': 'extra', 'type': 'integer', 'nullable': True}],
            'escala do decimal': COLUMNS[:5] + [{**COLUMNS[5], 'scale': 2}] + COLUMNS[6:],
        }
        for nome, declaradas in trocas.items():
            with self.subTest(nome), self.assertRaises(SchemaMismatch):
                parquet_to_arrow({'schemaVersion': 'v1', 'columns': declaradas}, data)

    def test_arquivo_que_nao_e_parquet_e_recusado(self):
        for lixo in (b'', b'PAR1', b'nao e parquet nenhum', dcparquet.build(COLUMNS, ROWS)[:-6]):
            with self.subTest(tamanho=len(lixo)), self.assertRaises(SchemaMismatch):
                parquet_to_arrow(SCHEMA, lixo)



def bomb(columns, row_groups, rows_per_group, value, compression='zstd'):
    """Parquet small than DECLARA very much: the same group of repeated, compressed lines (repetition disappears in compression). Generated in pieces without filling the test memory."""
    schema = pa.schema([pa.field('c%d' % index, value.type, nullable=False) for index in range(columns)])
    chunk = pa.table({'c%d' % index: pa.array([value.as_py()] * rows_per_group, type=value.type) for index in range(columns)}, schema=schema)
    buffer = io.BytesIO()
    # No dictionary: with repeated values it already shrinks the data before compression and the footer would not declare the size that the reading would occupy.
    with pq.ParquetWriter(buffer, schema, compression=compression, use_dictionary=False) as writer:
        for _ in range(row_groups):
            writer.write_table(chunk)
    return buffer.getvalue(), {'schemaVersion': 'v1', 'columns': [{'name': 'c%d' % index, 'type': 'integer' if value.type == pa.int64() else 'string', 'nullable': False} for index in range(columns)]}


class Bombas(unittest.TestCase):
    """Parquet comes from user code: below 1 MiB it can declare millions of lines or GiB decompressed. Limits leave RODAPE before reading given."""

    def recusa_sem_ler_dados(self, data, logical):
        self.assertLess(len(data), 1 << 20, 'pump fits on 1 MiB sandbox output ceiling')
        with mock.patch.object(pq.ParquetFile, 'iter_batches', side_effect=AssertionError('read data before checking footer')):
            with self.assertRaises(OutputTooLarge):
                parquet_to_arrow(logical, data)

    def test_linhas_acima_do_teto_pelo_rodape(self):
        data, logical = bomb(1, 6, 100_000, pa.scalar(0, pa.int64()))  # 600 000 lines > 500 000
        self.recusa_sem_ler_dados(data, logical)

    def test_bytes_descomprimidos_acima_do_teto_pelo_rodape(self):
        data, logical = bomb(1, 8, 10_000, pa.scalar('a' * 1000, pa.string()))  # ~80 MB decompressed > 64 MiB, in 80 000 lines
        self.recusa_sem_ler_dados(data, logical)

    def test_colunas_acima_do_teto_pelo_rodape(self):
        data, logical = bomb(300, 1, 1, pa.scalar(0, pa.int64()))
        self.recusa_sem_ler_dados(data, logical)

    def test_grupos_de_linhas_acima_do_teto_pelo_rodape(self):
        data, logical = bomb(1, 1100, 1, pa.scalar(0, pa.int64()))
        self.recusa_sem_ler_dados(data, logical)

    def test_rodape_que_mente_ainda_e_barrado_na_leitura_em_lotes(self):
        # A dishonest footer would pass the footnote conference (simulated here as approved): only the count of the lots read the handle.
        data, logical = bomb(1, 6, 100_000, pa.scalar(0, pa.int64()))
        with mock.patch.object(schema_module, '_check_footer'):
            with self.assertRaises(OutputTooLarge):
                parquet_to_arrow(logical, data)
        data, logical = bomb(1, 8, 10_000, pa.scalar('a' * 1000, pa.string()))
        with mock.patch.object(schema_module, '_check_footer'):
            with self.assertRaises(OutputTooLarge):
                parquet_to_arrow(logical, data)

    def test_arquivo_dentro_dos_tetos_passa(self):
        data, logical = bomb(2, 2, 1000, pa.scalar(7, pa.int64()))
        self.assertEqual(parquet_to_arrow(logical, data).num_rows, 2000)

    def test_tetos_sao_constantes_do_modulo(self):
        self.assertEqual((schema_module.MAX_ROWS, schema_module.MAX_COLUMNS, schema_module.MAX_UNCOMPRESSED_BYTES), (500_000, 256, 64 * 1024 * 1024))


class MemoriaDoProcesso(unittest.TestCase):
    def test_limite_de_memoria_vem_da_variavel_e_estoura_como_memoryerror(self):
        code = (
            "import os\n"
            "os.environ['DATACUBE_ADAPTER_MEMORY_BYTES'] = str(256 << 20)\n"
            "from datacube_iceberg.__main__ import limit_memory\n"
            "print(limit_memory())\n"
            "try:\n"
            "    bytearray(1 << 30)\n"
            "    print('alocou')\n"
            "except MemoryError:\n"
            "    print('MemoryError')\n"
        )
        env = {**os.environ, 'PYTHONPATH': os.pathsep.join(sys.path)}
        out = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=120)
        self.assertEqual(out.stdout.split(), [str(256 << 20), 'MemoryError'], out.stderr)

    def test_valor_invalido_e_erro_de_configuracao_e_sem_variavel_nada_muda(self):
        self.assertIsNone(cli.limit_memory({}))
        for ruim in ('abc', '1000', '-5'):
            with self.subTest(ruim), self.assertRaises(cli.ConfigError):
                cli.limit_memory({'DATACUBE_ADAPTER_MEMORY_BYTES': ruim})

    def test_estouro_vira_codigo_7_e_nao_falha_de_infraestrutura(self):
        request = io.StringIO('{}')
        for erro in (MemoryError(), OutputTooLarge('teto')):
            with self.subTest(type(erro).__name__), mock.patch.object(sys, 'stdin', request), mock.patch.object(cli, 'rest_catalog_from_env', return_value=None), mock.patch.object(cli, 'stage', side_effect=erro):
                request.seek(0)
                self.assertEqual(cli.main(['x', 'stage']), 7)
        with mock.patch.object(sys, 'stdin', io.StringIO('{}')), mock.patch.object(cli, 'rest_catalog_from_env', return_value=None), mock.patch.object(cli, 'stage', side_effect=SchemaMismatch('x')):
            self.assertEqual(cli.main(['x', 'stage']), 6)


if __name__ == '__main__':
    unittest.main()
