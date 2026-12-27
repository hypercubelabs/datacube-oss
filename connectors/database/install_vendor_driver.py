"""Install the official Teradata driver (teratasql) in the administrator driver folder (DAT-248, CON-03). The

teradatasql license does NOT allow redistributing ("You will not ... embed, sublicense ... or distribute the Software ... without Teradata's prior
written consent", clause 2(c): the wheel does not go in the image of runtime. The administrator is the installer, who accepts Teradata's license:

    python -I connectors/database/install_vendor_driver.py --accept-teradata-license --wheel ./teradatasql-20.0.0.75-py3-none-any.whl /srv/datacube/vendor-drivers python
    -I connectors/database/install_vendor_driver.py --accept-teradata-license --download /srv/datacube/vendor-drivers (downgrade the fixed version of PyPI) The

SHA-256 of the wheel needs to be one of the fixed ones in vendor-drivers.json; only the files listed there (Linux x86_64) are extracted, each checked
by the fixed SHA-256. No setup.py, pip or wheel execution. The folder is the same as the server and the dispatcher read (DATACUBE_DATABASE_VENDOR_DRIVERS).
"""
import argparse
import hashlib
import json
import os
import pathlib
import sys
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent
MARKER = 'teradatasql.installed.json'


def load_pins():
    return json.loads((ROOT / 'vendor-drivers.json').read_text(encoding='utf-8'))['teradata']


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def install(wheel_path, target, pins=None):
    pins = pins or load_pins()
    found = sha256_file(wheel_path)
    pinned = next((w for w in pins['wheels'] if w['sha256'] == found), None)
    if pinned is None:
        raise ValueError('roda recusada: o SHA-256 %s não está na lista fixada (versões aceitas: %s)' % (found, ', '.join(w['version'] for w in pins['wheels'])))
    target = pathlib.Path(target)
    target.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(wheel_path) as archive:
        names = set(archive.namelist())
        staged = []
        for entry in pinned['files']:
            to = pathlib.PurePosixPath(entry['to'])
            if to.is_absolute() or '..' in to.parts or entry['from'] not in names:
                raise ValueError('roda sem o arquivo esperado: ' + entry['from'])
            data = archive.read(entry['from'])
            if hashlib.sha256(data).hexdigest() != entry['sha256']:
                raise ValueError('arquivo da roda diverge do SHA-256 fixado: ' + entry['from'])
            staged.append((target / to, data))
    for destination, data in staged:
        destination.parent.mkdir(parents=True, exist_ok=True)
        partial = destination.with_name(destination.name + '.partial')
        partial.write_bytes(data)
        os.replace(partial, destination)
    marker = target / (MARKER + '.partial')
    marker.write_text(json.dumps({'driver': 'teradata', 'version': pinned['version'], 'wheelSha256': pinned['sha256']}, sort_keys=True) + '\n', encoding='utf-8')
    os.replace(marker, target / MARKER)
    return pinned['version']


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('target', help='pasta de drivers do administrador (DATACUBE_DATABASE_VENDOR_DRIVERS)')
    parser.add_argument('--wheel', help='roda oficial já baixada (teradatasql-*.whl)')
    parser.add_argument('--download', action='store_true', help='baixa a versão fixada do PyPI e confere o SHA-256')
    parser.add_argument('--accept-teradata-license', action='store_true', help='confirma que você leu e aceita a Teradata License Agreement do teradatasql')
    args = parser.parse_args(argv)
    if not args.accept_teradata_license:
        print('Teradatasql has a license that owns Teradata, which does not allow redistribution. Read the license and repeat with --accept-teradata-license.', file=sys.stderr)
        return 2
    if bool(args.wheel) == bool(args.download):
        print('Report --wheel <file> or --download.', file=sys.stderr)
        return 2
    wheel = args.wheel
    if args.download:
        pinned = load_pins()['wheels'][-1]
        wheel = str(pathlib.Path(args.target) / (pinned['file'] + '.download'))
        pathlib.Path(args.target).mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(pinned['url'], timeout=120) as response, open(wheel, 'wb') as out:
            for block in iter(lambda: response.read(1 << 20), b''):
                out.write(block)
    try:
        version = install(wheel, args.target)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    finally:
        if args.download and os.path.exists(wheel):
            os.remove(wheel)
    print('teradatasql %s instalado em %s; SHA-256 de cada arquivo conferido.' % (version, args.target))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
