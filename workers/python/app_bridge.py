"""Apps Runtime Bridge (DAT-279, CMP-06): runs an app (Flask, Dash, Streamlit, Gradio, Shiny...) inside the networkless container and
takes HTTP connections from the browser to it through the default input and output, without any open port outside the

container. Standard library only. The container is created by the restricted Docker proxy (read-only network, rootfs, /tmp in tmpfs without
exec, no capabilities, user 10001, init as PID 1); this process is the supervisor and the app is the

child. Default
  input: 1. The job: `<N>\\n` and N bytes of JSON {"protocol": "datacube.app.v1", "runtime": "python", "command": [...], "env": {...},
     "port": 8000, "files": {"path": size}}}; then the bytes of each file in order of path (UTF-8, bytes). 2. Binary frames:
  type (1 byte), flow (4 bytes, big-endian), size (4 bytes) and load (up to 64 KiB). OPEN (1): opens a TCP
     connection with the 127.0.0.1 app:<port> for the stream; DATA (2): bytes for the app; CLOSE (3): closes the stream. Default output
(frames only, never text): DATA (2) and CLOSE (3) of the streams; READY (16) when the app accepts connections; LOG (17) with a byte of origin
(1 stdout, 2 stderr, 3 runtime) and the line; EXIT (18) with the output code of the app, just before leaving.

The app never writes in the default container output: its output goes by a pipe and reaches the dispatcher as LOG. Default input closed
(dispatcher crashed or stopped the app) kills the app and closes the container. Nothing the app writes is treated as reliable by the dispatcher:
the app runs with the same user and can write fake frames, but only about the streams themselves and the logs themselves.
"""
import asyncio
import json
import os
import re
import signal
import socket
import struct
import sys
import time

OPEN, DATA, CLOSE, READY, LOG, EXIT = 1, 2, 3, 16, 17, 18
LOG_RAW = 19
SECRET_PROTOCOL = "datacube.app.secret.v1"
MAX_SECRET_BYTES = 4096 * 3  # Limit on UTF-16 units before decryption.
MAX_PAYLOAD = 65536
MAX_JOB = 1 << 20
MAX_FILES = 200
MAX_SOURCE = 4 << 20
MAX_STREAMS = 256
MAX_PENDING = 4 << 20
READY_TIMEOUT = 180.0
APP_DIR = "/tmp/app"
HOME_DIR = "/tmp/home"
LIBS_DIR = "/opt/datacube-libs"
PATH_PATTERN = re.compile(r"^(?!.*(^|/)\.\.?(/|$))[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,7}$")
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
# Programs that app.yaml can call. Python's have seen `python -m <módulo>` (runtime wheels do not install executables).
PYTHON_MODULES = {"streamlit": "streamlit", "flask": "flask", "gunicorn": "gunicorn", "uvicorn": "uvicorn", "gradio": "gradio", "shiny": "shiny", "dash": "dash"}
# Variables that the app does not change: runtime paths and the doors that Datacube fixes.
RESERVED_ENV = {"PATH", "HOME", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONUSERBASE", "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH",
                "DATACUBE_APP_PORT", "DATABRICKS_APP_PORT", "PORT", "DATACUBE_APP_RESOURCES_URL"}


def fail(code, message):
    sys.stderr.write(message[:500] + "\n")
    sys.stderr.flush()
    os._exit(code)


def read_exact(stream, size):
    chunks, missing = [], size
    while missing > 0:
        chunk = stream.read(missing)
        if not chunk:
            fail(12, "job incompleto")
        chunks.append(chunk)
        missing -= len(chunk)
    return b"".join(chunks)


def read_job():
    """Read the job before the loop: size, JSON and files, all checked against the limits."""
    stdin = sys.stdin.buffer
    header = b""
    while not header.endswith(b"\n"):
        byte = stdin.read(1)
        if not byte or len(header) > 12:
            fail(12, "Invalid job header")
        header += byte
    size = int(header) if header[:-1].isdigit() else -1
    if size <= 0 or size > MAX_JOB:
        fail(12, "Invalid job size")
    job = json.loads(read_exact(stdin, size))
    if not isinstance(job, dict) or job.get("protocol") not in ("datacube.app.v1", SECRET_PROTOCOL):
        fail(12, "protocolo desconhecido")
    if "volume_resources" in job and (not isinstance(job["volume_resources"], bool) or job["volume_resources"] and job.get("resources") is not True):
        fail(12, "Invalid volume resources")
    protected = job["protocol"] == SECRET_PROTOCOL
    if protected:
        secret_env, plain_env = job.get("secret_env"), job.get("env", {})
        if not isinstance(secret_env, dict) or not secret_env or not isinstance(plain_env, dict) or len(secret_env) + len(plain_env) > 100:
            fail(12, "Invalid private manifest")
        for name, length in secret_env.items():
            if not ENV_NAME.fullmatch(name) or name in RESERVED_ENV or name in plain_env or type(length) is not int or not 0 <= length <= MAX_SECRET_BYTES:
                fail(12, "Invalid private variable")
    elif "secret_env" in job:
        fail(12, "protocolo desconhecido")
    files = job.get("files")
    if not isinstance(files, dict) or not 1 <= len(files) <= MAX_FILES:
        fail(12, "Invalid files")
    total = 0
    for path, length in files.items():
        if not isinstance(path, str) or not PATH_PATTERN.match(path) or not isinstance(length, int) or length < 0:
            fail(12, "Invalid file")
        total += length
    if total > MAX_SOURCE:
        fail(12, "código grande demais")
    os.makedirs(APP_DIR, mode=0o700, exist_ok=True)
    os.makedirs(HOME_DIR, mode=0o700, exist_ok=True)
    for path in sorted(files):
        target = os.path.join(APP_DIR, *path.split("/"))
        os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
        descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(read_exact(stdin, files[path]))
    if protected:
        for name in sorted(secret_env):
            try:
                value = read_exact(stdin, secret_env[name]).decode("utf-8")
            except UnicodeDecodeError:
                fail(12, "Invalid private variable")
            if "\0" in value or len(value.encode("utf-16-le")) // 2 > 4096:
                fail(12, "Invalid private variable")
            plain_env[name] = value
        job["env"] = plain_env
    return job


def launch_args(job):
    runtime, command = job.get("runtime"), job.get("command")
    if runtime not in ("python", "node") or not isinstance(command, list) or not 1 <= len(command) <= 32 or not all(isinstance(part, str) and 0 < len(part) <= 256 for part in command):
        fail(12, "Invalid command")
    program, rest = command[0], command[1:]
    if runtime == "node":
        if program != "node":
            fail(12, "Invalid command")
        return ["node", *rest]
    if program in ("python", "python3"):
        return [sys.executable, "-B", "-s", *rest]
    if program in PYTHON_MODULES:
        return [sys.executable, "-B", "-s", "-m", PYTHON_MODULES[program], *rest]
    fail(12, "Invalid command")


def app_environment(job, port):
    env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": HOME_DIR, "LANG": "C.UTF-8", "PYTHONUNBUFFERED": "1", "PYTHONDONTWRITEBYTECODE": "1",
           "TMPDIR": "/tmp", "XDG_CACHE_HOME": HOME_DIR + "/.cache", "MPLCONFIGDIR": HOME_DIR + "/.matplotlib"}
    if job.get("runtime") == "python" and os.path.isdir(LIBS_DIR):
        env["PYTHONPATH"] = LIBS_DIR
    extra = job.get("env") or {}
    if "resources" in job and not isinstance(job["resources"], bool) or job.get("resources") is True and port == 8001:
        fail(12, "Invalid resources")
    if not isinstance(extra, dict) or len(extra) > 100:
        fail(12, "Invalid environment")
    for name, value in extra.items():
        if not isinstance(name, str) or not ENV_NAME.match(name) or name in RESERVED_ENV or not isinstance(value, str) or len(value) > 4096:
            fail(12, "Invalid environment")
        env[name] = value
    # The same variables as Datacube Apps defines for the code written to run the same; nothing points out of the container.
    text = str(port)
    env.update({"DATACUBE_APP_PORT": text, "DATABRICKS_APP_PORT": text, "PORT": text,
                "STREAMLIT_GLOBAL_DEVELOPMENT_MODE": "false",
                "STREAMLIT_SERVER_PORT": text, "STREAMLIT_SERVER_ADDRESS": "127.0.0.1", "STREAMLIT_SERVER_HEADLESS": "true",
                "STREAMLIT_BROWSER_GATHER_USAGE_STATS": "false", "STREAMLIT_SERVER_ENABLE_CORS": "true", "STREAMLIT_SERVER_ENABLE_XSRF_PROTECTION": "true",
                "STREAMLIT_SERVER_FILE_WATCHER_TYPE": "none", "GRADIO_SERVER_PORT": text, "GRADIO_SERVER_NAME": "127.0.0.1", "GRADIO_ANALYTICS_ENABLED": "False",
                "FLASK_RUN_PORT": text, "FLASK_RUN_HOST": "127.0.0.1", "UVICORN_PORT": text, "UVICORN_HOST": "127.0.0.1", "HF_HUB_OFFLINE": "1"})
    if job.get("resources") is True:
        env["DATACUBE_APP_RESOURCES_URL"] = "http://127.0.0.1:8001/sql"
    return env


class Bridge:
    def __init__(self, port, out):
        self.port, self.out = port, out
        self.streams = {}
        self.ready = False
        self.resources = None

    def send(self, kind, stream, payload=b""):
        for start in range(0, max(1, len(payload)), MAX_PAYLOAD):
            chunk = payload[start:start + MAX_PAYLOAD]
            self.out.write(struct.pack(">BII", kind, stream, len(chunk)) + chunk)
            if not payload:
                break

    def log(self, origin, text):
        data = text.encode("utf-8", "replace")[:4000]
        self.send(LOG, 0, bytes([origin]) + data)

    async def open(self, stream):
        if stream in self.streams or len(self.streams) >= MAX_STREAMS:
            self.send(CLOSE, stream, b"refused")
            return
        self.streams[stream] = None
        try:
            reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        except OSError:
            self.streams.pop(stream, None)
            self.send(CLOSE, stream, b"refused")
            return
        if stream not in self.streams:
            writer.close()
            return
        self.streams[stream] = writer
        asyncio.get_running_loop().create_task(self.pump(stream, reader, writer))

    async def pump(self, stream, reader, writer):
        try:
            while True:
                chunk = await reader.read(MAX_PAYLOAD)
                if not chunk:
                    break
                self.send(DATA, stream, chunk)
                await self.out.drain()
        except (OSError, asyncio.CancelledError):
            pass
        finally:
            if self.streams.pop(stream, None) is not None:
                self.send(CLOSE, stream)
            writer.close()

    def data(self, stream, payload):
        writer = self.streams.get(stream)
        if writer is None:
            return
        writer.write(payload)
        # The app does not read what comes: closes the flow instead of saving without limit.
        if writer.transport.get_write_buffer_size() > MAX_PENDING:
            self.close(stream)
            self.send(CLOSE, stream, b"overflow")

    def close(self, stream):
        writer = self.streams.pop(stream, None)
        if writer is not None:
            writer.close()


class AppResources:
    """HTTP limited location -> quadros32/34; frames33 -> same call, no child identity."""
    CODES = {"invalid_request", "quota_exceeded", "forbidden", "unavailable", "timeout", "result_too_large", "conflict", "not_found", "compute_suspended", "query_failed"}

    def __init__(self, bridge, volume_resources=False):
        self.bridge, self.server, self.next_id, self.closing = bridge, None, 1, False
        self.volume_resources = volume_resources
        self.clients, self.pending = set(), {}

    async def start(self):
        self.server = await asyncio.start_server(self.serve, "127.0.0.1", 8001, limit=8192, backlog=8)

    def receive(self, stream, payload):
        future = self.pending.get(stream)
        if future is None or future.done():
            return
        reply = json.loads(payload.decode("utf-8"))
        if not isinstance(reply, dict) or not (reply.get("ok") is True and len(reply) == 2 and "value" in reply or reply.get("ok") is False and reply.get("code") in self.CODES and (len(reply) == 2 or len(reply) == 3 and reply.get("code") == "query_failed" and isinstance(reply.get("message"), str))):
            raise ValueError("invalid resource response")
        future.set_result(payload)

    def respond(self, writer, status, body):
        if writer.is_closing():
            return
        writer.write(("HTTP/1.1 %d Response\r\nContent-Type: application/json\r\nContent-Length: %d\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n" % (status, len(body))).encode("ascii") + body)

    def error(self, writer, status, code):
        self.respond(writer, status, json.dumps({"ok": False, "code": code}, separators=(",", ":")).encode("ascii"))

    async def serve(self, reader, writer):
        if self.closing or len(self.clients) >= 8:
            self.error(writer, 429, "quota_exceeded")
            writer.close()
            return
        self.clients.add(writer)
        stream, future, eof, answered = None, None, None, False
        try:
            header = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 5)
            lines = header[:-4].split(b"\r\n")
            if len(lines) > 17:
                raise ValueError("invalid request")
            request = lines[0].split(b" ")
            if len(request) != 3 or request[2] not in (b"HTTP/1.1", b"HTTP/1.0"):
                raise ValueError("invalid request")
            volume = self.volume_resources and request[1] == b"/volumes"
            if request[0] != b"POST" or (request[1] != b"/sql" and not volume):
                self.error(writer, 404, "invalid_request")
                return
            headers = {}
            for line in lines[1:]:
                name, value = line.decode("ascii").split(":", 1)
                name = name.lower()
                if not name or name.strip() != name or name in headers:
                    raise ValueError("invalid header")
                headers[name] = value.strip()
            length = headers.get("content-length", "")
            if not re.fullmatch(r"[0-9]{1,6}", length) or "transfer-encoding" in headers or "content-encoding" in headers or headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
                raise ValueError("invalid body")
            if int(length) > MAX_PAYLOAD:
                self.error(writer, 413, "invalid_request")
                return
            body = await asyncio.wait_for(reader.readexactly(int(length)), 5)
            parsed = json.loads(body.decode("utf-8"))
            operation = parsed.get("operation") if isinstance(parsed, dict) else None
            if volume != (isinstance(operation, str) and operation.startswith("volume.")):
                raise ValueError("invalid resource operation")
            if self.closing:
                return
            if len(self.pending) >= 8 or self.next_id > 0xffffffff:
                self.error(writer, 429, "quota_exceeded")
                return
            stream, self.next_id = self.next_id, self.next_id + 1
            future = asyncio.get_running_loop().create_future()
            self.pending[stream] = future
            self.bridge.send(32, stream, body)
            await asyncio.wait_for(self.bridge.out.drain(), 5)
            eof = asyncio.create_task(reader.read(1))
            done, _ = await asyncio.wait({future, eof}, timeout=31, return_when=asyncio.FIRST_COMPLETED)
            if eof in done:
                return
            if future not in done:
                self.error(writer, 504, "timeout")
                return
            payload = future.result()
            answered = True
            self.respond(writer, 200, payload)
            await asyncio.wait_for(writer.drain(), 5)
        except asyncio.CancelledError:
            pass
        except asyncio.TimeoutError:
            self.error(writer, 504, "timeout")
        except (ValueError, UnicodeError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            self.error(writer, 400, "invalid_request")
        except OSError:
            pass
        finally:
            if stream is not None:
                self.pending.pop(stream, None)
                if not answered and not self.closing:
                    self.bridge.send(34, stream)
            if future is not None and not future.done():
                future.cancel()
            if eof is not None and not eof.done():
                eof.cancel()
            self.clients.discard(writer)
            writer.close()

    async def close(self):
        self.closing = True
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()
        for future in list(self.pending.values()):
            if not future.done():
                future.cancel()
        for writer in list(self.clients):
            writer.close()


async def collect_logs(bridge, pipe, origin):
    window, count = time.monotonic(), 0
    while True:
        line = await pipe.readline()
        if not line:
            return
        now = time.monotonic()
        if now - window >= 1:
            window, count = now, 0
        count += 1
        # Up to 200 lines per second; the rest is counted and warned, never kept.
        if count == 201:
            bridge.log(3, "Too many log lines in one second: some lines were dropped.")
        if count <= 200:
            bridge.log(origin, line.decode("utf-8", "replace").rstrip("\r\n"))


async def collect_private_logs(bridge, pipe, origin):
    while data := await pipe.read(16384):
        bridge.send(LOG_RAW, 0, bytes([origin]) + data)
        await bridge.out.drain()


async def wait_ready(port, process):
    deadline = time.monotonic() + READY_TIMEOUT
    while time.monotonic() < deadline:
        if process.returncode is not None:
            return False
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return True
        except OSError:
            await asyncio.sleep(0.25)
    return False


async def read_frames(bridge, reader):
    while True:
        header = await reader.readexactly(9)
        kind, stream, length = struct.unpack(">BII", header)
        if length > MAX_PAYLOAD or stream == 0:
            raise ValueError("invalid frame")
        payload = await reader.readexactly(length) if length else b""
        if kind == 33 and bridge.resources is not None:
            bridge.resources.receive(stream, payload)
        elif not bridge.ready:
            raise ValueError("app is not ready yet")
        elif kind == OPEN:
            await bridge.open(stream)
        elif kind == DATA:
            bridge.data(stream, payload)
        elif kind == CLOSE:
            bridge.close(stream)
        else:
            raise ValueError("unknown picture")


async def main(job):
    port = job.get("port")
    if not isinstance(port, int) or not 1024 <= port <= 65535:
        fail(12, "Invalid port")
    loop = asyncio.get_running_loop()
    stdin = asyncio.StreamReader(limit=MAX_PAYLOAD * 2)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(stdin), sys.stdin.buffer)
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout.buffer)
    out = asyncio.StreamWriter(transport, protocol, None, loop)
    bridge = Bridge(port, out)
    if job.get("resources") is True:
        bridge.resources = AppResources(bridge, job.get("volume_resources", False))
        await bridge.resources.start()
    try:
        process = await asyncio.create_subprocess_exec(*launch_args(job), cwd=APP_DIR, env=app_environment(job, port), stdin=asyncio.subprocess.DEVNULL,
                                                       stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, start_new_session=True)
    except OSError as error:
        bridge.log(3, "The app could not start: " + str(error.strerror or "error"))
        bridge.send(EXIT, 0, b"127")
        await out.drain()
        return 127
    collector = collect_private_logs if job["protocol"] == SECRET_PROTOCOL else collect_logs
    logs = [loop.create_task(collector(bridge, process.stdout, 1)), loop.create_task(collector(bridge, process.stderr, 2))]

    def stop_app(*_):
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    loop.add_signal_handler(signal.SIGTERM, stop_app)
    frames = loop.create_task(read_frames(bridge, stdin))
    ready = loop.create_task(wait_ready(port, process))
    exited = loop.create_task(process.wait())
    done, _ = await asyncio.wait({frames, ready, exited}, return_when=asyncio.FIRST_COMPLETED)
    if ready in done and ready.result() and frames not in done and exited not in done:
        bridge.ready = True
        bridge.send(READY, 0)
        await out.drain()
        done, _ = await asyncio.wait({frames, exited}, return_when=asyncio.FIRST_COMPLETED)
    else:
        if ready in done and process.returncode is None:
            bridge.log(3, "The app did not accept connections on port %d within %d seconds." % (port, READY_TIMEOUT))
        stop_app()
    if not ready.done():
        ready.cancel()
    if frames.done():
        frames.exception()
    if exited not in done:
        # Invalid default input or frame: Dispatcher no longer speaks to this container.
        stop_app()
        await exited
    stop_app()
    if not frames.done():
        frames.cancel()
    if bridge.resources is not None:
        await bridge.resources.close()
    await asyncio.wait(logs, timeout=2)
    code = process.returncode if process.returncode is not None else 137
    bridge.send(EXIT, 0, str(code).encode("ascii"))
    try:
        await asyncio.wait_for(out.drain(), 5)
    except (asyncio.TimeoutError, OSError):
        pass
    return code


if __name__ == "__main__":
    loaded = read_job()
    try:
        result = asyncio.run(main(loaded))
    except Exception:  # noqa: BLE001 - terminate the container on supervisor failure without revealing details
        fail(13, "falha do supervisor do app")
    os._exit(0 if result == 0 else 10)
