# Quick update of dev mode (parity with atualizar.ps1): `datacube dev atualizar` only applies what changed between the last commit applied and the
# HEAD of checkout; `datacube dev vigiar` does this alone when origin/main advances. Dot-sourced per datacube.sh (only defines functions).
# The applied state is in $DATACUBE_HOME/dev-aplicado (commit=, deps=, screen= lines).

applied_file() { echo "$DATACUBE_HOME/dev-aplicado"; }
applied_get() { sed -n "s/^$1=//p" "$(applied_file)" 2>/dev/null | head -n 1; }
save_dev_applied() {
  mkdir -p "$DATACUBE_HOME"
  printf 'commit=%s\ndeps=%s\ntela=%s\ncomputeOptions=%s\nem=%s\n' "$(git -C "$REPO_DIR" rev-parse HEAD)" "$DATACUBE_DEV_DEPS" "$(git -C "$REPO_DIR" rev-parse HEAD:frontend 2>/dev/null || true)" "${COMPUTE_OPTIONS:-off}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$(applied_file)"
}

# Step "name" command: executes and shows how much it took.
etapa() {
  nome=$1; shift
  t0=$(date +%s)
  "$@"
  say "  [etapa] $nome: $(( $(date +%s) - t0 )) s"
}

# Screen: build on computer (cli/tela.mjs) for $DATACUBE_HOME/tela, connected to the gateway by dev.yaml; /maps/ comes from the gateway image.
init_dev_tela() {
  tela=$DATACUBE_HOME/tela
  tree=$(git -C "$REPO_DIR" rev-parse HEAD:frontend 2>/dev/null || true)
  current=$(cat "$tela/.arvore" 2>/dev/null || true)
  if [ "${1:-}" = "--forcar" ] || [ "$current" != "$tree" ] || [ ! -f "$tela/index.html" ]; then
    command -v node >/dev/null 2>&1 || fail "modo dev: precisa do Node no computador para construir a tela."
    say "Construindo a tela no computador..."
    node "${DATACUBE_TELA_SCRIPT:-$SCRIPT_DIR/tela.mjs}" "$REPO_DIR" "$DATACUBE_HOME" || fail "a tela não foi construída (veja a mensagem acima); a versão anterior continua publicada."
    printf '%s' "$tree" > "$tela/.arvore"
  fi
  image_id=$(docker image inspect datacube-gateway:local --format '{{.Id}}' 2>/dev/null || true)
  maps_current=$(cat "$tela/.maps-imagem" 2>/dev/null || true)
  if [ -n "$image_id" ] && { [ "$maps_current" != "$image_id" ] || [ ! -d "$tela/maps" ]; }; then
    say "Copiando o basemap (/maps/) da imagem do gateway para a pasta da tela..."
    cid=$(docker create datacube-gateway:local) || fail "não consegui criar o contêiner temporário para copiar o basemap."
    rm -rf "$tela/maps"; mkdir -p "$tela/maps"
    if ! docker cp "$cid:/usr/share/nginx/html/maps/." "$tela/maps"; then docker rm -f "$cid" >/dev/null 2>&1 || true; fail "não consegui copiar o basemap da imagem do gateway."; fi
    docker rm -f "$cid" >/dev/null 2>&1 || true
    printf '%s' "$image_id" > "$tela/.maps-imagem"
  fi
}

wait_api_ready() {
  i=0
  while [ "$i" -lt $(( ${1:-90} / 2 )) ]; do
    api_ready && return 0
    i=$((i + 1)); sleep 2
  done
  return 1
}

# Sorts the files (one per line in $1). Defines PLAN_FULL (motive or empty), PLAN_MIGRATION, PLAN_RUNTIMES, PLAN_SERVER, PLAN_FRONT.
dev_plan() {
  PLAN_FULL=''; PLAN_MIGRATION=0; PLAN_GATEWAY=0; PLAN_RUNTIMES=0; PLAN_SERVER=0; PLAN_PROXY=0; PLAN_FRONT=0
  # socket-proxy reads the adapters and checks the GB of runtime volumes when starting (minutes): it is only recreated when what it loads has changed.
  for f in $1; do
    if printf '%s' "$f" | grep -Eq '^(workers/dispatcher/src/(proxy-main|docker-proxy|docker-policy|compact|profiles|runtime-stamps).ts|platform/contracts-ts/src/canonical.ts|adapters/)'; then PLAN_PROXY=1; fi
    if [ "$f" = distribution/compose/config/nginx.conf ]; then PLAN_GATEWAY=1  # DAT-188: only recharges the gateway nginx without complete up
    elif printf '%s' "$f" | grep -Eq '^distribution/compose/|(^|/)[^/]*Dockerfile$|^connectors/|^workers/dashboard-renderer/|^distribution/config/|^distribution/maps/|^distribution/gateway|^frontend/public/maps/|^platform/installation/src/(apps-origin|idp-configuration|idp-file-prepare|public-origin)\.ts$'; then
      [ -n "$PLAN_FULL" ] || PLAN_FULL="mudou $f (compose, Dockerfile, conector, configuração ou basemap)"
    elif printf '%s' "$f" | grep -Eq '^distribution/cli/|^distribution/test/|^distribution/README|^docs/|\.md$|^\.github/'; then :
    elif printf '%s' "$f" | grep -Eq '^platform/db/migrations/'; then PLAN_MIGRATION=1; PLAN_SERVER=1
    elif printf '%s' "$f" | grep -Eq '^(adapters/|workers/python/|workers/dispatcher/src/(runtime-init|runtime-register|profiles))'; then PLAN_RUNTIMES=1; PLAN_SERVER=1
    elif printf '%s' "$f" | grep -Eq '^(platform|workers)/'; then PLAN_SERVER=1
    elif printf '%s' "$f" | grep -Eq '^frontend/'; then PLAN_FRONT=1
    else PLAN_SERVER=1
    fi
  done
}

dev_server_recreate() {
  # Proxy first (has moved) and only then API and dispatcher together: one does not wait for the other to stop and climb.
  if [ "$PLAN_PROXY" = 1 ]; then
    dc up -d --no-deps socket-proxy || fail "o socket-proxy não subiu (veja \"datacube logs socket-proxy\")."
    wait_socket_proxy || fail "o socket-proxy não ficou saudável no prazo."
  fi
  dc up -d --no-deps --wait --wait-timeout 300 api dispatcher || fail "a API ou o despachante não subiram (veja \"datacube logs api\" e \"datacube logs dispatcher\")."
  [ -z "$(dc ps -a --status created -q 2>/dev/null)" ] || fail "algum serviço ficou em Created."
  wait_api_ready 90 || { dc logs --tail 40 api >&2 || true; fail "a API não ficou pronta em 90 segundos."; }
}
dev_backup_step() {
  release_operation_lock
  out=$("$SCRIPT_DIR/datacube.sh" backup 2>&1) && code=0 || code=$?
  printf '%s\n' "$out" | sed 's/^/    /'
  acquire_operation_lock dev-atualizar
  # Code 3 = valid package, only the reconnect failed; it is redone ahead after migrations.
  if [ "$code" -ne 0 ] && [ "$code" -ne 3 ]; then fail "o backup antes da migration falhou (código $code); nada foi alterado."; fi
  dc up -d --wait --wait-timeout 300 postgres || fail "o PostgreSQL não ficou saudável."
  dc run --rm -T bootstrap || fail "o bootstrap (migrations) falhou."
}
dev_runtimes_step() {
  dc run --rm -T --no-deps runtime-init || fail "não foi possível preparar o runtime do worker."
  dc run --rm -T --no-deps runtime-register || fail "não foi possível registrar o motor e pool compactos."
}

cmd_dev_atualizar() {
  total0=$(date +%s)
  mkdir -p "$DATACUBE_HOME"
  acquire_operation_lock dev-atualizar
  trap release_operation_lock EXIT
  export_environment
  [ "$DEV_MODE_ON" = 1 ] || fail "a atualização rápida exige o modo dev ligado (rode \"datacube dev on\" e um \"up --force\")."
  head=$(git -C "$REPO_DIR" rev-parse HEAD)
  applied=$(applied_get commit)
  applied_compute=$(applied_get computeOptions)
  applied_compute=${applied_compute:-off}
  full=''
  if [ -z "$applied" ]; then full="não há registro do último commit aplicado"
  elif ! git -C "$REPO_DIR" cat-file -e "$applied^{commit}" 2>/dev/null; then full="o commit aplicado ($(echo "$applied" | cut -c1-12)) não existe neste checkout"
  elif [ "$(applied_get deps)" != "$DATACUBE_DEV_DEPS" ]; then full="as dependências mudaram (hash DATACUBE_DEV_DEPS)"
  elif [ "$applied_compute" != "$COMPUTE_OPTIONS" ]; then full="mudou a configuração persistente de Apps (compute.env)"
  elif ! service_running api; then full="a instalação não está no ar"
  fi
  files=''
  if [ -z "$full" ]; then
    files=$(git -C "$REPO_DIR" diff --name-only "$applied" "$head")
    dev_plan "$files"
    full=$PLAN_FULL
  fi
  if [ -n "$full" ]; then
    say "Atualização rápida não serve: $full. Fazendo o up completo."
    HOLDING_LOCK=1 cmd_up --force
    say "Atualização concluída (up completo) em $(( $(date +%s) - total0 )) s."
    return 0
  fi
  nfiles=$(printf '%s\n' "$files" | grep -c . || true)
  resumo=''
  [ "$PLAN_MIGRATION" = 1 ] && resumo="$resumo migration"
  [ "$PLAN_GATEWAY" = 1 ] && resumo="$resumo gateway"
  [ "$PLAN_RUNTIMES" = 1 ] && resumo="$resumo runtimes"
  [ "$PLAN_SERVER" = 1 ] && resumo="$resumo servidor"
  [ "$PLAN_FRONT" = 1 ] && resumo="$resumo tela"
  say "Atualização rápida $(echo "$applied" | cut -c1-12) -> $(echo "$head" | cut -c1-12): $nfiles arquivo(s) alterado(s);${resumo:- nada que exija ação}."
  ensure_lakebase_secrets # idempotent: guarantees the secret of PITR (lakebase_pitr_password) before recreating the Datacube Database
  init_lakebase_services || fail 'o Datacube Database gerenciado não ficou saudável; atualização não foi concluída.'
  if [ "$PLAN_MIGRATION" = 1 ]; then etapa "backup e migrations" dev_backup_step; fi
  if [ "$PLAN_RUNTIMES" = 1 ]; then etapa "runtime-init e runtime-register" dev_runtimes_step; fi
  if [ "$PLAN_SERVER" = 1 ]; then etapa "recriar api, despachante e (se o código dele mudou) socket-proxy + readyz" dev_server_recreate; fi
  if [ "$PLAN_GATEWAY" = 1 ]; then etapa "gateway (nginx -t e reload)" sync_gateway_config; fi
  if [ "$PLAN_FRONT" = 1 ]; then etapa "tela (build no computador e publicação)" init_dev_tela; fi
  save_dev_applied
  say "Atualização concluída em $(( $(date +%s) - total0 )) s (commit $(echo "$head" | cut -c1-12))."
}

# -------------------------------------------------------------------------------------------------------------- Watchman:
# Every 60 seconds he looks at the checkout origin/main and, if advanced, applies the quick update.
# --------------------------------------------------------------------------------------------------------------
vigia_pid() {
  p=$(cat "$DATACUBE_HOME/vigia.pid" 2>/dev/null || true)
  if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo "$p"; fi
}
vigia_log() {
  mkdir -p "$DATACUBE_HOME/logs"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$DATACUBE_HOME/logs/vigia-$(date +%Y%m%d).log"
}
cmd_dev_vigiar() {
  case "${1:-rodar}" in
    parar)
      p=$(vigia_pid)
      if [ -n "$p" ]; then kill "$p"; rm -f "$DATACUBE_HOME/vigia.pid"; say "Vigia parado (pid $p)."; else rm -f "$DATACUBE_HOME/vigia.pid"; say "O vigia não estava ligado."; fi ;;
    iniciar)
      if [ -n "$(vigia_pid)" ]; then say "O vigia já está ligado."; return 0; fi
      mkdir -p "$DATACUBE_HOME/logs"
      nohup "$SCRIPT_DIR/datacube.sh" dev vigiar >/dev/null 2>&1 &
      say "Vigia ligado em segundo plano (pid $!); log em $DATACUBE_HOME/logs. Para desligar: datacube dev vigiar parar." ;;
    rodar)
      [ -f "$DATACUBE_HOME/modo-dev" ] || fail "o vigia exige o modo dev ligado."
      [ -z "$(vigia_pid)" ] || fail "já existe um vigia ligado nesta pasta (datacube dev vigiar parar)."
      mkdir -p "$DATACUBE_HOME"
      printf '%s' "$$" > "$DATACUBE_HOME/vigia.pid"
      trap 'rm -f "$DATACUBE_HOME/vigia.pid"; vigia_log "vigia encerrado"' EXIT
      interval=${DATACUBE_VIGIA_INTERVALO:-60}
      vigia_log "vigia ligado (pid $$, checkout $REPO_DIR, intervalo ${interval}s)"
      last_fail=''; last_fail_at=0; last_note=''
      # DAT-170: an update that failed that commit only repeats with new commit or after 30 min; the warning comes out once, not every cycle.
      while :; do
        git -C "$REPO_DIR" fetch origin main --quiet >/dev/null 2>&1 || true
        remote=$(git -C "$REPO_DIR" rev-parse origin/main 2>/dev/null || true)
        applied=$(applied_get commit)
        now=$(date +%s)
        if [ -n "$remote" ] && [ "$remote" != "$applied" ] && [ "$last_fail" = "$remote" ] && [ $((now - last_fail_at)) -lt 1800 ]; then
          note="espera:$remote"
          if [ "$last_note" != "$note" ]; then vigia_log "a atualização de $(echo "$remote" | cut -c1-12) falhou; espero um commit novo ou 30 min (até $(date -d "@$((last_fail_at + 1800))" '+%H:%M' 2>/dev/null || echo mais tarde)) antes de tentar de novo."; last_note=$note; fi
        elif [ -n "$remote" ] && [ "$remote" != "$applied" ]; then
          if [ -n "$(git -C "$REPO_DIR" status --porcelain --untracked-files=no)" ]; then note="sujo:$remote"; [ "$last_note" = "$note" ] || vigia_log "origin/main avançou, mas o checkout tem alterações não commitadas; aguardando."; last_note=$note
          elif [ -d "$DATACUBE_HOME/.operacao.lock" ]; then note="trava:$remote"; [ "$last_note" = "$note" ] || vigia_log "origin/main avançou, mas há outra operação em andamento; aguardando."; last_note=$note
          else
            last_note=''
            vigia_log "origin/main avançou: $(echo "$remote" | cut -c1-12); aplicando"
            [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$remote" ] || git -C "$REPO_DIR" checkout --detach origin/main --quiet
            # New CLI process of the checkout itself, to already use the new code.
            out=$("$REPO_DIR/distribution/cli/datacube.sh" dev atualizar 2>&1) && code=0 || code=$?
            printf '%s\n' "$out" | while IFS= read -r l; do vigia_log "  $l"; done
            vigia_log "atualização terminou com código $code em $(( $(date +%s) - now )) s"
            if [ "$code" -ne 0 ]; then last_fail=$remote; last_fail_at=$(date +%s); fi
          fi
        fi
        sleep "$interval"
      done ;;
    *) fail "uso: datacube dev vigiar [iniciar | parar]" ;;
  esac
}
dev_status_extra() {
  a=$(applied_get commit); h=$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || true)
  if [ -n "$a" ]; then at=$(echo "$a" | cut -c1-12); else at='nenhum registrado'; fi
  say "Commit aplicado: $at (checkout em $(echo "$h" | cut -c1-12))."
  v=$(vigia_pid)
  if [ -n "$v" ]; then say "Vigia: ligado (pid $v)."; else say "Vigia: desligado."; fi
}
