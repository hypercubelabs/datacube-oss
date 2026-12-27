"""Gera sigv4-vectors.json: AWS SigV4 signatures calculated by botocore (the reference), with lie credentials and fixed clock. The

test/unit/sigv4.test.ts test checks that the gateway signer (src/sigv4.ts) produces EXATAMENTE the same Authorization header. It does
not run in CI: the result is versioned. To govern, in the Python image of the F0 matrix with the
adapters/engines/iceberg-publisher/requirements.lock wheels installed:

    python platform/storage/test/fixtures/gen_sigv4_vectors.py > platform/storage/test/fixtures/sigv4-vectors.json
"""
import datetime
import json
import sys
from unittest import mock

import botocore.auth
from botocore.auth import S3SigV4Auth, SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

FIXED = datetime.datetime(2026, 10, 22, 12, 34, 56)
ACCESS = 'AKIDEXAMPLE0000000001'
SECRET = 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY'
TOKEN = 'FQoGZXIvYXdzEJr//////////wEaDExampleSessionTokenExampleSessionTokenExample=='


class Frozen(datetime.datetime):
    @classmethod
    def utcnow(cls):
        return FIXED

    @classmethod
    def now(cls, tz=None):
        return FIXED.replace(tzinfo=tz) if tz else FIXED


def sign(case):
    token = TOKEN if case.get('sessionToken') else None
    credentials = Credentials(ACCESS, SECRET, token)
    auth_class = S3SigV4Auth if case['service'] == 's3' else SigV4Auth
    auth = auth_class(credentials, case['service'], 'us-east-1')
    body = case.get('body', '').encode('utf-8')
    request = AWSRequest(method=case['method'], url=case['url'], data=body, headers=dict(case.get('headers', {})))
    with mock.patch.object(botocore.auth.datetime, 'datetime', Frozen):
        auth.add_auth(request)
    return {
        **case,
        'now': '2026-10-22T12:34:56.000Z',
        'accessKeyId': ACCESS,
        'secretAccessKey': SECRET,
        'expectedAuthorization': request.headers['Authorization'],
        'expectedContentSha256': request.headers.get('X-Amz-Content-SHA256'),
    }


CASES = [
    {'name': 'GET com Range (S3, sem corpo)', 'service': 's3', 'method': 'GET', 'url': 'http://seaweedfs:8333/datacube/warehouse/t/d/data/a.parquet', 'headers': {'Range': 'bytes=0-9'}},
    {'name': 'PUT com corpo, Content-MD5 e metadados (S3)', 'service': 's3', 'method': 'PUT', 'url': 'http://seaweedfs:8333/datacube/staging/t/w/run/att/part-0.bin', 'headers': {'Content-Type': 'application/octet-stream', 'Content-MD5': 'XrY7u+Ae7tCTyyK7j1rNww==', 'x-amz-meta-dc-sha256': 'b' * 64}, 'body': 'hello world'},
    {'name': 'chave com espaço, acento e sinais reservados', 'service': 's3', 'method': 'GET', 'url': 'http://seaweedfs:8333/datacube/results/a%20b/%C3%A7%21%2A%27%28%29%3D%2B.ndjson'},
    {'name': 'listagem com consulta (ListObjectsV2)', 'service': 's3', 'method': 'GET', 'url': 'http://seaweedfs:8333/datacube?list-type=2&prefix=warehouse%2Ft-a%2F&continuation-token=1%2Bab%2Fc%3D'},
    {'name': 'credencial temporária com x-amz-security-token', 'service': 's3', 'method': 'HEAD', 'url': 'http://seaweedfs:8333/datacube/warehouse/t/d/metadata/x.json', 'sessionToken': True},
    {'name': 'DELETE de objeto (S3, sem corpo)', 'service': 's3', 'method': 'DELETE', 'url': 'http://seaweedfs:8333/datacube/staging/t/w/run/att/out.bin'},
    {'name': 'consulta com parâmetro vazio, sem valor e repetido (ordenação por nome e valor)', 'service': 's3', 'method': 'GET', 'url': 'http://seaweedfs:8333/datacube?list-type=2&prefix=&marker&tag=b&tag=a&tag='},
    {'name': 'chave e consulta com espaço, + e ~ (codificação RFC 3986)', 'service': 's3', 'method': 'GET', 'url': 'http://seaweedfs:8333/datacube/a%20b%2Bc~d/file%2Bname.txt?prefix=a%20b%2Bc~d&delimiter=%2F&q=a%2Bb'},
    {'name': 'STS AssumeRole (POST de formulário)', 'service': 'sts', 'method': 'POST', 'url': 'http://seaweedfs:8333/', 'headers': {'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8'},
     'body': 'Action=AssumeRole&Version=2011-06-15&RoleArn=arn%3Aaws%3Aiam%3A%3A000000000000%3Arole%2FDatacubeReader&RoleSessionName=dc-0123456789abcdef&DurationSeconds=900&Policy=%7B%22Version%22%3A%222012-10-17%22%7D'},
]

json.dump([sign(case) for case in CASES], sys.stdout, indent=2, ensure_ascii=False)
sys.stdout.write('\n')
