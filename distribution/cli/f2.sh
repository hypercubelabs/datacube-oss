# Operator local settings. No default password and no demo user.
cmd_setup() {
  acquire_operation_lock setup
  trap release_operation_lock EXIT
  [ ! -f "$DATACUBE_HOME/secrets/dex_config" ] || fail 'Dex já configurado. Preserve a identidade existente; não refaça setup sobre dados.'
  [ -t 0 ] || fail 'setup exige terminal interativo para coletar a senha sem eco.'
  printf 'Seu email para entrar no Datacube: ' >&2
  IFS= read -r email
  printf 'Sua senha (14 caracteres no mínimo; 72 bytes no máximo): ' >&2
  old_stty=$(stty -g)
  trap 'stty "$old_stty"; unset password; release_operation_lock' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  stty -echo
  IFS= read -r password
  stty "$old_stty"
  trap release_operation_lock EXIT
  trap - INT TERM
  printf '\n' >&2
  ensure_api_image || fail 'build da configuração falhou'
  config=$(printf '%s\n%s\n%s\n' "$email" "$password" "$DATACUBE_PORT" | docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --memory 128m --memory-swap 128m --pids-limit 32 datacube-api:local node /app/installation/src/setup.ts) || { unset password; fail 'setup recusado'; }
  unset password
  write_secret dex_config "$config"
  say 'Login configurado com seu usuário. Rode datacube up; após entrar, use datacube admin para registrar o primeiro administrador.'
}

ensure_f2_files() {
  [ -f "$DATACUBE_HOME/secrets/dex_config" ] || fail 'Login não configurado. Rode datacube setup em um terminal; informe seu email e senha reais.'
  if [ -f "$DATACUBE_HOME/secrets/f2_initialized" ]; then
    for required in secret_key runtime_signing_key system_password; do
      [ -f "$DATACUBE_HOME/secrets/$required" ] || fail "Segredo F2 ausente: restaure $required do arquivo de chaves; não será substituído."
    done
  fi
  [ -f "$DATACUBE_HOME/secrets/secret_key" ] || write_secret secret_key "$(rand_base64)"
  [ -f "$DATACUBE_HOME/secrets/runtime_signing_key" ] || write_secret runtime_signing_key "$(rand_base64)"
  [ -f "$DATACUBE_HOME/secrets/system_password" ] || write_secret system_password "$(rand_hex)"
  [ -f "$DATACUBE_HOME/secrets/system_database_url" ] || write_secret system_database_url "postgres://datacube_system:$(cat "$DATACUBE_HOME/secrets/system_password")@postgres:5432/datacube"
  [ -f "$DATACUBE_HOME/secrets/f2_initialized" ] || write_secret f2_initialized '1'
}

cmd_admin() {
  export_environment
  acquire_operation_lock admin
  trap release_operation_lock EXIT
  if [ "${1:-}" = '--token-stdin' ]; then dc run --rm -T --no-deps admin; return; fi
  dc run --rm -T --use-aliases --no-deps admin --browser
}

cmd_policy() {
  export_environment
  acquire_operation_lock policy
  trap release_operation_lock EXIT
  if [ "${1:-}" = '--token-stdin' ]; then dc run --rm -T --no-deps admin policy; return; fi
  dc run --rm -T --use-aliases --no-deps admin policy-browser
}
