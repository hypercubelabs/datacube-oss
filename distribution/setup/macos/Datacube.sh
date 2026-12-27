#!/bin/sh
# Datacube.app (Mac Installer): This is the app executable. One double click:
#
#   1. puts the CLI Node in ~/.datacube/runtime (the same place and the same way as install.sh) and the CLI in ~/.datacube/cli, with the
#      ~/.datacube/bin/datacube command for Terminal;
#   2. if Datacube is not yet installed, open Setup in browser (`datacube setup window`), which checks Mac, installs and
#      ends on the screen to create the first administrator;
#   3. if already installed, turn on Docker Desktop if needed and open Datacube (`datacube open`), like Windows shortcut.
#
# No installation logic lives here: this script only prepares the Node and calls the CLI. Mounted by build.mjs, which exchanges
# @NODE_VERSION@. Registered at ~/.datacube/logs/app.log.
set -u

RES=$(cd "$(dirname "$0")/../Resources" && pwd)
ROOT=${DATACUBE_ROOT:-$HOME/.datacube}
NODE_VERSION=@NODE_VERSION@
# Opened by Finder, PATH is only the system: Docker, gh and Homebrew stay out of it.
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
export PATH DATACUBE_NO_INSTALLER=1

mkdir -p "$ROOT/logs" "$ROOT/runtime" "$ROOT/cli" "$ROOT/bin"
LOG="$ROOT/logs/app.log"
alert() { /usr/bin/osascript -e "display alert \"Datacube\" message \"$1\" as critical" >/dev/null 2>&1 || true; }
say() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"; }

case "$(uname -m)" in
  arm64) [ -f "$RES/node-darwin-arm64.tar.gz" ] || { alert "This Datacube is for Macs with an Intel processor. Download the version for Apple chips."; exit 1; } ;;
  *) [ -f "$RES/node-darwin-x64.tar.gz" ] || { alert "This Datacube is for Macs with an Apple chip (M1 or newer). Download the version for Intel processors."; exit 1; } ;;
esac
ARCHIVE=$(ls "$RES"/node-darwin-*.tar.gz | head -n 1)

# --- Node 24 of the CLI only ----------------------------------------------------------------------------------------------
node_dir="$ROOT/runtime/node-v$NODE_VERSION"
if [ ! -x "$node_dir/bin/node" ]; then
  say "preparando o Node $NODE_VERSION"
  rm -rf "$node_dir.part" && mkdir -p "$node_dir.part"
  if ! tar -xzf "$ARCHIVE" -C "$node_dir.part" --strip-components=1 2>>"$LOG"; then
    alert "Datacube could not be prepared. Details were saved in $LOG"
    exit 1
  fi
  rm -rf "$node_dir" && mv "$node_dir.part" "$node_dir"
fi
# `datacube update` may have put a Node younger than the app: it gets.
linked=$(readlink "$ROOT/runtime/node" 2>/dev/null | sed -n 's/^node-v\([0-9.]*\)$/\1/p')
newer=$(printf '%s %s\n' "${linked:-0.0.0}" "$NODE_VERSION" | awk '{split($1,a,".");split($2,b,".");for(i=1;i<=3;i++){if(a[i]+0>b[i]+0){print 1;exit}if(a[i]+0<b[i]+0)exit}}')
if [ "$newer" != 1 ] || [ ! -x "$ROOT/runtime/node/bin/node" ]; then ln -sfn "node-v$NODE_VERSION" "$ROOT/runtime/node"; fi
NODE="$ROOT/runtime/node/bin/node"

# --- CLI for Terminal ------------------------------------------------------------------------------------------
# Copies the CLI for the app only when the app changes: CLI itself updates later, and a younger version does not go back.
app_sha=$(shasum -a 256 "$RES/datacube.mjs" | cut -d' ' -f1)
if [ ! -f "$ROOT/cli/datacube.mjs" ] || [ "$(cat "$ROOT/cli/.app-sha256" 2>/dev/null)" != "$app_sha" ]; then
  cp "$RES/datacube.mjs" "$ROOT/cli/datacube.mjs.part" && mv -f "$ROOT/cli/datacube.mjs.part" "$ROOT/cli/datacube.mjs"
  printf '%s\n' "$app_sha" >"$ROOT/cli/.app-sha256"
fi
cat >"$ROOT/bin/datacube" <<LAUNCHER
#!/bin/sh
exec "$ROOT/runtime/node/bin/node" "$ROOT/cli/datacube.mjs" "\$@"
LAUNCHER
chmod 0755 "$ROOT/bin/datacube"

# --- Open or install -------------------------------------------------------------------------------------------- The window
# always uses the CLI of the app itself (it brings Setup in the browser). Everything that takes time runs in the background and this
# script comes out on time: stuck here, macOS would say the app "is not responding" and wouldn't let it open again.
CLI="$RES/datacube.mjs"
if [ -f "$RES/release/manifest.json" ]; then
  DATACUBE_RELEASES_URL="$RES/release"
  export DATACUBE_RELEASES_URL
fi
# Setup is already open (another click): brings the same page back without starting another installation.
if read -r pid url <"$ROOT/setup-window.url" 2>/dev/null && kill -0 "$pid" 2>/dev/null; then
  open "$url" >/dev/null 2>&1 || true
  exit 0
fi
notify() { /usr/bin/osascript -e "display notification \"$1\" with title \"Datacube\"" >/dev/null 2>&1 || true; }
if [ -f "$ROOT/state.json" ] && [ -f "$ROOT/setup-done" ]; then
  say "abrindo o Datacube"
  notify "Starting Datacube. The browser opens when it is ready."
  nohup sh -c '
    if ! docker info >/dev/null 2>&1; then
      open -a Docker >/dev/null 2>&1 || true
      i=0; while [ $i -lt 60 ] && ! docker info >/dev/null 2>&1; do sleep 2; i=$((i + 1)); done
    fi
    "$1" "$2" open || exec "$1" "$2" setup window --assets "$3"
  ' datacube "$NODE" "$CLI" "$RES" >>"$LOG" 2>&1 &
  exit 0
fi
# First time, or installation that stopped in the middle: Setup continues where it left off (what has already been done stays).
say "abrindo o Setup"
nohup "$NODE" "$CLI" setup window --assets "$RES" >>"$LOG" 2>&1 &
exit 0
