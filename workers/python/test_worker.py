"""Worker tests (spin inside runtime image, no network): protocol, type conversion and output codes. Docker run

    --rm --init --network none --read-only --user 10001:10001 -v <pasta workers/python>:/w:ro \
        python@sha256:<digest adaptive> python -I -B -m unitest discover -s /w -p "test_*.py"
"""
import base64
import datetime
import decimal
import hashlib
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import worker  # noqa: E402

OK_SOURCE = "def main(p, s):\n    return 1\n"
BURN = "    while True:\n        sum(range(100000))\n"


def sem_erro(out):
    """The stdout of a function failure: empty, or only the error line with the exception class (never message). Returns the void of the same type."""
    text = out.decode() if isinstance(out, bytes) else out
    if text.strip():
        error = json.loads(text.strip())
        assert error["ok"] is False and error["error"]["class"] == "function" and error["error"]["message"].startswith("The function raised "), text
    return out[:0]


def frame(job):
    body = json.dumps(job).encode()
    return str(len(body)).encode() + b"\n" + body


def job(source, parameters=None, secrets=None, entrypoint="main", **limits):
    return {
        "v": 1, "source": source, "entrypoint": entrypoint, "parameters": parameters or {}, "secrets": secrets or {},
        "limits": {"cpuSeconds": 5, "outputBytes": 4096, "fileBytes": 1 << 20, **limits},
    }


def run(stdin):
    process = subprocess.run([sys.executable, "-I", "-B", os.path.join(HERE, "worker.py")], input=stdin, capture_output=True, timeout=60)
    return process.returncode, process.stdout.decode(), process.stderr.decode()


def result_of(stdout):
    return json.loads(stdout.strip().splitlines()[-1])


class Tipos(unittest.TestCase):
    def test_valores_tipados(self):
        self.assertEqual(worker.typed({"type": "string", "value": "a"}), "a")
        self.assertEqual(worker.typed({"type": "integer", "value": "-12"}), -12)
        self.assertEqual(worker.typed({"type": "decimal", "value": "12345678901234567890.25"}), decimal.Decimal("12345678901234567890.25"))
        self.assertIs(worker.typed({"type": "boolean", "value": True}), True)
        self.assertEqual(worker.typed({"type": "timestamp", "value": "2026-10-22T12:00:00Z", "timezone": "UTC"}), datetime.datetime(2026, 10, 22, 12, 0, tzinfo=datetime.timezone.utc))
        self.assertEqual(worker.typed({"type": "date", "value": "2026-10-22"}), datetime.date(2026, 10, 22))
        self.assertEqual(worker.typed({"type": "binary", "encoding": "base64", "value": base64.b64encode(b"\x00\x01").decode()}), b"\x00\x01")
        self.assertEqual(worker.typed({"type": "geometry", "value": "POINT(1 2)"}), "POINT(1 2)")
        self.assertIsNone(worker.typed({"type": "null", "value": None}))
        with self.assertRaises(ValueError):
            worker.typed({"type": "desconhecido", "value": 1})


class Protocolo(unittest.TestCase):
    def test_sucesso_devolve_a_linha_final_e_converte_parametros(self):
        code, out, _ = run(frame(job("def main(p, s):\n    return {'soma': p['n'] + 1, 'segredo': s['chave'], 'dec': str(p['d'])}\n", {"n": {"type": "integer", "value": "41"}, "d": {"type": "decimal", "value": "1.50"}}, {"chave": "valor"})))
        self.assertEqual(code, 0)
        self.assertEqual(result_of(out), {"v": 1, "ok": True, "result": {"soma": 42, "segredo": "valor", "dec": "1.50"}, "files": []})

    def test_print_da_funcao_nao_forja_a_linha_do_protocolo(self):
        code, out, err = run(frame(job("def main(p, s):\n    print('{\"v\":1,\"ok\":true,\"result\":\"forjado\"}')\n    return 'verdadeiro'\n")))
        self.assertEqual(code, 0)
        self.assertEqual(result_of(out)["result"], "verdadeiro")
        self.assertNotIn("forjado", out)
        self.assertIn("forjado", err)

    def test_erro_da_funcao_e_10_e_a_mensagem_nao_sai(self):
        code, out, err = run(frame(job("def main(p, s):\n    raise ValueError('senha-secreta-123')\n")))
        self.assertEqual(code, worker.EXIT_USER)
        self.assertNotIn("senha-secreta-123", err)
        self.assertNotIn("senha-secreta-123", out)
        self.assertIn("ValueError", err)
        # The reason that goes up to the user is just the exception class, never the message.
        self.assertEqual(result_of(out), {"v": 1, "ok": False, "error": {"class": "function", "message": "The function raised ValueError."}})

    def test_classe_dinamica_nao_carrega_dado_no_nome(self):
        code, out, err = run(frame(job("def main(p, s):\n    raise type('Seg senha-secreta-123', (Exception,), {})()\n")))
        self.assertEqual(code, worker.EXIT_USER)
        self.assertNotIn("senha-secreta-123", err)
        self.assertNotIn("senha-secreta-123", out)
        self.assertEqual(result_of(out), {"v": 1, "ok": False, "error": {"class": "function", "message": "The function raised Exception."}})

    def test_funcao_que_tenta_sair_com_sucesso_nao_passa(self):
        code, out, _ = run(frame(job("import sys\ndef main(p, s):\n    sys.exit(0)\n")))
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, ""))

    def test_entrypoint_ausente_ou_nao_chamavel(self):
        self.assertEqual(run(frame(job("x = 1\n")))[0], worker.EXIT_USER)
        self.assertEqual(run(frame(job("main = 3\n")))[0], worker.EXIT_USER)

    def test_resultado_nao_serializavel_e_erro_da_funcao(self):
        self.assertEqual(run(frame(job("def main(p, s):\n    return {1, 2}\n")))[0], worker.EXIT_USER)
        self.assertEqual(run(frame(job("def main(p, s):\n    return float('nan')\n")))[0], worker.EXIT_USER)

    def test_resultado_maior_que_o_limite_e_11(self):
        code, out, _ = run(frame(job("def main(p, s):\n    return 'x' * 10000\n", outputBytes=1024)))
        self.assertEqual((code, out), (worker.EXIT_OUTPUT, ""))

    def test_memoria_esgotada_pela_propria_funcao_e_14(self):
        code, _, _ = run(frame(job("def main(p, s):\n    raise MemoryError\n")))
        self.assertEqual(code, worker.EXIT_MEMORY)

    def test_job_invalido_e_12(self):
        for stdin in (b"", b"abc\n{}", b"5\n{}", b"3\n{}x", frame({"v": 2}), frame({"v": 1, "source": 3, "entrypoint": "main"}), b"99999999\n{}", frame(job(OK_SOURCE, cpuSeconds=0)),
                      frame({**job(OK_SOURCE), "parameters": []}), frame({**job(OK_SOURCE), "secrets": "x"})):
            self.assertEqual(run(stdin)[0], worker.EXIT_JOB, stdin[:30])

    def test_parametro_que_nao_converte_e_erro_da_funcao_nao_do_dispatcher(self):
        for item in (
            {"type": "xyz", "value": 1},
            {"type": "integer", "value": "9" * 5000},  # above Python digit limit; pass schema
            {"type": "integer", "value": "abc"},
            {"type": "timestamp", "value": "2026-10-22T12:00:60Z", "timezone": "UTC"},  # second 60 passes in schema
            {"type": "date", "value": "2026-13-45"},
            {"type": "decimal", "value": "não é número"},
            {"type": "binary", "encoding": "base64", "value": "###"},
            {"type": "string"},
        ):
            code, out, _ = run(frame(job(OK_SOURCE, {"p": item})))
            self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, ""), item)

    def test_funcao_que_encerra_o_processo_sem_resultado_nao_forja_sucesso(self):
        code, out, _ = run(frame(job("import os\ndef main(p, s):\n    os._exit(0)\n")))
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, ""))
        # Writing a direct protocol line in descriptor 1 and leaving "well" also does not become successful: the code is 10.
        source = "import os\ndef main(p, s):\n    os.write(1, b'{\"v\":1,\"ok\":true,\"result\":\"forjado\"}\\n')\n    os._exit(0)\n"
        code, _, _ = run(frame(job(source)))
        self.assertEqual(code, worker.EXIT_USER)

    def test_autoextermino_e_sinal_da_funcao_nao_sao_infra(self):
        for body in ("os.kill(os.getpid(), signal.SIGKILL)", "os.kill(os.getpid(), signal.SIGSEGV)", "os.abort()"):
            code, out, _ = run(frame(job("import os, signal\ndef main(p, s):\n    " + body + "\n")))
            self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, ""), body)

    def test_cpu_esgotada_e_15_mesmo_se_a_funcao_ignora_o_sinal(self):
        code, out, _ = run(frame(job("def main(p, s):\n" + BURN, cpuSeconds=1)))
        self.assertEqual((code, out), (worker.EXIT_CPU, ""))
        code, out, _ = run(frame(job("import signal\ndef main(p, s):\n    signal.signal(signal.SIGXCPU, signal.SIG_IGN)\n" + BURN, cpuSeconds=1)))
        self.assertEqual((code, out), (worker.EXIT_CPU, ""))

    def test_neto_vivo_nao_segura_o_resultado(self):
        source = "import os, time\ndef main(p, s):\n    if os.fork() == 0:\n        time.sleep(30)\n        os._exit(0)\n    return 'pronto'\n"
        started = time.monotonic()
        # Popen (and not run): the grandson inherits stdout and would hold the pipe; what matters is the worker's PROCESSO finish soon.
        process = subprocess.Popen([sys.executable, "-I", "-B", os.path.join(HERE, "worker.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            process.stdin.write(frame(job(source)))
            process.stdin.close()
            line = process.stdout.readline()
            self.assertEqual(process.wait(timeout=10), 0)
            self.assertEqual(json.loads(line)["result"], "pronto")
            self.assertLess(time.monotonic() - started, 10)
        finally:
            os.killpg(process.pid, signal.SIGKILL)
            process.stdout.close()

    def test_limites_de_processo_sao_aplicados(self):
        code, out, _ = run(frame(job("import resource\ndef main(p, s):\n    return [resource.getrlimit(resource.RLIMIT_CPU), resource.getrlimit(resource.RLIMIT_FSIZE), resource.getrlimit(resource.RLIMIT_CORE)]\n", cpuSeconds=3, fileBytes=2048)))
        self.assertEqual(code, 0)
        self.assertEqual(result_of(out)["result"], [[3, 4], [2048, 2048], [0, 0]])


class Veredito(unittest.TestCase):
    limits = {"cpuSeconds": 2}

    def test_codigos_de_saida_do_filho(self):
        v = worker.verdict
        self.assertEqual(v(0, 0.1, self.limits, 0), worker.EXIT_OK)
        self.assertEqual(v(11, 0.1, self.limits, 0), worker.EXIT_OUTPUT)
        self.assertEqual(v(14, 0.1, self.limits, 0), worker.EXIT_MEMORY)
        # The 15 of the son is preserved as a CPU burst since the #124 (DAT-110/DAT-120), as the 11 and 14; the actual proof
        # is workers/dispatcher/test/docker/runtime-versions.test.ts ("the supervisor preserves code 15").
        self.assertEqual(v(15, 0.1, self.limits, 0), worker.EXIT_CPU)
        # Any other output code is from the function (never 12, which is dispatcher failure).
        for code in (1, 3, 10, 12, 13, 16, 137):
            self.assertEqual(v(code, 0.1, self.limits, 0), worker.EXIT_USER, code)

    def test_sinais(self):
        v = worker.verdict
        self.assertEqual(v(-signal.SIGXCPU, 2.0, self.limits, 0), worker.EXIT_CPU)
        # SIGKILL: memory loss (cgroup counter up) wins; then CPU time; otherwise it is the function itself.
        self.assertEqual(v(-signal.SIGKILL, 0.1, self.limits, 1), worker.EXIT_MEMORY)
        self.assertEqual(v(-signal.SIGKILL, 0.1, self.limits, 3), worker.EXIT_MEMORY)
        self.assertEqual(v(-signal.SIGKILL, 2.5, self.limits, 0), worker.EXIT_CPU)
        self.assertEqual(v(-signal.SIGKILL, 2.0, self.limits, None), worker.EXIT_CPU)
        self.assertEqual(v(-signal.SIGKILL, 0.1, self.limits, 0), worker.EXIT_USER)
        self.assertEqual(v(-signal.SIGKILL, 0.1, self.limits, None), worker.EXIT_USER)
        self.assertEqual(v(-signal.SIGSEGV, 0.1, self.limits, 0), worker.EXIT_USER)

    def test_contador_de_oom_do_cgroup(self):
        with tempfile.TemporaryDirectory() as folder:
            v2 = os.path.join(folder, "memory.events")
            v1 = os.path.join(folder, "memory.oom_control")
            with open(v2, "w") as handle:
                handle.write("low 0\nhigh 0\nmax 12\noom 3\noom_kill 2\noom_group_kill 0\n")
            with open(v1, "w") as handle:
                handle.write("oom_kill_disable 0\nunder_oom 0\noom_kill 5\n")
            self.assertEqual(worker.oom_kills((v2, v1)), 2)
            self.assertEqual(worker.oom_kills((os.path.join(folder, "nao-existe"), v1)), 5)
            self.assertIsNone(worker.oom_kills((os.path.join(folder, "nao-existe"),)))
            with open(v2, "w") as handle:
                handle.write("oom_kill lixo\n")
            self.assertIsNone(worker.oom_kills((v2,)))
        # In the actual container the counter usually exists; the value doesn't matter here.
        count = worker.oom_kills()
        self.assertTrue(count is None or count >= 0)


def run_raw(stdin):
    process = subprocess.run([sys.executable, "-I", "-B", os.path.join(HERE, "worker.py")], input=stdin, capture_output=True, timeout=60)
    return process.returncode, process.stdout, process.stderr.decode()


def parse_output(stdout):
    """FILE frames and end line, as the dispatcher reads them: (files {name: bytes}, final document)."""
    files, pos = {}, 0
    while stdout.startswith(b"FILE ", pos):
        end = stdout.index(b"\n", pos)
        _, name, size = stdout[pos:end].split(b" ")
        start = end + 1
        files[name.decode()] = stdout[start:start + int(size)]
        assert stdout[start + int(size):start + int(size) + 1] == b"\n"
        pos = start + int(size) + 1
    return files, json.loads(stdout[pos:])


AGREGAR = (
    "def main(p, s):\n"
    "    linhas = read_dataset(p['entrada'])\n"
    "    totais = {}\n"
    "    for linha in linhas:\n"
    "        totais[linha['regiao']] = totais.get(linha['regiao'], 0) + linha['valor']\n"
    "    colunas = [{'name': 'regiao', 'type': 'string', 'nullable': False}, {'name': 'total', 'type': 'integer', 'nullable': False}]\n"
    "    write_parquet(p['saida'], colunas, sorted(totais.items()))\n"
    "    return {'grupos': len(totais), 'linhas': len(linhas)}\n"
)
ENTRADA = {
    "schema": {"schemaVersion": "v1", "columns": [{"name": "regiao", "type": "string", "nullable": False}, {"name": "valor", "type": "integer", "nullable": False}]},
    "rows": [[{"type": "string", "value": "sul"}, {"type": "integer", "value": "10"}], [{"type": "string", "value": "norte"}, {"type": "integer", "value": "5"}], [{"type": "string", "value": "sul"}, {"type": "integer", "value": "7"}]],
}
PARAMS = {"entrada": {"type": "string", "value": "vendas"}, "saida": {"type": "string", "value": "totais"}}
COLUNA = "[{'name': 'x', 'type': 'integer', 'nullable': False}]"


class Arquivos(unittest.TestCase):
    """Test function "aggregate dataset": reads the input, aggregates and records the output in Parquet in tmpfs; the supervisor delivers the bytes by default output."""

    def run_job(self, source=AGREGAR, **limits):
        return run_raw(frame({**job(source, PARAMS, **{"outputBytes": 65536, **limits}), "inputs": {"vendas": ENTRADA}}))

    def test_agregar_dataset_devolve_o_parquet_e_a_linha_final_confere(self):
        import test_parquet
        code, out, _ = self.run_job()
        self.assertEqual(code, 0)
        files, final = parse_output(out)
        self.assertEqual(list(files), ["totais.parquet"])
        self.assertEqual(final["result"], {"grupos": 2, "linhas": 3})
        self.assertEqual(final["files"], [{"name": "totais.parquet", "size": len(files["totais.parquet"]), "sha256": hashlib.sha256(files["totais.parquet"]).hexdigest()}])
        names, rows = test_parquet.read_parquet(files["totais.parquet"])
        self.assertEqual((names, rows), (["regiao", "total"], [("norte", 5), ("sul", 17)]))

    def test_sem_arquivo_a_linha_final_traz_lista_vazia(self):
        code, out, _ = self.run_job("def main(p, s):\n    return 1\n")
        self.assertEqual(code, 0)
        self.assertEqual(parse_output(out), ({}, {"v": 1, "ok": True, "result": 1, "files": []}))

    def test_a_funcao_nao_forja_o_resumo_dos_arquivos(self):
        code, out, _ = self.run_job("def main(p, s):\n    write_parquet('a', %s, [(1,)])\n    return {'files': 'forjado'}\n" % COLUNA)
        _, final = parse_output(out)
        self.assertEqual((code, final["result"], [item["name"] for item in final["files"]]), (0, {"files": "forjado"}, ["a.parquet"]))

    def test_tabela_em_fluxo_chega_igual_a_que_vem_no_job(self):
        schema = {"schemaVersion": "v1", "columns": [{"name": name, "type": kind, "nullable": True} for name, kind in (("n", "integer"), ("t", "string"), ("d", "date"), ("ok", "boolean"), ("x", "decimal"), ("b", "binary"))]}
        # More than a piece of TABLE_CHUNK, with line breaking and accent inside the text.
        rows = [[str(i), "ação\n%d " % i + "z" * 100, "2026-01-02", i % 2 == 0, "1.50", "AAE="] if i % 5 else [None] * 6 for i in range(12000)]
        body = b"".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode() + b"\n" for row in rows)
        self.assertGreater(len(body), worker.TABLE_CHUNK)
        source = ("def main(p, s):\n    rows = read_dataset('grande')\n    assert rows == read_dataset('grande') == list(iter_dataset('grande'))\n"
                  "    return [len(rows), repr(rows[0]['n']), repr(list(rows[11999].values())[3:]), rows[1]['t'][:7], rows[1]['d'].year, len(read_dataset('vazia'))]\n")
        payload = {**job(source), "tables": [{"name": "grande", "schema": schema, "size": len(body)}, {"name": "vazia", "schema": schema, "size": 0}]}
        encoded = json.dumps(payload).encode()
        code, out, _ = run_raw(b"%d\n" % len(encoded) + encoded + body)
        self.assertEqual((code, json.loads(out)["result"]), (0, [12000, "None", "[False, Decimal('1.50'), b'\\x00\\x01']", "ação\n1 ", 2026, 0]))
        # Tables above the limit are refused before any reading.
        payload["tables"][0]["size"] = worker.MAX_TABLE_BYTES + 1
        encoded = json.dumps(payload).encode()
        self.assertEqual(run_raw(b"%d\n" % len(encoded) + encoded)[0], worker.EXIT_JOB)

    def test_nome_de_saida_repetido_ou_invalido_e_erro_da_funcao(self):
        for corpo in (
            "write_parquet('a', %s, [(1,)])\n    write_parquet('a', %s, [(2,)])" % (COLUNA, COLUNA),
            "write_parquet('../a', %s, [(1,)])" % COLUNA,
            "write_parquet('a b', %s, [(1,)])" % COLUNA,
            "write_parquet('', %s, [(1,)])" % COLUNA,
        ):
            code, out, _ = self.run_job("def main(p, s):\n    " + corpo + "\n    return 1\n")
            self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""), corpo)

    def test_tabela_invalida_e_erro_da_funcao_e_a_mensagem_nao_sai(self):
        code, out, err = self.run_job("def main(p, s):\n    write_parquet('a', %s, [('segredo-no-valor',)])\n    return 1\n" % COLUNA)
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""))
        self.assertNotIn("segredo-no-valor", err)

    def test_decimal_precision_overflow_fails_without_emitting_parquet(self):
        source = ("import decimal\ndef main(p, s):\n"
                  "    write_parquet('a', [{'name': 'amount', 'type': 'decimal', 'nullable': False, "
                  "'precision': 5, 'scale': 2}], [(decimal.Decimal('1000.00'),)])\n"
                  "    return 1\n")
        code, out, _ = self.run_job(source)
        self.assertEqual(code, worker.EXIT_USER)
        self.assertEqual(sem_erro(out), b"")

    def test_arquivos_alem_do_orcamento_de_bytes_sao_saida_grande_demais(self):
        source = "def main(p, s):\n    write_parquet('a', [{'name': 'x', 'type': 'string', 'nullable': False}], [(''.join(chr(33 + i * i % 89) + str(i) for i in range(2000)),)])\n    return 1\n"
        code, out, _ = self.run_job(source, outputBytes=2048)
        self.assertEqual((code, out), (worker.EXIT_OUTPUT, b""))
        # The result JSON counts on the same budget: file that fits alone, but not with the result, also bursts.
        code, out, _ = self.run_job("def main(p, s):\n    write_parquet('a', %s, [(1,)])\n    return 'z' * 600\n" % COLUNA, outputBytes=700)
        self.assertEqual((code, out), (worker.EXIT_OUTPUT, b""))

    def test_mais_de_256_arquivos_e_saida_grande_demais(self):
        source = "def main(p, s):\n    for i in range(%d):\n        write_parquet('t' + str(i), [{'name': 'x', 'type': 'integer', 'nullable': False}], [])\n    return 1\n"
        code, out, _ = self.run_job(source % 257, outputBytes=1 << 20)
        self.assertEqual((code, out), (worker.EXIT_OUTPUT, b""))
        code, out, _ = self.run_job(source % 256, outputBytes=1 << 20)
        self.assertEqual(code, 0)
        self.assertEqual(len(parse_output(out)[0]), 256)

    def test_link_simbolico_e_arquivo_alheio_no_diretorio_de_saida_nao_passam(self):
        achar = "import os, glob\ndef pasta():\n    return glob.glob('/tmp/dc-out-*')[0]\n"
        code, out, _ = self.run_job(achar + "def main(p, s):\n    os.symlink('/etc/passwd', os.path.join(pasta(), 'link.parquet'))\n    return 1\n")
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""))
        code, out, _ = self.run_job(achar + "def main(p, s):\n    open(os.path.join(pasta(), 'lixo.txt'), 'w').write('x')\n    return 1\n")
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""))

    def test_diretorio_de_saida_some_no_fim(self):
        import glob
        antes = set(glob.glob("/tmp/dc-out-*"))
        self.run_job()
        self.assertEqual(set(glob.glob("/tmp/dc-out-*")), antes)

    def test_entrada_que_nao_e_dicionario_e_job_invalido(self):
        self.assertEqual(run(frame({**job(OK_SOURCE), "inputs": []}))[0], worker.EXIT_JOB)

    def test_ler_dataset_inexistente_e_erro_da_funcao(self):
        code, out, _ = self.run_job("def main(p, s):\n    read_dataset('outro')\n    return 1\n")
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""))


def frame_with_files(job_document, files):
    """Job frame with input files (DAT-38): JSON declares sizes and bytes come after it in alphabetical order of name."""
    body = json.dumps({**job_document, "files": {name: len(data) for name, data in files.items()}}).encode()
    return str(len(body)).encode() + b"\n" + body + b"".join(files[name] for name in sorted(files))


class ArquivosDeEntrada(unittest.TestCase):
    LER = "def main(p, s):\n    dados = read_file('file')\n    return {'tamanho': len(dados), 'cabecalho': dados[:3].decode('latin-1'), 'outro': len(read_file('outro'))}\n"

    def run_files(self, files, source=LER, **extra):
        return run_raw(frame_with_files({**job(source), **extra}, files))

    def test_a_funcao_le_os_bytes_na_ordem_certa_inclusive_binarios(self):
        data = b"abc\x00\xff" + bytes(range(256)) * 40
        code, out, _ = self.run_files({"outro": b"1234", "file": data})
        _, final = parse_output(out)
        self.assertEqual((code, final["result"]), (0, {"tamanho": len(data), "cabecalho": "abc", "outro": 4}))

    def test_arquivo_vazio_e_arquivo_que_nao_existe(self):
        code, out, _ = self.run_files({"file": b"", "outro": b""})
        self.assertEqual((code, parse_output(out)[1]["result"]["tamanho"]), (0, 0))
        code, out, _ = self.run_files({"file": b"x"})  # function asks for "other", which was not sent
        self.assertEqual((code, sem_erro(out)), (worker.EXIT_USER, b""))

    def test_arquivo_truncado_ou_declarado_errado_e_job_invalido(self):
        stdin = frame_with_files(job(self.LER), {"file": b"0123456789", "outro": b"1"})
        self.assertEqual(run_raw(stdin[:-4])[0], worker.EXIT_JOB)
        body = json.dumps({**job(self.LER), "files": {"file": -1}}).encode()
        self.assertEqual(run_raw(str(len(body)).encode() + b"\n" + body)[0], worker.EXIT_JOB)
        body = json.dumps({**job(self.LER), "files": {"../file": 1}}).encode()
        self.assertEqual(run_raw(str(len(body)).encode() + b"\n" + body + b"x")[0], worker.EXIT_JOB)
        body = json.dumps({**job(self.LER), "files": []}).encode()
        self.assertEqual(run_raw(str(len(body)).encode() + b"\n" + body)[0], worker.EXIT_JOB)

    def test_soma_acima_do_teto_e_job_invalido_sem_ler_o_corpo(self):
        body = json.dumps({**job(self.LER), "files": {"file": worker.MAX_FILES + 1}}).encode()
        code, out, _ = run_raw(str(len(body)).encode() + b"\n" + body)
        self.assertEqual((code, out), (worker.EXIT_JOB, b""))


if __name__ == "__main__":
    unittest.main()
