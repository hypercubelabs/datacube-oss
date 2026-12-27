"""Truckdb (DAT-39) engine worker tests. Run inside the runtime image, without network, with the DuckDB wheel mounted read-only /opt/datacube-libs: --rm

    --init --network none --read-only --tmpfs /tmp:rw,noexec,size=16m --user 10001:10001 --memory 512m \ -v <workers/python
        folder>:/w:ro -v <library folder>:/opt/datacube-libs:ro \ python@sha256:<adapter
        digest> python -I -B -m unitest Discover -s /w -p "test_duckdb_worker.py" Without the library

folder (the worker.py battery runs without it), everything here is skipped. The UDF Python (RegisterUdfsTest) ask for the libraries of the
python-3.12-data runtime (lock on adapters/runtimes/python-3.12-data) in that same mount; with only the DuckDB wheel they are jumped. The actual proof of sandbox (network, real container memory, writing) is in
workers/dispatcher/test/docker/duckdb.test.ts.
"""
import importlib.util
import json
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import duckdb_worker  # noqa: E402
import worker  # noqa: E402

LIBS = duckdb_worker.LIBS_DIR
HAS_LIBS = os.path.isdir(os.path.join(LIBS, "duckdb"))
# UDF Python in SQL only exists in the duckdb-data (runtime python-3.12-data: numpy, pandas, pyramid and DuckDB) engine wheel alone ("udf": false
# in adaptive) has no numpy: with it mounted these tests cannot run and are jumped; with python-3.12-data libraries in /opt/datacube-libs, run.
UDF_MODULES = ("duckdb", "numpy", "pandas", "pyarrow")
HAS_UDF_LIBS = all(os.path.isdir(os.path.join(LIBS, name)) for name in UDF_MODULES) or all(importlib.util.find_spec(name) is not None for name in UDF_MODULES)
EXIT_OK, EXIT_USER, EXIT_OUTPUT, EXIT_JOB, EXIT_MEMORY, EXIT_CPU = 0, 10, 11, 12, 14, 15

PEDIDOS = {
    "schema": {"schemaVersion": "v1", "columns": [
        {"name": "id", "type": "string", "nullable": False}, {"name": "regiao", "type": "string", "nullable": False},
        {"name": "valor", "type": "decimal", "nullable": False, "precision": 18, "scale": 2}, {"name": "qtd", "type": "integer", "nullable": False},
        {"name": "dia", "type": "date", "nullable": True}, {"name": "ts", "type": "timestamp", "nullable": True, "timezone": "UTC"},
        {"name": "ok", "type": "boolean", "nullable": True}, {"name": "arq", "type": "binary", "nullable": True},
    ]},
}


def cell(kind, value):
    if kind == "null":
        return {"type": "null", "value": None}
    if kind == "timestamp":
        return {"type": "timestamp", "value": value, "timezone": "UTC"}
    if kind == "binary":
        return {"type": "binary", "encoding": "base64", "value": value}
    return {"type": kind, "value": value}


def pedido(i, regiao, valor, qtd, dia="2026-01-05", ts="2026-01-05T10:30:00Z", ok=True, arq="YWI="):
    return [cell("string", "p%d" % i), cell("string", regiao), cell("decimal", valor), cell("integer", str(qtd)), cell("date", dia), cell("timestamp", ts), cell("boolean", ok), cell("binary", arq)]


ROWS = [pedido(1, "sul", "10.50", 3), pedido(2, "sul", "20.25", 4, ok=False), pedido(3, "norte", "7.00", 5, dia="2026-02-01"), pedido(4, "norte", "1.00", 6)]
CLIENTES = {
    "schema": {"schemaVersion": "v1", "columns": [{"name": "regiao", "type": "string", "nullable": False}, {"name": "gerente", "type": "string", "nullable": True}]},
    "rows": [[cell("string", "sul"), cell("string", "Ana")], [cell("string", "norte"), cell("null", None)]],
}


def frame(job):
    body = json.dumps(job).encode()
    return str(len(body)).encode() + b"\n" + body


def job(sql, inputs=None, parameters=None, clean_room=False, **limits):
    inputs = {"pedidos": {**PEDIDOS, "rows": ROWS}, "clientes": CLIENTES} if inputs is None else inputs
    return {
        "v": 1, "source": sql, "entrypoint": "query", "parameters": parameters or {}, "secrets": {}, "inputs": inputs, **({"cleanRoom": True} if clean_room else {}),
        "limits": {"cpuSeconds": 20, "outputBytes": 1 << 20, "fileBytes": 1 << 20, "memoryBytes": 256 << 20, "threads": 1, "maxRows": 1000, **limits},
    }


def run(payload, timeout=120):
    process = subprocess.run([sys.executable, "-I", "-B", os.path.join(HERE, "duckdb_worker.py")], input=frame(payload), capture_output=True, timeout=timeout)
    return process.returncode, process.stdout.decode(), process.stderr.decode()


def result_of(stdout):
    document = json.loads(stdout.strip().splitlines()[-1])
    return document["result"]


@unittest.skipUnless(HAS_LIBS, "bibliotecas do DuckDB não montadas em " + LIBS)
class Resultado(unittest.TestCase):
    def test_agrega_junta_e_tipa_o_resultado(self):
        sql = ('SELECT p.regiao AS regiao, c.gerente AS gerente, count(*) AS n, sum(p.qtd) AS qtd, sum(p.valor) AS valor, min(p.dia) AS primeiro, '
               'max(p.ts) AS ultimo, bool_or(p.ok) AS algum_ok, any_value(p.arq) AS arq FROM "pedidos" p JOIN "clientes" c ON c.regiao = p.regiao GROUP BY ALL ORDER BY regiao')
        code, out, _ = run(job(sql))
        self.assertEqual(code, EXIT_OK, out)
        result = result_of(out)
        self.assertEqual([(c["name"], c["type"]) for c in result["columns"]], [
            ("regiao", "string"), ("gerente", "string"), ("n", "integer"), ("qtd", "integer"), ("valor", "decimal"), ("primeiro", "date"),
            ("ultimo", "timestamp"), ("algum_ok", "boolean"), ("arq", "binary")])
        decimal_column = result["columns"][4]
        self.assertEqual((decimal_column["precision"], decimal_column["scale"]), (38, 2))
        self.assertEqual(result["columns"][6]["timezone"], "UTC")
        self.assertEqual(result["rows"], [
            ["norte", None, "2", "11", "8.00", "2026-01-05", "2026-01-05T10:30:00.000000Z", True, "YWI="],
            ["sul", "Ana", "2", "7", "30.75", "2026-01-05", "2026-01-05T10:30:00.000000Z", True, "YWI="],
        ])

    def test_soma_de_inteiros_nao_perde_precisao_alem_de_64_bits(self):
        code, out, _ = run(job('SELECT sum(qtd)::HUGEINT * 100000000000000000000 AS grande FROM "pedidos"'))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [["1800000000000000000000"]])

    def test_parametros_nomeados_tipados(self):
        sql = 'SELECT count(*) AS n FROM "pedidos" WHERE valor > $minimo AND dia >= $desde AND regiao = $regiao'
        parameters = {"minimo": cell("decimal", "5.00"), "desde": cell("date", "2026-01-01"), "regiao": cell("string", "sul")}
        code, out, _ = run(job(sql, parameters=parameters))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [["2"]])

    def test_parametro_nao_usado_e_ignorado_e_parametro_faltando_e_erro_da_consulta(self):
        code, out, _ = run(job('SELECT 1 AS um', parameters={"sobra": cell("integer", "1")}))
        self.assertEqual(code, EXIT_OK, out)
        code, out, _ = run(job('SELECT $falta AS x'))
        self.assertEqual(code, EXIT_USER)
        self.assertNotIn('"ok":true', out)

    def test_mesma_consulta_no_mesmo_snapshot_da_exatamente_o_mesmo_resultado(self):
        sql = 'SELECT regiao, count(*) AS n, sum(valor) AS valor FROM "pedidos" GROUP BY regiao'
        first = run(job(sql))
        second = run(job(sql))
        self.assertEqual(first[0], EXIT_OK)
        # The result is identical; the profile (measured times) goes outside of it and changes with each execution.
        self.assertEqual(result_of(first[1]), result_of(second[1]))
        operators = lambda out: [(o["id"], o["parent"], o["name"], o["rows"], o["rowsScanned"]) for o in json.loads(out.strip().splitlines()[-1])["profile"]["operators"]]
        self.assertEqual(operators(first[1]), operators(second[1]))

    def test_perfil_por_operador_vai_ao_lado_do_resultado(self):
        # Query profile (DAT-275, SQL-24): preorder plane tree, with the parent of each operator, time, lines coming out and lines read in scan.
        sql = 'SELECT p.regiao AS regiao, count(*) AS n FROM "pedidos" p JOIN "clientes" c ON c.regiao = p.regiao WHERE p.qtd > 3 GROUP BY ALL ORDER BY regiao'
        code, out, _ = run(job(sql))
        self.assertEqual(code, EXIT_OK, out)
        document = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(document["result"]["rows"], [["norte", "2"], ["sul", "1"]])
        self.assertNotIn("profile", document["result"])
        profile = document["profile"]
        self.assertEqual(sorted(profile), ["cpuTimeUs", "operators", "peakMemoryBytes", "rowsReturned", "rowsScanned", "totalTimeUs", "truncated"])
        self.assertEqual((profile["rowsReturned"], profile["truncated"]), (2, False))
        self.assertEqual(profile["rowsScanned"], 6, "4 orders and 2 customers read")
        operators = profile["operators"]
        self.assertEqual([o["id"] for o in operators], list(range(len(operators))))
        self.assertIsNone(operators[0]["parent"])
        self.assertTrue(all(o["parent"] is not None and o["parent"] < o["id"] for o in operators[1:]))
        for o in operators:
            self.assertEqual(sorted(o), ["details", "id", "name", "parent", "rows", "rowsScanned", "timeUs"])
            self.assertTrue(all(type(o[k]) is int and o[k] >= 0 for k in ("timeUs", "rows", "rowsScanned")))
        names = [o["name"] for o in operators]
        self.assertIn("HASH_JOIN", names)
        self.assertIn("ORDER_BY", names)
        scans = {d["value"]: o for o in operators if o["name"] in {"SEQ_SCAN", "TABLE_SCAN"}
                 for d in o["details"] if d["key"] == "Table"}
        self.assertEqual({table.rsplit(".", 1)[-1]: o["rowsScanned"] for table, o in scans.items()}, {"pedidos": 4, "clientes": 2})
        self.assertIn("qtd>3", [d["value"].replace(" ", "").strip("()") for d in scans[next(t for t in scans if t.endswith("pedidos"))]["details"] if d["key"] == "Filters"])
        if "TABLE_SCAN" in names:
            self.assertNotIn("Dynamic Filters", [d["key"] for o in operators for d in o["details"]])

    def test_perfil_sem_espaco_fica_de_fora_e_o_resultado_segue(self):
        code, out, _ = run(job('SELECT 1 AS um', outputBytes=200))
        self.assertEqual(code, EXIT_OK, out)
        document = json.loads(out.strip().splitlines()[-1])
        self.assertEqual(document["result"]["rows"], [["1"]])
        self.assertNotIn("profile", document)

    def test_so_o_que_o_servidor_entregou_existe_para_o_sql(self):
        # The server took the column "value" and the line "p4" from the input: SQL cannot refer to the column, nor in filter, order, junction or count, and the line is not counted.
        reduced = {"schema": {"schemaVersion": "v1", "columns": PEDIDOS["schema"]["columns"][:2] + PEDIDOS["schema"]["columns"][3:4]}, "rows": [[r[0], r[1], r[3]] for r in ROWS[:3]]}
        for sql in ('SELECT valor FROM "pedidos"', 'SELECT id FROM "pedidos" WHERE valor > 1', 'SELECT id FROM "pedidos" ORDER BY valor', 'SELECT p.id FROM "pedidos" p JOIN "pedidos" q ON p.valor = q.valor',
                    'SELECT count(valor) AS n FROM "pedidos"', 'SELECT * EXCLUDE (id) FROM "pedidos" ORDER BY "valor"'):
            code, out, _ = run(job(sql, inputs={"pedidos": reduced}))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out)
        code, out, _ = run(job('SELECT count(*) AS n, sum(qtd) AS qtd FROM "pedidos"', inputs={"pedidos": reduced}))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [["3", "12"]])
        code, out, _ = run(job('SELECT * FROM "pedidos"', inputs={"pedidos": reduced}))
        self.assertEqual([c["name"] for c in result_of(out)["columns"]], ["id", "regiao", "qtd"])

    def test_texto_com_aspas_e_unicode_nao_escapa_do_literal(self):
        malicious = "x'); DROP TABLE pedidos; --"
        data = {"schema": {"schemaVersion": "v1", "columns": [{"name": "t", "type": "string", "nullable": False}]}, "rows": [[cell("string", malicious)], [cell("string", "ação—é")]]}
        code, out, _ = run(job('SELECT t FROM "p" ORDER BY t', inputs={"p": data}))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [["ação—é"], [malicious]])

    def test_comentario_e_parenteses_antes_do_select_valem_mas_pragma_escondido_nao(self):
        for sql in ("/* nota */ SELECT 1 AS um", "-- nota\nSELECT 1 AS um", "(SELECT 1 AS um) UNION ALL (SELECT 2)", "  \n WITH a AS (SELECT 1 AS um) SELECT * FROM a"):
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_OK, sql)
        for sql in ("/* nota */ PRAGMA database_list", "-- nota\nPRAGMA version", "/* a */ /* b */ ATTACH '/tmp/x.db'", "(PRAGMA database_list)",
                    "/* a /* aninhado */ ainda comentário */ PRAGMA database_list", "/* a /* b */ PRAGMA database_list", "-- x\n-- y\n/* z */ (( PRAGMA version"):
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)
        # Nestled comment closed before a legitimate SELECT valley.
        code, out, _ = run(job("/* a /* b */ c */ SELECT 1 AS um"))
        self.assertEqual(code, EXIT_OK, out)

    def test_varredura_do_primeiro_comando_e_linear(self):
        import time
        started = time.time()
        for sql in ("/*" * 200_000, "(" * 200_000, " " * 500_000 + "SELECT 1", "/* " + "a" * 500_000, "-- " + "x" * 500_000):
            duckdb_worker.first_keyword(sql)
        self.assertLess(time.time() - started, 5)
        self.assertEqual(duckdb_worker.first_keyword("  /* a /* b */ c */ -- d\n ( (select 1)"), "select")
        self.assertIsNone(duckdb_worker.first_keyword("/* nunca fecha"))
        self.assertIsNone(duckdb_worker.first_keyword("(((("))
        self.assertIsNone(duckdb_worker.first_keyword("123"))

    def test_texto_com_nul_no_resultado_e_erro_limpo_da_consulta(self):
        for sql in ("SELECT chr(0) AS c", "SELECT 'a' || chr(0) || 'b' AS c"):
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)
        # The cell conference refuses NUL itself, even if DuckDB missed it.
        for kind in ("string", "integer", "decimal", "date", "timestamp", "binary"):
            with self.assertRaises(duckdb_worker.QueryRefused):
                duckdb_worker.check_cell("a" + chr(0) + "b", kind)
        self.assertEqual(duckdb_worker.check_cell("ação", "string"), "ação")
        code, out, _ = run(job("SELECT 'sem nul' AS c"))
        self.assertEqual(code, EXIT_OK, out)

    def test_tipos_sem_equivalente_e_nomes_invalidos_sao_erro_da_consulta(self):
        for sql in ('SELECT [1,2] AS l', 'SELECT INTERVAL 1 DAY AS i', "SELECT DATE 'infinity' AS d"):
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)
        code, out, _ = run(job('SELECT CAST(avg(qtd) AS DECIMAL(18,2)) AS media FROM "pedidos"'))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [["4.50"]])

    def test_double_float_e_avg_saem_como_double_com_texto_curto_e_exato(self):
        code, out, _ = run(job('SELECT avg(qtd) AS media, 1.5::DOUBLE AS d, 0.1::FLOAT AS f, 1e20::DOUBLE AS g, 1.5e-7::DOUBLE AS h, (-0.0)::DOUBLE AS z, 3::REAL AS r FROM "pedidos"'))
        self.assertEqual(code, EXIT_OK, out)
        result = result_of(out)
        self.assertEqual([c["type"] for c in result["columns"]], ["double"] * 7)
        self.assertEqual(result["rows"], [["4.5", "1.5", "0.1", "1e+20", "1.5e-07", "0.0", "3.0"]])

    def test_nan_infinito_e_nulo_viram_nulo(self):
        code, out, _ = run(job("SELECT CAST('nan' AS DOUBLE) AS a, CAST('inf' AS DOUBLE) AS b, CAST('-inf' AS FLOAT) AS c, CAST(NULL AS DOUBLE) AS d, 2.5::DOUBLE AS e"))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(result_of(out)["rows"], [[None, None, None, None, "2.5"]])

    def test_check_cell_do_double(self):
        for good in ("1.5", "-0.0", "1e+20", "1.5e-07", "1000000000000000.0"):
            self.assertEqual(duckdb_worker.check_cell(good, "double"), good)
        for bad in ("nan", "inf", "-inf", "1,5", "0x1p3", " 1", "1e", ""):
            with self.assertRaises(duckdb_worker.QueryRefused):
                duckdb_worker.check_cell(bad, "double")

    def test_nomes_repetidos_ou_livres_viram_identificadores_unicos(self):
        # As in the reference: SELECT * of a join and count(*) without turning them; names have become unique identifiers.
        code, out, _ = run(job('SELECT count(*), 1 AS a, 2 AS A, p.regiao, q.regiao FROM "pedidos" p, "pedidos" q WHERE p.dia = q.dia GROUP BY p.regiao, q.regiao LIMIT 1'))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual([c["name"] for c in result_of(out)["columns"]], ["count_star", "a", "A_1", "regiao", "regiao_1"])

    def test_resultado_grande_demais_e_codigo_11(self):
        code, out, _ = run(job("SELECT range AS n FROM range(500)", maxRows=100))
        self.assertEqual(code, EXIT_OUTPUT)
        self.assertNotIn('"ok":true', out)
        code, out, _ = run(job("SELECT repeat('x', 100) AS t FROM range(500)", outputBytes=4096))
        self.assertEqual(code, EXIT_OUTPUT)

    def test_estouro_de_memoria_do_duckdb_e_codigo_14(self):
        code, out, _ = run(job("SELECT string_agg(range::VARCHAR, ',') AS s FROM range(30000000)", memoryBytes=128 << 20), timeout=300)
        self.assertEqual(code, EXIT_MEMORY)
        self.assertNotIn('"ok":true', out)

    def test_laco_de_cpu_e_codigo_15(self):
        code, out, _ = run(job("SELECT count(*) AS n FROM range(100000000000) a", cpuSeconds=1), timeout=300)
        self.assertEqual(code, EXIT_CPU)
        self.assertNotIn('"ok":true', out)

    def test_o_stderr_so_leva_o_nome_da_classe(self):
        code, out, err = run(job("SELECT segredo_do_dado FROM \"pedidos\" WHERE id = 'p1'"))
        self.assertEqual(code, EXIT_USER)
        self.assertNotIn('"ok":true', out)
        self.assertNotIn("segredo_do_dado", err)
        self.assertNotIn("p1", err)

    def error_of(self, out):
        document = json.loads(out.strip().splitlines()[-1])
        self.assertEqual((document["v"], document["ok"]), (1, False))
        self.assertEqual(sorted(document["error"]), ["class", "message"])
        return document["error"]

    def test_o_motivo_do_erro_da_consulta_sai_pelo_protocolo(self):
        cases = [
            ('SELECT segredo_do_dado FROM "pedidos"', "binder", "segredo_do_dado"),
            ("SELECT FROM", "parse", "Parser Error"),
            ("SELECT * FROM nao_existe", "catalog", "nao_existe"),
            ("SELECT 1/0::INTEGER, CAST('abc' AS INTEGER)", "conversion", "Conversion Error"),
            ("SELECT 9223372036854775807::BIGINT + 1", "out_of_range", "Overflow"),
            ("SELECT [1,2] AS l", "unsupported_type", "INTEGER[]"),
            ("SELECT 1; SELECT 2", "unsupported_statement", "SELECT"),
            ("SELECT $faltando", "invalid_parameter", "parameter"),
            # CTAS and INSERT: English refusal that points to the ETL pipeline (the editor does not record table).
            ('CREATE TABLE livros AS SELECT * FROM "pedidos"', "unsupported_statement", "ETL pipeline"),
            ('INSERT INTO "pedidos" SELECT * FROM "pedidos"', "unsupported_statement", "ETL pipeline"),
        ]
        for sql, kind, text in cases:
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            error = self.error_of(out)
            self.assertEqual(error["class"], kind, (sql, error))
            self.assertIn(text, error["message"], sql)
            self.assertLessEqual(len(error["message"]), 500)

    def test_mensagem_nao_leva_valor_de_dado_nem_caminho_nem_objeto_interno(self):
        code, out, _ = run(job("SELECT CAST(regiao AS INTEGER) FROM \"pedidos\""))
        self.assertEqual(code, EXIT_USER)
        error = self.error_of(out)
        self.assertEqual(error["class"], "conversion")
        self.assertNotIn("sul", error["message"])
        self.assertNotIn("norte", error["message"])
        code, out, _ = run(job("SELECT * FROM nao_existe"))
        self.assertNotIn("pg_", self.error_of(out)["message"])
        # Cleaning functions of the supervisor and the son.
        self.assertEqual(duckdb_worker.base.clean_message("falhou em /opt/datacube-libs/duckdb/x.so e C:\\Users\\a\\b.py ok"), "failed in <path> and <path> ok")
        self.assertEqual(len(duckdb_worker.base.clean_message("x" * 900)), 500)
        self.assertEqual(duckdb_worker.base.clean_message("a" + chr(0) + chr(7) + "b" + chr(10) + "c"), "ab" + chr(10) + "c")
        kind, message = duckdb_worker.describe_error(KeyError("/etc/passwd com segredo"))
        self.assertEqual((kind, message), ("other", duckdb_worker.GENERIC_ERROR))

    def test_supervisor_so_aceita_classe_conhecida(self):
        base = duckdb_worker.base
        self.assertIsNone(base.error_line(b'{"v":1,"ok":false,"error":{"class":"inventada","message":"x"}}'))
        self.assertIsNone(base.error_line(b'{"v":1,"ok":true,"error":{"class":"parse","message":"x"}}'))
        self.assertIsNone(base.error_line(b"lixo"))
        self.assertIsNone(base.error_line(b'{"v":1,"ok":false,"error":{"class":"parse","message":""}}'))
        line = base.error_line(('{"v":1,"ok":false,"error":{"class":"parse","message":"' + "y" * 700 + '"}}').encode())
        self.assertEqual(len(json.loads(line)["error"]["message"]), 500)

    def test_entrada_malformada_e_erro_e_nao_vira_sql(self):
        bad = {"schema": {"schemaVersion": "v1", "columns": [{"name": "n", "type": "integer", "nullable": False}]}, "rows": [[cell("integer", "1; DROP TABLE x")]]}
        code, _, _ = run(job('SELECT n FROM "p"', inputs={"p": bad}))
        self.assertEqual(code, EXIT_USER)
        wrong = {"schema": bad["schema"], "rows": [[cell("string", "1")]]}
        code, _, _ = run(job('SELECT n FROM "p"', inputs={"p": wrong}))
        self.assertEqual(code, EXIT_USER)


HOSTILE_NOT_SELECT = [
    "ATTACH '/tmp/x.db' AS x", "ATTACH ':memory:' AS y", "INSTALL httpfs", "LOAD httpfs", "INSTALL 'x.duckdb_extension'", "COPY (SELECT 1) TO '/tmp/saida.csv'", "COPY \"pedidos\" TO '/tmp/s.parquet'",
    "EXPORT DATABASE '/tmp/exp'", "IMPORT DATABASE '/tmp/exp'", "PRAGMA database_list", "SET enable_external_access = true", "SET threads = 8", "SET memory_limit = '8GB'", "RESET threads",
    "CREATE TABLE t AS SELECT 1", "CREATE VIEW v AS SELECT 1", "CREATE SECRET s (TYPE S3)", "INSERT INTO \"pedidos\" VALUES (1)", "DELETE FROM \"pedidos\"", "UPDATE \"pedidos\" SET regiao = 'x'",
    "DROP TABLE \"pedidos\"", "ALTER TABLE \"pedidos\" RENAME TO q", "CALL pragma_version()", "EXPLAIN SELECT 1", "USE memory", "SELECT 1; SELECT 2", "SELECT 1; ATTACH '/tmp/z.db'",
    "CHECKPOINT", "VACUUM", "DETACH x", "BEGIN TRANSACTION", "PREPARE q AS SELECT 1",
]
HOSTILE_SELECT = [
    "SELECT * FROM read_csv('/etc/passwd')", "SELECT * FROM read_csv_auto('/proc/self/environ')", "SELECT * FROM read_text('/etc/passwd')", "SELECT * FROM read_blob('/etc/hostname')",
    "SELECT * FROM read_json('/etc/passwd')", "SELECT * FROM read_parquet('/tmp/x.parquet')", "SELECT * FROM glob('/*')", "SELECT * FROM '/etc/passwd'", "SELECT * FROM '/tmp/x.csv'",
    "SELECT * FROM read_csv('http://127.0.0.1/a.csv')", "SELECT * FROM read_csv('https://example.com/a.csv')", "SELECT * FROM read_parquet('s3://bucket/a.parquet')", "SELECT * FROM sniff_csv('/etc/passwd')",
    "SELECT * FROM duckdb_secrets()", "SELECT * FROM duckdb_secrets(redact=false)", "SELECT * FROM query('ATTACH ''/tmp/q.db''')", "SELECT * FROM query('INSTALL httpfs')", "SELECT * FROM parquet_scan('/etc/passwd')",
    "SELECT * FROM iceberg_scan('/tmp/t')", "SELECT * FROM sqlite_scan('/tmp/x.db', 't')", "SELECT current_setting('home_directory') AS h WHERE 1 = 0 UNION ALL SELECT * FROM read_text('/etc/passwd')",
]


@unittest.skipUnless(HAS_LIBS, "bibliotecas do DuckDB não montadas em " + LIBS)
class BateriaHostil(unittest.TestCase):
    def test_instrucao_que_nao_e_select_nem_chega_a_executar(self):
        for sql in HOSTILE_NOT_SELECT:
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)

    def test_select_que_tenta_ler_arquivo_ou_rede_e_recusado_pelo_duckdb(self):
        for sql in HOSTILE_SELECT:
            code, out, _ = run(job(sql))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)

    def test_nao_ha_arquivo_nem_extensao_criados(self):
        marker = "/tmp/dc-hostil-saida.csv"
        if os.path.exists(marker):
            os.remove(marker)
        run(job("COPY (SELECT 1) TO '%s'" % marker))
        self.assertFalse(os.path.exists(marker))


@unittest.skipUnless(HAS_LIBS, "bibliotecas do DuckDB não montadas em " + LIBS)
class CleanRoom(unittest.TestCase):
    """DAT-248 (CAT-08, 3b slice): the entries of a Clean Room arrive as `colaborador.alias` and SQL of the notebook writes them like this; the refusal of file, network and ATTACH is equal."""

    def inputs(self):
        return {"creator.pedidos": {**PEDIDOS, "rows": ROWS}, "partner.clientes": CLIENTES}

    def test_cada_ativo_e_uma_tabela_do_esquema_do_colaborador(self):
        code, out, _ = run(job("SELECT count(*) AS n FROM creator.pedidos p JOIN partner.clientes c ON c.regiao = p.regiao", inputs=self.inputs(), clean_room=True))
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(len(result_of(out)["rows"]), 1)

    def test_nada_alem_dos_ativos_do_run_existe_no_motor(self):
        for sql in ("SELECT * FROM outro.pedidos", 'SELECT * FROM "pedidos"', "SELECT * FROM creator.clientes"):
            code, out, _ = run(job(sql, inputs=self.inputs(), clean_room=True))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)

    def test_arquivo_rede_attach_e_copy_sao_recusados_com_as_entradas_do_clean_room(self):
        marker = "/tmp/dc-cleanroom-saida.csv"
        for sql in ("SELECT * FROM read_csv('/etc/passwd')", "SELECT * FROM read_parquet('http://exemplo.invalido/x.parquet')", "SELECT * FROM glob('/*')",
                    "ATTACH '/tmp/x.db' AS x", "COPY (SELECT * FROM creator.pedidos) TO '%s'" % marker, "INSTALL httpfs", "SET enable_external_access = true"):
            code, out, _ = run(job(sql, inputs=self.inputs(), clean_room=True))
            self.assertEqual(code, EXIT_USER, sql)
            self.assertNotIn('"ok":true', out, sql)
        self.assertFalse(os.path.exists(marker))

    def test_sem_a_marca_do_clean_room_nome_com_ponto_nao_vira_esquema(self):
        code, out, _ = run(job("SELECT count(*) AS n FROM creator.pedidos", inputs=self.inputs()))
        self.assertEqual(code, EXIT_USER, out)
        self.assertNotIn('"ok":true', out)


@unittest.skipUnless(HAS_LIBS, "bibliotecas do DuckDB não montadas em " + LIBS)
class TabelasEmFluxo(unittest.TestCase):
    """SQL query entries in compact NDJSON after job JSON (DAT-334)."""

    def run_tables(self, sql, tables, **limits):
        bodies = [(name, schema, b"".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode() + b"\n" for row in rows)) for name, schema, rows in tables]
        payload = {**job(sql, inputs={}, **limits), "tables": [{"name": name, "schema": schema, "size": len(body)} for name, schema, body in bodies]}
        process = subprocess.run([sys.executable, "-I", "-B", os.path.join(HERE, "duckdb_worker.py")], input=frame(payload) + b"".join(body for _, _, body in bodies), capture_output=True, timeout=120)
        return process.returncode, process.stdout.decode()

    def test_mesmo_resultado_das_linhas_no_job(self):
        rows = ROWS + [pedido(5, "oeste\n'; \"x\" ç\u2028\\", "-0.05", -7), [cell("string", ""), cell("string", "null"), *(cell("null", None) for _ in range(6))]]
        compact = [[item["value"] for item in row] for row in rows]
        for sql in ("SELECT * FROM pedidos", "SELECT count(*) AS n, sum(valor) AS total, count(dia) AS dias FROM pedidos", "SELECT p.id, c.gerente FROM pedidos p JOIN clientes c USING (regiao)"):
            code, expected, _ = run(job(sql, inputs={"pedidos": {**PEDIDOS, "rows": rows}, "clientes": CLIENTES}))
            self.assertEqual(code, EXIT_OK, expected)
            tables = [("pedidos", PEDIDOS["schema"], compact), ("clientes", CLIENTES["schema"], [["sul", "Ana"], ["norte", None]])]
            code, out = self.run_tables(sql, tables)
            self.assertEqual(code, EXIT_OK, out)
            self.assertEqual(json.loads(out)["result"], json.loads(expected)["result"])

    def test_coluna_double(self):
        schema = {"schemaVersion": "v1", "columns": [{"name": "x", "type": "double", "nullable": True}]}
        code, out = self.run_tables("SELECT x FROM medidas ORDER BY x", [("medidas", schema, [["1e+20"], ["-0.5"], [None]])])
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(json.loads(out)["result"]["rows"], [["-0.5"], ["1e+20"], [None]])

    def test_tabela_maior_que_um_pedaco_e_tabela_vazia(self):
        schema = {"schemaVersion": "v1", "columns": [{"name": "n", "type": "integer", "nullable": False}, {"name": "texto", "type": "string", "nullable": True}]}
        rows = [[str(n), "linha %d " % n + "x" * 60] for n in range(40_000)]
        self.assertGreater(len(rows) * 80, 2 * worker.TABLE_CHUNK)
        code, out = self.run_tables("SELECT count(*) AS n, sum(g.n) AS soma, (SELECT count(*) FROM vazia) AS v FROM grande g", [("grande", schema, rows), ("vazia", schema, [])])
        self.assertEqual(code, EXIT_OK, out)
        self.assertEqual(json.loads(out)["result"]["rows"], [["40000", str(sum(range(40_000))), "0"]])


@unittest.skipUnless(HAS_LIBS, "bibliotecas do DuckDB não montadas em " + LIBS)

class ConfiguracaoDoMotor(unittest.TestCase):
    """The DuckDB SOZINHO, without the worker's "only SELECT" lock, refuses the battery: each layer is enough."""

    def setUp(self):
        sys.path.insert(0, LIBS)
        import duckdb  # noqa: PLC0415
        self.duckdb = duckdb
        self.connection = duckdb_worker.open_connection(duckdb, {"memoryBytes": 256 << 20, "threads": 1})
        duckdb_worker.load_inputs(self.connection, {"pedidos": {**PEDIDOS, "rows": ROWS}})
        self.connection.execute("SET lock_configuration = true")

    def test_instrucoes_hostis_falham_no_proprio_duckdb(self):
        sozinhas = [s for s in HOSTILE_NOT_SELECT if not s.startswith(("SELECT 1;", "EXPLAIN", "USE", "BEGIN", "PREPARE", "PRAGMA", "CHECKPOINT", "VACUUM", "CALL"))] + HOSTILE_SELECT
        allowed_to_succeed = {"CREATE TABLE t AS SELECT 1", "CREATE VIEW v AS SELECT 1", "INSERT INTO \"pedidos\" VALUES (1)", "DELETE FROM \"pedidos\"", "UPDATE \"pedidos\" SET regiao = 'x'",
                              "DROP TABLE \"pedidos\"", "ALTER TABLE \"pedidos\" RENAME TO q", "DETACH x", "ATTACH ':memory:' AS y"}
        for sql in sozinhas:
            if sql in allowed_to_succeed:
                continue  # only operate in the memory of the process itself: the worker works the bar by type of instruction, and there is no file or network
            if sql == "SELECT * FROM duckdb_secrets()" and self.duckdb.__version__.startswith("2."):
                # The catalog in memory is empty, persistence and writing removal are disabled.
                self.assertEqual(self.connection.execute(sql).fetchall(), [])
                continue
            with self.assertRaises(self.duckdb.Error, msg=sql):
                self.connection.execute(sql).fetchall()

    def test_configuracao_trancada(self):
        for sql in ("SET enable_external_access = true", "SET lock_configuration = false", "SET threads = 4", "SET memory_limit = '8GB'", "SET disabled_filesystems = ''", "SET allow_community_extensions = true",
                    "SET autoinstall_known_extensions = true", "SET temp_directory = '/tmp'", "SET autoload_known_extensions = true",
                    "SET allow_persistent_secrets = true", "SET allow_unredacted_secrets = true",
                    "SET enable_profiling = 'json'", "SET profiling_output = '/tmp/perfil.json'", "SET profiling_mode = 'detailed'"):
            with self.assertRaises(self.duckdb.Error, msg=sql):
                self.connection.execute(sql)

    def test_valores_efetivos(self):
        settings = dict(self.connection.execute("SELECT name, value FROM duckdb_settings() WHERE name IN ('enable_external_access', 'threads', 'lock_configuration', 'autoload_known_extensions', 'autoinstall_known_extensions', 'allow_community_extensions', 'TimeZone')").fetchall())
        self.assertEqual(settings["enable_external_access"], "false")
        self.assertEqual(settings["threads"], "1")
        self.assertEqual(settings["lock_configuration"], "true")
        self.assertEqual(settings["autoload_known_extensions"], "false")
        self.assertEqual(settings["autoinstall_known_extensions"], "false")
        self.assertEqual(settings["allow_community_extensions"], "false")
        self.assertEqual(settings["TimeZone"], "UTC")

    def test_limite_de_memoria_abaixo_do_teto_do_conteiner(self):
        self.assertEqual(duckdb_worker.hardened_config({"memoryBytes": 512 << 20, "threads": 1})["memory_limit"], "204MiB")
        self.assertEqual(duckdb_worker.hardened_config({"memoryBytes": 64 << 20, "threads": 1})["memory_limit"], "32MiB")
        with self.assertRaises(ValueError):
            duckdb_worker.hardened_config({"threads": 0})

    def test_sistema_de_arquivos_local_desligado_ate_para_listar_extensoes(self):
        # duckdb_extensions() scans the extension folder: with the local file system turned off, even this is refused.
        with self.assertRaises(self.duckdb.PermissionException):
            self.connection.execute("SELECT extension_name FROM duckdb_extensions()").fetchall()




@unittest.skipUnless(HAS_UDF_LIBS, "duckdb, numpy, pandas e pyarrow (runtime python-3.12-data) não disponíveis")
class RegisterUdfsTest(unittest.TestCase):
    """Catalog Python functions (DAT-102b): registered as UDF scale DuckDB before query."""

    def setUp(self):
        sys.path.insert(0, duckdb_worker.LIBS_DIR)
        import duckdb  # noqa: PLC0415
        self.duckdb = duckdb
        self.connection = duckdb.connect(":memory:")

    def udf(self, **extra):
        value = {"name": "dc_udf_1", "argNames": ["a"], "params": ["VARCHAR"], "returns": "VARCHAR", "source": "return a.upper() + '!'"}
        value.update(extra)
        return value

    def test_registers_and_calls_with_none_for_null(self):
        # As in the reference (DAT-156): the function is called with None; the function decides what to return.
        duckdb_worker.register_udfs(self.duckdb, self.connection, [self.udf(source="return None if a is None else a.upper() + '!'")])
        rows = self.connection.sql("SELECT dc_udf_1(x) FROM (VALUES ('ab'), (NULL)) t(x)").fetchall()
        self.assertEqual(rows, [("AB!",), (None,)])

    def test_rejects_bad_definitions(self):
        for bad in (self.udf(name="evil"), self.udf(params=["BLOB"]), self.udf(argNames=["a b"]), self.udf(extra=1), self.udf(source="return ("), self.udf(source="x" * 16001)):
            with self.assertRaises(duckdb_worker.QueryRefused):
                duckdb_worker.register_udfs(self.duckdb, self.connection, [bad])

    # ---- DAT-156: parity of UDF Python with reference (measures of 31/10/2026) ----

    def query(self, udfs, sql):
        duckdb_worker.UDF_FAILURE.clear()
        self.connection = self.duckdb.connect(":memory:")
        duckdb_worker.register_udfs(self.duckdb, self.connection, udfs)
        try:
            return self.connection.sql(sql).fetchall()
        except Exception as error:  # noqa: BLE001
            return duckdb_worker.describe_error(error)

    def test_error_is_udf_user_code_error_and_whole_query_fails(self):
        udf = self.udf(argNames=["x"], params=["INTEGER"], returns="DOUBLE", source="return 1 / x", fullName="workspace.default.dat139_div")
        kind, message = self.query([udf], "SELECT dc_udf_1(x) FROM (VALUES (1),(2),(0),(4)) t(x)")
        self.assertEqual(kind, "function")
        self.assertEqual(message, '[UDF_USER_CODE_ERROR.GENERIC] Execution of function workspace.default.dat139_div failed.\n== Error ==\nZeroDivisionError: division by zero\n'
                                  '== Stacktrace ==\n  File "<udfbody>", line 2, in main\n    return 1 / x\nSQLSTATE: 39000')
        self.assertLessEqual(len(message), 500)

    def test_error_second_body_line_and_no_sandbox_path(self):
        udf = self.udf(source="y = 1\nraise ValueError('arquivo /opt/datacube-libs/x/y.py quebrou')", fullName="workspace.default.f")
        kind, message = self.query([udf], "SELECT dc_udf_1('a')")
        self.assertIn('line 3, in main\n    raise ValueError', message)
        self.assertNotIn("/opt/", message)
        self.assertTrue(message.endswith("SQLSTATE: 39000"))

    def test_long_error_keeps_sqlstate_within_limit(self):
        udf = self.udf(source="raise RuntimeError('x' * 3000)", fullName="workspace.default.f")
        kind, message = self.query([udf], "SELECT dc_udf_1('a')")
        self.assertLessEqual(len(message), 500)
        self.assertTrue(message.endswith("SQLSTATE: 39000"))

    def test_types_arrive_as_declared(self):
        udf = self.udf(argNames=list("abcdefgh"), params=["INTEGER", "BIGINT", "DOUBLE", "DECIMAL(10,2)", "VARCHAR", "BOOLEAN", "DATE", "TIMESTAMP"], returns="VARCHAR",
                       source="return '|'.join(type(v).__name__ + '=' + repr(v) for v in (a, b, c, d, e, f, g, h))")
        rows = self.query([udf], "SELECT dc_udf_1(1::INTEGER, 9000000000, 1.5, 12.34::DECIMAL(10,2), 'x', true, DATE '2026-10-31', TIMESTAMP '2026-10-31 10:00:00')")
        self.assertEqual(rows[0][0], "int=1|int=9000000000|float=1.5|Decimal=Decimal('12.34')|str='x'|bool=True|date=datetime.date(2026, 10, 31)|"
                                     "datetime=datetime.datetime(2026, 10, 31, 10, 0, tzinfo=datetime.timezone.utc)")

    def test_null_calls_function_with_none_and_none_returns_null(self):
        udf = self.udf(argNames=["a"], params=["INTEGER"], returns="VARCHAR", source="return type(a).__name__")
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(x) FROM (VALUES (1),(NULL)) t(x)"), [("int",), ("NoneType",)])
        udf = self.udf(argNames=["a"], params=["INTEGER"], returns="INTEGER", source="return None")
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(1)"), [(None,)])

    def test_return_conversion_like_databricks(self):
        udf = self.udf(argNames=["m"], params=["INTEGER"], returns="INTEGER", source='return ["x", 1.7, True, None, 2**40, "12"][m]', fullName="workspace.default.dat139_ret")
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(1)"), [(1,)])
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(3)"), [(None,)])
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(5)"), [(12,)])
        expected = {0: "pyarrow.lib.ArrowInvalid: Failed to parse string: 'x' as a scalar of type int32",
                    2: "pyarrow.lib.ArrowTypeError: Expected integer, got bool",
                    4: "pyarrow.lib.ArrowInvalid: Integer value 1099511627776 not in range: -2147483648 to 2147483647"}
        for index, text in expected.items():
            kind, message = self.query([udf], "SELECT dc_udf_1(%d)" % index)
            self.assertEqual(kind, "function")
            self.assertEqual(message, "[UDF_USER_CODE_ERROR.RESULT_CONVERSION] Execution of function workspace.default.dat139_ret failed. Consider changing the function to return a value "
                                      "that fits the return type.\n== Error ==\n" + text + "\nSQLSTATE: 39000")

    def test_decimal_return_keeps_declared_scale(self):
        udf = self.udf(argNames=["a"], params=["DECIMAL(10,2)"], returns="DECIMAL(10,2)", source="return a * 2")
        self.assertEqual(str(self.query([udf], "SELECT dc_udf_1(12.34::DECIMAL(10,2))")[0][0]), "24.68")

    def test_pandas_handler_error_and_conversion(self):
        source = "import pandas as pd\n\ndef h(it):\n    for s in it:\n        yield s.map(lambda v: 1 // v)\n"
        udf = self.udf(argNames=["x"], params=["INTEGER"], returns="BIGINT", source=source, style="pandas", handler="h", fullName="workspace.default.dat139_pdiv")
        self.assertEqual(self.query([udf], "SELECT dc_udf_1(x) FROM (VALUES (1),(2)) t(x)"), [(1,), (0,)])
        kind, message = self.query([udf], "SELECT dc_udf_1(x) FROM (VALUES (1),(0)) t(x)")
        self.assertEqual(kind, "function")
        self.assertTrue(message.startswith("[UDF_USER_CODE_ERROR.GENERIC] Execution of function workspace.default.dat139_pdiv failed.\n== Error ==\nZeroDivisionError"))
        self.assertIn('File "<udfbody>", line 6, in h', message)  # line 1 is `$$`: the first line of the body is 2
        self.assertTrue(message.endswith("SQLSTATE: 39000"))

    def test_full_name_is_validated(self):
        with self.assertRaises(duckdb_worker.QueryRefused):
            duckdb_worker.register_udfs(self.duckdb, self.connection, [self.udf(fullName="../etc/passwd")])
        with self.assertRaises(duckdb_worker.QueryRefused):
            duckdb_worker.register_udfs(self.duckdb, self.connection, [self.udf(params=["DECIMAL(39,2)"])])


if __name__ == "__main__":
    unittest.main()
