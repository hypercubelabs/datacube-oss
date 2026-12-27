# Persistent public computer setting; no secret and no Docker start.
APPS_PROCESS_SETTING=${DATACUBE_APPS:-off}
LAKEBASE_PROCESS_SETTING=${DATACUBE_LAKEBASE:-off}
LAKEBASE_PROCESS_PORT=${DATACUBE_LAKEBASE_PORT:-}
LAKEBASE_MANAGED=off
LAKEBASE_RESTORE_MANAGED=off
import_compute_environment() {
  apps_mode=$APPS_PROCESS_SETTING
  lakebase_mode=$LAKEBASE_PROCESS_SETTING
  lakebase_port=$LAKEBASE_PROCESS_PORT
  compute_seen=''
  apps_file=$DATACUBE_HOME/compute.env
  if [ -f "$apps_file" ]; then
    while IFS= read -r apps_line || [ -n "$apps_line" ]; do
      apps_line=$(printf '%s' "$apps_line" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
      case "$apps_line" in ''|'#'*) continue ;; esac
      case "$apps_line" in *=*) ;; *) fail 'compute.env: formato não permitido; segredos não são aceitos.' ;; esac
      compute_key=$(printf '%s' "${apps_line%%=*}" | sed 's/[[:space:]]*$//')
      compute_value=$(printf '%s' "${apps_line#*=}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
      case " $compute_seen " in *" $compute_key "*) fail 'compute.env: opção repetida.' ;; esac
      case "$compute_key" in
        DATACUBE_APPS) apps_mode=$compute_value ;;
        DATACUBE_LAKEBASE) lakebase_mode=$compute_value ;;
        DATACUBE_LAKEBASE_PORT) lakebase_port=$compute_value ;;
        *) fail 'compute.env: variável não permitida; segredos não são aceitos.' ;;
      esac
      compute_seen="$compute_seen $compute_key"
    done < "$apps_file"
  fi
  case "$apps_mode" in on|off) ;; *) fail 'DATACUBE_APPS: use on ou off.' ;; esac
  case "$lakebase_mode" in on|off) ;; *) fail 'DATACUBE_LAKEBASE: use on ou off.' ;; esac
  if [ -z "$lakebase_port" ]; then
    if [ "$DATACUBE_PORT" -le 65532 ]; then lakebase_port=$((DATACUBE_PORT + 3));else lakebase_port=5433;fi
  fi
  case "$lakebase_port" in ''|0*|*[!0-9]*) fail 'DATACUBE_LAKEBASE_PORT inválida.' ;; esac
  [ "${#lakebase_port}" -le 5 ] && [ "$lakebase_port" -le 65535 ] && [ "$lakebase_port" != "$DATACUBE_PORT" ] || fail 'DATACUBE_LAKEBASE_PORT: use outra porta, de 1 a 65535.'
  LAKEBASE_MANAGED=off
  if [ "$lakebase_mode" = on ] || [ "$LAKEBASE_RESTORE_MANAGED" = on ] || [ -f "$DATACUBE_HOME/secrets/lakebase_initialized" ]; then LAKEBASE_MANAGED=on; fi
  lakebase_memory=$(profile_value lakebaseMemoryMiB)
  lakebase_ingress=$(profile_value lakebaseIngressMemoryMiB)
  lakebase_archiver=$(profile_value lakebaseArchiverMemoryMiB)
  [ "$lakebase_memory" = 256 ] && [ "$lakebase_ingress" = 64 ] && [ "$lakebase_archiver" = 128 ] || fail 'orçamento compacto de Datacube Database inválido.'
  apps_memory=$(profile_value appsMemoryMiB)
  apps_count=$(profile_value appsMaxRunning)
  apps_cpu=$(profile_value appsNanoCpus)
  case "$apps_memory" in ''|*[!0-9]*) fail 'orçamento compacto de Apps inválido.' ;; esac
  [ "$apps_memory" = 256 ] && [ "$apps_count" = 1 ] && [ "$apps_cpu" = 1000000000 ] || fail 'orçamento compacto de Apps inválido.'
  DATACUBE_APPS=$apps_mode
  DATACUBE_APPS_MEMORY_BYTES=$((apps_memory * 1048576))
  DATACUBE_APPS_MAX_RUNNING=$apps_count
  DATACUBE_APPS_NANO_CPUS=$apps_cpu
  export DATACUBE_APPS DATACUBE_APPS_MEMORY_BYTES DATACUBE_APPS_MAX_RUNNING DATACUBE_APPS_NANO_CPUS
  DATACUBE_LAKEBASE=$lakebase_mode
  DATACUBE_LAKEBASE_PORT=$lakebase_port
  DATACUBE_LAKEBASE_MANAGED=$LAKEBASE_MANAGED
  DATACUBE_LAKEBASE_ADMIN_URL_FILE=''
  [ "$lakebase_mode" != on ] || DATACUBE_LAKEBASE_ADMIN_URL_FILE=/run/secrets/lakebase_admin_url
  export DATACUBE_LAKEBASE DATACUBE_LAKEBASE_PORT DATACUBE_LAKEBASE_MANAGED DATACUBE_LAKEBASE_ADMIN_URL_FILE
  # WAL Teto that a logical replication slot (Datacube Database CDF) can retain, in GiB: a stopped slot never fills the disk (max_slot_wal_keep_size).
  DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB=${DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB:-1}
  case "$DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB" in [1-9]|[1-9][0-9]|[1-9][0-9][0-9]) ;; *) fail 'DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB inválido: use um inteiro de 1 a 999 (GiB).' ;; esac
  export DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB
  apps_extra=0
  [ "$apps_mode" != on ] || apps_extra=$((apps_memory * apps_count))
  [ "$LAKEBASE_MANAGED" != on ] || apps_extra=$((apps_extra + lakebase_memory + lakebase_ingress + lakebase_archiver))
  REQ_VM_MIB=$(( $(profile_value vmMemoryMiB) + apps_extra ))
  REQ_RAM_MIB=$(( $(profile_value hostAvailableRamMiB) + (apps_extra * 5 + 3) / 4 ))
  COMFORT_RAM_MIB=$(( $(profile_value comfortRamMiB) + apps_extra * 2 ))
  COMPUTE_OPTIONS=off
  [ "$apps_mode" != on ] || COMPUTE_OPTIONS="on/$apps_memory/$apps_cpu/$apps_count"
  [ "$LAKEBASE_MANAGED" != on ] || COMPUTE_OPTIONS="$COMPUTE_OPTIONS/lakebase/$lakebase_mode/$lakebase_memory/$lakebase_ingress/$lakebase_port"
}

write_compute_configuration() {
  mkdir -p "$DATACUBE_HOME"
  compute_managed=false
  [ "$LAKEBASE_MANAGED" != on ] || compute_managed=true
  printf '{"schema":1,"apps":"%s","lakebase":"%s","lakebaseManaged":%s}\n' "$DATACUBE_APPS" "$DATACUBE_LAKEBASE" "$compute_managed" > "$DATACUBE_HOME/compute-config.json"
}

ensure_lakebase_secrets() {
  [ "$LAKEBASE_MANAGED" = on ] || return 0
  lb_dir=$DATACUBE_HOME/secrets
  [ "${1:-}" != existing ] || [ -f "$lb_dir/lakebase_initialized" ] || fail 'Datacube Database ainda não foi preparado; execute up antes de fazer backup. Nenhum serviço foi parado.'
  if [ -f "$lb_dir/lakebase_initialized" ]; then
    for lb_name in lakebase_superuser_password lakebase_admin_password lakebase_admin_url; do
      [ -s "$lb_dir/$lb_name" ] || fail 'segredo Datacube Database ausente; restaure as chaves originais, sem gerar outra identidade.'
    done
  else
    if docker volume inspect "${DATACUBE_PROJECT}_lakebase_data" >/dev/null 2>&1; then fail 'volume Datacube Database existente sem marcador de identidade; restaure as chaves originais.'; fi
    for lb_name in lakebase_superuser_password lakebase_admin_password; do
      [ -f "$lb_dir/$lb_name" ] || write_secret "$lb_name" "$(rand_hex)"
    done
    lb_password=$(cat "$lb_dir/lakebase_admin_password")
    [ -f "$lb_dir/lakebase_admin_url" ] || write_secret lakebase_admin_url "postgres://datacube_lakebase:$lb_password@lakebase:5432/postgres"
    write_secret lakebase_initialized 1
  fi
  # Backup base role password (PITR): is not data identity; if missing (previous installation), now generates and bootstrap applies it.
  [ -s "$lb_dir/lakebase_pitr_password" ] || write_secret lakebase_pitr_password "$(rand_hex)" || fail 'não foi possível gravar o segredo Datacube Database do PITR; o compose não sobe sem ele. Confira permissões e espaço.'
  [ -s "$lb_dir/lakebase_pitr_loader_password" ] || write_secret lakebase_pitr_loader_password "$(rand_hex)" || fail 'não foi possível gravar o segredo Datacube Database da carga do PITR; o compose não sobe sem ele. Confira permissões e espaço.'
  # Datacube Database CDF role password (logical replication): same default, generated here on all paths (up, update, backup, restor).
  [ -s "$lb_dir/lakebase_cdf_password" ] || write_secret lakebase_cdf_password "$(rand_hex)" || fail 'não foi possível gravar o segredo Datacube Database do CDF; o compose não sobe sem ele. Confira permissões e espaço.'
  lb_password=$(cat "$lb_dir/lakebase_admin_password")
  case "$lb_password" in ''|*[!a-f0-9]*) fail 'configuração privada Datacube Database divergente.' ;; esac
  [ "${#lb_password}" = 64 ] && [ "$(cat "$lb_dir/lakebase_admin_url")" = "postgres://datacube_lakebase:$lb_password@lakebase:5432/postgres" ] || fail 'configuração privada Datacube Database divergente; restaure as chaves gerenciadas.'
}

init_lakebase_services() {
  [ "$LAKEBASE_MANAGED" = on ] || return 0
  assert_lakebase_port
  dc up -d --wait --wait-timeout 300 lakebase || return 1
  dc run --rm -T --no-deps lakebase-bootstrap || return 1
  dc up -d --no-deps --wait --wait-timeout 60 lakebase-connect
}

assert_lakebase_port() {
  [ "$LAKEBASE_MANAGED" = on ] || return 0
  lb_busy=$(DATACUBE_PORT=$DATACUBE_LAKEBASE_PORT probe_port_busy)
  [ "$lb_busy" != no ] || return 0
  lb_ids=$(docker ps -q --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter label=com.docker.compose.service=lakebase-connect --filter "publish=$DATACUBE_LAKEBASE_PORT") || fail 'não foi possível conferir a porta Datacube Database.'
  [ "$lb_busy" = yes ] && [ -n "$lb_ids" ] || fail 'porta local Datacube Database ocupada ou não verificável; escolha outra DATACUBE_LAKEBASE_PORT.'
}

remove_lakebase_secrets() {
  for lb_name in lakebase_superuser_password lakebase_admin_password lakebase_admin_url lakebase_pitr_password lakebase_pitr_loader_password lakebase_cdf_password lakebase_initialized lakebase_globals.sql; do rm -f "$DATACUBE_HOME/secrets/$lb_name"; done
  rm -f "$DATACUBE_HOME/compute-config.json"
}

restore_compute_configuration() {
  APPS_PROCESS_SETTING=off; LAKEBASE_PROCESS_SETTING=off; LAKEBASE_PROCESS_PORT=''; LAKEBASE_RESTORE_MANAGED=off
  compute_json=$(cd "$1" && tar -xOf config.tar compute-config.json 2>/dev/null) || {
    [ ! -f "$1/lakebase-databases.tar" ] || fail 'pacote Datacube Database sem topologia de compute.'
    return 0
  }
  printf '%s\n' "$compute_json" | grep -Eq '^\{"schema":1,"apps":"(on|off)","lakebase":"(on|off)","lakebaseManaged":(true|false)\}$' || fail 'configuração de compute inválida no backup.'
  compute_apps=$(printf '%s' "$compute_json" | sed -n 's/.*"apps":"\([^"]*\)".*/\1/p')
  compute_lakebase=$(printf '%s' "$compute_json" | sed -n 's/.*"lakebase":"\([^"]*\)".*/\1/p')
  LAKEBASE_RESTORE_MANAGED=off
  case "$compute_json" in *'"lakebaseManaged":true}') LAKEBASE_RESTORE_MANAGED=on ;; esac
  [ "$compute_lakebase" != on ] || [ "$LAKEBASE_RESTORE_MANAGED" = on ] || fail 'backup com topologia Datacube Database incoerente.'
  if [ "$LAKEBASE_RESTORE_MANAGED" = on ]; then [ -f "$1/lakebase-databases.tar" ] || fail 'componente Datacube Database ausente no backup.'
  else [ ! -f "$1/lakebase-databases.tar" ] || fail 'componente Datacube Database sem topologia no backup.'; fi
  APPS_PROCESS_SETTING=$compute_apps; LAKEBASE_PROCESS_SETTING=$compute_lakebase
  if [ -n "$2" ]; then
    mkdir -p "$2"
    printf 'DATACUBE_APPS=%s\nDATACUBE_LAKEBASE=%s\n' "$compute_apps" "$compute_lakebase" > "$2/compute.env"
  fi
}

assert_apps_can_disable() {
  [ "$DATACUBE_APPS" != on ] || return 0
  # apps-host.ts uses the first 32 digits SHA256 of the dispatcher worker.
  apps_worker=$(printf '%s' "$DATACUBE_PROJECT-compact" | (sha256sum 2>/dev/null || shasum -a 256) | cut -c1-32)
  [ "${#apps_worker}" = 32 ] || fail 'não foi possível identificar o runtime de Apps.'
  apps_live=$(docker ps -q --filter label=datacube.managed=1 --filter "label=datacube.worker=apps-$apps_worker") || fail 'não foi possível conferir os Apps antes da atualização.'
  [ -z "$apps_live" ] || fail 'pare os Apps desta instalação antes de desligar DATACUBE_APPS; nenhum contêiner foi alterado.'
}
