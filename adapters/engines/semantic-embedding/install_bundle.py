"""Materialize the fixed CPU embedding bundle at build time; no runtime downloads."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import stat
import tempfile
import urllib.request
import zipfile


def sha256(path):
    value = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def artifact(item, filename, cache, target):
    source = cache / filename if cache else None
    if source and source.is_file():
        shutil.copyfile(source, target)
    else:
        if not item['url'].startswith('https://'):
            raise ValueError('HTTPS artifact required')
        request = urllib.request.Request(item['url'], headers={'User-Agent': 'datacube-semantic-build/1'})
        with urllib.request.urlopen(request, timeout=60) as incoming, target.open('xb') as outgoing:
            if not incoming.geturl().startswith('https://'):
                raise ValueError('HTTPS redirect required')
            size = 0
            while True:
                block = incoming.read(1024 * 1024)
                if not block:
                    break
                size += len(block)
                if size > 128 * 1024 * 1024:
                    raise ValueError('Artifact limit')
                outgoing.write(block)
    if sha256(target) != item['sha256'] or item.get('size', target.stat().st_size) != target.stat().st_size:
        raise ValueError('Locked artifact mismatch')


def tree_digest(root):
    h = hashlib.sha256()
    files = []
    for entry in root.rglob('*'):
        if entry.is_symlink():
            raise ValueError('Symlink in bundle')
        if entry.is_file():
            files.append(entry.relative_to(root).as_posix())
        elif not entry.is_dir():
            raise ValueError('Non-regular bundle entry')
    for name in sorted(files, key=lambda s: s.encode()):
        h.update(name.encode() + b'\0' + sha256(root / name).encode() + b'\n')
    return 'sha256:' + h.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--wheels', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--cache', type=Path)
    parser.add_argument('--expect')
    args = parser.parse_args()
    if args.output.exists():
        raise ValueError('Preserve existing output')
    args.output.mkdir(parents=True)
    lock = json.loads(args.model.read_text())
    wheels = json.loads(args.wheels.read_text())
    (args.output / 'model').mkdir()
    (args.output / 'python').mkdir()
    for name, item in lock['files'].items():
        if name not in ['model.onnx', 'tokenizer.json']:
            raise ValueError('Unexpected model file')
        artifact(item, name, args.cache / 'model' if args.cache else None, args.output / 'model' / name)
    with tempfile.TemporaryDirectory(prefix='semantic-build-') as directory:
        for item in wheels:
            filename = item['filename']
            if '/' in filename or '\\' in filename or not filename.endswith('.whl'):
                raise ValueError('Unexpected wheel filename')
            archive = Path(directory) / filename
            artifact(item, filename, args.cache / 'wheels' if args.cache else None, archive)
            with zipfile.ZipFile(archive) as wheel:
                for entry in wheel.infolist():
                    name = PurePosixPath(entry.filename)
                    if name.is_absolute() or '..' in name.parts or '\\' in entry.filename:
                        raise ValueError('Unsafe wheel path')
                    mode = entry.external_attr >> 16
                    if stat.S_ISLNK(mode):
                        raise ValueError('Wheel symlink refused')
                    target = args.output / 'python' / name
                    if entry.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                    else:
                        if target.exists():
                            raise ValueError('Duplicate wheel file')
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with wheel.open(entry) as incoming, target.open('xb') as outgoing:
                            shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
    shutil.copyfile(args.model, args.output / 'model-lock.json')
    shutil.copyfile(args.model.parent / 'LICENSE-model.txt', args.output / 'LICENSE-model.txt')
    result = tree_digest(args.output)
    if args.expect and args.expect != result:
        raise ValueError('Bundle tree mismatch')
    print(result)


if __name__ == '__main__':
    main()
