"""Build-time materialization of the fixed, offline media runtime. No network in jobs."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import urllib.request
import zipfile

MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/fb5ed9369c26eaf08392504d8446da431e0fffb9/ggml-tiny-q5_1.bin'
MODEL_SHA256 = '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7'
WHISPER_SHA256 = '8362d9b1883d954445fac43d767571c64c2436441ce306e63ee73273cf731a89'
HEX = re.compile(r'^[a-f0-9]{64}$')


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def download(url, destination, expected):
    if not url.startswith('https://') or not HEX.fullmatch(expected):
        raise ValueError('invalid locked artifact')
    request = urllib.request.Request(url, headers={'User-Agent': 'datacube-media-build/1'})
    with urllib.request.urlopen(request, timeout=60) as inp, open(destination, 'xb') as out:
        if not inp.geturl().startswith('https://'):
            raise ValueError('non-HTTPS redirect')
        size = 0
        while True:
            data = inp.read(1024 * 1024)
            if not data:
                break
            size += len(data)
            if size > 128 * 1024 * 1024:
                raise ValueError('artifact too large')
            out.write(data)
    if sha256(destination) != expected:
        raise ValueError('artifact hash mismatch')


def extract_wheel(wheel, destination, seen):
    with zipfile.ZipFile(wheel) as archive:
        for item in archive.infolist():
            name = item.filename
            parts = name.rstrip('/').split('/')
            if name.startswith('/') or '\\' in name or any(part in ('', '.', '..') for part in parts):
                raise ValueError('unsafe wheel entry')
            mode = item.external_attr >> 16
            if stat.S_ISLNK(mode):
                raise ValueError('wheel symlink')
            if item.is_dir():
                (destination / name).mkdir(parents=True, exist_ok=True)
                continue
            if name in seen:
                raise ValueError('duplicate wheel entry')
            seen.add(name)
            target = destination.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as source, target.open('xb') as sink:
                shutil.copyfileobj(source, sink)
            target.chmod(0o644)


def safe_destination(root, relative):
    path = Path(relative)
    if path.is_absolute() or not path.parts or any(p in ('', '.', '..') for p in path.parts):
        raise ValueError('invalid native destination')
    return root.joinpath(*path.parts)


def tree_digest(root):
    files = []
    for current, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            if (Path(current) / name).is_symlink():
                raise ValueError('bundle symlink')
        for name in names:
            path = Path(current) / name
            if not path.is_file():
                raise ValueError('non-regular bundle entry')
            relative = path.relative_to(root).as_posix()
            files.append((relative, sha256(path)))
    h = hashlib.sha256()
    for relative, file_hash in sorted(files, key=lambda entry: entry[0].encode('utf-8')):
        h.update(relative.encode('utf-8') + b'\0' + file_hash.encode('ascii') + b'\n')
    return 'sha256:' + h.hexdigest()


def install_native(lock, root):
    for name, version in lock['packages'].items():
        if not re.fullmatch(r'[a-z0-9][a-z0-9+.-]*(?::amd64)?', name):
            raise ValueError('invalid package name')
        result = subprocess.run(['dpkg-query', '-W', '-f=${Version}', name], check=True, capture_output=True, text=True)
        if result.stdout != version:
            raise ValueError('native package version mismatch')
    for item in lock['files']:
        source = Path(item['source'])
        if not source.is_absolute() or not source.is_file() or sha256(source) != item['sha256']:
            raise ValueError('native file mismatch')
        dest = safe_destination(root, item['target'])
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            raise ValueError('duplicate native destination')
        # follow source symlinks: a named-volume bundle must contain only regular files
        shutil.copyfile(source, dest)
        dest.chmod(0o755 if item['target'].startswith('bin/') else 0o644)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--wheels', required=True)
    parser.add_argument('--native', required=True)
    parser.add_argument('--whisper', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--expect')
    args = parser.parse_args()
    root = Path(args.output)
    if root.exists() and any(root.iterdir()):
        raise ValueError('output must be empty')
    root.mkdir(parents=True, exist_ok=True)
    if sha256(args.whisper) != WHISPER_SHA256:
        raise ValueError('portable whisper binary mismatch')
    with open(args.wheels, encoding='utf-8') as f:
        wheels = json.load(f)
    with open(args.native, encoding='utf-8') as f:
        native = json.load(f)
    with tempfile.TemporaryDirectory() as temp:
        seen = set()
        for wheel in wheels:
            filename = wheel['filename']
            if Path(filename).name != filename or not filename.endswith('.whl'):
                raise ValueError('invalid wheel name')
            file = Path(temp) / filename
            download(wheel['url'], file, wheel['sha256'])
            extract_wheel(file, root / 'python', seen)
        model = root / 'models' / 'tiny-q5_1.bin'
        model.parent.mkdir(parents=True, exist_ok=True)
        download(MODEL_URL, model, MODEL_SHA256)
        model.chmod(0o644)
    binary = root / 'bin' / 'whisper-cli'
    binary.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(args.whisper, binary)
    binary.chmod(0o755)
    install_native(native, root)
    for directory, _, _ in os.walk(root):
        Path(directory).chmod(0o755)
    digest = tree_digest(root)
    print('treeDigest=' + digest)
    if args.expect and digest != args.expect:
        raise ValueError('bundle treeDigest mismatch')


if __name__ == '__main__':
    main()
