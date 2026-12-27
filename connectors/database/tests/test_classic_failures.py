"""Classic databases in the worker (DAT-248): each connection failure becomes a closed class (password, database, server, TLS, gateway) and
no driver (server text, user, internal host, password) passes forward. The drivers are stunted: only the error format of each is simulated.

    python -I -B connectors/database/tests/test_classic_failures.py
"""
import json
import pathlib
import runpy
import socket
import ssl
import sys
import types
import unittest

SOURCE = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'ingest.py'))
G = SOURCE['main'].__globals__
classic_failure = SOURCE['classic_failure']
PASSWORD = 'senha-sintetica-9d2f'
LEAKS = (PASSWORD, 'reader_interno', '10.9.8.7', 'pg_hba.conf', 'Access denied for user')


class PgError(Exception):
    pass


class MyError(Exception):
    pass


class TdsError(Exception):
    def __init__(self, text, msg_no=None):
        super().__init__(text)
        if msg_no is not None:
            self.msg_no = msg_no


class OraCode:
    def __init__(self, full_code):
        self.full_code = full_code

    def __str__(self):
        return self.full_code + ': mensagem do servidor 10.9.8.7'


class OraError(Exception):
    pass


def named(name, base=Exception):
    return type(name, (base,), {})


def pg(code, text='no pg_hba.conf entry for host 10.9.8.7 user reader_interno'):
    return named('DatabaseError')({'S': 'FATAL', 'C': code, 'M': text})


def kind(failure):
    return type(failure).__name__


class MappingTests(unittest.TestCase):
    def test_read_timeout_is_not_unreachable(self):
        # Only the connection says the server did not answer; a slow query keeps the generic failure.
        self.assertEqual(kind(classic_failure(TimeoutError('timed out'), 'postgresql', connecting=False)), 'ValueError')
        self.assertEqual(kind(classic_failure(EOFError(), 'mysql', connecting=False)), 'ValueError')
        self.assertEqual(kind(classic_failure(TimeoutError('timed out'), 'postgresql')), 'ProviderUnreachable')

    def check(self, error, driver, expected):
        failure = classic_failure(error, driver)
        self.assertEqual(kind(failure), expected)
        self.assertEqual(str(failure), '' if expected != 'ValueError' else 'database_operation_failed')
        self.assertTrue(failure.__cause__ is None)

    def test_postgresql(self):
        self.check(pg('28P01', 'password authentication failed for user "reader_interno"'), 'postgresql', 'CredentialRejected')
        self.check(pg('28000', 'role "reader_interno" does not exist'), 'postgresql', 'CredentialRejected')
        self.check(pg('3D000', 'database "x" does not exist'), 'postgresql', 'DatabaseNotFound')
        self.check(pg('57P03', 'the database system is starting up'), 'postgresql', 'ProviderUnreachable')
        self.check(pg('28000', 'no pg_hba.conf entry for host "10.9.8.7", user "reader_interno", no encryption'), 'postgresql', 'TlsRequired')
        self.check(named('InterfaceError')('Server refuses SSL'), 'postgresql', 'TlsRequired')
        self.check(named('InterfaceError')('network error'), 'postgresql', 'ProviderUnreachable')
        self.check(ConnectionRefusedError(111, 'refused 10.9.8.7'), 'postgresql', 'ProviderUnreachable')
        self.check(socket.timeout('timed out'), 'postgresql', 'ProviderUnreachable')
        self.check(ssl.SSLCertVerificationError(1, 'certificate verify failed 10.9.8.7'), 'postgresql', 'TlsFailed')
        self.check(pg('42601', 'syntax error near reader_interno'), 'postgresql', 'ValueError')

    def test_mysql(self):
        self.check(MyError(1045, "Access denied for user 'reader_interno'@'10.9.8.7'"), 'mysql', 'CredentialRejected')
        self.check(MyError(1044, 'Access denied for user to database'), 'mysql', 'CredentialRejected')
        self.check(MyError(1049, "Unknown database 'x'"), 'mysql', 'DatabaseNotFound')
        self.check(MyError(2003, "Can't connect to MySQL server on '10.9.8.7'"), 'mysql', 'ProviderUnreachable')
        self.check(MyError(2013, 'Lost connection to MySQL server during query'), 'mysql', 'ProviderUnreachable')
        self.check(MyError(3159, 'Connections using insecure transport are prohibited'), 'mysql', 'TlsRequired')
        self.check(named('InternalError')('Packet sequence number wrong - got 1 expected 0'), 'mysql', 'ProviderUnreachable')
        self.check(MyError(1064, 'You have an error in your SQL syntax'), 'mysql', 'ValueError')

    def test_sqlserver(self):
        self.check(TdsError('Login failed for user reader_interno', 18456), 'sqlserver', 'CredentialRejected')
        self.check(TdsError('Login failed for user reader_interno'), 'sqlserver', 'CredentialRejected')
        self.check(TdsError("Cannot open database \"x\" requested by the login", 4060), 'sqlserver', 'DatabaseNotFound')
        self.check(TdsError('Server requires encryption'), 'sqlserver', 'TlsRequired')
        self.check(named('ClosedConnectionError')('Server closed connection'), 'sqlserver', 'ValueError')
        self.check(OSError(104, 'Connection reset by peer 10.9.8.7'), 'sqlserver', 'ProviderUnreachable')
        self.check(TdsError('Invalid object name', 208), 'sqlserver', 'ValueError')

    def test_oracle(self):
        for code, expected in (('ORA-01017', 'CredentialRejected'), ('ORA-12514', 'DatabaseNotFound'), ('ORA-12505', 'DatabaseNotFound'), ('DPY-6001', 'DatabaseNotFound'),
                               ('DPY-6005', 'ProviderUnreachable'), ('ORA-12541', 'ProviderUnreachable'), ('ORA-00942', 'ValueError')):
            self.check(OraError(OraCode(code)), 'oracle', expected)
        self.check(OraError('ORA-01017: invalid username/password; logon denied'), 'oracle', 'CredentialRejected')

    def test_gate_refusal_wrapped_by_the_driver_is_egress_denied(self):
        error = OraError(OraCode('DPY-6005'))
        error.__cause__ = SOURCE['EgressDenied']()
        self.check(error, 'oracle', 'EgressDenied')


def install(modules):
    previous = {name: sys.modules.get(name) for name in modules}
    sys.modules.update(modules)
    return previous


class FakeCursor:
    """information_schema lie: tables and columns (name, type, nullable, precision, scale)."""

    def __init__(self, tables):
        self.tables, self.rows = tables, []

    def fetchall(self):
        return self.rows


class SkippedColumnsTests(unittest.TestCase):
    """DAT-248: type column outside the support is jumped, does not drop discovery or import."""
    CONFIG = {'driver': 'postgresql'}
    MIXED = [('id', 'integer', 'NO', 32, 0), ('preco', 'double precision', 'YES', 53, None), ('tags', 'ARRAY', 'YES', None, None), ('valor', 'numeric', 'YES', 30, 2), ('nome', 'text', 'YES', None, None), ('x y', 'text', 'YES', None, None)]

    def cursor(self, tables):
        cursor = FakeCursor({})
        cursor.tables = tables
        def execute(sql, args=()):
            cursor.rows = [key for key in tables] if 'information_schema.tables' in sql else tables[(args[0], args[1])]
        cursor.execute = execute
        return cursor

    def test_float_columns_are_double_and_array_is_skipped(self):
        rows = [('a', 'double precision', 'YES', 53, None), ('b', 'real', 'NO', 24, None), ('c', 'float', 'YES', None, None), ('d', 'double', 'YES', None, None), ('e', 'ARRAY', 'YES', None, None)]
        skipped = []
        cols = SOURCE['source_columns'](self.cursor({('public', 'a'): rows}), self.CONFIG, 'public', 'a', None, skipped)
        self.assertEqual(cols, [{'name': 'a', 'type': 'double', 'nullable': True}, {'name': 'b', 'type': 'double', 'nullable': False}, {'name': 'c', 'type': 'double', 'nullable': True}, {'name': 'd', 'type': 'double', 'nullable': True}])
        self.assertEqual(skipped, [{'name': 'e', 'reason': 'type_unsupported'}])
        for driver, kind in (('oracle', 'binary_double'), ('oracle', 'binary_float'), ('oracle', 'float'), ('sqlserver', 'float'), ('sqlserver', 'real'), ('mysql', 'float')):
            cursor = self.cursor({('s', 't'): [('v', kind, 'Y' if driver == 'oracle' else 'YES', 53, None, None)]})
            self.assertEqual(SOURCE['source_columns'](cursor, {'driver': driver}, 's', 't')[0]['type'], 'double', (driver, kind))

    def test_double_values_typed_and_output(self):
        col = {'name': 'x', 'type': 'double', 'nullable': True}
        typed, output = SOURCE['typed'], SOURCE['output_value']
        self.assertEqual(typed(0.1, col), {'type': 'double', 'value': '0.1'})
        self.assertEqual(typed(1e20, col)['value'], '1e+20')
        self.assertEqual(typed(float('nan'), col), {'type': 'null', 'value': None})
        self.assertEqual(typed(float('inf'), col), {'type': 'null', 'value': None})
        self.assertEqual(output(float('inf'), col), float('inf'))
        self.assertTrue(output(float('nan'), col) != output(float('nan'), col))
        self.assertEqual(output(__import__('decimal').Decimal('1.5'), col), 1.5)
        self.assertEqual(output(3, col), 3.0)
        self.assertIsNone(output(None, col))
        self.assertIsNone(SOURCE['compact'](float('nan'), col))
        self.assertEqual(SOURCE['compact'](2.5, col), '2.5')

    def test_array_is_skipped_with_closed_reasons(self):
        skipped = []
        cols = SOURCE['source_columns'](self.cursor({('public', 'a'): self.MIXED}), self.CONFIG, 'public', 'a', None, skipped)
        self.assertEqual([c['name'] for c in cols], ['id', 'preco', 'nome'])
        self.assertEqual(skipped, [{'name': 'tags', 'reason': 'type_unsupported'}, {'name': 'valor', 'reason': 'decimal_unsupported'}, {'name': 'x y', 'reason': 'name_unsupported'}])

    def test_discovery_survives_unsupported_columns_and_unimportable_tables(self):
        tables = {('public', 'a'): self.MIXED, ('public', 'so_array'): [('t', 'ARRAY', 'YES', None, None)], ('public', 'ok'): [('id', 'integer', 'NO', 32, 0)]}
        found = SOURCE['discover'](self.cursor(tables), self.CONFIG)
        self.assertEqual([t['name'] for t in found], ['a', 'ok'])
        self.assertEqual(len(found[0]['skippedColumns']), 3)
        self.assertNotIn('skippedColumns', found[1])

    def test_import_selects_only_supported_columns(self):
        # source_columns without jump list (import path) returns only supported ones in the same order.
        cols = SOURCE['source_columns'](self.cursor({('public', 'a'): self.MIXED}), self.CONFIG, 'public', 'a')
        self.assertEqual([c['name'] for c in cols], ['id', 'preco', 'nome'])

    def test_supported_table_is_unchanged(self):
        rows = [('id', 'integer', 'NO', 32, 0), ('criado', 'timestamp with time zone', 'YES', None, None)]
        cols = SOURCE['source_columns'](self.cursor({('public', 'a'): rows}), self.CONFIG, 'public', 'a')
        self.assertEqual(cols, [{'name': 'id', 'type': 'integer', 'nullable': False}, {'name': 'criado', 'type': 'timestamp', 'nullable': True, 'timezone': 'UTC'}])


class EndToEndTests(unittest.TestCase):
    """For the real main thing: what the worker plays for the supervisor is just the name of the class."""

    def setUp(self):
        self.original = G['gate_connect']
        G['gate_connect'] = lambda authority, token: socket.socketpair()[0]
        self.saved = {}

    def tearDown(self):
        G['gate_connect'] = self.original
        for name, module in self.saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module

    def run_main(self, driver, installer):
        self.saved = installer()
        config = {'operation': 'test', 'driver': driver, 'host': 'db.example.com', 'port': 5432, 'database': 'x', 'username': 'reader_interno', 'passwordId': 'dbconn-1', 'tls': False}
        return SOURCE['main']({'config': json.dumps(config)}, {'dbconn-1': PASSWORD, '__database_egress': 'cap'})

    def test_postgresql_wrong_password_exposes_only_the_class(self):
        def installer():
            pg8000 = types.ModuleType('pg8000')
            dbapi = types.ModuleType('pg8000.dbapi')

            class Connection:
                def __init__(self, **kwargs):
                    raise named('DatabaseError')({'S': 'FATAL', 'C': '28P01', 'M': 'password authentication failed for user "reader_interno" ' + PASSWORD})
            dbapi.Connection = Connection
            pg8000.dbapi = dbapi
            return install({'pg8000': pg8000, 'pg8000.dbapi': dbapi})
        with self.assertRaises(SOURCE['CredentialRejected']) as caught:
            self.run_main('postgresql', installer)
        self.assertEqual(str(caught.exception), '')
        self.assertIsNone(caught.exception.__cause__)
        self.assertTrue(caught.exception.__suppress_context__)

    def test_unknown_error_stays_generic_without_text(self):
        def installer():
            pg8000 = types.ModuleType('pg8000')
            dbapi = types.ModuleType('pg8000.dbapi')

            class Connection:
                def __init__(self, **kwargs):
                    raise RuntimeError(PASSWORD + ' 10.9.8.7')
            dbapi.Connection = Connection
            pg8000.dbapi = dbapi
            return install({'pg8000': pg8000, 'pg8000.dbapi': dbapi})
        with self.assertRaises(ValueError) as caught:
            self.run_main('postgresql', installer)
        self.assertEqual(str(caught.exception), 'database_operation_failed')
        for leak in LEAKS:
            self.assertNotIn(leak, repr(caught.exception))

    def test_gate_refusal_and_silent_gate_close_are_distinct(self):
        def refuse(authority, token):
            raise ValueError('destination_denied')

        def silent(authority, token):
            raise ValueError('destination_unreachable')
        for gate, expected in ((refuse, 'EgressDenied'), (silent, 'ProviderUnreachable')):
            G['gate_connect'] = gate
            with self.assertRaises(SOURCE[expected]):
                self.run_main('mysql', lambda: {})


if __name__ == '__main__':
    unittest.main()
