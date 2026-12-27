"""OData v4: CSDL, paged reading and watermark, only by Unix gateway."""
import base64
import datetime
import decimal
import http.client
import json
import re
import socket
import ssl
import urllib.parse
import xml.etree.ElementTree as ET

SOCKET = '/run/datacube/database-egress.sock'
MAX_ROWS, MAX_BYTES, MAX_PAGES = 100000, 16 << 20, 256
EDM = '{http://docs.oasis-open.org/odata/ns/edm}'


class SourceHTTP(http.client.HTTPConnection):
    def __init__(self, config, tokens):
        super().__init__(config['host'], config['port'], timeout=15)
        self.config, self.tokens = config, iter(tokens)

    def connect(self):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(15)
        try:
            sock.connect(SOCKET)
            authority = self.host + ':' + str(self.port)
            token = next(self.tokens)
            sock.sendall(('CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\nProxy-Authorization: Bearer ' + token + '\r\n\r\n').encode('ascii'))
            header = bytearray()
            while not header.endswith(b'\r\n\r\n'):
                byte = sock.recv(1)
                if not byte or len(header) >= 4096:
                    raise ValueError('destination_denied')
                header.extend(byte)
            if not header.startswith(b'HTTP/1.1 200 '):
                raise ValueError('destination_denied')
            if self.config['tls']:
                sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
            self.sock = sock
        except BaseException:
            sock.close()
            raise


def column(prop):
    name, kind = prop.get('Name'), prop.get('Type')
    if not name or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}', name):
        raise ValueError('column_unsupported')
    types = {'Edm.Byte':'integer', 'Edm.SByte':'integer', 'Edm.Int16':'integer', 'Edm.Int32':'integer', 'Edm.Int64':'integer', 'Edm.Decimal':'decimal', 'Edm.Boolean':'boolean', 'Edm.Date':'date', 'Edm.DateTimeOffset':'timestamp', 'Edm.String':'string', 'Edm.Guid':'string', 'Edm.Binary':'binary'}
    if kind not in types:
        raise ValueError('type_unsupported')
    result = {'name':name, 'type':types[kind], 'nullable':prop.get('Nullable', 'true') != 'false'}
    if result['type'] == 'decimal':
        precision, scale = int(prop.get('Precision', '0')), int(prop.get('Scale', '0'))
        if not 1 <= precision <= 18 or not 0 <= scale <= precision:
            raise ValueError('decimal_unsupported')
        result.update(precision=precision, scale=scale)
    if result['type'] == 'timestamp':
        if int(prop.get('Precision', '0')) > 6:
            raise ValueError('timestamp_precision_unsupported')
        result['timezone'] = 'UTC'
    return result


def metadata(raw):
    # XML is hostile input: without DTD/entidades, including documents encoded in UTF-16.
    text = raw.decode('utf-8-sig')
    if re.search(r'<!\s*(DOCTYPE|ENTITY)', text, re.I):
        raise ValueError('metadata_unsupported')
    root = ET.fromstring(text)
    types, aliases, schemas = {}, {}, root.findall('.//' + EDM + 'Schema')
    for schema in schemas:
        namespace = schema.get('Namespace')
        if not namespace:
            raise ValueError('metadata_invalid')
        if schema.get('Alias'):
            aliases[schema.get('Alias')] = namespace
        for entity in schema.findall(EDM + 'EntityType'):
            if entity.get('BaseType'):
                raise ValueError('inheritance_unsupported')
            cols = [column(prop) for prop in entity.findall(EDM + 'Property')]
            if not 1 <= len(cols) <= 200 or len({c['name'] for c in cols}) != len(cols):
                raise ValueError('columns_limit')
            types[namespace + '.' + entity.get('Name', '')] = cols
    result = []
    for schema in schemas:
        for container in schema.findall(EDM + 'EntityContainer'):
            for entity in container.findall(EDM + 'EntitySet'):
                kind = entity.get('EntityType', '')
                prefix, _, suffix = kind.rpartition('.')
                kind = aliases.get(prefix, prefix) + '.' + suffix
                name = entity.get('Name', '')
                if kind not in types or not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,127}', name):
                    raise ValueError('entity_unsupported')
                result.append({'schema':schema.get('Namespace'), 'name':name, 'columns':types[kind]})
    if not result or len(result) > 1000 or len({(t['schema'],t['name']) for t in result}) != len(result):
        raise ValueError('tables_limit')
    return result


def convert(value, col):
    if value is None:
        if not col['nullable']:
            raise ValueError('null_unsupported')
        return None
    kind = col['type']
    if kind == 'integer':
        if isinstance(value, bool) or not re.fullmatch(r'-?[0-9]+', str(value)):
            raise ValueError('integer_unsupported')
        return int(value)
    if kind == 'decimal':
        return decimal.Decimal(str(value))
    if kind == 'boolean':
        if not isinstance(value, bool):
            raise ValueError('boolean_unsupported')
        return value
    if kind == 'timestamp':
        if not isinstance(value, str) or re.search(r'\.[0-9]{7}', value):
            raise ValueError('timestamp_precision_unsupported')
        parsed = datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('timezone_required')
        return parsed.astimezone(datetime.timezone.utc)
    if kind == 'date':
        return datetime.date.fromisoformat(value)
    if kind == 'binary':
        if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9+/_-]*={0,2}', value):
            raise ValueError('binary_unsupported')
        return base64.b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)
    if not isinstance(value, str):
        raise ValueError('string_unsupported')
    return value


def main(parameters, secrets):
    client = None
    try:
        config = json.loads(parameters['config'])
        client = SourceHTTP(config, json.loads(secrets['__odata_egress']))
        endpoint = ('https' if config['tls'] else 'http') + '://' + config['host'] + ':' + str(config['port'])
        base = endpoint + config['path'].rstrip('/') + '/'
        auth = base64.b64encode((config['username'] + ':' + secrets[config['passwordId']]).encode('utf-8')).decode('ascii')
        total = 0
        def request(url, accept):
            nonlocal total
            url = urllib.parse.urljoin(base, url)
            parsed, original = urllib.parse.urlsplit(url), urllib.parse.urlsplit(base)
            decoded = urllib.parse.unquote(parsed.path)
            if (parsed.scheme, parsed.hostname, parsed.port or (443 if parsed.scheme == 'https' else 80)) != (original.scheme, original.hostname, original.port) or parsed.username or parsed.password or parsed.fragment or not decoded.startswith(urllib.parse.unquote(original.path)) or any(part in ('.','..') for part in decoded.split('/')):
                raise ValueError('destination_denied')
            client.request('GET', urllib.parse.urlunsplit(('', '', parsed.path, parsed.query, '')), headers={'Accept':accept, 'Accept-Encoding':'identity', 'OData-Version':'4.0', 'OData-MaxVersion':'4.0', 'Authorization':'Basic ' + auth})
            response = client.getresponse()
            raw = response.read(MAX_BYTES - total + 1)
            total += len(raw)
            if response.status != 200 or total > MAX_BYTES or response.getheader('Content-Encoding','identity') != 'identity' or response.getheader('OData-Version', '4.0').split('.')[0] != '4':
                raise ValueError('source_refused')
            return raw
        tables = metadata(request('$metadata', 'application/xml'))
        if config['operation'] == 'test':
            return {'tables':tables}
        table = next((t for t in tables if t['schema'] == config['sourceSchema'] and t['name'] == config['sourceTable']), None)
        if not table or table['columns'] != config['columns']:
            raise ValueError('schema_changed')
        cols, watermark = table['columns'], config.get('watermarkColumn')
        control = next((c for c in cols if c['name'] == watermark), None)
        query = {'$select':','.join(c['name'] for c in cols)}
        previous = config.get('watermark')
        if config['mode'] == 'incremental':
            if not control or control['nullable'] or control['type'] not in ('integer','decimal','timestamp'):
                raise ValueError('watermark_unsupported')
            query['$orderby'] = watermark
            if previous is not None:
                value = convert(previous['value'], control)
                query['$filter'] = watermark + ' gt ' + (value.isoformat().replace('+00:00','Z') if control['type'] == 'timestamp' else str(value))
        url = urllib.parse.quote(table['name'], safe='') + '?' + urllib.parse.urlencode(query, quote_via=urllib.parse.quote)
        seen, rows = set(), []
        for _ in range(MAX_PAGES):
            resolved = urllib.parse.urljoin(base, url)
            page_url = urllib.parse.urlsplit(resolved)
            # Equivalent escapes and parameter order do not make a page already read on new page.
            marker = (page_url.scheme,page_url.hostname,page_url.port or (443 if page_url.scheme == 'https' else 80),urllib.parse.unquote(page_url.path),tuple(sorted(urllib.parse.parse_qsl(page_url.query.replace('+','%2B'),keep_blank_values=True))))
            if marker in seen:
                raise ValueError('pagination_loop')
            seen.add(marker)
            page = json.loads(request(url, 'application/json;IEEE754Compatible=true'), parse_float=decimal.Decimal)
            if not isinstance(page, dict) or not isinstance(page.get('value'), list):
                raise ValueError('page_invalid')
            for item in page['value']:
                if not isinstance(item, dict) or any(c['name'] not in item for c in cols):
                    raise ValueError('row_invalid')
                rows.append([convert(item[c['name']],c) for c in cols])
                if len(rows) > MAX_ROWS:
                    raise ValueError('rows_limit')
            url = page.get('@odata.nextLink')
            if not url:
                break
            if not isinstance(url, str):
                raise ValueError('page_invalid')
            url = urllib.parse.urljoin(resolved, url)
        else:
            raise ValueError('pages_limit')
        highest = previous
        if control and rows:
            pos = next(i for i,c in enumerate(cols) if c['name'] == watermark)
            value = max(row[pos] for row in rows)
            highest = {'type':control['type'], 'value':value.isoformat().replace('+00:00','Z') if control['type'] == 'timestamp' else str(value)}
            if control['type'] == 'timestamp':
                highest['timezone'] = 'UTC'
        write_parquet(config['dataset'], cols, rows)
        return {'rows':len(rows), 'watermark':highest}
    except Exception:
        raise ValueError('odata_operation_failed') from None
    finally:
        if client is not None:
            client.close()
