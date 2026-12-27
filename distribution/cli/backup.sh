# datacube backup . . ledger-export (DAT-35). Read by datacube.sh (". backup.sh"), which has already defined say, fail, dc, export_environment, api_ready and the
# DATACUBE_HOME and DATACUBE_PROJECT variables. This file only orchestrates tests: stop writing and restart. The work (pg_dump, cold copy, manifesto, keys) is
# the tool running within the Compose `backup` service (compose/config/backup-tool.sh).
#
# Barrier, in order: (1) for those who write (depatcher and worker, if any, and API) and expect each one to finish for real without forcing: the
# API closes the ongoing requests, including the snapshot commit, and exits with code 0; if `stop` fails, the service remains in the air or it has to be
# killed by force, the backup is refused because a snapshot commit may be in doubt. (2) for Polaris and SeaweedFS (copy FRIA), refusing if any is killed by
# force (SIGKILL). (3) the tool waits for PostgreSQL to run out of open transaction and only then copies. The backup never runs next to the worker (the
# profile gives him the space of the worker). Finished, or failing, CLI goes up everything again (trap EXIT) and tells the truth if it doesn't even succeed.

# The external volumes of the ledger (the installation and the source of the restor) are created here: Compose does not create external volume, and it survives the purge.
ensure_ledger_volume() {
  for volume in "$@"; do
    [ -n "$volume" ] || continue
    docker volume inspect "$volume" >/dev/null 2>&1 || docker volume create "$volume" >/dev/null 2>&1 || true
  done
}

# Operation lock (mkdir is atomic): two backups, or a backup and an up, do not run at the same time in the same folder. Dead process lock is restarted.
OPERATION_LOCK=''
acquire_operation_lock() {
  mkdir -p "$DATACUBE_HOME"
  # A live F1 gate in this folder recreates the API and runs backup: up and backup wait (the backup that the gate itself calls follows; see gate.sh).
  gate_refuse_if_running
  lock=$DATACUBE_HOME/.operacao.lock
  if ! mkdir "$lock" 2>/dev/null; then
    other=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then
      fail "há outra operação do Datacube em andamento nesta pasta ($(cat "$lock/nome" 2>/dev/null || echo operação), processo $other): espere terminar. Se ela morreu e esta mensagem continua, apague $lock."
    fi
    rm -rf "$lock"
    mkdir "$lock" 2>/dev/null || fail "não consegui tomar a trava de operação ($lock)."
  fi
  printf '%s' "$$" > "$lock/pid"
  printf '%s' "$1" > "$lock/nome"
  OPERATION_LOCK=$lock
}
release_operation_lock() {
  if [ -n "$OPERATION_LOCK" ]; then rm -rf "$OPERATION_LOCK"; fi
  OPERATION_LOCK=''
}

# 0 when the service has container running.
service_running() {
  [ -n "$(dc ps -q "$1" 2>/dev/null || true)" ]
}

# For a service and check. Return 0 if finished as it should; otherwise print the reason and return 1 (without leaving: caller restarts everything).
#   strict=1 (API, worker): any output code other than 0 refuses, because an ongoing operation may be in doubt.
#   strict=0 (Polaris, SeaweedFS): only code 137 (SIGKILL, including memory loss) refuses cold copy; JVM, for example, exits 143 on SIGTERM.
stop_service() {
  svc=$1
  strict=$2
  id=$(dc ps -a -q "$svc" 2>/dev/null | head -n 1 || true)
  if ! dc stop -t "${DATACUBE_BARRIER_STOP_TIMEOUT:-60}" "$svc" >/dev/null; then
    printf 'datacube: não consegui parar o serviço %s (o docker compose stop falhou). Nada foi copiado; os serviços serão reiniciados.\n' "$svc" >&2
    return 1
  fi
  if service_running "$svc"; then
    printf 'datacube: o serviço %s continua no ar depois do stop. Nada foi copiado; os serviços serão reiniciados.\n' "$svc" >&2
    return 1
  fi
  if [ -n "$id" ]; then
    code=$(docker inspect -f '{{.State.ExitCode}}' "$id" 2>/dev/null || echo 0)
    if [ "$strict" = 1 ] && [ "$code" != 0 ]; then
      printf 'datacube: o serviço %s não terminou limpo (código %s): uma operação em curso, como um commit de snapshot, pode estar em dúvida. Nada foi copiado; os serviços serão reiniciados. Tente de novo.\n' "$svc" "$code" >&2
      return 1
    fi
    if [ "$strict" = 0 ] && [ "$code" = 137 ]; then
      printf 'datacube: o serviço %s foi morto à força (código 137) em vez de parar: os arquivos dele podem estar no meio de uma gravação e a cópia fria não vale. Nada foi copiado; os serviços serão reiniciados. Tente de novo.\n' "$svc" >&2
      return 1
    fi
  fi
  return 0
}

backup_directories() {
  BACKUP_DIR=${DATACUBE_BACKUP_DIR:-$DATACUBE_HOME/backups}
  BACKUP_KEYS_DIR=${DATACUBE_BACKUP_CHAVES_DIR:-$DATACUBE_HOME/backup-keys}
}

# The key folder is new (created here only from the owner), or already exists and only has backup keys from this CLI. A folder with other files (for example
# your document folder) is refused: CLI does not touch the permissions of a folder that is not just its own.
prepare_keys_dir() {
  dir=$1
  if [ -d "$dir" ]; then
    others=$(ls -A "$dir" 2>/dev/null | grep -Ev '^bk-[A-Za-z0-9_.:-]+\.keys\.tar(\.sha256)?$' || true)
    [ -z "$others" ] || fail "a pasta das chaves ($dir) já existe e tem arquivos que não são chaves de backup (por exemplo: $(printf '%s' "$others" | head -n 1)). Escolha uma pasta nova ou vazia com --keys-dir."
    # Empty or just with backup keys from this CLI: it's ours, so it's just from the owner.
    chmod 0700 "$dir" 2>/dev/null || true
  else
    old_umask=$(umask)
    umask 077
    mkdir -p "$dir"
    umask "$old_umask"
    chmod 0700 "$dir" 2>/dev/null || true
  fi
}

cmd_ledger_export() {
  out=''
  while [ $# -gt 0 ]; do
    case $1 in
      --out) [ $# -ge 2 ] || fail "--out precisa de um arquivo"; out=$2; shift 2 ;;
      *) fail "opção desconhecida para ledger-export: $1" ;;
    esac
  done
  [ -f "$DATACUBE_HOME/installation.json" ] || fail "não há instalação em $DATACUBE_HOME (rode \"up\" antes)"
  gate_warn_leftover
  backup_directories
  prepare_keys_dir "$BACKUP_KEYS_DIR"
  mkdir -p "$BACKUP_DIR"
  export_environment
  export DATACUBE_BACKUP_DIR="$BACKUP_DIR" DATACUBE_BACKUP_CHAVES_DIR="$BACKUP_KEYS_DIR"
  # --out: a copy of the ledger outside the Docker, to store next to the keys (the volume only lives on this machine).
  out_dir=${DATACUBE_HOME}/ledger-export
  DATACUBE_LEDGER_OUT_NAME=''
  if [ -n "$out" ]; then
    out_dir=$(dirname -- "$out")
    DATACUBE_LEDGER_OUT_NAME=$(basename -- "$out")
    mkdir -p "$out_dir"
    out_dir=$(CDPATH= cd -- "$out_dir" && pwd)
  else
    mkdir -p "$out_dir"
  fi
  DATACUBE_HOST_UID=$(id -u 2>/dev/null || echo ''); DATACUBE_HOST_GID=$(id -g 2>/dev/null || echo '')
  export DATACUBE_LEDGER_OUT_DIR="$out_dir" DATACUBE_LEDGER_OUT_NAME DATACUBE_HOST_UID DATACUBE_HOST_GID
  ensure_ledger_volume "$DATACUBE_LEDGER_VOLUME"
  service_running postgres || fail "o PostgreSQL não está no ar (rode \"up\")"
  dc run --rm -T --no-deps backup ledger-export
}

cmd_backup() {
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -ge 2 ] || fail "--dir precisa de uma pasta"; DATACUBE_BACKUP_DIR=$2; shift 2 ;;
      --keys-dir) [ $# -ge 2 ] || fail "--keys-dir precisa de uma pasta"; DATACUBE_BACKUP_CHAVES_DIR=$2; shift 2 ;;
      *) fail "opção desconhecida para backup: $1" ;;
    esac
  done
  [ -f "$DATACUBE_HOME/installation.json" ] && [ -f "$DATACUBE_HOME/secrets/pg_superuser_password" ] || fail "não há instalação em $DATACUBE_HOME (rode \"up\" antes)"
  gate_warn_leftover
  backup_directories
  # Keep the key and data directories separate. Resolve both paths before creating the key directory.
  mkdir -p "$BACKUP_DIR"
  BACKUP_DIR=$(CDPATH= cd -- "$BACKUP_DIR" && pwd)
  keys_parent=$(dirname -- "$BACKUP_KEYS_DIR")
  mkdir -p "$keys_parent"
  BACKUP_KEYS_DIR=$(CDPATH= cd -- "$keys_parent" && pwd)/$(basename -- "$BACKUP_KEYS_DIR")
  case "$BACKUP_DIR/" in "$BACKUP_KEYS_DIR/"*) fail "a pasta do backup ($BACKUP_DIR) não pode ficar dentro da pasta das chaves ($BACKUP_KEYS_DIR): as chaves ficam num domínio separado." ;; esac
  case "$BACKUP_KEYS_DIR/" in "$BACKUP_DIR/"*) fail "a pasta das chaves ($BACKUP_KEYS_DIR) não pode ficar dentro da pasta do backup ($BACKUP_DIR): as chaves nunca entram no pacote de dados." ;; esac
  prepare_keys_dir "$BACKUP_KEYS_DIR"
  export_environment
  ensure_lakebase_secrets existing
  if [ "$LAKEBASE_MANAGED" = on ]; then service_running lakebase || fail 'Datacube Database não está no ar; execute up antes do backup. Nenhum serviço foi parado.'; fi
  export DATACUBE_BACKUP_DIR="$BACKUP_DIR" DATACUBE_BACKUP_CHAVES_DIR="$BACKUP_KEYS_DIR"
  mkdir -p "$DATACUBE_HOME/ledger-export"
  export DATACUBE_LEDGER_OUT_DIR="$DATACUBE_HOME/ledger-export" DATACUBE_LEDGER_OUT_NAME=''
  DATACUBE_HOST_UID=$(id -u 2>/dev/null || echo ''); DATACUBE_HOST_GID=$(id -g 2>/dev/null || echo '')
  export DATACUBE_HOST_UID DATACUBE_HOST_GID
  ensure_ledger_volume "$DATACUBE_LEDGER_VOLUME"
  service_running postgres || fail "o PostgreSQL não está no ar (rode \"up\")"
  DATACUBE_BACKUP_ID="bk-$(date -u +%Y%m%dT%H%M%SZ)-$(rand_hex | cut -c1-4)"
  export DATACUBE_BACKUP_ID
  # The API image needs to exist for the end `up` to recognize services without recreating them; its ID is already in the environment or is the location.
  if [ -z "${DATACUBE_API_IMAGE_ID:-}" ]; then
    DATACUBE_API_IMAGE_ID=$(docker image inspect datacube-api:local --format '{{.Id}}' 2>/dev/null || echo '')
    export DATACUBE_API_IMAGE_ID
  fi

  acquire_operation_lock backup
  stopped=0
  restart_failed=0
  result=0
  restart_all() {
    [ "$stopped" = 1 ] || return 0
    stopped=0
    say "Reiniciando os serviços..."
    if ! dc_up_all; then
      restart_failed=1
      printf 'datacube: ATENÇÃO: os serviços NÃO subiram de novo. Rode "datacube up" (ou veja "datacube logs").\n' >&2
    elif [ "$COMPOSE_RECOVERED" = 1 ]; then
      say "A religação demorou (o proxy do Docker estava lento), mas todos os serviços voltaram."
    fi
  }
  # Failed, Ctrl+C, signal or output by any path: services come back anyway and the lock is loose.
  backup_exit() {
    status=$?
    trap - EXIT INT TERM
    restart_all
    release_operation_lock
    # DAT-154: valid package, only reconnect failed: code 3 (the 1 remains "backup failed").
    if [ "$restart_failed" = 1 ] && [ "$status" -eq 0 ]; then status=3; fi
    exit "$status"
  }
  trap backup_exit EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  say "Backup $DATACUBE_BACKUP_ID: parando a escrita (API e, se houver, worker e despachante)..."
  stopped=1
  for svc in dispatcher worker api; do
    if service_running "$svc"; then
      if ! stop_service "$svc" 1; then result=1; break; fi
    fi
  done
  if [ "$result" = 0 ] && service_running worker; then
    say "O worker ainda está no ar: o backup nunca roda junto dele."
    result=1
  fi
  if [ "$result" = 0 ]; then
    live_workers=$(docker ps -q --filter label=datacube.managed=1 --filter "label=datacube.worker=$DATACUBE_PROJECT-compact") || result=1
    if [ -n "$live_workers" ]; then say "Worker dinâmico ainda no ar: backup recusado."; result=1; fi
  fi
  if [ "$result" = 0 ] && service_running api; then
    say "A API ainda está no ar: sem parar a escrita não há backup consistente."
    result=1
  fi
  if [ "$result" = 0 ]; then
    say "Parando o Polaris e o SeaweedFS (cópia fria)..."
    for svc in idp polaris seaweedfs; do
      if service_running "$svc"; then
        if ! stop_service "$svc" 0; then result=1; break; fi
      fi
    done
  fi
  if [ "$result" = 0 ]; then
    dc run --rm -T --no-deps backup backup || result=$?
  fi
  restart_all
  if [ "$result" -ne 0 ]; then
    if [ "$restart_failed" = 1 ]; then
      fail "o backup falhou (código $result), nada foi mantido e os serviços NÃO voltaram sozinhos: rode \"datacube up\"."
    fi
    fail "o backup falhou (código $result); nada foi mantido e os serviços foram reiniciados."
  fi
  if [ "$restart_failed" = 1 ]; then
    say "Backup $DATACUBE_BACKUP_ID FEITO e válido: pacote de dados $BACKUP_DIR/$DATACUBE_BACKUP_ID e chaves $BACKUP_KEYS_DIR/$DATACUBE_BACKUP_ID.keys.tar."
    printf 'datacube: o backup foi gerado, mas a religação dos serviços demorou/falhou. O pacote NÃO está comprometido. Rode "datacube up" para religar (código de saída 3).
' >&2
    exit 3
  fi
  say ""
  say "Backup $DATACUBE_BACKUP_ID concluído."
  say "  pacote de dados:   $BACKUP_DIR/$DATACUBE_BACKUP_ID"
  say "  arquivo de chaves: $BACKUP_KEYS_DIR/$DATACUBE_BACKUP_ID.keys.tar"
  say "Guarde o arquivo de chaves FORA desta máquina e longe do pacote: sem ele o restore não abre."
  say "Guarde também uma cópia do ledger de exclusão junto das chaves (o volume dele só existe nesta máquina): datacube ledger-export --out <arquivo>"
  say "Para restaurar (sempre num projeto isolado): datacube restore $BACKUP_DIR/$DATACUBE_BACKUP_ID"
}
