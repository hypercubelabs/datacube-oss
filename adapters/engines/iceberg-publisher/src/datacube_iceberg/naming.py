"""Physical names and id mapping: the mirror of platform/storage/src/naming.ts. The

two implementations read the same vectors (tests/vectors/naming.json) and need to agree byte to byte: the Publisher in TypeScript
checks, when publishing, that the descriptor recorded here uses exactly these names, ids and digest.
"""
import hashlib
import json
import re

MAX_ICEBERG_SNAPSHOT_ID = 2**53 - 1
# Maximum files from an attempt (maxStagedFiles in platform/storage/src/descriptor.ts): the publisher checks each one within the deadline.
MAX_STAGED_FILES = 256

SNAPSHOT_ID_KEY = 'datacube.snapshot-id'
METADATA_DIGEST_KEY = 'datacube.metadata-digest'
RUN_ID_KEY = 'datacube.run-id'
ATTEMPT_ID_KEY = 'datacube.attempt-id'


def safe(text):
    """Lowercase letters and digits stay; every other UTF-8 byte turns '_' + 2 tiny hexadecimals (the '_' itself too)."""
    out = []
    for byte in text.encode('utf-8'):
        char = chr(byte)
        out.append(char if ('a' <= char <= 'z' or '0' <= char <= '9') else '_%02x' % byte)
    return ''.join(out)


def table_identifier(dataset):
    """Namespace and table of a dataset: `t-<tenant>-w-<workspace>` and `d-<dataset>`."""
    return {
        'namespace': ['t-%s-w-%s' % (safe(dataset['tenantId']), safe(dataset['workspaceId']))],
        'name': 'd-%s' % safe(dataset['id']),
    }


def iceberg_snapshot_id(logical_id):
    """Physical Id (Iceberg) of a logical snapshot, always below 2**53.

    Positive integer up to 2**53-1 is as good as it is; any other text turns the first 52 bits of SHA-256 from
    'datacube/iceberg-snapshot/v1/<id>' (never zero).
    """
    if re.fullmatch(r'[1-9][0-9]{0,15}', logical_id) and int(logical_id) <= MAX_ICEBERG_SNAPSHOT_ID:
        return logical_id
    digest = hashlib.sha256(('datacube/iceberg-snapshot/v1/%s' % logical_id).encode('utf-8')).digest()
    value = (int.from_bytes(digest[:6], 'big') << 4) | (digest[6] >> 4)
    return str(value or 1)


def attempt_paths(table_key, run_id, attempt_id):
    """Where an attempt records (within table location): data and metadata prefixes and the descriptor key."""
    base = table_key.rstrip('/')
    tail = 'runs/%s/%s/' % (safe(run_id), safe(attempt_id))
    return {'data': '%s/data/%s' % (base, tail), 'metadata': '%s/metadata/%s' % (base, tail), 'descriptor': '%s/metadata/%sstage.json' % (base, tail)}


def key_of_location(location, bucket):
    """`s3://bucket/a/b` -> `a/b`. Launch if the bucket is not expected."""
    match = re.fullmatch(r's3a?://([^/]+)/(.*)', location)
    if not match or match.group(1) != bucket:
        raise ValueError('location outside Datacube budget')
    return match.group(2).rstrip('/')


def canonical(value):
    """contracts-ts canonical form: ordered keys, no spaces, UTF-8 without escape."""
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def digest(value):
    return 'sha256:' + hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()
