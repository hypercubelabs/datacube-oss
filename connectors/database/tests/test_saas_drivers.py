"""Snowflake and BigQuery in the database worker (DAT-248, slice 6), without network: drivers are doubles registered in sys.modules and gateway is a
socketpair. Proof that the worker mounts the right call (account, derivative host, key pair or password, read-only scope, byte limit and job term in
BigQuery, bind qmark in Snowflake), that the loopback proxy only connects to the batch authorities and spends a capacity for CONNECT, and that every
failure exits as closed class without the provider's credential or text.

    python -I -B connectors/database/tests/test_saas_drivers.py
"""
import base64
import http.client
import json
import os
import pathlib
import runpy
import socket
import sys
import types
import unittest

SOURCE = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'ingest.py'))
# run_path returns a copy of namespace: the gateway stunt enters the real globals of functions.
G = SOURCE['main'].__globals__
PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC-sintetico-7c1e\n-----END PRIVATE KEY-----\n'
SA = {'type': 'service_account', 'client_email': 'svc@proj.iam.gserviceaccount.com', 'private_key': PEM, 'token_uri': 'https://oauth2.googleapis.com/token', 'project_id': 'proj'}
POOL = {'acme.snowflakecomputing.com:443': ['tok-a1', 'tok-a2'], 'bigquery.googleapis.com:443': ['tok-b1'], 'oauth2.googleapis.com:443': ['tok-o1']}
SECRET_MARKS = ('sintetico-7c1e', 'senha-sintetica-3b9d', 'tok-a1', 'tok-b1')


def snowflake_config(**extra):
    base = {'operation': 'test', 'driver': 'snowflake', 'host': 'acme.snowflakecomputing.com', 'port': 443, 'database': 'SALES', 'username': 'reader', 'passwordId': 'dbconn-1',
            'tls': True, 'auth': 'key_pair', 'account': 'acme', 'warehouse': 'COMPUTE_WH', 'role': 'ANALYST'}
    base.update(extra)
    return base


def bigquery_config(**extra):
    base = {'operation': 'test', 'driver': 'bigquery', 'host': 'bigquery.googleapis.com', 'port': 443, 'database': 'my-project', 'username': '', 'passwordId': 'dbconn-2',
            'tls': True, 'auth': 'service_account_json', 'account': None, 'warehouse': None, 'role': None}
    base.update(extra)
    return base


def run(config, secrets):
    return SOURCE['main']({'config': json.dumps(config)}, secrets)


class FakeCursor:
    def __init__(self, rows_for):
        self.rows_for, self.calls, self.rows = rows_for, [], []

    def execute(self, sql, args=(), **kwargs):
        self.calls.append((sql, tuple(args) if args else (), kwargs))
        self.rows = self.rows_for(sql, args)

    def fetchall(self):
        return self.rows

    def close(self):
        pass


class FakeConnection:
    def __init__(self, cursor):
        self._cursor, self.closed = cursor, False

    def cursor(self):
        return self._cursor

    def close(self):
        self.closed = True


class SnowflakeError(Exception):
    def __init__(self, msg='', errno=0):
        super().__init__(msg)
        self.msg, self.errno = msg, errno


def install_snowflake(connect):
    module = types.ModuleType('snowflake')
    connector = types.ModuleType('snowflake.connector')
    errors = types.ModuleType('snowflake.connector.errors')
    errors.Error = SnowflakeError
    connector.errors, connector.paramstyle, connector.connect = errors, 'pyformat', connect
    module.connector = connector
    sys.modules['snowflake'], sys.modules['snowflake.connector'], sys.modules['snowflake.connector.errors'] = module, connector, errors
    return connector


class GoogleError(Exception):
    pass


def install_google(client_factory, from_info=None, job_config=None):
    oauth2 = types.ModuleType('google.oauth2')
    service_account = types.ModuleType('google.oauth2.service_account')
    calls = {'info': None, 'scopes': None, 'client': None, 'job_config': None}

    class Credentials:
        @staticmethod
        def from_service_account_info(info, scopes=None):
            calls['info'], calls['scopes'] = info, scopes
            if from_info is not None:
                return from_info(info)
            return ('creds', info['client_email'])
    service_account.Credentials = Credentials
    cloud = types.ModuleType('google.cloud')
    bigquery = types.ModuleType('google.cloud.bigquery')

    class Client:
        def __init__(self, project=None, credentials=None, **kwargs):
            calls['client'] = {'project': project, 'credentials': credentials, **kwargs}
            self.impl = client_factory(self)

        def __getattr__(self, name):
            return getattr(self.impl, name)

    class QueryJobConfig:
        def __init__(self, **kwargs):
            calls['job_config'] = kwargs
            self.kwargs = kwargs
            self.query_parameters = None

    class ScalarQueryParameter:
        def __init__(self, name, type_, value):
            self.name, self.type_, self.value = name, type_, value
    bigquery.Client, bigquery.QueryJobConfig, bigquery.ScalarQueryParameter = Client, QueryJobConfig, ScalarQueryParameter
    retry_module = types.ModuleType('google.cloud.bigquery.retry')

    class Retry:
        def __init__(self, timeout=600.0, initial=1.0, maximum=60.0):
            self.timeout, self.initial, self.maximum = timeout, initial, maximum

        def with_timeout(self, timeout):
            return Retry(timeout, self.initial, self.maximum)

        def with_delay(self, initial=None, maximum=None):
            return Retry(self.timeout, initial, maximum)
    retry_module.DEFAULT_RETRY = Retry()
    bigquery.retry = retry_module
    google = types.ModuleType('google')
    google.oauth2, google.cloud = oauth2, cloud
    oauth2.service_account, cloud.bigquery = service_account, bigquery
    for name, mod in [('google', google), ('google.oauth2', oauth2), ('google.oauth2.service_account', service_account), ('google.cloud', cloud), ('google.cloud.bigquery', bigquery), ('google.cloud.bigquery.retry', retry_module)]:
        sys.modules[name] = mod
    return calls


def gate_socketpair(seen):
    """Unix gateway stunt: returns a side of a socketpair that echoes; records used authority and capacity."""
    def gate_connect(authority, token):
        seen.append((authority, token))
        ours, theirs = socket.socketpair()
        import threading

        def echo():
            with theirs:
                while True:
                    data = theirs.recv(65536)
                    if not data:
                        return
                    theirs.sendall(data)
        threading.Thread(target=echo, daemon=True).start()
        return ours
    return gate_connect


class SaasWorkerTests(unittest.TestCase):
    def setUp(self):
        self.gate_seen = []
        G['gate_connect'] = gate_socketpair(self.gate_seen)
        for name in list(sys.modules):
            if name == 'snowflake' or name.startswith('snowflake.') or name == 'google' or name.startswith('google.'):
                del sys.modules[name]
        for name in ('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'):
            os.environ.pop(name, None)

    def assertNoSecret(self, text):
        for mark in SECRET_MARKS:
            self.assertNotIn(mark, text)

    # --- Snowflake ---------------------------------------------------------------------------------------------------------------------
    def snowflake_rows(self, sql, args):
        if 'information_schema.tables' in sql:
            return [('PUBLIC', 'ORDERS'), ('PUBLIC', 'Weird"Name')]
        if 'information_schema.columns' in sql:
            if args[1] == 'ORDERS':
                return [('ID', 'NUMBER', 'NO', 38, 0), ('TOTAL', 'NUMBER', 'YES', 38, 2), ('PRICE', 'NUMBER', 'YES', 10, 2), ('NAME', 'TEXT', 'YES', None, None), ('AT', 'TIMESTAMP_NTZ', 'YES', None, None), ('DOC', 'VARIANT', 'YES', None, None), ('RAW', 'BINARY', 'YES', None, None)]
            return [('ID', 'NUMBER', 'NO', 38, 0)]
        if sql.startswith('SELECT "ID"'):
            return [(1, 'one'), (2, 'two')]
        return []

    def test_snowflake_key_pair_builds_the_connect_call_and_discovers_through_information_schema(self):
        cursor, captured = FakeCursor(self.snowflake_rows), {}
        connector = install_snowflake(lambda **kwargs: captured.update(kwargs) or FakeConnection(cursor))
        result = run(snowflake_config(), {'dbconn-1': PEM, '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(connector.paramstyle, 'qmark')
        self.assertEqual(captured['authenticator'], 'SNOWFLAKE_JWT')
        self.assertEqual(captured['private_key'], PEM)
        self.assertNotIn('password', captured)
        self.assertEqual((captured['account'], captured['host'], captured['port'], captured['protocol'], captured['user'], captured['database'], captured['warehouse'], captured['role']),
                         ('acme', 'acme.snowflakecomputing.com', 443, 'https', 'reader', 'SALES', 'COMPUTE_WH', 'ANALYST'))
        self.assertTrue(captured['use_proxy_env'] and captured['verify_certificates'] and captured['verify_hostname'])
        self.assertEqual((captured['login_timeout'], captured['query_timeout'], captured['timezone'], captured['client_session_keep_alive']), (15, 15, 'UTC', False))
        self.assertTrue(os.environ['HTTPS_PROXY'].startswith('http://datacube:') and '@127.0.0.1:' in os.environ['HTTPS_PROXY'], 'driver exits only by loopback proxy, with execution token')
        self.assertEqual((captured['proxy_host'], captured['proxy_user']), ('127.0.0.1', 'datacube'))
        self.assertEqual(captured['proxy_password'], os.environ['HTTPS_PROXY'].split('datacube:')[1].split('@')[0])
        self.assertEqual([t['name'] for t in result['tables']], ['ORDERS', 'Weird"Name'])
        self.assertEqual([(c['name'], c['type']) for c in result['tables'][0]['columns']],
                         [('ID', 'integer'), ('TOTAL', 'string'), ('PRICE', 'decimal'), ('NAME', 'string'), ('AT', 'timestamp'), ('DOC', 'string'), ('RAW', 'binary')])
        self.assertEqual(result['tables'][0]['columns'][2]['precision'], 10)
        columns_call = [c for c in cursor.calls if 'information_schema.columns' in c[0]][1]
        self.assertIn('WHERE table_schema=? AND table_name=?', columns_call[0])
        self.assertEqual(columns_call[1], ('PUBLIC', 'Weird"Name'), 'table name goes in bind, never in text')
        self.assertTrue(cursor.calls[0][0].startswith('SELECT table_schema, table_name FROM SALES.information_schema.tables'))

    def test_snowflake_password_and_quoted_database_and_federated_query_with_qmark(self):
        cursor, captured = FakeCursor(self.snowflake_rows), {}
        install_snowflake(lambda **kwargs: captured.update(kwargs) or FakeConnection(cursor))
        config = snowflake_config(operation='query', auth='password', database='my-db', warehouse=None, role=None,
                                  sql='SELECT "ID", "NAME" FROM "PUBLIC"."ORDERS" WHERE "ID" > ? LIMIT 100001', args=['0'],
                                  columns=[{'name': 'ID', 'type': 'integer', 'nullable': False}, {'name': 'NAME', 'type': 'string', 'nullable': True}])
        result = run(config, {'dbconn-1': 'senha-sintetica-3b9d', '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(captured['password'], 'senha-sintetica-3b9d')
        self.assertNotIn('authenticator', captured)
        self.assertNotIn('warehouse', captured)
        self.assertEqual(cursor.calls[-1][:2], ('SELECT "ID", "NAME" FROM "PUBLIC"."ORDERS" WHERE "ID" > ? LIMIT 100001', ('0',)))
        self.assertEqual(result, {'columns': config['columns'], 'rows': [['1', 'one'], ['2', 'two']]})
        self.assertEqual(SOURCE['snowflake_database']('my-db'), '"my-db"')
        self.assertEqual(SOURCE['snowflake_database']('SALES_DB'), 'SALES_DB')

    def test_snowflake_failures_are_closed_classes(self):
        cases = [(SnowflakeError('Incorrect username or password was specified.', 390100), 'CredentialRejected'),
                 (SnowflakeError('JWT token is invalid.', 390144), 'CredentialRejected'),
                 (SnowflakeError('250001 (08001): Failed to connect to DB. Verify the account name is correct: nope.snowflakecomputing.com:443. HTTP 403: Forbidden', 250001), 'AccountNotFound'),
                 (SnowflakeError('Could not connect to Snowflake backend after 1 attempt(s).', 250001), 'ProviderUnreachable'),
                 (SnowflakeError('SQL compilation error', 2003), 'ValueError')]
        for error, expected in cases:
            def connect(**kwargs):
                raise error
            install_snowflake(connect)
            with self.assertRaises(Exception) as caught:
                run(snowflake_config(), {'dbconn-1': PEM, '__database_egress_pool': json.dumps(POOL)})
            self.assertEqual(type(caught.exception).__name__, expected, error.msg)
            self.assertEqual(str(caught.exception), 'database_operation_failed' if expected == 'ValueError' else '')
            self.assertNoSecret(repr(caught.exception) + repr(caught.exception.args))

    def test_snowflake_gate_refusal_becomes_egress_denied(self):
        def refuse(authority, token):
            raise ValueError('destination_denied')
        G['gate_connect'] = refuse

        def connect(**kwargs):
            # The driver tries the first connection by proxy and receives 403 from gateway.
            host, port = kwargs['proxy_host'], kwargs['proxy_port']
            conn = http.client.HTTPConnection(host, int(port), timeout=5)
            conn.set_tunnel('acme.snowflakecomputing.com', 443, headers={'Proxy-Authorization': 'Bearer ' + kwargs['proxy_password']})
            try:
                conn.request('GET', '/')
            except OSError as e:
                raise SnowflakeError(str(e), 250001)
            raise AssertionError('o proxy deveria recusar')
        install_snowflake(connect)
        with self.assertRaises(SOURCE['EgressDenied']):
            run(snowflake_config(), {'dbconn-1': PEM, '__database_egress_pool': json.dumps(POOL)})

    # --- proxy em loopback ---------------------------------------------------------------------------------------------------------------
    def test_loopback_proxy_only_links_pool_authorities_and_spends_one_capability_per_connect(self):
        proxy = SOURCE['CapabilityProxy']({'acme.snowflakecomputing.com:443': ['tok-a1']})
        url = proxy.start()
        try:
            self.assertEqual(url, 'http://datacube:%s@127.0.0.1:%d' % (proxy.token, proxy.port), 'proxy URL takes execution token in userinfo')
            host, port = '127.0.0.1', proxy.port

            def connect(authority, token='__token__'):
                if token == '__token__':
                    token = 'Bearer ' + proxy.token
                conn = http.client.HTTPConnection(host, int(port), timeout=5)
                conn.sock = socket.create_connection((host, int(port)), timeout=5)
                auth = '' if token is None else 'Proxy-Authorization: %s\r\n' % token
                conn.sock.sendall(('CONNECT %s HTTP/1.1\r\nHost: %s\r\n%s\r\n' % (authority, authority, auth)).encode())
                head = b''
                while b'\r\n\r\n' not in head:
                    part = conn.sock.recv(1)
                    if not part:
                        break
                    head += part
                return conn.sock, head.split(b' ')[1]
            sock, status = connect('acme.snowflakecomputing.com:443', None)
            self.assertEqual(status, b'403', 'no execution token, no connection')
            sock.close()
            sock, status = connect('acme.snowflakecomputing.com:443', 'Bearer outro-token')
            self.assertEqual(status, b'403')
            sock.close()
            sock, status = connect('evil.internal:443')
            self.assertEqual(status, b'403')
            sock.close()
            self.assertEqual(self.gate_seen, [], 'Nothing has reached the gateway')
            basic = 'Basic ' + base64.b64encode(('datacube:' + proxy.token).encode()).decode()
            sock, status = connect('ACME.snowflakecomputing.com:443', basic)
            self.assertEqual(status, b'200', 'Basic by proxy URL (as HTTP clients command)')
            sock.sendall(b'ping')
            self.assertEqual(sock.recv(4), b'ping', 'Bytes cross the authorized tunnel')
            sock.close()
            self.assertEqual(self.gate_seen, [('acme.snowflakecomputing.com:443', 'tok-a1')])
            sock, status = connect('acme.snowflakecomputing.com:443')
            self.assertEqual(status, b'403', 'sold-out lot: no connection without capacity')
            sock.close()
            self.assertTrue(proxy.exhausted)
            self.assertFalse(proxy.denied)
            plain = http.client.HTTPConnection(host, int(port), timeout=5)
            plain.request('GET', 'http://acme.snowflakecomputing.com/')
            self.assertEqual(plain.getresponse().status, 403, 'CONNECT only; HTTP is unchecked')
        finally:
            proxy.stop()

    # --- BigQuery ----------------------------------------------------------------------------------------------------------------------
    def bigquery_client(self, fields_for=None, tables=None, cursor=None):
        class Ref:
            def __init__(self, name):
                self.dataset_id = self.table_id = name
                self.reference = self

        class Field:
            def __init__(self, name, field_type, mode='NULLABLE'):
                self.name, self.field_type, self.mode = name, field_type, mode

        class Table:
            def __init__(self, name, table_type='TABLE'):
                self.table_id, self.table_type, self.reference = name, table_type, Ref(name)

        class Row:
            def __init__(self, values):
                self._values = values

            def values(self):
                return tuple(self._values)

        class Impl:
            def __init__(self):
                self.got, self.queries = [], []

            def list_datasets(self, project=None, max_results=None, retry=None, timeout=None):
                self.got.append(('datasets', project, max_results, retry.timeout, timeout))
                return [Ref('sales')]

            def list_tables(self, dataset, max_results=None, retry=None, timeout=None):
                self.got.append(('tables', dataset.dataset_id, max_results, retry.timeout, timeout))
                return tables or [Table('orders'), Table('a_view', 'VIEW')]

            def query_and_wait(self, sql, job_config=None, retry=None, job_retry='unset', api_timeout=None, wait_timeout=None, max_results=None):
                self.queries.append({'sql': sql, 'params': [(p.name, p.type_, p.value) for p in job_config.query_parameters], 'job_config': job_config, 'retry': retry.timeout, 'job_retry': job_retry, 'api_timeout': api_timeout, 'wait_timeout': wait_timeout, 'max_results': max_results})
                return [Row(r) for r in (cursor or [(7, 'x')])]

            def close(self):
                pass

            def get_table(self, ref, retry=None, timeout=None):
                self.got.append(('table', ref.table_id, retry.timeout, timeout))
                schema = (fields_for or (lambda n: [Field('id', 'INT64', 'REQUIRED'), Field('name', 'STRING'), Field('amount', 'NUMERIC'), Field('at', 'TIMESTAMP'), Field('ok', 'BOOL'), Field('raw', 'BYTES')]))(ref.table_id)
                table = types.SimpleNamespace(schema=[Field(*f) if isinstance(f, tuple) else f for f in schema])
                return table
        impl = Impl()
        return lambda client: impl, impl

    def test_bigquery_builds_readonly_client_and_discovers_tables_only(self):
        factory, impl = self.bigquery_client()
        calls = install_google(factory)
        result = run(bigquery_config(), {'dbconn-2': json.dumps(SA), '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(calls['scopes'], ['https://www.googleapis.com/auth/bigquery.readonly'])
        self.assertEqual(calls['info']['client_email'], SA['client_email'])
        self.assertEqual(calls['client']['project'], 'my-project')
        self.assertEqual(calls['client']['credentials'], ('creds', SA['client_email']))
        self.assertEqual(impl.got, [('datasets', 'my-project', 1001, 15, 15), ('tables', 'sales', 1001, 15, 15), ('table', 'orders', 15, 15)], 'views stay out; metadata discovery, no query charged; 15 s time frame in every call')
        self.assertEqual(result['tables'], [{'schema': 'sales', 'name': 'orders', 'columns': [
            {'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'name', 'type': 'string', 'nullable': True}, {'name': 'amount', 'type': 'string', 'nullable': True},
            {'name': 'at', 'type': 'timestamp', 'nullable': True, 'timezone': 'UTC'}, {'name': 'ok', 'type': 'boolean', 'nullable': True}, {'name': 'raw', 'type': 'binary', 'nullable': True}]}])
        self.assertTrue(os.environ['HTTPS_PROXY'].startswith('http://datacube:'))

    def test_bigquery_query_carries_cost_cap_job_timeout_and_positional_parameters(self):
        factory, impl = self.bigquery_client(cursor=[(7, 'x')])
        calls = install_google(factory)
        config = bigquery_config(operation='query', sql='SELECT `id`, `name` FROM `sales`.`orders` WHERE `name` = %s LIMIT 100001', args=['x'],
                                 columns=[{'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'name', 'type': 'string', 'nullable': True}])
        result = run(config, {'dbconn-2': json.dumps(SA), '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(result, {'columns': config['columns'], 'rows': [['7', 'x']]})
        self.assertEqual(calls['job_config'], {'maximum_bytes_billed': 10 * 1024 ** 3, 'job_timeout_ms': 15000, 'use_legacy_sql': False, 'labels': {'datacube': 'federation'}})
        query = impl.queries[-1]
        self.assertEqual(query['sql'], 'SELECT `id`, `name` FROM `sales`.`orders` WHERE `name` = ? LIMIT 100001', '%s turns and the value goes on query parameter')
        self.assertEqual(query['params'], [(None, 'STRING', 'x')])
        self.assertIs(query['job_config'].kwargs, calls['job_config'], 'every query goes with the byte ceiling and job deadline')
        self.assertEqual((query['retry'], query['job_retry'], query['api_timeout'], query['wait_timeout'], query['max_results']), (15, None, 15, 15, 100001), 'no job retry; total deadline of 15 s')

    def test_bigquery_unsupported_column_fails_closed(self):
        factory, impl = self.bigquery_client(fields_for=lambda n: [('id', 'INT64', 'REQUIRED'), ('tags', 'STRING', 'REPEATED')])
        install_google(factory)
        with self.assertRaises(ValueError) as caught:
            run(bigquery_config(), {'dbconn-2': json.dumps(SA), '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(str(caught.exception), 'database_operation_failed')

    def test_bigquery_credential_and_provider_failures_are_closed(self):
        pool = json.dumps(POOL)
        for bad in ['not json', json.dumps({**SA, 'type': 'authorized_user'}), json.dumps({**SA, 'private_key': None}), json.dumps({**SA, 'token_uri': 'https://evil.test/token'}), '  ']:
            install_google(self.bigquery_client()[0])
            with self.assertRaises(SOURCE['CredentialMissing'], msg=bad):
                run(bigquery_config(), {'dbconn-2': bad, '__database_egress_pool': pool})

        def bad_key(info):
            raise ValueError('No key could be detected.')
        install_google(self.bigquery_client()[0], from_info=bad_key)
        with self.assertRaises(SOURCE['CredentialRejected']):
            run(bigquery_config(), {'dbconn-2': json.dumps(SA), '__database_egress_pool': pool})
        for name, expected in [('RefreshError', 'CredentialRejected'), ('Forbidden', 'CredentialRejected'), ('Unauthorized', 'CredentialRejected'), ('NotFound', 'AccountNotFound'), ('TransportError', 'ProviderUnreachable'), ('ServiceUnavailable', 'ProviderUnreachable'), ('BadRequest', 'ValueError')]:
            error_type = type(name, (GoogleError,), {})

            def failing(client, error_type=error_type):
                class Impl:
                    def list_datasets(self, *args, **kwargs):
                        raise error_type('provider text with svc@proj and ' + PEM)
                return Impl()
            install_google(failing)
            with self.assertRaises(Exception) as caught:
                run(bigquery_config(), {'dbconn-2': json.dumps(SA), '__database_egress_pool': pool})
            self.assertEqual(type(caught.exception).__name__, expected, name)
            self.assertNoSecret(repr(caught.exception) + repr(caught.exception.args))

    # --- entry ------------------------------------------------------------------------------------------------------------------------------------
    def test_missing_secret_pool_or_unsupported_operation(self):
        install_snowflake(lambda **kwargs: self.fail('não deve ligar'))
        with self.assertRaises(SOURCE['CredentialMissing']):
            run(snowflake_config(), {'__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(SOURCE['CredentialMissing']):
            run(snowflake_config(), {'dbconn-1': '', '__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(SOURCE['EgressDenied']):
            run(snowflake_config(), {'dbconn-1': PEM})
        with self.assertRaises(ValueError):
            run(snowflake_config(operation='ingestion'), {'dbconn-1': PEM, '__database_egress_pool': json.dumps(POOL)})
        for name in ('CredentialMissing', 'CredentialRejected', 'AccountNotFound', 'EgressDenied', 'ProviderUnreachable', 'DriverUnavailable'):
            self.assertTrue(issubclass(SOURCE[name], SOURCE['ClosedFailure']))
            self.assertEqual(str(SOURCE[name]()), '', 'closed class without message')

    def test_missing_driver_is_driver_unavailable(self):
        # None in sys.modules makes import fail even with the actual driver installed: the test does not depend on sys.path.
        for name in ('snowflake', 'snowflake.connector', 'google', 'google.oauth2', 'google.cloud'):
            sys.modules[name] = None
        with self.assertRaises(SOURCE['DriverUnavailable']):
            run(snowflake_config(), {'dbconn-1': PEM, '__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(SOURCE['DriverUnavailable']):
            run(bigquery_config(), {'dbconn-2': json.dumps(SA), '__database_egress_pool': json.dumps(POOL)})


if __name__ == '__main__':
    unittest.main()
