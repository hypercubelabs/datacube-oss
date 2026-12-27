#!/bin/sh
# Only automated harmony: ephemeral synthetic identity, never installed by CLI delivered.
set -eu
set +x
[ "${CI:-}" = true ] || { echo 'setup-login: uso exclusivo do harness CI' >&2; exit 1; }
REPO_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
state=${DATACUBE_HOME:-"$REPO_DIR/.datacube"}
umask 077
mkdir -p "$state/secrets"
[ ! -e "$state/secrets/dex_config" ] || { echo 'setup-login: identidade já existe; nada foi alterado' >&2; exit 1; }
temporary="$state/secrets/.dex-ci-$$"
trap 'rm -f "$temporary"; unset password' EXIT
docker build --quiet -t datacube-api:local -f "$REPO_DIR/platform/Dockerfile" "$REPO_DIR/platform" >/dev/null
email="ci-$(openssl rand -hex 12)@example.invalid"
password=$(openssl rand -hex 32)
printf '%s\n%s\n%s\n' "$email" "$password" "${DATACUBE_PORT:-8470}" |
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --memory 128m --memory-swap 128m --pids-limit 32 datacube-api:local node /app/installation/src/setup.ts > "$temporary"
unset password
test -s "$temporary"
chmod 0444 "$temporary"
mv "$temporary" "$state/secrets/dex_config"
echo 'Dex do ensaio configurado por setup.ts; credenciais efêmeras não foram registradas.'
