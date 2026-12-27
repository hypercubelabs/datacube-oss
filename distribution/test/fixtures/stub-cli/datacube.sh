#!/bin/sh
# CLI double with backup and restorate (DAT-35) for the gate tests: gate.sh calls the CLI again for these two commands (DATACUBE_GATE_CLI).
# backup.sh and restore.sh next door only mark that the backup is "installed". Each call goes to $FAKE_DOCKER_LOG as "STUB ..." with the environment that matters.
#   STUB_BACKUP_EXIT / STUB_RESTORE_EXIT backup and restor code output (default 0)
echo "STUB $* | EXTRA=${DATACUBE_COMPOSE_EXTRA:-vazio} | PROJECT=${DATACUBE_PROJECT:-} | HOME=${DATACUBE_HOME:-} | LEDGER=${DATACUBE_LEDGER_VOLUME:-vazio} | HOLDER=${DATACUBE_LOCK_HOLDER:-vazio}" >> "${FAKE_DOCKER_LOG:?}"
command=${1:-}
[ $# -gt 0 ] && shift
case $command in
  backup)
    dir=''; keys=''
    while [ $# -gt 0 ]; do
      case $1 in --dir) dir=$2; shift 2 ;; --keys-dir) keys=$2; shift 2 ;; *) shift ;; esac
    done
    id=bk-20261022T120000Z-abcd
    mkdir -p "$dir/$id" "$keys"
    : > "$keys/$id.keys.tar"
    echo "Backup $id concluído."
    exit "${STUB_BACKUP_EXIT:-0}" ;;
  restore)
    port=''; home=''
    while [ $# -gt 0 ]; do
      case $1 in --port) port=$2; shift 2 ;; --home) home=$2; shift 2 ;; *) shift ;; esac
    done
    mkdir -p "$home/secrets"
    echo "Restore: exportando o ledger de exclusão da instalação de origem (datacube) antes de tudo, para nada excluído lá ficar de fora..."
    echo "Restore: subindo os demais serviços (a API responde 503 enquanto o portão estiver fechado)..."
    if [ "${STUB_RESTORE_EXIT:-0}" != 0 ]; then echo "Restauração INCOMPLETA: o tráfego continua FECHADO"; exit "$STUB_RESTORE_EXIT"; fi
    echo "Restauração CONCLUÍDA: tráfego ABERTO em http://127.0.0.1:$port"
    exit 0 ;;
  ledger-export)
    out=''
    while [ $# -gt 0 ]; do
      case $1 in --out) out=$2; shift 2 ;; *) shift ;; esac
    done
    mkdir -p "$(dirname -- "$out")"
    printf '{"resource":"stub"}
' > "$out"
    printf '{"entries":1,"exportedAt":"2026-10-22T12:00:00Z"}
' > "$out.meta.json"
    echo "Ledger exportado: 1 entradas."
    exit "${STUB_LEDGER_EXIT:-0}" ;;
  purge) echo "Instalação removida."; exit 0 ;;
esac
exit 64
