#!/bin/sh
# TESTE version, part 1 of 2: builds the Datacube images of this checkout and saves them in a file. Nothing is published.
# Runs on the home server (x86). The tags :local that already existed return at the end: the installation that uses this machine does not change.
#
#   sh distribution/release/teste/imagens.sh 0.5.90 /caminho/datacube-teste-0.5.90-imagens.tar.gz
set -eu
version=${1:?versão}; out=${2:?arquivo de saída}
case "$version" in *[!0-9.]*) echo "versão x.y.z" >&2; exit 64 ;; esac
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
cd "$(dirname "$0")/../../.."
names="datacube-api datacube-dispatcher datacube-gateway datacube-idp datacube-egress datacube-egress-notifications datacube-egress-git datacube-dashboard-renderer datacube-dispatcher-database"
prefix=localhost:5055/datacube-teste

for name in $names; do
  if docker image inspect "$name:antes-do-teste" >/dev/null 2>&1; then echo "há sobra de outra rodada: $name:antes-do-teste. Confira antes de repetir." >&2; exit 1; fi
done
work=$(mktemp -d)
restore() {
  for name in $names; do
    if docker image inspect "$name:antes-do-teste" >/dev/null 2>&1; then
      docker tag "$name:antes-do-teste" "$name:local" && docker rmi "$name:antes-do-teste" >/dev/null
    else docker rmi "$name:local" >/dev/null 2>&1 || true; fi
  done
  rm -rf "${work:?}"
}
trap restore EXIT
trap 'exit 130' INT TERM
for name in $names; do ! docker image inspect "$name:local" >/dev/null 2>&1 || docker tag "$name:local" "$name:antes-do-teste"; done

export BUILDX_NO_DEFAULT_ATTESTATIONS=1 DATACUBE_HOME="$work" DATACUBE_PORT=8470 DATACUBE_PROJECT=datacube-teste DATACUBE_LEDGER_VOLUME=datacube-teste_ledger
if [ "${TESTE_SEM_BUILD:-0}" != 1 ]; then
  docker compose --project-name datacube-teste -f distribution/compose/compact.yaml build api
  docker compose --project-name datacube-teste -f distribution/compose/compact.yaml build dispatcher gateway idp egress egress-notifications egress-git dashboard-renderer
  docker build -t datacube-dispatcher-database:local -f connectors/database/Dockerfile --build-arg DATABASE_BASE_IMAGE=datacube-dispatcher:local .
fi
refs=
for name in $names; do docker tag "$name:local" "$prefix/$name:$version"; refs="$refs $prefix/$name:$version"; done
# shellcheck disable=SC2086
docker save $refs -o "$work/imagens.tar"
gzip -1 -c "$work/imagens.tar" >"$out.part"
mv "$out.part" "$out"
# shellcheck disable=SC2086
docker rmi $refs >/dev/null
ls -lh "$out"
