"""Object storage (S3 compatible). Embedded source; only executed by the isolated, networkless worker: every output passes through the gateway (Socket Unix)."""
import base64
import datetime
import hashlib
import hmac
import http.client
import json
import socket
import ssl
import urllib.parse
import xml.etree.ElementTree as ET

SOCKET = '/run/datacube/database-egress.sock'
MAX_XML = 4 * 1024 * 1024
PAGE = 200
MAX_LIST_PAGES = 20
# File upload formats (the file connector format): TSV and CSV with tabulation; Excel, text, XML and Avro (DAT-265).
FORMATS = (("csv", (".csv", ".tsv", ".tab")), ("parquet", (".parquet",)), ("json", (".json", ".jsonl", ".ndjson")), ("xlsx", (".xlsx", ".xlsm")),
           ("text", (".txt",)), ("xml", (".xml",)), ("avro", (".avro",)))


class Outcome(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def tunnel(config, token):
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(15)
    sock.connect(SOCKET)
    authority = config['connectHost'] + ':' + str(config['port'])
    sock.sendall(('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\nProxy-Authorization: Bearer ' + token + '\r\n\r\n').encode('ascii'))
    header = bytearray()
    while not header.endswith(b'\r\n\r\n'):
        part = sock.recv(1)
        if not part or len(header) >= 4096:
            raise Outcome('endpoint_unreachable')
        header.extend(part)
    if not header.startswith(b'HTTP/1.1 200 '):
        sock.close()
        raise Outcome('endpoint_unreachable')
    return sock


def quote(value, safe='-_.~'):
    return urllib.parse.quote(value, safe=safe)


def sign(config, secret, path, query, now, method='GET', payload=b''):
    """AWS Signature Signature V4 (GET, PUT or DELETE; the body summary will be signed)."""
    host = config['connectHost'] + ('' if config['port'] == (443 if config['tls'] else 80) else ':' + str(config['port']))
    stamp = now.strftime('%Y%m%dT%H%M%SZ')
    day = stamp[:8]
    empty = hashlib.sha256(payload).hexdigest()
    canonical_query = '&'.join(quote(k) + '=' + quote(v) for k, v in sorted(query.items()))
    headers = {'host': host, 'x-amz-content-sha256': empty, 'x-amz-date': stamp}
    names = ';'.join(sorted(headers))
    canonical = method + '\n' + path + '\n' + canonical_query + '\n' + ''.join(k + ':' + headers[k] + '\n' for k in sorted(headers)) + '\n' + names + '\n' + empty
    scope = day + '/' + config['region'] + '/s3/aws4_request'
    to_sign = 'AWS4-HMAC-SHA256\n' + stamp + '\n' + scope + '\n' + hashlib.sha256(canonical.encode()).hexdigest()
    key = ('AWS4' + secret).encode()
    for part in (day, config['region'], 's3', 'aws4_request'):
        key = hmac.new(key, part.encode(), hashlib.sha256).digest()
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    headers['authorization'] = 'AWS4-HMAC-SHA256 Credential=' + config['accessKeyId'] + '/' + scope + ', SignedHeaders=' + names + ', Signature=' + signature
    return headers, canonical_query


def format_of(key):
    lower = key.lower()
    for kind, suffixes in FORMATS:
        if lower.endswith(suffixes):
            return kind
    return None


def request(config, secrets, key, query, limit, head=False):
    """GET signed by the tunnel. Returns (status, body, heads). The body passes from `limit` bytes -> too_large; with `head`, le so the first `limit` bytes (Range) and never refuses by size."""
    secret = secrets[config['secretId']]
    bucket_path = '/' + config['bucket'] if config['pathStyle'] else ''
    path = bucket_path + '/' + quote(key, '/-_.~') if key else (bucket_path or '') + '/'
    headers, canonical_query = sign(config, secret, path, query, datetime.datetime.now(datetime.timezone.utc))
    try:
        sock = tunnel(config, secrets['__database_egress'])
    except OSError:
        raise Outcome('endpoint_unreachable') from None
    try:
        if config['tls']:
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=config['connectHost'])
        conn = http.client.HTTPConnection(config['connectHost'], config['port'], timeout=15)
        conn.sock = sock
        if head:
            headers['range'] = 'bytes=0-' + str(limit - 1)
        conn.request('GET', path + ('?' + canonical_query if canonical_query else ''), headers=headers)
        response = conn.getresponse()
        info = {'etag': (response.getheader('ETag') or '').strip('"'), 'lastModified': response.getheader('Last-Modified') or ''}
        if head:
            body = response.read(limit)
            total = (response.getheader('Content-Range') or '').split('/')[-1]
            declared = response.getheader('Content-Length')
            info['truncated'] = (total.isdigit() and int(total) > len(body)) or (response.status == 200 and declared is not None and declared.isdigit() and int(declared) > len(body))
            return response.status, body, info
        declared = response.getheader('Content-Length')
        if response.status == 200 and declared is not None and int(declared) > limit:
            raise Outcome('too_large')
        body = response.read(limit + 1)
        if len(body) > limit:
            raise Outcome('too_large')
        return response.status, body, info
    except ssl.SSLError:
        raise Outcome('tls_failed') from None
    except (OSError, http.client.HTTPException):
        raise Outcome('endpoint_unreachable') from None
    finally:
        try:
            sock.close()
        except Exception:
            pass


def send(config, secrets, method, key, payload=b''):
    """CAT-26: PUT or DELETE signed by the tunnel, for the files of an external volume. Returns (status, body start)."""
    secret = secrets[config['secretId']]
    bucket_path = '/' + config['bucket'] if config['pathStyle'] else ''
    path = bucket_path + '/' + quote(key, '/-_.~')
    headers, _ = sign(config, secret, path, {}, datetime.datetime.now(datetime.timezone.utc), method, payload)
    headers['content-length'] = str(len(payload))
    try:
        sock = tunnel(config, secrets['__database_egress'])
    except OSError:
        raise Outcome('endpoint_unreachable') from None
    try:
        if config['tls']:
            sock = ssl.create_default_context().wrap_socket(sock, server_hostname=config['connectHost'])
        conn = http.client.HTTPConnection(config['connectHost'], config['port'], timeout=15)
        conn.sock = sock
        conn.request(method, path, body=payload if payload else None, headers=headers)
        response = conn.getresponse()
        return response.status, response.read(65536)
    except ssl.SSLError:
        raise Outcome('tls_failed') from None
    except (OSError, http.client.HTTPException):
        raise Outcome('endpoint_unreachable') from None
    finally:
        try:
            sock.close()
        except Exception:
            pass


def read_object(config, secrets):
    """CAT-26: the entire volume file (any format), up to `maxBytes`."""
    key = config['key']
    status, body, _info = request(config, secrets, key, {}, config['maxBytes'])
    if status != 200:
        raise Outcome(failure(status, body))
    return {'key': key, 'size': len(body), 'sha256': hashlib.sha256(body).hexdigest()}, base64.b64encode(body).decode('ascii')


def put_object(config, secrets, parameters):
    """CAT-26: Saves the uploaded file (in base64 parts on parameters), checking size and SHA-256 before leaving."""
    text = ''.join(parameters['content' + str(n)] for n in range(int(config['parts'])))
    body = base64.b64decode(text.encode('ascii'), validate=True)
    if len(body) != int(config['size']) or hashlib.sha256(body).hexdigest() != config['sha256']:
        raise Outcome('bad_response')
    status, answer = send(config, secrets, 'PUT', config['key'], body)
    if status != 200:
        raise Outcome(failure(status, answer))
    return {'key': config['key'], 'size': len(body), 'sha256': config['sha256']}


def remove_object(config, secrets):
    """CAT-26: Deletes the file from the volume; file that does not exist answers not_found (S3 would answer 204 anyway)."""
    key = config['key']
    status, body, _info = request(config, secrets, key, {}, 1, True)
    if status not in (200, 206, 416):
        raise Outcome(failure(status, body))
    status, answer = send(config, secrets, 'DELETE', key)
    if status not in (200, 204):
        raise Outcome(failure(status, answer))
    return {'key': key}


def make_directory(config, secrets):
    """R4D (CAT-26): Create directory, as in Databricks: save the folder (the bookmark, empty object finished in /). Folder that already
    exists responds ok (dempotent, like Databricks's directory PUT); file with the same name answers already_exists."""
    key = config['key']
    if not key.endswith('/'):
        raise Outcome('bad_response')
    status, body, _info = request(config, secrets, key[:-1], {}, 1, True)
    if status in (200, 206, 416):
        raise Outcome('already_exists')
    if status != 404 or 'NoSuchBucket' in body[:2048].decode('utf-8', 'replace'):
        raise Outcome(failure(status, body))
    status, answer = send(config, secrets, 'PUT', key)
    if status != 200:
        raise Outcome(failure(status, answer))
    return {'key': key}


def remove_directory(config, secrets):
    """R4D (CAT-26): Delete folder, as in Databricks: only empty folder. Any file or subfolder within it responds not_empty; folder that
    does not exist (neither bookmark nor content) answers not_found."""
    key = config['key']
    if not key.endswith('/'):
        raise Outcome('bad_response')
    status, body, _ = request(config, secrets, '', {'list-type': '2', 'prefix': key, 'max-keys': '2'}, MAX_XML)
    if status != 200:
        raise Outcome(failure(status, body))
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        raise Outcome('bad_response') from None
    keys = [c.text or '' for node in root if tag(node) == 'Contents' for c in node if tag(c) == 'Key']
    if any(k != key for k in keys):
        raise Outcome('not_empty')
    if key not in keys:
        raise Outcome('not_found')
    status, answer = send(config, secrets, 'DELETE', key)
    if status not in (200, 204):
        raise Outcome(failure(status, answer))
    return {'key': key}


def failure(status, body):
    text = body[:2048].decode('utf-8', 'replace')
    if status in (401, 403):
        return 'access_denied'
    if status == 404 and 'NoSuchBucket' in text:
        return 'bucket_not_found'
    if status == 404:
        return 'not_found'
    return 'bad_response'


def tag(element):
    return element.tag.rsplit('}', 1)[-1]


def listing(config, secrets, prefix, token, size):
    query = {'list-type': '2', 'delimiter': '/', 'max-keys': str(size)}
    if prefix:
        query['prefix'] = prefix
    if token:
        query['continuation-token'] = token
    status, body, _ = request(config, secrets, '', query, MAX_XML)
    if status != 200:
        raise Outcome(failure(status, body))
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        raise Outcome('bad_response') from None
    folders, files, next_token, truncated = [], [], None, False
    for node in root:
        name = tag(node)
        if name == 'CommonPrefixes':
            folders.extend(c.text for c in node if tag(c) == 'Prefix' and c.text)
        elif name == 'Contents':
            item = {tag(c): (c.text or '') for c in node}
            key = item.get('Key', '')
            if key and key != prefix:
                files.append({'key': key, 'name': key[len(prefix):] if key.startswith(prefix) else key, 'size': int(item.get('Size') or 0), 'lastModified': item.get('LastModified') or None, 'etag': (item.get('ETag') or '').strip('"') or None})
        elif name == 'NextContinuationToken':
            next_token = node.text
        elif name == 'IsTruncated':
            truncated = (node.text or '').lower() == 'true'
    return {'prefix': prefix, 'folders': folders[:PAGE], 'files': files[:PAGE], 'nextToken': next_token if truncated else None}


def fetch(config, secrets):
    key = config['key']
    kind = format_of(key)
    if kind is None:
        raise Outcome('unsupported_format')
    head = bool(config.get('head'))
    status, body, info = request(config, secrets, key, {}, config['maxBytes'], head)
    if status not in ((200, 206) if head else (200,)):
        raise Outcome(failure(status, body))
    if not body:
        raise Outcome('bad_response')
    result = {'key': key, 'size': len(body), 'sha256': hashlib.sha256(body).hexdigest(), 'format': kind}
    if head:
        result['truncated'] = bool(info.get('truncated'))
    return result, base64.b64encode(body).decode('ascii')


def pull(config, secrets):
    """DAT-147: an entire object (to the limit configured) with ETag and date, for the server to store in the staging without going through the browser."""
    key = config['key']
    kind = format_of(key)
    if kind is None:
        raise Outcome('unsupported_format')
    status, body, info = request(config, secrets, key, {}, config['maxBytes'])
    if status != 200:
        raise Outcome(failure(status, body))
    if not body:
        raise Outcome('bad_response')
    return {'key': key, 'size': len(body), 'sha256': hashlib.sha256(body).hexdigest(), 'format': kind, 'etag': info.get('etag') or None, 'lastModified': info.get('lastModified') or None}, base64.b64encode(body).decode('ascii')


def enumerate_keys(config, secrets):
    """DAT-147: All objects of a prefix (no folders), of known format, to `maxFiles`. More than that = incomplete list."""
    prefix = config.get('prefix') or ''
    limit = int(config['maxFiles'])
    files, token, ignored = [], None, 0
    for _ in range(MAX_LIST_PAGES):
        query = {'list-type': '2', 'max-keys': '1000'}
        if prefix:
            query['prefix'] = prefix
        if token:
            query['continuation-token'] = token
        status, body, _info = request(config, secrets, '', query, MAX_XML)
        if status != 200:
            raise Outcome(failure(status, body))
        try:
            root = ET.fromstring(body)
        except ET.ParseError:
            raise Outcome('bad_response') from None
        token, truncated = None, False
        for node in root:
            name = tag(node)
            if name == 'Contents':
                item = {tag(c): (c.text or '') for c in node}
                key = item.get('Key', '')
                if not key or key.endswith('/'):
                    continue
                if format_of(key) is None:
                    ignored += 1
                    continue
                files.append({'key': key, 'size': int(item.get('Size') or 0), 'etag': (item.get('ETag') or '').strip('"') or None, 'lastModified': item.get('LastModified') or None})
            elif name == 'NextContinuationToken':
                token = node.text
            elif name == 'IsTruncated':
                truncated = (node.text or '').lower() == 'true'
        if len(files) > limit:
            return {'prefix': prefix, 'files': files[:limit], 'ignored': ignored, 'complete': False}
        if not truncated or not token:
            return {'prefix': prefix, 'files': files, 'ignored': ignored, 'complete': True}
    return {'prefix': prefix, 'files': files, 'ignored': ignored, 'complete': False}


def main(parameters, secrets):
    # Fixed result by code: no text from the server, credential or traceback exits the sandbox.
    try:
        config = json.loads(parameters['config'])
        operation = config['operation']
        if operation == 'test':
            listing(config, secrets, '', None, 1)
            return {'outcome': 'ok'}
        if operation == 'list':
            return {'outcome': 'ok', 'listing': listing(config, secrets, config.get('prefix') or '', config.get('token'), PAGE)}
        if operation == 'fetch':
            info, content = fetch(config, secrets)
            return {'outcome': 'ok', 'fetched': info, 'content': content}
        if operation == 'pull':
            info, content = pull(config, secrets)
            return {'outcome': 'ok', 'pulled': info, 'content': content}
        if operation == 'enumerate':
            return {'outcome': 'ok', 'enumerated': enumerate_keys(config, secrets)}
        if operation == 'object':
            info, content = read_object(config, secrets)
            return {'outcome': 'ok', 'object': info, 'content': content}
        if operation == 'put':
            return {'outcome': 'ok', 'stored': put_object(config, secrets, parameters)}
        if operation == 'remove':
            return {'outcome': 'ok', 'removed': remove_object(config, secrets)}
        if operation == 'mkdir':
            return {'outcome': 'ok', 'created': make_directory(config, secrets)}
        if operation == 'rmdir':
            return {'outcome': 'ok', 'removed': remove_directory(config, secrets)}
        raise Outcome('bad_response')
    except Outcome as error:
        return {'outcome': error.code}
    except Exception:
        return {'outcome': 'bad_response'}
