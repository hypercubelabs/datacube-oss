# Datacube restore (DAT-35). Load this file after the backup helpers.
# Restore into an isolated Compose project with separate volumes, secrets and port.
#
# datacube restore <backup-directory|id> [--keys FILE] [--project NAME] [--port N] [--ledger FILE] [--accept-ledger-from DATE] [--ledger-volume NAME] [--home DIRECTORY] [--force]
#
# Export the deletion ledger from the original installation when PostgreSQL is available.
# This prevents restoring records deleted since the last export. For an offline source or an
# explicitly supplied ledger, require confirmation with --accept-ledger-from <date>.
#
# The restored API returns 503 on all routes except /healthz until storage and PostgreSQL
# recover, the deletion ledger is verified and reapplied, and the catalogs are reconciled.
# Missing keys or an invalid ledger keep the gate closed. The CLI reports the cause and exits with code 1.

restore_usage() {
  say "uso: datacube restore <pasta-do-backup | id> [--keys ARQUIVO] [--project NOME] [--port N] [--ledger ARQUIVO] [--accept-ledger-from DATA] [--ledger-volume NOME] [--home PASTA] [--force]"
}

# The tar receives the file by name, inside its folder: GNU tar reads "C:\x.tar" as "machine:file" (Git Bash on Windows).
tar_file() {
  _dir=$(dirname -- "$1")
  _name=$(basename -- "$1")
  shift
  (CDPATH= cd -- "$_dir" && tar "$@" "$_name")
}

# Refuses the key file that has anything other than BACKUP.json, secrets/* and storage-client/* (no way out, link or device).
check_keys_archive() {
  listing=$(tar_file "$1" -tf 2>/dev/null) || fail "não consegui ler o arquivo de chaves $1"
  printf '%s\n' "$listing" | grep -Eqv '^(BACKUP\.json|secrets/?|storage-client/?|idp-data/?|idp-data/[A-Za-z0-9_.-]+|secrets/[A-Za-z0-9_.-]+|storage-client/[A-Za-z0-9_.-]+)$' && fail "o arquivo de chaves $1 tem entradas fora do esperado (BACKUP.json, secrets/*, storage-client/*)"
  if tar_file "$1" -tvf 2>/dev/null | cut -c1 | grep -Eq '^[^-d]'; then fail "o arquivo de chaves $1 tem entradas que não são arquivos comuns"; fi
  [ "$(printf '%s\n' "$listing" | grep -cx 'idp-data/dex.db')" = 1 ] || fail "arquivo de chaves F2 precisa de exatamente um idp-data/dex.db; backup F1 exige ferramenta/migração F1 explícita."
  return 0
}

restore_step() { say "Restore: $*"; }

cmd_restore() {
  source_arg=''
  keys_file=''
  target=''
  target_port=''
  ledger_volume=''
  ledger_file=''
  accept_ledger_from=''
  restore_home=''
  force=0
  while [ $# -gt 0 ]; do
    case $1 in
      --keys) [ $# -ge 2 ] || fail "--keys precisa de um arquivo"; keys_file=$2; shift 2 ;;
      --project) [ $# -ge 2 ] || fail "--project precisa de um nome"; target=$2; shift 2 ;;
      --port) [ $# -ge 2 ] || fail "--port precisa de um número"; target_port=$2; shift 2 ;;
      --ledger-volume) [ $# -ge 2 ] || fail "--ledger-volume precisa de um nome"; ledger_volume=$2; shift 2 ;;
      --ledger) [ $# -ge 2 ] || fail "--ledger precisa de um arquivo"; ledger_file=$2; shift 2 ;;
      --accept-ledger-from) [ $# -ge 2 ] || fail "--accept-ledger-from precisa da data da exportação do ledger"; accept_ledger_from=$2; shift 2 ;;
      --home) [ $# -ge 2 ] || fail "--home precisa de uma pasta"; restore_home=$2; shift 2 ;;
      --force) force=1; shift ;;
      -*) fail "opção desconhecida para restore: $1" ;;
      *) [ -z "$source_arg" ] || fail "informe um backup só"; source_arg=$1; shift ;;
    esac
  done
  if [ -z "$source_arg" ]; then restore_usage >&2; exit 64; fi
  gate_warn_leftover

  # --- o backup e as chaves ---------------------------------------------------------------------------------------------------------
  backup_directories
  if [ -d "$source_arg" ]; then backup_path=$(CDPATH= cd -- "$source_arg" && pwd); else backup_path="$BACKUP_DIR/$source_arg"; fi
  [ -f "$backup_path/manifest.json" ] && [ -f "$backup_path/SHA256SUMS" ] || fail "$backup_path não é uma pasta de backup do Datacube (faltam manifest.json e SHA256SUMS)"
  backup_id=$(basename "$backup_path")
  case $backup_id in bk-*) ;; *) fail "nome de backup inválido: $backup_id" ;; esac
  case $backup_id in *[!A-Za-z0-9_.:-]*) fail "nome de backup inválido: $backup_id" ;; esac
  [ -n "$keys_file" ] || keys_file="$BACKUP_KEYS_DIR/$backup_id.keys.tar"
  keys_ok=0
  if [ -f "$keys_file" ]; then keys_ok=1; check_keys_archive "$keys_file"; keys_file=$(CDPATH= cd -- "$(dirname -- "$keys_file")" && pwd)/$(basename -- "$keys_file"); fi

  [ "$keys_ok" = 1 ] || fail "Restore recusado: SEM o arquivo de chaves. Recupere o .keys.tar original; nenhum serviço foi iniciado."

  # --- the destination: design, volumes, folder and door that are NOT the installation in use -----------------------------------
  source_project=$DATACUBE_PROJECT
  source_port=$DATACUBE_PORT
  source_home=$DATACUBE_HOME
  [ -n "$target" ] || target="${source_project}-restore"
  [ ${#target} -le 55 ] || fail "nome de projeto inválido: máximo de 55 caracteres; informe --project mais curto."
  case $target in ''|[!a-z0-9]*|*[!a-z0-9_-]*) fail "nome de projeto inválido: use letras minúsculas, dígitos, - e _ (começando por letra ou dígito)." ;; esac
  [ "$target" != "$source_project" ] || fail "o restore nunca roda sobre a instalação em uso: escolha um --project diferente de $source_project."
  [ -n "$target_port" ] || target_port=$((source_port + 1))
  case $target_port in ''|*[!0-9]*) fail "porta inválida: use um número de 1024 a 65535." ;; esac
  { [ "${#target_port}" -le 5 ] && [ "$target_port" -ge 1024 ] && [ "$target_port" -le 65535 ]; } || fail "porta inválida: use um número de 1024 a 65535."
  [ "$target_port" != "$source_port" ] || fail "a porta $target_port é a da instalação em uso: escolha outra com --port."
  [ -n "$restore_home" ] || restore_home="$source_home/restores/$target"
  if [ -d "$restore_home" ] && [ -n "$(ls -A "$restore_home" 2>/dev/null)" ]; then fail "a pasta $restore_home já tem arquivos: escolha outra com --home ou apague-a."; fi
  # No volume or container of the destination project can exist: the restorre only creates, never mixes.
  for volume in pgdata idp_data seaweedfs_data polaris_state storage_client restore_gate lakebase_data; do
    if docker volume inspect "${target}_${volume}" >/dev/null 2>&1; then fail "o volume ${target}_${volume} já existe: o projeto $target já tem dados. Escolha outro --project ou rode \"purge --yes\" nele."; fi
  done
  if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$target" 2>/dev/null || true)" ]; then fail "já há contêineres do projeto $target: escolha outro --project ou rode \"purge --yes\" nele."; fi
  # The exclusion ledger: from a ARQUIVO (ledger-export --out), from an informed volume, or from the volume of the installation of ORIGEM (outside backup),
  # which is first exported again if PostgreSQL of it is on the air. Only this AGORA export ensures that nothing excluded has left out ("fresh").
  ledger_mode=stale
  ledger_in_dir=''
  ledger_in_name=''
  if [ -n "$ledger_file" ]; then
    [ -z "$ledger_volume" ] || fail "use --ledger (arquivo) ou --ledger-volume, não os dois."
    [ -f "$ledger_file" ] || fail "o arquivo de ledger $ledger_file não existe."
    ledger_in_dir=$(CDPATH= cd -- "$(dirname -- "$ledger_file")" && pwd)
    ledger_in_name=$(basename -- "$ledger_file")
    case $ledger_in_name in ''|.*|*[!A-Za-z0-9._-]*) fail "nome de arquivo de ledger inválido: $ledger_in_name (use letras, dígitos, ponto, hífen e sublinhado)." ;; esac
  elif [ -z "$ledger_volume" ]; then
    # The "on-the-time" seal is only valid if the installation in use It is the one that generated the backup: the ledger of another installation (or other data folder) does not say what was
    # deleted from the backup, and with a backup without deletions no prefix would bar the exchange. Without the same identity nothing is exported and the ledger counts as old.
    backup_installation=$(sed -n 's/.*"installation":{"id":"\([^"]*\)".*/\1/p' "$backup_path/manifest.json" | head -n 1)
    source_installation=$(sed -n 's/.*"installationId" *: *"\([^"]*\)".*/\1/p' "$source_home/installation.json" 2>/dev/null | head -n 1)
    if [ -z "$backup_installation" ] || [ "$backup_installation" != "$source_installation" ]; then
      say "Aviso: a instalação em uso ($source_project, id ${source_installation:-desconhecido}) não é a que gerou este backup (id ${backup_installation:-ausente no manifesto}): o ledger dela não vale como \"em dia\" para ele e nada foi exportado. Vale a última exportação do volume; o restore fica FECHADO até você aceitá-la com --accept-ledger-from <data>. O ideal é restaurar com --ledger de uma cópia guardada (ledger-export --out) da instalação que gerou o backup."
    else
      say "Restore: exportando o ledger de exclusão da instalação de origem ($source_project) antes de tudo, para nada excluído lá ficar de fora..."
      if (cmd_ledger_export); then
        ledger_mode=fresh
      else
        say "Aviso: não consegui exportar o ledger da instalação de origem. Vale a última exportação (a data dela aparece no motivo); o restore fica FECHADO até você aceitá-la com --accept-ledger-from <data>."
      fi
    fi
    ledger_volume="${DATACUBE_LEDGER_VOLUME:-${source_project}_ledger}"
  fi

  # --- From now on everything is from the design of destiny ----------------------------------------------------------------------------------------
  DATACUBE_PROJECT=$target
  DATACUBE_HOME=$restore_home
  DATACUBE_PORT=$target_port
  DATACUBE_PUBLIC_URL="http://127.0.0.1:$target_port"
  DATACUBE_BIND=127.0.0.1
  load_public_address
  # The volume of the restored installation ledger is from it (the verified copy goes there); the original one is only read.
  DATACUBE_LEDGER_VOLUME="${target}_ledger"
  # Ledger of a file: it enters the volume (empty) of the restored installation itself, which becomes the origin of the ledger in the restorare.
  if [ -n "$ledger_file" ]; then ledger_volume=$DATACUBE_LEDGER_VOLUME; fi
  export DATACUBE_PROJECT DATACUBE_PORT DATACUBE_LEDGER_VOLUME
  say "Restaurando $backup_id no projeto isolado \"$target\" (porta $target_port, pasta $restore_home); a instalação \"$source_project\" não é tocada."
  restore_compute_configuration "$backup_path" ''
  if ! doctor_run; then
    if [ "$HARD" -gt 0 ] || [ "$force" -ne 1 ]; then exit 1; fi
    say "Seguindo com --force: o risco de falta de memória ou disco é seu."
  fi
  mkdir -p "$restore_home" "$restore_home/report"
  restore_compute_configuration "$backup_path" "$restore_home"
  plan_id="rp-$(date -u +%Y%m%dT%H%M%SZ)"
  export_environment
  export DATACUBE_RESTORE_SOURCE="$backup_path" DATACUBE_RESTORE_REPORT_DIR="$restore_home/report"
  export DATACUBE_LEDGER_SOURCE_VOLUME="$ledger_volume"
  export DATACUBE_RESTORE_GATE_FILE=/var/lib/datacube/restore/gate.json
  mkdir -p "$restore_home/ledger-export" "$restore_home/updates"
  export DATACUBE_LEDGER_IN_DIR="${ledger_in_dir:-$restore_home/ledger-export}" DATACUBE_LEDGER_IN_NAME="$ledger_in_name"
  if [ "$keys_ok" = 1 ]; then export DATACUBE_BACKUP_KEYS_FILE="$keys_file"; fi
  ensure_ledger_volume "$DATACUBE_LEDGER_VOLUME" "$ledger_volume"

  # --- secrets: backup (key file) or, without it, new only to install up FECHADA ------------------------------------
  if [ "$keys_ok" = 1 ]; then
    restore_step "extraindo as chaves do backup para $restore_home/secrets..."
    old_umask=$(umask)
    umask 077
    mkdir -p "$restore_home/secrets"
    # The Git Bash (Windows) GNU tar does not accept -C inverted bar: the destination goes with normal bars.
    tar_dest=$(printf '%s' "$restore_home" | sed 's#\\#/#g')
    (CDPATH= cd -- "$(dirname -- "$keys_file")" && tar -xf "$(basename -- "$keys_file")" -C "$tar_dest" secrets)
    # DAT-302: Only the contents, for a common file. Extracting the input would let a link from the package point to another person's file.
    (CDPATH= cd -- "$backup_path" && tar -xOf config.tar installation.json) > "$restore_home/installation.json" || fail 'não consegui ler o installation.json do backup.'
    grep -q '"installationId"' "$restore_home/installation.json" || fail 'o installation.json do backup não é um arquivo válido.'
    umask "$old_umask"
    for f in "$restore_home"/secrets/*; do chmod 0444 "$f"; done
    chmod 0700 "$restore_home/secrets"
    chmod 0444 "$restore_home/installation.json"
    for needed in pg_superuser_password app_database_url admin_database_url polaris_root_secret s3_iam.json dex_config secret_key runtime_signing_key system_password system_database_url f2_initialized; do
      [ -f "$restore_home/secrets/$needed" ] || fail "o arquivo de chaves não tem o segredo $needed"
    done
  else
    fail "Restore recusado: SEM o arquivo de chaves. Recupere o .keys.tar original; nenhum IdP ou cofre substituto será criado."
  fi

  if [ "$LAKEBASE_MANAGED" = on ]; then
    for needed in lakebase_superuser_password lakebase_admin_password lakebase_admin_url lakebase_initialized lakebase_globals.sql; do
      [ -f "$restore_home/secrets/$needed" ] || fail 'arquivo de chaves Datacube Database incompleto; nenhuma identidade substituta será criada.'
    done
    ensure_lakebase_secrets
  fi
  restore_step "construindo a imagem da API..."
  DATACUBE_IDENTITY_RESTORE=1 ensure_browser_identity
  build_images api dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer
  ensure_f2_files
  DATACUBE_API_IMAGE_ID=$(docker image inspect datacube-api:local --format '{{.Id}}')
  export DATACUBE_API_IMAGE_ID

  # --- gate closed before any traffic service rises ----------------------------------------------------------------------------
  gate_keys=ok
  [ "$keys_ok" = 1 ] || gate_keys=missing
  dc run --rm -T --no-deps restore-finish gate-init --keys "$gate_keys" --plan "$plan_id" >/dev/null
  if [ -n "$ledger_file" ]; then
    restore_step "carregando o ledger de exclusão do arquivo $ledger_in_name..."
    # Purge preserves the ledger volume. Reusing the project requires a matching ledger.
    dc run --rm -T --no-deps restore ledger-load || fail "não consegui carregar o arquivo de ledger. Se o volume ${target}_ledger ficou de um restore anterior com OUTRO ledger (o purge o mantém de propósito), apague-o com: docker volume rm ${target}_ledger"
  fi
  restore_step "subindo o PostgreSQL novo (vazio)..."
  dc up -d --wait --wait-timeout 300 postgres
  if [ "$LAKEBASE_MANAGED" = on ]; then dc up -d --wait --wait-timeout 300 lakebase; fi
  if [ "$keys_ok" = 1 ]; then
    restore_step "restaurando o PostgreSQL (papéis, datacube e polaris)..."
    dc run --rm -T --no-deps restore restore-db
    dc run --rm -T --no-deps restore-finish gate-resolve database >/dev/null
  fi
  restore_step "aplicando as migrations, habilitando o login da aplicação e preparando o banco do Polaris..."
  dc run --rm -T bootstrap
  if [ "$keys_ok" = 1 ]; then
    restore_step "restaurando o SeaweedFS, o estado do Polaris e a credencial do publicador..."
    dc run --rm -T --no-deps restore restore-volumes
    dc run --rm -T --no-deps idp-verify
    dc run --rm -T --no-deps restore-finish gate-resolve storage >/dev/null
  fi
  docker pull python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49 >/dev/null
  # DAT-110: Runtime node-22 of Functions in TypeScript. Without it only these Functions fail; the rest of the installation follows.
  docker pull node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9 >/dev/null || say "Aviso: não consegui baixar o runtime node-22 (Functions em TypeScript ficam indisponíveis até o próximo datacube up)."
  docker pull ghcr.io/ggml-org/whisper.cpp@sha256:9aed528c9436a6bc1cf18d9656e06f1c710bc8b3b8ef00c365dc793166d6d5e7 >/dev/null || say "Aviso: não consegui baixar o runtime de extração de mídia (extrações ficam indisponíveis até o próximo datacube up)."
  dc run --rm -T --no-deps runtime-init
  dc run --rm -T --no-deps runtime-register
  restore_step "preparando o realm do Polaris..."
  dc run --rm -T polaris-bootstrap
  restore_step "subindo os demais serviços (a API responde 503 enquanto o portão estiver fechado)..."
  dc_up_all || fail "os serviços não ficaram saudáveis (veja \"datacube status\" e \"datacube logs\")."
  restore_step "preparando o catálogo do Polaris e a credencial do publicador..."
  dc run --rm -T storage-init

  if [ "$keys_ok" = 1 ]; then
    restore_step "conferindo o banco, verificando e reaplicando o ledger de exclusão e reconciliando o catálogo lógico com o físico..."
    finish_code=0
    if [ -n "$accept_ledger_from" ]; then
      dc run --rm -T --no-deps restore-finish finish --manifest /var/lib/datacube/restore/manifest.json --ledger-dir /ledger-source --report-dir /var/lib/datacube/restore --plan "$plan_id" --ledger-mode "$ledger_mode" --accept-ledger-from "$accept_ledger_from" || finish_code=$?
    else
      dc run --rm -T --no-deps restore-finish finish --manifest /var/lib/datacube/restore/manifest.json --ledger-dir /ledger-source --report-dir /var/lib/datacube/restore --plan "$plan_id" --ledger-mode "$ledger_mode" || finish_code=$?
    fi
    dc run --rm -T --no-deps restore report-export || true
    if [ "$finish_code" -eq 0 ] && [ -z "$ledger_file" ]; then
      dc run --rm -T --no-deps restore ledger-copy || say "Aviso: não consegui copiar o ledger para o volume da instalação restaurada; o próximo backup o exporta do banco."
    fi
  else
    finish_code=1
  fi

  say ""
  if [ "$finish_code" -eq 0 ]; then
    i=0
    until api_ready; do
      i=$((i + 1))
      if [ "$i" -ge 30 ]; then fail "o portão abriu, mas a API não ficou pronta em 60 segundos (veja \"datacube logs api\" com DATACUBE_PROJECT=$target)."; fi
      sleep 2
    done
    say "Restauração CONCLUÍDA: tráfego ABERTO em http://127.0.0.1:$target_port (projeto $target)."
    say "  relatório de reconciliação: $restore_home/report/reconciliation-report.json"
    say "  a instalação em uso ($source_project) não foi tocada; esta é isolada (volumes ${target}_*, segredos em $restore_home/secrets)."
    return 0
  fi
  say "Restauração INCOMPLETA: o tráfego continua FECHADO em http://127.0.0.1:$target_port (a API responde 503 e diz por quê)."
  dc run --rm -T --no-deps restore-finish gate-show || true
  say "Projeto $target mantido para diagnóstico. Para descartar: DATACUBE_PROJECT=$target DATACUBE_HOME=$restore_home datacube purge --yes"
  exit 1
}
