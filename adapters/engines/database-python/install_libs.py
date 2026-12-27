"""Extracts wheels fixed for CPython 3.12/Linux amd64 and checks hashes; does not execute setup/pip."""
import hashlib
import json
import pathlib
import urllib.request
import zipfile
import io
import sys
ROOT = pathlib.Path(__file__).resolve().parent
TARGET = pathlib.Path(sys.argv[1]) if len(sys.argv) == 2 else ROOT / 'libs'
if TARGET.exists() and any(TARGET.iterdir()):
    raise ValueError('target must be empty; never mix runtime versions')
for wheel in json.loads((ROOT / 'wheels.json').read_text(encoding='utf-8-sig')):
    data = urllib.request.urlopen(wheel['url'], timeout=30).read()
    if hashlib.sha256(data).hexdigest() != wheel['sha256']:
        raise ValueError('wheel digest mismatch')
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for item in z.infolist():
            if item.filename.startswith('/') or '..' in pathlib.PurePosixPath(item.filename).parts:
                raise ValueError('unsafe wheel path')
        z.extractall(TARGET)
print('Runtime libraries extracted with hashes checked. Dispatcher also checks treeDigest.')
