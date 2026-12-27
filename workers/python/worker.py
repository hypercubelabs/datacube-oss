"""Engine worker python-sandbox (DAT-34, A06): runs a published Python function and returns the result.

Runs inside the container that the dispatcher rises: without network, read-only rootfs, only /tmp (tmpfs)
recordable, no capabilities, common user and memory limits, processes and time. The real limits are from container;
the rlimits here only give deep defense and an exact cause instead of a generic kill. Two

processes: the SUPERVISOR (this, son of the container init) reads the job and passes it to a FILHO, which runs the function
with the rlimits. When the child dies by the way, who survives to say why is the supervisor: CPU burst (SIGXCPU, or
SIGKILL of hard limit, by the time of CPU consumed) and memory burst (the kernel killed the child: container
cgroup oom_kill counter) exit as DETERMINISTIC function errors, never as infrastructure failure. A dead container
from outside takes the supervisor along and appears to the dispatcher as output 137 (infra, with retry).

Protocol (nothing comes from the final client; the dispatcher mounts everything from the ExecutionSpec and the
  published body): entry (stdin once): the size N in decimal, a line break and exactly N bytes of JSON (without
           depending on EOF, that not every connection to Docker carries: {"v":1,"source":"...","entrypoint":"main","parameters":{TypedValue},
                                   "secrets":{"id":"value"}, "inputs":{"<dataet>":{"schema":LogicalSchema,"rows":[[TypedValue]}},
                                   "tables":[{"name":"<dataset>","schema":LogicalSchema,"size":N}",
                                   "files":{"<name>":<size>},
                                   "limits":{"cpuSeconds":N,"outputBytes":N,"fileBytes":N}}}
           After JSON come the bytes of each file of "files" in alphabetical order of the name, each one of exactly the
           declared size (input files that the dispatcher read from the staging and checked by
           SHA-256; DAT-38). Finally, the tables of "tables" (DAT-336) are in the order of the list: `size` bytes each in compact NDJSON (one line per
           data line, a text array, boolean or null in column order). The one reading them from the default input is FILHO; "inputs" (typed lines in JSON) is
           still valid. The function sees four additional functions: read_dataset(nome) (list with input dataset lines as dictionaries), iter_dataset(nome) (the
           same lines, once at a time, for too large table to turn a list in run memory, read_file(nome) (the bytes of the input file) and write_parquet(nome, colunas, linhas) (record /tmp/.../<name>.park; the name is the declared output dataset). output
  (stdout): zero or more `FILE <nome> <tamanho>` file frames + line break + bytes + line break (Parquet tables that the function saved with write_parquet, read from
           tmpfs by supervisor) and, lastly, the line {"v":1,"ok":true,"result":<JSON>,"files":[{"name","size","sha256"}}}} output (stdout, only in
  the duckdb engine, only with code 10): the line {"v":1,"ok":false,"error":{"class":"<class>","message":"<short text>"}} with the reason for the query error (DAT-55). The
           supervisor revalidates and cleans (closed set class, absolute paths and control characters out, maximum 500 characters); the Python function of python-sandbox
           never produces this line (the supervisor only accepts it when the engine enables it). output (code):
  0 ok · 10 function error (includes parameter that does not convert) · 11 too big result · 12 invalid job (dispatcher
           failure, not function failure) · 14 exhausted memory · 15 exhausted CPU The result is unreliable
by you: the dispatcher only accepts the final line, liga-a to the attempt that he himself has climbed and gives size. The
final line is written by the supervisor after the son has successfully finished; the output (print) of the function
goes to stderr.
"""
import base64
import datetime
import decimal
import hashlib
import json
import math
import os
import re
import resource
import select
import shutil
import signal
import stat
import sys
import tempfile
import zlib

# The command runs with -I (without the script directory on the import path): the Parquet writer comes from the same folder, mounted read only.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dcparquet  # noqa: E402

# Runtime with libraries (DAT-110, python-3.12-data: numpy, pandas, pyarrow and DuckDB from lock with hash): the mounted folder only LEITURA enters the import
# path. In runtime only with the default library (python-sandbox) it does not exist and nothing changes.
LIBS_DIR = "/opt/datacube-libs"
if os.path.isdir(LIBS_DIR) and LIBS_DIR not in sys.path:
    sys.path.insert(1, LIBS_DIR)

# Job JSON limit in this process: the largest stdinMaxBytes of the engines using this worker (python-sandbox, 16 MiB, because the input tables travel
# in the job, as in the duckdb). The limit of each engine is checked by the dispatcher before creating the container (adapters/engines/*/adapter.json).
MAX_STDIN = 16 << 20
MAX_FILES = 16 << 20
# Compact NDJSON input tables, added: equal to MAX_TABLE_BYTES of the dispatcher (workers/dispatcher/src/sandbox.ts; one test checks). TABLE_CHUNK is the piece read at a time.
MAX_TABLE_BYTES = 64 << 20
TABLE_CHUNK = 1 << 20
MAX_FILE_COUNT = 8
FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
MAX_OUTPUT_FILES = 256
OUTPUT_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
EXIT_OK, EXIT_USER, EXIT_OUTPUT, EXIT_JOB, EXIT_MEMORY, EXIT_CPU = 0, 10, 11, 12, 14, 15

# Reason for query error (DAT-55): contract classes (Problem.errorClass) and message limit (Problem.message).
ERROR_CLASSES = frozenset({"parse", "binder", "catalog", "conversion", "constraint", "out_of_range", "unsupported_type", "invalid_parameter", "unsupported_statement", "invalid_input", "result_too_large", "function", "other"})
MAX_ERROR_MESSAGE = 500
ABSOLUTE_PATH = re.compile(r"(?:[A-Za-z]:[\\/]|/)(?:[^\s\"'<>|:*?()\[\]{},;]+[\\/])+[^\s\"'<>|:*?()\[\]{},;]*")
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")

# Container cgroup memory loss death counter: cgroup v2 (memory.events) or v1 (memory.oom_control).
OOM_FILES = ("/sys/fs/cgroup/memory.events", "/sys/fs/cgroup/memory/memory.oom_control")


# Value of a cell (without type) -> Python value, per contract type v1.
CONVERTERS = {
    "string": lambda value: value,
    "integer": int,
    "decimal": decimal.Decimal,
    "double": float,
    "boolean": bool,
    "timestamp": datetime.datetime.fromisoformat,
    "date": datetime.date.fromisoformat,
    "binary": lambda value: base64.b64decode(value, validate=True),
    "geometry": lambda value: value,
}


def typed(value):
    """TypedValue of contract v1 -> Python value."""
    kind = value["type"]
    if kind == "null":
        return None
    if kind not in CONVERTERS:
        raise ValueError("unknown type")
    return CONVERTERS[kind](value["value"])


def read_exact(stream, size):
    chunks = []
    while size > 0:
        chunk = stream.read(size)
        if not chunk:
            raise ValueError("entrada truncada")
        chunks.append(chunk)
        size -= len(chunk)
    return b"".join(chunks)


def table_chunks(stream, size):
    """`size` bytes of a table in pieces ending at the end of a line (without the final break), of a TABLE_CHUNK bytes each."""
    pending = b""
    while size > 0:
        part = read_exact(stream, min(TABLE_CHUNK, size))
        size -= len(part)
        pending += part
        cut = pending.rfind(b"\n")
        if cut >= 0:
            yield pending[:cut]
            pending = pending[cut + 1:]
    if pending:
        raise ValueError("truncated table")


def valid_tables(tables):
    """Is the job's `tables` list consistent and fits the limit?"""
    return isinstance(tables, list) and all(isinstance(entry, dict) and isinstance(entry.get("name"), str) and type(entry.get("size")) is int and entry["size"] >= 0 for entry in tables) and sum(entry["size"] for entry in tables) <= MAX_TABLE_BYTES


def load_frame():
    header = sys.stdin.buffer.readline(16)
    size = int(header.strip())
    if size < 2 or size > MAX_STDIN:
        raise ValueError("Invalid job size")
    return json.loads(read_exact(sys.stdin.buffer, size))


def load_job(envelope=None):
    """Read and validate only the ENVELOPE of the job. Conversion of parameters is of function: failure there is its error (code 10)."""
    job = load_frame() if envelope is None else envelope
    if job.get("v") != 1 or not isinstance(job.get("source"), str) or not isinstance(job.get("entrypoint"), str):
        raise ValueError("invalid job")
    if not isinstance(job["parameters"], dict) or not isinstance(job["secrets"], dict) or not isinstance(job.get("inputs", {}), dict):
        raise ValueError("invalid job")
    if not valid_tables(job.get("tables", [])):
        raise ValueError("invalid tables")
    limits = job["limits"]
    if "_cpuBase" in limits:
        raise ValueError("internal limit")
    for key in ("cpuSeconds", "outputBytes", "fileBytes"):
        if not isinstance(limits[key], int) or isinstance(limits[key], bool) or limits[key] < 1:
            raise ValueError("invalid limit")
    declared = job.get("files", {})
    if not isinstance(declared, dict) or len(declared) > MAX_FILE_COUNT:
        raise ValueError("invalid files")
    blobs, total = {}, 0
    for name in sorted(declared):
        length = declared[name]
        total += length if isinstance(length, int) and not isinstance(length, bool) else MAX_FILES + 1
        if not FILE_NAME.match(name) or not isinstance(length, int) or isinstance(length, bool) or length < 0 or total > MAX_FILES:
            raise ValueError("invalid input file")
        blobs[name] = read_exact(sys.stdin.buffer, length)
    job["_blobs"] = blobs
    return job, limits


def apply_limits(limits):
    cpu = math.ceil(limits["cpuSeconds"] + limits.get("_cpuBase", 0))
    # Soft: SIGXCPU. Hard: soon after, SIGKILL (the supervisor recognizes both by the time of CPU consumed).
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
    resource.setrlimit(resource.RLIMIT_FSIZE, (limits["fileBytes"], limits["fileBytes"]))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def oom_kills(paths=OOM_FILES):
    """How many times the kernel killed a process of this cgroup for memory failure; None if the counter is not readable."""
    for path in paths:
        try:
            with open(path, "r") as handle:
                for line in handle:
                    name, _, number = line.partition(" ")
                    if name == "oom_kill":
                        return int(number)
        except (OSError, ValueError):
            continue
    return None


def make_helpers(job, out_dir):
    """read_dataset, iter_dataset, read_file and write_parquet, the functions that the user function sees beyond language."""
    inputs = job.get("inputs", {})
    # Tables are stored as compressed text (one fifth of the size, or less) and only see Python values when the function reads them: the run memory stays for it.
    tables = {entry["name"]: (entry["schema"]["columns"], [zlib.compress(chunk, 1) for chunk in table_chunks(sys.stdin.buffer, entry["size"])]) for entry in job.get("tables", [])}
    written = set()

    def iter_dataset(name):
        """The read_dataset lines once at a time: the memory is that of the line, not that of the table."""
        known = {**inputs, **tables}
        if name not in known:
            # Clean Room: Entries arrive as "colaborador.alias"; the allies alone is worth if it is unique.
            matches = [key for key in known if key.endswith("." + name)]
            if len(matches) == 1:
                name = matches[0]
        if name in tables:
            columns, chunks = tables[name]
            return table_rows([(column["name"], CONVERTERS[column["type"]]) for column in columns], chunks)
        entry = inputs[name]
        names = [column["name"] for column in entry["schema"]["columns"]]
        return ({column: typed(cell) for column, cell in zip(names, row)} for row in entry["rows"])

    def table_rows(columns, chunks):
        for chunk in chunks:
            for line in zlib.decompress(chunk).split(b"\n"):
                yield {column: None if cell is None else convert(cell) for (column, convert), cell in zip(columns, json.loads(line))}

    def read_dataset(name):
        """Lines of the input dataset `name` as column dictionaries -> Python value (dispatcher read the dataset with current policy)."""
        return list(iter_dataset(name))

    def read_file(name):
        """The bytes of the `name` input file (dispatcher read from the staging and checked the SHA-256)."""
        return job["_blobs"][name]

    def write_parquet(name, columns, rows):
        """Saves `rows` (Python value sequences) as `<name>.parquet` in tmpfs. `name` is the id of the output dataset declared by the definition."""
        if not isinstance(name, str) or not OUTPUT_NAME.match(name) or name in written:
            raise ValueError("invalid or repeated output name")
        written.add(name)
        return dcparquet.write(os.path.join(out_dir, name + ".parquet"), columns, rows)

    return read_dataset, iter_dataset, read_file, write_parquet


def run_function(job, limits, write_fd, out_dir):
    """FILHO body. Never returns: ends with os._exit and function code."""
    code = EXIT_USER
    try:
        apply_limits(limits)
        parameters = {name: typed(item) for name, item in job["parameters"].items()}
        secrets = {name: value for name, value in job["secrets"].items() if isinstance(value, str)}
        sys.stdout = sys.stderr  # print() function cannot appear out of protocol
        read_dataset, iter_dataset, read_file, write_parquet = make_helpers(job, out_dir)
        namespace = {"__name__": "__datacube_function__", "read_dataset": read_dataset, "iter_dataset": iter_dataset, "read_file": read_file, "write_parquet": write_parquet}
        exec(compile(job["source"], "<funcao>", "exec"), namespace)
        function = namespace.get(job["entrypoint"])
        if not callable(function):
            sys.stderr.write("entrypoint ausente\n")
        else:
            value = function(parameters, secrets)
            payload = json.dumps({"v": 1, "ok": True, "result": value}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            if len(payload) > limits["outputBytes"]:
                code = EXIT_OUTPUT
            else:
                view = memoryview(payload)
                while len(view):
                    view = view[os.write(write_fd, view):]
                code = EXIT_OK
    except MemoryError:
        code = EXIT_MEMORY
    except BaseException as error:  # noqa: BLE001 - treat all function failures, including parameter conversion failures, as function errors
        # Log only the exception class. Its message may contain secrets or user data.
        # Class names can be dynamic (e.g. type("X" + value, ...)). Accept only short identifiers and use "Exception" otherwise.
        name = type(error).__name__
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", name):
            name = "Exception"
        sys.stderr.write(name + "\n")
        # The same name goes to the supervisor, who delivers it as a short motive (errorClass "function"); never the message.
        try:
            os.write(write_fd, json.dumps({"v": 1, "ok": False, "error": {"class": "function", "message": "The function raised " + name + "."}}, separators=(",", ":")).encode("utf-8"))
        except BaseException:  # noqa: BLE001
            pass
    finally:
        os._exit(code)


def verdict(exit_code, cpu_used, limits, oom_delta):
    """Supervisor exit code from how the child ended. `exit_code` in

    os.waitstatus_to_exitcode style (negative = dead by signal). `oom_delta`:
    increase of oom_kill counter from the beginning (None = not readable).
    """
    if exit_code >= 0:
        return exit_code if exit_code in (EXIT_OK, EXIT_OUTPUT, EXIT_MEMORY, EXIT_CPU) else EXIT_USER
    sig = -exit_code
    if sig == signal.SIGXCPU:
        return EXIT_CPU
    if sig == signal.SIGKILL:
        if oom_delta:
            return EXIT_MEMORY
        # The CPU hard limit reaches as SIGKILL (the function may have ignored SIGXCPU).
        if cpu_used >= limits["cpuSeconds"]:
            return EXIT_CPU
    # Any other signal (SIGSEGV, SIGXFSZ, self-extermination...) is the function: a dead process from outside takes the supervisor along.
    return EXIT_USER


def collect(pid, read_fd, cap):
    """Read what the son delivers and waits for the child to finish, without depending on EOF in

    the pipe. A grandson who the function left alive holds the writing tip of the pipe: waiting for EOF would stop until the
    timeout of the dispatcher. So the end of FILHO (wait4) is the boss; What's already in the pipe is read after it.
    """
    chunks, total = [], 0

    def take(chunk):
        nonlocal total
        total += len(chunk)
        if total > cap:
            os.kill(pid, signal.SIGKILL)
            os.wait4(pid, 0)
            raise ValueError("out of the child greater than the limit")
        chunks.append(chunk)

    while True:
        if select.select([read_fd], [], [], 0.1)[0]:
            chunk = os.read(read_fd, 65536)
            if not chunk:  # All the writing tips closed: only the son has to finish
                _, status, usage = os.wait4(pid, 0)
                return b"".join(chunks), status, usage
            take(chunk)
        done, status, usage = os.wait4(pid, os.WNOHANG)
        if done:
            while select.select([read_fd], [], [], 0)[0]:
                chunk = os.read(read_fd, 65536)
                if not chunk:
                    break
                take(chunk)
            return b"".join(chunks), status, usage


def collect_files(directory, budget):
    """`<nome>.parquet` files that the function saved, read by SUPERVISOR (never following symbolic

    link). Returns (list of (name, bytes), None) or (None, output code): more than 256 files or more bytes than the budget is too
    large output (11); input that is not common file, or name out of default, is function error (10). Budget is what's left of `outputBytes`
    after JSON result.
    """
    found = []
    total = 0
    with os.scandir(directory) as entries:
        for entry in sorted(entries, key=lambda item: item.name):
            if not entry.name.endswith(".parquet") or not OUTPUT_NAME.match(entry.name[:-8]):
                return None, EXIT_USER
            if len(found) >= MAX_OUTPUT_FILES:
                return None, EXIT_OUTPUT
            try:
                descriptor = os.open(entry.path, os.O_RDONLY | os.O_NOFOLLOW)
            except OSError:
                return None, EXIT_USER  # symbolic link or unreadable input: function does not record this
            try:
                info = os.fstat(descriptor)
                if not stat.S_ISREG(info.st_mode):
                    return None, EXIT_USER
                total += info.st_size
                if total > budget:
                    return None, EXIT_OUTPUT
                data = b""
                while len(data) < info.st_size:
                    chunk = os.read(descriptor, min(1 << 20, info.st_size - len(data)))
                    if not chunk:
                        break
                    data += chunk
            finally:
                os.close(descriptor)
            found.append((entry.name, data))
    return found, None


def frame_files(files):
    """`FILE <nome> <tamanho>` frames + line break + bytes + line break, and the summary (name, size, SHA-256) that the end line repeats."""
    out = bytearray()
    summary = []
    for name, data in files:
        out += b"FILE %s %d\n" % (name.encode("ascii"), len(data)) + data + b"\n"
        summary.append({"name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    return bytes(out), summary


def clean_message(text):
    """Short and secure query error message: no absolute system paths, no control characters (except line break and tabulation), maximum 500 characters."""
    text = ABSOLUTE_PATH.sub("<caminho>", str(text).replace("\r", ""))
    text = CONTROL_CHARS.sub("", text).strip()
    if len(text) > MAX_ERROR_MESSAGE:
        text = text[:MAX_ERROR_MESSAGE - 1].rstrip() + "…"
    return text


def error_line(payload):
    """The supervisor's end-line error from what the child delivered, or None (no valid reason: the dispatcher uses generic error). Only the duckdb engine enables."""
    try:
        document = json.loads(payload)
        error = document["error"]
        message = clean_message(error["message"])
        if document.get("v") != 1 or document.get("ok") is not False or error["class"] not in ERROR_CLASSES or not message:
            return None
        return json.dumps({"v": 1, "ok": False, "error": {"class": error["class"], "message": message}}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


def main(child=None, report_errors=False, prepare=None):
    """Supervisor. `child` is the body of FILHO (standard: run_function); the duckdb (duckdb_worker.py) engine reuses everything else by changing it alone and enabling `report_errors`."""
    body = child or run_function
    try:
        envelope = load_frame()
        warm = isinstance(envelope, dict) and "prepare" in envelope
        if warm:
            settings = envelope["prepare"]
            if set(envelope) != {"v", "prepare"} or type(envelope["v"]) is not int or envelope["v"] != 1 or not isinstance(settings, dict) or set(settings) != {"protocol", "memoryBytes", "threads"} or settings["protocol"] != "datacube.prepare.v1":
                raise ValueError("prepare invalid")
            for key in ("memoryBytes", "threads"):
                if type(settings[key]) is not int or settings[key] < 1:
                    raise ValueError("prepare invalid")
            job, limits = None, None
        else:
            job, limits = load_job(envelope)
    except Exception:
        return EXIT_JOB
    baseline = oom_kills()
    read_fd, write_fd = os.pipe()
    control_read, control_write = os.pipe() if warm else (None, None)
    out_dir = tempfile.mkdtemp(prefix="dc-out-")  # container tmpfs; the supervisor creates, the function only saves on it
    os.chmod(out_dir, 0o700)
    try:
        pid = os.fork()
        if pid == 0:
            os.close(read_fd)
            if warm:
                os.close(control_read)
                try:
                    # Initialization in the executable before any dado/segredo. Never reuses a consumed executable.
                    body = prepare(settings) if prepare else body
                    sys.stderr.write("DATACUBE_READY " + json.dumps({"v": 1, "stage": "engine_initialized" if prepare else "executor_initialized", "memoryBytes": settings["memoryBytes"], "threads": settings["threads"]}, separators=(",", ":")) + "\n")
                    sys.stderr.flush()
                    job, limits = load_job()
                    if any(type(limits.get(key)) is not int or limits[key] != settings[key] for key in ("memoryBytes", "threads")):
                        raise ValueError("perfil divergente")
                    usage = resource.getrusage(resource.RUSAGE_SELF)
                    limits = {**limits, "_cpuBase": usage.ru_utime + usage.ru_stime}
                    control = json.dumps({key: limits[key] for key in ("cpuSeconds", "outputBytes", "fileBytes", "_cpuBase")}, allow_nan=False, separators=(",", ":")).encode()
                    if len(control) > 2048:
                        raise ValueError("controle grande")
                    os.write(control_write, control + b"\n")
                    os.close(control_write)  # no user code inherits control authority
                except BaseException:
                    os._exit(EXIT_JOB)
            body(job, limits, write_fd, out_dir)
        os.close(write_fd)
        if warm:
            os.close(control_write)
            control = bytearray()
            while b"\n" not in control:
                if select.select([control_read], [], [], 0.1)[0]:
                    chunk = os.read(control_read, 2049 - len(control))
                    if not chunk or len(control) + len(chunk) > 2048:
                        os.kill(pid, signal.SIGKILL)
                        os.wait4(pid, 0)
                        return EXIT_JOB
                    control.extend(chunk)
                if b"\n" not in control:
                    done, _, _ = os.wait4(pid, os.WNOHANG)
                    if done:
                        return EXIT_JOB
            os.close(control_read)
            limits = json.loads(control)
            cpu_base = limits.get("_cpuBase")
            if set(limits) != {"cpuSeconds", "outputBytes", "fileBytes", "_cpuBase"} or any(type(limits.get(key)) is not int or limits[key] < 1 for key in ("cpuSeconds", "outputBytes", "fileBytes")) or type(cpu_base) not in (int, float) or not math.isfinite(cpu_base) or cpu_base < 0:
                os.kill(pid, signal.SIGKILL)
                os.wait4(pid, 0)
                return EXIT_JOB
        try:
            payload, status, usage = collect(pid, read_fd, limits["outputBytes"] + 4096)
        except ValueError:
            return EXIT_OUTPUT
        after = oom_kills()
        delta = None if baseline is None or after is None else after - baseline
        code = verdict(os.waitstatus_to_exitcode(status), max(0, usage.ru_utime + usage.ru_stime - limits.get("_cpuBase", 0)), limits, delta)
        if code != EXIT_OK:
            if code == EXIT_USER and report_errors and payload:
                line = error_line(payload)
                if line is not None:
                    sys.stdout.buffer.write(line + b"\n")
                    sys.stdout.buffer.flush()
            return code
        if not payload:
            return EXIT_USER  # the child "finished well" without delivering result (os._exit(0) of function)
        try:
            document = json.loads(payload)
            if document.get("v") != 1 or document.get("ok") is not True or "result" not in document:
                raise ValueError("result outside the protocol")
        except (ValueError, AttributeError):
            return EXIT_USER  # the function wrote in the output pipe something that is not the result
        files, failure = collect_files(out_dir, max(0, limits["outputBytes"] - len(payload)))
        if failure is not None:
            return failure
        frames, summary = frame_files(files)
        if isinstance(document["result"], dict) and document["result"].get("format") == "datacube.function.v1":
            document["result"]["usage"] = {"cpuMillis": math.ceil(max(0, usage.ru_utime + usage.ru_stime - limits.get("_cpuBase", 0)) * 1000), "maxProcessResidentBytes": usage.ru_maxrss * 1024}
        # The summary of the files is from the supervisor: what the function has put in "files" in the pipe is discarded. The query profile (worker DuckDB) follows the part of the result.
        final = {"v": 1, "ok": True, "result": document["result"], "files": summary}
        if isinstance(document.get("profile"), dict):
            final["profile"] = document["profile"]
        final = json.dumps(final, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        sys.stdout.buffer.write(frames + final + b"\n")
        sys.stdout.buffer.flush()
        return EXIT_OK
    finally:
        shutil.rmtree(out_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(report_errors=True))
