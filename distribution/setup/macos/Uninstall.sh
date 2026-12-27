#!/bin/sh
# Finder Uninstaller. Removing uses the installed CLI and keeps the data to reinstall.
set -eu
res=$(cd "$(dirname "$0")/../Resources" && pwd)
if ! /usr/bin/osascript -e 'display dialog "O Datacube será parado e seus aplicativos e a CLI serão removidos deste Mac. Seus workspaces, dados e backups serão preservados." with title "Desinstalar Datacube" buttons {"Cancelar", "Desinstalar"} default button "Cancelar" cancel button "Cancelar"'; then
  exit 0
fi
root=${DATACUBE_ROOT:-$HOME/.datacube}
mkdir -p "$root/logs"
if /bin/sh "$res/remove.sh" >>"$root/logs/uninstall-mac.log" 2>&1; then
  /usr/bin/osascript -e 'display alert "Datacube desinstalado" message "Os dados e backups foram preservados. Você pode reinstalar pelo Finder."'
else
  /usr/bin/osascript -e 'display alert "Não foi possível concluir a desinstalação" message "Confira se o Docker Desktop está em execução. Os detalhes estão em ~/.datacube/logs/uninstall-mac.log." as critical'
  exit 1
fi
