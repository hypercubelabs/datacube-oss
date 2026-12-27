#!/bin/sh
# It proves that the backup data package has NO key or installation secret and that the key file has (positive control, so that the scan
# does not go through seeing nothing). Each secret of 16 or more characters is searched for in everything the package guard, component by
# component: in the files as they are, within tar (SeaweedFS, Polaris and config status) and within the already uncompressed PostgreSQL dumpss.
# When you do, you tell the secret (only NOME) and the component in which it appeared.
# Use: varrer-segredos.sh <pasta-de-segredos> <pasta-do-backup> <arquivo-de-chaves> <imagem-do-postgres>
set -eu
segredos=${1:?pasta de segredos}
pacote=${2:?pasta do pacote de dados}
chaves=${3:?arquivo de chaves}
imagem=${4:?imagem do PostgreSQL (por digest)}

trabalho=$(mktemp -d)
trap 'rm -rf "$trabalho"' EXIT

# A working file per component, with the contents as the restor would see it.
for arquivo in "$pacote"/*; do
  cp "$arquivo" "$trabalho/cru-$(basename "$arquivo")"
done
for conteudo in seaweedfs-data polaris-state config; do
  tar -xOf "$pacote/$conteudo.tar" > "$trabalho/tar-$conteudo"
done
for dump in postgres-datacube postgres-polaris; do
  docker run --rm -v "$pacote:/b:ro" "$imagem" pg_restore -f - "/b/$dump.dump" > "$trabalho/dump-$dump"
done
echo "varredura sobre $(cat "$trabalho"/* | wc -c) bytes em $(ls "$trabalho" | wc -l) componentes do pacote (arquivos, tars e dumps descompactados)"

# The key file, uncompressed (positive control), in another working folder.
mkdir "$trabalho.chaves"
trap 'rm -rf "$trabalho" "$trabalho.chaves"' EXIT
tar -xOf "$chaves" > "$trabalho.chaves/tudo"

falhou=0
verificados=0
for arquivo in "$segredos"/*; do
  nome=$(basename "$arquivo")
  valor=$(cat "$arquivo")
  [ "${#valor}" -ge 16 ] || continue
  verificados=$((verificados + 1))
  for componente in "$trabalho"/*; do
    if grep -qaF -- "$valor" "$componente"; then
      echo "SEGREDO $nome ENCONTRADO no pacote de dados, componente $(basename "$componente")"
      falhou=1
    fi
  done
  if ! grep -qaF -- "$valor" "$trabalho.chaves/tudo"; then
    echo "controle: o segredo $nome NÃO está no arquivo de chaves"
    falhou=1
  fi
done
[ "$verificados" -ge 10 ] || { echo "só $verificados segredos verificados: a pasta de segredos está incompleta"; falhou=1; }
# The Polaris publisher's credentials are also key.
publicador=$(tar -xOf "$chaves" storage-client/publisher.json | sed -n 's/.*"clientSecret" *: *"\([^"]*\)".*/\1/p' | head -n 1)
[ -n "$publicador" ] || { echo "o arquivo de chaves não tem a credencial do publicador"; falhou=1; }
if [ -n "$publicador" ]; then
  for componente in "$trabalho"/*; do
    if grep -qaF -- "$publicador" "$componente"; then
      echo "A credencial do publicador do Polaris foi encontrada no pacote de dados, componente $(basename "$componente")"
      falhou=1
    fi
  done
fi
[ "$falhou" = 0 ] || exit 1
echo "$verificados segredos e a credencial do publicador: nenhum no pacote de dados, todos no arquivo de chaves"
