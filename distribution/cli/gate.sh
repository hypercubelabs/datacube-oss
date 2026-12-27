# datacube gate f1?f2 (DAT-37 and DAT-52; F2 reuses everything from F1: `f2` changes the test folder (tests/f2), Compose add-on (compose/gate/f2.yaml with the synthetic Tess model) and script steps: F1 gate against the local installation that is already in the air. Read by datacube.sh (". gate.sh"), which has already defined say, fail, dc,
# export_environment, api_ready, rand_hex and the variables DATACUBE_HOME, DATACUBE_PROJECT and DATACUBE_PORT. This file only orchestrates tests: creates the test volumes,
# connects the API to a test token emitter, runs the tests/f1 code in a test container (CLI continues without Node) and ultimately erases what you created.
#
#   datacube gate f1 --lite [options] script for about 15 minutes: (a) who reads what, (b) kill the worker, (c) backup, delete, change and restore
#   datacube gate f1 --suite [options] complete accept suite (tests/f1, a file by SEC criterion): is what the CI runs; uses more memory and time
#   options: --report-dir PASTA where the JSON reports are (standard $DATACUBE_HOME/gate-f1/relatorio; relative path turns absolute)
#            --keep does not delete test data at the end (to investigate; turn "gate f1 --clean" later)
#            --skip-c skips step (c) (it rises second installation; ask only if memory is missing). The result turns PARCIAL (code 3), never PASSOU
#            --force passes --force to the rest of the step (c): follows even if the doctor finds little free memory (the risk is yours)
#            --clean erases what a previous gate left (test data, volumes and restored installation) and exits
#
# What the gate moves on the installation, and undoes at the end: the API is recreated with the test identity (and returns to normal before the test data is
# erased), a small service (idp-teste) goes up and down, the database system role gains login only during execution and "f1gate-*" tenants are created and deleted.
# real are not played; step (c) backs up the entire installation (for and up API, Polaris and SeaweedFS) and restores in an isolated project (other name,
# volumes, secrets and port). The installation deletion ledger (volume <project>_ledger) is never played: backup, ledger-export and gate restorative use a volume
# ledger's OWN (datacube-gate-ledger), deleted at the end. Interruption (Ctrl+C, TERM, close terminal): cleaning runs the same way and does not let interrupt; kill-9 does not let clean anything (--clean wheel). Data cleaning never erases fundacao.deletion_ledger lines (only-upper table): the test lines become inert.
# Known limitation: During the gate window the API accepts the test emitter for any tenant (this is how the suite authenticates). Turn the gate
# in a test facility, not in one with real data exposed to other people.
#
# Variables: DATACUBE_GATE_PORT (restored step installation door c; installation standard plus 1). DATACUBE_COMPOSE_EXTRA and DATACUBE_GATE_CLI exist for the gate
# itself and for the tests and have LISTA FECHADA (gate_check_environment): the first only accepts the compose/gate/f1.yaml add-on to this repository; the second
# only this datacube.sh or distribution/test/fixtures stunts. Any other value is refused, and accepted value produces a warning.

GATE_IMAGE=datacube-portao-teste
GATE_NODE_REF_FILE=lock/images.lock.json
GATE_RUNTIME_ADAPTER=adapters/engines/python-sandbox/adapter.json
GATE_DUCKDB_DIR=adapters/engines/duckdb

gate_usage() {
  say "uso: datacube gate f1 --lite | --suite [--report-dir PASTA] [--keep] [--skip-c] [--force]   (ou: datacube gate f1 --clean)"
  say "     datacube gate f2 --lite | --suite ...   (portão da F2, DAT-52: mesmas opções)"
  say "  --lite    roteiro de uns 15 minutos contra a instalação que está no ar: (a) quem lê o quê, (b) matar o worker, (c) backup e restore"
  say "  --suite   suíte de aceite completa (a que a CI roda); usa mais memória e tempo"
}

# Value of an option that receives argument.
gate_value() {
  [ $# -ge 2 ] || fail "$1 precisa de um valor"
}

# Absolute and normalized path of a file (the folder solved by cd/pwd): "C:/x" and "/c/x" from Windows have seen the same text.
gate_canonical() {
  dir=$(CDPATH= cd -- "$(dirname -- "$1")" 2>/dev/null && pwd) || return 1
  printf '%s/%s' "$dir" "$(basename -- "$1")"
}

# LISTA FECHADA of the two variables that change what CLI runs. Call at the beginning of every command: value outside the list is rejected, and accepted value warns.
gate_check_environment() {
  if [ -n "${DATACUBE_COMPOSE_EXTRA:-}" ]; then
    allowed=$(gate_canonical "$DIST_DIR/compose/gate/f1.yaml" 2>/dev/null || true)
    allowed_f2=$(gate_canonical "$DIST_DIR/compose/gate/f2.yaml" 2>/dev/null || true)
    given=$(gate_canonical "$DATACUBE_COMPOSE_EXTRA" 2>/dev/null || true)
    if [ -z "$given" ] || { [ "$given" != "$allowed" ] && [ "$given" != "$allowed_f2" ]; }; then
      fail "DATACUBE_COMPOSE_EXTRA só aceita o complemento do portão ($DIST_DIR/compose/gate/f1.yaml ou f2.yaml); recebi outro caminho. Remova a variável: unset DATACUBE_COMPOSE_EXTRA"
    fi
    printf 'datacube: AVISO: DATACUBE_COMPOSE_EXTRA ativa (complemento do portão da F1): a API confia num emissor de TESTE. Se não há um portão em andamento, rode: unset DATACUBE_COMPOSE_EXTRA\n' >&2
  fi
  if [ -n "${DATACUBE_GATE_CLI:-}" ]; then
    given=$(gate_canonical "$DATACUBE_GATE_CLI" 2>/dev/null || true)
    ok=0
    for candidate in "$SCRIPT_DIR/datacube.sh" "$DIST_DIR/test/fixtures/stub-cli/datacube.sh" "$DIST_DIR/test/fixtures/stub-cli-sem-backup/datacube.sh"; do
      [ -n "$given" ] && [ "$given" = "$(gate_canonical "$candidate" 2>/dev/null || true)" ] && ok=1
    done
    [ "$ok" = 1 ] || fail "DATACUBE_GATE_CLI só aceita este datacube.sh (ou os dublês de distribution/test/fixtures); recebi outro programa. Remova a variável: unset DATACUBE_GATE_CLI"
    if [ "$given" != "$(gate_canonical "$SCRIPT_DIR/datacube.sh")" ]; then
      printf 'datacube: AVISO: DATACUBE_GATE_CLI aponta para um dublê de teste (%s): backup e restore do portão NÃO são os de verdade.\n' "$DATACUBE_GATE_CLI" >&2
    fi
  fi
}

gate_node_ref() {
  sed -n 's/^[[:space:]]*"ref":[[:space:]]*"\(node@sha256:[a-f0-9]*\)".*/\1/p' "$DIST_DIR/$GATE_NODE_REF_FILE" | head -n 1
}

# Image of sandbox Python runtime, fixed by the digest in adapter.json: the gate dispatcher creates the sandbox containers with ELA. Without the image in Docker the
# container is not born and every run ends in 503 (dependency_unavailable).
gate_runtime_image() {
  sed -n 's/^[[:space:]]*"image":[[:space:]]*"\(python@sha256:[a-f0-9]*\)".*/\1/p' "$REPO_DIR/$GATE_RUNTIME_ADAPTER" | head -n 1
}

# DuckDB library tree (DAT-39), fixed to the adapter.json of the engine: the Dockerfile of the test image receives it as DUCKDB_TREE and refuses an installation that does not crash.
gate_duckdb_tree() {
  sed -n 's/^[[:space:]]*"treeDigest":[[:space:]]*"\(sha256:[a-f0-9]\{64\}\)".*/\1/p' "$REPO_DIR/$GATE_DUCKDB_DIR/adapter.json" | head -n 1
}

# Test image cache key: changes when the Dockerfile, adapter locks or what the DuckDB engine delivers to the image (lock, installer, tree) change.
gate_image_key() {
  cat "$DIST_DIR/ci/armazenamento/Dockerfile" "$REPO_DIR/adapters/engines/iceberg-publisher/requirements.lock" "$REPO_DIR/adapters/engines/iceberg-publisher/requirements-test.lock" \
    "$REPO_DIR/$GATE_DUCKDB_DIR/requirements.lock" "$REPO_DIR/$GATE_DUCKDB_DIR/install_libs.py" "$REPO_DIR/$GATE_DUCKDB_DIR/adapter.json" 2>/dev/null | cksum | cut -d' ' -f1
}

# The commit and the tree on which the gate turned: the evidence is only for that commit, and only if the tree was clean.
gate_source() {
  GATE_SHA=$(git -C "$REPO_DIR" rev-parse --short=12 HEAD 2>/dev/null || true)
  if [ -z "$GATE_SHA" ]; then
    GATE_SHA=desconhecido
    GATE_TREE='sem git: não dá para saber se a árvore estava limpa'
  elif [ -n "$(git -C "$REPO_DIR" status --porcelain 2>/dev/null || true)" ]; then
    GATE_TREE='ÁRVORE COM ALTERAÇÕES NÃO COMMITADAS: o resultado não vale para o commit'
  else
    GATE_TREE='árvore limpa'
  fi
}

gate_init() {
  GATE_ROUND=$(rand_hex | cut -c1-6)
  GATE_PHASE=${GATE_PHASE:-f1}
  GATE_UP=$(printf '%s' "$GATE_PHASE" | tr 'a-z' 'A-Z')
  GATE_DIR=$DATACUBE_HOME/gate-$GATE_PHASE
  GATE_CODE=datacube-gate-code
  GATE_STATE=datacube-gate-state
  GATE_SHARED=datacube-gate-shared
  GATE_VAULT=datacube-gate-vault
  GATE_WORKER=datacube-gate-worker
  # The gate's own exclusion Ledger: the installation (<project>_ledger) only grows and is compared byte to byte with the database, so an export made with test data
  # would leave it forever divergent. The gate only passes this volume to backup, ledger-export and restore.
  GATE_LEDGER=datacube-gate-ledger
  GATE_RESTORED="${DATACUBE_PROJECT}-gate"
  # Marker that This gate (and not the user) created the restored project: without it --clean does not delete the project <project>-gate by label.
  GATE_MARKER=$GATE_DIR/restaurada.marcador
  GATE_INSTALL_LEDGER=${DATACUBE_LEDGER_VOLUME:-${DATACUBE_PROJECT}_ledger}
  GATE_CLI_LEDGER=$GATE_LEDGER
  GATE_COUNTER=0
  GATE_ATTACHED=0
  GATE_SEEDED=0
  GATE_DIRTY=0
  GATE_FAILED=0
  GATE_SKIPPED_C=''
  GATE_LOCKED=0
  GATE_CLI=${DATACUBE_GATE_CLI:-$SCRIPT_DIR/datacube.sh}
  # With a stuntman in place of CLI (tests), backup and restor were NOT the real ones: the result is not worth as evidence.
  GATE_DOUBLE=0
  [ "$(gate_canonical "$GATE_CLI" 2>/dev/null || true)" = "$(gate_canonical "$SCRIPT_DIR/datacube.sh")" ] || GATE_DOUBLE=1
  GATE_COMPOSE_EXTRA=$DIST_DIR/compose/gate/$GATE_PHASE.yaml
  # Windows paths in Git Bash cannot be rewritten by MSYS in the docker arguments (-v, -w).
  MSYS_NO_PATHCONV=1
  MSYS2_ARG_CONV_EXCL='*'
  export MSYS_NO_PATHCONV MSYS2_ARG_CONV_EXCL
}

# --- locks: one gate at a time, and never next to an up or a backup in this folder --------------------------------------------------------

gate_lock_acquire() {
  mkdir -p "$DATACUBE_HOME"
  # up and backup take .operacao.lock (backup.sh); the gate recreates the API and cannot compete with them.
  busy=$DATACUBE_HOME/.operacao.lock
  if [ -d "$busy" ]; then
    other=$(cat "$busy/pid" 2>/dev/null || true)
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then
      fail "há outra operação do Datacube em andamento nesta pasta ($(cat "$busy/nome" 2>/dev/null || echo operação), processo $other): espere terminar antes de rodar o portão."
    fi
  fi
  lock=$DATACUBE_HOME/.gate.lock
  if ! mkdir "$lock" 2>/dev/null; then
    other=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then
      fail "já há um portão da $GATE_UP em andamento nesta pasta (processo $other): espere terminar. Se ele morreu e esta mensagem continua, apague $lock."
    fi
    rm -rf "$lock"
    mkdir "$lock" 2>/dev/null || fail "não consegui tomar a trava do portão ($lock)."
  fi
  printf '%s' "$$" > "$lock/pid"
  GATE_LOCKED=1
}

gate_lock_release() {
  if [ "$GATE_LOCKED" = 1 ]; then rm -rf "$DATACUBE_HOME/.gate.lock"; fi
  GATE_LOCKED=0
}

# Called by up and backup (acquire_operation_lock): with a live gate in this folder they wait. The backup that the gate itself calls is his son
# (DATACUBE_LOCK_HOLDER = gate process) and follows.
gate_refuse_if_running() {
  lock=$DATACUBE_HOME/.gate.lock
  [ -d "$lock" ] || return 0
  other=$(cat "$lock/pid" 2>/dev/null || true)
  [ -n "$other" ] || return 0
  [ "$other" != "${DATACUBE_LOCK_HOLDER:-}" ] || return 0
  kill -0 "$other" 2>/dev/null || return 0
  fail "há um portão da F1 em andamento nesta pasta (processo $other): espere terminar. Ele recria a API e roda backup; se ele morreu e esta mensagem continua, apague $lock."
}

# up, status, backup, ledger-export and restore warn when left track of a gate that has not finished (the test emitter, or the lock of a dead gate): API can
# tokens are accepted from test and there are test data on the installation (the exclusion ledger test lines stay, but inert). The backup that the gate itself calls
# (DATACUBE_LOCK_HOLDER) coexists with idp-teste on purpose and does not warn.
gate_warn_leftover() {
  [ -z "${DATACUBE_LOCK_HOLDER:-}" ] || return 0
  lock=$DATACUBE_HOME/.gate.lock
  if [ -d "$lock" ]; then
    other=$(cat "$lock/pid" 2>/dev/null || true)
    # VIVO Gate: idp-teste is his (up and backup refuse for another reason, in gate_refuse_if_running).
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then return 0; fi
    printf 'datacube: AVISO: sobrou a trava de um portão da F1 que morreu no meio (%s): pode haver dados de teste na instalação. Rode: datacube gate f1 --clean\n' "$lock" >&2
  fi
  left=$(docker ps -aq --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter "label=com.docker.compose.service=idp-teste" 2>/dev/null || true)
  if [ -n "$left" ]; then
    printf 'datacube: AVISO: sobrou o emissor de teste (idp-teste) de um portão da F1 que não terminou: a API pode estar aceitando tokens de TESTE e há dados de teste na instalação. Rode: datacube gate f1 --clean\n' >&2
  fi
  return 0
}

# Runs a command on the test container, connected to the nets of the installation <project>, with its secrets and Docker socket.
#   gate_container <project> <pasta-de-segredos> <api> <command...>
# The container is born on the internal network, it also enters the storage network and is always removed. The output appears live; the code is that of the command.
gate_container() {
  project=$1; secrets=$2; api=$3
  shift 3
  GATE_COUNTER=$((GATE_COUNTER + 1))
  name="datacube-gate-$$-$GATE_COUNTER"
  docker create --name "$name" --network "${project}_internal" --user 0 --memory 1500m \
    -v "$GATE_CODE:/code" -v "$GATE_STATE:/state" -v "$GATE_SHARED:/shared" -v "$GATE_VAULT:/vault" \
    -v "$secrets:/secrets:ro" -v "${project}_storage_client:/storage-client:ro" -v "${project}_telemetry:/telemetry:ro" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -w /code \
    -e "F1_API=$api" -e F1_API_INTERNAL=http://api:8080 -e F1_SECRETS=/secrets -e F1_STATE=/state -e F1_SHARED=/shared -e F1_VAULT=/vault \
    -e "F1_ROUND=$GATE_ROUND" -e "F1_PROJECT=$project" -e "F1_WORKER_VOLUME=$GATE_WORKER" \
    -e DATACUBE_POLARIS_ENDPOINT=http://polaris:8181 -e DATACUBE_POLARIS_CREDENTIAL_FILE=/storage-client/publisher.json \
    -e DATACUBE_STORAGE_ENDPOINT=http://seaweedfs:8333 -e DATACUBE_STORAGE_READER_ROLE_ARN=arn:aws:iam::000000000000:role/DatacubeReader \
    -e DATACUBE_PYDEPS=/opt/pydeps \
    "$GATE_IMAGE" "$@" > /dev/null || return 125
  docker network connect "${project}_storage" "$name" > /dev/null || { docker rm -f "$name" > /dev/null 2>&1 || true; return 125; }
  rc=0
  docker start -a "$name" || rc=$?
  docker rm -f "$name" > /dev/null 2>&1 || true
  return "$rc"
}

# Same, at the installation in use.
gate_run() {
  gate_container "$DATACUBE_PROJECT" "$DATACUBE_HOME/secrets" http://gateway:8080 "$@"
}

gate_lite() {
  gate_run node "tests/$GATE_PHASE/lite/index.ts" "$@"
}

# --- preparo -----------------------------------------------------------------------------------------------------------------------------

gate_prepare_image() {
  key=$(gate_image_key)
  have=$(docker image inspect "$GATE_IMAGE" --format '{{ index .Config.Labels "datacube.gate-key" }}' 2>/dev/null || true)
  if [ "$have" = "$key" ]; then
    say "Imagem de teste do portão já pronta."
    return 0
  fi
  tree=$(gate_duckdb_tree)
  [ -n "$tree" ] || fail "não achei a árvore de bibliotecas do DuckDB em $GATE_DUCKDB_DIR/adapter.json (campo runtime.libs.treeDigest)."
  say "Construindo a imagem de teste do portão (na primeira vez baixa as bibliotecas Python do lock e leva alguns minutos)..."
  # Dockerfile copies the DuckDB lock and installer from the NOMEADO `duckdb` context (without which Docker would search for the docker.io/library/duckdb image).
  docker build -q --label "datacube.gate-key=$key" -f "$DIST_DIR/ci/armazenamento/Dockerfile" --build-context "duckdb=$REPO_DIR/$GATE_DUCKDB_DIR" --build-arg "DUCKDB_TREE=$tree" -t "$GATE_IMAGE" "$REPO_DIR/adapters/engines/iceberg-publisher" > /dev/null \
    || fail "não consegui construir a imagem de teste do portão (veja a mensagem acima; é preciso internet na primeira vez)."
}

# The sandbox runtime image (Python, fixed by the digest) needs to be in the Docker before the suite runs: the gate dispatcher asks Docker to create her container
# and does not download anything (the restricted proxy only lets you create, start and remove). execucao.yml's CI does the same pull.
gate_prepare_runtime() {
  image=$(gate_runtime_image)
  [ -n "$image" ] || fail "não achei a imagem do runtime Python em $GATE_RUNTIME_ADAPTER (campo runtime.image, fixado por digest)."
  if docker image inspect "$image" > /dev/null 2>&1; then
    say "Imagem do runtime Python do sandbox já presente."
    return 0
  fi
  say "Baixando a imagem do runtime Python do sandbox (fixada pelo digest; só na primeira vez)..."
  docker pull --platform linux/amd64 "$image" > /dev/null || fail "não consegui baixar a imagem do runtime Python ($image). É preciso internet na primeira vez."
}

gate_prepare_volumes() {
  for volume in "$GATE_CODE" "$GATE_STATE" "$GATE_SHARED" "$GATE_VAULT" "$GATE_WORKER"; do
    docker volume create "$volume" > /dev/null || fail "não consegui criar o volume $volume."
  done
}

# Copy the tree code to the test volume (the test container does not mount the repository) and install the Node dependencies when the lock changed.
gate_prepare_code() {
  say "Copiando o código do portão para o volume de teste..."
  docker run --rm --user 0 -v "$REPO_DIR:/src:ro" -v "$GATE_CODE:/code" "$GATE_IMAGE" sh -c 'set -eu
cd /code
rm -rf tests workers adapters contracts evals
mkdir -p platform
find platform -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
cd /src
tar cf - --exclude=node_modules --exclude=.git platform workers adapters contracts tests evals | tar xf - -C /code' > /dev/null \
    || fail "não consegui copiar o código para o volume de teste."
  lock=$(cksum < "$REPO_DIR/platform/package-lock.json" | cut -d' ' -f1)
  say "Conferindo as dependências do Node (na primeira vez baixa os pacotes e leva um ou dois minutos)..."
  docker run --rm --user 0 -v "$GATE_CODE:/code" -w /code/platform "$(gate_node_ref)" sh -c 'set -eu
if [ "$(cat node_modules/.f1-lock 2>/dev/null || true)" = "$1" ]; then exit 0; fi
npm ci --ignore-scripts --no-audit --no-fund > /dev/null
echo "$1" > node_modules/.f1-lock' sh "$lock" \
    || fail "não consegui instalar as dependências do portão (é preciso internet na primeira vez)."
  docker run --rm --user 0 -v "$GATE_CODE:/code:ro" -v "$GATE_WORKER:/w" "$GATE_IMAGE" sh -c 'set -eu
rm -rf /w/* /w/.[!.]* 2>/dev/null || true
cp -r /code/workers/python/. /w/
chmod -R a+rX /w' > /dev/null \
    || fail "não consegui preparar o volume do worker."
}

# --- test identity in API ------------------------------------------------------------------------------------------------------------------------------------------

gate_wait_api() {
  i=0
  until api_ready; do
    i=$((i + 1))
    if [ "$i" -ge 45 ]; then
      dc logs --tail 40 api >&2 || true
      fail "a API não ficou pronta em 90 segundos."
    fi
    sleep 2
  done
}

gate_compose_env() {
  export DATACUBE_GATE_SHARED_VOLUME=$GATE_SHARED DATACUBE_GATE_VAULT_VOLUME=$GATE_VAULT
  export_environment
  DATACUBE_API_IMAGE_ID=$(docker image inspect datacube-api:local --format '{{.Id}}' 2>/dev/null || echo '')
  export DATACUBE_API_IMAGE_ID
}

# The installation gateway only accepts Host 127.0.0.1:<port> (DAT-55). The gate suite runs DENTRO from the network and calls http://gateway:8080: during the gate (and only in it)
# the gateway-origin.conf wins an extra rule for this Host. The original is next door (gateway-origin.conf.gate-orig) and returns at the end, including in failure and --clean.
gate_origin_open() {
  file=$DATACUBE_HOME/gateway-origin.conf
  [ -f "$file" ] || [ -f "$file.gate-orig" ] || return 0
  [ -f "$file.gate-orig" ] || cp "$file" "$file.gate-orig" || fail "não consegui guardar o gateway-origin.conf."
  grep -q "default 0;" "$file.gate-orig" || fail "o gateway-origin.conf tem um formato inesperado; não consigo liberar o Host do portão."
  sed 's/default 0;/default 0; ~^gateway:8080\\| 1;/' "$file.gate-orig" > "$file" || fail "não consegui liberar o Host do portão no gateway."
}

gate_origin_restore() {
  file=$DATACUBE_HOME/gateway-origin.conf
  [ -f "$file.gate-orig" ] || return 0
  cp "$file.gate-orig" "$file" && rm -f "$file.gate-orig"
}

gate_attach_idp() {
  say "Ligando a API ao emissor de teste (a API é recriada agora e volta ao normal no fim)..."
  gate_compose_env
  GATE_ATTACHED=1
  gate_origin_open
  DATACUBE_COMPOSE_EXTRA=$GATE_COMPOSE_EXTRA
  export DATACUBE_COMPOSE_EXTRA
  dc up -d --wait --wait-timeout 180 idp-teste $GATE_EXTRA_SERVICES api || fail "a API não subiu com o emissor de teste (veja \"datacube logs api\")."
  gate_wait_api
  dc up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway || fail "o gateway não subiu com o Host do portão (veja \"datacube logs gateway\")."
}

gate_detach_idp() {
  [ "$GATE_ATTACHED" = 1 ] || return 0
  say "Devolvendo a API à configuração normal..."
  gate_compose_env
  DATACUBE_COMPOSE_EXTRA=$GATE_COMPOSE_EXTRA
  export DATACUBE_COMPOSE_EXTRA
  dc rm -sf idp-teste $GATE_EXTRA_SERVICES > /dev/null 2>&1 || true
  unset DATACUBE_COMPOSE_EXTRA
  GATE_ATTACHED=0
  gate_origin_restore
  dc up -d --wait --wait-timeout 120 --force-recreate --no-deps gateway && dc up -d --wait --wait-timeout 180 api || { printf 'datacube: ATENÇÃO: a API NÃO voltou sozinha à configuração normal. Rode "datacube up".
' >&2; return 1; }
  gate_wait_api
}

# ---cleaning ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

gate_wipe_data() {
  if gate_lite cleanup; then GATE_DIRTY=0; else printf 'datacube: ATENÇÃO: não consegui apagar todos os dados de teste. Rode "datacube gate %s --clean".\n' "$GATE_PHASE" >&2; return 1; fi
}

gate_remove_volumes() {
  for volume in "$GATE_STATE" "$GATE_SHARED" "$GATE_VAULT" "$GATE_WORKER" "$GATE_LEDGER"; do
    docker volume rm -f "$volume" > /dev/null 2>&1 || true
  done
}

# Deletes what a Compose project has (containers, networks and volumes), finding everything by the Compose label: it does not depend on folder or secrets that may no
# longer exist. It only accepts the restored gate project (<project>-gate): never the installation in use. And only if the gate left the marker that it was he who created it
# (step c): a project of the same name as the user has on his own is not touched.
gate_purge_by_label() {
  project=$1
  case $project in "$GATE_RESTORED") ;; *) return 1 ;; esac
  [ "$project" != "$DATACUBE_PROJECT" ] || return 1
  if [ ! -f "$GATE_MARKER" ]; then
    if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)" ]; then
      printf 'datacube: aviso: existe o projeto %s, mas o portão não o criou (sem o marcador %s): não toquei nele.\n' "$project" "$GATE_MARKER" >&2
    fi
    return 1
  fi
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)
  if [ -n "$ids" ]; then docker rm -f $ids > /dev/null 2>&1 || true; fi
  nets=$(docker network ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)
  if [ -n "$nets" ]; then docker network rm $nets > /dev/null 2>&1 || true; fi
  vols=$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null || true)
  if [ -n "$vols" ]; then docker volume rm -f $vols > /dev/null 2>&1 || true; fi
  docker volume rm -f "${project}_ledger" > /dev/null 2>&1 || true
  rm -f "$GATE_MARKER"
}

# What the step (c) leaves on disk and Docker: copy of the data and SEGREDOS of the installation (package, key file, restored folder), exported ledger and restored
# installation. Runs at the end of every round (including interrupted) and --clean. The logs (log/) are only left if something has failed, for anyone who will investigate.
gate_remove_leftovers() {
  rm -rf "$GATE_DIR/backups" "$GATE_DIR/chaves" "$GATE_DIR/restore" "$GATE_DIR/guardado" 2>/dev/null || true
  if [ "$1" = tudo ]; then rm -rf "$GATE_DIR/log" 2>/dev/null || true; fi
  gate_purge_by_label "$GATE_RESTORED" || true
}

gate_exit() {
  status=$?
  # Cleaning cannot be cut by another Ctrl+C or by closing the terminal (and the programs it calls inherit this).
  trap '' INT TERM HUP
  trap - EXIT
  # 1) The API returns to normal before anything else: it is the one that closes the window in which it accepts the test emitter.
  gate_detach_idp || status=1
  if [ "$GATE_KEEP" != 1 ]; then
    # 2) The test data.
    if [ "$GATE_DIRTY" = 1 ]; then
      say ""
      say "Apagando o que o portão criou..."
      gate_wipe_data || status=1
    fi
    # 3) Data copies and step secrets (c), restored installation and volumes. Records stay if the round has not passed clean.
    if [ "$status" = 0 ] && [ "$GATE_FAILED" = 0 ]; then gate_remove_leftovers tudo; else gate_remove_leftovers pasta; fi
    gate_remove_volumes
  fi
  gate_lock_release
  exit "$status"
}

# --- backup e restore (DAT-35) -----------------------------------------------------------------------------------------------------------

# The backup and the restorare live in backup.sh and restore.sh (DAT-35). Without them the step (c) is PULADO (and the result of the gate is PARCIAL).
gate_backup_installed() {
  cli_dir=$(dirname -- "$GATE_CLI")
  [ -f "$cli_dir/backup.sh" ] && [ -f "$cli_dir/restore.sh" ]
}

# Calls the CLI again as a separate program (an "fail" of it does not knock down the gate), showing the live output and guardando-a in <file>.
# Always pass the gate ledger or the restored ledger during purge. Never use the installation ledger.
gate_cli() {
  out=$1; shift
  case ${GATE_CLI_LEDGER:-} in
    ''|"$GATE_INSTALL_LEDGER") fail "erro interno do portão: o volume de ledger da chamada (${GATE_CLI_LEDGER:-vazio}) é vazio ou é o da instalação." ;;
  esac
  rm -f "$out.rc"
  ( DATACUBE_LEDGER_VOLUME=$GATE_CLI_LEDGER; export DATACUBE_LEDGER_VOLUME; unset DATACUBE_LEDGER_SOURCE_VOLUME
    DATACUBE_LOCK_HOLDER=$$; export DATACUBE_LOCK_HOLDER
    sh "$GATE_CLI" "$@" 2>&1; echo $? > "$out.rc" ) | tee "$out"
  code=$(cat "$out.rc" 2>/dev/null || echo 1)
  return "$code"
}

gate_skip_c() {
  GATE_SKIPPED_C=$1
  gate_lite c-pular "$1" || GATE_FAILED=1
}

gate_step_c() {
  if [ "$GATE_SKIP_C" = 1 ]; then
    gate_skip_c "pulado a pedido (--skip-c)"
    return 0
  fi
  if ! gate_backup_installed; then
    gate_skip_c "pulado: backup ainda não instalado"
    return 0
  fi
  say ""
  say "Passo (c): backup, excluir, alterar e restaurar em projeto isolado"
  restore_project=$GATE_RESTORED
  restore_port=${DATACUBE_GATE_PORT:-$((DATACUBE_PORT + 1))}
  restore_home=$GATE_DIR/restore
  backups=$GATE_DIR/backups
  keys=$GATE_DIR/chaves
  log=$GATE_DIR/log
  rm -rf "$backups" "$keys" "$restore_home" "$GATE_DIR/guardado"
  mkdir -p "$GATE_DIR" "$log"
  # The <project>-gate project will be created by this gate from here: the marker authorizes --clean to erase it if the gate dies in the middle.
  printf '%s' "$GATE_ROUND" > "$GATE_MARKER"
  # Ledger of the ever new gate: the exported file only grows and is compared to the database, and that of a previous round is not prefixed from this one.
  docker volume rm -f "$GATE_LEDGER" > /dev/null 2>&1 || true
  GATE_CLI_LEDGER=$GATE_LEDGER
  gate_lite c-semear || GATE_FAILED=1
  # The backup restarts the services at the end; with the add-on connected in the child process environment, the API returns with the test emitter (the gate still needs it).
  if gate_cli "$log/backup.txt" backup --dir "$backups" --keys-dir "$keys"; then
    gate_lite c-fato "o backup terminou (pacote de dados e arquivo de chaves em pastas separadas)" ok
    gate_lite c-depois || GATE_FAILED=1
    # The delete ledger goes to a file outside of Docker and the package (README backup, step 3): it is the copy that is guarded next to the keys.
    mkdir -p "$GATE_DIR/guardado"
    ledger_file=$GATE_DIR/guardado/ledger.ndjson
    if gate_cli "$log/ledger-export.txt" ledger-export --out "$ledger_file" && [ -s "$ledger_file" ] && [ -s "$ledger_file.meta.json" ]; then
      gate_lite c-fato "o ledger de exclusão foi guardado em arquivo, fora do Docker e do pacote (datacube ledger-export --out)" ok
    else
      GATE_FAILED=1
      gate_lite c-fato "o ledger de exclusão foi guardado em arquivo (datacube ledger-export --out)" falhou "veja $log/ledger-export.txt"
    fi
    backup_id=$(ls -1 "$backups" 2>/dev/null | tail -n 1)
    # The restored one does not take the complement of the gate: it is only checked from the inside (database and storage of it).
    if ( unset DATACUBE_COMPOSE_EXTRA; gate_cli_restore "$backups/$backup_id" "$keys/$backup_id.keys.tar" "$restore_project" "$restore_port" "$restore_home" "$log/restore.txt" ); then
      gate_lite c-fato "o restore terminou com o tráfego aberto (Restauração CONCLUÍDA), num projeto isolado" ok
      gate_restore_facts "$log/restore.txt"
      gate_container "$restore_project" "$restore_home/secrets" http://api:8080 node "tests/$GATE_PHASE/lite/index.ts" c-verificar || GATE_FAILED=1
    else
      GATE_FAILED=1
      gate_lite c-fato "o restore terminou com o tráfego aberto" falhou "veja $log/restore.txt"
    fi
    gate_purge_restored "$restore_project" "$restore_home"
  else
    GATE_FAILED=1
    gate_lite c-fato "o backup terminou" falhou "veja $log/backup.txt"
  fi
  gate_lite c-fechar || GATE_FAILED=1
  # Copy of the data and real secrets: does not stay on disk. The gate ledger (volume) also comes out. Whatever the restored purge has left leaves by label (and the marker with it).
  rm -rf "$backups" "$keys" "$restore_home" "$GATE_DIR/guardado" 2>/dev/null || true
  gate_purge_by_label "$GATE_RESTORED" || true
  docker volume rm -f "$GATE_LEDGER" > /dev/null 2>&1 || true
}

# The restore checks what appeared on the exit: the order shows that the traffic only opened at the end.
gate_cli_restore() {
  backup_path=$1; keys_file=$2; project=$3; port=$4; home=$5; out=$6
  if [ "$GATE_FORCE" = 1 ]; then
    gate_cli "$out" restore "$backup_path" --keys "$keys_file" --project "$project" --port "$port" --home "$home" --force || return 1
  else
    gate_cli "$out" restore "$backup_path" --keys "$keys_file" --project "$project" --port "$port" --home "$home" || return 1
  fi
  grep -q 'Restauração CONCLUÍDA' "$out"
}

# What the output of the rest proves about the ledger and the order of traffic (the rest is checked inside, in the c-verificar phase).
gate_restore_facts() {
  out=$1
  if grep -q 'exportando o ledger de exclusão da instalação de origem' "$out"; then
    gate_lite c-fato "o restore exportou sozinho o ledger da instalação de origem antes de tudo (a exclusão feita depois do backup também não volta)" ok
  else
    GATE_FAILED=1
    gate_lite c-fato "o restore exportou sozinho o ledger da instalação de origem antes de tudo" falhou "a saída do restore não mostra a exportação (veja $out)"
  fi
  closed_at=$(grep -n 'a API responde 503 enquanto o portão estiver fechado' "$out" | head -n 1 | cut -d: -f1)
  open_at=$(grep -n 'Restauração CONCLUÍDA' "$out" | head -n 1 | cut -d: -f1)
  if [ -n "$closed_at" ] && [ -n "$open_at" ] && [ "$closed_at" -lt "$open_at" ]; then
    gate_lite c-fato "o tráfego nasceu fechado (a API respondia 503) e só abriu no fim, depois de reaplicar o ledger e reconciliar" ok
  else
    GATE_FAILED=1
    gate_lite c-fato "o tráfego nasceu fechado e só abriu no fim" falhou "a ordem não aparece na saída do restore (veja $out)"
  fi
}

gate_purge_restored() {
  project=$1; home=$2
  # Without the complement of the gate: the restored one never had it. The ledger that the purge maintains is RESTAURADA (<project>-gate_ledger), never the installation one.
  GATE_CLI_LEDGER="${project}_ledger"
  ( unset DATACUBE_COMPOSE_EXTRA; DATACUBE_PROJECT=$project; DATACUBE_HOME=$home; export DATACUBE_PROJECT DATACUBE_HOME; gate_cli "$GATE_DIR/log/purge.txt" purge --yes ) > /dev/null 2>&1 || printf 'datacube: aviso: não consegui apagar a instalação restaurada %s (rode: datacube gate %s --clean).\n' "$project" "$GATE_PHASE" >&2
  docker volume rm -f "${project}_ledger" > /dev/null 2>&1 || true
  GATE_CLI_LEDGER=$GATE_LEDGER
}

# ---guitars ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

gate_report() {
  [ -n "$GATE_REPORT" ] || GATE_REPORT=$GATE_DIR/relatorio
  mkdir -p "$GATE_REPORT"
  # Only what was copied gets open permission (so that the machine owner can delete what the container, which runs as root, created): the folder requested may be of general use.
  docker run --rm --user 0 -v "$GATE_STATE:/state:ro" -v "$GATE_REPORT:/out" "$GATE_IMAGE" sh -c 'mkdir -p /out/lite
cp -r /state/lite/. /out/lite/ 2>/dev/null || true
cp /state/suite.json /out/suite.json 2>/dev/null || true
cp /state/f2-world.json /out/f2-world.json 2>/dev/null || true
chmod -R a+rwX /out/lite 2>/dev/null || true
chmod a+rw /out/suite.json 2>/dev/null || true' > /dev/null 2>&1 || true
  say "Relatórios (JSON) em $GATE_REPORT"
}

gate_run_suite() {
  say ""
  say "Suíte de aceite (tests/$GATE_PHASE): um arquivo por critério, contra a instalação real."
  if [ "$GATE_PHASE" = f2 ]; then
    gate_run sh -c 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./tests/f2/reporter.mjs --test-reporter-destination=/state/suite.json tests/f2/fluxo-*.test.ts tests/f2/sec-*.test.ts' || GATE_FAILED=1
  else
    gate_run sh -c 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./tests/f1/reporter.mjs --test-reporter-destination=/state/suite.json tests/f1/sec-*.test.ts' || GATE_FAILED=1
  fi
}

gate_run_lite() {
  say ""
  say "Roteiro lite: três passos contra a instalação em uso."
  gate_lite a || GATE_FAILED=1
  gate_lite b || GATE_FAILED=1
  gate_step_c
}

cmd_gate() {
  case "${1:-}" in f1|f2) GATE_PHASE=$1 ;; *) gate_usage >&2; exit 64 ;; esac
  export GATE_PHASE
  GATE_EXTRA_SERVICES=''
  [ "$GATE_PHASE" != f2 ] || GATE_EXTRA_SERVICES=modelo-sintetico
  shift
  want_lite=0; want_suite=0; GATE_KEEP=0; GATE_SKIP_C=0; GATE_FORCE=0; GATE_REPORT=''; clean_only=0
  while [ $# -gt 0 ]; do
    case $1 in
      --lite) want_lite=1; shift ;;
      --suite) want_suite=1; shift ;;
      --keep) GATE_KEEP=1; shift ;;
      --skip-c) GATE_SKIP_C=1; shift ;;
      --force) GATE_FORCE=1; shift ;;
      --clean) clean_only=1; shift ;;
      --report-dir) gate_value "$@"; GATE_REPORT=$2; shift 2 ;;
      *) fail "opção desconhecida para gate $GATE_PHASE: $1" ;;
    esac
  done
  if [ "$clean_only" != 1 ] && [ "$want_lite" != 1 ] && [ "$want_suite" != 1 ]; then gate_usage >&2; exit 64; fi
  # The report folder is now absolute: the container that copies the reports sets the path as it is.
  if [ -n "$GATE_REPORT" ]; then
    case $GATE_REPORT in
      /*|[A-Za-z]:[\\/]*) ;;
      *) GATE_REPORT=$(pwd)/$GATE_REPORT ;;
    esac
  fi
  [ -f "$DATACUBE_HOME/installation.json" ] && [ -f "$DATACUBE_HOME/secrets/pg_superuser_password" ] || fail "não há instalação em $DATACUBE_HOME (rode \"up\" antes)"
  docker info > /dev/null 2>&1 || fail "o Docker não responde. Abra o Docker Desktop (ou inicie o serviço do Docker) e rode de novo."
  # Before gate_init: it shuts down the conversion of MSYS paths (to the docker), and Windows git needs it to understand /c/pasta.
  gate_source
  gate_init
  ram=$(get_fact host_available_mib)
  if is_number "$ram" && [ "$ram" -lt 2048 ]; then
    say "Aviso: RAM disponível $(gib "$ram") GiB. O portão usa até 1,5 GiB a mais no contêiner de teste e, no passo (c), sobe uma segunda instalação; com pouca memória feche programas pesados ou use --skip-c."
  fi
  # The lock comes before the traps: if another gate is running, it leaves without cleaning anything (cleaning is the other).
  gate_lock_acquire
  trap gate_exit EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP

  if [ "$clean_only" = 1 ]; then
    gate_prepare_image
    gate_prepare_volumes
    gate_prepare_code
    # A gate that died in the middle may have left the API with the test emitter: if idp-teste exists, the API returns to normal first; only then the data comes out.
    if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter "label=com.docker.compose.service=idp-teste" 2> /dev/null || true)" ]; then GATE_ATTACHED=1; fi
    if [ -f "$DATACUBE_HOME/gateway-origin.conf.gate-orig" ]; then GATE_ATTACHED=1; fi
    gate_detach_idp || exit 1
    gate_wipe_data
    gate_remove_leftovers tudo
    say "Pronto: nada de teste ficou na instalação."
    return 0
  fi

  api_ready || fail "a instalação não está pronta (rode \"datacube up\" e espere terminar)."
  say "Portão $GATE_UP (rodada $GATE_ROUND, commit $GATE_SHA, $GATE_TREE) contra $DATACUBE_PROJECT em http://127.0.0.1:$DATACUBE_PORT"
  gate_prepare_image
  gate_prepare_runtime
  gate_prepare_volumes
  gate_prepare_code
  gate_lite prepare || fail "não consegui gerar as chaves de teste."
  gate_attach_idp
  say "Semeando o mundo de teste (tenants A e B, pessoas, regras e datasets com snapshots reais)..."
  GATE_DIRTY=1
  gate_lite seed || fail "não consegui semear o mundo de teste."
  if [ "$want_suite" = 1 ]; then gate_run_suite; fi
  if [ "$want_lite" = 1 ]; then gate_run_lite; fi
  gate_report
  say ""
  if [ "$GATE_FAILED" = 1 ]; then
    say "Resultado do portão $GATE_UP: NÃO PASSOU. Veja acima o que falhou (FALHOU) e os relatórios em $GATE_REPORT. (commit $GATE_SHA, $GATE_TREE)"
    GATE_EXIT_CODE=1
  elif [ -n "$GATE_SKIPPED_C" ]; then
    say "Resultado do portão $GATE_UP: PARCIAL (backup não testado: o passo (c) $GATE_SKIPPED_C). Não vale como aceite: rode de novo com o backup instalado e sem --skip-c. (commit $GATE_SHA, $GATE_TREE)"
    GATE_EXIT_CODE=3
  else
    if [ "$GATE_DOUBLE" = 1 ]; then
      say "Resultado do portão $GATE_UP: PASSOU (dublê de backup e restore em uso: NÃO vale como evidência). (commit $GATE_SHA, $GATE_TREE)"
    else
      say "Resultado do portão $GATE_UP: PASSOU. (commit $GATE_SHA, $GATE_TREE)"
    fi
    GATE_EXIT_CODE=0
  fi
  return "$GATE_EXIT_CODE"
}
