"""Runtime tests REST managed (DAT-248, slice 3). Run without network, with false transport; real transport is only exercised in refusals.

    python -I -B connectors/managed/tests/test_rest_source.py In

the runtime image (python:3.12-slim), like the other connector tests:

    Docker run --rm --network none --read-only --user 10001:10001 -v <repo>/connectors:/c:ro python:3.12-slim python -I -B /c/managed/tests/test_rest_source.py
"""
import base64
import contextlib
import datetime
import http.server
import io
import json
import os
import sys
import threading
import traceback
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), "custom"))

# The sandbox has pyspark-client; here is enough what the spec uses: StructType with simpleString() per type.
_pyspark = types.ModuleType("pyspark")
_sql = types.ModuleType("pyspark.sql")
_types = types.ModuleType("pyspark.sql.types")


class _Type:
    name = ""

    def simpleString(self):
        return self.name


def _make(name, simple):
    return type(name, (_Type,), {"name": simple})


_types.StringType = _make("StringType", "string")
_types.LongType = _make("LongType", "bigint")
_types.BooleanType = _make("BooleanType", "boolean")
_types.DateType = _make("DateType", "date")
_types.TimestampType = _make("TimestampType", "timestamp")


class StructField:
    def __init__(self, name, data_type, nullable):
        self.name, self.dataType, self.nullable = name, data_type, nullable


class StructType:
    def __init__(self, fields):
        self.fields = fields


_types.StructField, _types.StructType = StructField, StructType
_sql.types = _types
_pyspark.sql = _sql
sys.modules.update({"pyspark": _pyspark, "pyspark.sql": _sql, "pyspark.sql.types": _types})

import rest_source as rs  # noqa: E402
import ingest  # noqa: E402

SECRET = "credential-synthetic-7f3a9c"


def spec(**patch):
    base = {
        "auth": {"kind": "bearer", "apiKeyIn": None, "apiKeyName": None, "apiKeyPrefix": None, "tokenPath": None},
        "host": "api.acme.com", "port": 443, "basePath": "", "headers": [{"name": "X-Version", "value": "2026-01-01"}],
        "objects": [{
            "name": "orders", "path": "/v1/orders", "method": "GET",
            "pagination": {"kind": "cursor", "param": "cursor", "limitParam": "limit", "nextPath": "meta.next", "pageSize": 2},
            "cursorField": "updated_at", "ingestionType": "append", "primaryKeys": ["id"], "itemsPath": "data", "cursorParam": "updated_after",
            "columns": [
                {"name": "id", "type": "integer", "nullable": False, "path": None},
                {"name": "updated_at", "type": "timestamp", "nullable": False, "path": None},
                {"name": "status", "type": "string", "nullable": True, "path": "state.code"},
            ],
        }],
        "limits": {},
    }
    base.update(patch)
    return base


class FakeTransport:
    """Responses in queue, path or order; records each call (method, target, headers)."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, method, target, headers, body):
        self.calls.append((method, target, dict(headers), body))
        if not self.responses:
            raise AssertionError("unplanned response")
        status, headers_out, payload = self.responses.pop(0)
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")
        return status, {k.lower(): v for k, v in headers_out.items()}, data


def ok(body, **headers):
    return (200, headers, body)


def connector(transport, options=None, **patch):
    opts = {"__managed": spec(**patch), "token": SECRET}
    opts.update(options or {})
    clock = {"now": 0.0}
    sleeps = []

    def sleep(seconds):
        sleeps.append(seconds)
        clock["now"] += seconds

    c = rs.LakeflowConnect(opts, transport=transport, clock=lambda: clock["now"], sleep=sleep)
    c._test_clock, c._test_sleeps = clock, sleeps
    return c


def page(ids, nxt=None, at="2026-01-0{}T00:00:00Z"):
    return {"data": [{"id": i, "updated_at": at.format(i), "state": {"code": "open"}} for i in ids], "meta": {"next": nxt}}


class AuthTests(unittest.TestCase):
    def test_bearer_and_static_headers(self):
        t = FakeTransport([ok(page([1]))])
        connector(t).list_tables()
        method, target, headers, _ = t.calls[0]
        self.assertEqual((method, target), ("GET", "/v1/orders?limit=1"))
        self.assertEqual(headers["Authorization"], "Bearer " + SECRET)
        self.assertEqual(headers["X-Version"], "2026-01-01")

    def test_basic(self):
        t = FakeTransport([ok(page([1]))])
        connector(t, {"username": "ana", "password": SECRET}, auth={"kind": "basic"}).list_tables()
        self.assertEqual(t.calls[0][2]["Authorization"], "Basic " + base64.b64encode(("ana:" + SECRET).encode()).decode())

    def test_api_key_header_with_prefix_and_query(self):
        t = FakeTransport([ok(page([1]))])
        connector(t, {"api_key": SECRET}, auth={"kind": "api_key", "apiKeyIn": "header", "apiKeyName": "Authorization", "apiKeyPrefix": "Token token="}).list_tables()
        self.assertEqual(t.calls[0][2]["Authorization"], "Token token=" + SECRET)
        t = FakeTransport([ok(page([1]))])
        connector(t, {"api_key": SECRET}, auth={"kind": "api_key", "apiKeyIn": "query", "apiKeyName": "key"}).list_tables()
        self.assertIn("key=" + SECRET, t.calls[0][1])
        self.assertNotIn("Authorization", t.calls[0][2])

    def test_client_credentials_exchanges_once(self):
        t = FakeTransport([ok({"access_token": "tok-1"}), ok(page([1])), ok(page([1]))])
        c = connector(t, {"client_id": "app", "client_secret": SECRET}, auth={"kind": "client_credentials", "tokenPath": "/oauth/token"})
        c.list_tables()
        c.list_tables()  # the probe only rotates once; the second listing does not call the network
        rows, _ = c.read_table("orders", {}, {})
        self.assertEqual(t.calls[0][:2], ("POST", "/oauth/token"))
        self.assertIn("client_secret=" + SECRET, t.calls[0][3].decode())
        self.assertNotIn("Authorization", t.calls[0][2])
        self.assertEqual(t.calls[1][2]["Authorization"], "Bearer tok-1")
        self.assertEqual(len([c for c in t.calls if c[1] == "/oauth/token"]), 1)

    def test_missing_secret_is_credential_rejected(self):
        with self.assertRaises(rs.CredentialRejected):
            connector(FakeTransport([]), {"token": ""}).list_tables()

    def test_401_and_403_are_credential_rejected_without_body(self):
        for status in (401, 403):
            t = FakeTransport([(status, {}, {"error": "bad key " + SECRET})])
            with self.assertRaises(rs.CredentialRejected) as caught:
                connector(t).list_tables()
            self.assertEqual(str(caught.exception), "")


class PaginationTests(unittest.TestCase):
    def read(self, c, offset=None):
        rows, nxt = c.read_table("orders", offset or {}, {})
        return list(rows), nxt

    def test_cursor_follows_next_until_empty(self):
        t = FakeTransport([ok(page([1, 2], "c2")), ok(page([3], None))])
        rows, nxt = self.read(connector(t))
        self.assertEqual([r["id"] for r in rows], [1, 2, 3])
        self.assertEqual([c[1] for c in t.calls], ["/v1/orders?limit=2", "/v1/orders?limit=2&cursor=c2"])
        self.assertEqual(nxt, {"cursor": "2026-01-03T00:00:00Z"})
        self.assertEqual(rows[0]["updated_at"], datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
        self.assertEqual(rows[0]["status"], "open")

    def test_next_token_and_stop_on_empty_page(self):
        pg = {"kind": "next_token", "param": "page_token", "limitParam": None, "nextPath": "next_page_token", "pageSize": None}
        t = FakeTransport([ok({"data": [{"id": 1, "updated_at": 5, "state": {}}], "next_page_token": "t2"}), ok({"data": [], "next_page_token": "t3"})])
        s = spec()
        s["objects"][0]["pagination"] = pg
        rows, nxt = self.read(connector(t, **s))
        self.assertEqual(len(rows), 1)
        self.assertEqual(t.calls[1][1], "/v1/orders?page_token=t2")
        self.assertEqual(nxt, {"cursor": 5})

    def test_page_and_offset(self):
        for kind, params in (("page", ["p=1", "p=2"]), ("offset", ["p=0", "p=2"])):
            s = spec()
            s["objects"][0]["pagination"] = {"kind": kind, "param": "p", "limitParam": "n", "nextPath": None, "pageSize": 2}
            t = FakeTransport([ok(page([1, 2])), ok(page([3]))])
            rows, _ = self.read(connector(t, **s))
            self.assertEqual(len(rows), 3, kind)
            self.assertEqual([c[1] for c in t.calls], ["/v1/orders?n=2&" + params[0], "/v1/orders?n=2&" + params[1]], kind)

    def test_link_header_and_link_in_body_same_host_only(self):
        s = spec()
        s["objects"][0]["pagination"] = {"kind": "link", "param": None, "limitParam": None, "nextPath": None, "pageSize": None}
        t = FakeTransport([ok(page([1]), Link='<https://api.acme.com/v1/orders?page=2>; rel="next", <https://api.acme.com/v1/orders?page=9>; rel="last"'), ok(page([2]))])
        rows, _ = self.read(connector(t, **s))
        self.assertEqual(len(rows), 2)
        self.assertEqual(t.calls[1][1], "/v1/orders?page=2")
        for bad in ("https://evil.example/v1/orders?page=2", "http://api.acme.com/v1/orders?page=2", "https://api.acme.com:8443/x"):
            t = FakeTransport([ok(page([1]), Link="<" + bad + '>; rel="next"')])
            with self.assertRaises(rs.RedirectDenied, msg=bad):
                self.read(connector(t, **s))
        s["objects"][0]["pagination"]["nextPath"] = "links.next"
        t = FakeTransport([ok({**page([1]), "links": {"next": "https://api.acme.com/v1/orders?page=2"}}), ok({**page([2]), "links": {}})])
        rows, _ = self.read(connector(t, **s))
        self.assertEqual(len(rows), 2)

    def test_incremental_cursor_filters_and_sends_param(self):
        t = FakeTransport([ok(page([1, 2, 3], None))])
        rows, nxt = self.read(connector(t), {"cursor": "2026-01-02T00:00:00Z"})
        self.assertEqual([r["id"] for r in rows], [3])
        self.assertEqual(nxt, {"cursor": "2026-01-03T00:00:00Z"})
        self.assertIn("updated_after=2026-01-02T00%3A00%3A00Z", t.calls[0][1])
        t = FakeTransport([ok(page([1], None))])
        rows, nxt = self.read(connector(t), {"cursor": "2026-01-05T00:00:00Z"})
        self.assertEqual(rows, [])
        self.assertEqual(nxt, {"cursor": "2026-01-05T00:00:00Z"}, "No new line the cursor is where it was")
        with self.assertRaises(rs.ResponseInvalid):
            self.read(connector(FakeTransport([ok(page([1]))])), {"cursor": 7})

    def test_snapshot_has_no_cursor(self):
        s = spec()
        s["objects"][0].update(ingestionType="snapshot", cursorField=None, cursorParam=None)
        t = FakeTransport([ok(page([1, 2], None))])
        rows, nxt = self.read(connector(t, **s), {"cursor": "ignored"})
        self.assertEqual(len(rows), 2)
        self.assertEqual(nxt, {})
        self.assertNotIn("updated_after", t.calls[0][1])


class LimitTests(unittest.TestCase):
    def test_rows_bytes_pages_and_total_time(self):
        s = spec(limits={"maxRows": 2})
        with self.assertRaises(rs.LimitExceeded):
            list(connector(FakeTransport([ok(page([1, 2], "x")), ok(page([3], None))]), **s).read_table("orders", {}, {})[0])
        s = spec(limits={"maxBytesPerCall": 64})
        with self.assertRaises(rs.LimitExceeded):
            connector(FakeTransport([ok(page([1, 2, 3, 4, 5]))]), **s).list_tables()
        s = spec(limits={"maxPages": 2})
        with self.assertRaises(rs.LimitExceeded):
            list(connector(FakeTransport([ok(page([1, 2], "a")), ok(page([3, 4], "b")), ok(page([5], None))]), **s).read_table("orders", {}, {})[0])
        c = connector(FakeTransport([ok(page([1]))]), limits={"totalTimeoutSeconds": 5})
        c._test_clock["now"] = 6.0
        with self.assertRaises(rs.LimitExceeded):
            c.list_tables()

    def test_429_honours_retry_after_then_gives_up(self):
        t = FakeTransport([(429, {"Retry-After": "2"}, b""), ok(page([1]))])
        c = connector(t)
        c.list_tables()
        self.assertEqual(c._test_sleeps, [2.0])
        self.assertEqual(len(t.calls), 2)
        for raw in ("nan", "NaN", "inf", "-inf", "1e999", "x", ""):
            t = FakeTransport([(429, {"Retry-After": raw}, b""), ok(page([1]))])
            c = connector(t)
            c.list_tables()
            self.assertEqual(c._test_sleeps, [1.0], "Retry-After " + raw + " vale 1 s")
        t = FakeTransport([(429, {"Retry-After": "-5"}, b""), ok(page([1]))])
        c = connector(t)
        c.list_tables()
        self.assertEqual(c._test_sleeps, [0.0])
        t = FakeTransport([(429, {"Retry-After": "999"}, b"")])
        c = connector(t, limits={"totalTimeoutSeconds": 10})
        with self.assertRaises(rs.LimitExceeded, msg="espera maior que o tempo restante não dorme"):
            c.list_tables()
        self.assertEqual(c._test_sleeps, [])
        t = FakeTransport([(429, {}, b"")] * 4)
        with self.assertRaises(rs.RateLimited):
            connector(t).list_tables()
        self.assertEqual(len(t.calls), 4)

    def test_5xx_backs_off_then_unreachable(self):
        t = FakeTransport([(503, {}, b"down"), (502, {}, b""), ok(page([1]))])
        c = connector(t)
        c.list_tables()
        self.assertEqual(c._test_sleeps, [0.5, 1.0])
        t = FakeTransport([(500, {}, b"boom " + SECRET.encode())] * 4)
        with self.assertRaises(rs.ProviderUnreachable):
            connector(t).list_tables()

    def test_redirect_404_and_bad_json(self):
        with self.assertRaises(rs.RedirectDenied):
            connector(FakeTransport([(302, {"Location": "https://api.acme.com/elsewhere"}, b"")])).list_tables()
        with self.assertRaises(rs.ObjectUnavailable):
            connector(FakeTransport([(404, {}, b"")])).list_tables()
        with self.assertRaises(rs.ResponseInvalid):
            connector(FakeTransport([(200, {}, b"<html>")])).list_tables()
        with self.assertRaises(rs.ResponseInvalid):
            list(connector(FakeTransport([ok({"data": [{"id": None, "updated_at": 1, "state": {}}]})])).read_table("orders", {}, {})[0])


class ConversionTests(unittest.TestCase):
    def test_types(self):
        self.assertEqual(rs.convert(1_700_000_000_000, "timestamp"), datetime.datetime(2023, 11, 14, 22, 13, 20, tzinfo=datetime.timezone.utc))
        self.assertEqual(rs.convert("2026-02-03T04:05:06+02:00", "timestamp").hour, 2)
        self.assertEqual(rs.convert("2026-02-03", "date"), datetime.date(2026, 2, 3))
        self.assertEqual(rs.convert({"b": 1, "a": [2]}, "string"), '{"a":[2],"b":1}')
        self.assertEqual(rs.convert("42", "integer"), 42)
        self.assertEqual(rs.convert("TRUE", "boolean"), True)
        for value, kind in ((True, "integer"), ("x", "integer"), ("maybe", "boolean"), (3, "date"), (True, "timestamp"), ("not a date", "timestamp")):
            with self.assertRaises(rs.ResponseInvalid, msg=(value, kind)):
                rs.convert(value, kind)


class RealTransportTests(unittest.TestCase):
    def test_without_proxy_nothing_leaves(self):
        with patched_env(https_proxy=None):
            with self.assertRaises(rs.EgressDenied):
                rs.proxy_transport("api.acme.com", 443, 1)
        with patched_env(https_proxy="http://10.0.0.9:3128"):
            with self.assertRaises(rs.EgressDenied, msg="só o proxy local do worker"):
                rs.proxy_transport("api.acme.com", 443, 1)

    def test_connect_refused_by_proxy_is_egress_denied_and_only_https(self):
        seen = []

        class Proxy(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_CONNECT(self):
                seen.append(self.path)
                self.send_error(403)

        server = http.server.HTTPServer(("127.0.0.1", 0), Proxy)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with patched_env(https_proxy=f"http://127.0.0.1:{server.server_port}"):
                send = rs.proxy_transport("api.acme.com", 443, 2)
                with self.assertRaises(rs.EgressDenied):
                    send("GET", "/v1/orders", {"Authorization": "Bearer " + SECRET}, None)
        finally:
            server.shutdown()
            thread.join()
        self.assertEqual(seen, ["api.acme.com:443"], "the proxy request is always CONNECT to the declared host (TLS end-to-end); there is no http path")


class SecretNeverLeaksTests(unittest.TestCase):
    def test_failures_carry_no_secret_in_text_or_output(self):
        scenarios = [
            FakeTransport([(401, {}, b"denied " + SECRET.encode())]),
            FakeTransport([(500, {}, {"echo": SECRET})] * 4),
            FakeTransport([(302, {"Location": "https://api.acme.com/?k=" + SECRET}, b"")]),
            FakeTransport([(200, {}, b"not json " + SECRET.encode())]),
        ]
        for t in scenarios:
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                try:
                    connector(t, {"api_key": SECRET}, auth={"kind": "api_key", "apiKeyIn": "query", "apiKeyName": "key"}).list_tables()
                    self.fail("deveria falhar")
                except rs.ConnectorFailure as error:
                    caught = error
                    text = str(error) + repr(error) + "".join(traceback.format_exception(error)) + repr(error.args) + repr(vars(error))
            self.assertNotIn(SECRET, text)
            self.assertNotIn(SECRET, out.getvalue() + err.getvalue())
            self.assertEqual(str(caught), "")
            self.assertIn(SECRET, t.calls[0][1], "the secret only exists in the call to the provider")


class IngestProtocolTests(unittest.TestCase):
    def test_describe_and_rows_through_the_custom_worker_code(self):
        t = FakeTransport([ok(page([1])), ok(page([1, 2], "n")), ok(page([3], None))])
        c = connector(t)
        description = ingest.describe_table(c, "orders", {})
        self.assertEqual(description, {
            "name": "orders", "ingestionType": "append", "primaryKeys": ["id"], "cursorField": "updated_at",
            "columns": [
                {"name": "id", "nullable": False, "type": "integer"},
                {"name": "updated_at", "nullable": False, "type": "timestamp", "timezone": "UTC"},
                {"name": "status", "nullable": True, "type": "string"},
            ],
        })
        records, nxt = c.read_table("orders", {}, {})
        rows = list(ingest.table_rows(records, description["columns"]))
        self.assertEqual([r[0] for r in rows], [1, 2, 3])
        self.assertEqual(ingest.bounded_offset(nxt), {"cursor": "2026-01-03T00:00:00Z"})
        with self.assertRaises(rs.ObjectUnavailable):
            c.get_table_schema("nope", {})

    def test_failure_class_name_is_a_short_identifier(self):
        for name in ("CredentialRejected", "EgressDenied", "ProviderUnreachable", "ObjectUnavailable", "ResponseInvalid", "LimitExceeded", "RateLimited", "RedirectDenied"):
            self.assertTrue(issubclass(getattr(rs, name), rs.ConnectorFailure))
            self.assertRegex(name, r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


@contextlib.contextmanager
def patched_env(**values):
    previous = {name: os.environ.get(name) for name in values}
    for name, value in values.items():
        if value is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = value
    try:
        yield
    finally:
        for name, value in previous.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


if __name__ == "__main__":
    unittest.main(verbosity=1)
