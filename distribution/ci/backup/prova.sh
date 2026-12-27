#!/bin/sh
# Run platform/backup/test/integration/prova.ts on the selected Compose networks using
# the active or restored installation's Polaris credentials. Mount the repository read-only,
# use dependencies installed by the job and store IDs, expected rows and cursor outside the container.
# Run from the repository root with prova.sh <semear|depois-do-backup|verificar> <project> <relative-secrets-folder> <state-folder>
set -eu
fase=${1:?fase}
projeto=${2:?projeto do Compose}
segredos=${3:?pasta de segredos, relativa à raiz do repositório}
estado=${4:?pasta do estado}
nome="prova-backup-${fase}-$$"
mkdir -p "$estado"

# The container is born in the `storage` network (Polaris and SeaweedFS) and then also enters the `internal` (PostgreSQL).
docker create --name "$nome" --network "${projeto}_storage" --memory 1g --user 0 \
  -v "$PWD:/repo:ro" -v "${projeto}_storage_client:/storage-client:ro" -v "$estado:/estado" \
  -w /repo/platform/backup \
  -e DATACUBE_POLARIS_ENDPOINT=http://polaris:8181 \
  -e DATACUBE_STORAGE_ENDPOINT=http://seaweedfs:8333 \
  -e DATACUBE_POLARIS_CREDENTIAL_FILE=/storage-client/publisher.json \
  -e DATACUBE_SECRETS_DIR="/repo/${segredos}" \
  -e DATACUBE_PYDEPS=/opt/pydeps \
  -e DATACUBE_PROVA_ESTADO=/estado/estado.json \
  -e GITHUB_STEP_SUMMARY="/estado/resumo-${fase}.md" \
  datacube-armazenamento-teste node test/integration/prova.ts "$fase" > /dev/null
docker network connect "${projeto}_internal" "$nome"
status=0
docker start -a "$nome" || status=$?
docker rm -f "$nome" > /dev/null 2>&1 || true
exit "$status"
