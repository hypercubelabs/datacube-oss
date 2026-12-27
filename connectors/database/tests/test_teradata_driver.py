"""Teradata in the database worker (DAT-248, CON-03), without network and without real Teradata: teradatasql is a double in sys.modules, the administrator driver folder
is a temporary folder and the gateway is a socketpair. Proof that the worker only imports the driver after checking the SHA-256 of each folder file (without driver
= DriverUnavailable), that mounts the right link (HTTPS by loopback proxy with capacity, VERIFY-FULL, without COP, memory only credentials), the mapping of
teradata types -> Datacube, the discovery by DBC visions and SELECT federated with bind, and that all faults come out as closed class without secret or text from database.

    python -I -B connectors/database/tests/test_teradata_driver.py
"""
import hashlib
import http.client
import json
import os
import pathlib
import runpy
import shutil
import socket
import sys
import tempfile
import types
import unittest

SOURCE = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'ingest.py'))
G = SOURCE['main'].__globals__
POOL = {'td.example.com:443': ['tok-t1', 'tok-t2', 'tok-t3']}
PASSWORD = 'senha-sintetica-td-5e2a'
SECRET_MARKS = (PASSWORD, 'tok-t1', 'tok-t2')


def vendor_dir(files=None):
    """Administrator driver folder with synthetic files; returns (folder, list of files with SHA-256 as server would send)."""
    base = tempfile.mkdtemp(prefix='tera-vendor-')
    entries = []
    for relative, data in (files or {'teradatasql/__init__.py': b'# driver sintetico\n', 'teradatasql/teradatasql.so': b'\x7fELF-sintetico'}).items():
        path = pathlib.Path(base, *relative.split('/'))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        entries.append({'to': relative, 'sha256': hashlib.sha256(data).hexdigest()})
    return base, entries


def config(entries, **extra):
    base = {'operation': 'test', 'driver': 'teradata', 'host': 'td.example.com', 'port': 443, 'database': 'sales', 'username': 'reader', 'passwordId': 'dbconn-1', 'tls': True,
            'vendor': {'version': '20.0.0.75', 'files': entries}}
    base.update(extra)
    return base


def run(cfg, secrets):
    return SOURCE['main']({'config': json.dumps(cfg)}, secrets)


class TeradataError(Exception):
    pass


class FakeCursor:
    def __init__(self, rows_for):
        self.rows_for, self.calls, self.rows = rows_for, [], []

    def execute(self, sql, params=None):
        self.calls.append((sql, params))
        self.rows = self.rows_for(sql, params)

    def fetchall(self):
        return self.rows


class FakeConnection:
    def __init__(self, cursor):
        self._cursor, self.closed = cursor, False

    def cursor(self):
        return self._cursor

    def close(self):
        self.closed = True


def install_driver(connect):
    module = types.ModuleType('teradatasql')
    module.connect = connect
    sys.modules['teradatasql'] = module
    return module


def gate_socketpair(seen):
    def gate_connect(authority, token):
        seen.append((authority, token))
        ours, theirs = socket.socketpair()
        theirs.close()
        return ours
    return gate_connect


DISCOVERY_TABLES = [('orders',), ('notes',)]
DISCOVERY_COLUMNS = [('orders', 'id', 'I ', 'N', 10, 0), ('orders', 'amount', 'D ', 'Y', 12, 2), ('orders', 'created', 'TS', 'Y', None, None), ('orders', 'name', 'CV', 'Y', None, None),
                     ('notes', 'body', 'CO', 'Y', None, None), ('notes', 'big', 'D ', 'Y', 30, 4), ('ignored_view', 'x', 'I ', 'N', None, None)]


def discovery_rows(sql, params):
    if 'DBC.TablesV' in sql:
        return DISCOVERY_TABLES
    if 'DBC.ColumnsV' in sql:
        return DISCOVERY_COLUMNS
    return []


class TeradataWorkerTests(unittest.TestCase):
    def setUp(self):
        self.gate_seen = []
        G['gate_connect'] = gate_socketpair(self.gate_seen)
        self.dir, self.entries = vendor_dir()
        G['TERADATA_DIR'] = self.dir
        sys.modules.pop('teradatasql', None)
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.addCleanup(sys.modules.pop, 'teradatasql', None)

    def assertNoSecret(self, text):
        for mark in SECRET_MARKS:
            self.assertNotIn(mark, text)

    # --- Administrator driver ------------------------------------------------------------------------------------------------------------------------------------------
    def test_without_the_driver_folder_or_with_changed_files_the_driver_is_unavailable(self):
        install_driver(lambda **kwargs: self.fail('não deve ligar sem o driver conferido'))
        secrets = {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)}
        G['TERADATA_DIR'] = tempfile.mkdtemp(prefix='tera-empty-')
        self.addCleanup(shutil.rmtree, G['TERADATA_DIR'], True)
        with self.assertRaises(SOURCE['DriverUnavailable']):
            run(config(self.entries), secrets)
        G['TERADATA_DIR'] = self.dir
        pathlib.Path(self.dir, 'teradatasql', 'teradatasql.so').write_bytes(b'trocado')
        with self.assertRaises(SOURCE['DriverUnavailable']):
            run(config(self.entries), secrets)
        for vendor in (None, {}, {'files': []}, {'files': [{'to': '../x', 'sha256': 'a'}]}, {'files': [{'to': '/etc/passwd', 'sha256': 'a'}]}, {'files': 'x'}):
            cfg = config(self.entries)
            cfg['vendor'] = vendor
            with self.assertRaises(SOURCE['DriverUnavailable']):
                run(cfg, secrets)
        self.assertEqual(self.gate_seen, [], 'no connection was requested from gateway')

    def test_hashes_match_but_the_module_does_not_import_is_driver_unavailable(self):
        sys.modules['teradatasql'] = None
        with self.assertRaises(SOURCE['DriverUnavailable']):
            run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    # --- connection and discovery ----------------------------------------------------------------------------------------------------------------------------------------------
    def test_connect_builds_the_https_proxy_call_and_discovery_maps_types(self):
        cursor, captured = FakeCursor(discovery_rows), {}
        install_driver(lambda **kwargs: captured.update(kwargs) or FakeConnection(cursor))
        result = run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual((captured['host'], captured['user'], captured['database'], captured['https_port'], captured['password']), ('td.example.com', 'reader', 'sales', '443', PASSWORD))
        self.assertEqual((captured['sslmode'], captured['cop'], captured['log'], captured['sslocsp'], captured['logmech']), ('VERIFY-FULL', False, 0, False, 'TD2'))
        self.assertTrue(captured['https_proxy'].startswith('http://127.0.0.1:') and '@' not in captured['https_proxy'], 'proxy credentials does not go in URL')
        self.assertEqual(captured['https_proxy_user'], 'datacube')
        self.assertTrue(captured['https_proxy_password'] and captured['https_proxy_password'] not in captured['https_proxy'])
        self.assertEqual(captured['sslca'], '/etc/ssl/certs/ca-certificates.crt')
        self.assertEqual([c[1] for c in cursor.calls], [['sales'], ['sales']], 'database as bind in DBC views')
        self.assertEqual(result['tables'], [
            {'schema': 'sales', 'name': 'orders', 'columns': [{'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'amount', 'type': 'decimal', 'nullable': True, 'precision': 12, 'scale': 2},
                                                              {'name': 'created', 'type': 'timestamp', 'nullable': True, 'timezone': 'UTC'}, {'name': 'name', 'type': 'string', 'nullable': True}]},
            {'schema': 'sales', 'name': 'notes', 'columns': [{'name': 'body', 'type': 'string', 'nullable': True}, {'name': 'big', 'type': 'string', 'nullable': True}]}])
        self.assertNoSecret(json.dumps(result))

    def test_type_mapping_is_closed(self):
        column = SOURCE['teradata_column']
        cases = [('I1', 'integer'), ('I2', 'integer'), ('I', 'integer'), ('I8', 'integer'), ('F', 'double'), ('DA', 'date'), ('TS', 'timestamp'), ('SZ', 'timestamp'), ('CF', 'string'), ('CV', 'string'),
                 ('CO', 'string'), ('JN', 'string'), ('XM', 'string'), ('AT', 'string'), ('TZ', 'string'), ('BF', 'binary'), ('BV', 'binary'), ('BO', 'binary'), ('N', 'string'), ('PD', 'string'),
                 ('DH', 'string'), ('YM', 'string'), ('UT', 'string'), ('AN', 'string')]
        for code, expected in cases:
            self.assertEqual(column('c', code + ' ', 'YES', None, None)['type'], expected, code)
        self.assertEqual(column('c', 'D ', 'NO', 18, 4), {'name': 'c', 'type': 'decimal', 'nullable': False, 'precision': 18, 'scale': 4})
        self.assertEqual(column('c', 'D', 'NO', 10, 0)['type'], 'integer', 'DECIMAL without houses fits in a whole')
        self.assertEqual(column('c', 'D', 'NO', 19, 2)['type'], 'string', 'in addition to 18 digits goes as exact text')
        self.assertEqual(column('c', 'D', 'NO', None, None)['type'], 'string')
        for code in ('', 'ZZ', 'XX'):
            with self.assertRaises(ValueError):
                column('c', code, 'YES', None, None)
        with self.assertRaises(ValueError):
            column('bad name', 'I', 'YES', None, None)

    def test_too_many_tables_or_empty_columns_are_refused(self):
        install_driver(lambda **kwargs: FakeConnection(FakeCursor(lambda sql, params: [(f't{i}',) for i in range(1001)] if 'TablesV' in sql else [])))
        with self.assertRaises(ValueError):
            run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        install_driver(lambda **kwargs: FakeConnection(FakeCursor(lambda sql, params: [('orders',)] if 'TablesV' in sql else [])))
        with self.assertRaises(ValueError):
            run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    # --- federated consultation -----------------------------------------------------------------------------------------------------------------
    def test_federated_query_uses_qmark_binds_and_the_same_limits(self):
        cursor = FakeCursor(lambda sql, params: [(2, 'dois')])
        install_driver(lambda **kwargs: FakeConnection(cursor))
        cols = [{'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'name', 'type': 'string', 'nullable': True}]
        sql = 'SELECT TOP 5 "id", "name" FROM "sales"."orders" WHERE ("id" > 1 AND "name" LIKE ?) ORDER BY "id" ASC'
        result = run(config(self.entries, operation='query', sql=sql, args=['d%'], columns=cols), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(cursor.calls, [(sql, ['d%'])])
        self.assertEqual(result, {'columns': cols, 'rows': [['2', 'dois']]})
        # without bind, driver does not receive empty list
        cursor.calls.clear()
        cursor.rows_for = lambda sql, params: [(2,)]
        run(config(self.entries, operation='query', sql='SELECT TOP 5 "id" FROM "sales"."orders"', args=[], columns=cols[:1]), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(cursor.calls, [('SELECT TOP 5 "id" FROM "sales"."orders"', None)])
        for bad in ('DELETE FROM "sales"."orders"', 'SELECT 1; DROP TABLE x', 'UPDATE t SET a=1'):
            with self.assertRaises(ValueError):
                run(config(self.entries, operation='query', sql=bad, args=[], columns=cols[:1]), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(ValueError):
            run(config(self.entries, operation='ingestion'), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    def test_row_cap_is_enforced(self):
        install_driver(lambda **kwargs: FakeConnection(FakeCursor(lambda sql, params: [(1,)] * (SOURCE['MAX_ROWS'] + 1))))
        with self.assertRaises(ValueError):
            run(config(self.entries, operation='query', sql='SELECT TOP 100001 "id" FROM "sales"."orders"', args=[], columns=[{'name': 'id', 'type': 'integer', 'nullable': False}]),
                {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    # ---failures ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
    def test_failures_are_closed_classes_without_secret_or_provider_text(self):
        cases = [('[Version 20.0.0.75] [Session 0] [Teradata Database] [Error 8017] The UserId, Password or Account is invalid. for reader ' + PASSWORD, 'CredentialRejected'),
                 ('[Teradata Database] [Error 3802] Database sales does not exist.', 'AccountNotFound'),
                 ('Get "https://td.example.com:443/": dial tcp 10.0.0.5:443: connect: connection refused', 'ProviderUnreachable'),
                 ('proxyconnect tcp: i/o timeout', 'ProviderUnreachable'),
                 ('tls: failed to verify certificate: x509: certificate signed by unknown authority', 'ProviderUnreachable'),
                 ('[Teradata Database] [Error 3523] The user does not have SELECT access to sales.orders', 'ValueError')]
        for text, expected in cases:
            def connect(text=text, **kwargs):
                raise TeradataError(text)
            install_driver(connect)
            with self.assertRaises(Exception) as caught:
                run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
            self.assertEqual(type(caught.exception).__name__, expected, text)
            self.assertNoSecret(repr(caught.exception) + repr(caught.exception.args))
            self.assertNotIn('td.example.com', repr(caught.exception))
        # query failure (already connected): same class table
        def failing(sql, params):
            raise TeradataError('[Error 8017] ' + PASSWORD)
        install_driver(lambda **kwargs: FakeConnection(FakeCursor(failing)))
        with self.assertRaises(SOURCE['CredentialRejected']):
            run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    def test_gate_refusal_becomes_egress_denied(self):
        def refuse(authority, token):
            raise ValueError('destination_denied')
        G['gate_connect'] = refuse

        def connect(**kwargs):
            # The driver tries the first connection by the proxy in loopback and the gateway refuses.
            conn = http.client.HTTPConnection('127.0.0.1', int(kwargs['https_proxy'].rsplit(':', 1)[1]), timeout=5)
            import base64
            auth = base64.b64encode(('datacube:' + kwargs['https_proxy_password']).encode()).decode()
            conn.set_tunnel('td.example.com', 443, headers={'Proxy-Authorization': 'Basic ' + auth})
            try:
                conn.request('GET', '/')
            except OSError as e:
                raise TeradataError(str(e))
            raise AssertionError('o proxy deveria recusar')
        install_driver(connect)
        with self.assertRaises(SOURCE['EgressDenied']):
            run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})

    def test_proxy_spends_one_capability_per_connect_only_for_the_connection_authority(self):
        import base64
        seen = []

        def connect(**kwargs):
            port = int(kwargs['https_proxy'].rsplit(':', 1)[1])
            auth = base64.b64encode(('datacube:' + kwargs['https_proxy_password']).encode()).decode()
            for authority, expected in (('td.example.com:443', 200), ('evil.internal:443', 403), ('td.example.com:1025', 403)):
                with socket.create_connection(('127.0.0.1', port), timeout=5) as sock:
                    sock.sendall(('CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Authorization: Basic %s\r\n\r\n' % (authority, authority, auth)).encode())
                    status = sock.recv(4096).split(b' ')[1]
                    seen.append((authority, int(status)))
            with socket.create_connection(('127.0.0.1', port), timeout=5) as sock:
                sock.sendall(b'CONNECT td.example.com:443 HTTP/1.1\r\nHost: td.example.com:443\r\n\r\n')
                seen.append(('sem-token', int(sock.recv(4096).split(b' ')[1])))
            return FakeConnection(FakeCursor(discovery_rows))
        install_driver(connect)
        run(config(self.entries), {'dbconn-1': PASSWORD, '__database_egress_pool': json.dumps(POOL)})
        self.assertEqual(seen, [('td.example.com:443', 200), ('evil.internal:443', 403), ('td.example.com:1025', 403), ('sem-token', 403)])
        self.assertEqual(len(self.gate_seen), 1, 'an spent capacity, only for the authority of the connection')
        self.assertEqual(self.gate_seen[0][0], 'td.example.com:443')

    def test_input_checks(self):
        install_driver(lambda **kwargs: self.fail('não deve ligar'))
        with self.assertRaises(SOURCE['CredentialMissing']):
            run(config(self.entries), {'__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(SOURCE['CredentialMissing']):
            run(config(self.entries), {'dbconn-1': ' ', '__database_egress_pool': json.dumps(POOL)})
        with self.assertRaises(SOURCE['EgressDenied']):
            run(config(self.entries), {'dbconn-1': PASSWORD})


if __name__ == '__main__':
    unittest.main()
