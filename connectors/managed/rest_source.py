"""Generic runtime REST directed by spec (DAT-248, CON area, slice 3). A

LakeflowConnect class for every runtime `rest` managed connector: a spec (auth, host, objects, pagination, cursor, columns and limits) arrives in
options["__managed"], mounted by the API from the record; the credentials arrives in the other options, coming from the vault by the worker. Runs on
the same Custom Connector sandbox, without own network: every call is HTTPS by CONNECT in the local proxy (connectors/custom/proxy.py), which
only accepts the declared host and port and exits through the gateway, where the name is solved and the IP conferred as public and fixed on the

connection. Rules that do not depend on the spec: only https; only the declared host; never follows redirection; never copies body 4xx/5xx; no
exception loads message (the class is the closed code, and it is only its name that the worker returns); secret only enters the call header/consultation.
"""
import base64
import datetime
import http.client
import json
import os
import ssl
import time
import urllib.parse

from pyspark.sql.types import BooleanType, DateType, LongType, StringType, StructField, StructType, TimestampType

DEFAULT_PORT = 443
LIMITS = {
    "maxRows": 100_000,
    "maxBytesPerCall": 16 << 20,
    "maxBytesTotal": 64 << 20,
    "maxPages": 200,
    "callTimeoutSeconds": 15,
    "totalTimeoutSeconds": 50,
    "retries": 3,
}
BACKOFF_SECONDS = (0.5, 1.0, 2.0)
REDIRECTS = {301, 302, 303, 307, 308}
RETRY_AFTER_MAX = 20.0
SPARK_TYPES = {"string": StringType, "integer": LongType, "boolean": BooleanType, "date": DateType, "timestamp": TimestampType}


class ConnectorFailure(Exception):
    """Closed code: the class is code; there is never message (it could load credential or provider body)."""

    def __init__(self):
        super().__init__()


class CredentialRejected(ConnectorFailure):
    pass


class EgressDenied(ConnectorFailure):
    pass


class ProviderUnreachable(ConnectorFailure):
    pass


class ObjectUnavailable(ConnectorFailure):
    pass


class ResponseInvalid(ConnectorFailure):
    pass


class LimitExceeded(ConnectorFailure):
    pass


class RateLimited(ConnectorFailure):
    pass


class RedirectDenied(ConnectorFailure):
    pass


def proxy_transport(host, port, timeout):
    """Real transport: CONNECT in the local proxy (https_proxy, put by the worker) and TLS end in order to the host declared as servirname."""
    proxy = os.environ.get("https_proxy") or ""
    parsed = urllib.parse.urlsplit(proxy)
    if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port:
        raise EgressDenied()
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2

    def send(method, path, headers, body):
        connection = http.client.HTTPSConnection(parsed.hostname, parsed.port, timeout=timeout, context=context)
        try:
            connection.set_tunnel(host, port)
            try:
                connection.request(method, path, body, headers)
            except ssl.SSLCertVerificationError:
                raise EgressDenied() from None
            except OSError as error:
                # http.client raises OSError("Tunnel connection failed: ...") when the proxy refuses CONNECT.
                if "Tunnel connection failed" in str(error):
                    raise EgressDenied() from None
                raise ProviderUnreachable() from None
            except http.client.HTTPException:
                raise ProviderUnreachable() from None
            try:
                response = connection.getresponse()
                data = response.read(LIMITS["maxBytesPerCall"] + 1)
            except (OSError, http.client.HTTPException):
                raise ProviderUnreachable() from None
            return response.status, {name.lower(): value for name, value in response.getheaders()}, data
        finally:
            connection.close()

    return send


def _walk(value, path):
    if path is None:
        return value
    for part in path.split("."):
        if isinstance(value, dict):
            value = value.get(part)
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


def _ordered(value):
    """Comparable and serializable cursor value: text or number; nothing more."""
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ResponseInvalid()
    return value


def _later(value, last):
    if last is None:
        return True
    if isinstance(value, str) != isinstance(last, str):
        raise ResponseInvalid()
    return value > last


def _timestamp(value):
    if isinstance(value, bool):
        raise ResponseInvalid()
    if isinstance(value, (int, float)):
        seconds = value / 1000 if abs(value) >= 1e11 else value
        try:
            return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc)
        except (OverflowError, OSError, ValueError):
            raise ResponseInvalid() from None
    if isinstance(value, str):
        try:
            parsed = datetime.datetime.fromisoformat(value.strip())
        except ValueError:
            raise ResponseInvalid() from None
        return parsed.replace(tzinfo=datetime.timezone.utc) if parsed.tzinfo is None else parsed.astimezone(datetime.timezone.utc)
    raise ResponseInvalid()


def convert(value, kind):
    if value is None:
        return None
    if kind == "string":
        if isinstance(value, str):
            return value
        if isinstance(value, bool):
            return "true" if value else "false"
        if isinstance(value, (int, float)):
            return str(value)
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if kind == "integer":
        if isinstance(value, bool):
            raise ResponseInvalid()
        if isinstance(value, int):
            return value
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, str) and value.strip().lstrip("-").isdigit():
            return int(value.strip())
        raise ResponseInvalid()
    if kind == "boolean":
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.lower() in ("true", "false"):
            return value.lower() == "true"
        raise ResponseInvalid()
    if kind == "date":
        if isinstance(value, str):
            try:
                return datetime.date.fromisoformat(value.strip()[:10])
            except ValueError:
                raise ResponseInvalid() from None
        raise ResponseInvalid()
    if kind == "timestamp":
        return _timestamp(value)
    raise ResponseInvalid()


class LakeflowConnect:
    def __init__(self, options, transport=None, clock=None, sleep=None):
        spec = options.get("__managed")
        if not isinstance(spec, dict):
            raise ResponseInvalid()
        self.spec = spec
        self.auth = spec["auth"]
        self.host = spec["host"]
        self.port = int(spec.get("port") or DEFAULT_PORT)
        self.base_path = spec.get("basePath") or ""
        self.headers = {h["name"]: h["value"] for h in spec.get("headers", [])}
        self.objects = {o["name"]: o for o in spec["objects"]}
        self.limits = {**LIMITS, **{k: v for k, v in (spec.get("limits") or {}).items() if k in LIMITS}}
        self.values = {k: v for k, v in options.items() if not k.startswith("__")}
        self.clock = clock or time.monotonic
        self.sleep = sleep or time.sleep
        self.transport = transport or proxy_transport(self.host, self.port, self.limits["callTimeoutSeconds"])
        self.started = self.clock()
        self.bytes_total = 0
        self.token = None
        self.probed = False

    # --- credencial ---------------------------------------------------------------------------------------------------
    def _secret(self, name):
        value = self.values.get(name)
        if not isinstance(value, str) or not value:
            raise CredentialRejected()
        return value

    def _authorize(self, headers, query):
        kind = self.auth["kind"]
        if kind == "none":
            return
        if kind == "basic":
            pair = (self.values.get("username") or "") + ":" + self._secret("password")
            headers["Authorization"] = "Basic " + base64.b64encode(pair.encode("utf-8")).decode("ascii")
        elif kind == "bearer":
            headers["Authorization"] = "Bearer " + self._secret("token")
        elif kind == "api_key":
            value = (self.auth.get("apiKeyPrefix") or "") + self._secret("api_key")
            if self.auth.get("apiKeyIn") == "query":
                query[self.auth["apiKeyName"]] = value
            else:
                headers[self.auth["apiKeyName"]] = value
        elif kind == "client_credentials":
            headers["Authorization"] = "Bearer " + self._client_token()
        else:
            raise CredentialRejected()

    def _client_token(self):
        if self.token is None:
            form = urllib.parse.urlencode({
                "grant_type": "client_credentials",
                "client_id": self.values.get("client_id") or "",
                "client_secret": self._secret("client_secret"),
            })
            body = self._json("POST", self.auth["tokenPath"], {}, {"Content-Type": "application/x-www-form-urlencoded"}, form.encode("ascii"), authorize=False)
            token = body.get("access_token") if isinstance(body, dict) else None
            if not isinstance(token, str) or not token:
                raise CredentialRejected()
            self.token = token
        return self.token

    # ---called --------------------------------------------------------------------------------------------------------------------
    def _remaining(self):
        left = self.limits["totalTimeoutSeconds"] - (self.clock() - self.started)
        if left <= 0:
            raise LimitExceeded()
        return left

    def _wait(self, seconds):
        if seconds > self._remaining():
            raise LimitExceeded()
        self.sleep(seconds)

    def _retry_after(self, headers):
        raw = headers.get("retry-after", "")
        try:
            seconds = float(raw)
        except ValueError:
            seconds = 1.0
        # NaN and infinity pass through min/max (NaN never compares) and would reach the sleep: worth 1 s, as invalid text.
        if seconds != seconds or seconds in (float("inf"), float("-inf")):
            seconds = 1.0
        return min(max(seconds, 0.0), RETRY_AFTER_MAX)

    def _json(self, method, path, query, headers, body=None, authorize=True):
        return self._request(method, path, query, headers, body, authorize)[0]

    def _request(self, method, path, query, headers, body=None, authorize=True):
        """A call with retainer: JSON of the body and response headers (only Link is read)."""
        if not path.startswith("/"):
            raise RedirectDenied()
        headers = {"Accept": "application/json", **self.headers, **headers}
        query = dict(query)
        if authorize:
            self._authorize(headers, query)
        target = path + ("&" if "?" in path else "?") + urllib.parse.urlencode(query) if query else path
        attempt = 0
        while True:
            self._remaining()
            status, response_headers, data = self.transport(method, target, headers, body)
            self.bytes_total += len(data)
            if len(data) > self.limits["maxBytesPerCall"] or self.bytes_total > self.limits["maxBytesTotal"]:
                raise LimitExceeded()
            if 200 <= status < 300:
                try:
                    return (json.loads(data.decode("utf-8")) if data else None), response_headers
                except (UnicodeDecodeError, ValueError):
                    raise ResponseInvalid() from None
            if status in REDIRECTS:
                raise RedirectDenied()
            if status in (401, 403):
                raise CredentialRejected()
            if status == 404:
                raise ObjectUnavailable()
            if status == 429 or status >= 500:
                if attempt >= self.limits["retries"]:
                    raise RateLimited() if status == 429 else ProviderUnreachable()
                self._wait(self._retry_after(response_headers) if status == 429 else BACKOFF_SECONDS[min(attempt, len(BACKOFF_SECONDS) - 1)])
                attempt += 1
                continue
            raise ResponseInvalid()

    def _next_link(self, body, headers, pagination):
        if pagination.get("nextPath") is not None:
            link = _walk(body, pagination["nextPath"])
        else:
            link = None
            for part in headers.get("link", "").split(","):
                pieces = part.strip().split(";")
                if any(p.strip().lower() in ('rel="next"', "rel=next") for p in pieces[1:]):
                    link = pieces[0].strip().strip("<>")
        if link in (None, ""):
            return None
        if not isinstance(link, str):
            raise ResponseInvalid()
        parsed = urllib.parse.urlsplit(link)
        if parsed.scheme != "https" or parsed.hostname != self.host or (parsed.port or DEFAULT_PORT) != self.port or parsed.username or parsed.password or parsed.fragment:
            raise RedirectDenied()
        return parsed.path + ("?" + parsed.query if parsed.query else "")

    def _pages(self, obj, extra_query):
        pagination = obj["pagination"]
        kind, param, limit_param = pagination["kind"], pagination.get("param"), pagination.get("limitParam")
        size = pagination.get("pageSize")
        query = dict(extra_query)
        if limit_param and size:
            query[limit_param] = str(size)
        page, offset, cursor, path = 1, 0, None, self.base_path + obj["path"]
        pages = 0
        while True:
            if pages >= self.limits["maxPages"]:
                raise LimitExceeded()
            call = dict(query)
            if kind == "page":
                call[param] = str(page)
            elif kind == "offset":
                call[param] = str(offset)
            elif kind in ("cursor", "next_token") and cursor is not None:
                call[param] = cursor
            if kind == "link" and pages:
                body, headers = self._call(obj, path, {})
            else:
                body, headers = self._call(obj, path, call)
            items = _walk(body, obj.get("itemsPath"))
            if items is None:
                items = []
            if not isinstance(items, list) or any(not isinstance(item, dict) for item in items):
                raise ResponseInvalid()
            pages += 1
            yield items
            if kind == "none" or not items:
                return
            if kind in ("page", "offset"):
                if size is None or len(items) < size:
                    return
                page += 1
                offset += len(items)
            elif kind in ("cursor", "next_token"):
                cursor = _walk(body, pagination["nextPath"])
                if cursor in (None, ""):
                    return
                if not isinstance(cursor, (str, int)) or isinstance(cursor, bool):
                    raise ResponseInvalid()
                cursor = str(cursor)
            elif kind == "link":
                path = self._next_link(body, headers, pagination)
                if path is None:
                    return
            else:
                raise ResponseInvalid()

    def _call(self, obj, path, query):
        return self._request(obj["method"], path, query, {})

    # --- contrato LakeflowConnect ----------------------------------------------------------------------------------
    def _probe(self):
        """Connection test: a minimum call to the first object; 401/403 turns credential_rejected before any reading."""
        if self.probed:
            return
        first = next(iter(self.spec["objects"]), None)
        if first is None:
            raise ObjectUnavailable()
        limit = first["pagination"].get("limitParam")
        self._json(first["method"], self.base_path + first["path"], {limit: "1"} if limit else {}, {})
        self.probed = True

    def list_tables(self):
        self._probe()
        return list(self.objects)

    def _object(self, name):
        obj = self.objects.get(name)
        if obj is None:
            raise ObjectUnavailable()
        return obj

    def get_table_schema(self, name, options):
        obj = self._object(name)
        return StructType([StructField(c["name"], SPARK_TYPES[c["type"]](), bool(c["nullable"])) for c in obj["columns"]])

    def read_table_metadata(self, name, options):
        obj = self._object(name)
        return {"ingestion_type": obj["ingestionType"], "primary_keys": list(obj["primaryKeys"]), "cursor_field": obj.get("cursorField")}

    def read_table(self, name, offset, options):
        obj = self._object(name)
        columns = obj["columns"]
        append = obj["ingestionType"] == "append"
        cursor_column = next((c for c in columns if c["name"] == obj.get("cursorField")), None) if append else None
        if append and cursor_column is None:
            raise ResponseInvalid()
        last = offset.get("cursor") if append else None
        if last is not None:
            last = _ordered(last)
        extra = {q["name"]: q["value"] for q in obj.get("query") or []}
        if append and obj.get("cursorParam"):
            sent = last if last is not None else obj.get("cursorStart")
            if sent is not None:
                extra[obj["cursorParam"]] = str(sent)
        rows, newest = [], last
        for items in self._pages(obj, extra):
            for item in items:
                if cursor_column is not None:
                    raw = _walk(item, cursor_column.get("path") or cursor_column["name"])
                    if raw is None:
                        raise ResponseInvalid()
                    raw = _ordered(raw)
                    if not _later(raw, last):
                        continue
                    if newest is None or _later(raw, newest):
                        newest = raw
                row = {}
                for column in columns:
                    value = convert(_walk(item, column.get("path") or column["name"]), column["type"])
                    if value is None and not column["nullable"]:
                        raise ResponseInvalid()
                    row[column["name"]] = value
                rows.append(row)
                if len(rows) > self.limits["maxRows"]:
                    raise LimitExceeded()
        next_offset = {"cursor": newest} if append and newest is not None else ({} if not append else dict(offset))
        return iter(rows), next_offset
