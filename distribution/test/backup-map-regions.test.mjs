import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { read } from './lib/load.mjs';

test('region backups preserve bytes and reject hash mismatches and occupied destinations without losing legacy data', () => {
  const source = read('compose/config/backup-tool.sh');
  const helpers = ['tar_volume', 'safe_archive', 'extract_empty', 'cmd_verify', 'restore_map_regions'].map(name => {
    const body = source.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'))?.[0];
    assert.ok(body, name);
    return body.replaceAll('/volumes/', '${root}/volumes/').replaceAll('/backup', '${root}/backup').replaceAll('/keys-in/', '${root}/keys-in/');
  }).join('\n');
  const run = spawnSync('bash', ['-s'], { encoding: 'utf8', input: `set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
say() { printf '%s\\n' "$*"; }
die() { printf '%s\\n' "$1" >&2; exit 6; }
${helpers}
mkdir -p "$root/backup" "$root/volumes/map_regions/tenant/workspace"
out=$root/backup
printf 'PMTiles\\000\\001conteudo preservado\\377' > "$root/volumes/map_regions/tenant/workspace/region.pmtiles"
cp "$root/volumes/map_regions/tenant/workspace/region.pmtiles" "$root/original"
tar_volume map_regions map-regions.tar
hash=$(sha256sum "$out/map-regions.tar" | cut -d' ' -f1)
printf '{"components":[{"id":"map-regions","kind":"volume-tar","file":"map-regions.tar","sha256":"%s"}]}' "$hash" > "$out/manifest.json"
(cd "$out" && sha256sum map-regions.tar manifest.json > SHA256SUMS)
cmd_verify
mv "$root/volumes/map_regions" "$root/origin"
mkdir "$root/volumes/map_regions"
restore_map_regions
cmp "$root/original" "$root/volumes/map_regions/tenant/workspace/region.pmtiles"
if (restore_map_regions); then die 'aceitou destino ocupado'; fi
printf 'adulterado' >> "$out/map-regions.tar"
if (cmd_verify); then die 'aceitou arquivo adulterado'; fi
rm "$out/map-regions.tar"
query() { case "$2" in *to_regclass*) echo t;; *) echo "$region_count";; esac; }
region_count=1
if (restore_map_regions); then die 'aceitou legado com região ativa sem arquivos'; fi
region_count=0
restore_map_regions
query() { echo f; }
restore_map_regions
` });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});
