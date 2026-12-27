"""Install exactly the native packages recorded by the verified collector."""
import json
import re
import subprocess
import sys

with open(sys.argv[1], encoding='utf-8') as f:
    packages = json.load(f)['packages']
if not isinstance(packages, dict) or not packages:
    raise SystemExit('native package lock is empty')
args = []
for name, version in sorted(packages.items()):
    if not re.fullmatch(r'[a-z0-9][a-z0-9+.-]*(?::amd64)?', name) or not re.fullmatch(r'[A-Za-z0-9.+:~_-]+', version):
        raise SystemExit('invalid native package lock')
    args.append(name + '=' + version)
subprocess.run(['apt-get', 'install', '-y', '--no-install-recommends', *args], check=True)
