#!/bin/bash
# Sidecar of WAL continuous archiving of Datacube Database (DAT-248, CMP-05). No network or doors; only sees /wal-archive and Unix socket.
# Every hour (or once, with the `once` argument): backs up the base when due, erases what the retention dispenses, warns if the volume
# passes from the size limit (without deleting before the window) and saves /wal-archive/status.json with count, bytes, plus antigo/mais
# new, the last cleaning, lastSuccess/lastFailure (from .last-success/.last-failure, recorded by archive_command), the list of bases,
# restorableFrom/restorableTo and lastBaseError.
# GC never deletes *.history.gz (PITR needs them to switch timeline) or .last-* and .base-* files.
#
# Backup base: every DATACUBE_LAKEBASE_PITR_BASE_DAYS (1.7, standard 7) - and right on the first climb without any base -
# pg_basebackup wheel by the Unix socket shared (lakebase_socket volume) with the datacube_pitr role (REPLICATION, no superuser).
# lakebase-pg_hba.conf only admits this role in the socket, only for replication, with the password of secret lakebase_pitr_password. Format tar+gzip, --wal-method=none (WAL is already archived), --checkpoint=fast.
# Atom output: /wal-archive/base/.tmp.<ts> turns /wal-archive/base/<AAAAMMDDTHHMMSSZ> only at the end, with backup_label, backup_manifest
# and meta.json (start, end, LSN and initial WAL segment).
#
# GC by base: the bases are inside the retention window plus the last base before the window starts; the older ones exit; the WAL segments
# with position prior to the initial segment of the oldest base maintained exit (the position ignores the timeline). Without any basis,
# it's worth the retention just for age.
set -u
dir=${LAKEBASE_WAL_ARCHIVE_DIR:-/wal-archive}
pg_uid=${LAKEBASE_WAL_ARCHIVE_UID:-999}
sock=${LAKEBASE_PG_SOCKET_DIR:-/var/run/postgresql}
pitr_role=${LAKEBASE_PITR_ROLE:-datacube_pitr}
base_on=${LAKEBASE_PITR_BASE:-on}
pitr_pw_file=${LAKEBASE_PITR_PASSWORD_FILE:-/run/secrets/lakebase_pitr_password}
# If archive_command fails, pg_basebackup hangs at the end (waits for WAL to be archived): maximum time prevents stopping the whole cycle.
base_timeout=${LAKEBASE_PITR_BASE_TIMEOUT:-1800}
# Time restoration (PITR): API saves jobs to $jobs_dir; the engine (lakebase-pitr-restore.sh) executes them. window.json tells the API how far back it can go.
jobs_dir=${LAKEBASE_PITR_JOBS_DIR:-/pitr-jobs}
jobs_uid=${LAKEBASE_PITR_JOBS_UID:-1000}
engine=${LAKEBASE_PITR_ENGINE:-/opt/lakebase-pitr-restore.sh}

say() { printf '%s lakebase-archiver: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
# Entire number within [min,max]; outside of this (or invalid) uses the pattern and warns.
clamp() { # name standard value min max
  local v=$2
  case "$v" in ''|*[!0-9]*) say "aviso: $1 inválida ('$2'); usando $3" >&2; echo "$3"; return ;; esac
  if [ "$v" -lt "$4" ] || [ "$v" -gt "$5" ]; then say "aviso: $1=$v fora de $4..$5; usando $3" >&2; echo "$3"; return; fi
  echo "$v"
}
days=$(clamp DATACUBE_LAKEBASE_PITR_RETENTION_DAYS "${DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:-7}" 7 2 30)
max_gb=$(clamp DATACUBE_LAKEBASE_PITR_MAX_GB "${DATACUBE_LAKEBASE_PITR_MAX_GB:-10}" 10 1 100000)
base_days=$(clamp DATACUBE_LAKEBASE_PITR_BASE_DAYS "${DATACUBE_LAKEBASE_PITR_BASE_DAYS:-7}" 7 1 7)

note() { # file content (empty deletes): saves atomically; fails here never drop cycle
  if [ -z "$2" ]; then rm -f "$dir/$1" 2>/dev/null; return 0; fi
  { printf '%s\n' "$2" > "$dir/.note.$$" && mv -f "$dir/.note.$$" "$dir/$1"; } 2>/dev/null || rm -f "$dir/.note.$$" 2>/dev/null
  return 0
}
name_epoch() { local n=$1; date -u -d "${n:0:4}-${n:4:2}-${n:6:2} ${n:9:2}:${n:11:2}:${n:13:2} UTC" +%s 2>/dev/null; }
# meta.json fields (one line, saved by this script).
meta_get() { sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" "$1" | head -n1; }
meta_num() { sed -n "s/.*\"$2\":\([0-9]*\).*/\1/p" "$1" | head -n1; }
# Full bases (with meta.json), from the oldest to the youngest.
list_bases() {
  find "$dir/base" -mindepth 2 -maxdepth 2 -name meta.json -printf '%h\n' 2>/dev/null | sed 's#.*/##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort
}

take_base() {
  local ts tmp out started fin label walfile lsn bytes
  ts=$(date -u +%Y%m%dT%H%M%SZ); started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  tmp="$dir/base/.tmp.$ts"
  if ! { mkdir -p "$dir/base" && rm -rf "$tmp" && mkdir "$tmp"; } 2>/dev/null; then
    note .base-failure "$started	sem permissão para criar $dir/base"; return 1
  fi
  local rc=0
  out=$(PGPASSWORD="$(cat "$pitr_pw_file" 2>/dev/null)" timeout -k 10 "$base_timeout" pg_basebackup -h "$sock" -U "$pitr_role" -w -D "$tmp" -F tar -Z gzip:3 -X none -c fast -l "datacube-$ts" 2>&1) || rc=$?
  if [ "$rc" -ne 0 ]; then
    rm -rf "$tmp"; out=${out//[\\\"]/}; out=$(printf '%s' "$out" | tr '\n\t' '  ' | cut -c1-300)
    [ "$rc" -eq 124 ] && out="pg_basebackup passou de ${base_timeout}s (o archive_command está falhando?) e foi interrompido $out"
    note .base-failure "$started	${out:-pg_basebackup falhou}"; say "base backup falhou: $out" >&2; return 1
  fi
  label=$(tar -xzOf "$tmp/base.tar.gz" --occurrence=1 backup_label 2>/dev/null)
  walfile=$(printf '%s\n' "$label" | sed -n 's/^START WAL LOCATION: .*(file \([0-9A-F]\{24\}\)).*/\1/p' | head -n1)
  lsn=$(printf '%s\n' "$label" | sed -n 's/^START WAL LOCATION: \([0-9A-F/]*\) .*/\1/p' | head -n1)
  if [ -z "$walfile" ]; then
    rm -rf "$tmp"; note .base-failure "$started	backup_label sem segmento inicial"; say "base backup sem backup_label legível" >&2; return 1
  fi
  printf '%s\n' "$label" > "$tmp/backup_label"
  fin=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  bytes=$(du -sb "$tmp" | cut -f1)
  printf '{"name":"%s","startedAt":"%s","finishedAt":"%s","startLsn":"%s","startWal":"%s","timeline":%d,"bytes":%s}\n' \
    "$ts" "$started" "$fin" "$lsn" "$walfile" "$((16#${walfile:0:8}))" "$bytes" > "$tmp/meta.json"
  sync "$tmp"/* 2>/dev/null; sync "$tmp" 2>/dev/null
  if ! mv -T "$tmp" "$dir/base/$ts" 2>/dev/null; then rm -rf "$tmp"; note .base-failure "$started	rename da base falhou"; return 1; fi
  sync "$dir/base" 2>/dev/null
  note .base-failure ""
  say "base backup $ts pronta ($bytes bytes, WAL inicial $walfile)"
}

base_pending=0
# It makes the base if there is none or if the younger one has DATACUBE_LAKEBASE_PITR_BASE_DAYS dia(s) or more.
maybe_base() {
  base_pending=0
  [ "$base_on" = on ] || return 0
  local newest
  newest=$(list_bases | tail -n1)
  if [ -n "$newest" ] && [ $(( $(date -u +%s) - $(name_epoch "$newest") )) -lt $((base_days * 86400)) ]; then return 0; fi
  take_base || base_pending=1
}

# GC by base: defines bases_json, restorable_from, base_bytes and gc_removed (WAL deleted).
bases_json='[]'; restorable_from=null; base_bytes=0; gc_removed=0
gc_bases() {
  local names=() n i keep_from=0 win_e first=1 b bytes=0 startwal f nm
  win_e=$(( $(date -u +%s) - days * 86400 ))
  find "$dir/base" -maxdepth 1 -name '.tmp.*' -mmin +1440 -exec rm -rf {} + 2>/dev/null
  mapfile -t names < <(list_bases)
  n=${#names[@]}
  bases_json='[]'; restorable_from=null; base_bytes=0; gc_removed=0
  [ "$n" -gt 0 ] || return 0
  # Keep the last base before the window starts and everything after it.
  for ((i = 0; i < n; i++)); do [ "$(name_epoch "${names[i]}")" -lt "$win_e" ] && keep_from=$i; done
  for ((i = 0; i < keep_from; i++)); do
    rm -rf -- "$dir/base/${names[i]}" && say "base ${names[i]} removida (anterior à janela de $days dia(s))"
  done
  names=("${names[@]:keep_from}")
  startwal=$(meta_get "$dir/base/${names[0]}/meta.json" startWal)
  restorable_from="\"$(meta_get "$dir/base/${names[0]}/meta.json" finishedAt)\""
  bases_json='['
  for b in "${names[@]}"; do
    [ $first = 1 ] || bases_json+=','; first=0
    bases_json+="{\"name\":\"$b\",\"startedAt\":\"$(meta_get "$dir/base/$b/meta.json" startedAt)\",\"finishedAt\":\"$(meta_get "$dir/base/$b/meta.json" finishedAt)\",\"bytes\":$(meta_num "$dir/base/$b/meta.json" bytes)}"
    bytes=$((bytes + $(meta_num "$dir/base/$b/meta.json" bytes)))
  done
  bases_json+=']'; base_bytes=$bytes
  # WAL (segments and .backup) with position prior to the initial segment of the oldest maintained base. *.history.gz stays.
  [ -n "$startwal" ] || return 0
  while IFS= read -r -d '' f; do
    nm=${f##*/}
    [[ "$nm" =~ ^[0-9A-F]{24}(\.[0-9A-F]+\.backup)?\.gz$ ]] || continue
    # Only the same timeline of the base: smaller position in another timeline does not say anything about the need of the segment.
    if [ "${nm:0:8}" = "${startwal:0:8}" ] && [[ "${nm:8:16}" < "${startwal:8:16}" ]]; then rm -f -- "$f" && gc_removed=$((gc_removed + 1)); fi
  done < <(find "$dir" -maxdepth 1 -type f -name '*.gz' -print0)
  [ "$gc_removed" -gt 0 ] && say "removidos $gc_removed arquivo(s) de WAL anteriores à base mais antiga mantida (${names[0]})"
  return 0
}

# Restore window for API (which does not see the volume of WAL): from first base maintained to last segment of WAL archived.
# Rewritten every minute by the loop, so the restorableTo won't be an hour late.
write_window() {
  [ -d "$jobs_dir" ] || return 0
  local first from=null to=null l tmp
  first=$(list_bases | head -n1)
  [ -n "$first" ] && from="\"$(meta_get "$dir/base/$first/meta.json" finishedAt)\""
  l=$(find "$dir" -maxdepth 1 -type f -name '*.gz' ! -name '.*' ! -name '*history*' -printf '%T@\n' 2>/dev/null | sort -n | tail -n1)
  [ -n "$l" ] && [ "$from" != null ] && to="\"$(date -u -d "@${l%%.*}" +%Y-%m-%dT%H:%M:%SZ)\""
  # The directory is API (uid 1000) and this script is root: temporary random with O_EXCL (noclobber does not follow symlink) and rename over (mv -T).
  tmp="$jobs_dir/.w.$$.$RANDOM$RANDOM$RANDOM.tmp"
  ( set -C; printf '{"updatedAt":"%s","retentionDays":%s,"restorableFrom":%s,"restorableTo":%s}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$days" "$from" "$to" > "$tmp" ) 2>/dev/null \
    && { mv -T -f -- "$tmp" "$jobs_dir/window.json" 2>/dev/null || rm -f -- "$tmp"; }
  return 0
}


last_cleanup=null
last_removed=0
cycle() {
  local now removed=0 f has_base hidden=()
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  maybe_base
  gc_bases
  # No basis: age retention only in everything. Based on WAL, it is up to the base (above); only temporary orphans (hidden) fall by age.
  has_base=$(list_bases | head -n1); [ -n "$has_base" ] && hidden=(\( -name '.*' -o -name '*.partial.gz' \))
  while IFS= read -r -d '' f; do
    rm -f -- "$f" && removed=$((removed + 1))
  done < <(find "$dir" -maxdepth 1 -type f "${hidden[@]}" ! -name status.json ! -name '*.history.gz' ! -name '.last-*' ! -name '.base-*' -mmin "+$((days * 1440))" -print0)
  removed=$((removed + gc_removed))
  last_cleanup="\"$now\""; last_removed=$removed
  [ "$removed" -gt 0 ] && say "removidos $removed arquivo(s) de WAL"
  local count=0 bytes=0 oldest=null newest=null oldest_t=null newest_t=null line
  # %T@mtime in epoch, %s bytes, %f name: only end segments (temporary start with point).
  line=$(find "$dir" -maxdepth 1 -type f ! -name '.*' ! -name status.json -printf '%T@ %s %f\n' | sort -n)
  if [ -n "$line" ]; then
    count=$(printf '%s\n' "$line" | wc -l)
    bytes=$(printf '%s\n' "$line" | awk '{s+=$2} END{printf "%d", s}')
    local first last
    first=$(printf '%s\n' "$line" | head -n1); last=$(printf '%s\n' "$line" | tail -n1)
    oldest="\"${first#* * }\""; newest="\"${last#* * }\""
    oldest_t="\"$(date -u -d "@${first%%.*}" +%Y-%m-%dT%H:%M:%SZ)\""; newest_t="\"$(date -u -d "@${last%%.*}" +%Y-%m-%dT%H:%M:%SZ)\""
  fi
  local succ=null fail=null l bfail=null rto=null
  # restorableTo: the newest archived WAL (without counting *.history).
  if [ "$restorable_from" != null ] && [ -n "$line" ]; then
    l=$(printf '%s\n' "$line" | grep -v 'history' | tail -n1)
    [ -n "$l" ] && rto="\"$(date -u -d "@${l%%.*}" +%Y-%m-%dT%H:%M:%SZ)\""
  fi
  [ -r "$dir/.last-success" ] && { l=$(head -n1 "$dir/.last-success"); l=${l//[\\\"]/}; succ="\"$l\""; }
  if [ -r "$dir/.last-failure" ]; then
    l=$(head -n1 "$dir/.last-failure"); l=${l//[\\\"]/}
    fail="{\"at\":\"${l%%$'\t'*}\",\"reason\":\"${l#*$'\t'}\"}"
  fi
  if [ -r "$dir/.base-failure" ]; then
    l=$(head -n1 "$dir/.base-failure"); l=${l//[\\\"]/}
    bfail="{\"at\":\"${l%%$'\t'*}\",\"reason\":\"${l#*$'\t'}\"}"
  fi
  local over=false
  if [ $((bytes + base_bytes)) -gt $((max_gb * 1073741824)) ]; then
    over=true
    say "AVISO: o volume de PITR tem $((bytes + base_bytes)) bytes, acima do teto de $max_gb GiB; nada é apagado antes de $days dia(s) (PITR precisa da janela inteira)"
  fi
  write_window
  printf '{"updatedAt":"%s","retentionDays":%s,"baseDays":%s,"maxGb":%s,"count":%s,"bytes":%s,"oldest":%s,"oldestAt":%s,"newest":%s,"newestAt":%s,"overMaxSize":%s,"lastCleanup":%s,"lastCleanupRemoved":%s,"lastSuccess":%s,"lastFailure":%s,"bases":%s,"basesBytes":%s,"restorableFrom":%s,"restorableTo":%s,"lastBaseError":%s}\n' \
    "$now" "$days" "$base_days" "$max_gb" "$count" "$bytes" "$oldest" "$oldest_t" "$newest" "$newest_t" "$over" "$last_cleanup" "$last_removed" "$succ" "$fail" "$bases_json" "$base_bytes" "$restorable_from" "$rto" "$bfail" > "$dir/.status.tmp" \
    && chown "$pg_uid" "$dir/.status.tmp" 2>/dev/null; mv -f "$dir/.status.tmp" "$dir/status.json"
}

# The new volume is born from root; PostgreSQL (puid of postgres) needs to record on it.
chown "$pg_uid" "$dir" 2>/dev/null || true
chmod 0750 "$dir" 2>/dev/null || true
# The volume of jobs is from the API (uid 1000) to record jobs and collect results; the engine runs as root of sidecar.
[ -d "$jobs_dir" ] && { chown "$jobs_uid" "$jobs_dir" 2>/dev/null || true; }
say "retenção de ${days} dia(s), base a cada ${base_days} dia(s), teto de ${max_gb} GiB"
if [ "${1:-}" = once ]; then cycle; exit 0; fi
# A loop only: the cycle (base, GC, status) runs when due and the restore jobs every few seconds, always one at a time.
# The job runs in the background (one at a time): while it rotates the window continues to be updated, but the cycle (which is based and GC) waits,
# so that GC never deletes base or WAL that the job is reading.
next=0; next_window=0; job_pid=
while true; do
  t=$(date -u +%s)
  if [ -n "$job_pid" ] && ! kill -0 "$job_pid" 2>/dev/null; then wait "$job_pid" 2>/dev/null; job_pid=; fi
  if [ -z "$job_pid" ] && [ "$t" -ge "$next" ]; then
    cycle
    # Standing base (first rise or fail, for example PostgreSQL still without the role): try again every 5 minutes.
    if [ "$base_pending" = 1 ]; then next=$((t + 300)); else next=$((t + 3600)); fi
  fi
  [ "$t" -ge "$next_window" ] && { write_window; next_window=$((t + 60)); }
  if [ -z "$job_pid" ] && [ -d "$jobs_dir" ] && [ -r "$engine" ]; then bash "$engine" sweep & job_pid=$!; fi
  sleep 3 & wait $!
done
