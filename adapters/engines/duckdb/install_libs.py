"""Install the DuckDB wheel of the lock into a folder, to be mounted only LEITURA in the `duckdb` motor sandbox (DAT-39, ADR-22). Docker

    run --rm -v <repo>/adapters/engines/duckdb:/duckdb:ro -v <destination>:/out python@sha256:<digest do adaptive> \
        python -I /duckdb/install_libs.py /duckdb/requirements.lock /out --expect sha256:<treeDigest do adapter.json> 1. `pip

download --require-hashes --only-binary=:all: --no-deps` looks for the wheel and only accepts it if SHA-256 is the lock (without hash in lock, pip refuses). 2.
The wheel is extracted here, with the default library (zipfile): names with `..`, absolute path, symbolic link and repeated input are refused; files come out 0644 and folders
   0755, for the Sandbox user 10001 read and nothing else. Nothing of the generated pip (INSTALLER, RECORD) enters: the folder only has what the wheel has.
3. `treeDigest` (SHA-256 of `<caminho>\0<sha256 do arquivo>\n` per file, in order of path) is printed and, with --expect, checked. The dispatcher makes the same account
   (workers/dispatcher/src/profiles.ts) when going up and only offers the engine if the folder matches adapter.json.
"""
import argparse
import hashlib
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile


def parse_lock(path):
    """Parse `name==version --hash=sha256:...` lines with one or more hashes. Ignore comments and blank lines."""
    entries = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            match = re.fullmatch(r"([A-Za-z0-9_.-]+)==([A-Za-z0-9_.!+-]+)((?: --hash=sha256:[a-f0-9]{64})+)", line)
            if not match:
                raise SystemExit("lock fora do formato: " + line)
            entries.append(line)
    if not entries:
        raise SystemExit("lock vazio")
    return entries


def tree_digest(directory):
    """SHA-256 of `<caminho>\0<sha256 do arquivo>\n` by common file, in order of path (symbolic links and other types are not accepted)."""
    lines = []
    for current, directories, files in os.walk(directory):
        directories.sort()
        for name in sorted(files):
            path = os.path.join(current, name)
            info = os.lstat(path)
            if not stat.S_ISREG(info.st_mode):
                raise SystemExit("entrada que não é arquivo comum: " + path)
            digest = hashlib.sha256()
            with open(path, "rb") as handle:
                for chunk in iter(lambda: handle.read(1 << 20), b""):
                    digest.update(chunk)
            relative = os.path.relpath(path, directory).replace(os.sep, "/")
            lines.append((relative, digest.hexdigest()))
        for name in directories:
            if os.path.islink(os.path.join(current, name)):
                raise SystemExit("link simbólico: " + os.path.join(current, name))
    lines.sort(key=lambda item: item[0].encode("utf-8"))
    total = hashlib.sha256()
    for relative, hexdigest in lines:
        total.update(relative.encode("utf-8") + b"\0" + hexdigest.encode("ascii") + b"\n")
    return "sha256:" + total.hexdigest()


def extract(wheel, destination):
    seen = set()
    with zipfile.ZipFile(wheel) as archive:
        for entry in archive.infolist():
            name = entry.filename
            if name.startswith("/") or "\\" in name or any(part in ("", "..") for part in name.rstrip("/").split("/")):
                raise SystemExit("nome inseguro na roda: " + name)
            if stat.S_ISLNK(entry.external_attr >> 16):
                raise SystemExit("link simbólico na roda: " + name)
            target = os.path.join(destination, *name.split("/"))
            if entry.is_dir():
                os.makedirs(target, mode=0o755, exist_ok=True)
                continue
            if name in seen:
                raise SystemExit("entrada repetida na roda: " + name)
            seen.add(name)
            os.makedirs(os.path.dirname(target), mode=0o755, exist_ok=True)
            with archive.open(entry) as source, open(target, "wb") as sink:
                shutil.copyfileobj(source, sink)
            os.chmod(target, 0o644)
    for current, directories, _ in os.walk(destination):
        os.chmod(current, 0o755)


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("lock")
    parser.add_argument("destination")
    parser.add_argument("--expect")
    args = parser.parse_args(argv)
    entries = parse_lock(args.lock)
    if os.path.exists(args.destination) and os.listdir(args.destination):
        raise SystemExit("o destino precisa estar vazio: " + args.destination)
    with tempfile.TemporaryDirectory() as scratch:
        pinned = os.path.join(scratch, "lock.txt")
        with open(pinned, "w", encoding="utf-8") as handle:
            handle.write("\n".join(entries) + "\n")
        wheels = os.path.join(scratch, "wheels")
        subprocess.run([sys.executable, "-m", "pip", "download", "--no-deps", "--only-binary=:all:", "--require-hashes", "--no-cache-dir", "--disable-pip-version-check", "-r", pinned, "-d", wheels], check=True)
        os.makedirs(args.destination, mode=0o755, exist_ok=True)
        for wheel in sorted(os.listdir(wheels)):
            extract(os.path.join(wheels, wheel), args.destination)
    digest = tree_digest(args.destination)
    print(digest)
    if args.expect and digest != args.expect:
        print("treeDigest diferente do esperado (" + args.expect + ")", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
