#!/bin/sh
# Caller has already confirmed uninstallation. This stream only uses the mode that saves data.
set -eu
root=${DATACUBE_ROOT:-$HOME/.datacube}
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
export PATH DATACUBE_NO_INSTALLER=1
if [ -f "$root/state.json" ]; then
  "$root/bin/datacube" uninstall --yes
fi
if [ -f "$root/setup-done" ]; then rm -f "$root/setup-done"; fi
# The home directory of Datacube saves installation information, including keys and backups.
# Move only the components installed by the launcher and the apps with known identifier.
mkdir -p "$HOME/.Trash"
trash=$(mktemp -d "$HOME/.Trash/Datacube-XXXXXXXX")
for part in cli runtime link; do
  if [ -d "$root/$part" ]; then mv "$root/$part" "$trash/$part"; fi
done
if [ -f "$root/bin/datacube" ]; then mv "$root/bin/datacube" "$trash/datacube"; fi
rmdir "$root/bin" 2>/dev/null || true
# A test root or an isolated installation is not the default installation apps owner.
[ "$root" = "$HOME/.datacube" ] || exit 0
for directory in /Applications "$HOME/Applications"; do
  for name in Datacube 'Desinstalar Datacube'; do
    app="$directory/$name.app"
    [ -d "$app" ] || continue
    case "$name" in
      Datacube) expected=xyz.hypercubelabs.datacube ;;
      *) expected=xyz.hypercubelabs.datacube.uninstall ;;
    esac
    id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null || true)
    if [ "$id" = "$expected" ]; then
      dest=$(mktemp -d "$trash/app-XXXXXXXX")
      mv "$app" "$dest/"
    fi
  done
done
