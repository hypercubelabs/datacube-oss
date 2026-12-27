"""IMAGEM FIXADA proof with the lock wheels extracted (DAT-248, slice 6): the six drivers import together (pg8000, PyMySQL, orachledb,
python-tds, Snowflake, BigQuery), and with the gateway refusing, the actual HTTPS drivers fail closed (EgressDenied) in a few seconds:
the BigQuery client connection retry cannot insist for minutes, and the loopback proxy only meets the execution token. Rotate inside

the image of the networkless adapter with libraries in /opt/datacube-database-libs: python

    adapters/engines/database-python/install_libs.py <pasta> docker
    run --rm --network none --read-only --tmpfs /tmp:rw,size=64m --user 10001:10001 --memory 256m --pids-limit 32 -e HOME=/tmp \ -v
      <repo>/connectors/database:/c:ro -v <pasta>:/opt/datacube-database-libs:ro <image> python -I -B /c/tests/test_runtime_image.py
"""
import http.client
import importlib
import json
import os
import pathlib
import runpy
import socket
import sys
import time
import unittest

LIBS = '/opt/datacube-database-libs'
sys.path.insert(0, LIBS)
SOURCE = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'ingest.py'))
G = SOURCE['main'].__globals__
PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----\n'
SA = {'type': 'service_account', 'client_email': 'svc@proj.iam.gserviceaccount.com', 'private_key': PEM, 'token_uri': 'https://oauth2.googleapis.com/token', 'project_id': 'proj'}
POOL = {'acme.snowflakecomputing.com:443': ['t%d' % i for i in range(16)], 'bigquery.googleapis.com:443': ['b%d' % i for i in range(16)], 'oauth2.googleapis.com:443': ['o%d' % i for i in range(16)]}
DRIVERS = ['pg8000.dbapi', 'pymysql', 'oracledb', 'pytds', 'snowflake.connector', 'google.cloud.bigquery']


def refusing_gate(authority, token):
    raise ValueError('destination_denied')


class RuntimeImageTests(unittest.TestCase):
    def test_all_six_drivers_import_together(self):
        self.assertTrue(os.path.isdir(LIBS), 'bibliotecas do lock montadas em ' + LIBS)
        SOURCE['ensure_certifi']()
        for name in DRIVERS:
            with self.subTest(driver=name):
                module = importlib.import_module(name)
                self.assertIsNotNone(module)
        import cryptography
        import OpenSSL
        import snowflake.connector
        import google.cloud.bigquery
        print('versoes:', 'cryptography', cryptography.__version__, 'pyOpenSSL', OpenSSL.__version__, 'snowflake', snowflake.connector.__version__, 'bigquery', google.cloud.bigquery.__version__)
        self.assertNotIn('grpc', sys.modules, 'REST path of BigQuery does not load gRPC')

    def run_denied(self, config, secret):
        G['gate_connect'] = refusing_gate
        started = time.monotonic()
        with self.assertRaises(SOURCE['EgressDenied']):
            SOURCE['main']({'config': json.dumps(config)}, {config['passwordId']: secret, '__database_egress_pool': json.dumps(POOL)})
        elapsed = time.monotonic() - started
        print('%s: EgressDenied em %.1f s' % (config['driver'], elapsed))
        self.assertLess(elapsed, 20.0, 'closed failure in less than 20 seconds')

    def test_bigquery_with_gate_refusing_fails_closed_within_seconds(self):
        # Credential with a real RSA key generated here: the client even tries to token (oauth2) and API, both rejected by gateway.
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
        config = {'operation': 'test', 'driver': 'bigquery', 'host': 'bigquery.googleapis.com', 'port': 443, 'database': 'my-project', 'username': '', 'passwordId': 'dbconn-2', 'tls': True, 'auth': 'service_account_json', 'account': None, 'warehouse': None, 'role': None}
        self.run_denied(config, json.dumps({**SA, 'private_key': key}))

    def test_snowflake_with_gate_refusing_fails_closed_within_seconds(self):
        config = {'operation': 'test', 'driver': 'snowflake', 'host': 'acme.snowflakecomputing.com', 'port': 443, 'database': 'SALES', 'username': 'reader', 'passwordId': 'dbconn-1', 'tls': True, 'auth': 'password', 'account': 'acme', 'warehouse': None, 'role': None}
        self.run_denied(config, 'senha-sintetica')

    def test_loopback_proxy_requires_the_execution_token(self):
        proxy = SOURCE['CapabilityProxy']({'acme.snowflakecomputing.com:443': ['t1']})
        proxy.start()
        try:
            def connect(headers):
                sock = socket.create_connection(('127.0.0.1', proxy.port), timeout=5)
                sock.sendall(('CONNECT acme.snowflakecomputing.com:443 HTTP/1.1\r\nHost: acme.snowflakecomputing.com:443\r\n' + headers + '\r\n').encode())
                head = b''
                while b'\r\n\r\n' not in head:
                    part = sock.recv(1)
                    if not part:
                        break
                    head += part
                sock.close()
                return head.split(b' ')[1]
            self.assertEqual(connect(''), b'403', 'no token: no connection')
            self.assertEqual(connect('Proxy-Authorization: Bearer errado\r\n'), b'403')
            self.assertEqual(proxy.pool['acme.snowflakecomputing.com:443'], ['t1'], 'the lot was not spent by those who do not have the token')
            G['gate_connect'] = refusing_gate
            self.assertEqual(connect('Proxy-Authorization: Bearer %s\r\n' % proxy.token), b'403', 'with the token CONNECT arrives at the gateway (which here refuses)')
            self.assertTrue(proxy.denied)
            self.assertEqual(proxy.pool['acme.snowflakecomputing.com:443'], [])
        finally:
            proxy.stop()


if __name__ == '__main__':
    unittest.main(verbosity=2)
