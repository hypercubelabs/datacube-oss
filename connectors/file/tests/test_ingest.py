"""File connector tests (DAT-38). Run on the runtime image, without network, such as the worker:

    --rm --network non --read-only --user 10001:10001 -v <connectors/file folder>:/c:ro -v <workers/python paste>:/w:ro \
        python@sha256:<adapter digest> python -I -B /c/tests/test_ingest.py

The file is given hostile: the cases here are those that the F2 plan listed (encoding invalid, giant line, brazilian separator and decimal,
broken quotes) plus schema change, repeated key and sample writing.
"""
import datetime
import decimal
import hashlib
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(HERE))), "workers", "python"))
sys.path.insert(0, "/w")  # workers/python folder assembly in test container
import ingest  # noqa: E402


def rule(name, kind="string", nullable=False, **extra):
    column = {"name": name, "type": kind, "nullable": nullable}
    if kind == "decimal":
        column["precision"] = extra.pop("precision", 12)
        column["scale"] = extra.pop("scale", 2)
    if kind == "timestamp":
        column["timezone"] = "UTC"
    return {"column": column, **extra}


def config(**over):
    base = {
        "format": "csv", "encoding": "utf-8", "separator": ";", "decimalSeparator": ",", "thousandsSeparator": ".", "dateFormat": "dd/mm/yyyy",
        "columns": [
            rule("pedido_id", source="Número do Pedido", pattern="^P-[0-9]{5}$"),
            rule("cliente_id"),
            rule("data_pedido", "date"),
            rule("valor", "decimal", exclusiveMin="0"),
            rule("status", allowed=["aberto", "entregue"]),
            rule("documento", nullable=True, sensitive=True),
        ],
        "dedupeKeys": ["pedido_id"],
    }
    base.update(over)
    return base


HEADER = "Número do Pedido;cliente_id;data_pedido;valor;status;documento"
GOOD = [
    "P-00001;C001;22/10/2026;1.234,50;aberto;12.345.678/0001-90",
    "P-00002;C002;23/10/2026;99,9;entregue;",
    "P-00003;C003;01/01/2026;10;aberto;98.765.432/0001-10",
]


def good_rows(first, count):
    """Valid and distinct lines: most good lines prevent the observed type of column from changing (the rule is by majority)."""
    return ["P-%05d;C001;22/10/2026;%d,50;aberto;" % (first + number, 10 + number) for number in range(count)]


def csv_bytes(lines, header=HEADER, eol="\n"):
    return (eol.join([header, *lines]) + eol).encode("utf-8")


class Base(unittest.TestCase):
    def setUp(self):
        self.written = []
        ingest.write_parquet = lambda name, columns, rows: self.written.append((name, columns, list(rows)))

    def feed(self, data, cfg=None, **extra):
        ingest.read_file = lambda name: data
        parameters = {"config": json.dumps(cfg or config()), **extra}
        return parameters


def analyze(data, cfg=None):
    ingest.read_file = lambda name: data
    return ingest.validate({"config": json.dumps(cfg or config())}, {})


class Leitura(Base):
    def test_csv_brasileiro_valido(self):
        report = analyze(csv_bytes(GOOD))
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"], {"total": 3, "accepted": 3, "quarantined": 0})
        self.assertIsNone(report["drift"])
        self.assertEqual([c["name"] for c in report["columns"]], ["pedido_id", "cliente_id", "data_pedido", "valor", "status", "documento"])
        self.assertEqual(report["columns"][3], {"name": "valor", "type": "decimal", "nullable": False, "precision": 12, "scale": 2})

    def test_valores_convertidos_no_load(self):
        data = csv_bytes(GOOD)
        parameters = self.feed(data)
        report = ingest.validate(parameters, {})
        ingest.load({**parameters, "dataset": "pedidos", "expected_digest": report["acceptedDigest"]}, {})
        name, columns, rows = self.written[0]
        self.assertEqual(name, "pedidos")
        self.assertEqual(rows[0], ["P-00001", "C001", datetime.date(2026, 10, 22), decimal.Decimal("1234.50"), "aberto", "12.345.678/0001-90"])
        self.assertEqual(rows[1][3], decimal.Decimal("99.90"))
        self.assertEqual(rows[1][5], None)
        self.assertEqual(rows[2][3], decimal.Decimal("10.00"))

    def test_digest_igual_para_o_mesmo_conteudo_e_diferente_se_muda_uma_linha(self):
        a = analyze(csv_bytes(GOOD))["acceptedDigest"]
        b = analyze(csv_bytes(GOOD, eol="\r\n"))["acceptedDigest"]
        c = analyze(csv_bytes([GOOD[0].replace("1.234,50", "1.234,51"), *GOOD[1:]]))["acceptedDigest"]
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_bom_utf8_e_latin1(self):
        with_bom = b"\xef\xbb\xbf" + csv_bytes(GOOD)
        self.assertEqual(analyze(with_bom)["rows"]["accepted"], 3)
        latin = csv_bytes(["P-00001;C001;22/10/2026;10;aberto;"], header=HEADER.replace("Número", "Número")).decode("utf-8").encode("latin-1")
        report = analyze(latin, config(encoding="iso-8859-1"))
        self.assertEqual(report["rows"]["accepted"], 1)

    def test_separador_virgula_e_decimal_ponto(self):
        cfg = config(separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd")
        data = ("Número do Pedido,cliente_id,data_pedido,valor,status,documento\nP-00001,C001,2026-10-22,1234.5,aberto,\n").encode()
        report = analyze(data, cfg)
        self.assertEqual(report["rows"], {"total": 1, "accepted": 1, "quarantined": 0})

    def test_cabecalho_com_caixa_diferente_e_valor_de_milhar_errado(self):
        lines = ["P-90001;C001;22/10/2026;12.34,5;aberto;", "P-90002;C001;22/10/2026;1234,5;aberto;"] + good_rows(1, 20)
        report = analyze(csv_bytes(lines, header=HEADER.replace("Número do Pedido", "número do pedido")))
        # "12.34,5" has the point of thousands out of place; "1234,5" without a thousand is accepted
        self.assertEqual(report["rows"], {"total": 22, "accepted": 21, "quarantined": 1})
        self.assertEqual(report["quarantine"][0]["reasons"], [{"column": "valor", "code": "valor_invalido"}])


class Quarentena(Base):
    def test_motivos_e_amostra_redigida(self):
        lines = [
            "P-00001;C001;22/10/2026;10;aberto;111.222.333/0001-44",   # ok
            "P-00002;C001;31/02/2026;10;aberto;999.888.777/0001-66",   # date missing
            "P-00003;C001;22/10/2026;abc;aberto;",                     # invalid number
            "P-00004;C001;22/10/2026;-5;aberto;",                      # outside the domain (exclusiveMin)
            "P-00005;C001;22/10/2026;10;cancelado;",                   # off the list
            "X-1;C001;22/10/2026;10;aberto;",                          # default
            ";C001;22/10/2026;10;aberto;",                             # empty key
            "P-00001;C009;22/10/2026;10;aberto;",                      # key repeated
            "P-00007;C001;22/10/2026;10;aberto",                       # columns less
        ]
        report = analyze(csv_bytes(lines))
        self.assertEqual(report["rows"], {"total": 9, "accepted": 1, "quarantined": 8})
        codes = {entry["line"]: entry["reasons"][0] for entry in report["quarantine"]}
        self.assertEqual(codes[3], {"column": "data_pedido", "code": "data_invalida"})
        self.assertEqual(codes[4], {"column": "valor", "code": "valor_invalido"})
        self.assertEqual(codes[5], {"column": "valor", "code": "valor_fora_do_dominio"})
        self.assertEqual(codes[6], {"column": "status", "code": "valor_fora_do_dominio"})
        self.assertEqual(codes[7], {"column": "pedido_id", "code": "formato_invalido"})
        self.assertEqual(codes[8], {"column": "pedido_id", "code": "campo_obrigatorio_ausente"})
        self.assertEqual(codes[9], {"column": "pedido_id", "code": "chave_duplicada"})
        self.assertEqual(codes[10], {"column": "(linha)", "code": "formato_invalido"})
        # sensitive column never shows value; extra column never enters
        text = json.dumps(report["quarantine"])
        for secret in ("999.888.777", "111.222.333"):
            self.assertNotIn(secret, text)
        self.assertEqual(report["quarantine"][0]["sample"]["documento"], "***")
        self.assertEqual(report["quarantine"][0]["sample"]["pedido_id"], "P-00002")

    def test_coluna_extra_do_arquivo_fica_fora_da_amostra(self):
        lines = ["P-00001;C001;22/10/2026;10;aberto;;SEGREDO-NA-COLUNA-EXTRA", "P-00002;C001;32/10/2026;10;aberto;;SEGREDO-2"] + [line + ";x" for line in good_rows(10, 20)]
        report = analyze(csv_bytes(lines, header=HEADER + ";observacao"))
        self.assertEqual(report["rows"]["quarantined"], 1)
        self.assertNotIn("SEGREDO", json.dumps(report["quarantine"]))
        self.assertEqual(set(report["quarantine"][0]["sample"]), {"pedido_id", "cliente_id", "data_pedido", "valor", "status", "documento"})

    def test_amostra_cortada_mas_contagem_exata(self):
        lines = ["P-%05d;C001;99/99/9999;10;aberto;" % number for number in range(1, 121)] + good_rows(1000, 600)
        cfg = config()
        cfg["limits"] = {"quarantineSample": 10}
        report = analyze(csv_bytes(lines), cfg)
        self.assertEqual(report["rows"]["quarantined"], 120)
        self.assertEqual(report["rows"]["accepted"], 600)
        self.assertEqual(len(report["quarantine"]), 10)

    def test_valor_longo_e_cortado_na_amostra(self):
        lines = ["P-00001;" + "x" * 5000 + ";99/99/9999;10;aberto;"] + good_rows(10, 20)
        report = analyze(csv_bytes(lines))
        self.assertEqual(report["rows"]["accepted"], 20)
        sample = report["quarantine"][0]["sample"]
        self.assertLessEqual(max(len(v) for v in sample.values() if v), ingest.SAMPLE_VALUE_CHARS)


class Hostil(Base):
    def test_encoding_invalido_recusa_o_arquivo(self):
        bad = csv_bytes(GOOD).replace(b"C001", b"C\xff\xfe1")
        report = analyze(bad)
        self.assertEqual(report["fatal"], "codificacao_invalida")
        self.assertEqual(report["rows"]["accepted"], 0)

    def test_byte_nulo_recusa_o_arquivo(self):
        self.assertEqual(analyze(csv_bytes(GOOD).replace(b"C001", b"C\x001"))["fatal"], "arquivo_invalido")

    def test_linha_gigante_vai_para_a_quarentena_sem_derrubar_o_resto(self):
        cfg = config()
        cfg["limits"] = {"maxLineChars": 200}
        giant = "P-00009;" + "A" * 100000 + ";22/10/2026;10;aberto;"
        report = analyze(csv_bytes([GOOD[0], giant, GOOD[1]]), cfg)
        self.assertEqual(report["rows"], {"total": 3, "accepted": 2, "quarantined": 1})
        self.assertEqual(report["quarantine"][0]["reasons"], [{"column": "(linha)", "code": "linha_grande_demais"}])
        self.assertEqual(report["quarantine"][0]["sample"], {})

    def test_aspas_quebradas_isolam_so_a_linha(self):
        lines = [GOOD[0], 'P-00005;"C001;22/10/2026;10;aberto;', GOOD[1]]
        report = analyze(csv_bytes(lines))
        self.assertEqual(report["rows"], {"total": 3, "accepted": 2, "quarantined": 1})
        self.assertEqual(report["quarantine"][0]["reasons"], [{"column": "(linha)", "code": "aspas_invalidas"}])

    def test_aspas_validas_com_separador_dentro(self):
        lines = ['P-00001;"C;001";22/10/2026;10;aberto;']
        report = analyze(csv_bytes(lines), config(columns=config()["columns"]))
        self.assertEqual(report["rows"]["accepted"], 1)

    def test_aspas_abertas_em_campo_multilinha_viram_uma_so_linha_de_quarentena(self):
        cfg = config(multilineFields=True)
        lines = [GOOD[0], 'P-00005;"C001;22/10/2026;10;aberto;'] + [GOOD[1].replace("P-00002", "P-1000%d" % number) for number in range(5)]
        report = analyze(csv_bytes(lines), cfg)
        # the open quote swallows the rest of the file: a quarantine line, never a loop or endless memory
        self.assertEqual(report["rows"]["accepted"], 1)
        self.assertEqual(report["rows"]["quarantined"], 1)
        self.assertEqual(report["quarantine"][0]["reasons"][0]["code"], "aspas_invalidas")

    def test_campo_multilinha_valido(self):
        cfg = config(multilineFields=True, columns=[rule("pedido_id"), rule("obs", nullable=True)], dedupeKeys=["pedido_id"], separator=",", decimalSeparator=".", thousandsSeparator="")
        data ='pedido_id,obs\nP1,"linha 1\nlinha 2"\nP2,x\n'.encode()
        report = analyze(data, cfg)
        self.assertEqual(report["rows"], {"total": 2, "accepted": 2, "quarantined": 0})

    def test_linhas_demais_recusa(self):
        cfg = config()
        cfg["limits"] = {"maxRows": 5}
        lines = ["P-%05d;C001;22/10/2026;10;aberto;" % number for number in range(1, 10)]
        self.assertEqual(analyze(csv_bytes(lines), cfg)["fatal"], "linhas_demais")

    def test_cabecalho_repetido_ou_vazio_ou_sem_chave(self):
        self.assertEqual(analyze(csv_bytes(GOOD, header=HEADER + ";valor"))["fatal"], "cabecalho_invalido")
        self.assertEqual(analyze(csv_bytes(GOOD, header=HEADER + ";"))["fatal"], "cabecalho_invalido")
        self.assertEqual(analyze(csv_bytes(GOOD, header=HEADER.replace("Número do Pedido", "outra_coluna")))["fatal"], "cabecalho_invalido")

    def test_arquivo_vazio_ou_so_com_cabecalho(self):
        self.assertEqual(analyze(b"")["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"\n\n  \n")["fatal"], "arquivo_invalido")
        report = analyze(csv_bytes([]))
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"], {"total": 0, "accepted": 0, "quarantined": 0})

    def test_celulas_estranhas_nao_derrubam(self):
        lines = ["P-90001;C001;22/10/2026;1e999;aberto;", "P-90002;C001;22/10/2026;" + "9" * 400 + ";aberto;", "P-90003;C001;٢٢/10/2026;10;aberto;", "P-90004;C001;22/10/2026;NaN;aberto;"] + good_rows(10, 40)
        report = analyze(csv_bytes(lines))
        self.assertEqual(report["rows"], {"total": 44, "accepted": 40, "quarantined": 4})

    def test_sem_chave_nao_deduplica_e_aceita_coluna_anulavel(self):
        lines = [
            "P-00001;C001;22/10/2026;10;aberto;",
            "P-00001;C001;22/10/2026;10;aberto;",
        ]
        report = analyze(csv_bytes(lines), config(dedupeKeys=[]))
        self.assertEqual(report["rows"], {"total": 2, "accepted": 2, "quarantined": 0})
        # Without the field, it also applies (optional dedupeKeys contract).
        cfg = config()
        del cfg["dedupeKeys"]
        self.assertEqual(analyze(csv_bytes(lines), cfg)["rows"]["accepted"], 2)

    def test_hash_do_arquivo_conferido(self):
        data = csv_bytes(GOOD)
        parameters = self.feed(data, file_sha256=hashlib.sha256(data).hexdigest())
        ingest.validate(parameters, {})
        parameters["file_sha256"] = "0" * 64
        with self.assertRaises(ValueError):
            ingest.validate(parameters, {})

    def test_configuracao_invalida_e_erro_da_funcao(self):
        ingest.read_file = lambda name: csv_bytes(GOOD)
        for bad in (config(separator=";;"), config(dedupeKeys=["inexistente"]), config(thousandsSeparator=",", decimalSeparator=","), config(columns=[])):
            with self.assertRaises(ValueError):
                ingest.validate({"config": json.dumps(bad)}, {})


class MudancaDeSchema(Base):
    def test_coluna_nova_e_compativel(self):
        lines = [line + ";nota boa" for line in GOOD]
        report = analyze(csv_bytes(lines, header=HEADER + ";Observação do Cliente"))
        self.assertEqual(report["drift"]["changes"], [{"column": "Observacao_do_Cliente", "kind": "coluna_nova", "before": None, "after": "string", "compatible": True}])
        extra = report["columns"][-1]
        self.assertEqual(extra, {"name": "Observacao_do_Cliente", "type": "string", "nullable": True})
        self.assertEqual(report["rows"]["accepted"], 3)

    def test_tipo_alterado_e_coluna_ausente_sao_incompativeis(self):
        header = "Número do Pedido;cliente_id;data_pedido;valor;status"  # no document
        lines = ["P-00001;C001;22/10/2026;dez reais;aberto", "P-00002;C001;23/10/2026;vinte reais;aberto"]
        report = analyze(csv_bytes(lines, header=header))
        kinds = {change["column"]: (change["kind"], change["after"], change["compatible"]) for change in report["drift"]["changes"]}
        self.assertEqual(kinds["valor"], ("tipo_alterado", "string", False))
        self.assertEqual(kinds["documento"], ("coluna_ausente", None, False))
        self.assertNotIn("documento", [column["name"] for column in report["columns"]])
        self.assertEqual([c["type"] for c in report["columns"] if c["name"] == "valor"], ["string"])
        self.assertEqual(report["rows"]["accepted"], 2)

    def test_inteiro_em_coluna_decimal_nao_e_mudanca(self):
        lines = ["P-00001;C001;22/10/2026;10;aberto;", "P-00002;C001;22/10/2026;20;aberto;"]
        self.assertIsNone(analyze(csv_bytes(lines))["drift"])

    def test_poucos_valores_ruins_nao_mudam_o_tipo(self):
        lines = ["P-%05d;C001;22/10/2026;%d;aberto;" % (number, number) for number in range(1, 10)] + ["P-00099;C001;22/10/2026;oito;aberto;"]
        report = analyze(csv_bytes(lines))
        self.assertIsNone(report["drift"])
        self.assertEqual(report["rows"]["quarantined"], 1)

    def test_metade_ruim_em_tabela_nova_vai_para_quarentena_sem_drift(self):
        lines = ["P-00004;C001;22/10/2026;10,00;aberto;", "P-00005;C001;22/10/2026;invalido;aberto;"]
        report = analyze(csv_bytes(lines))
        self.assertIsNone(report["drift"])
        self.assertEqual(report["rows"], {"total": 2, "accepted": 1, "quarantined": 1})


class Parquet(Base):
    def ndjson(self, columns, rows):
        lines = [json.dumps({"columns": columns})] + [json.dumps(row) for row in rows]
        return ("\n".join(lines) + "\n").encode()

    def cfg(self):
        return config(format="parquet", columns=[rule("pedido_id"), rule("valor", "decimal"), rule("data_pedido", "date", nullable=True)], dedupeKeys=["pedido_id"])

    COLUMNS = [{"name": "pedido_id", "type": "string", "nullable": False}, {"name": "valor", "type": "decimal", "nullable": False, "precision": 10, "scale": 2}, {"name": "data_pedido", "type": "date", "nullable": True}]

    def test_linhas_tipadas(self):
        rows = [["P1", "10.50", "2026-10-22"], ["P2", "7.00", None], ["P1", "1.00", None]]
        report = analyze(self.ndjson(self.COLUMNS, rows), self.cfg())
        self.assertEqual(report["rows"], {"total": 3, "accepted": 2, "quarantined": 1})
        self.assertEqual(report["quarantine"][0]["reasons"], [{"column": "pedido_id", "code": "chave_duplicada"}])

    def test_valores_chegam_com_o_tipo_certo_ao_load(self):
        rows = [["P1", "10.5", "2026-10-22"], ["P2", "7", None]]
        parameters = self.feed(self.ndjson(self.COLUMNS, rows), self.cfg())
        report = ingest.validate(parameters, {})
        ingest.load({**parameters, "dataset": "pedidos", "expected_digest": report["acceptedDigest"]}, {})
        self.assertEqual(self.written[0][2], [["P1", decimal.Decimal("10.50"), datetime.date(2026, 10, 22)], ["P2", decimal.Decimal("7.00"), None]])

    def test_tipo_diferente_no_parquet_e_mudanca_de_schema(self):
        columns = [self.COLUMNS[0], {"name": "valor", "type": "string", "nullable": False}, self.COLUMNS[2]]
        report = analyze(self.ndjson(columns, [["P1", "dez", None]]), self.cfg())
        self.assertEqual(report["drift"]["changes"][0]["kind"], "tipo_alterado")

    def test_nulo_em_coluna_obrigatoria_e_celula_de_tipo_errado(self):
        rows = [["P1", None, None], ["P2", "10.00", "nao e data"], ["P3", "3.00", None], ["P4", "4.00", None]]
        report = analyze(self.ndjson(self.COLUMNS, rows), self.cfg())
        self.assertEqual(report["rows"], {"total": 4, "accepted": 2, "quarantined": 2})
        self.assertEqual([entry["reasons"][0]["code"] for entry in report["quarantine"]], ["campo_obrigatorio_ausente", "formato_invalido"])

    def test_ndjson_corrompido(self):
        self.assertEqual(analyze(b"nao e json\n", self.cfg())["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"", self.cfg())["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(self.ndjson([{"name": "x", "type": "geometry", "nullable": True}], []), self.cfg())["fatal"], "cabecalho_invalido")


class Carga(Base):
    def test_carga_completa_do_novo_arquivo_sem_mesclar_chaves_anteriores(self):
        for lines in (GOOD, [GOOD[0], GOOD[1].replace('99,9', '222,2'), GOOD[2].replace('P-00003', 'P-00004')]):
            parameters = self.feed(csv_bytes(lines))
            report = ingest.validate(parameters, {})
            ingest.load({**parameters, 'dataset': 'pedidos', 'expected_digest': report['acceptedDigest']}, {})
        rows = self.written[-1][2]
        self.assertEqual([row[0] for row in rows], ['P-00001', 'P-00002', 'P-00004'])
        self.assertEqual(rows[1][3], decimal.Decimal('222.20'))

    def test_load_confere_o_digest_validado(self):
        data = csv_bytes(GOOD)
        parameters = self.feed(data)
        with self.assertRaises(ValueError):
            ingest.load({**parameters, "dataset": "pedidos", "expected_digest": "sha256:" + "0" * 64}, {})
        self.assertEqual(self.written, [])

    def test_load_de_arquivo_recusado_falha(self):
        parameters = self.feed(b"\xff\xfe\x00")
        with self.assertRaises(ValueError):
            ingest.load({**parameters, "dataset": "pedidos", "expected_digest": "sha256:" + "0" * 64}, {})

    def test_load_grava_parquet_de_verdade(self):
        import dcparquet
        data = csv_bytes(GOOD)
        parameters = self.feed(data)
        report = ingest.validate(parameters, {})
        with tempfile.TemporaryDirectory() as directory:
            def real_write(name, columns, rows):
                return dcparquet.write(os.path.join(directory, name + ".parquet"), columns, rows)
            ingest.write_parquet = real_write
            result = ingest.load({**parameters, "dataset": "pedidos", "expected_digest": report["acceptedDigest"]}, {})
            size = os.path.getsize(os.path.join(directory, "pedidos.parquet"))
        self.assertGreater(size, 100)
        self.assertEqual(result["rows"]["accepted"], 3)

    def test_timestamp_booleano_e_inteiro(self):
        cfg = config(columns=[rule("id", "integer"), rule("ok", "boolean"), rule("quando", "timestamp")], dedupeKeys=["id"], dateFormat="yyyy-mm-dd", decimalSeparator=".", thousandsSeparator="", separator=",")
        data = ("id,ok,quando\n1,sim,2026-10-22 10:30:00\n2,não,2026-10-22T10:30:00-03:00\n3,talvez,2026-10-22\n" + "".join("%d,sim,2026-10-22\n" % number for number in range(4, 40))).encode()
        parameters = self.feed(data, cfg)
        report = ingest.validate(parameters, {})
        self.assertEqual(report["rows"], {"total": 39, "accepted": 38, "quarantined": 1})
        ingest.load({**parameters, "dataset": "t", "expected_digest": report["acceptedDigest"]}, {})
        rows = self.written[0][2]
        self.assertIs(rows[0][1], True)
        self.assertIs(rows[1][1], False)
        self.assertEqual(rows[1][2], datetime.datetime(2026, 10, 22, 13, 30, tzinfo=datetime.timezone.utc))


class LinhaDeslocada(Base):
    """Cell plus or minus moves columns: the value of a sensitive or prohibited column may fall into a permitted column. Without sample, only the reason and the line."""

    def cfg(self):
        return config(
            separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd",
            columns=[rule("nome"), rule("cpf", sensitive=True), rule("status", allowed=["ativo", "inativo"]), rule("margem", nullable=True)], dedupeKeys=["nome"],
        )

    def lines_report(self, lines):
        data = ("nome,cpf,status,margem\n" + "".join(line + "\n" for line in lines)).encode()
        return analyze(data, self.cfg())

    def test_virgula_sem_aspas_nao_leva_o_cpf_para_outra_coluna(self):
        good = ["Ana%d,000.000.000-0%d,ativo,1" % (n, n % 10) for n in range(30)]
        report = self.lines_report(good + ["Silva, Jr,111.222.333-44,ativo,2", "Souza,222.333.444-55,ativo,3,sobra"])
        self.assertEqual(report["rows"], {"total": 32, "accepted": 30, "quarantined": 2})
        self.assertEqual([entry["sample"] for entry in report["quarantine"]], [{}, {}])
        self.assertEqual([entry["reasons"] for entry in report["quarantine"]], [[{"column": "(linha)", "code": "formato_invalido"}]] * 2)
        text = json.dumps(report)
        for secret in ("111.222.333-44", "222.333.444-55"):
            self.assertNotIn(secret, text)

    def test_celula_a_menos_tambem_nao_deixa_amostra(self):
        good = ["Ana%d,000.000.000-0%d,ativo,1" % (n, n % 10) for n in range(30)]
        report = self.lines_report(good + ["Silva,111.222.333-44"])
        self.assertEqual(report["quarantine"][0]["sample"], {})
        self.assertNotIn("111.222", json.dumps(report))

    def test_linha_com_a_largura_certa_continua_com_amostra_so_das_colunas_declaradas(self):
        good = ["Ana%d,000.000.000-0%d,ativo,1" % (n, n % 10) for n in range(30)]
        report = self.lines_report(good + ["Silva,111.222.333-44,suspenso,2"])
        self.assertEqual(report["quarantine"][0]["sample"], {"nome": "Silva", "cpf": "***", "status": "suspenso", "margem": "2"})

    def test_aspas_quebradas_e_linha_grande_continuam_sem_amostra(self):
        cfg = self.cfg()
        cfg["limits"] = {"maxLineChars": 200}
        good = "".join("Ana%d,000.000.000-0%d,ativo,1\n" % (n, n % 10) for n in range(30))
        data = ("nome,cpf,status,margem\n" + good + 'Silva,"111.222.333-44,ativo,2\n' + "Gigante," + "9" * 500 + ",ativo,1\n").encode()
        report = analyze(data, cfg)
        self.assertEqual([entry["sample"] for entry in report["quarantine"]], [{}, {}])
        self.assertNotIn("111.222", json.dumps(report))


class TamanhoDaSaida(Base):
    def cfg(self, limit):
        cfg = config(
            separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd",
            columns=[rule("a", "integer"), rule("b", "integer"), rule("c", "integer"), rule("d", "string", nullable=True), rule("e", "boolean", nullable=True)], dedupeKeys=["a"],
        )
        cfg["limits"] = {"maxOutputBytes": limit}
        return cfg

    def data(self, count):
        return ("a,b,c,d,e\n" + "".join("%d,1,2,%s,%s\n" % (n, "x" if n % 2 else "", "sim" if n % 3 else "") for n in range(count))).encode()

    def test_o_limite_superior_cobre_o_parquet_de_verdade(self):
        import dcparquet
        columns = [
            {"name": "a", "type": "integer", "nullable": False}, {"name": "s", "type": "string", "nullable": True}, {"name": "b", "type": "boolean", "nullable": True},
            {"name": "d", "type": "decimal", "nullable": False, "precision": 12, "scale": 2}, {"name": "t", "type": "timestamp", "nullable": True, "timezone": "UTC"},
            {"name": "dia", "type": "date", "nullable": False}, {"name": "bin", "type": "binary", "nullable": True},
        ]
        rows = [
            [n, ("ação %d" % n) if n % 2 else None, bool(n % 3) if n % 5 else None, decimal.Decimal("1.50") * n, datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc) if n % 2 else None,
             datetime.date(2026, 1, 1), b"\x00" * (n % 7) if n % 4 else None]
            for n in range(500)
        ]
        real = len(dcparquet.build(columns, rows))
        bound = ingest.parquet_size_bound(columns, rows)
        self.assertGreaterEqual(bound, real)
        self.assertLess(bound, real + 4096, "The limit is fair, not a loose ceiling")
        self.assertGreaterEqual(ingest.parquet_size_bound(columns, []), len(dcparquet.build(columns, [])))

    def test_csv_de_numeros_pequenos_perto_do_limite_do_arquivo_nao_cabe_na_saida(self):
        # Each integer of 1 character turns 8 bytes in Parquet without compression: the file fits the input limit and does not fit the output.
        data = self.data(45_000)
        self.assertLess(len(data), 1_048_576)
        report = analyze(data, self.cfg(1_000_000))
        self.assertEqual(report["fatal"], "saida_grande_demais")
        self.assertEqual(report["rows"]["accepted"], 0)
        self.assertIsNone(report["acceptedDigest"])

    def test_o_mesmo_arquivo_cabe_quando_o_orcamento_comporta_e_o_load_confere(self):
        data = self.data(45_000)
        report = analyze(data, self.cfg(4_000_000))
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"]["accepted"], 45_000)
        small = analyze(self.data(3_000), self.cfg(1_000_000))
        self.assertIsNone(small["fatal"])

    def test_sem_teto_configurado_nao_ha_recusa(self):
        cfg = self.cfg(1)
        del cfg["limits"]
        self.assertIsNone(analyze(self.data(100), cfg)["fatal"])


class PadraoDaColuna(Base):
    def test_o_padrao_vale_em_ascii_como_no_servidor(self):
        cfg = config(columns=[rule("codigo", pattern="^[A-Z]+\\d+$"), rule("v")], dedupeKeys=["codigo"], separator=",", decimalSeparator=".", thousandsSeparator="")
        data = "codigo,v\nAB12,x\nAB١٢,y\n".encode()  # Arabic-Indic digits are not \\d in JavaScript
        report = analyze(data, cfg)
        self.assertEqual(report["rows"], {"total": 2, "accepted": 1, "quarantined": 1})


class Json(Base):
    """JSON (DAT-147): JSON Lines and object array have seen the same as CSV; types by inference; nested and invalid go to quarantine."""

    def cfg(self):
        return {"format": "json", "encoding": "utf-8", "separator": ",", "decimalSeparator": ".", "thousandsSeparator": "", "dateFormat": "yyyy-mm-dd", "dedupeKeys": ["id"],
                "columns": [rule("id", "integer"), rule("nome"), rule("preco", "decimal"), rule("ativo", "boolean"), rule("dia", "date"), rule("quando", "timestamp")]}

    def test_jsonl_e_array_com_todos_os_tipos(self):
        lines = ['{"id": 1, "nome": "a", "preco": 12.50, "ativo": true, "dia": "2026-10-22", "quando": "2026-10-22T10:00:00Z"}',
                 '{"id": 2, "nome": "b", "preco": 3, "ativo": false, "dia": "2026-10-23", "quando": "2026-10-23T10:00:00Z"}']
        for data in (("\n").join(lines).encode(), ("[" + ",".join(lines) + "]").encode()):
            report = analyze(data, self.cfg())
            self.assertIsNone(report["fatal"])
            self.assertEqual(report["rows"], {"total": 2, "accepted": 2, "quarantined": 0})
            self.assertIsNone(report["drift"])

    def test_aninhado_invalido_e_chave_repetida_vao_para_a_quarentena(self):
        data = ('\n').join(['{"id": 1, "nome": "a", "preco": 1.5, "ativo": true, "dia": "2026-10-22", "quando": "2026-10-22T10:00:00Z"}', '{"id": 2, "nome": {"x": 1}}', 'isto nao e json',
                          '{"id": 1, "nome": "r", "preco": 1.5, "ativo": true, "dia": "2026-10-22", "quando": "2026-10-22T10:00:00Z"}']).encode()
        report = analyze(data, self.cfg())
        self.assertEqual(report["rows"], {"total": 4, "accepted": 1, "quarantined": 3})

    def test_coluna_nova_e_ausente_viram_mudanca_de_schema(self):
        data = b'{"id": 1, "nome": "a", "preco": 1.5, "ativo": true, "dia": "2026-10-22", "quando": "2026-10-22T10:00:00Z", "extra": "x"}\n'
        report = analyze(data, self.cfg())
        self.assertEqual([c["kind"] for c in report["drift"]["changes"]], ["coluna_nova"])



def column_letter(index):
    text = ""
    index += 1
    while index:
        index, rest = divmod(index - 1, 26)
        text = chr(65 + rest) + text
    return text


def xlsx_bytes(sheets, date1904=False, extra_parts=None, doctype=False):
    """.xlsx real sheet (OOXML), mounted with zipfile as Excel records: shared texts, date styles and a tab per item. Cell:

    str -> shared text; int/float/Decimal -> number; bool -> boolean; "date", serial) / ("datetime", serial) -> date style number;
    ("inline", text) -> line text; ("error", "#N/A") -> error; ("raw", "1E-3") -> recorded number as is; None -> missing
    cell. `rows` is a list of (line number, first column, cells) or lists (line 1, 2...; column A).
    """
    import io
    import zipfile
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    shared, index = [], {}
    def esc(text):
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    def cell(ref, value):
        if value is None:
            return ""
        if isinstance(value, bool):
            return '<c r="%s" t="b"><v>%d</v></c>' % (ref, int(value))
        if isinstance(value, (int, float, decimal.Decimal)):
            return '<c r="%s"><v>%s</v></c>' % (ref, value)
        if isinstance(value, str):
            if value not in index:
                index[value] = len(shared)
                shared.append(value)
            return '<c r="%s" t="s"><v>%d</v></c>' % (ref, index[value])
        kind, raw = value
        if kind == "date":
            return '<c r="%s" s="1"><v>%s</v></c>' % (ref, raw)
        if kind == "datetime":
            return '<c r="%s" s="2"><v>%s</v></c>' % (ref, raw)
        if kind == "custom":
            return '<c r="%s" s="3"><v>%s</v></c>' % (ref, raw)
        if kind == "inline":
            return '<c r="%s" t="inlineStr"><is><t>%s</t></is></c>' % (ref, esc(raw))
        if kind == "error":
            return '<c r="%s" t="e"><v>%s</v></c>' % (ref, esc(raw))
        return '<c r="%s"><v>%s</v></c>' % (ref, raw)
    parts = {}
    for number, (name, rows) in enumerate(sheets, start=1):
        xml_rows = []
        for position, row in enumerate(rows, start=1):
            line, first, cells = row if isinstance(row, tuple) else (position, 0, row)
            body = "".join(cell("%s%d" % (column_letter(first + i), line), value) for i, value in enumerate(cells))
            xml_rows.append('<row r="%d">%s</row>' % (line, body))
        prolog = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]>' if doctype else ""
        parts["xl/worksheets/sheet%d.xml" % number] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>%s<worksheet xmlns="%s"><sheetData>%s</sheetData></worksheet>' % (prolog, main, "".join(xml_rows))
    book_sheets = "".join('<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (esc(name), n, n) for n, (name, _) in enumerate(sheets, start=1))
    parts["xl/workbook.xml"] = '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="%s" xmlns:r="%s">%s<sheets>%s</sheets></workbook>' % (main, rel, '<workbookPr date1904="1"/>' if date1904 else "", book_sheets)
    rels = "".join('<Relationship Id="rId%d" Type="%s/worksheet" Target="worksheets/sheet%d.xml"/>' % (n, rel, n) for n in range(1, len(sheets) + 1))
    parts["xl/_rels/workbook.xml.rels"] = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">%s</Relationships>' % rels
    parts["xl/sharedStrings.xml"] = '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="%s">%s</sst>' % (main, "".join("<si><t>%s</t></si>" % esc(text) for text in shared))
    parts["xl/styles.xml"] = ('<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="%s"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/></numFmts>'
                              '<cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="164"/></cellXfs></styleSheet>') % main
    parts["[Content_Types].xml"] = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    parts["_rels/.rels"] = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'
    parts.update(extra_parts or {})
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, text in parts.items():
            archive.writestr(name, text if isinstance(text, bytes) else text.encode("utf-8"))
    return buffer.getvalue()


class Excel(Base):
    """.xlsx Sheet: a tab turns the table, the first line is not empty and each cell turns the text that would have in a CSV."""

    def cfg(self, **over):
        base = config(format="xlsx", separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd",
                      columns=[rule("pedido_id", source="Número do Pedido"), rule("valor", "decimal", precision=12, scale=2), rule("data_pedido", "date"),
                               rule("pago", "boolean", nullable=True), rule("quantidade", "integer", nullable=True), rule("obs", nullable=True)],
                      dedupeKeys=["pedido_id"])
        base.update(over)
        return base

    HEAD = ["Número do Pedido ", "valor", "data_pedido", "pago", "quantidade", "obs"]

    def test_aba_com_textos_numeros_datas_e_booleanos(self):
        data = xlsx_bytes([("Pedidos", [self.HEAD,
                                        ["P-1", 1234.5, ("date", 46317), True, 3, ("inline", "primeiro")],
                                        ["P-2", ("raw", "12.339999999999999"), ("date", 46318), False, None, ("error", "#N/A")],
                                        [None, None, None, None, None, None],
                                        ["P-3", 7, ("custom", 46319), None, 10, None]])])
        parameters = self.feed(data, self.cfg())
        report = ingest.validate(parameters, {})
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"], {"total": 3, "accepted": 3, "quarantined": 0})
        self.assertIsNone(report["drift"])
        ingest.load({**parameters, "dataset": "pedidos", "expected_digest": report["acceptedDigest"]}, {})
        _, _, rows = self.written[0]
        self.assertEqual(rows[0], ["P-1", decimal.Decimal("1234.50"), datetime.date(2026, 10, 22), True, 3, "primeiro"])
        # 12.339999999999999 is how Excel saves 12.34: worth the 15 digits it shows; error (#N/A) is empty.
        self.assertEqual(rows[1], ["P-2", decimal.Decimal("12.34"), datetime.date(2026, 10, 23), False, None, None])
        self.assertEqual(rows[2][1:3], [decimal.Decimal("7.00"), datetime.date(2026, 10, 24)])

    def test_tipos_inferidos_como_no_csv_para_coluna_nova(self):
        data = xlsx_bytes([("Pedidos", [self.HEAD + ["quando", "extra"],
                                        ["P-1", 1, ("date", 46317), True, 1, "", ("datetime", "46317.5"), "x"]])])
        report = analyze(data, self.cfg())
        changes = {change["column"]: change for change in report["drift"]["changes"]}
        self.assertEqual(set(changes), {"quando", "extra"})
        columns = {column["name"]: column for column in report["columns"]}
        self.assertEqual(columns["quando"]["type"], "timestamp")
        self.assertEqual(columns["extra"]["type"], "string")

    def test_escolha_da_aba_pelo_nome_e_aba_que_nao_existe(self):
        data = xlsx_bytes([("Resumo", [["Total"], [3]]), ("Vendas 2026", [self.HEAD, ["P-9", 5, ("date", 46317), True, 1, "a"]])])
        self.assertEqual(analyze(data, self.cfg(sheet="Vendas 2026"))["rows"]["accepted"], 1)
        self.assertEqual(analyze(data, self.cfg())["fatal"], "cabecalho_invalido")  # without chosen tab: the first ("Summary"), without table columns
        self.assertEqual(analyze(data, self.cfg(sheet="Não existe"))["fatal"], "arquivo_invalido")

    def test_tabela_que_comeca_na_coluna_b_e_celula_fora_do_cabecalho(self):
        data = xlsx_bytes([("Pedidos", [(2, 1, self.HEAD), (3, 1, ["P-1", 1, ("date", 46317), True, 1, "a"]),
                                        (4, 1, ["P-2", 2, ("date", 46317), True]),
                                        (5, 1, ["P-3", 3, ("date", 46317), True, 1, "a", "sobra"]),
                                        (6, 0, ["fora", "P-4", 4, ("date", 46317), True, 1, "a"])])])
        report = analyze(data, self.cfg())
        self.assertEqual(report["rows"], {"total": 4, "accepted": 2, "quarantined": 2})
        self.assertEqual([item["line"] for item in report["quarantine"]], [5, 6])  # the line number is Excel

    def test_calendario_1904_e_serial_60(self):
        data = xlsx_bytes([("P", [self.HEAD, ["P-1", 1, ("date", 44855), True, 1, "a"]])], date1904=True)
        parameters = self.feed(data, self.cfg())
        report = ingest.validate(parameters, {})
        ingest.load({**parameters, "dataset": "p", "expected_digest": report["acceptedDigest"]}, {})
        self.assertEqual(self.written[0][2][0][2], datetime.date(2026, 10, 22))
        self.assertEqual(ingest.xlsx_serial("60", False, "date"), "60")
        self.assertEqual(ingest.xlsx_serial("61", False, "date"), "1900-03-01")
        self.assertEqual(ingest.xlsx_serial("0.75", False, "time"), "18:00:00")
        self.assertEqual(ingest.xlsx_number("1E-3"), "0.001")
        self.assertEqual(ingest.xlsx_number("100"), "100")

    def test_arquivo_hostil_recusa_sem_derrubar(self):
        good = [("P", [self.HEAD, ["P-1", 1, ("date", 46317), True, 1, "a"]])]
        self.assertEqual(analyze(xlsx_bytes(good, doctype=True), self.cfg())["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"PK\x03\x04 isto nao e um zip", self.cfg())["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(csv_bytes(GOOD), self.cfg())["fatal"], "arquivo_invalido")
        bomb = xlsx_bytes(good, extra_parts={"xl/sharedStrings.xml": "<sst>" + "<si><t>a</t></si>" * 2_000_000 + "</sst>"})
        self.assertEqual(analyze(bomb, self.cfg())["fatal"], "arquivo_invalido")
        many = xlsx_bytes([("P", [self.HEAD] + [["P-%d" % n, n, ("date", 46317), True, 1, "a"] for n in range(30)])])
        self.assertEqual(analyze(many, self.cfg(limits={"maxRows": 10}))["fatal"], "linhas_demais")

    def test_configuracao_do_excel_nao_aceita_separadores_do_csv(self):
        with self.assertRaises(ValueError):
            analyze(xlsx_bytes([("P", [self.HEAD])]), self.cfg(decimalSeparator=","))
        with self.assertRaises(ValueError):
            analyze(csv_bytes(GOOD), config(sheet="P"))


# DAT-248 (ING-04): the other formats of the Create or modify table reference (TSV, text, XML and Avro).
def zigzag(value):
    value = (value << 1) ^ (value >> 63)
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def avro_bytes(schema, rows, encode, codec="null", sync=b"S" * 16, block_size=2):
    """Hand-mounted Avro container file: header with schema and codec, `block_size` object blocks and the sync marker."""
    import zlib
    meta = {"avro.schema": json.dumps(schema).encode(), "avro.codec": codec.encode()}
    head = b"Obj\x01" + zigzag(len(meta)) + b"".join(zigzag(len(k)) + k.encode() + zigzag(len(v)) + v for k, v in meta.items()) + zigzag(0) + sync
    body = b""
    for start in range(0, len(rows), block_size):
        chunk = rows[start:start + block_size]
        raw = b"".join(encode(row) for row in chunk)
        data = zlib.compress(raw)[2:-4] if codec == "deflate" else snappy_literal(raw) if codec == "snappy" else zstd_raw(raw) if codec == "zstandard" else raw
        body += zigzag(len(chunk)) + zigzag(len(data)) + data + sync
    return head + body


def snappy_varint(value):
    out = bytearray()
    while value >= 0x80:
        out.append(value & 0x7F | 0x80)
        value >>= 7
    return bytes(out) + bytes([value])


def snappy_literal(raw):
    """Snappy block valid only with literals (up to 256 bytes each) and the CRC32 big-endian that Avro puts at the end."""
    import zlib
    body = b"".join((bytes([(len(part) - 1) << 2]) if len(part) <= 60 else bytes([60 << 2, len(part) - 1])) + part for part in (raw[i:i + 256] for i in range(0, len(raw), 256)))
    return snappy_varint(len(raw)) + body + zlib.crc32(raw).to_bytes(4, "big")


def zstd_raw(raw):
    """Minimum and valid zstd frame: single segment, 4 bytes size and a raw block (what a compressor does with non-compressing data)."""
    return (0xFD2FB528).to_bytes(4, "little") + bytes([0xA0]) + len(raw).to_bytes(4, "little") + ((len(raw) << 3) | 1).to_bytes(3, "little") + raw


# Tables generated by the zstd of the Node library (zlib.zstdCompressSync, with verification sum) from ZSTD_SOURCES texts:
# "rows" at level 19 (literal Huffman and sequences with own FSE tables) and "skew" at level 3 (literal in four Huffman streams).
ZSTD_ROWS = (
    "KLUv/WQGJg0oANppEAwUwGc5QE79svf/UsokZUopdkfXByHBALgAuABfRy4PIXFQ6gh2PM5duaxzpFpNd7rUCNGDJI6Jzs29IwvrMSp3al46CrGCJMdkOnWuZGOK+pjqnZ4XmVA0GHR4"
    "7LS40m5OfXGqkmnFhSw0DQ4dX0fKCSeOse6iKk07F15oEpzDUe5QOeLCs/pLJZzKeIkSMgU9jr5D4RizV9erVMQp7TIVOoMfHVKdIC5mtV+vUDGm9GWsEIM1B7VDbhz9qgtRzTR+sQhF"
    "sHawHbIwOcxggHBQQDBgWICAYQAJBgcBcnLU1B1WPpJ0FD5ilHHFTHan51mTVecoKRNRh8THTOaNnbaMfRTLNKqnpCeiDBmP1TLVWNGm9VPWuenHEimioGHMw5epxBo23Y9lcW+thErE"
    "4YyPlwzFZOx4b2HFpHUJS8ThHlUZYoxGe6o/sWQWlZeEEDmG9qOVIWOcvWpfZNE4l6pkiOgz/B8iMhGxsO32JYtby5aMSFTjsOpBJDMTm9uXXoIVHhstMYm6YfsgZTbGNmUX9TSsCePI"
    "co1OneI7o8griMyIc2Rz3LWcjaK7SpVEXJHGiima0+xzy+UhUQ7XrrQkckSuYlWa4qzGm0o+FPVx/4oIKWLDcIVLU866m5WPGFWjW1UhIs3snFdcaCRm4jsqN6M6t62QpI0TbqqiiIZm"
    "Rr9H5I8osSutBEnegm5FScNxxrp3ktdE0V2SygTpnvlWCGlis+htyjtGsVxSZTKk+sqSCgqa8Wx6n3JZVNQNVjySWiNLFRyafbaQuyKFycFVPNFYM9U5yWVI4hRLRGNMz6tbnlxtfDcl"
    "UhREY9IbI5zHandZSg9Oea8rUgZxNFmNnTg1o9XLJPSJqft9RYRBMTPaMDkdN2uVSfTJTNXfEhGKoLE5bZwc2T5pOUj3ONV6SyKcoN1cSKOCQ56MWh7SvynpKxSJMchlmhodDr8YpTwH"
    "vTxFfYkis6DXPBsycqLmBZU99H6K8jJEVgdVzWKDxpmuG5Y/0qWmgt4YET+oYjYaNGcNhKyoIwCad/8O8+5Sy2aT5Ajo8W8GkR3T2qHKC9QSzpTv9WizjDQel+ImyA5XwY27Wimgb514"
    "REHqtSSwj5vJgxlFYsuDWrHzBqY/OQtqJL5bruNIX9ZV0elgdRDsv5HdKuc+4gdKWhf28lhB3XBFVJS3FLoh0DUTF/aPRPYLWWwfwb1uFNPdTglxSnP0cPe7v1PoFj+cNKtqD8uWZadY"
    "RuBYD5wywfmwLQy2wbHvNjBeMk8VmN0tOe5zEiTFfMsosL1AR0NCP7qOGT6w4yfWw1khxVFVBNvo2LdbAsP2wCfQjy5JIvcs0z943HN+bByYwirbaX2bsj2nQIR8j9Zhqx28YAC2+sIa"
    "47xWNZ16TXHwCeOl9Mu+Qh76jT8W6SjFnzY6bF32SyDfA/e+f6PxlOsrmDAIo+U7yKvBPH28ILFl6KdkbA01x3oveoR/ghyQeeZOj7OZD7/JVdXG+P7ZwPQnB/bIVW6p9l33hwd2OPaH"
    "g49dahccXphevf7VqjXjVIzwCw5KX7/7looBU2keunOV8Z9hHwccoAecGIknftKO+dNy9rUzEPLpGIdMcs+WjAsxam/VlUjIj9UHf9h4yYz/WG2zcl8hyUN72S+BfA+80dCJ12fvLWBO"
    "IEzZKm6gOnzxVLc1ALj1FwTc+ivCA737vVS6bKLrCjX5zEA="
)
ZSTD_SKEW = (
    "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"
)


def zstd_sources():
    rows = b"".join(f"row {i % 97},P-{i % 13},aberto,{(i * 7) % 1000}.50\n".encode() for i in range(400))
    skew, x = bytearray(), 12345
    for _ in range(4000):
        x = (x * 75 + 74) % 65537
        skew.append(b"etaoinshrdlucmfwyp  "[int((x % 400) ** 0.5)])
    return {"rows": rows, "skew": bytes(skew)}


def avro_string(text):
    data = text.encode()
    return zigzag(len(data)) + data


class OutrosFormatos(Base):
    def test_tsv_e_o_csv_com_tabulacao(self):
        lines = [line.replace(";", "\t") for line in GOOD]
        report = analyze(csv_bytes(lines, header=HEADER.replace(";", "\t")), config(separator="\t"))
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"]["accepted"], 3)

    def test_texto_cada_linha_e_um_registro_da_coluna_value(self):
        cfg = config(format="text", columns=[rule("value")], dedupeKeys=[], separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd")
        data = "primeira linha, com vírgula\n\n\"segunda\" linha;\r\n".encode("utf-8")
        parameters = self.feed(data, cfg)
        report = ingest.validate(parameters, {})
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"], {"total": 2, "accepted": 2, "quarantined": 0})
        ingest.load({**parameters, "dataset": "t", "expected_digest": report["acceptedDigest"]}, {})
        self.assertEqual([row[0] for row in self.written[0][2]], ["primeira linha, com vírgula", '"segunda" linha;'])
        self.assertEqual(analyze(b"\n\n", cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze("caf\xe9\n".encode("latin-1"), cfg)["fatal"], "codificacao_invalida")
        self.assertIsNone(analyze("caf\xe9\n".encode("latin-1"), {**cfg, "encoding": "iso-8859-1"})["fatal"])

    XML_CFG = dict(format="xml", separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd", dedupeKeys=["pedido_id"],
                   columns=[rule("pedido_id", source="_id"), rule("valor", "decimal"), rule("data_pedido", "date"), rule("obs", nullable=True)])

    def test_xml_registros_sao_os_filhos_da_raiz(self):
        data = ("<?xml version='1.0' encoding='UTF-8'?><pedidos xmlns='urn:x'>"
                "<pedido id='P-1'><valor>10.50</valor><data_pedido>2026-10-22</data_pedido><obs>ok</obs></pedido>"
                "<pedido id='P-2'><valor>3</valor><data_pedido>2026-10-23</data_pedido></pedido>"
                "<pedido id='P-3'><valor>1</valor><valor>2</valor><data_pedido>2026-10-23</data_pedido></pedido>"
                "<pedido id='P-4'><valor><x>1</x></valor><data_pedido>2026-10-23</data_pedido></pedido>"
                "<resumo>ignorado</resumo></pedidos>").encode("utf-8")
        parameters = self.feed(data, config(**self.XML_CFG))
        report = ingest.validate(parameters, {})
        self.assertIsNone(report["fatal"])
        self.assertEqual(report["rows"], {"total": 4, "accepted": 2, "quarantined": 2})
        ingest.load({**parameters, "dataset": "x", "expected_digest": report["acceptedDigest"]}, {})
        self.assertEqual(self.written[0][2][0], ["P-1", decimal.Decimal("10.50"), datetime.date(2026, 10, 22), "ok"])
        self.assertIsNone(self.written[0][2][1][3])

    def test_xml_hostil_recusa_sem_derrubar(self):
        cfg = config(**self.XML_CFG)
        bomb = b"<?xml version='1.0'?><!DOCTYPE r [<!ENTITY a 'aaaa'><!ENTITY b '&a;&a;'>]><r><p id='1'><valor>&b;</valor></p></r>"
        self.assertEqual(analyze(bomb, cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"<r><p>", cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"<r/>", cfg)["fatal"], "arquivo_invalido")
        with self.assertRaises(ValueError):
            analyze(b"<r/>", config(**{**self.XML_CFG, "decimalSeparator": ","}))

    AVRO_SCHEMA = {"type": "record", "name": "Pedido", "fields": [
        {"name": "pedido_id", "type": "string"},
        {"name": "valor", "type": {"type": "bytes", "logicalType": "decimal", "precision": 12, "scale": 2}},
        {"name": "data_pedido", "type": {"type": "int", "logicalType": "date"}},
        {"name": "criado", "type": ["null", {"type": "long", "logicalType": "timestamp-millis"}]},
        {"name": "status", "type": {"type": "enum", "name": "Status", "symbols": ["aberto", "entregue"]}},
        {"name": "ativo", "type": "boolean"},
        {"name": "itens", "type": {"type": "array", "items": "string"}},
    ]}
    AVRO_CFG = dict(format="avro", separator=",", decimalSeparator=".", thousandsSeparator="", dateFormat="yyyy-mm-dd", dedupeKeys=["pedido_id"],
                    columns=[rule("pedido_id"), rule("valor", "decimal"), rule("data_pedido", "date"), rule("criado", "timestamp", nullable=True), rule("status"), rule("ativo", "boolean")])

    @staticmethod
    def avro_row(row):
        pedido, cents, day, created, status, active, items = row
        unscaled = cents.to_bytes(4, "big", signed=True)
        return (avro_string(pedido) + zigzag(len(unscaled)) + unscaled + zigzag(day) + (zigzag(0) if created is None else zigzag(1) + zigzag(created))
                + zigzag(status) + bytes([1 if active else 0]) + (zigzag(len(items)) + b"".join(avro_string(i) for i in items) + zigzag(0) if items else zigzag(0)))

    def test_avro_registro_com_tipos_logicos_e_deflate(self):
        rows = [("P-1", 1050, 20748, 1793577600000, 0, True, ["a", "b"]), ("P-2", -300, 20749, None, 1, False, []), ("P-3", 1, 20749, None, 0, True, [])]
        for codec in ("null", "deflate", "snappy", "zstandard"):
            self.written.clear()
            parameters = self.feed(avro_bytes(self.AVRO_SCHEMA, rows, self.avro_row, codec=codec), config(**self.AVRO_CFG))
            report = ingest.validate(parameters, {})
            self.assertIsNone(report["fatal"], codec)
            self.assertEqual(report["rows"], {"total": 3, "accepted": 3, "quarantined": 0})
            ingest.load({**parameters, "dataset": "a", "expected_digest": report["acceptedDigest"]}, {})
            first = self.written[0][2][0]
            self.assertEqual(first[:3], ["P-1", decimal.Decimal("10.50"), datetime.date(2026, 10, 22)])
            self.assertEqual(first[3], datetime.datetime(2026, 11, 2, 0, 0, tzinfo=datetime.timezone.utc))
            self.assertEqual(first[4:], ["aberto", True, '["a","b"]'])  # nested list turns text JSON (new column of file)
            self.assertEqual(self.written[0][2][1][1], decimal.Decimal("-3.00"))

    def test_avro_hostil_recusa_sem_derrubar(self):
        cfg = config(**self.AVRO_CFG)
        good = avro_bytes(self.AVRO_SCHEMA, [("P-1", 1, 1, None, 0, True, [])], self.avro_row)
        self.assertEqual(analyze(good[:-20], cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(good.replace(b"S" * 16, b"T" * 16, 1)[:-16] + b"U" * 16, cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(b"Obj\x02" + good[4:], cfg)["fatal"], "arquivo_invalido")
        self.assertEqual(analyze(avro_bytes(self.AVRO_SCHEMA, [("P-1", 1, 1, None, 0, True, [])], self.avro_row, codec="lz4"), cfg)["fatal"], "arquivo_invalido")
        # Snappy: back copy that overlaps ("abc" + 9 bytes copied from 3 behind); CRC exchanged, copy out of what has already come out and size larger than the limit refuse.
        import zlib
        whole = b"abc" * 4
        copied = snappy_varint(12) + bytes([2 << 2]) + b"abc" + bytes([(5 << 2) | 1, 3]) + zlib.crc32(whole).to_bytes(4, "big")
        self.assertEqual(ingest.snappy_block(copied, 100), whole)
        for bad in (copied[:-1] + bytes([copied[-1] ^ 1]), snappy_varint(12) + bytes([(5 << 2) | 1, 3]) + b"\0" * 4):
            with self.assertRaises(ValueError):
                ingest.snappy_block(bad, 100)
        with self.assertRaises(ValueError):
            ingest.snappy_block(copied, 11)
        self.assertEqual(analyze(avro_bytes("string", [], self.avro_row), cfg)["fatal"], "arquivo_invalido")

    def test_zstandard_quadros_reais_e_hostis(self):
        import base64
        sources = zstd_sources()
        for name, encoded in (("rows", ZSTD_ROWS), ("skew", ZSTD_SKEW)):
            frame = base64.b64decode("".join(encoded))
            self.assertEqual(ingest.zstd_decompress(frame, 1 << 20), sources[name], name)
            # Two straight frames and a jumpboard in the middle: the exit is concatenation.
            skip = (0x184D2A50).to_bytes(4, "little") + (3).to_bytes(4, "little") + b"xyz"
            self.assertEqual(ingest.zstd_decompress(frame + skip + frame, 1 << 20), sources[name] * 2, name)
            # Changed sum, cut frame and exit above the limit refuse (ValueError turns arquivo_invalido on Avro).
            for bad in (frame[:-1] + bytes([frame[-1] ^ 1]), frame[:-7], frame[:len(frame) // 2]):
                with self.assertRaises(ValueError, msg=name):
                    ingest.zstd_decompress(bad, 1 << 20)
            with self.assertRaises(ValueError, msg=name):
                ingest.zstd_decompress(frame, len(sources[name]) - 1)
        self.assertEqual(ingest.zstd_xxh64(b""), 0xEF46DB3751D8E999)
        raw = zstd_raw(b"abc")
        self.assertEqual(ingest.zstd_decompress(raw, 10), b"abc")
        magic = (0xFD2FB528).to_bytes(4, "little")
        hostile = (
            magic + bytes([0x21, 0x07]) + b"\x19\x00\x00abc",       # dictionary requested (id 7): no dictionary
            magic + bytes([0xA8]) + raw[5:],                         # reserved descriptor bit
            raw[:9] + (((3 << 3) | (3 << 1)) | 1).to_bytes(3, "little") + b"abc",  # reserved block type
            raw[:9] + (((200000 << 3) | (1 << 1)) | 1).to_bytes(3, "little") + b"a",  # RLE block above 128 KiB
            b"\x00" * 8,                                              # is not zstd
        )
        for bad in hostile:
            with self.assertRaises(ValueError):
                ingest.zstd_decompress(bad, 1 << 20)
        with self.assertRaises(ValueError):
            ingest.zstd_decompress(magic + bytes([0x20, 0xFF]) + ((1 << 3) | (1 << 1) | 1).to_bytes(3, "little") + b"a", 10)  # declared size above the limit
        cfg = config(**self.AVRO_CFG)
        good = avro_bytes(self.AVRO_SCHEMA, [("P-1", 1, 1, None, 0, True, [])], self.avro_row, codec="zstandard")
        self.assertIsNone(analyze(good, cfg)["fatal"])
        self.assertEqual(analyze(good.replace(magic, b"\x00" * 4, 1), cfg)["fatal"], "arquivo_invalido")


if __name__ == "__main__":
    unittest.main()
