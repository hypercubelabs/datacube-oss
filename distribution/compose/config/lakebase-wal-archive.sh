#!/bin/bash
# archive_command of Datacube Database (DAT-248, CMP-05): guard an atomicly compressed WAL file in /wal-archive.
# Usage: lakebase-wal-archive.sh <caminho-do-arquivo> <nome-do-arquivo> (PostgreSQL passes %p and %f)
#
# Format: <name>.gz (gzip -1). It is valid for segments, .history and .backup: all small or almost empty, so a format only
# simplifies the restor. A segment closed by archive_timeout almost empty occupies 16 MiB without compression; with gzip it is in few KiB.
# A fatia 4 (restore_command) PRECISA descomprimir: gzip -dc /wal-archive/%f.gz > %p.
#
# Atomic writing: gzip for a temporary hidden name, temporary fsync, rename and fsync of the directory. The final name never appears in half.
# Existing name: DESCOMPRIMIDO content equal = success (PostgreSQL may repeat a upload); different = error, never overwrite.
#
# Visibility (sidecar has no network to consult pg_stat_archiver): the fault saves /wal-archive/.last-failure (date, TAB, reason);
# the next success erases this file and saves /wal-archive/.last-success. lakebase-archiver exposes both in status.json.
# Limit: if the problem is the volume itself without writing, neither does .last-failure record; the track is lastSuccess stopped in status.json.
set -u
src=${1:?caminho do arquivo}
name=${2:?nome do arquivo}
dir=${LAKEBASE_WAL_ARCHIVE_DIR:-/wal-archive}
dest="$dir/$name.gz"
tmp="$dir/.$name.tmp.$$"
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
note() { # File content: saves atomically; fails here never changes archive result
  local t="$dir/.note.$$"
  { printf '%s\n' "$2" > "$t" && mv -f "$t" "$dir/$1"; } 2>/dev/null || rm -f "$t" 2>/dev/null
  return 0
}
fail() { rm -f "$tmp" 2>/dev/null; printf 'lakebase-wal-archive: %s\n' "$1" >&2; note .last-failure "$(now)	$name: $1"; exit 1; }
trap 'rm -f "$tmp" 2>/dev/null' EXIT

case "$name" in */*|.*|status.json) fail "nome recusado" ;; esac
[ -r "$src" ] || fail "origem ilegível"
if [ -e "$dest" ]; then
  if gzip -dc "$dest" 2>/dev/null | cmp -s - "$src"; then
    rm -f "$dir/.last-failure" 2>/dev/null; note .last-success "$(now)"; exit 0
  fi
  fail "já existe com conteúdo diferente; não sobrescrevo"
fi
gzip -1 -n -c "$src" > "$tmp" 2>/dev/null || fail "gzip falhou (volume cheio ou sem permissão?)"
sync "$tmp" 2>/dev/null || fail "fsync do temporário falhou"
mv -T "$tmp" "$dest" 2>/dev/null || fail "rename falhou"
sync "$dir" 2>/dev/null || fail "fsync do diretório falhou"
rm -f "$dir/.last-failure" 2>/dev/null
note .last-success "$(now)"
exit 0
