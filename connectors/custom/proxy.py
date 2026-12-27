"""HTTP proxy for a connector running with Docker network mode none."""
import contextlib
import http.client
import http.server
import os
import select
import socket
import threading
import urllib.parse

EGRESS_SOCKET = "/run/datacube/database-egress.sock"
EGRESS_TIMEOUT = 15
HTTP_MAX_BYTES = 16 << 20
HOP_HEADERS = frozenset({
    "connection", "proxy-connection", "proxy-authorization", "proxy-authenticate",
    "keep-alive", "transfer-encoding", "trailer", "te", "upgrade",
})


def gate_socket(authority, token):
    upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    upstream.settimeout(EGRESS_TIMEOUT)
    try:
        upstream.connect(EGRESS_SOCKET)
        request = (
            f"CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n"
            f"Proxy-Authorization: Bearer {token}\r\n\r\n"
        )
        upstream.sendall(request.encode("ascii"))
        reply = bytearray()
        while not reply.endswith(b"\r\n\r\n"):
            byte = upstream.recv(1)
            if not byte or len(reply) >= 4096:
                raise OSError("egress_denied")
            reply.extend(byte)
        if not reply.startswith(b"HTTP/1.1 200 "):
            raise OSError("egress_denied")
        return upstream
    except BaseException:
        upstream.close()
        raise


def relay(client, upstream):
    peers = {client: upstream, upstream: client}
    while peers:
        ready, _, _ = select.select(list(peers), [], [], EGRESS_TIMEOUT)
        if not ready:
            return
        for current in ready:
            other = peers[current]
            data = current.recv(65536)
            if data:
                other.sendall(data)
            else:
                del peers[current]
                with contextlib.suppress(OSError):
                    other.shutdown(socket.SHUT_WR)


def proxy_handler(host, port, tls, tokens):
    authority = f"{host}:{port}"
    tokens = iter(tokens)
    token_lock = threading.Lock()

    def open_gate():
        with token_lock:
            token = next(tokens, None)
        if token is None:
            raise OSError("egress_budget")
        return gate_socket(authority, token)

    class Handler(http.server.BaseHTTPRequestHandler):
        timeout = EGRESS_TIMEOUT

        def log_message(self, *_args):
            pass

        def do_CONNECT(self):
            if not tls or self.path.lower() != authority:
                self.send_error(403)
                return
            try:
                upstream = open_gate()
            except OSError:
                self.send_error(502)
                return
            with upstream:
                self.send_response_only(200, "Connection established")
                self.end_headers()
                with contextlib.suppress(OSError):
                    relay(self.connection, upstream)

        def forward(self):
            try:
                target = urllib.parse.urlsplit(self.path)
                if (
                    tls or target.scheme != "http" or target.hostname != host or
                    (target.port or 80) != port or target.username is not None or
                    target.password is not None or target.fragment or
                    self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) > 1
                ):
                    self.send_error(403)
                    return
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 <= length <= HTTP_MAX_BYTES:
                    self.send_error(413)
                    return
                body = self.rfile.read(length) if length else None
                blocked = HOP_HEADERS | {"host", "content-length"} | connection_headers(self.headers.get_all("Connection", []))
                headers = {name: value for name, value in self.headers.items() if name.lower() not in blocked}
                connection = http.client.HTTPConnection(host, port, timeout=EGRESS_TIMEOUT)
                connection.sock = open_gate()
                try:
                    path = urllib.parse.urlunsplit(("", "", target.path or "/", target.query, ""))
                    connection.request(self.command, path, body, headers)
                    response = connection.getresponse()
                    data = response.read(HTTP_MAX_BYTES + 1)
                    if len(data) > HTTP_MAX_BYTES:
                        self.send_error(502)
                        return
                    self.send_response_only(response.status)
                    blocked = HOP_HEADERS | {"content-length"} | connection_headers(
                        [value for name, value in response.getheaders() if name.lower() == "connection"]
                    )
                    for name, value in response.getheaders():
                        if name.lower() not in blocked:
                            self.send_header(name, value)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(data)
                finally:
                    connection.close()
            except (OSError, ValueError, http.client.HTTPException):
                self.send_error(502)

        do_GET = do_HEAD = do_POST = forward

    return Handler


def connection_headers(values):
    return {name.strip().lower() for value in values for name in value.split(",")}


@contextlib.contextmanager
def connector_proxy(host, port, tls, tokens):
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), proxy_handler(host, port, tls, tokens)) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        proxy = f"http://127.0.0.1:{server.server_port}"
        settings = {"http_proxy": proxy, "https_proxy": proxy, "no_proxy": ""}
        previous = {name: os.environ.get(name) for name in settings}
        os.environ.update(settings)
        try:
            yield
        finally:
            for name, value in previous.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
            server.shutdown()
            thread.join()
