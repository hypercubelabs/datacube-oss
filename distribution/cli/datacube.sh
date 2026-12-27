#!/bin/sh
# datacube: compact installation of Datacube with a command (Linux, macOS, WSL).
#
#   datacube.sh doctor checks this computer (RAM, Docker VM limit, disk, port, Compose)
#   datacube.sh up [--force] doctor + secrets + images + services + migrations + Iceberg catalog; prints the
#   URL datacube.sh down to and remove containers; the data (volumes) stay
#   datacube.sh dev on|off|status|atualizar|vigiar mounts the checkout into the containers. atualizar applies changes and vigiar [iniciar|parar] controls automatic
#   updates. datacube.sh status shows service health and memory usage.
#   datacube.sh gate f1 --lite F1 gate: script of about 15 minutes against this installation (or --suite: the full suite)
#   datacube.sh gate f2 --lite gate F2 (flow "retarded requests", DAT-52): script of about 20 minutes (or --suite: the complete
#   suite) datacube.sh logs [-f] [name] service records
#   datacube.sh purge --yes erases everything: containers, data volumes and secrets (delete ledger volume stays)
#   datacube.sh backup pauses writes, verifies a cold copy and stores the keys separately.
#   datacube.sh restare <backup> restores in an isolated project, with closed traffic until the ledger is reapplied and reconcile
#   datacube.sh ledger-export [--out ARQUIVO] exports the exclusion ledger to the volume outside the backup; --out also save a copy outside of Docker
#
# Do not require Node: only use sh, Docker and Docker Compose. The only SUGERE doc settings (e.g.
# [wsl2] memory=7GB); this program never changes user files or settings, from Docker or WSL.
#
# Backup and restoration live in backup.sh and restore.sh (this file reads them). Backup variables: DATACUBE_BACKUP_DIR (standard $DATACUBE_HOME/backups,
# data package) and DATACUBE_BACKUP_CHAVES_DIR (standard $DATACUBE_HOME/backup-keys, key file: SEPARADA folder, preferably outside this machine).
#
# Optional variables: DATACUBE_HOME (default <repo>/.datacube), DATACUBE_PROJECT (datacube standard),
# DATACUBE_PORT (standard 8470; 127.0.0.1 only, or endereco.env address), DATACUBE_READY_TIMEOUT ( API waiting seconds; standard 90). DATACUBE_DOCTOR_FACTS points to a file name=value that
# DATACUBE_STS_TOKEN_DURATION and DATACUBE_STS_MAX_SESSION (standard 15m and 1h) fix the life of
# temporary credentials of storage in the creation of secrets (tests).
#
# External sources (databases and Object storage, opt-in): create $DATACUBE_HOME/fontes-externas.env with, for example, DATACUBE_DATABASE_DESTINATIONS=[]
# and DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=true (one per line, no secrets). As long as the file exists, all up/down/status/backup uses the override
# connectors/database/compose.yaml; the gateway key and socket volume are created by themselves. Delete the file shuts down the module.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DIST_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
REPO_DIR=$(CDPATH= cd -- "$DIST_DIR/.." && pwd)
COMPOSE_FILE="$DIST_DIR/compose/compact.yaml"
PROFILE_FILE="$DIST_DIR/profiles/compact.json"

DATACUBE_HOME=${DATACUBE_HOME:-$REPO_DIR/.datacube}
DATACUBE_PROJECT=${DATACUBE_PROJECT:-datacube}

say() { printf '%s\n' "$*"; }
fail() { printf 'datacube: %s\n' "$*" >&2; exit 1; }

# Installation package (release.json): Images ready instead of build. Define RELEASE_MODE, progress, build_images and ensure_api_image.
. "$SCRIPT_DIR/release.sh"

# F1 Gate (DAT-37): Only defines functions; they use what this file defines below (dc, api_ready, export_environment...) when they are called.
. "$SCRIPT_DIR/gate.sh"

# ----------------------------------------------------------------------------------------------------------------
# Profile (doctor's limits): read from profiles/compact.json, the same source as the budget test.
# ---------------------------------------------------------------------------------------------------------------
profile_value() {
  sed -n "s/^[[:space:]]*\"$1\":[[:space:]]*\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}[[:space:]]*\$/\1/p" "$PROFILE_FILE" | head -n 1
}
REQ_VM_MIB=$(profile_value vmMemoryMiB)
REQ_RAM_MIB=$(profile_value hostAvailableRamMiB)
COMFORT_RAM_MIB=$(profile_value comfortRamMiB)
REQ_DISK_GIB=$(profile_value diskFreeGiB)
REQ_COMPOSE=$(profile_value composeMin)
DATACUBE_PORT=${DATACUBE_PORT:-$(profile_value port)}
# The project port and name come from the user environment and enter commands: only simple forms are accepted.
case $DATACUBE_PORT in
  ''|*[!0-9]*) fail "DATACUBE_PORT inválida: use só um número de 1024 a 65535." ;;
esac
{ [ "${#DATACUBE_PORT}" -le 5 ] && [ "$DATACUBE_PORT" -ge 1024 ] && [ "$DATACUBE_PORT" -le 65535 ]; } || fail "DATACUBE_PORT inválida: use só um número de 1024 a 65535."
[ ${#DATACUBE_PROJECT} -le 55 ] || fail "DATACUBE_PROJECT inválido: máximo de 55 caracteres (identidade estável do worker)."
case $DATACUBE_PROJECT in
  ''|[!a-z0-9]*|*[!a-z0-9_-]*) fail "DATACUBE_PROJECT inválido: use letras minúsculas, dígitos, - e _ (começando por letra ou dígito)." ;;
esac
[ -n "$REQ_VM_MIB" ] && [ -n "$REQ_RAM_MIB" ] && [ -n "$COMFORT_RAM_MIB" ] && [ -n "$REQ_DISK_GIB" ] && [ -n "$REQ_COMPOSE" ] && [ -n "$DATACUBE_PORT" ] || fail "profiles/compact.json incompleto"

# --------------------------------------------------------------------------------------------------------------------------------
# Address by which the browser opens Datacube. Default: http://127.0.0.1:<porta>, only on this computer.
# To open by another address (home network, Tailscale), create $DATACUBE_HOME/endereco.env with, for example:
#   DATACUBE_PUBLIC_URL=http://datacube.casa.exemplo:8470
#   DATACUBE_BIND=0.0.0.0 (optional; where port interface opens. Default: 0.0.0.0 with own address, 127.0.0.1 without)
# and turn up. Login, cookie and the identity issuer follow this address, and only it. Delete the file and run up goes back to default.
# The same variables in the environment are valid for an execution and win the file.
# ---------------------------------------------------------------------------------------------------------------
load_public_address() {
  address_file=$DATACUBE_HOME/endereco.env
  if [ -f "$address_file" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      line=$(printf '%s' "$line" | tr -d '\r')
      case $line in
        ''|'#'*) ;;
        DATACUBE_PUBLIC_URL=*) [ -n "${DATACUBE_PUBLIC_URL:-}" ] || DATACUBE_PUBLIC_URL=${line#*=} ;;
        DATACUBE_BIND=*) [ -n "${DATACUBE_BIND:-}" ] || DATACUBE_BIND=${line#*=} ;;
        *) fail "endereco.env: linha inválida ou variável não permitida (só DATACUBE_PUBLIC_URL e DATACUBE_BIND)." ;;
      esac
    done < "$address_file"
  fi
  DATACUBE_PUBLIC_URL=${DATACUBE_PUBLIC_URL:-http://127.0.0.1:$DATACUBE_PORT}
  DATACUBE_PUBLIC_URL=${DATACUBE_PUBLIC_URL%/}
  # Only schema, name (lowcase) or IPv4 and port: the value enters the nginx Host map and identity configuration.
  printf '%s' "$DATACUBE_PUBLIC_URL" | grep -Eq '^https?://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:[0-9]{1,5})?$' \
    || fail "DATACUBE_PUBLIC_URL inválido: use http(s)://nome-em-minusculas:porta ou http://IP:porta, sem caminho (ex.: http://datacube.casa.exemplo:$DATACUBE_PORT)."
  public_port=$(printf '%s' "$DATACUBE_PUBLIC_URL" | sed -n 's/^https\{0,1\}:\/\/[^:]*:\([0-9]*\)$/\1/p')
  if [ -n "$public_port" ]; then
    { [ "${#public_port}" -le 5 ] && [ "$public_port" -ge 1 ] && [ "$public_port" -le 65535 ]; } || fail "DATACUBE_PUBLIC_URL inválido: porta fora de 1 a 65535."
  fi
  public_host=$(printf '%s' "$DATACUBE_PUBLIC_URL" | sed 's/^https\{0,1\}:\/\///; s/:[0-9]*$//')
  if [ -z "${DATACUBE_BIND:-}" ]; then
    if [ "$public_host" = 127.0.0.1 ]; then DATACUBE_BIND=127.0.0.1; else DATACUBE_BIND=0.0.0.0; fi
  fi
  printf '%s' "$DATACUBE_BIND" | grep -Eq '^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$' \
    || fail "DATACUBE_BIND inválido: use um endereço IPv4 deste computador (ex.: 0.0.0.0 ou 127.0.0.1)."
  # Host exactly how the browser sends it: without the port when it is the pattern of the scheme.
  DATACUBE_PUBLIC_HOST=${DATACUBE_PUBLIC_URL#*://}
  case $DATACUBE_PUBLIC_URL in
    http://*:80) DATACUBE_PUBLIC_HOST=${DATACUBE_PUBLIC_HOST%:80}; DATACUBE_PUBLIC_URL=${DATACUBE_PUBLIC_URL%:80} ;;
    https://*:443) DATACUBE_PUBLIC_HOST=${DATACUBE_PUBLIC_HOST%:443}; DATACUBE_PUBLIC_URL=${DATACUBE_PUBLIC_URL%:443} ;;
  esac
  export DATACUBE_PUBLIC_URL DATACUBE_BIND
  unset address_file public_port public_host
}
load_public_address

# ----------------------------------------------------------------------------------------------------------------
# Measurements. Each probe_<name> prints a value or "unknown". With DATACUBE_DOCTOR_FACTS, the values come from the file.
# ---------------------------------------------------------------------------------------------------------------
probe_docker_present() { if command -v docker >/dev/null 2>&1; then echo yes; else echo no; fi; }
probe_docker_reachable() { if docker info >/dev/null 2>&1; then echo yes; else echo no; fi; }
probe_compose_version() {
  v=$(docker compose version --short 2>/dev/null || true)
  v=${v#v}
  echo "${v:-unknown}"
}
probe_vm_memory_mib() {
  b=$(docker info --format '{{.MemTotal}}' 2>/dev/null || true)
  case $b in ''|*[!0-9]*) echo unknown ;; *) echo $((b / 1048576)) ;; esac
}
probe_docker_arch() {
  a=$(docker info --format '{{.Architecture}}' 2>/dev/null || true)
  case $a in
    x86_64|amd64) echo amd64 ;;
    aarch64|arm64) echo arm64 ;;
    '') echo unknown ;;
    *) echo "$a" ;;
  esac
}
# Memory that the containers of this installation already occupy: in a restort or an update it becomes free again, then
# counts as available (without that, those who update with the installation on were always refused).
probe_own_used_mib() {
  ids=$(docker ps -q --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" 2>/dev/null) || { echo 0; return; }
  [ -n "$ids" ] || { echo 0; return; }
  # shellcheck disable=SC2086
  docker stats --no-stream --format '{{.MemUsage}}' $ids 2>/dev/null | awk '
    { v = $1; n = v + 0; u = v; sub(/^[0-9.]+/, "", u)
      if (u ~ /^G/) t += n * 1024; else if (u ~ /^M/) t += n; else if (u ~ /^K/ || u ~ /^k/) t += n / 1024 }
    END { printf "%d", t }'
}
probe_host_available_mib() {
  if [ -r /proc/meminfo ]; then
    free=$(awk '/^MemAvailable:/ { printf "%d", $2 / 1024 }' /proc/meminfo)
  elif command -v vm_stat >/dev/null 2>&1; then
    free=$(vm_stat | awk '/page size of/ { size = $8 } /^Pages (free|inactive|speculative):/ { gsub("\\.", "", $3); pages += $3 } END { if (size > 0) printf "%d", pages * size / 1048576; else print "unknown" }')
  else
    echo unknown; return
  fi
  case $free in ''|*[!0-9]*) echo unknown; return ;; esac
  own=$(probe_own_used_mib); case $own in ''|*[!0-9]*) own=0 ;; esac
  echo $((free + own))
}
probe_disk_free_gib() {
  p=$DATACUBE_HOME
  while [ ! -d "$p" ] && [ "$p" != "/" ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR == 2 { printf "%d", $4 / 1048576 }'
}
probe_port_busy() {
  if command -v bash >/dev/null 2>&1; then
    if bash -c "exec 3<>/dev/tcp/127.0.0.1/$DATACUBE_PORT" >/dev/null 2>&1; then echo yes; else echo no; fi
  elif command -v nc >/dev/null 2>&1; then
    if nc -z 127.0.0.1 "$DATACUBE_PORT" >/dev/null 2>&1; then echo yes; else echo no; fi
  else
    echo unknown
  fi
}
probe_port_ours() {
  ids=$(docker ps -q --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter "label=com.docker.compose.service=egress" --filter status=running 2>/dev/null || true)
  # Before the upgrade, the port may still belong to the gateway of the previous installation.
  if [ -z "$ids" ]; then ids=$(docker ps -q --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter "label=com.docker.compose.service=gateway" --filter status=running 2>/dev/null || true); fi
  if [ -n "$ids" ]; then echo yes; else echo no; fi
}
probe_os_kind() {
  case $(uname -s 2>/dev/null || echo unknown) in
    Darwin) echo macos ;;
    Linux) if grep -qi microsoft /proc/version 2>/dev/null; then echo wsl; else echo linux; fi ;;
    MINGW*|MSYS*|CYGWIN*) echo windows ;;
    *) echo unknown ;;
  esac
}
get_fact() {
  if [ -n "${DATACUBE_DOCTOR_FACTS:-}" ]; then
    v=$(sed -n "s/^$1=//p" "$DATACUBE_DOCTOR_FACTS" | head -n 1 | tr -d '\r')
    echo "${v:-unknown}"
  else
    "probe_$1"
  fi
}

is_number() { case $1 in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }
gib() { awk -v m="$1" 'BEGIN { printf "%.1f", m / 1024 }' | sed 's/\./,/'; }
# version_ge A B: A >= B comparing major.minor.patch.
version_ge() {
  a=$1; b=$2
  for i in 1 2 3; do
    x=$(echo "$a" | cut -d. -f"$i" | sed 's/[^0-9].*//'); y=$(echo "$b" | cut -d. -f"$i" | sed 's/[^0-9].*//')
    x=${x:-0}; y=${y:-0}
    if [ "$x" -gt "$y" ]; then return 0; fi
    if [ "$x" -lt "$y" ]; then return 1; fi
  done
  return 0
}

# ---------------------------------------------------------------------------------------------------------------
# doctor
# ---------------------------------------------------------------------------------------------------------------
HARD=0   # impediments that no option bypasses (without Docker, Ancient Compose, busy door)
SOFT=0   # insufficient resources (RAM, VM limit, disk): `up --force` takes the risk
note_ok() { printf '  [ok]       %s\n' "$*"; }
note_warn() { printf '  [aviso]    %s\n' "$*"; }
note_hard() { printf '  [RECUSADO] %s\n' "$*"; HARD=$((HARD + 1)); }
note_soft() { printf '  [RECUSADO] %s\n' "$*"; SOFT=$((SOFT + 1)); }

vm_suggestion() {
  case $(get_fact os_kind) in
    windows|wsl)
      say '             Sugestão (o Datacube não altera esta configuração): crie ou edite %UserProfile%\.wslconfig com'
      say '             as linhas "[wsl2]" e "memory=7GB", rode "wsl --shutdown" e abra o Docker Desktop de novo.' ;;
    macos)
      say '             Sugestão: no Docker Desktop, aumente "Memory" em Settings > Resources (4 GB ou mais).' ;;
    *)
      say '             O Docker no Linux usa a memória do próprio computador: libere memória e rode de novo.' ;;
  esac
}

doctor_run() {
  import_compute_environment
  assert_lakebase_port
  HARD=0; SOFT=0
  say "Verificando este computador para o perfil compacto (API, PostgreSQL, Polaris, SeaweedFS, coletor e gateway)..."

  present=$(get_fact docker_present)
  if [ "$present" != yes ]; then
    note_hard "Docker não encontrado. Instale o Docker Engine (Linux) ou o Docker Desktop (Windows e macOS) e rode de novo."
  else
    reachable=$(get_fact docker_reachable)
    if [ "$reachable" != yes ]; then
      note_hard "O Docker está instalado, mas não responde. Abra o Docker Desktop (ou inicie o serviço do Docker) e rode de novo."
    else
      note_ok "Docker responde."
      cv=$(get_fact compose_version)
      if [ "$cv" = unknown ]; then
        note_hard "Docker Compose não encontrado. O Datacube precisa do plugin Compose $REQ_COMPOSE ou mais novo (docker compose)."
      elif version_ge "$cv" "$REQ_COMPOSE"; then
        note_ok "Docker Compose $cv (mínimo $REQ_COMPOSE)."
      else
        note_hard "Docker Compose $cv é antigo demais: o Datacube precisa de $REQ_COMPOSE ou mais novo (recurso include). Atualize o Docker."
      fi
      vm=$(get_fact vm_memory_mib)
      if ! is_number "$vm"; then
        note_warn "Não consegui medir o teto de memória da VM do Docker."
      elif [ "$vm" -lt "$REQ_VM_MIB" ]; then
        note_soft "O Docker só pode usar $(gib "$vm") GiB de memória (teto da VM/WSL); o perfil compacto precisa de $(gib "$REQ_VM_MIB") GiB."
        vm_suggestion
      else
        note_ok "Teto de memória do Docker: $(gib "$vm") GiB (precisa de $(gib "$REQ_VM_MIB"))."
      fi
      arch=$(get_fact docker_arch)
      if [ "$arch" != amd64 ] && [ "$arch" != unknown ]; then
        note_warn "Arquitetura $arch: as imagens do perfil compacto estão certificadas só para linux/amd64."
      fi
    fi
  fi

  # F2 adds processes to F1: installation door already open does not dispense with the RAM conference.
  ram=$(get_fact host_available_mib)
  if ! is_number "$ram"; then
    note_warn "Não consegui medir a RAM disponível deste computador."
  elif [ "$ram" -lt "$REQ_RAM_MIB" ]; then
    note_soft "RAM disponível: $(gib "$ram") GiB; o perfil compacto precisa de pelo menos $(gib "$REQ_RAM_MIB") GiB livres. Feche programas pesados e rode de novo."
  elif [ "$ram" -lt "$COMFORT_RAM_MIB" ]; then
    note_warn "RAM disponível: $(gib "$ram") GiB: passa no requisito conservador (precisa de $(gib "$REQ_RAM_MIB")), mas sem folga (o confortável é 2 vezes o pico medido: $(gib "$COMFORT_RAM_MIB") GiB)."
  else
    note_ok "RAM disponível: $(gib "$ram") GiB (precisa de $(gib "$REQ_RAM_MIB"))."
  fi

  disk=$(get_fact disk_free_gib)
  if ! is_number "$disk"; then
    note_warn "Não consegui medir o espaço livre em disco."
  elif [ "$disk" -lt "$REQ_DISK_GIB" ]; then
    note_soft "Espaço livre em disco: $disk GiB; o perfil compacto precisa de pelo menos $REQ_DISK_GIB GiB (imagens, cache e dados)."
  else
    note_ok "Espaço livre em disco: $disk GiB (precisa de $REQ_DISK_GIB)."
  fi

  busy=$(get_fact port_busy)
  if [ "$busy" = yes ]; then
    if [ "$(get_fact port_ours)" = yes ]; then
      note_ok "Porta 127.0.0.1:$DATACUBE_PORT em uso por esta própria instalação."
    else
      note_hard "A porta 127.0.0.1:$DATACUBE_PORT está em uso por outro programa. Libere-a ou escolha outra com DATACUBE_PORT."
    fi
  elif [ "$busy" = no ]; then
    note_ok "Porta 127.0.0.1:$DATACUBE_PORT livre."
  else
    note_warn "Não consegui verificar a porta 127.0.0.1:$DATACUBE_PORT."
  fi

  if [ "$HARD" -gt 0 ]; then
    say "Resultado: RECUSADO ($HARD impedimento(s) que não dá para contornar)."
    return 1
  elif [ "$SOFT" -gt 0 ]; then
    say "Resultado: RECUSADO (recursos insuficientes). Use \"up --force\" só se aceitar o risco de lentidão ou falta de memória."
    return 1
  fi
  say "Resultado: APROVADO."
  return 0
}

# -----
# Installation
# ----------------------------------------------------------------------------------------------------------------
# DATACUBE_COMPOSE_EXTRA: an additional Compose file, only from the F1 gate (gate.sh): that's how the API starts to trust the test transmitter during the gate.
# External sources (DAT-78, DAT-145): connected when there is $DATACUBE_HOME/fontes-externas.env; see init_external_sources.
EXTERNAL_SOURCES_ON=0
# DAT-154 / DAT-171: expects a service to be healthy (within seconds in $3, standard 600 s), warning progress every minute. The dispatcher depends on
# socket-proxy and Polaris; with the Docker busy (as soon as built, backup or wsl --shutdown) both take a few minutes to respond.
# Use: wait_service_healthy <service> <description> <time> <motive>. Returns 0 if healthy, 1 if the deadline is over.
wait_service_healthy() {
  svc=$1; label=$2; limit=$3; reason=$4
  waited=0
  while :; do
    pid=$(dc ps -q "$svc" 2>/dev/null | head -n 1 || true)
    if [ -n "$pid" ]; then
      pstate=$(docker inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$pid" 2>/dev/null || true)
      case "$pstate" in "running healthy"|"running none") return 0 ;; esac
    fi
    [ "$waited" -lt "$limit" ] || return 1
    if [ "$waited" -gt 0 ] && [ $((waited % 60)) -eq 0 ]; then say "  aguardando $label ($reason; pode levar alguns minutos, prazo de ${limit} s)..."; fi
    sleep 5
    waited=$((waited + 5))
  done
}
wait_socket_proxy() { wait_service_healthy socket-proxy "o socket-proxy iniciar" "${DATACUBE_PROXY_TIMEOUT:-600}" "confere os volumes de runtime"; }
# DAT-171: Polaris takes 3 to 5 min to get healthy with the Docker disk under I/O pressure; the backup reconnect waits up to 10 min (DATACUBE_POLARIS_TIMEOUT).
wait_polaris() { wait_service_healthy polaris "o Polaris ficar saudável" "${DATACUBE_POLARIS_TIMEOUT:-600}" "catálogo Iceberg sob I/O lento"; }

# DAT-154: Up everything and hopes to be healthy. If you fail, wait for socket-proxy and try again (the dispatcher stays in Created while the
# proxy is not healthy and compose gives up). COMPOSE_RECOVERED=1 when the second attempt worked.
COMPOSE_RECOVERED=0
dc_up_all() {
  COMPOSE_RECOVERED=0
  init_lakebase_services || return 1
  if dc up -d --wait --wait-timeout 300 && [ -z "$(dc ps -a --status created -q 2>/dev/null)" ]; then return 0; fi
  say "Nem todos os serviços ficaram saudáveis a tempo; aguardando o proxy do Docker (até alguns minutos com o Docker ocupado)..."
  if ! wait_socket_proxy; then say "O proxy do Docker (socket-proxy) não ficou saudável no prazo."; return 1; fi
  if ! wait_polaris; then say "O Polaris não ficou saudável no prazo."; return 1; fi
  say "Proxy e Polaris saudáveis; subindo de novo o que ficou para trás (despachante)..."
  # A service that stayed in Created (the dispatcher, when the proxy took longer) is also flawed: the up does not say "ready" with it stopped.
  if dc up -d --wait --wait-timeout 300 && [ -z "$(dc ps -a --status created -q 2>/dev/null)" ]; then COMPOSE_RECOVERED=1; return 0; fi
  return 1
}

# Dev mode (opt-in, persistent): connected when there is $DATACUBE_HOME/modo-dev (`datacube dev on`). Checkout code is linked to
# API and dispatcher containers (compose/dev.yaml) and their images are only remade when DATACUBE_DEV_DEPS changes.
DEV_MODE_ON=0
init_dev_mode() {
  DEV_MODE_ON=0
  [ -f "$DATACUBE_HOME/modo-dev" ] || return 0
  release_refuse_dev
  command -v git >/dev/null 2>&1 || fail "modo dev: precisa do git para saber a versão do código e das dependências."
  git -C "$REPO_DIR" rev-parse --verify -q HEAD >/dev/null || fail "modo dev: $REPO_DIR não é um checkout git."
  # Dependencies = what enters the bottom layers of the images: npm manifests, Dockerfiles and adapters/ (Python locks, bundles).
  # Changed and uncommitted files also count (git status), never to use old dependencies.
  deps_paths="platform/package-lock.json platform/Dockerfile distribution/dispatcher.Dockerfile adapters :(glob)platform/**/package.json"
  # shellcheck disable=SC2086
  DATACUBE_DEV_DEPS=$( { git -C "$REPO_DIR" ls-files -s -- $deps_paths; git -C "$REPO_DIR" status --porcelain -- $deps_paths; } | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-12)
  DATACUBE_DEV_COMMIT=$(git -C "$REPO_DIR" rev-parse --short=12 HEAD)
  if [ -n "$(git -C "$REPO_DIR" status --porcelain -- platform workers adapters)" ]; then
    DATACUBE_DEV_COMMIT="$DATACUBE_DEV_COMMIT-$(git -C "$REPO_DIR" diff HEAD -- platform workers adapters | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-12)"
  fi
  # socket-proxy takes minutes to start: it only receives the hash of the code it loads (the same list of atualizar.sh), not commit it.
  proxy_paths="workers/dispatcher/src/proxy-main.ts workers/dispatcher/src/docker-proxy.ts workers/dispatcher/src/docker-policy.ts workers/dispatcher/src/compact.ts workers/dispatcher/src/profiles.ts workers/dispatcher/src/runtime-stamps.ts platform/contracts-ts/src/canonical.ts adapters"
  # shellcheck disable=SC2086
  DATACUBE_DEV_PROXY_CODE=$( { git -C "$REPO_DIR" ls-files -s -- $proxy_paths; git -C "$REPO_DIR" diff HEAD -- $proxy_paths; } | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-12)
  lakebase_paths="platform/installation/src/lakebase-connect.ts platform/backup/src/gate.ts platform/contracts-ts/src/patterns.ts"
  # shellcheck disable=SC2086
  DATACUBE_DEV_LAKEBASE_CODE=$( { git -C "$REPO_DIR" ls-files -s -- $lakebase_paths; git -C "$REPO_DIR" diff HEAD -- $lakebase_paths; } | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-12)
  DATACUBE_SOURCE_ROOT=$REPO_DIR
  # Mounting point of the node_modules volume within the read-only connected code: it must exist in checkout (ignored by git).
  mkdir -p "$REPO_DIR/platform/node_modules"
  export DATACUBE_DEV_DEPS DATACUBE_DEV_COMMIT DATACUBE_DEV_PROXY_CODE DATACUBE_DEV_LAKEBASE_CODE DATACUBE_SOURCE_ROOT
  DEV_MODE_ON=1
}

# Images of API and dispatcher already made for these dependencies? (datacube.dev-deps label, saved by dev.yaml in build)
dev_images_current() {
  dispatcher_image=datacube-dispatcher:local
  if [ "$EXTERNAL_SOURCES_ON" = 1 ]; then dispatcher_image=datacube-dispatcher-database:local; fi
  for image in datacube-api:local "$dispatcher_image"; do
    label=$(docker image inspect "$image" --format '{{index .Config.Labels "datacube.dev-deps"}}' 2>/dev/null || true)
    [ "$label" = "$DATACUBE_DEV_DEPS" ] || return 1
  done
  return 0
}

cmd_dev() {
  case "${1:-status}" in
    on) release_refuse_dev; mkdir -p "$DATACUBE_HOME"; : > "$DATACUBE_HOME/modo-dev"; say "Modo dev ligado: o próximo \"up\" liga o código de $REPO_DIR aos contêineres da API e do despachante." ;;
    off) rm -f "$DATACUBE_HOME/modo-dev"; say "Modo dev desligado: o próximo \"up\" volta a copiar o código para as imagens." ;;
    status) if [ -f "$DATACUBE_HOME/modo-dev" ]; then say "Modo dev: ligado ($REPO_DIR)."; dev_status_extra; else say "Modo dev: desligado."; fi ;;
    atualizar) cmd_dev_atualizar ;;
    vigiar) shift; cmd_dev_vigiar "${1:-}" ;;
    *) fail "uso: datacube dev on | off | status | atualizar | vigiar [iniciar | parar]" ;;
  esac
}

# Chip Apple (Docker arm64): The images of the compact profile are linux/amd64 and rotate emulated (Rosetta). Emulated, a process
# Node passes from memory limits measured in amd64 (runtime-register, 128 MB, died with 137 and no message on Mac). In this case the
# CLI generates $DATACUBE_HOME/compose-emulacao.yaml with triple of each services/*.yaml limit (minimum 384 MB) and puts it last
# on the Compose list. Teto is not a reserve: Docker VM only uses what processes ask for. DATACUBE_DOCKER_ARCH changes detection.
emulation_override() {
  arch=${DATACUBE_DOCKER_ARCH:-$(get_fact docker_arch)}
  [ "$arch" = arm64 ] || return 0
  out=$DATACUBE_HOME/compose-emulacao.yaml
  mkdir -p "$DATACUBE_HOME"
  {
    echo "# Generated by datacube.sh for amd64 emulation on arm64. Memory x3 (minimum 384m), CPU x4 (1 to 2)."
    echo "# Health checks use timeout x5 (minimum 15s), start_period x3 (minimum 60s) and retries x2 (minimum 12)."
    echo "services:"
    for f in "$DIST_DIR"/compose/services/*.yaml; do
      awk '
        function svc_line() { if (svc != last) { print "  " svc ":"; last = svc; hc_done = "" } }
        /^services:[[:space:]]*$/ { in_s = 1; next }
        /^[^[:space:]#]/ { in_s = 0; svc = ""; in_hc = 0 }
        in_s && /^  [A-Za-z0-9_.-]+:[[:space:]]*$/ { svc = $1; sub(/:$/, "", svc); in_hc = 0; next }
        in_s && svc != "" && /^    [^[:space:]]/ { in_hc = ($0 ~ /^    healthcheck:[[:space:]]*$/) }
        # The 256 MiB process limit prevents Iceberg from starting under Rosetta.
        # Two 512 MiB adapters fit within the emulated 1152 MiB dispatcher limit.
        in_s && svc == "dispatcher" && /^      DATACUBE_ADAPTER_MEMORY_BYTES:[[:space:]]*"268435456"[[:space:]]*$/ {
          svc_line()
          print "    environment:"
          print "      DATACUBE_ADAPTER_MEMORY_BYTES: \"536870912\""
          next
        }
        in_s && svc != "" && /^    (mem_limit|memswap_limit):[[:space:]]*[0-9]+[mMgG][[:space:]]*$/ {
          key = $1; v = $2; n = v + 0; u = v; sub(/^[0-9]+/, "", u)
          if (u == "g" || u == "G") n = n * 1024
          n = n * 3; if (n < 384) n = 384
          svc_line(); printf "    %s %dm\n", key, n; next
        }
        in_s && svc != "" && /^    cpus:[[:space:]]*[0-9.]+[[:space:]]*$/ {
          n = $2 * 4; if (n < 1) n = 1; if (n > 2) n = 2
          svc_line(); printf "    cpus: %.2f\n", n; next
        }
        in_s && svc != "" && in_hc && /^      (timeout|start_period):[[:space:]]*[0-9]+s[[:space:]]*$/ {
          key = $1; n = $2 + 0
          if (key == "timeout:") { n = n * 5; if (n < 15) n = 15 } else { n = n * 3; if (n < 60) n = 60 }
          svc_line(); if (hc_done != svc) { print "    healthcheck:"; hc_done = svc }
          printf "      %s %ds\n", key, n; next
        }
        in_s && svc != "" && in_hc && /^      retries:[[:space:]]*[0-9]+[[:space:]]*$/ {
          n = $2 * 2; if (n < 12) n = 12
          svc_line(); if (hc_done != svc) { print "    healthcheck:"; hc_done = svc }
          printf "      retries: %d\n", n; next
        }' "$f"
    done
  } > "$out.tmp"
  mv "$out.tmp" "$out"
  printf '%s' "$out"
}

dc() {
  if [ "${1:-}" = run ]; then
    for pc_snapshot_arg in "$@"; do
      if [ "$pc_snapshot_arg" = runtime-register ]; then write_platform_env_snapshot; break; fi
    done
  fi
  # The identity engine reads the configuration only when it starts: its digest causes Compose to recreate it when it changes.
  DATACUBE_IDP_CONFIG_DIGEST=""
  if [ -f "$DATACUBE_HOME/secrets/dex_config" ]; then
    DATACUBE_IDP_CONFIG_DIGEST=$( (sha256sum "$DATACUBE_HOME/secrets/dex_config" 2>/dev/null || shasum -a 256 "$DATACUBE_HOME/secrets/dex_config") | cut -d' ' -f1)
  fi
  export DATACUBE_IDP_CONFIG_DIGEST
  # The Datacube Database archiver is a long process and reads your scripts only when you start: their digest makes Compose recreate it when they change.
  DATACUBE_LAKEBASE_SCRIPTS_DIGEST=$( cat "$DIST_DIR/compose/config/lakebase-archiver.sh" "$DIST_DIR/compose/config/lakebase-pitr-restore.sh" 2>/dev/null | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-64)
  export DATACUBE_LAKEBASE_SCRIPTS_DIGEST
  emu=$(emulation_override)
  if [ "$EXTERNAL_SOURCES_ON" = 1 ] || [ "$DEV_MODE_ON" = 1 ] || [ "$LAKEBASE_MANAGED" = on ] || [ -n "$emu" ]; then
    # compact.yaml uses include and the override does not enter on it: explicit list of the same files (read from compact.yaml) + overrides.
    if [ -n "$emu" ]; then set -- -f "$emu" "$@"; fi
    if [ "$LAKEBASE_MANAGED" = on ]; then
      if [ "$DEV_MODE_ON" = 1 ]; then set -- -f "$DIST_DIR/compose/lakebase-dev.yaml" "$@"; fi
      set -- -f "$DIST_DIR/compose/lakebase.yaml" --profile lakebase "$@"
    fi
    if [ "$DEV_MODE_ON" = 1 ]; then set -- -f "$DIST_DIR/compose/dev.yaml" "$@"; fi
    if [ "$EXTERNAL_SOURCES_ON" = 1 ]; then set -- -f "$REPO_DIR/connectors/database/compose.yaml" "$@"; fi
    set -- $(sed -n 's/^[[:space:]]*-[[:space:]]*path:[[:space:]]*\([^[:space:]]*\).*/-f\n\1/p' "$COMPOSE_FILE" | sed 's#^services/#'"$DIST_DIR"'/compose/services/#') "$@"
    docker compose --project-name "$DATACUBE_PROJECT" "$@"
  elif [ -n "${DATACUBE_COMPOSE_EXTRA:-}" ]; then
    docker compose --project-name "$DATACUBE_PROJECT" -f "$COMPOSE_FILE" -f "$DATACUBE_COMPOSE_EXTRA" "$@"
  else
    docker compose --project-name "$DATACUBE_PROJECT" -f "$COMPOSE_FILE" "$@"
  fi
}

rand_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

export_environment() {
  import_compute_environment
  write_compute_configuration
  # Persistent list of this installation. The file contains only comma separated hosts.
  if [ -z "${DATACUBE_MODEL_CLOUD_HOSTS+x}" ] && [ -f "$DATACUBE_HOME/model-cloud-hosts" ]; then
    DATACUBE_MODEL_CLOUD_HOSTS=$(cat "$DATACUBE_HOME/model-cloud-hosts")
    export DATACUBE_MODEL_CLOUD_HOSTS
  fi
  # Local model (llama.cpp): same idea, each item host:porta.
  if [ -z "${DATACUBE_MODEL_LOCAL_HOSTS+x}" ] && [ -f "$DATACUBE_HOME/model-local-hosts" ]; then
    DATACUBE_MODEL_LOCAL_HOSTS=$(cat "$DATACUBE_HOME/model-local-hosts")
    export DATACUBE_MODEL_LOCAL_HOSTS
  fi
  export DATACUBE_HOME DATACUBE_PORT DATACUBE_PROJECT DATACUBE_PUBLIC_URL DATACUBE_BIND
  # Deleted ledger volume (DAT-35): external, outside backup and purge. Compose does not create external volume, so CLI creates it.
  DATACUBE_LEDGER_VOLUME=${DATACUBE_LEDGER_VOLUME:-${DATACUBE_PROJECT}_ledger}
  export DATACUBE_LEDGER_VOLUME
  ensure_ledger_volume "$DATACUBE_LEDGER_VOLUME"
  init_external_sources
  import_platform_env
  import_git_hosts
  init_dev_mode
  DATACUBE_VERSION=${DATACUBE_VERSION:-$(compute_version)}
  export DATACUBE_VERSION
  DATACUBE_API_IMAGE_ID=${DATACUBE_API_IMAGE_ID:-}
  export DATACUBE_API_IMAGE_ID
  # No certificate of origin embedded in the image: local ID is stable between identical builds (2nd up without change).
  BUILDX_NO_DEFAULT_ATTESTATIONS=1
  export BUILDX_NO_DEFAULT_ATTESTATIONS
}

# Git Hosts (DAT-248): $DATACUBE_HOME/git.env with the line DATACUBE_GIT_HOSTS=github.com,gitlab.com (host names, no secrets). The API receives the list and the egress-git
# gateway only lets these hosts pass on port 443. Without the file GitHub is worth. An explicitly empty list shuts down Git.
import_git_hosts() {
  file=$DATACUBE_HOME/git.env
  [ -f "$file" ] || return 0
  ghosts=
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      ''|'#'*) ;;
      DATACUBE_GIT_HOSTS=*) ghosts=${line#*=} ;;
      *) fail "git.env: linha inválida ou variável não permitida." ;;
    esac
  done < "$file"
  ghosts=$(printf '%s' "$ghosts" | tr -d ' \t\r')
  if [ -n "$ghosts" ] && ! printf '%s' "$ghosts" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(,[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+)*$'; then
    fail "git.env: DATACUBE_GIT_HOSTS deve ser uma lista de nomes de host separados por vírgula (sem IP, porta ou curinga)."
  fi
  DATACUBE_GIT_HOSTS=$ghosts
  export DATACUBE_GIT_HOSTS
}

# Module opt-in "external sources" (DAT-78, DAT-145), persistent: $DATACUBE_HOME/fontes-externas.env (NOME = value lines, no secrets;
# DATACUBE_DATABASE_DESTINATIONS only (default]), DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE (fake pattern), DATACUBE_CUSTOM_CONNECTORS (off standard). Delete the file turns off the module.
init_external_sources() {
  EXTERNAL_SOURCES_ON=0
  file=$DATACUBE_HOME/fontes-externas.env
  custom=off
  [ -f "$file" ] || return 0
  dest='[]'; priv=false
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      ''|'#'*) ;;
      DATACUBE_DATABASE_DESTINATIONS=*) dest=${line#*=} ;;
      DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=*) priv=${line#*=} ;;
      DATACUBE_CUSTOM_CONNECTORS=*) custom=${line#*=} ;;
      *) fail "fontes-externas.env: linha inválida ou variável não permitida." ;;
    esac
  done < "$file"
  case $priv in true|false) ;; *) fail "fontes-externas.env: DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE deve ser true ou false." ;; esac
  case $custom in on|off) ;; *) fail 'fontes-externas.env: DATACUBE_CUSTOM_CONNECTORS deve ser on ou off.' ;; esac
  DATACUBE_CUSTOM_CONNECTORS=$custom
  DATACUBE_DATABASE_DESTINATIONS=$dest
  DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=$priv
  DATACUBE_SOURCE_ROOT=$REPO_DIR
  if [ ! -f "$DATACUBE_HOME/secrets/database_egress_key" ]; then
    write_secret database_egress_key "$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  fi
  volume=${DATACUBE_PROJECT}_database_egress
  docker volume create "$volume" >/dev/null || fail "não consegui criar o volume $volume."
  mount=$(docker volume inspect "$volume" --format '{{.Mountpoint}}')
  case $mount in /*) ;; *) fail "fontes externas: o Docker precisa ser Linux (Mountpoint absoluto)." ;; esac
  DATACUBE_DATABASE_EGRESS_SOCKET_HOST=$mount/database-egress.sock
  export DATACUBE_CUSTOM_CONNECTORS DATACUBE_DATABASE_DESTINATIONS DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE DATACUBE_SOURCE_ROOT DATACUBE_DATABASE_EGRESS_SOCKET_HOST
  EXTERNAL_SOURCES_ON=1
}

# Platform configuration by .env (DAT-179 T7), equal to datacube.ps1: $DATACUBE_HOME/.env with NOME=value lines; DATACUBE_PLATFORM_* names only.
# runtime-register receives a protected file photo and takes the values to cofre/registro; .env wins and locks the field.
# Nothing is printed: just the count of variables read.
import_platform_env() {
  file=$DATACUBE_HOME/.env
  [ -f "$file" ] || return 0
  count=0
  while IFS= read -r line || [ -n "$line" ]; do
    line=$(printf '%s' "$line" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    case $line in ''|'#'*) continue ;; esac
    case $line in *=*) ;; *) fail ".env: linha inválida ou variável não permitida." ;; esac
    name=$(printf '%s' "${line%%=*}" | sed -e 's/[[:space:]]*$//')
    case $name in
      DATACUBE_PLATFORM_*) ;;
      *) fail ".env: linha inválida ou variável não permitida ($name)." ;;
    esac
    case $name in *[!A-Z0-9_]*) fail ".env: linha inválida ou variável não permitida ($name)." ;; esac
    value=$(printf '%s' "${line#*=}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    case $value in
      '"'*'"') value=${value#'"'}; value=${value%'"'} ;;
      "'"*"'") value=${value#"'"}; value=${value%"'"} ;;
    esac
    export "$name=$value"
    count=$((count + 1))
  done < "$file"
  if [ "$count" -gt 0 ]; then say "  .env: $count variáveis da configuração da plataforma lidas (valores não são exibidos)."; fi
}

write_platform_env_snapshot() {
  pc_snapshot_dir=$DATACUBE_HOME/secrets
  pc_snapshot_umask=$(umask)
  umask 077
  if ! mkdir -p "$pc_snapshot_dir" || ! chmod 0700 "$pc_snapshot_dir"; then
    umask "$pc_snapshot_umask"; fail 'não consegui proteger a configuração da plataforma.'
  fi
  pc_snapshot_tmp=$(mktemp "$pc_snapshot_dir/.platform-env.XXXXXX") || fail 'não consegui preparar a configuração protegida.'
  if ! env | sed -n 's/^\(DATACUBE_PLATFORM_[A-Z0-9_][A-Z0-9_]*\)=.*/\1/p' | sort -u | while IFS= read -r pc_snapshot_name; do
    [ "$pc_snapshot_name" != DATACUBE_PLATFORM_SECRET_ENV_FILE ] || continue
    # The marker prevents command replacement from removing new lines from the secret.
    pc_snapshot_value=$(printenv "$pc_snapshot_name" && printf '.') || continue
    pc_snapshot_value=${pc_snapshot_value%.}
    pc_snapshot_value=${pc_snapshot_value%?}
    printf '%s\000%s\000' "$pc_snapshot_name" "$pc_snapshot_value"
  done > "$pc_snapshot_tmp"; then
    rm -f "$pc_snapshot_tmp"; umask "$pc_snapshot_umask"; fail 'não consegui preparar a configuração protegida.'
  fi
  # dc can be called in `... || fail`, which shuts off errexit within functions.
  # Publication needs to explicitly refuse before starting Compose.
  if ! chmod 0444 "$pc_snapshot_tmp" || [ -d "$pc_snapshot_dir/platform_env" ] || ! mv -f "$pc_snapshot_tmp" "$pc_snapshot_dir/platform_env"; then
    rm -f "$pc_snapshot_tmp"; umask "$pc_snapshot_umask"; fail 'não consegui publicar a configuração protegida.'
  fi
  umask "$pc_snapshot_umask"
}

compute_version() {
  if [ "$RELEASE_MODE" = 1 ]; then release_version; return; fi
  base=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_DIR/platform/package.json" 2>/dev/null | head -n 1)
  sha=$(git -C "$REPO_DIR" rev-parse --short=7 HEAD 2>/dev/null || true)
  echo "${base:-0.0.0}-${sha:-local}"
}

ensure_database_secrets() {
  dir=$DATACUBE_HOME/secrets
  if [ -f "$dir/pg_superuser_password" ] && [ -f "$dir/app_password" ] && [ -f "$dir/app_database_url" ] && [ -f "$dir/admin_database_url" ]; then
    return 0
  fi
  # Volume of data from a previous installation without the secrets that created it: generating others would leave the database inaccessible.
  if docker volume inspect "${DATACUBE_PROJECT}_pgdata" >/dev/null 2>&1; then
    fail "existe o volume de dados ${DATACUBE_PROJECT}_pgdata, mas faltam os segredos em $dir. Restaure a pasta de segredos ou rode \"purge --yes\" para recomeçar (apaga os dados)."
  fi
  say "Gerando os segredos da instalação em $dir (fora do Git)..."
  old_umask=$(umask)
  umask 077
  mkdir -p "$dir"
  pg=$(rand_hex)
  app=$(rand_hex)
  # No end line break. The container reads through the bind of the file: 0444 files in a 0700 folder (only the owner enters).
  printf '%s' "$app" > "$dir/app_password"
  printf 'postgres://datacube_app:%s@postgres:5432/datacube' "$app" > "$dir/app_database_url"
  printf 'postgres://postgres:%s@postgres:5432/datacube' "$pg" > "$dir/admin_database_url"
  printf '%s' "$pg" > "$dir/pg_superuser_password"
  chmod 0444 "$dir/app_password" "$dir/app_database_url" "$dir/admin_database_url" "$dir/pg_superuser_password"
  chmod 0700 "$dir"
  umask "$old_umask"
}

# Two HMAC keys of identity (DAT-30): one signs the search cursors, another generates the policy version. The API rejects
# equal keys; each has 32 random bytes on base64. Generated file the file and only if they are missing, then an earlier installation
# wins the keys without touching the database secrets.
rand_base64() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }

ensure_key_files() {
  dir=$DATACUBE_HOME/secrets
  for name in cursor_key policy_key; do
    if [ ! -f "$dir/$name" ]; then
      old_umask=$(umask)
      umask 077
      mkdir -p "$dir"
      chmod 0700 "$dir"
      printf '%s' "$(rand_base64)" > "$dir/$name"
      chmod 0444 "$dir/$name"
      umask "$old_umask"
    fi
  done
}

# Storage (DAT-33): Polaris database password, realm root secret, Polaris S3 keys and API gateway, STS signature key
# and SeaweedFS IAM configuration (identities, roles, policies and STS) mounted from them. File file and only if
# missing, then a previous installation gains storage without touching the other secrets. s3_iam.json is recreated equal from the parts if it
# disappears. DATACUBE_STS_TOKEN_DURATION and DATACUBE_STS_MAX_SESSION (standard 15m and 1h) are only valid for breeding and are used for testing
# who need short temporary credentials (IC uses 60s).
write_secret() {
  old_umask=$(umask)
  umask 077
  mkdir -p "$DATACUBE_HOME/secrets"
  chmod 0700 "$DATACUBE_HOME/secrets"
  printf '%s' "$2" > "$DATACUBE_HOME/secrets/$1"
  chmod 0444 "$DATACUBE_HOME/secrets/$1"
  umask "$old_umask"
}

write_iam_config() {
  dir=$DATACUBE_HOME/secrets
  token_duration=${DATACUBE_STS_TOKEN_DURATION:-15m}
  max_session=${DATACUBE_STS_MAX_SESSION:-1h}
  case $token_duration in [0-9]*[smh]) ;; *) fail "DATACUBE_STS_TOKEN_DURATION inválida: use um número e s, m ou h (por exemplo 15m)." ;; esac
  case $max_session in [0-9]*[smh]) ;; *) fail "DATACUBE_STS_MAX_SESSION inválida: use um número e s, m ou h (por exemplo 1h)." ;; esac
  actions='"actions":["Read","List","Write","Tagging"]'
  trust='"trustPolicy":{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::000000000000:user/%s"},"Action":"sts:AssumeRole"}]}'
  old_umask=$(umask)
  umask 077
  tmp=$dir/s3_iam.json.tmp
  # shellcheck disable=SC2059
  printf '{"identities":[{"name":"datacube-polaris","credentials":[{"accessKey":"%s","secretKey":"%s"}],%s},{"name":"datacube-gateway","credentials":[{"accessKey":"%s","secretKey":"%s"}],%s}],"sts":{"tokenDuration":"%s","maxSessionLength":"%s","issuer":"datacube-sts","signingKey":"%s"},"roles":[{"roleName":"DatacubeWarehouse","roleArn":"arn:aws:iam::000000000000:role/DatacubeWarehouse",%s,"attachedPolicies":["DatacubeWarehouse"]},{"roleName":"DatacubeReader","roleArn":"arn:aws:iam::000000000000:role/DatacubeReader",%s,"attachedPolicies":["DatacubeReadOnly"]}],"policies":[{"name":"DatacubeWarehouse","document":{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:*"],"Resource":["arn:aws:s3:::datacube","arn:aws:s3:::datacube/warehouse/*"]}]}},{"name":"DatacubeReadOnly","document":{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::datacube/*"]}]}}]}
'     "$(cat "$dir/s3_polaris_access_key")" "$(cat "$dir/s3_polaris_secret_key")" "$actions"     "$(cat "$dir/s3_gateway_access_key")" "$(cat "$dir/s3_gateway_secret_key")" "$actions"     "$token_duration" "$max_session" "$(cat "$dir/sts_signing_key")"     "$(printf "$trust" datacube-polaris)" "$(printf "$trust" datacube-gateway)" > "$tmp"
  chmod 0444 "$tmp"
  mv -f "$tmp" "$dir/s3_iam.json"
  umask "$old_umask"
}

ensure_storage_files() {
  dir=$DATACUBE_HOME/secrets
  # The volume of the Polaris state saves the realm already prepared with the root secret: generating another after losing it would leave the catalog inaccessible.
  if [ ! -f "$dir/polaris_root_secret" ] && docker volume inspect "${DATACUBE_PROJECT}_polaris_state" >/dev/null 2>&1; then
    fail "existe o volume ${DATACUBE_PROJECT}_polaris_state (realm do Polaris já preparado), mas falta $dir/polaris_root_secret. Restaure o arquivo ou rode \"purge --yes\" para recomeçar (apaga os dados)."
  fi
  for name in polaris_db_password polaris_root_secret s3_polaris_access_key s3_polaris_secret_key s3_gateway_access_key s3_gateway_secret_key; do
    [ -f "$dir/$name" ] || write_secret "$name" "$(rand_hex)"
  done
  [ -f "$dir/sts_signing_key" ] || write_secret sts_signing_key "$(rand_base64)"
  [ -f "$dir/s3_iam.json" ] || write_iam_config
}

ensure_secrets() {
  ensure_browser_identity
  ensure_database_secrets
  ensure_f2_files
  ensure_key_files
  ensure_storage_files
  ensure_lakebase_secrets
}

write_installation_info() {
  file=$DATACUBE_HOME/installation.json
  # Mounted in the API for read only; created here for Docker not to create it on root name.
  mkdir -p "$DATACUBE_HOME/updates"
  id=''; at=''
  if [ -f "$file" ]; then
    id=$(sed -n 's/.*"installationId":"\([^"]*\)".*/\1/p' "$file" | head -n 1)
    at=$(sed -n 's/.*"installedAt":"\([^"]*\)".*/\1/p' "$file" | head -n 1)
  fi
  [ -n "$id" ] || id="inst-$(rand_hex | cut -c1-16)"
  [ -n "$at" ] || at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  tmp=$file.tmp
  printf '{"installationId":"%s","installedAt":"%s","version":"%s","profile":"compact"}\n' "$id" "$at" "$DATACUBE_VERSION" > "$tmp"
  chmod 0444 "$tmp"
  mv -f "$tmp" "$file"
}

api_ready() {
  dc exec -T api node -e "fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1
}

# DAT-188: nginx only reads the configuration when starting; the new file mounted on the container is not worth up to a reload. Choose: validate with `nginx
# -t` (in a disposable container with new configuration, same image and networks) and then `nginx -s reload` in the air gateway only. If validation fails,
# nothing is touched and the gateway follows with the previous configuration. Recreating the container (hash no environment) would knock down the gateway for a few
# seconds and, with invalid configuration, would leave it in a restart loop; the reload does not have these two problems. The applied hash is in $DATACUBE_HOME/gateway-conf.sha.
sha256_stdin() { sha256sum 2>/dev/null || shasum -a 256; }
gateway_conf_hash() {
  { cat "$REPO_DIR/distribution/compose/config/nginx.conf" 2>/dev/null; echo ---; cat "$DATACUBE_HOME/gateway-origin.conf" 2>/dev/null; } | sha256_stdin | cut -c1-12
}
assert_gateway_config_valid() {
  dc run --rm --no-deps -T --entrypoint nginx gateway -t || fail "a configuração nova do gateway (nginx.conf) é inválida; o gateway no ar segue com a anterior e nada foi alterado."
}
sync_gateway_config() {
  [ -n "$(dc ps -q gateway 2>/dev/null || true)" ] || return 0   # no container: compose creates with current configuration
  gw_hash=$(gateway_conf_hash)
  gw_old=$(cat "$DATACUBE_HOME/gateway-conf.sha" 2>/dev/null || true)
  [ "$gw_old" != "$gw_hash" ] || return 0
  say "Configuração do gateway mudou: validando (nginx -t) e recarregando..."
  assert_gateway_config_valid
  # If the file mounted on the container is not the one on the disk (old mount), it recreates instead of reloading.
  gw_mounted=$(dc exec -T gateway sha256sum /etc/nginx/nginx.conf 2>/dev/null | cut -d' ' -f1 || true)
  gw_disk=$(sha256_stdin < "$REPO_DIR/distribution/compose/config/nginx.conf" | cut -d' ' -f1)
  if [ -n "$gw_mounted" ] && [ "$gw_mounted" != "$gw_disk" ]; then
    say "  o arquivo montado difere do disco: recriando só o gateway (configuração já validada)."
    dc up -d --no-deps --force-recreate --wait --wait-timeout 60 gateway || fail "o gateway não voltou saudável (veja \"datacube logs gateway\")."
  else
    dc exec -T gateway nginx -s reload || fail "o nginx não recarregou a configuração (veja \"datacube logs gateway\")."
  fi
  dc exec -T gateway wget -q -O /dev/null http://127.0.0.1:8080/gateway-health >/dev/null 2>&1 || fail "o gateway não respondeu à saúde depois de recarregar (veja \"datacube logs gateway\")."
  printf '%s
' "$gw_hash" > "$DATACUBE_HOME/gateway-conf.sha"
}

cmd_up() {
  force=0
  for arg in "$@"; do
    case $arg in
      --force) force=1 ;;
      *) fail "opção desconhecida para up: $arg" ;;
    esac
  done
  if ! doctor_run; then
    if [ "$HARD" -gt 0 ] || [ "$force" -ne 1 ]; then exit 1; fi
    say "Seguindo com --force: o risco de falta de memória ou disco é seu."
  fi
  mkdir -p "$DATACUBE_HOME"
  gate_warn_leftover
  # A backup or one up at a time in this folder: the backup to the API and the up it goes up.
  if [ "${HOLDING_LOCK:-0}" != 1 ]; then acquire_operation_lock up; trap release_operation_lock EXIT; fi
  up_t0=$(date +%s)
  export_environment
  assert_apps_can_disable
  ensure_secrets
  write_installation_info

  if [ "$DEV_MODE_ON" = 1 ] && dev_images_current; then
    # Dev mode with the same dependencies: the code comes from checkout; API and dispatcher are not rebuilt.
    say "Modo dev ($DATACUBE_DEV_COMMIT): código ligado aos contêineres; construindo só gateway, identidade, porteiros e renderer de dashboards..."
    dc build --quiet gateway idp egress egress-notifications egress-git dashboard-renderer >/dev/null
  elif [ "$RELEASE_MODE" = 1 ]; then
    progress step download
    say "Baixando o Datacube $(release_version) (na primeira vez é a parte mais longa; o que já baixou fica)..."
    build_images
  else
    say "Construindo as imagens da API e do porteiro (rápido quando nada mudou)..."
    if [ "$EXTERNAL_SOURCES_ON" = 1 ]; then
      # The override builds datacube-dispatcher-database:local over datacube-dispatcher:local: the base leaves first without the override.
      docker compose --project-name "$DATACUBE_PROJECT" -f "$COMPOSE_FILE" build --quiet dispatcher >/dev/null || fail "falha ao construir a imagem base do dispatcher."
    fi
    dc build --quiet api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer >/dev/null
  fi
  # Dev mode: the screen is built on the computer (and the basemap copied from the gateway image) and is in a folder connected to the gateway.
  if [ "$DEV_MODE_ON" = 1 ]; then etapa tela init_dev_tela; fi
  DATACUBE_API_IMAGE_ID=$(docker image inspect datacube-api:local --format '{{.Id}}')
  export DATACUBE_API_IMAGE_ID

  # Order: PostgreSQL first; bootstrap creates the Polaris role and database; realm Polaris is prepared once; only then do the other services
  # go up (Polaris does not start without database and without realm); finally the catalog and the publisher's credentials.
  progress step database
  say "Subindo o PostgreSQL (na primeira vez baixa as imagens)..."
  dc up -d --wait --wait-timeout 300 postgres
  say "Aplicando as migrations, habilitando o login da aplicação e preparando o banco do Polaris..."
  dc run --rm -T bootstrap
  dc run --rm -T --no-deps runtime-init
  dc run --rm -T --no-deps runtime-register
  # Images pinned by digest: only download when there are no local ones.
  py_ref=python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49
  docker image inspect "$py_ref" >/dev/null 2>&1 || docker pull "$py_ref" >/dev/null
  # DAT-110: Runtime node-22 of Functions in TypeScript. Without it only these Functions fail; the rest of the installation follows.
  node_ref=node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9
  docker image inspect "$node_ref" >/dev/null 2>&1 || docker pull "$node_ref" >/dev/null || say "Aviso: não consegui baixar o runtime node-22 (Functions em TypeScript ficam indisponíveis até o próximo datacube up)."
  docker pull ghcr.io/ggml-org/whisper.cpp@sha256:9aed528c9436a6bc1cf18d9656e06f1c710bc8b3b8ef00c365dc793166d6d5e7 >/dev/null || say "Aviso: não consegui baixar o runtime de extração de mídia (extrações ficam indisponíveis até o próximo datacube up)."
  progress step catalog
  say "Preparando o realm do Polaris (só na primeira vez)..."
  dc run --rm -T polaris-bootstrap
  # In the previous installation, the gateway still publishes the local port. Updates only it before egress,
  # without starting the gateway chain -> api -> egress, for Docker to release the old publication first.
  gateway_ids=$(dc ps -q gateway)
  if [ -n "$gateway_ids" ]; then
    assert_gateway_config_valid
    say "Atualizando o gateway existente antes de transferir a porta ao porteiro..."
    dc up -d --no-deps gateway
  fi
  progress step services
  say "Subindo os demais serviços (na primeira vez baixa as imagens do Polaris e do SeaweedFS)..."
  dc_up_all || fail "os serviços não ficaram saudáveis (veja \"datacube status\" e \"datacube logs\")."
  sync_gateway_config
  say "Preparando o catálogo do Polaris e a credencial do publicador de snapshots..."
  dc run --rm -T storage-init

  progress step ready
  say "Aguardando a API ficar pronta (banco e migrations)..."
  wait_seconds=${DATACUBE_READY_TIMEOUT:-90}
  i=0
  until api_ready; do
    i=$((i + 1))
    if [ "$i" -ge $((wait_seconds / 2)) ]; then
      dc logs --tail 40 api >&2 || true
      fail "a API não ficou pronta em $wait_seconds segundos."
    fi
    sleep 2
  done
  if [ "$DEV_MODE_ON" = 1 ]; then save_dev_applied; fi
  say ""
  progress done "$DATACUBE_PUBLIC_URL"
  say "Up concluído em $(( $(date +%s) - up_t0 )) s."
  say "Datacube pronto: $DATACUBE_PUBLIC_URL"
  say "  saúde:     $DATACUBE_PUBLIC_URL/healthz e /readyz"
  say "  instalação: $DATACUBE_PUBLIC_URL/v1/installation"
  say "Os dados ficam em volumes do Docker (${DATACUBE_PROJECT}_*). \"down\" os preserva; segredos em $DATACUBE_HOME/secrets."
}

cmd_down() {
  export_environment
  dc down --remove-orphans
  say "Parado. Os dados foram preservados nos volumes do Docker; rode \"up\" para voltar."
}

cmd_status() {
  export_environment
  gate_warn_leftover
  dc ps -a
  ids=$(dc ps -q 2>/dev/null || true)
  if [ -n "$ids" ]; then
    say ""
    # shellcheck disable=SC2086
    docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.CPUPerc}}' $ids
  fi
  say ""
  if api_ready; then
    say "API pronta (banco e migrations aplicadas)."
    dc exec -T api node -e "fetch('http://127.0.0.1:8080/v1/installation').then(r=>r.ok?r.json():null).then(j=>{const fs=require('fs');if(j){console.log('estado: '+j.state+' | perfil: '+j.profile);for(const c of j.components)console.log('  '+c.name.padEnd(16)+c.health.padEnd(12)+c.version);return}const i=JSON.parse(fs.readFileSync(process.env.DATACUBE_INSTALLATION_FILE,'utf8'));console.log('versão: '+i.version+' | perfil: '+i.profile+' | estado: rode datacube login para ver a saúde de cada componente');for(const m of JSON.parse(fs.readFileSync(process.env.DATACUBE_IMAGES_LOCK_FILE,'utf8')).images)if(!m.transient&&m.service)console.log('  '+m.service.padEnd(16)+m.version)}).catch(()=>process.exit(1))" 2>/dev/null || true
  else
    say "API não está pronta."
    exit 1
  fi
}

cmd_logs() {
  export_environment
  dc logs --tail 200 "$@"
}

cmd_purge() {
  if [ "${1:-}" != "--yes" ]; then
    say "purge apaga os contêineres, os volumes de dados (${DATACUBE_PROJECT}_*) e os segredos em $DATACUBE_HOME."
    say "Isso não tem volta. Rode \"purge --yes\" para confirmar."
    exit 2
  fi
  case $DATACUBE_HOME in ''|/) fail "DATACUBE_HOME inválido" ;; esac
  # You only touch a folder that's Datacube: you need installation.json or PostgreSQL's secret.
  # Missing or empty folder passes (there are only containers and volumes to remove).
  # The folders that CLI itself creates silently (report and ledger-export of the restor, the lock) do not count as user files: a repeated purge, or after a
  # restorre that stopped early, passes.
  others=$(ls -A "$DATACUBE_HOME" 2>/dev/null | grep -Ev '^(report|ledger-export|updates|\.operacao\.lock)$' || true)
  if [ -d "$DATACUBE_HOME" ] && [ -n "$others" ] && [ ! -f "$DATACUBE_HOME/installation.json" ] && [ ! -f "$DATACUBE_HOME/secrets/pg_superuser_password" ]; then
    fail "DATACUBE_HOME ($DATACUBE_HOME) tem arquivos, mas nenhum marcador do Datacube (installation.json ou secrets/pg_superuser_password). Nada foi apagado."
  fi
  export_environment
  # If down fails, secrets remain: without them the volume of data would no longer have to be opened or redone.
  # The tool profile enters the down model: without it, volumes that only tools use (polaris_state, restore_gate) would remain after the purge.
  if ! dc --profile tools down --volumes --remove-orphans; then
    fail "o docker compose down falhou; nada foi apagado (segredos e arquivos continuam em $DATACUBE_HOME). Corrija o Docker e rode de novo."
  fi
  # Only the files that CLI itself creates; any other user file stays.
  for name in app_password app_database_url admin_database_url pg_superuser_password cursor_key policy_key polaris_db_password polaris_root_secret s3_polaris_access_key s3_polaris_secret_key s3_gateway_access_key s3_gateway_secret_key sts_signing_key s3_iam.json s3_iam.json.tmp dex_config dex_config.tmp idp_ca idp_server_key idp_server_cert idp_client_key idp_client_cert idp_legacy_users browser_setup_ticket browser_identity_initialized secret_key runtime_signing_key system_password system_database_url f2_initialized platform_env; do
    rm -f "$DATACUBE_HOME/secrets/$name"
  done
  remove_lakebase_secrets
  rm -f "$DATACUBE_HOME/installation.json" "$DATACUBE_HOME/installation.json.tmp" "$DATACUBE_HOME/gateway-origin.conf"
  rm -rf "$DATACUBE_HOME/.operacao.lock"
  # The reconciliation report and the empty folders that the restorate creates in the restored installation folder: without them the same project can be restored
  # again (restore refuses a folder with files). rmdir only takes empty folder: anything of the user gets.
  rm -f "$DATACUBE_HOME/report/reconciliation-report.json" "$DATACUBE_HOME/updates/status.json"
  rmdir "$DATACUBE_HOME/updates" 2>/dev/null || true
  rmdir "$DATACUBE_HOME/report" 2>/dev/null || true
  rmdir "$DATACUBE_HOME/ledger-export" 2>/dev/null || true
  rmdir "$DATACUBE_HOME/secrets" 2>/dev/null || true
  if docker volume inspect "$DATACUBE_LEDGER_VOLUME" >/dev/null 2>&1; then
    say "O volume do ledger de exclusão ($DATACUBE_LEDGER_VOLUME) foi MANTIDO de propósito: sem ele um restore de backup antigo traria de volta o que foi excluído. Para apagá-lo: docker volume rm $DATACUBE_LEDGER_VOLUME"
  fi
  rmdir "$DATACUBE_HOME" 2>/dev/null || true
  if [ -d "$DATACUBE_HOME/secrets" ]; then
    say "Aviso: restaram arquivos que não são do Datacube em $DATACUBE_HOME/secrets; não foram apagados."
  fi
  say "Instalação removida."
}

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

. "$SCRIPT_DIR/backup.sh"
. "$SCRIPT_DIR/restore.sh"
. "$SCRIPT_DIR/f2.sh"
. "$SCRIPT_DIR/browser.sh"
. "$SCRIPT_DIR/atualizar.sh"
. "$SCRIPT_DIR/compute-env.sh"

# DATACUBE_COMPOSE_EXTRA and DATACUBE_GATE_CLI have closed list (gate.sh): value outside of it is refused before any command.
gate_check_environment

command=${1:-help}
[ $# -gt 0 ] && shift
case $command in
  gate) cmd_gate "$@" ;;
  doctor) doctor_run ;;
  setup|launch) cmd_up; open_browser_setup ;;
  admin) cmd_admin "$@" ;;
  policy) cmd_policy "$@" ;;
  up) cmd_up "$@" ;;
  dev) cmd_dev "$@" ;;
  down) cmd_down ;;
  status) cmd_status ;;
  logs) cmd_logs "$@" ;;
  purge) cmd_purge "$@" ;;
  backup) cmd_backup "$@" ;;
  restore) cmd_restore "$@" ;;
  ledger-export) cmd_ledger_export "$@" ;;
  help|-h|--help) usage ;;
  *) usage >&2; exit 64 ;;
esac
