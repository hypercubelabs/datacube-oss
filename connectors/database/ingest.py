"""SQL connectors. Embedded source; executed only by the isolated worker and gateway."""
import base64
import datetime
import decimal
import hashlib
import json
import math
import os
import re
import socket
import ssl
import sys
sys.path.insert(0, '/opt/datacube-database-libs')
# Federated query: the entire result returns to the screen.
MAX_ROWS = 100000
# Ingestion: lines pass in batches from database to file (DAT-361). Redshift driver only delivers the entire table in memory, and stays in MAX_ROWS.
MAX_INGESTED_ROWS = 500000
FETCH_ROWS = 5000
MAX_TABLES = 1000
SOCKET = '/run/datacube/database-egress.sock'
# Redshift speaks the PostgreSQL wire and Synapse the SQL Server TDS (DAT-248, slice 5): same drivers, up to the client's credentials.
FAMILY = {'redshift': 'postgresql', 'synapse': 'sqlserver'}


def gate_connect(authority, token):
    """CONNECT in Unix gateway with a capacity; any response other than 200 clean is refusal."""
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(15)
    try:
        sock.connect(SOCKET)
        sock.sendall(('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\nProxy-Authorization: Bearer ' + token + '\r\n\r\n').encode('ascii'))
        header = bytearray()
        while not header.endswith(b'\r\n\r\n'):
            part = sock.recv(1)
            if len(header) >= 4096:
                raise ValueError('destination_denied')
            if not part:
                # The gateway closes without response when the admitted destination does not meet (explicit refusal comes as 403).
                raise ValueError('destination_unreachable')
            header.extend(part)
        if not header.startswith(b'HTTP/1.1 200 '):
            raise ValueError('destination_denied')
    except socket.timeout:
        sock.close()
        raise ValueError('destination_unreachable') from None
    except BaseException:
        sock.close()
        raise
    return sock


def tunnel(config, token):
    return gate_connect(config['host'] + ':' + str(config['port']), token)


# --- Snowflake and BigQuery (DAT-248, slice 6) --------------------------------------------------------------------------------------------
# The two drivers speak HTTPS. Sandbox has no network: the worker climbs a CONNECT proxy in loopback and points HTTPS_PROXY at it; each CONNECT
# the driver spends a `managed` capacity of the batch that the dispatcher delivered by stdin (by authority: the account host in Snowflake; the API
# and the token emitter in BigQuery), and the gateway solves the name, requires public IP and TLS end-to-end. Any other authority is refused right here.
# Failures come out only as NOME of a closed class (the supervisor returns "The function raised X."); the provider text never leaves the worker.
SAAS_DRIVERS = ('snowflake', 'bigquery')
SAAS_TIMEOUT = 15
SAAS_CA_BUNDLE = '/etc/ssl/certs/ca-certificates.crt'
# Cost limit per query in BigQuery (on-demand: ~US$ 6.25 per TiB read): 10 GiB. Above that the job is rejected by Google before running.
BIGQUERY_MAX_BYTES_BILLED = 10 * 1024 ** 3
BIGQUERY_READONLY_SCOPE = 'https://www.googleapis.com/auth/bigquery.readonly'
BIGQUERY_TOKEN_URI = 'https://oauth2.googleapis.com/token'
SNOWFLAKE_AUTH_ERRNO = range(390100, 390200)


class ClosedFailure(Exception):
    """Closed code failed: only class name exits the worker."""


class CredentialMissing(ClosedFailure):
    pass


class CredentialRejected(ClosedFailure):
    pass


class AccountNotFound(ClosedFailure):
    pass


class EgressDenied(ClosedFailure):
    pass


class ProviderUnreachable(ClosedFailure):
    pass


class DriverUnavailable(ClosedFailure):
    pass


class DatabaseNotFound(ClosedFailure):
    pass


class TlsFailed(ClosedFailure):
    pass


class TlsRequired(ClosedFailure):
    pass


class RowsLimit(ClosedFailure):
    pass


def ensure_certifi():
    """`requests` imports `certifi` (MPL-2.0, outside the lock): CA of the image system makes the same role without the wheel."""
    if 'certifi' in sys.modules:
        return
    try:
        import certifi  # noqa: F401
    except ImportError:
        import types
        stub = types.ModuleType('certifi')
        stub.where = lambda: SAAS_CA_BUNDLE
        stub.contents = lambda: open(SAAS_CA_BUNDLE, encoding='ascii').read()
        stub.__version__ = '0'
        sys.modules['certifi'] = stub


class CapabilityProxy:
    """CONNECT proxy in 127.0.0.1 for HTTPS drivers: one capacity per connection, only for the batch authorities; the rest responds 403. Only
    the driver of this execution can use it: each CONNECT brings a random token of the execution in Proxy-Authorization (Basic, by proxy URL, or
    Bearer); another container process does not have the token and receives 403 before any connection."""

    def __init__(self, pool):
        import secrets as random_secrets
        import threading
        self.pool = {str(k).lower(): list(v) for k, v in pool.items() if isinstance(v, list)}
        self.lock = threading.Lock()
        self.token = random_secrets.token_urlsafe(32)
        self.denied = False
        self.exhausted = False
        self.server = None
        self.thread = None
        self.port = None

    def authorized(self, header):
        if not isinstance(header, str):
            return False
        scheme, _, value = header.strip().partition(' ')
        value = value.strip()
        if scheme.lower() == 'bearer':
            return value == self.token
        if scheme.lower() == 'basic':
            try:
                user, _, password = base64.b64decode(value, validate=True).decode('utf-8').partition(':')
            except (ValueError, UnicodeDecodeError):
                return False
            return password == self.token
        return False

    def take(self, authority):
        with self.lock:
            tokens = self.pool.get(authority)
            if not tokens:
                self.exhausted = self.exhausted or authority in self.pool
                return None
            return tokens.pop()

    def start(self):
        import http.server
        import select
        import threading
        proxy = self

        def relay(client, upstream):
            peers = {client: upstream, upstream: client}
            while peers:
                ready, _, _ = select.select(list(peers), [], [], SAAS_TIMEOUT)
                if not ready:
                    return
                for current in ready:
                    other = peers[current]
                    data = current.recv(65536)
                    if data:
                        other.sendall(data)
                    else:
                        del peers[current]
                        try:
                            other.shutdown(socket.SHUT_WR)
                        except OSError:
                            pass

        class Handler(http.server.BaseHTTPRequestHandler):
            timeout = SAAS_TIMEOUT

            def log_message(self, *_args):
                pass

            def do_CONNECT(self):
                if not proxy.authorized(self.headers.get('Proxy-Authorization')):
                    self.send_error(403)
                    return
                authority = self.path.lower()
                token = proxy.take(authority)
                if token is None:
                    self.send_error(403)
                    return
                try:
                    upstream = gate_connect(authority, token)
                except (OSError, ValueError):
                    proxy.denied = True
                    self.send_error(403)
                    return
                with upstream:
                    self.send_response_only(200, 'Connection established')
                    self.end_headers()
                    try:
                        relay(self.connection, upstream)
                    except OSError:
                        pass

            def do_GET(self):
                self.send_error(403)

            do_HEAD = do_POST = do_PUT = do_DELETE = do_GET

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]
        return self.url

    @property
    def url(self):
        """Proxy URL with the execution token in userinfo: HTTP clients send Proxy-Authorization: Basic to each CONNECT."""
        return 'http://datacube:%s@127.0.0.1:%d' % (self.token, self.port)

    def stop(self):
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()
            self.server = None


def saas_environment(url):
    import os
    for name in ('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'):
        os.environ[name] = url
    for name in ('NO_PROXY', 'no_proxy'):
        os.environ.pop(name, None)


def snowflake_database(name):
    # Base name like Snowflake solves: Simple identifier without quotes (come capital, as in Databricks); any other, quoted.
    return name if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_$]{0,254}', name) else quote(name, 'snowflake')


def snowflake_failure(error, proxy):
    if proxy.denied:
        return EgressDenied()
    errno = getattr(error, 'errno', None)
    errno = errno if isinstance(errno, int) else 0
    if errno in SNOWFLAKE_AUTH_ERRNO:
        return CredentialRejected()
    # 250001/250003 = failed to speak with Snowflake; 403 "verify the account name" is a nonexistent account. The text is in here.
    text = str(getattr(error, 'msg', '') or '').lower()
    if errno in (250001, 250003):
        return AccountNotFound() if '403' in text or 'account name' in text else ProviderUnreachable()
    if proxy.exhausted:
        return ProviderUnreachable()
    return ValueError('database_operation_failed')


def connect_snowflake(config, secret, proxy):
    try:
        import snowflake.connector
        from snowflake.connector import errors as sf_errors
    except ImportError:
        raise DriverUnavailable() from None
    snowflake.connector.paramstyle = 'qmark'
    kwargs = dict(account=config['account'], host=config['host'], port=config['port'], protocol='https', user=config['username'], database=config['database'],
                  login_timeout=SAAS_TIMEOUT, connect_timeout=SAAS_TIMEOUT, request_timeout=SAAS_TIMEOUT, query_timeout=SAAS_TIMEOUT,
                  client_session_keep_alive=False, validate_default_parameters=False, use_proxy_env=True, application='Datacube',
                  query_tag='datacube-federation', timezone='UTC', verify_certificates=True, verify_hostname=True,
                  proxy_host='127.0.0.1', proxy_port=proxy.port, proxy_user='datacube', proxy_password=proxy.token, enable_server_session_keep_alive_auto_detection=False)
    for key in ('warehouse', 'role'):
        if config.get(key):
            kwargs[key] = config[key]
    if config.get('auth') == 'key_pair':
        kwargs['authenticator'] = 'SNOWFLAKE_JWT'
        kwargs['private_key'] = secret
    else:
        kwargs['password'] = secret
    try:
        return snowflake.connector.connect(**kwargs)
    except sf_errors.Error as error:
        raise snowflake_failure(error, proxy) from None
    except OSError:
        raise (EgressDenied() if proxy.denied else ProviderUnreachable()) from None


def snowflake_column(name, kind, nullable, precision, scale):
    kind = kind.lower()
    if kind == 'number':
        if scale is not None and int(scale) == 0:
            return column(name, 'integer', nullable, None, None)
        # NUMBER(38, s) is Snowflake's default and goes from the 18th limit of dcparket: it goes as exact text without rounding.
        if precision is not None and int(precision) > 18:
            return column(name, 'text', nullable, None, None)
        return column(name, 'decimal', nullable, precision, scale)
    mapped = {'text': 'text', 'boolean': 'boolean', 'date': 'date', 'timestamp_ntz': 'timestamp', 'timestamp_ltz': 'timestamp', 'timestamp_tz': 'timestamp',
              'binary': 'bytea', 'variant': 'json', 'object': 'json', 'array': 'json'}.get(kind)
    if mapped is None:
        raise ValueError('column_unsupported')
    return column(name, mapped, nullable, None, None)


def discover_snowflake(cursor, config):
    db = snowflake_database(config['database'])
    cursor.execute('SELECT table_schema, table_name FROM ' + db + ".information_schema.tables WHERE table_type='BASE TABLE' AND table_schema<>'INFORMATION_SCHEMA' ORDER BY table_schema, table_name LIMIT " + str(MAX_TABLES + 1))
    tables = cursor.fetchall()
    if len(tables) > MAX_TABLES:
        raise ValueError('too_many_tables')
    result = []
    for schema, table in tables:
        cursor.execute('SELECT column_name, data_type, is_nullable, numeric_precision, numeric_scale FROM ' + db + '.information_schema.columns WHERE table_schema=? AND table_name=? ORDER BY ordinal_position', (schema, table))
        cols = [snowflake_column(name, kind, nullable, precision, scale) for name, kind, nullable, precision, scale in cursor.fetchall()]
        if not cols or len(cols) > 200:
            raise ValueError('columns_limit')
        result.append({'schema': schema, 'name': table, 'columns': cols})
    return result


def bigquery_failure(error, proxy):
    if proxy.denied:
        return EgressDenied()
    # DB-API wraps the client error; the source class decides the code. Nothing of the text exits.
    inner = error.args[0] if getattr(error, 'args', None) and isinstance(error.args[0], Exception) else error
    chain = [type(c).__name__ for c in (inner, getattr(inner, '__cause__', None)) if c is not None]
    names = {type(c).__name__ for c in type(inner).__mro__} | set(chain)
    if names & {'RefreshError', 'Unauthorized', 'Forbidden', 'Unauthenticated', 'PermissionDenied', 'MalformedError'}:
        return CredentialRejected()
    if names & {'NotFound'}:
        return AccountNotFound()
    if names & {'TransportError', 'ServiceUnavailable', 'DeadlineExceeded', 'GatewayTimeout', 'ConnectionError', 'ProxyError', 'Timeout', 'ReadTimeout', 'ConnectTimeout', 'RetryError', 'TooManyRequests', 'InternalServerError', 'BadGateway'}:
        return ProviderUnreachable()
    if proxy.exhausted:
        return ProviderUnreachable()
    return ValueError('database_operation_failed')


def bigquery_credentials(secret):
    try:
        info = json.loads(secret)
    except ValueError:
        raise CredentialMissing() from None
    if not isinstance(info, dict) or info.get('type') != 'service_account' or not isinstance(info.get('client_email'), str) or not isinstance(info.get('private_key'), str) or info.get('token_uri') != BIGQUERY_TOKEN_URI:
        raise CredentialMissing()
    return info


def connect_bigquery(config, secret, proxy):
    info = bigquery_credentials(secret)
    try:
        from google.oauth2 import service_account
        from google.cloud import bigquery
        from google.cloud.bigquery import retry as bigquery_retry
    except ImportError:
        raise DriverUnavailable() from None
    try:
        credentials = service_account.Credentials.from_service_account_info(info, scopes=[BIGQUERY_READONLY_SCOPE])
    except ValueError:
        raise CredentialRejected() from None
    client = bigquery.Client(project=config['database'], credentials=credentials)
    job_config = bigquery.QueryJobConfig(maximum_bytes_billed=BIGQUERY_MAX_BYTES_BILLED, job_timeout_ms=SAAS_TIMEOUT * 1000, use_legacy_sql=False, labels={'datacube': 'federation'})
    # The default customer retry insists for 10 min on connection error (the gateway refusing, for example): here the total time is the same as the
    # other calls, 15 s, with short wait between attempts; each call also takes the timeout per request.
    retry = bigquery_retry.DEFAULT_RETRY.with_timeout(SAAS_TIMEOUT).with_delay(initial=0.5, maximum=2.0)
    return BigQueryClient(client, bigquery, job_config, retry), job_config


class BigQueryClient:
    """Client with term and cost limit in every call (metadata and query); %s becomes Query parameter positional typed, without job retry."""

    def __init__(self, client, module, job_config, retry):
        self.client, self.module, self.job_config, self.retry = client, module, job_config, retry
        self.rows = []

    def list_datasets(self, project):
        return self.client.list_datasets(project=project, max_results=MAX_TABLES + 1, retry=self.retry, timeout=SAAS_TIMEOUT)

    def list_tables(self, dataset):
        return self.client.list_tables(dataset, max_results=MAX_TABLES + 1, retry=self.retry, timeout=SAAS_TIMEOUT)

    def get_table(self, ref):
        return self.client.get_table(ref, retry=self.retry, timeout=SAAS_TIMEOUT)

    def execute(self, sql, args=()):
        self.job_config.query_parameters = [self.module.ScalarQueryParameter(None, 'STRING', value) for value in args]
        iterator = self.client.query_and_wait(sql.replace('%s', '?'), job_config=self.job_config, retry=self.retry, job_retry=None, api_timeout=SAAS_TIMEOUT, wait_timeout=SAAS_TIMEOUT, max_results=MAX_ROWS + 1)
        self.rows = [tuple(row.values()) for row in iterator]

    def fetchall(self):
        return self.rows

    def close(self):
        self.client.close()


def bigquery_column(field):
    mode = (getattr(field, 'mode', None) or 'NULLABLE').upper()
    if mode == 'REPEATED':
        raise ValueError('column_unsupported')
    kind = {'INTEGER': 'integer', 'INT64': 'integer', 'STRING': 'text', 'BOOLEAN': 'boolean', 'BOOL': 'boolean', 'DATE': 'date', 'TIMESTAMP': 'timestamp', 'DATETIME': 'timestamp',
            'BYTES': 'bytea', 'NUMERIC': 'json', 'BIGNUMERIC': 'json', 'JSON': 'json'}.get(str(field.field_type).upper())
    if kind is None:
        raise ValueError('column_unsupported')
    return column(field.name, kind, 'NO' if mode == 'REQUIRED' else 'YES', None, None)


def discover_bigquery(client, config):
    result = []
    for dataset in client.list_datasets(config['database']):
        for item in client.list_tables(dataset.reference):
            if item.table_type != 'TABLE':
                continue
            if len(result) >= MAX_TABLES:
                raise ValueError('too_many_tables')
            table = client.get_table(item.reference)
            cols = [bigquery_column(field) for field in table.schema]
            if not cols or len(cols) > 200:
                raise ValueError('columns_limit')
            result.append({'schema': dataset.dataset_id, 'name': item.table_id, 'columns': cols})
    return result


def saas_main(config, secrets):
    secret = secrets.get(config['passwordId'])
    if not isinstance(secret, str) or not secret.strip():
        raise CredentialMissing()
    try:
        pool = json.loads(secrets.get('__database_egress_pool') or '{}')
    except ValueError:
        pool = {}
    if not isinstance(pool, dict) or not pool:
        raise EgressDenied()
    if config['operation'] not in ('test', 'query'):
        raise ValueError('operation_unsupported')
    ensure_certifi()
    proxy = CapabilityProxy(pool)
    saas_environment(proxy.start())
    conn = None
    try:
        if config['driver'] == 'snowflake':
            conn = connect_snowflake(config, secret, proxy)
            try:
                cursor = conn.cursor()
                if config['operation'] == 'test':
                    return {'tables': discover_snowflake(cursor, config)}
                return federated_query(cursor, config)
            except ClosedFailure:
                raise
            except Exception as error:
                failure = snowflake_failure(error, proxy)
                if isinstance(failure, ClosedFailure):
                    raise failure from None
                raise
        conn, _job_config = connect_bigquery(config, secret, proxy)
        try:
            if config['operation'] == 'test':
                return {'tables': discover_bigquery(conn, config)}
            return federated_query(conn, config)
        except ClosedFailure:
            raise
        except Exception as error:
            failure = bigquery_failure(error, proxy)
            if isinstance(failure, ClosedFailure):
                raise failure from None
            raise
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        proxy.stop()


# --- Teradata (DAT-248, CON-03) ----------------------------------------------------------------------------------------------------------
# The teradatasql (owner's license of the Teradata without redistribution) NOT in the image: administrator installs it in a folder that the dispatcher mounts
# Read-only TERADATA_DIR (connectors/database/install_vendor_driver.py). Before importing, the worker checks the SHA-256 of each file against the
# list that the server sent (fixed to vendor-drivers.json); empty folder, changed file or import failed = DriverUnavailable (driver_unavailable).
# The driver only speaks HTTPS/TLS via gateway: uses the CONNECT proxy in loopback (https_proxy) with a lot of capabilities for host:porta, sslmode
# VERIFY-FULL with the CA system and without COP discovery (no name is solved outside the gateway). Memory-only credentials; driver log off.
TERADATA_DIR = '/opt/datacube-database-vendor'
TERADATA_TIMEOUT = 15
TERADATA_UNREACHABLE = ('connection refused', 'i/o timeout', 'no such host', 'timeout', 'timed out', 'eof', 'proxyconnect', 'handshake', 'x509', 'tls:', 'reset by peer', 'broken pipe')


def teradata_driver_ready(config):
    """All driver files exist in the mounted folder and match the SHA-256 that the server sent; nothing is imported before that."""
    vendor = config.get('vendor')
    files = vendor.get('files') if isinstance(vendor, dict) else None
    if not isinstance(files, list) or not files:
        return False
    for entry in files:
        relative = entry.get('to') if isinstance(entry, dict) else None
        expected = entry.get('sha256') if isinstance(entry, dict) else None
        if not isinstance(relative, str) or not isinstance(expected, str) or relative.startswith('/') or '..' in relative.split('/'):
            return False
        path = os.path.join(TERADATA_DIR, *relative.split('/'))
        if not os.path.isfile(path):
            return False
        digest = hashlib.sha256()
        with open(path, 'rb') as handle:
            for block in iter(lambda: handle.read(1 << 20), b''):
                digest.update(block)
        if digest.hexdigest() != expected:
            return False
    return True


def teradata_failure(error, proxy):
    if proxy.denied:
        return EgressDenied()
    text = str(error).lower()
    found = re.search(r'\[error (\d+)\]', text)
    code = int(found.group(1)) if found else 0
    if code == 8017:
        return CredentialRejected()
    if code in (3802, 3807):
        return AccountNotFound()
    if code == 0 and any(mark in text for mark in TERADATA_UNREACHABLE) or proxy.exhausted:
        return ProviderUnreachable()
    return ValueError('database_operation_failed')


def connect_teradata(config, secret, proxy):
    if not teradata_driver_ready(config):
        raise DriverUnavailable()
    if TERADATA_DIR not in sys.path:
        sys.path.insert(1, TERADATA_DIR)
    try:
        import teradatasql
    except ImportError:
        raise DriverUnavailable() from None
    try:
        return teradatasql.connect(host=config['host'], user=config['username'], password=secret, database=config['database'], https_port=str(config['port']), sslmode='VERIFY-FULL',
                                   sslca=SAAS_CA_BUNDLE, sslcrc='DISABLE', sslocsp=False, cop=False, https_proxy='http://127.0.0.1:%d' % proxy.port, https_proxy_user='datacube',
                                   https_proxy_password=proxy.token, logmech='TD2', connect_timeout=TERADATA_TIMEOUT * 1000, logon_timeout=TERADATA_TIMEOUT,
                                   request_timeout=TERADATA_TIMEOUT, runstartup=False, log=0, reconnect_count=0, redrive=0)
    except ClosedFailure:
        raise
    except Exception as error:
        raise teradata_failure(error, proxy) from None


class TeradataCursor:
    """Cursor without empty bind list (the driver treats () as batch) and with the same contract as the others: execute(sql, args), fetchall."""

    def __init__(self, cursor):
        self.cursor = cursor

    def execute(self, sql, args=()):
        if args:
            self.cursor.execute(sql, list(args))
        else:
            self.cursor.execute(sql)

    def fetchall(self):
        return self.cursor.fetchall()


def teradata_column(name, code, nullable, precision, scale):
    """Type Teradata (DBC.ColumnsV.ColumnType) -> type of Datacube. What the driver returns as text (range, period, XML, UDT, array, TIME) stays
    text; DECIMAL/NUMBER plus 18 digits goes as exact text without rounding; FLOAT is double; unknown type refuses table (column_unsupported)."""
    code = (code or '').strip().upper()
    if code in ('I1', 'I2', 'I', 'I8'):
        return column(name, 'integer', nullable, None, None)
    if code == 'D':
        if precision is None or scale is None or int(precision) > 18:
            return column(name, 'text', nullable, None, None)
        if int(scale) == 0:
            return column(name, 'integer', nullable, None, None)
        return column(name, 'decimal', nullable, precision, scale)
    mapped = {'N': 'text', 'F': 'double', 'DA': 'date', 'TS': 'timestamp', 'SZ': 'timestamp', 'CF': 'text', 'CV': 'text', 'CO': 'text', 'JN': 'json', 'XM': 'text', 'AT': 'text', 'TZ': 'text',
              'BF': 'bytea', 'BV': 'bytea', 'BO': 'bytea', 'UT': 'text', 'A1': 'text', 'AN': 'text', 'PD': 'text', 'PM': 'text', 'PS': 'text', 'PT': 'text', 'PZ': 'text',
              'YR': 'text', 'YM': 'text', 'MO': 'text', 'DY': 'text', 'DH': 'text', 'DM': 'text', 'DS': 'text', 'HR': 'text', 'HM': 'text', 'HS': 'text', 'MI': 'text', 'MS': 'text', 'SC': 'text'}.get(code)
    if mapped is None:
        raise ValueError('column_unsupported')
    return column(name, mapped, nullable, None, None)


def discover_teradata(cursor, config):
    # Schema = Teradata database: The connection lists the tables of her database (such as MySQL with DATABASE()); NoPI (O) enters, view and queue does not.
    cursor.execute("SELECT TOP 1001 TableName FROM DBC.TablesV WHERE DatabaseName = ? AND TableKind IN ('T', 'O') ORDER BY TableName", (config['database'],))
    names = [str(row[0]) for row in cursor.fetchall()]
    if len(names) > MAX_TABLES:
        raise ValueError('too_many_tables')
    cursor.execute('SELECT TableName, ColumnName, ColumnType, Nullable, DecimalTotalDigits, DecimalFractionalDigits FROM DBC.ColumnsV WHERE DatabaseName = ? ORDER BY TableName, ColumnId', (config['database'],))
    grouped = {name: [] for name in names}
    for table, name, code, nullable, precision, scale in cursor.fetchall():
        if str(table) in grouped:
            grouped[str(table)].append(teradata_column(str(name), code, 'YES' if str(nullable).strip().upper() == 'Y' else 'NO', precision, scale))
    result = []
    for table in names:
        cols = grouped[table]
        if not cols or len(cols) > 200:
            raise ValueError('columns_limit')
        result.append({'schema': config['database'], 'name': table, 'columns': cols})
    return result


def teradata_main(config, secrets):
    secret = secrets.get(config['passwordId'])
    if not isinstance(secret, str) or not secret.strip():
        raise CredentialMissing()
    try:
        pool = json.loads(secrets.get('__database_egress_pool') or '{}')
    except ValueError:
        pool = {}
    if not isinstance(pool, dict) or not pool:
        raise EgressDenied()
    if config['operation'] not in ('test', 'query'):
        raise ValueError('operation_unsupported')
    if not teradata_driver_ready(config):
        raise DriverUnavailable()
    proxy = CapabilityProxy(pool)
    proxy.start()
    conn = None
    try:
        conn = connect_teradata(config, secret, proxy)
        try:
            cursor = TeradataCursor(conn.cursor())
            if config['operation'] == 'test':
                return {'tables': discover_teradata(cursor, config)}
            return federated_query(cursor, config)
        except ClosedFailure:
            raise
        except Exception as error:
            failure = teradata_failure(error, proxy)
            if isinstance(failure, ClosedFailure):
                raise failure from None
            raise
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        proxy.stop()


# --- Classic seats (PostgreSQL/Redshift, MySQL, SQL Server/Synapse, Oracle): failure with closed class ----------------------------------
# Only the NOME class leaves the worker. The driver code/text is read in here to choose the class and discarded: never goes to the answer,
# log or screen (can contain user, internal host or SQL snippet). Without known class, continues database_operation_failed.
TLS_MARKERS = ('server refuses ssl', 'does not support ssl', 'ssl required', 'ssl/tls required', 'requires ssl', 'no encryption', 'secure transport', 'encryption is required',
               'requires encryption', 'does not support encryption', 'encryption not supported', 'server does not support tls')
UNREACHABLE_NAMES = ('InterfaceError', 'ClosedConnectionError', 'InternalError')
UNREACHABLE_MARKERS = ('network error', 'connection is closed', 'unknown response', 'packet sequence', 'lost connection', 'connection reset', 'unexpected eof')
POSTGRES_NOT_FOUND = ('3D000',)
POSTGRES_UNREACHABLE = ('08000', '08001', '08003', '08004', '08006', '57P01', '57P02', '57P03')
MYSQL_REJECTED, MYSQL_NOT_FOUND, MYSQL_UNREACHABLE, MYSQL_TLS = (1044, 1045, 1130), (1049,), (2002, 2003, 2006, 2013, 1129), (3159,)
SQLSERVER_REJECTED, SQLSERVER_NOT_FOUND = (18456, 18452, 18470, 18487, 18488), (4060, 911)
ORACLE_REJECTED, ORACLE_NOT_FOUND = ('ORA-01017', 'ORA-01005', 'ORA-28000'), ('ORA-12514', 'ORA-12505', 'DPY-6001', 'ORA-12154', 'ORA-12504')
ORACLE_UNREACHABLE = ('DPY-6005', 'DPY-4011', 'DPY-1001', 'ORA-12170', 'ORA-12541', 'ORA-12543', 'ORA-12537', 'ORA-12547', 'ORA-03113', 'ORA-03114', 'DPY-6000', 'ORA-12516', 'ORA-12519')


def error_chain(error):
    seen = []
    while error is not None and len(seen) < 6 and not any(error is item for item in seen):
        seen.append(error)
        error = error.__cause__ or error.__context__
    return seen


def driver_code(error, driver):
    """servidor/driver code (SQLSTATE, number or ORA-/DPY-); empty when the driver did not bring one."""
    first = error.args[0] if error.args else None
    if driver == 'postgresql':
        # pg8000 returns ErrorResponse as a 'C' (SQLSTATE) dict.
        return str(first.get('C') or '') if isinstance(first, dict) else ''
    if driver == 'mysql':
        return first if isinstance(first, int) and not isinstance(first, bool) else 0
    if driver == 'sqlserver':
        number = getattr(error, 'msg_no', None)
        if isinstance(number, int):
            return number
        found = re.search(r'\b(18456|4060)\b', str(error))
        return int(found.group(1)) if found else 0
    if driver == 'oracle':
        code = getattr(first, 'full_code', None)
        if not isinstance(code, str) or not code:
            found = re.search(r'\b((?:ORA|DPY)-\d{4,5})\b', str(error))
            code = found.group(1) if found else ''
        return code
    return ''


def classic_failure(error, driver, connecting=True):
    # connecting=False: a socket timeout or local error while reading the table is a failed operation, not an unreachable server.
    chain = error_chain(error)
    for item in chain:
        if isinstance(item, ClosedFailure):
            return item
    if any(isinstance(item, ssl.SSLError) for item in chain):
        return TlsFailed()
    text = ' '.join(str(item).lower() for item in chain)
    if any(mark in text for mark in TLS_MARKERS):
        return TlsRequired()
    code = driver_code(error, driver)
    if driver == 'postgresql':
        if code in POSTGRES_NOT_FOUND:
            return DatabaseNotFound()
        if code.startswith('28'):
            return CredentialRejected()
        if code in POSTGRES_UNREACHABLE:
            return ProviderUnreachable()
    elif driver == 'mysql':
        if code in MYSQL_TLS:
            return TlsRequired()
        if code in MYSQL_NOT_FOUND:
            return DatabaseNotFound()
        if code in MYSQL_REJECTED:
            return CredentialRejected()
        if code in MYSQL_UNREACHABLE:
            return ProviderUnreachable()
    elif driver == 'sqlserver':
        if code in SQLSERVER_NOT_FOUND:
            return DatabaseNotFound()
        if code in SQLSERVER_REJECTED or 'login failed for user' in text:
            return CredentialRejected()
    elif driver == 'oracle':
        if code in ORACLE_NOT_FOUND:
            return DatabaseNotFound()
        if code in ORACLE_REJECTED:
            return CredentialRejected()
        if code in ORACLE_UNREACHABLE:
            return ProviderUnreachable()
    if connecting and any(isinstance(item, (OSError, EOFError)) for item in chain):
        return ProviderUnreachable()
    if any(type(item).__name__ in UNREACHABLE_NAMES for item in chain) and any(mark in text for mark in UNREACHABLE_MARKERS):
        return ProviderUnreachable()
    return ValueError('database_operation_failed')


def connect(config, secrets):
    try:
        sock = tunnel(config, secrets['__database_egress'])
    except ValueError as error:
        raise (EgressDenied() if str(error) == 'destination_denied' else ProviderUnreachable() if str(error) == 'destination_unreachable' else ValueError('database_operation_failed')) from None
    password = secrets[config['passwordId']]
    tls = ssl.create_default_context() if config['tls'] else False
    # The tunnel is Unix. Driver performance options TCP do not apply to this transport.
    class GateSocket:
        def __getattr__(self, name):
            return getattr(sock, name)
        def setsockopt(self, level, option, value):
            if level != socket.IPPROTO_TCP:
                sock.setsockopt(level, option, value)
    if config['driver'] == 'postgresql':
        import pg8000.dbapi
        conn = pg8000.dbapi.Connection(user=config['username'], password=password, database=config['database'], host=config['host'], port=config['port'], sock=sock, ssl_context=tls, timeout=15)
    elif config['driver'] == 'mysql':
        import pymysql
        class CheckedConnection(pymysql.connections.Connection):
            def _request_authentication(self):
                if self.ssl and not self.server_capabilities & 2048:
                    raise TlsRequired()
                super()._request_authentication()
        conn = CheckedConnection(user=config['username'], password=password, database=config['database'], host=config['host'], port=config['port'], ssl=tls or None, defer_connect=True, read_timeout=15, write_timeout=15, charset='utf8mb4')
        conn.connect(sock=sock)
    elif config['driver'] == 'sqlserver':
        import pytds
        conn = pytds.connect(dsn=config['host'], port=config['port'], database=config['database'], user=config['username'], password=password,
                             sock=GateSocket(), timeout=15, login_timeout=15, disable_connect_retry=True, readonly=True,
                             cafile='/etc/ssl/certs/ca-certificates.crt' if tls else None, validate_host=True, enc_login_only=False)
    elif config['driver'] == 'oracle':
        import oracledb
        oracledb.defaults.fetch_decimals = True
        # Thin creates his socket internally. During the handshake, you can only borrow the already authorized tunnel once.
        # No DNS or direct reconnection; redirects to another host/porta fail before any output.
        original_connect, original_lookup = socket.create_connection, socket.getaddrinfo
        taken = False
        def take_tunnel(address, *args, **kwargs):
            nonlocal taken
            if taken or address != (config['host'], config['port']):
                raise EgressDenied()
            taken = True
            return GateSocket()
        def fixed_lookup(host, port, *args, **kwargs):
            if host != config['host'] or port != config['port']:
                raise EgressDenied()
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (host, port))]
        try:
            socket.create_connection, socket.getaddrinfo = take_tunnel, fixed_lookup
            conn = oracledb.connect(user=config['username'], password=password, host=config['host'], port=config['port'], service_name=config['database'],
                                   protocol='tcps' if tls else 'tcp', retry_count=0, tcp_connect_timeout=15, ssl_server_dn_match=True, disable_oob=True)
            conn.call_timeout = 15000
        finally:
            socket.create_connection, socket.getaddrinfo = original_connect, original_lookup
    else:
        sock.close()
        raise ValueError('driver_unsupported')
    return conn


def quote(value, driver):
    if not isinstance(value, str) or not value or len(value) > 128 or '\x00' in value:
        raise ValueError('identifier_invalid')
    mark = '`' if driver == 'mysql' else '"'
    return mark + value.replace(mark, mark + mark) + mark


# Accepted types of origin and the logical type of each.
KINDS = {'smallint':'integer', 'integer':'integer', 'int':'integer', 'bigint':'integer', 'tinyint':'integer', 'mediumint':'integer', 'numeric':'decimal', 'decimal':'decimal', 'boolean':'boolean', 'date':'date', 'timestamp with time zone':'timestamp', 'timestamp without time zone':'timestamp', 'timestamp':'timestamp', 'datetime':'timestamp', 'text':'string', 'character varying':'string', 'varchar':'string', 'character':'string', 'char':'string', 'uuid':'string', 'json':'string', 'jsonb':'string', 'bytea':'binary', 'double':'double', 'double precision':'double', 'real':'double', 'float':'double', 'binary_double':'double', 'binary_float':'double', 'blob':'binary', 'longblob':'binary', 'varbinary':'binary', 'binary':'binary'}
NAME_PATTERN = r'[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}'
SKIPPED_LIMIT = 1000


def column(name, kind, nullable, precision, scale):
    if not re.fullmatch(NAME_PATTERN, name):
        raise ValueError('column_unsupported')
    logical = KINDS.get(kind)
    if logical is None:
        raise ValueError('column_unsupported')
    out = {'name':name, 'type':logical, 'nullable':nullable == 'YES'}
    if logical == 'decimal':
        if precision is None or scale is None or not 1 <= int(precision) <= 18 or not 0 <= int(scale) <= int(precision):
            raise ValueError('decimal_unsupported')
        out.update(precision=int(precision),scale=int(scale))
    if logical == 'timestamp':
        out['timezone'] = 'UTC'
    return out


def discover(cursor, config):
    if config['driver'] == 'oracle':
        cursor.execute("SELECT owner, table_name FROM all_tables WHERE owner IN (SELECT username FROM all_users WHERE oracle_maintained='N') ORDER BY owner, table_name FETCH FIRST 1001 ROWS ONLY")
    elif config['driver'] == 'sqlserver':
        cursor.execute("SELECT TOP (1001) table_schema, table_name FROM information_schema.tables WHERE table_type='BASE TABLE' ORDER BY table_schema, table_name")
    else:
        predicate = " AND table_schema=DATABASE()" if config['driver'] == 'mysql' else ''
        cursor.execute("SELECT table_schema, table_name FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('information_schema','pg_catalog','mysql','performance_schema','sys')" + predicate + " ORDER BY table_schema, table_name LIMIT 1001")
    tables = cursor.fetchall()
    if len(tables) > MAX_TABLES:
        raise ValueError('too_many_tables')
    result = []
    for schema, table in tables:
        skipped = []
        cols = source_columns(cursor, config, schema, table, None, skipped)
        # Unsupported type column does not drop the test (DAT-248): Stays out and goes on skippedColumns.
        # Table without supported column, or with more than 200, is not importable and exits the list (the contract requires 1 to 200 columns).
        if not cols or len(cols) > 200:
            continue
        entry = {'schema':schema,'name':table,'columns':cols}
        if skipped:
            entry['skippedColumns'] = skipped[:SKIPPED_LIMIT]
        result.append(entry)
    return result


def source_columns(cursor, config, schema, table, source_types=None, skipped=None):
    # Columns of tipo/nome/decimal outside the support are jumped, always in the same order; `skipped` receives {name, reason} with closed motive.
    driver = config['driver']
    if driver == 'oracle':
        cursor.execute('SELECT column_name,data_type,nullable,data_precision,data_scale FROM all_tab_columns WHERE owner=:1 AND table_name=:2 ORDER BY column_id', (schema, table))
    elif driver == 'sqlserver':
        cursor.execute('SELECT column_name,data_type,is_nullable,numeric_precision,numeric_scale,datetime_precision FROM information_schema.columns WHERE table_schema=%s AND table_name=%s ORDER BY ordinal_position', (schema, table))
    else:
        cursor.execute('SELECT column_name,data_type,is_nullable,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema=%s AND table_name=%s ORDER BY ordinal_position', (schema, table))
    result = []
    for metadata in cursor.fetchall():
        name, kind, nullable, precision, scale = metadata[:5]
        kind = kind.lower()
        source_kind = kind
        skip = lambda reason: skipped.append({'name':str(name)[:128],'reason':reason}) if skipped is not None else None
        if driver == 'sqlserver':
            if kind in ('datetime2', 'datetimeoffset') and metadata[5] is not None and metadata[5] > 6:
                skip('type_unsupported')
                continue
            kind = {'nvarchar':'varchar', 'nchar':'char', 'ntext':'text', 'uniqueidentifier':'uuid', 'bit':'boolean', 'datetime2':'timestamp', 'smalldatetime':'timestamp', 'datetimeoffset':'timestamp', 'image':'binary', 'timestamp':'binary', 'money':'decimal', 'smallmoney':'decimal'}.get(kind, kind)
        elif driver == 'oracle':
            if kind.startswith('timestamp') and scale is not None and scale > 6:
                skip('type_unsupported')
                continue
            if kind == 'number':
                kind = 'bigint' if scale == 0 and precision is not None and precision <= 18 else 'decimal'
            elif kind.startswith('timestamp') or kind == 'date':
                kind = 'timestamp'
            else:
                kind = {'varchar2':'varchar', 'nvarchar2':'varchar', 'nchar':'char', 'clob':'text', 'nclob':'text', 'raw':'binary'}.get(kind, kind)
            nullable = 'YES' if nullable == 'Y' else 'NO'
        if not isinstance(name, str) or not re.fullmatch(NAME_PATTERN, name):
            skip('name_unsupported')
            continue
        # Floating point (DOUBLE PRECISION, real, FLOAT, BINARY_DOUBLE...) turns double 64-bit; REAL/FLOAT 32-bit is enlarged without loss.
        if kind not in KINDS:
            skip('type_unsupported')
            continue
        try:
            result.append(column(name, kind, nullable, precision, scale))
        except ValueError:
            skip('decimal_unsupported')
            continue
        if source_types is not None:
            source_types[name] = source_kind
    return result


def decode(value):
    if value is None:
        return None
    if value['type'] == 'integer':
        return int(value['value'])
    if value['type'] == 'decimal':
        return decimal.Decimal(value['value'])
    if value['type'] == 'timestamp':
        return datetime.datetime.fromisoformat(value['value'].replace('Z','+00:00'))
    raise ValueError('watermark_type')


def typed(value, col):
    if value is None:
        return {'type':'null','value':None}
    kind = col['type']
    if kind == 'timestamp':
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.timezone.utc)
        return {'type':kind,'value':value.astimezone(datetime.timezone.utc).isoformat().replace('+00:00','Z'),'timezone':'UTC'}
    if kind == 'binary':
        return {'type':kind,'encoding':'base64','value':base64.b64encode(bytes(value)).decode('ascii')}
    if kind == 'date':
        return {'type':kind,'value':value.isoformat()}
    if kind == 'boolean':
        return {'type':kind,'value':bool(value)}
    if kind == 'double':
        # The contract (TypedValue double) has neither NaN nor Infinity: the envelope takes null; the Parquet saves the value as it is (output_value).
        number = float(value)
        return {'type':kind,'value':repr(number)} if math.isfinite(number) else {'type':'null','value':None}
    return {'type':kind,'value':str(value)}


def output_value(value, col):
    if value is None:
        return None
    if col['type'] == 'integer' and isinstance(value, decimal.Decimal):
        if value != value.to_integral_value():
            raise ValueError('integer_unsupported')
        value = int(value)
    if col['type'] == 'double':
        # Decimal/int of the drivers (oracle FLOAT, for example) have seen float; NaN and Infinity follow as they are (Databricks accepts both in DOUBLE).
        try:
            return float(value)
        except (OverflowError, ValueError, TypeError):
            raise ValueError('column_unsupported') from None
    if col['type'] == 'integer' and isinstance(value, int) and not -2 ** 63 <= value < 2 ** 63:
        # Snowflake NUMBER(38,0) fits more than int64: out of the track is refused, never truncated.
        raise ValueError('integer_unsupported')
    if col['type'] == 'timestamp':
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.timezone.utc)
        return value.astimezone(datetime.timezone.utc)
    if col['type'] == 'string':
        return json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else str(value)
    return value


def compact(value, col):
    # Compact result of the contract (CompactResult): text, boolean or null, each value in the form of the column type.
    if value is None:
        return None
    kind = col['type']
    if kind == 'boolean':
        return bool(value)
    if kind == 'timestamp':
        if value.tzinfo is None:
            value = value.replace(tzinfo=datetime.timezone.utc)
        return value.astimezone(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')
    if kind == 'date':
        return value.isoformat() if hasattr(value, 'isoformat') else str(value)
    if kind == 'binary':
        return base64.b64encode(bytes(value)).decode('ascii')
    if kind == 'double':
        number = float(value)
        return repr(number) if math.isfinite(number) else None
    if kind == 'integer' and isinstance(value, decimal.Decimal):
        if value != value.to_integral_value():
            raise ValueError('integer_unsupported')
        return str(int(value))
    if kind == 'string' and isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def federated_query(cursor, config):
    # Federated query (DAT-248, CON-05): a single SELECT already mounted by the server (quoted identifiers, filter, projection and LIMIT
    # pushed) with the values in bind; none of the user's text arrives here. The session is only read and the line limit always goes.
    sql, args = config['sql'], tuple(config.get('args') or [])
    if not isinstance(sql, str) or not re.match(r'^\s*SELECT(?:\s|$)', sql, re.IGNORECASE) or ';' in sql or len(sql) > 65536:
        raise ValueError('query_invalid')
    cols = config['columns']
    if not isinstance(cols, list) or not cols or len(cols) > 200:
        raise ValueError('query_invalid')
    cursor.execute(sql, args)
    raw = cursor.fetchall()
    raw = [tuple(value.read() if hasattr(value, 'read') else value for value in row) for row in raw]
    if len(raw) > MAX_ROWS:
        raise ValueError('rows_limit')
    if any(len(row) != len(cols) for row in raw):
        raise ValueError('schema_changed')
    return {'columns': cols, 'rows': [[compact(v, c) for v, c in zip(row, cols)] for row in raw]}


def stream(conn, source_driver, sql, args, bound=None):
    """The lines of reading in batches, without saving the table in the worker's memory."""
    if source_driver == 'postgresql':
        # The driver guards the entire response of each command: the server cursor delivers one part at a time.
        cursor = conn.cursor()
        cursor.execute('DECLARE datacube_rows NO SCROLL CURSOR FOR ' + sql, args)
        def batch():
            cursor.execute('FETCH FORWARD ' + str(FETCH_ROWS) + ' FROM datacube_rows')
            return cursor.fetchall()
    else:
        if source_driver == 'mysql':
            import pymysql.cursors
            cursor = conn.cursor(pymysql.cursors.SSCursor)
        else:
            cursor = conn.cursor()
            if source_driver == 'oracle':
                cursor.arraysize = cursor.prefetchrows = 1000
            if bound is not None:
                cursor.setinputsizes(bound)
        cursor.execute(sql, args)
        batch = lambda: cursor.fetchmany(FETCH_ROWS)
    while True:
        rows = batch()
        if not rows:
            return
        yield from rows


def main(parameters, secrets):
    # Use a fixed error message to keep credentials, SQL and data from driver tracebacks out of worker output.
    conn = config = None
    try:
        config = json.loads(parameters['config'])
        source_driver = config['driver']
        if source_driver in SAAS_DRIVERS:
            return saas_main(config, secrets)
        if source_driver == 'teradata':
            return teradata_main(config, secrets)
        config['driver'] = FAMILY.get(source_driver, source_driver)
        conn = connect(config, secrets)
        cursor = conn.cursor()
        if source_driver == 'redshift':
            cursor.execute('SET statement_timeout TO 15000')
            cursor.execute("SET timezone TO 'UTC'")
        elif config['driver'] == 'postgresql':
            cursor.execute("SET TRANSACTION READ ONLY")
            cursor.execute("SET LOCAL statement_timeout = '15000ms'")
            cursor.execute("SET LOCAL TIME ZONE 'UTC'")
        elif config['driver'] == 'mysql':
            cursor.execute('SET TRANSACTION READ ONLY')
            cursor.execute("SET time_zone = '+00:00'")
        elif config['driver'] == 'oracle':
            cursor.execute("ALTER SESSION SET TIME_ZONE = '+00:00'")
            cursor.execute('SET TRANSACTION READ ONLY')
        elif source_driver == 'synapse':
            cursor.execute('SET QUOTED_IDENTIFIER ON')
            cursor.execute('SET LOCK_TIMEOUT 15000')
        elif config['driver'] == 'sqlserver':
            cursor.execute('SET QUOTED_IDENTIFIER ON')
            cursor.execute('SET LOCK_TIMEOUT 15000')
            cursor.execute('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE')
        if config['operation'] == 'test':
            cursor.execute('SELECT 1 FROM dual' if config['driver'] == 'oracle' else 'SELECT 1')
            cursor.fetchone()
            return {'tables':discover(cursor, config)}
        if config['operation'] == 'query':
            return federated_query(cursor, config)
        schema, table = config['sourceSchema'], config['sourceTable']
        source_types = {}
        cols = source_columns(cursor, config, schema, table, source_types)
        if cols != config['columns']:
            raise ValueError('schema_changed')
        q = lambda name: quote(name,config['driver'])
        # Thin does not store tzinfo in the returned datetime. Extract UTC from the server before losing the offset.
        expression = lambda name: 'SYS_EXTRACT_UTC(' + q(name) + ')' if config['driver'] == 'oracle' and 'time zone' in source_types[name] else q(name)
        projection = ','.join(expression(c['name']) + ' AS ' + q(c['name']) for c in cols)
        limit = MAX_ROWS if source_driver == 'redshift' else MAX_INGESTED_ROWS
        sql = ('SELECT TOP (' + str(limit + 1) + ') ' if config['driver'] == 'sqlserver' else 'SELECT ') + projection + ' FROM ' + q(schema) + '.' + q(table)
        args, bound = (), None
        watermark = config.get('watermarkColumn')
        control = next((c for c in cols if c['name'] == watermark),None) if watermark else None
        if config['mode'] == 'incremental':
            if control is None or control['nullable'] or control['type'] not in ('integer','decimal','timestamp'):
                raise ValueError('watermark_unsupported')
            previous = decode(config.get('watermark'))
            if previous is not None:
                sql += ' WHERE ' + expression(watermark) + (' > :1' if config['driver'] == 'oracle' else ' > %s')
                if config['driver'] == 'oracle' and control['type'] == 'timestamp':
                    import oracledb
                    # The implicit bind is DATE, which loses the fraction. The expression and the bind are UTC with micros precision.
                    bound = oracledb.DB_TYPE_TIMESTAMP
                    previous = previous.astimezone(datetime.timezone.utc).replace(tzinfo=None)
                args = (previous,)
            sql += ' ORDER BY ' + expression(watermark)
        if config['driver'] == 'oracle':
            sql += ' FETCH FIRST ' + str(limit + 1) + ' ROWS ONLY'
        elif config['driver'] != 'sqlserver':
            sql += ' LIMIT ' + str(limit + 1)
        position = next(i for i,c in enumerate(cols) if c['name']==watermark) if control else None
        count, highest = 0, None
        def output():
            nonlocal count, highest
            for row in stream(conn, source_driver, sql, args, bound):
                count += 1
                if count > limit:
                    raise RowsLimit()
                if control:
                    highest = row[position] if highest is None else max(highest, row[position])
                # Oracle lobs are connection references: read while it is open. dcparket receives Python values, not TypedValue envelopes.
                yield [output_value(v.read() if hasattr(v, 'read') else v, c) for c,v in zip(cols,row)]
        # Lines are read while the file is written; overstep the limit fails here before the file exits the worker.
        write_parquet(config['dataset'],cols,output())
        return {'rows':count,'watermark':config.get('watermark') if highest is None else typed(highest,control)}
    except ClosedFailure:
        # Closed code of the 6th slice, supervisor returns only class name (credential_rejected, egress_denied...), no message.
        raise
    except Exception as error:
        # Class closed by driver (password, database, server, TLS); the rest follows as database_operation_failed. Nothing of the driver exits.
        raise classic_failure(error, config['driver'] if isinstance(config, dict) else '', connecting=conn is None) from None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
