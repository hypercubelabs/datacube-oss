#!/bin/bash
# Time restoration engine (PITR) of Datacube Database (DAT-248, CMP-05). Drive inside the sidecar lakebase-archiver (no network), called by it.
#
#   lakebase-pitr-restore.sh sweet executes the pending jobs in /pitr-jobs, one at a time
#   lakebase-pitr-restore.sh one <job.json> executes a job (internal use; always under timeout)
#
# Only the API writes /pitr-jobs/<branchId>.json (jobId, source, target, owner, at). The engine writes <branchId>.result.json (jobId,
# state ok or failed, message, finishedAt). Validate all names against the pattern again here. Nothing coming from the job turns to command.
#
# Steps of a job: (1) chooses the newest base whose end is <= at; (2) extracts in draft volume (lakebase_pitr_scratch, sidecar only);
# (3) up a temporary PostgreSQL ONLY with private socket, without network, recovery_target_time=at, recovery_target_action=promote, WAL read from
# file; (4) pg_dump-Fc only from source database; (5) pg_restore in the main cluster, in the destination database that API created empty, with the role
# datacube_pitr_loader (without superuser; hba only lets you enter lb_*_b_* databases by socket; API makes you an owner only during the job) and SET ROLE of
# the owner (objects are born from the project owner). Always deletes the draft, successfully or unsuccessfully.
set -u
dir=${LAKEBASE_WAL_ARCHIVE_DIR:-/wal-archive}
jobs=${LAKEBASE_PITR_JOBS_DIR:-/pitr-jobs}
scratch=${LAKEBASE_PITR_SCRATCH_DIR:-/scratch}
sock=${LAKEBASE_PG_SOCKET_DIR:-/var/run/postgresql}
loader=${LAKEBASE_PITR_LOADER_ROLE:-datacube_pitr_loader}
pw_file=${LAKEBASE_PITR_LOADER_PASSWORD_FILE:-/run/secrets/lakebase_pitr_loader_password}
# In production sidecar is root and PostgreSQL refuses to run as root: gosu for the user postgres. The tests run without (RUN_AS empty).
run_as=${LAKEBASE_PITR_RUN_AS-gosu postgres}
job_timeout=${LAKEBASE_PITR_RESTORE_TIMEOUT:-3600}
keep_days=2

say() { printf '%s lakebase-pitr: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
as() { if [ -n "$run_as" ]; then $run_as "$@"; else "$@"; fi; }
fail() { printf '%s' "$*" > "$msg_file"; exit 1; }
meta_get() { sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" "$1" | head -n1; }

PHYS='lb_[0-9a-f]{16}'
UUID='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
AT_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'

# The job directory is API (uid 1000) and this script runs as root: never write down a path that the API may have prepared.
# Temporary is born with random name and O_EXCL (noclobber: does not follow symlink or overwrite) and enters by rename (mv -T), which changes the
# destination instead of following a symlink. No chmod: umask 022 already leaves 0644.
safe_write() { # destination content
  local tmp
  tmp="$(dirname "$1")/.w.$$.$RANDOM$RANDOM$RANDOM.tmp"
  ( set -C; printf '%s\n' "$2" > "$tmp" ) 2>/dev/null || return 1
  mv -T -f -- "$tmp" "$1" 2>/dev/null || { rm -f -- "$tmp"; return 1; }
}
write_result() { # jobId message status
  local m=${3//[\\\"]/}; m=$(printf '%s' "$m" | tr '\n\t\r' '   ' | cut -c1-400)
  safe_write "$jobs/$1.result.json" "$(printf '{"jobId":"%s","state":"%s","message":"%s","finishedAt":"%s"}' "$1" "$2" "$m" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")"
}

stop_temp_pg() { # $1 = job folder: closes temporary PostgreSQL if still exists
  local pid
  pid=$(head -n1 "$1/data/postmaster.pid" 2>/dev/null)
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  kill -TERM "$pid" 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || return 0; sleep 1; done
  kill -KILL "$pid" 2>/dev/null
}
wipe_scratch() { stop_temp_pg "$scratch/job"; rm -rf -- "$scratch/job"; }

# WAL chain filed from the initial segment of the base (segments of 16 MiB, the standard of Datacube Database: 256 per xlogid).
# Prints the motive and returns 1 if missing segment or gzip is corrupted. Timeline segments prior to base do not count.
wal_chain() { # initial segment (24 hex)
  local start_tli start_n n max_n=-1 f nm tli
  local -A have=()
  start_tli=$((16#${1:0:8})); start_n=$(( 16#${1:8:8} * 256 + 16#${1:16:8} ))
  while IFS= read -r -d '' f; do
    nm=${f##*/}
    [[ "$nm" =~ ^[0-9A-F]{24}\.gz$ ]] || continue
    tli=$((16#${nm:0:8})); [ "$tli" -ge "$start_tli" ] || continue
    n=$(( 16#${nm:8:8} * 256 + 16#${nm:16:8} )); [ "$n" -ge "$start_n" ] || continue
    have[$n]=$nm; [ "$n" -gt "$max_n" ] && max_n=$n
  done < <(find "$dir" -maxdepth 1 -type f -name '*.gz' -print0)
  [ "$max_n" -ge 0 ] || { echo "o WAL arquivado não tem o segmento inicial da base ($1)"; return 1; }
  for ((n = start_n; n <= max_n; n++)); do
    nm=${have[$n]:-}
    if [ -z "$nm" ]; then printf 'o WAL arquivado tem uma lacuna: falta o segmento %08X%08X%08X' "$start_tli" $((n / 256)) $((n % 256)); return 1; fi
    gzip -t "$dir/$nm" 2>/dev/null || { echo "o segmento de WAL $nm está corrompido"; return 1; }
  done
  return 0
}

# --------------------------------------------------------------------------------------------------------------------------------- a job
if [ "${1:-}" = one ]; then
  job=$2; msg_file=$3
  id=${job##*/}; id=${id%.json}
  [ -f "$job" ] && [ ! -L "$job" ] || fail 'job inválido: não é um arquivo regular'
  src=$(meta_get "$job" source); tgt=$(meta_get "$job" target); owner=$(meta_get "$job" owner); at=$(meta_get "$job" at); jid=$(meta_get "$job" jobId)
  [[ "$id" =~ ^$UUID$ && "$jid" = "$id" ]] || fail 'job inválido: identificador'
  [[ "$src" =~ ^($PHYS)(_b_[0-9a-f]{12})?$ ]] || fail 'job inválido: banco de origem'
  prefix=${BASH_REMATCH[1]}
  [[ "$tgt" =~ ^${prefix}_b_[0-9a-f]{12}$ ]] || fail 'job inválido: banco de destino fora do projeto da origem'
  [ "$tgt" != "$src" ] || fail 'job inválido: destino igual à origem'
  [ "$owner" = "${prefix}_owner" ] || fail 'job inválido: papel dono'
  [[ "$at" =~ $AT_RE ]] || fail 'job inválido: instante'
  at_epoch=$(date -u -d "$at" +%s 2>/dev/null) || fail 'job inválido: instante'
  [ -r "$pw_file" ] || fail 'senha do papel do carregamento indisponível'

  # (1) Newer base whose end is <= at
  chosen=
  while IFS= read -r b; do
    fin=$(meta_get "$dir/base/$b/meta.json" finishedAt)
    fe=$(date -u -d "$fin" +%s 2>/dev/null) || continue
    if [ "$fe" -le "$at_epoch" ]; then chosen=$b; break; fi
  done < <(find "$dir/base" -mindepth 2 -maxdepth 2 -name meta.json -printf '%h\n' 2>/dev/null | sed 's#.*/##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r)
  [ -n "$chosen" ] || fail 'nenhuma base anterior a esse instante: ele está fora da janela de restauração'
  [ -r "$dir/base/$chosen/base.tar.gz" ] || fail "a base $chosen está incompleta"

  startwal=$(meta_get "$dir/base/$chosen/meta.json" startWal)
  [[ "$startwal" =~ ^[0-9A-F]{24}$ ]] || fail "a base $chosen não informa o segmento inicial do WAL"

  # (1b) the archived WAL must be whole: from the initial segment of the base to the last, same timeline (or later), sequence names and all
  # readable. A hole would cause PostgreSQL to treat the foul as an end of the file and promote a state older than the request.
  chain_err=$(wal_chain "$startwal") || fail "$chain_err"
  last_epoch=$(find "$dir" -maxdepth 1 -type f -name '*.gz' ! -name '.*' ! -name '*history*' -printf '%T@\n' 2>/dev/null | sort -n | tail -n1)
  last_epoch=${last_epoch%%.*}
  [ -n "$last_epoch" ] && [ "$at_epoch" -le "$last_epoch" ] || fail "esse instante ainda não foi arquivado: o último segmento de WAL arquivado é de $(date -u -d "@${last_epoch:-0}" +%Y-%m-%dT%H:%M:%SZ)"

  # (1c) Draft space: the decompressed base plus dump (estimated: 2x the decompressed base; if gzip -l underestimates, 3x the file)
  gz_size=$(stat -c %s "$dir/base/$chosen/base.tar.gz" 2>/dev/null || echo 0)
  raw_size=$(gzip -l "$dir/base/$chosen/base.tar.gz" 2>/dev/null | awk 'NR==2{print $2}')
  case "$raw_size" in ''|*[!0-9]*) raw_size=0 ;; esac
  [ "$raw_size" -lt $((gz_size * 3)) ] && raw_size=$((gz_size * 3))
  need_kb=$(( (raw_size * 2) / 1024 + 65536 ))
  free_kb=${LAKEBASE_PITR_SCRATCH_FREE_KB:-$(df -Pk "$scratch" 2>/dev/null | awk 'NR==2{print $4}')}
  case "$free_kb" in ''|*[!0-9]*) free_kb=0 ;; esac
  [ "$free_kb" -ge "$need_kb" ] || fail "sem espaço no rascunho: preciso de cerca de $((need_kb / 1024)) MiB e há $((free_kb / 1024)) MiB livres"

  # (2) draft (bases are 0600 root: tar reads by default input opened here, as root)
  rm -rf -- "$scratch/job"; mkdir -p "$scratch/job/data" "$scratch/job/sock" || fail 'sem espaço de rascunho'
  [ -n "$run_as" ] && chown -R postgres:postgres "$scratch/job"
  chmod 0700 "$scratch/job/data"
  as tar -xzf - -C "$scratch/job/data" < "$dir/base/$chosen/base.tar.gz" || fail 'a base não pôde ser extraída'
  if [ -s "$dir/base/$chosen/pg_wal.tar.gz" ]; then as tar -xzf - -C "$scratch/job/data/pg_wal" < "$dir/base/$chosen/pg_wal.tar.gz" 2>/dev/null; fi
  as touch "$scratch/job/data/recovery.signal"

  # (3) Temporary PostgreSQL: no network (empty listen_addresses), socket within draft, little memory. hot_standby=off: does not require the
  # same max_connections from the source cluster and only accepts connection after promotion.
  target_ts=${at/T/ } ; target_ts=${target_ts%Z}+00
  # Attempt 1 goes until the requested moment. If the archived WAL ends before there is a record with time >= at (loop database between the last commit and
  # the instant, which the API has already secured is inside the window), attempt 2 recovers until the end of the archived WAL: The state is the same.
  start_pg() { # $1 = 1 with an instant, 0 until the end of WAL
    local extra=()
    [ "$1" = 1 ] && extra=(-c "recovery_target_time=$target_ts" -c recovery_target_action=promote)
    as postgres -D "$scratch/job/data" -c listen_addresses= -c "unix_socket_directories=$scratch/job/sock" -c shared_buffers=16MB -c max_connections=10 \
      -c hot_standby=off -c archive_mode=off -c fsync=off -c full_page_writes=off -c logging_collector=off -c log_min_messages=warning \
      -c "restore_command=test -f $dir/%f.gz && gzip -dc $dir/%f.gz > %p" -c recovery_target_timeline=latest "${extra[@]}" >> "$scratch/job/pg.log" 2>&1 &
    pgpid=$!
  }
  deadline=$(( $(date +%s) + job_timeout ))
  attempt=1; ready=0
  start_pg 1
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if ! kill -0 "$pgpid" 2>/dev/null; then
      if [ "$attempt" = 1 ] && grep -q 'ended before configured recovery target' "$scratch/job/pg.log"; then
        attempt=2; say "job $id: o WAL arquivado termina antes do instante; recuperando até o fim dele"; start_pg 0; continue
      fi
      why=$(grep -E 'FATAL|PANIC|ERROR' "$scratch/job/pg.log" | tail -n2 | tr '\n' ' ')
      fail "a recuperação terminou sem promover: ${why:-sem detalhe}"
    fi
    if [ "$(as psql -h "$scratch/job/sock" -U postgres -d postgres -Atc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; then ready=1; break; fi
    sleep 2
  done
  [ "$ready" = 1 ] || fail 'a recuperação não terminou no prazo'

  # (4) Dump of source database only
  as pg_dump -h "$scratch/job/sock" -U postgres -Fc --no-owner -f "$scratch/job/db.dump" -d "$src" 2> "$scratch/job/dump.err" \
    || fail "o banco de origem não existia nesse instante ou o dump falhou: $(tail -n1 "$scratch/job/dump.err")"
  stop_temp_pg "$scratch/job"

  # (5) load in destination database (empty, created by API), atomic: all or nothing
  as env "PGPASSWORD=$(cat "$pw_file")" pg_restore -h "$sock" -U "$loader" -d "$tgt" --role="$owner" --no-owner \
    --clean --if-exists --single-transaction --exit-on-error "$scratch/job/db.dump" 2> "$scratch/job/restore.err" \
    || fail "a carga no branch novo falhou: $(grep -v '^$' "$scratch/job/restore.err" | tail -n1)"
  exit 0
fi

# ----- Scan
if [ "${1:-}" = sweep ]; then
  [ -d "$jobs" ] || exit 0
  # Leftovers from a fall in the middle of a job.
  wipe_scratch
  while IFS= read -r f; do
    id=${f##*/}; id=${id%.json}
    { [ -e "$jobs/$id.result.json" ] || [ -L "$jobs/$id.result.json" ]; } && continue
    [ -L "$f" ] && continue
    say "job $id: iniciando"
    msg=$(mktemp) # /tmp sidecar (private tmpfs), never API directory
    if timeout -k 20 "$job_timeout" bash "$0" one "$f" "$msg"; then
      write_result "$id" ok "restaurado"; say "job $id: pronto"
    else
      rc=$?
      [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ] && [ ! -s "$msg" ] && printf 'tempo esgotado' > "$msg"
      write_result "$id" failed "$(cat "$msg" 2>/dev/null || true)"; say "job $id: falhou ($(cat "$msg" 2>/dev/null))"
    fi
    rm -f "$msg"
    wipe_scratch
  done < <(find "$jobs" -maxdepth 1 -type f -regextype posix-extended -regex ".*/$UUID\.json" -printf '%T@ %p\n' | sort -n | cut -d' ' -f2-)
  # Jobs and old results that the API did not collect.
  find "$jobs" -maxdepth 1 -type f -mmin "+$((keep_days * 1440))" ! -name window.json -delete 2>/dev/null
  exit 0
fi
echo "uso: $0 sweep | one <job.json> <arquivo-de-mensagem>" >&2
exit 2
